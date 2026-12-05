import {
  BOOKMARKS_FILE,
  MAX_BOOKMARKS,
  MAX_BOOKMARKS_BYTES,
  applyBookmarkOp,
  countBookmarks,
  bookmarkPath,
  moveBookmarkPaths,
  parseBookmarksFile,
  removeBookmarkPaths,
  serializeBookmarks,
  visibleBookmarks,
  BookmarkOpError,
  type BookmarkHidden,
  type BookmarkItem,
  type BookmarkOp,
} from '@vault/shared';
import fs from 'node:fs/promises';
import { HttpError, badRequest, conflict } from '../errors.js';
import type { VaultFS } from './vault-fs.js';

/**
 * Obsidian's bookmarks (`.obsidian/bookmarks.json`, 2.19), shared by all members of a vault and editable in Obsidian
 * itself. The file is read fresh for every request (it is small, and Obsidian may change it any time); changes are
 * serialized per vault and applied to the current file, so nothing written meanwhile by others is lost.
 */
export class BookmarkStore {
  private chains = new Map<string, Promise<unknown>>();
  /** Text last written per vault: the watcher's echo of an own write is no change. */
  private lastText = new Map<string, string | null>();
  /** Called after a change (own write or external edit) so open clients load the bookmarks again. */
  onChange: (vaultId: string) => void = () => {};

  constructor(private fsx: VaultFS) {}

  private serial<T>(vaultId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(vaultId) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    this.chains.set(
      vaultId,
      next.catch(() => {}),
    );
    return next;
  }

  /** Pause between reads of a file that looks half written (tests set 0). */
  retryMs = 150;

