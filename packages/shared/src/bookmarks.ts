import { z } from 'zod';

/**
 * Bookmarks like Obsidian's core plugin "Bookmarks" (2.19): the same file (`.obsidian/bookmarks.json`), the same
 * format. Items Obsidian knows: `file` (with `subpath` "#Heading" or "#^block" for headings and blocks), `folder`,
 * `search` (`query`), `group` (`title`, `items`), `graph`, `url`. Unknown types and fields are kept as they are.
 *
 * Clients never see the whole file: items pointing into read-locked paths are left out (`visibleBookmarks`). So changes
 * are sent as operations addressed in that visible view (`applyBookmarkOp`), applied to the current file on the
 * server – concurrent changes by others (or Obsidian) stay, hidden items are never touched.
 */
export const BOOKMARKS_FILE = '.obsidian/bookmarks.json';

/**
 * Bounds for changes made in the app (2.24, V1-07): entries in all (groups and their contents count) and size of the
 * file. Every change rewrites the whole file and reaches every open client. A larger file written by Obsidian is kept
 * and can still be shrunk here.
 */
export const MAX_BOOKMARKS = 1000;
export const MAX_BOOKMARKS_BYTES = 1_000_000;

/** Entries of a bookmark list, those in groups included. */
export function countBookmarks(items: unknown[]): number {
  let n = 0;
  for (const it of items) {
    n++;
    if (it && typeof it === 'object' && Array.isArray((it as { items?: unknown }).items)) n += countBookmarks((it as { items: unknown[] }).items);
  }
  return n;
}

export interface BookmarkItem {
  type: string;
  ctime?: number;
  path?: string;
  subpath?: string;
  title?: string;
  query?: string;
  url?: string;
  items?: BookmarkItem[];
  [key: string]: unknown;
}

export interface BookmarksFile {
  items: unknown[];
  [key: string]: unknown;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
export const isBookmarkItem = (v: unknown): v is BookmarkItem => isObject(v) && typeof v.type === 'string';
const isGroup = (v: unknown): v is BookmarkItem & { items: unknown[] } => isBookmarkItem(v) && v.type === 'group' && Array.isArray(v.items);

/**
 * Reads the file's text. `broken`: there is a file, but it is no valid bookmarks JSON (half written, edited by hand) –
 * it must not be overwritten with a list built from nothing.
 */
export function parseBookmarksFile(text: string | null | undefined): { file: BookmarksFile; broken: boolean } {
  if (text == null || !text.trim()) return { file: { items: [] }, broken: false };
  try {
    const v = JSON.parse(text);
    if (!isObject(v)) return { file: { items: [] }, broken: true };
    if (v.items === undefined) return { file: { ...v, items: [] }, broken: false };
    if (!Array.isArray(v.items)) return { file: { items: [] }, broken: true };
    return { file: v as BookmarksFile, broken: false };
  } catch {
    return { file: { items: [] }, broken: true };
  }
}

/** Like Obsidian: two spaces, no trailing newline. */
export const serializeBookmarks = (file: BookmarksFile): string => JSON.stringify(file, null, 2);

/** Paths an item points at (its path), for hiding and for following renames. */
const PATH_TYPES = new Set(['file', 'folder', 'heading', 'block']);
export const bookmarkPath = (item: BookmarkItem): string | null => (PATH_TYPES.has(item.type) && typeof item.path === 'string' ? item.path : null);

/** Identity of an item for addressing it: what it points at (a group by its title). */
export function bookmarkKey(item: BookmarkItem): string {
  if (item.type === 'group') return `group\u0000${item.title ?? ''}`;
  return [item.type, item.path ?? '', item.subpath ?? '', item.query ?? '', item.url ?? ''].join('\u0000');
}

/** The item is shown to this user: an object with a type, not pointing into a read-locked path. */
export type BookmarkHidden = (item: BookmarkItem) => boolean;
const shown = (v: unknown, hidden: BookmarkHidden): v is BookmarkItem => isBookmarkItem(v) && !hidden(v);

/** What a user sees: hidden items (and broken entries) left out, also inside groups. */
export function visibleBookmarks(items: unknown[], hidden: BookmarkHidden): BookmarkItem[] {
  return items.filter((v) => shown(v, hidden)).map((v) => (isGroup(v) ? { ...v, items: visibleBookmarks(v.items, hidden) } : { ...v }));
}

/* ------------------------------------------------------------------ */
/* Operations                                                          */
/* ------------------------------------------------------------------ */

const indexPath = z.array(z.number().int().min(0)).max(32);
const pathString = z.string().min(1).max(1024);
const titleString = z.string().max(500);

/** A new item from the app: only what Obsidian writes for it. */
export const newBookmarkSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('file'), path: pathString, subpath: z.string().min(2).max(500).regex(/^#/).optional(), title: titleString.optional() }),
  z.object({ type: z.literal('folder'), path: pathString, title: titleString.optional() }),
  z.object({ type: z.literal('search'), query: z.string().min(1).max(1000), title: titleString.optional() }),
  z.object({ type: z.literal('group'), title: z.string().trim().min(1).max(500) }),
]);
export type NewBookmark = z.infer<typeof newBookmarkSchema>;

