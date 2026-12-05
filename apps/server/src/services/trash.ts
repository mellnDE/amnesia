import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { VaultFS } from './vault-fs.js';

/**
 * The vault trash (".trash", like Obsidian's "Move to Obsidian trash") with what is needed to put an entry back
 * (2.18.2, Q-24). The trash itself stays flat as in Obsidian; a manifest next to the entries remembers where each
 * one came from. Only entries deleted through the app (from 2.18.2 on) have a record: older entries, or those put
 * there by Obsidian or by hand, are never offered – nothing tells whether they were protected.
 */
/**
 * What the entry looked like right after it was moved into the trash (B-1, B-8). A record only counts while its entry
 * is still that one: an entry of the same name put there later (Obsidian, by hand, after the first one was removed
 * outside the app) must never be offered under the old record's path and protection rules.
 *
 * Soft: inode, device and ctime of the entry itself – all three equal means the entry is untouched (fast path, no
 * hashing). They change on copies (Unraid mover, backup restore) and chmod, so on their own they never refuse.
 * Hard (`content`, version 3): per file (hidden ones like .DS_Store and ._* left out) its size and a SHA-256 of the
 * content; files over 16 MB, or beyond 64 MB hashed per delete, get a hash of their first and last MB plus their
 * mtime in whole seconds (±1 s). A folder's own times are not compared.
 */
export interface TrashStamp {
  ino: number;
  dev: number;
  ctimeMs: number;
  /** Version 3: [path relative to the entry ('' = the entry itself), size, 'full:<sha256>' | 'edge:<sha256>', mtime in s]. */
  content?: [string, number, string, number][];
  /** Version 2 (soft path only): kept so these records stay valid while their entry is untouched. */
  size?: number;
  mtimeMs?: number;
  files?: string[];
}

/** Hash limits of a stamp (B-8): whole files up to 16 MB, at most 64 MB per delete; else first and last MB. */
export const FULL_HASH_MAX = 16 * 1024 * 1024;
export const HASH_BUDGET = 64 * 1024 * 1024;
const EDGE = 1024 * 1024;

/** Hidden files (".DS_Store", "._x", ".git/…") do not count for the stamp: the Finder and others add them. */
const hiddenRel = (rel: string) => rel.split('/').some((part) => part.startsWith('.'));

async function hashFile(abs: string, kind: 'full' | 'edge', size: number): Promise<string> {
  const h = crypto.createHash('sha256');
  if (kind === 'full') h.update(await fs.readFile(abs));
  else {
    const fh = await fs.open(abs, 'r');
    try {
      const read = async (pos: number, len: number) => {
        const buf = Buffer.alloc(len);
        const { bytesRead } = await fh.read(buf, 0, len, pos);
        h.update(buf.subarray(0, bytesRead));
      };
      await read(0, Math.min(EDGE, size));
      if (size > EDGE) await read(Math.max(EDGE, size - EDGE), Math.min(EDGE, size - EDGE));
    } finally {
      await fh.close();
    }
  }
  return `${kind}:${h.digest('hex')}`;
}

export interface TrashRecord {
  /** Name of the entry in ".trash" (unique there). */
  name: string;
  /** Vault path before the delete. */
  path: string;
  type: 'file' | 'folder';
  deletedAt: string;
  by: string | null;
  /** Files inside (a folder), 1 for a file. */
  files: number;
  /** Registry ids of the text files at deletion, by path relative to the entry ('' = the entry itself): their history goes back with them. */
  fileIds: Record<string, string>;
  /** A read protection on the entry or below it was removed with the delete: never restored through the app. */
  sealed: boolean;
  /** Read protections above the entry at deletion: they must still exist and cover its path. */
  guards: string[];
  /** Read-protected parts trashed apart from this folder (Q-113, never restored); missing = none. */
  apart?: number;
  stamp: TrashStamp;
}

const MANIFEST = '.vault-trash.json';