  /**
   * The file's text: null only when there is none (ENOENT). Any other error (no permission, EMFILE, EIO, EBUSY, a
   * symlink) is `unreadable` – never taken for "no bookmarks", or the next change would replace them all (M-1).
   */
  private async readFile(vaultId: string): Promise<{ text: string | null; unreadable: boolean }> {
    try {
      const [, abs] = await this.fsx.resolveReal(vaultId, BOOKMARKS_FILE);
      return { text: await fs.readFile(abs, 'utf8'), unreadable: false };
    } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code;
      return code === 'ENOENT' ? { text: null, unreadable: false } : { text: null, unreadable: true };
    }
  }

  private async load(vaultId: string) {
    const { text, unreadable } = await this.readFile(vaultId);
    if (unreadable) return { file: { items: [] }, broken: true, unreadable: true, empty: false, text: null };
    return { ...parseBookmarksFile(text), unreadable: false, empty: text !== null && !text.trim(), text };
  }

  /**
   * For a change: Obsidian writes the file in place (not atomically), so an empty or broken file may be its write in
   * progress – read again after a short pause before deciding. A file that stays empty holds no bookmarks.
   */
  private async loadForWrite(vaultId: string) {
    let r = await this.load(vaultId);
    for (let i = 0; i < 3 && (r.empty || r.broken); i++) {
      await new Promise((res) => setTimeout(res, this.retryMs));
      r = await this.load(vaultId);
    }
    return r;
  }

  /** The bookmarks this user sees (`hidden`: read-locked paths). `broken`: the file is no valid JSON right now. */
  async read(vaultId: string, hidden: BookmarkHidden): Promise<{ items: BookmarkItem[]; broken: boolean; unreadable?: true }> {
    const { file, broken, unreadable } = await this.load(vaultId);
    return { items: visibleBookmarks(file.items, hidden), broken, ...(unreadable ? { unreadable: true as const } : {}) };
  }

  /** Read-modify-write of the file; `fn` returns null for "nothing to change". A broken file is never overwritten. */
  /**
   * `retry`: read a half-written file again before giving up (a change of the user). Following renames/deletes runs
   * inside the vault's structure lock: it takes the file as it is, so a broken file does not slow every move (N-1).
   */
  private update(vaultId: string, fn: (items: unknown[]) => unknown[] | null, retry = false): Promise<boolean> {
    return this.serial(vaultId, async () => {
      const { file, broken, unreadable, text: before } = retry ? await this.loadForWrite(vaultId) : await this.load(vaultId);
      if (unreadable) throw new HttpError(503, 'bookmarks_unreadable', 'Die Lesezeichen-Datei ist gerade nicht lesbar – bitte gleich noch einmal versuchen');
      if (broken) throw conflict('Die Lesezeichen-Datei ist beschädigt – bitte in Obsidian oder per Hand reparieren');
      const items = fn(file.items);
      if (!items) return false;
      const text = serializeBookmarks({ ...file, items });
      // Nothing changed: no write, no reload in every client (V1-07).
      if (text === before) return false;
      // A change of the user must not grow the file past the bound (V1-07); one that shrinks it always passes.
      if (retry && text.length > MAX_BOOKMARKS_BYTES && text.length > (before?.length ?? 0)) throw bookmarksFull();
      await this.fsx.writeText(vaultId, BOOKMARKS_FILE, text);
      this.lastText.set(vaultId, text);
      this.onChange(vaultId);
      return true;
    });
  }

  /** Applies a change of the user (indices in their view) and returns their new view. */
  async apply(vaultId: string, op: BookmarkOp, hidden: BookmarkHidden): Promise<BookmarkItem[]> {
    if ((op.op === 'add' && 'path' in op.item && !validPath(op.item.path)) || (op.op === 'unbookmark' && !validPath(op.path))) throw badRequest('Ungültiger Pfad');
    try {
      await this.update(
        vaultId,
        (items) => {
          const next = applyBookmarkOp(items, op, hidden);
          // At most MAX_BOOKMARKS entries (V1-07): only adding is refused, so a list over it can still be cleaned up.
          if (op.op === 'add' && countBookmarks(next) > MAX_BOOKMARKS) throw bookmarksFull();
          return next;
        },
        true,
      );
    } catch (e) {
      if (e instanceof BookmarkOpError) throw e.code === 'gone' ? new HttpError(409, 'bookmark_gone', e.message) : badRequest(e.message);
      throw e;
    }
    return (await this.read(vaultId, hidden)).items;
  }

  /** A file or folder of the vault was renamed or moved in the app: its bookmarks follow. */
  movePaths(vaultId: string, from: string, to: string): Promise<boolean> {
    return this.update(vaultId, (items) => {
      const r = moveBookmarkPaths(items, from, to);
      return r.changed ? r.items : null;
    }).catch(() => false);
  }

  /** A file or folder was deleted in the app: its bookmarks go. */
  removePaths(vaultId: string, path: string): Promise<boolean> {
    return this.update(vaultId, (items) => {
      const r = removeBookmarkPaths(items, path);
      return r.changed ? r.items : null;
    }).catch(() => false);
  }

  /** The watcher saw the file change: clients reload unless it is the echo of an own write. */
  async externalChange(vaultId: string): Promise<void> {
    const { text } = await this.readFile(vaultId);
    // Only an own write is remembered (K-1): a read in between must not swallow Obsidian's change.
    if (this.lastText.has(vaultId) && this.lastText.get(vaultId) === text) return;
    this.lastText.delete(vaultId);
    this.onChange(vaultId);
  }

  forget(vaultId: string) {
    this.lastText.delete(vaultId);
    this.chains.delete(vaultId);
  }
}

/** 413 when a change would exceed the bookmark bounds (V1-07). */
const bookmarksFull = () => new HttpError(413, 'bookmarks_full', 'Zu viele Lesezeichen (höchstens 1000) – bitte zuerst welche entfernen', { max: MAX_BOOKMARKS, maxBytes: MAX_BOOKMARKS_BYTES });

/** Hidden for this user: points into a read-locked path. */
export function bookmarkHidden(locked: (path: string) => boolean): BookmarkHidden {
  return (item) => {
    const p = bookmarkPath(item);
    return p !== null && locked(p);
  };
}

/** A vault path as Obsidian writes it: relative, "/" separated, no "." or ".." parts. */
function validPath(p: string): boolean {
  return !p.startsWith('/') && !p.includes('\\') && !p.split('/').some((s) => s === '' || s === '.' || s === '..');
}
