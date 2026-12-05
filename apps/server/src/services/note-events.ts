import { AsyncLocalStorage } from 'node:async_hooks';
import { EventEmitter } from 'node:events';
import { isIgnoredPath, isMarkdown } from '@vault/shared';

/**
 * Changes of notes as events (2.22: scheduled tasks with a note trigger). Fed by `Workspace.treeChanged`, which every
 * change passes exactly once – a store of the realtime document (`persist`), a write of the server (create, setText,
 * move, delete, restore) and a change on disk (`onExternalChange`). The tree knows each file's size and mtime: an
 * echo of our own write (watcher) or a store that changed nothing on disk does not differ and gives no event.
 * Only Markdown notes, no folders, nothing hidden.
 *
 * Loop guard: a scheduled run that writes notes must not start a task again (a task "when a note in /Inbox changes"
 * that writes into /Inbox would run forever). The vault tools announce each write of an answer before they do it
 * (`aiWrite` with the chat); while that chat belongs to a scheduled run (`runOfChat`, set by the scheduler), the path
 * is marked for MARK_MS (the realtime store comes up to a few seconds later). Events of a marked path carry
 * `byAi.scheduleId`; the scheduler ignores them for every task (no chains of tasks either). A move of a run
 * (`asRun`) also rewrites links in other notes: every note changed while the move is carried out counts as written by
 * the run as well (async context), and stays marked like the others.
 */
export interface NoteEvent {
  vaultId: string;
  path: string;
  kind: 'created' | 'changed' | 'deleted';
  fileId?: string | null;
  /** Written by a scheduled run (loop guard). */
  byAi?: { scheduleId: string };
}

/** How long a path a scheduled run wrote stays marked. */
export const MARK_MS = 5 * 60_000;
const MARKS_MAX = 5000;

export class NoteEvents {
  private emitter = new EventEmitter();
  /** vaultId NUL path → the task whose run wrote it, until when. */
  private marks = new Map<string, { scheduleId: string; until: number }>();
  /** Writes carried out for a scheduled run (`asRun`): the task's id. */
  private context = new AsyncLocalStorage<string>();
  /** The task whose run is answering in this chat right now (set by the scheduler); null: none. */
  runOfChat: (chatId: string) => string | null = () => null;
  /** For tests. */
  now: () => number = () => Date.now();

  constructor() {
    this.emitter.setMaxListeners(50);
  }

  on(listener: (e: NoteEvent) => void): () => void {
    this.emitter.on('note', listener);
    return () => this.emitter.off('note', listener);
  }

  /** A tool of an answer in `chatId` is about to write `path` (a note, or a folder: everything below it). */
  aiWrite(chatId: string, vaultId: string, path: string) {
    const scheduleId = this.runOfChat(chatId);
    if (scheduleId) this.mark(scheduleId, vaultId, path);
  }

  /**
   * Carries out a write of a tool in `chatId` (a move): notes changed meanwhile – also links rewritten in other notes –
   * count as written by the scheduled run answering there (none: `fn` as it is).
   */
  asRun<T>(chatId: string, fn: () => T): T {
    const scheduleId = this.runOfChat(chatId);
    return scheduleId ? this.context.run(scheduleId, fn) : fn();
  }

  private mark(scheduleId: string, vaultId: string, path: string) {
    const t = this.now();
    if (this.marks.size >= MARKS_MAX) for (const [k, m] of this.marks) if (m.until <= t) this.marks.delete(k);
    if (this.marks.size >= MARKS_MAX) this.marks.delete(this.marks.keys().next().value!);
    this.marks.set(`${vaultId}\0${path.replace(/^\/+|\/+$/g, '')}`, { scheduleId, until: t + MARK_MS });
  }

  /** The task whose run wrote this path lately (the path itself or a folder above it). */
  private markOf(vaultId: string, path: string): string | null {
    const t = this.now();
    const parts = path.split('/');
    for (let i = parts.length; i >= 0; i--) {
      const key = `${vaultId}\0${parts.slice(0, i).join('/')}`;
      const m = this.marks.get(key);
      if (!m) continue;
      if (m.until <= t) {
        this.marks.delete(key);
        continue;
      }
      return m.scheduleId;
    }
    return null;
  }

  emit(e: NoteEvent) {
    if (!isMarkdown(e.path) || isIgnoredPath(e.path) || this.emitter.listenerCount('note') === 0) return;
    const during = this.context.getStore();
    if (during) this.mark(during, e.vaultId, e.path);
    const scheduleId = this.markOf(e.vaultId, e.path);
    const event: NoteEvent = scheduleId ? { ...e, byAi: { scheduleId } } : e;
    try {
      this.emitter.emit('note', event);
    } catch {
      // A failing listener never breaks a store.
    }
  }
}