export const bookmarkOpSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('add'), item: newBookmarkSchema, parent: indexPath.optional(), index: z.number().int().min(0).optional() }),
  z.object({ op: z.literal('remove'), at: indexPath.min(1), key: z.string().max(4000) }),
  z.object({ op: z.literal('rename'), at: indexPath.min(1), key: z.string().max(4000), title: titleString }),
  z.object({ op: z.literal('move'), at: indexPath.min(1), key: z.string().max(4000), parent: indexPath, index: z.number().int().min(0) }),
  /** Removes every bookmark of this file/heading/folder the user sees ("Lesezeichen entfernen"). */
  z.object({ op: z.literal('unbookmark'), type: z.enum(['file', 'folder']), path: pathString, subpath: z.string().max(500).optional() }),
]);
export type BookmarkOp = z.infer<typeof bookmarkOpSchema>;

export class BookmarkOpError extends Error {
  constructor(
    readonly code: 'gone' | 'invalid',
    message: string,
  ) {
    super(message);
  }
}

/** Indices (in `list`) of the items the user sees. */
const visibleIndices = (list: unknown[], hidden: BookmarkHidden) => list.flatMap((v, i) => (shown(v, hidden) ? [i] : []));

/** The list a visible index path of a group leads to ([] = the top level). */
function listAt(items: unknown[], parent: number[], hidden: BookmarkHidden): unknown[] | null {
  let list = items;
  for (const i of parent) {
    const real = visibleIndices(list, hidden)[i];
    const g = real === undefined ? undefined : list[real];
    if (!isGroup(g)) return null;
    list = g.items;
  }
  return list;
}

interface Located {
  list: unknown[];
  index: number;
  item: BookmarkItem;
}

function locate(items: unknown[], at: number[], key: string, hidden: BookmarkHidden): Located | null {
  const list = listAt(items, at.slice(0, -1), hidden);
  const real = list ? visibleIndices(list, hidden)[at[at.length - 1]!] : undefined;
  if (list && real !== undefined && bookmarkKey(list[real] as BookmarkItem) === key) return { list, index: real, item: list[real] as BookmarkItem };
  // Moved meanwhile (another user, Obsidian): the first visible item with that identity.
  let found: Located | null = null;
  const walk = (l: unknown[]) => {
    for (let i = 0; i < l.length && !found; i++) {
      const v = l[i];
      if (!shown(v, hidden)) continue;
      if (bookmarkKey(v) === key) found = { list: l, index: i, item: v };
      else if (isGroup(v)) walk(v.items);
    }
  };
  walk(items);
  return found;
}

/** Position in `list` for visible position `index` (at the end: after everything, hidden items included). */
function insertIndex(list: unknown[], index: number | undefined, hidden: BookmarkHidden): number {
  const vis = visibleIndices(list, hidden);
  return index === undefined || index >= vis.length ? list.length : vis[index]!;
}

const sameTarget = (v: BookmarkItem, type: string, path: string, subpath: string) =>
  (v.type === type || (type === 'file' && (v.type === 'heading' || v.type === 'block'))) && v.path === path && (v.subpath ?? '') === subpath;

/**
 * Applies one operation to the file's items (a changed copy is returned; `items` stays). `hidden` is the user's view:
 * indices count only what they see. Throws BookmarkOpError when the item is gone or the operation makes no sense.
 */