/** A name in ".trash" as stored by VaultFS.trash: one segment, no dot names (the manifest, .DS_Store …). */
export const validTrashName = (name: unknown): name is string =>
  typeof name === 'string' && name.length > 0 && name.length <= 255 && !name.startsWith('.') && !/[/\\\0]/.test(name);

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A well-formed record (B-4): anything else in the manifest is skipped. */
function validRecord(r: any): r is TrashRecord {
  const st = r?.stamp;
  return (
    !!r &&
    validTrashName(r.name) &&
    typeof r.path === 'string' &&
    (r.type === 'file' || r.type === 'folder') &&
    typeof r.deletedAt === 'string' &&
    (r.by === null || typeof r.by === 'string') &&
    isNum(r.files) &&
    !!r.fileIds &&
    typeof r.fileIds === 'object' &&
    !Array.isArray(r.fileIds) &&
    Object.values(r.fileIds).every((v) => typeof v === 'string') &&
    typeof r.sealed === 'boolean' &&
    Array.isArray(r.guards) &&
    r.guards.every((g: unknown) => typeof g === 'string') &&
    !!st &&
    isNum(st.ino) &&
    isNum(st.dev) &&
    isNum(st.ctimeMs) &&
    (st.content === undefined ||
      (Array.isArray(st.content) &&
        st.content.every((c: unknown) => Array.isArray(c) && c.length === 4 && typeof c[0] === 'string' && isNum(c[1]) && typeof c[2] === 'string' && /^(full|edge):[0-9a-f]{64}$/.test(c[2]) && isNum(c[3]))))
  );
}

export class TrashBin {
  private chains = new Map<string, Promise<unknown>>();

  constructor(private fsx: VaultFS) {}

  dir(vaultId: string): string {
    return path.join(this.fsx.root(vaultId), '.trash');
  }

  /** Absolute path of an entry in the trash (validated name). */
  entryPath(vaultId: string, name: string): string {
    if (!validTrashName(name)) throw new Error('invalid trash name');
    return path.join(this.dir(vaultId), name);
  }

  /**
   * Runs trash operations of one vault one after another (B-2): choosing a free name, moving in or out and writing
   * the manifest must not interleave – two deletes of "a.md" would otherwise pick the same name.
   */
  run<T>(vaultId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(vaultId) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    this.chains.set(vaultId, next.catch(() => {}));
    return next;
  }

  private async readManifest(vaultId: string): Promise<TrashRecord[]> {
    try {
      const raw = JSON.parse(await fs.readFile(path.join(this.dir(vaultId), MANIFEST), 'utf8'));
      return Array.isArray(raw?.items) ? raw.items.filter(validRecord) : [];
    } catch {
      return [];
    }
  }

  /** The entry itself, null when it is missing, a symlink or neither file nor folder. */
  private async top(vaultId: string, name: string) {
    const st = await fs.lstat(this.entryPath(vaultId, name)).catch(() => null);
    return st && !st.isSymbolicLink() && (st.isFile() || st.isDirectory()) ? st : null;
  }

  /** Visible files of an entry with their size and mtime, sorted. */
  private async visibleFiles(vaultId: string, name: string): Promise<{ rel: string; abs: string; size: number; mtimeS: number }[]> {
    const root = this.entryPath(vaultId, name);
    const out: { rel: string; abs: string; size: number; mtimeS: number }[] = [];
    for (const rel of (await this.filesOf(vaultId, name)).sort()) {
      if (hiddenRel(rel)) continue;
      const abs = rel ? path.join(root, ...rel.split('/')) : root;
      const st = await fs.lstat(abs).catch(() => null);
      if (st?.isFile()) out.push({ rel, abs, size: st.size, mtimeS: Math.floor(st.mtimeMs / 1000) });
    }
    return out;
  }

  /** The stamp of an entry as it is now (version 3), null when it is missing or a symlink. */
  async stampOf(vaultId: string, name: string): Promise<TrashStamp | null> {
    const st = await this.top(vaultId, name);
    if (!st) return null;
    let budget = HASH_BUDGET;
    const content: TrashStamp['content'] = [];
    for (const f of await this.visibleFiles(vaultId, name)) {
      const full = f.size <= FULL_HASH_MAX && f.size <= budget;
      if (full) budget -= f.size;
      content.push([f.rel, f.size, await hashFile(f.abs, full ? 'full' : 'edge', f.size), f.mtimeS]);
    }
    return { ino: st.ino, dev: st.dev, ctimeMs: st.ctimeMs, content };
  }

  /**
   * Whether the entry in the trash is still the one the record was written for (B-1, B-8): the record – with the
   * soft part brought up to date when only the hard criteria matched (`refreshed`) –, or null.
   */
  private async genuine(vaultId: string, r: TrashRecord): Promise<{ record: TrashRecord; refreshed: boolean } | null> {
    const st = await this.top(vaultId, r.name);
    if (!st || st.isDirectory() !== (r.type === 'folder')) return null;
    const was = r.stamp;
    // Soft: untouched since the delete – no hashing (also the only way for version-2 records).
    if (st.ino === was.ino && st.dev === was.dev && st.ctimeMs === was.ctimeMs) return { record: r, refreshed: false };
    if (!was.content) return null;
    // Hard: the same visible files with the same content.
    const now = await this.visibleFiles(vaultId, r.name);
    if (now.length !== was.content.length) return null;
    for (let i = 0; i < now.length; i++) {
      const f = now[i]!;
      const [rel, size, hash, mtimeS] = was.content[i]!;
      if (f.rel !== rel || f.size !== size) return null;
      const kind = hash.startsWith('full:') ? 'full' : 'edge';
      if (kind === 'edge' && Math.abs(f.mtimeS - mtimeS) > 1) return null;
      if ((await hashFile(f.abs, kind, f.size)) !== hash) return null;
    }
    if (!Object.keys(r.fileIds).every((rel) => now.some((f) => f.rel === rel))) return null;
    return { record: { ...r, stamp: { ...was, ino: st.ino, dev: st.dev, ctimeMs: st.ctimeMs } }, refreshed: true };
  }

