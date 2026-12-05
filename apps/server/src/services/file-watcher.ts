import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { watch as chokidarWatch } from 'chokidar';

/**
 * Watcher of the vaults directory for external changes (SMB, Obsidian desktop, git, …). Emits chokidar's events
 * ('add', 'change', 'unlink', 'addDir', 'unlinkDir' with the absolute path, 'ready', 'error'); the native backend also
 * 'rescan' when the system lost events (K-5) – then the loaded trees must be compared with the disk.
 *
 * Q-196: chokidar 5 has no fsevents any more and opens one fs.watch per file. On macOS every one is a kqueue
 * descriptor – a few thousand notes exhaust `kern.maxfilesperproc`, and then the server cannot accept connections.
 * macOS (FSEvents) and Windows (ReadDirectoryChangesW) watch a whole tree natively with one handle, so they use
 * fs.watch(root, { recursive: true }). Linux keeps chokidar (Node only emulates recursive watching there).
 */
export type WatchBackend = 'native' | 'chokidar';

export function watcherBackend(platform: NodeJS.Platform = process.platform): WatchBackend {
  return platform === 'darwin' || platform === 'win32' ? 'native' : 'chokidar';
}

/** Errors that mean the system ran out of watch handles (descriptors, inotify watches): the watcher must stop. */
export function isWatchLimitError(e: unknown): boolean {
  const code = (e as NodeJS.ErrnoException | null)?.code;
  return code === 'EMFILE' || code === 'ENFILE' || code === 'ENOSPC' || /\b(EMFILE|ENFILE|ENOSPC)\b/.test(String((e as Error | null)?.message ?? e));
}

export interface WatchOptions {
  /** True for paths that are not reported (and, with chokidar, not descended into). */
  ignored: (abs: string) => boolean;
  backend?: WatchBackend;
  /** awaitWriteFinish: a file is reported once its size and mtime stay unchanged this long. */
  stabilityMs?: number;
  pollMs?: number;
  /**
   * Native backend: whether a folder is known already. A folder that is not (moved in from outside) is walked, as
   * the system reports only the folder itself and chokidar reports its contents as well. A known folder is reported
   * as 'addDir' only; the workspace compares its contents with the tree (M-1: folder replaced from outside).
   */
  isKnownDir?: (abs: string) => boolean;
}

export interface VaultWatcher extends EventEmitter {
  close(): Promise<void>;
}

export function createWatcher(root: string, opts: WatchOptions): VaultWatcher {
  const stabilityMs = opts.stabilityMs ?? 150;
  const pollMs = opts.pollMs ?? 50;
  if ((opts.backend ?? watcherBackend()) === 'native') return new NativeWatcher(root, { ...opts, stabilityMs, pollMs });
  return chokidarWatch(root, {
    ignoreInitial: true,
    followSymlinks: false,
    awaitWriteFinish: { stabilityThreshold: stabilityMs, pollInterval: pollMs },
    ignored: opts.ignored,
  }) as unknown as VaultWatcher;
}

/** One recursive fs.watch; events are settled per path (quiet period, then stable size/mtime) and then stat'ed. */
class NativeWatcher extends EventEmitter implements VaultWatcher {
  private watcher: fs.FSWatcher | null;
  private pending = new Map<string, NodeJS.Timeout>();
  private closed = false;

  constructor(
    private root: string,
    private opts: WatchOptions & { stabilityMs: number; pollMs: number },
  ) {
    super();
    this.watcher = fs.watch(root, { recursive: true, persistent: true }, (_type, filename) => {
      // K-5: no name (event queue overflow on Windows) or the root itself (FSEvents: rescan the tree) – events are lost.
      const abs = filename ? path.join(root, filename.toString()) : root;
      if (abs === root) this.rescanSoon();
      else this.schedule(abs, true);
    });
    this.watcher.on('error', (e) => this.emit('error', e));
    setImmediate(() => !this.closed && this.emit('ready'));
  }

  private rescanTimer: NodeJS.Timeout | null = null;

  private rescanSoon() {
    if (this.closed || this.rescanTimer) return;
    this.rescanTimer = setTimeout(() => {
      this.rescanTimer = null;
      if (!this.closed) this.emit('rescan');
    }, this.opts.stabilityMs);
    this.rescanTimer.unref?.();
  }

  private schedule(abs: string, walk: boolean, prev: fs.Stats | null = null, delay = this.opts.stabilityMs) {
    if (this.closed || abs === this.root || this.opts.ignored(abs)) return;
    clearTimeout(this.pending.get(abs));
    const timer = setTimeout(() => {
      if (this.pending.get(abs) !== timer) return;
      void this.settle(abs, walk, prev).catch((e) => this.emit('error', e));
    }, delay);
    timer.unref?.();
    this.pending.set(abs, timer);
  }

  private async settle(abs: string, walk: boolean, prev: fs.Stats | null) {
    const timer = this.pending.get(abs);
    const st = await fsp.lstat(abs).catch(() => null);
    if (this.closed || this.pending.get(abs) !== timer) return; // closed, or a newer event restarted the wait
    if (!st) {
      this.pending.delete(abs);
      this.emit('unlink', abs);
      return;
    }
    if (st.isDirectory()) {
      this.pending.delete(abs);
      const known = this.opts.isKnownDir?.(abs) ?? true;
      this.emit('addDir', abs);
      if (walk && !known) await this.walk(abs);
      return;
    }
    // awaitWriteFinish: report only once size and mtime have stayed the same for pollMs.
    if (!prev || prev.size !== st.size || prev.mtimeMs !== st.mtimeMs) {
      this.schedule(abs, walk, st, prev ? this.opts.stabilityMs : this.opts.pollMs);
      return;
    }
    this.pending.delete(abs);
    this.emit('change', abs);
  }

  /** A folder moved in from outside: its contents are reported as well (like chokidar), each after settling. */
  private async walk(dir: string) {
    const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => [] as fs.Dirent[]);
    for (const e of entries) {
      const abs = path.join(dir, e.name);
      if (this.closed || this.opts.ignored(abs)) continue;
      this.schedule(abs, false);
      if (e.isDirectory()) await this.walk(abs);
    }
  }

  async close() {
    this.closed = true;
    for (const t of this.pending.values()) clearTimeout(t);
    this.pending.clear();
    if (this.rescanTimer) clearTimeout(this.rescanTimer);
    this.watcher?.close();
    this.watcher = null;
  }
}