export function applyBookmarkOp(items: unknown[], op: BookmarkOp, hidden: BookmarkHidden, now = Date.now()): unknown[] {
  const next = structuredClone(items) as unknown[];
  switch (op.op) {
    case 'add': {
      const list = listAt(next, op.parent ?? [], hidden);
      if (!list) throw new BookmarkOpError('gone', 'Die Gruppe gibt es nicht mehr');
      const item: BookmarkItem = { type: op.item.type, ctime: now };
      if ('path' in op.item) item.path = op.item.path;
      if ('subpath' in op.item && op.item.subpath) item.subpath = op.item.subpath;
      if ('query' in op.item) item.query = op.item.query;
      if (op.item.type === 'group') item.items = [];
      const title = op.item.title?.trim();
      if (title) item.title = title;
      // A double click must not add it twice to the same place.
      if (item.type !== 'group' && list.some((v) => isBookmarkItem(v) && bookmarkKey(v) === bookmarkKey(item))) return next;
      list.splice(insertIndex(list, op.index, hidden), 0, item);
      return next;
    }
    case 'remove': {
      const at = locate(next, op.at, op.key, hidden);
      if (!at) throw new BookmarkOpError('gone', 'Das Lesezeichen gibt es nicht mehr');
      // A group with items the user cannot see: those stay (one level up), the rest goes.
      const keep = isGroup(at.item) ? hiddenWithin(at.item.items, hidden) : [];
      at.list.splice(at.index, 1, ...keep);
      return next;
    }
    case 'rename': {
      const at = locate(next, op.at, op.key, hidden);
      if (!at) throw new BookmarkOpError('gone', 'Das Lesezeichen gibt es nicht mehr');
      const title = op.title.trim();
      if (at.item.type === 'group' && !title) throw new BookmarkOpError('invalid', 'Eine Gruppe braucht einen Namen');
      if (title) at.item.title = title;
      else delete at.item.title;
      return next;
    }
    case 'move': {
      const at = locate(next, op.at, op.key, hidden);
      if (!at) throw new BookmarkOpError('gone', 'Das Lesezeichen gibt es nicht mehr');
      // Parent and index as the user sees the list before the move: before the item at `index` (= length: at the end).
      const target = listAt(next, op.parent, hidden);
      if (!target) throw new BookmarkOpError('gone', 'Die Gruppe gibt es nicht mehr');
      if (isGroup(at.item) && contains(at.item.items, target)) throw new BookmarkOpError('invalid', 'Eine Gruppe kann nicht in sich selbst liegen');
      let to = insertIndex(target, op.index, hidden);
      if (target === at.list && at.index < to) to--;
      at.list.splice(at.index, 1);
      target.splice(to, 0, at.item);
      return next;
    }
    case 'unbookmark': {
      const subpath = op.subpath ?? '';
      const prune = (list: unknown[]) => {
        for (let i = list.length - 1; i >= 0; i--) {
          const v = list[i];
          if (!shown(v, hidden)) continue;
          if (sameTarget(v, op.type, op.path, subpath)) list.splice(i, 1);
          else if (isGroup(v)) prune(v.items);
        }
      };
      prune(next);
      return next;
    }
  }
}

/** Items below a group the user does not see (with the hidden ones of visible subgroups). */
function hiddenWithin(list: unknown[], hidden: BookmarkHidden): unknown[] {
  return list.flatMap((v) => (!shown(v, hidden) ? [v] : isGroup(v) ? hiddenWithin(v.items, hidden) : []));
}

function contains(list: unknown[], target: unknown[]): boolean {
  if (list === target) return true;
  return list.some((v) => isGroup(v) && contains(v.items, target));
}

/* ------------------------------------------------------------------ */
/* Following the files                                                 */
/* ------------------------------------------------------------------ */

const under = (p: string, base: string) => p === base || p.startsWith(base + '/');

/** A file or folder was renamed/moved: bookmarks of it (and of everything below a folder) follow, like in Obsidian. */
export function moveBookmarkPaths(items: unknown[], from: string, to: string): { items: unknown[]; changed: boolean } {
  let changed = false;
  const walk = (list: unknown[]): unknown[] =>
    list.map((v) => {
      if (!isBookmarkItem(v)) return v;
      if (isGroup(v)) return { ...v, items: walk(v.items) };
      const p = bookmarkPath(v);
      if (p === null || !under(p, from)) return v;
      changed = true;
      return { ...v, path: to + p.slice(from.length) };
    });
  const next = walk(items);
  return { items: changed ? next : items, changed };
}

/** A file or folder was deleted: its bookmarks go (groups stay, even when empty). */
export function removeBookmarkPaths(items: unknown[], path: string): { items: unknown[]; changed: boolean } {
  let changed = false;
  const walk = (list: unknown[]): unknown[] =>
    list.flatMap((v) => {
      if (!isBookmarkItem(v)) return [v];
      if (isGroup(v)) return [{ ...v, items: walk(v.items) }];
      const p = bookmarkPath(v);
      if (p !== null && under(p, path)) {
        changed = true;
        return [];
      }
      return [v];
    });
  const next = walk(items);
  return { items: changed ? next : items, changed };
}

/* ------------------------------------------------------------------ */
/* For the client                                                      */
/* ------------------------------------------------------------------ */

/** Every visible bookmark with its index path (depth first, in display order). */
export function flattenBookmarks(items: BookmarkItem[], parent: number[] = []): { item: BookmarkItem; at: number[] }[] {
  return items.flatMap((item, i) => {
    const at = [...parent, i];
    return [{ item, at }, ...(item.type === 'group' && Array.isArray(item.items) ? flattenBookmarks(item.items, at) : [])];
  });
}

/** The user has a bookmark of this file (subpath "" = the file itself) or folder. */
export function isBookmarked(items: BookmarkItem[], type: 'file' | 'folder', path: string, subpath = ''): boolean {
  return flattenBookmarks(items).some(({ item }) => item.type !== 'group' && sameTarget(item, type, path, subpath));
}