  private async check(vaultId: string): Promise<{ records: TrashRecord[]; refreshed: boolean }> {
    const records: TrashRecord[] = [];
    let refreshed = false;
    for (const r of await this.readManifest(vaultId)) {
      const g = await this.genuine(vaultId, r);
      if (!g) continue;
      records.push(g.record);
      refreshed ||= g.refreshed;
    }
    return { records, refreshed };
  }

  /**
   * Records whose own entry is still in the trash, unchanged; newest first. Entries recognised by their content only
   * (copied, chmod) get their soft part stored anew, so the next listing takes the fast path again.
   */
  async list(vaultId: string): Promise<TrashRecord[]> {
    const { records, refreshed } = await this.check(vaultId);
    if (refreshed) void this.run(vaultId, () => this.change(vaultId, (rs) => rs)).catch(() => {});
    return records.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
  }

  /** Rewrites the manifest; records whose entry is gone or another one now are dropped on the way. Call inside run(). */
  private async change(vaultId: string, fn: (records: TrashRecord[]) => TrashRecord[]): Promise<void> {
    const records = fn((await this.check(vaultId)).records);
    const file = path.join(this.dir(vaultId), MANIFEST);
    await fs.mkdir(this.dir(vaultId), { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmp, JSON.stringify({ version: 3, items: records }, null, 1));
    await fs.rename(tmp, file);
  }

  /** Remembers an entry that was just moved into the trash (a stale record of the same name is replaced). Call inside run(). */
  add(vaultId: string, record: TrashRecord): Promise<void> {
    return this.change(vaultId, (records) => [...records.filter((r) => r.name !== record.name), record]);
  }

  /** Call inside run(). */
  forget(vaultId: string, name: string): Promise<void> {
    return this.change(vaultId, (records) => records.filter((r) => r.name !== name));
  }

  /** Files below a trash entry (relative to it, '' = the entry itself when it is a file); symlinks are skipped. */
  async filesOf(vaultId: string, name: string): Promise<string[]> {
    const root = this.entryPath(vaultId, name);
    const st = await fs.lstat(root).catch(() => null);
    if (!st || st.isSymbolicLink()) return [];
    if (st.isFile()) return [''];
    const out: string[] = [];
    const walk = async (dir: string, rel: string) => {
      for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
        if (e.isSymbolicLink()) continue;
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) await walk(path.join(dir, e.name), r);
        else if (e.isFile()) out.push(r);
      }
    };
    await walk(root, '');
    return out;
  }

  /**
   * Moves a trash entry to `absTarget` without replacing anything there (B-3): a file by hard link + unlink (the
   * link fails when the target exists), a folder by reserving the target with mkdir first. Returns false when the
   * target is taken (the caller tries the next name); throws when the entry is gone.
   */
  async moveOut(vaultId: string, name: string, absTarget: string, type: 'file' | 'folder'): Promise<boolean> {
    const src = this.entryPath(vaultId, name);
    await fs.mkdir(path.dirname(absTarget), { recursive: true });
    const code = (e: unknown) => (e as NodeJS.ErrnoException)?.code;
    if (type === 'folder') {
      try {
        await fs.mkdir(absTarget);
      } catch (e) {
        if (code(e) === 'EEXIST') return false;
        throw e;
      }
      try {
        // Onto the empty folder just made: rename replaces it (POSIX); anything put into it meanwhile makes it fail.
        await fs.rename(src, absTarget);
      } catch (e) {
        await fs.rmdir(absTarget).catch(() => {});
        throw e;
      }
      return true;
    }
    try {
      await fs.link(src, absTarget);
    } catch (e) {
      if (code(e) === 'EEXIST') return false;
      if (code(e) === 'ENOENT') throw e;
      // File systems without hard links (some SMB/FAT mounts): check and rename.
      if (await fs.lstat(absTarget).then(() => true, () => false)) return false;
      await fs.rename(src, absTarget);
      return true;
    }
    await fs.unlink(src);
    return true;
  }
}
