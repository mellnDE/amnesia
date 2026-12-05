import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage, type BookmarkItem } from '@vault/shared';
import { ApiError } from '@vault/api-client';

// 2.19 (U-K, bookmarks): display, rows, keyboard, dragging targets and the actions on the list. The server is stubbed.
const api = vi.hoisted(() => ({ bookmarks: vi.fn(), bookmarkOp: vi.fn() }));
const toast = vi.hoisted(() => vi.fn());
const toastError = vi.hoisted(() => vi.fn());
const openExternal = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/connection', () => ({ api, IS_NATIVE: false }));
vi.mock('../src/lib/store', () => ({ toast, toastError, useApp: { getState: () => ({ user: { id: 'u1' } }) } }));
vi.mock('../src/lib/util', () => ({ openExternal, formatShortcut: (s: string) => s, isMac: () => false }));

const bm = await import('../src/workspace/bookmarks');
const { beforeReveal } = await import('../src/workspace/tree-reveal');
const { treePaths } = await import('../src/workspace/BookmarksPanel');

const items: BookmarkItem[] = [
  { type: 'file', path: 'Projekt Gartenhaus.md' },
  { type: 'group', title: 'Garten', items: [{ type: 'file', path: 'Garten/Fundament.md', subpath: '#Kosten' }, { type: 'search', query: 'tag:#offen' }, { type: 'group', title: 'Beete', items: [{ type: 'folder', path: 'Tagebuch' }] }] },
  { type: 'file', path: 'Notiz.md', subpath: '#^abc123' },
  { type: 'file', path: 'Bild.png', title: 'Mein Bild' },
  { type: 'url', url: 'https://obsidian.md' },
  { type: 'graph' },
  { type: 'canvas-thing' },
];

function fakeStore(over: Record<string, unknown> = {}) {
  const state = {
    vault: { id: 'v1' },
    perms: { write: true },
    entries: new Map<string, unknown>([['Projekt Gartenhaus.md', {}], ['Garten/Fundament.md', {}], ['Tagebuch', {}], ['Notiz.md', {}]]),
    openFile: vi.fn(),
    setModal: vi.fn(),
    setLeft: vi.fn(),
    ...over,
  };
  return { getState: () => state, state } as any;
}

beforeEach(() => {
  // Importing the panel (UI modules) may pick the language of the environment: the messages are checked in German.
  setLanguage('de');
  for (const f of [api.bookmarks, api.bookmarkOp, toast, toastError, openExternal]) f.mockReset();
  bm.useBookmarks.setState({ vaultId: null, items: [], loaded: false, broken: false, unreadable: false });
});

describe('display', () => {
  it('kind and label per type, like the preview ("Note › Heading")', () => {
    expect(items.map(bm.bookmarkKind)).toEqual(['file', 'group', 'block', 'file', 'url', 'graph', 'other']);
    expect(bm.bookmarkKind(items[1]!.items![0]!)).toBe('heading');
    expect(bm.bookmarkKind(items[1]!.items![1]!)).toBe('search');
    expect(bm.bookmarkKind({ type: 'heading', path: 'A.md' })).toBe('heading');
    expect(bm.bookmarkLabel(items[0]!)).toBe('Projekt Gartenhaus');
    expect(bm.bookmarkLabel(items[1]!.items![0]!)).toBe('Fundament › Kosten');
    expect(bm.bookmarkLabel(items[1]!.items![1]!)).toBe('tag:#offen');
    expect(bm.bookmarkLabel(items[2]!)).toBe('Notiz › ^abc123');
    expect(bm.bookmarkLabel(items[3]!)).toBe('Mein Bild');
    expect(bm.bookmarkLabel({ type: 'file', path: 'Bild.png' })).toBe('Bild.png');
    expect(bm.bookmarkLabel(items[4]!)).toBe('https://obsidian.md');
    expect(bm.bookmarkLabel(items[6]!)).toBe('canvas-thing');
  });

  it('missing: a file or folder not in the vault; searches, groups and links never', () => {
    const entries = fakeStore().state.entries;
    expect(items.map((i) => bm.bookmarkMissing(i, entries))).toEqual([false, false, false, true, false, false, false]);
  });
});

describe('rows, keyboard, dragging', () => {
  const all = new Set<string>();
  it('rows in display order with depth and index path; a collapsed group hides its items', () => {
    expect(bm.bookmarkRows(items, all).map((r) => `${r.key}:${r.depth}`)).toEqual(['0:0', '1:0', '1.0:1', '1.1:1', '1.2:1', '1.2.0:2', '2:0', '3:0', '4:0', '5:0', '6:0']);
    expect(bm.groupId(items, [1, 2])).toBe('Garten/Beete');
    expect(bm.bookmarkRows(items, new Set(['Garten'])).map((r) => r.key)).toEqual(['0', '1', '2', '3', '4', '5', '6']);
    expect(bm.bookmarkRows(items, new Set(['Garten/Beete'])).map((r) => r.key)).toContain('1.2');
    expect(bm.bookmarkRows(items, new Set(['Garten/Beete'])).map((r) => r.key)).not.toContain('1.2.0');
  });

  it('keyboard like a tree: ↑/↓, Home/End, → opens/enters a group, ← closes/goes up, Enter opens or toggles', () => {
    const rows = bm.bookmarkRows(items, all);
    const key = (k: string, at: string, collapsed = all) => bm.bookmarkKeyAction({ key: k }, bm.bookmarkRows(items, collapsed), at, collapsed, items);
    expect(key('ArrowDown', '0')).toEqual({ focus: '1' });
    expect(key('ArrowUp', '0')).toEqual({ focus: '0' });
    expect(key('End', '0')).toEqual({ focus: rows.at(-1)!.key });
    expect(key('Home', '3')).toEqual({ focus: '0' });
    expect(key('ArrowRight', '1')).toEqual({ focus: '1.0' });
    expect(key('ArrowRight', '1', new Set(['Garten']))).toEqual({ toggle: 'Garten' });
    expect(key('ArrowLeft', '1')).toEqual({ toggle: 'Garten' });
    expect(key('ArrowLeft', '1.2.0')).toEqual({ focus: '1.2' });
    expect(key('ArrowLeft', '0')).toBeNull();
    expect(key('Enter', '1')).toEqual({ toggle: 'Garten' });
    expect(key('Enter', '2')).toEqual({ open: '2' });
    expect(key('x', '2')).toBeNull();
  });

  it('drop targets: before/after a row, into a group at its end; never into itself', () => {
    expect(bm.bookmarkDropTarget([0], [2], 'before')).toEqual({ parent: [], index: 2 });
    expect(bm.bookmarkDropTarget([0], [1, 1], 'after')).toEqual({ parent: [1], index: 2 });
    expect(bm.bookmarkDropTarget(null, [1], 'into')).toEqual({ parent: [1], index: Number.MAX_SAFE_INTEGER });
    expect(bm.bookmarkDropTarget([1], [1, 2], 'into')).toBeNull();
    expect(bm.bookmarkDropTarget([1], [1, 0], 'before')).toBeNull();
    expect(bm.bookmarkDropTarget([1], [1], 'into')).toBeNull();
    // A group dropped next to itself is allowed (no move inside itself).
    expect(bm.bookmarkDropTarget([1], [1], 'after')).toEqual({ parent: [], index: 2 });
  });
});

describe('dragging from the file tree (M-2)', () => {
  const data = (d: Record<string, string>) => ({ getData: (k: string) => d[k] ?? '' });
  const entries = new Map([['Ordner', { type: 'folder' }], ['Ordner/A.md', { type: 'file' }], ['B.md', { type: 'file' }], ['Zweiter', { type: 'folder' }]]);
  it('a mixed selection: every entry with its own kind from the tree', () => {
    const d = data({ 'application/x-vault-path': 'B.md', 'application/x-vault-type': 'file', 'application/x-vault-paths': JSON.stringify(['Ordner', 'B.md', 'Zweiter']) });
    expect(treePaths(d, entries)).toEqual([
      { path: 'Ordner', type: 'folder' },
      { path: 'B.md', type: 'file' },
      { path: 'Zweiter', type: 'folder' },
    ]);
  });
  it('one row: its kind; not in the tree (yet): the type the drag carries', () => {
    expect(treePaths(data({ 'application/x-vault-path': 'Ordner', 'application/x-vault-type': 'folder' }), entries)).toEqual([{ path: 'Ordner', type: 'folder' }]);
    expect(treePaths(data({ 'application/x-vault-path': 'Neu', 'application/x-vault-type': 'folder' }), entries)).toEqual([{ path: 'Neu', type: 'folder' }]);
    expect(treePaths(data({}), entries)).toEqual([]);
  });
});

describe('actions', () => {
  it('opens a file, a heading or block at its place, a search with its query, a folder in the tree', () => {
    const store = fakeStore();
    const s = store.state;
    bm.openBookmark(store, items[0]!);
    expect(s.openFile).toHaveBeenLastCalledWith('Projekt Gartenhaus.md', { newTab: undefined });
    bm.openBookmark(store, items[1]!.items![0]!, { newTab: true });
    expect(s.openFile).toHaveBeenLastCalledWith('Garten/Fundament.md', { newTab: true, heading: 'Kosten' });
    bm.openBookmark(store, items[2]!);
    expect(s.openFile).toHaveBeenLastCalledWith('Notiz.md', { newTab: undefined, heading: '^abc123' });
    bm.openBookmark(store, items[1]!.items![1]!);
    expect(s.setModal).toHaveBeenLastCalledWith('search', 'tag:#offen');
    bm.openBookmark(store, items[5]!);
    // 2.20: the graph view is a tab.
    expect(s.openFile).toHaveBeenLastCalledWith(':graph', { newTab: true });
    bm.openBookmark(store, items[4]!);
    expect(openExternal).toHaveBeenCalledWith('https://obsidian.md');
    bm.openBookmark(store, { type: 'url', url: 'javascript:alert(1)' });
    expect(openExternal).toHaveBeenCalledTimes(1);
    // A folder: the "Dateien" tab comes to the front, the tree shows it.
    bm.useLeftTab.setState({ tab: 'bookmarks' });
    const seen: string[] = [];
    const spy = () => seen.push('reveal');
    beforeReveal.add(spy);
    bm.openBookmark(store, items[1]!.items![2]!.items![0]!);
    beforeReveal.delete(spy);
    expect(s.setLeft).toHaveBeenCalledWith(true);
    expect(bm.useLeftTab.getState().tab).toBe('files');
    expect(seen).toEqual(['reveal']);
    // Gone: a hint, nothing opened.
    s.openFile.mockClear();
    bm.openBookmark(store, items[3]!);
    expect(s.openFile).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith('Die Datei gibt es nicht mehr', 'error');
  });

  it('toggle: sets the bookmark when there is none, removes every one of it otherwise; readers never', async () => {
    const store = fakeStore();
    api.bookmarks.mockResolvedValue({ items: [], broken: false });
    api.bookmarkOp.mockImplementation(async (_v: string, op: any) => (op.op === 'add' ? [{ type: 'file', path: op.item.path, ...(op.item.subpath ? { subpath: op.item.subpath } : {}) }] : []));
    await bm.toggleBookmark(store, { type: 'file', path: 'A.md' });
    expect(api.bookmarks).toHaveBeenCalledWith('v1');
    expect(api.bookmarkOp).toHaveBeenLastCalledWith('v1', { op: 'add', item: { type: 'file', path: 'A.md' } });
    expect(bm.hasBookmark({ type: 'file', path: 'A.md' })).toBe(true);
    expect(bm.hasBookmark({ type: 'file', path: 'A.md', subpath: '#H' })).toBe(false);
    await bm.toggleBookmark(store, { type: 'file', path: 'A.md' });
    expect(api.bookmarkOp).toHaveBeenLastCalledWith('v1', { op: 'unbookmark', type: 'file', path: 'A.md' });
    expect(bm.useBookmarks.getState().items).toEqual([]);
    await bm.toggleBookmark(store, { type: 'file', path: 'A.md', subpath: '#H' });
    expect(api.bookmarkOp).toHaveBeenLastCalledWith('v1', { op: 'add', item: { type: 'file', path: 'A.md', subpath: '#H' } });
    await bm.toggleBookmark(store, { type: 'folder', path: 'Ordner' });
    expect(api.bookmarkOp).toHaveBeenLastCalledWith('v1', { op: 'add', item: { type: 'folder', path: 'Ordner' } });
    api.bookmarkOp.mockClear();
    await bm.toggleBookmark(fakeStore({ perms: { write: false } }), { type: 'file', path: 'A.md' });
    expect(api.bookmarkOp).not.toHaveBeenCalled();
  });

  it('a broken file is not changed; an item gone meanwhile loads the list again', async () => {
    const store = fakeStore();
    bm.useBookmarks.setState({ vaultId: 'v1', items: [], loaded: true, broken: true });
    await bm.toggleBookmark(store, { type: 'file', path: 'A.md' });
    expect(api.bookmarkOp).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith(expect.stringContaining('beschädigt'), 'error');
    bm.useBookmarks.setState({ broken: false });
    api.bookmarkOp.mockRejectedValue(new ApiError(409, 'bookmark_gone', 'Das Lesezeichen gibt es nicht mehr'));
    api.bookmarks.mockResolvedValue({ items: [{ type: 'file', path: 'Neu.md' }], broken: false });
    expect(await bm.changeBookmarks(store, { op: 'remove', at: [0], key: 'x' })).toBe(false);
    expect(toastError).toHaveBeenCalled();
    await vi.waitFor(() => expect(bm.useBookmarks.getState().items).toEqual([{ type: 'file', path: 'Neu.md' }]));
  });

  it('an older answer never replaces a newer list', async () => {
    let first!: (v: unknown) => void;
    api.bookmarks.mockImplementationOnce(() => new Promise((r) => (first = r))).mockResolvedValueOnce({ items: [{ type: 'file', path: 'Neu.md' }], broken: false });
    const a = bm.loadBookmarks('v1');
    await bm.loadBookmarks('v1');
    first({ items: [{ type: 'file', path: 'Alt.md' }], broken: false });
    await a;
    expect(bm.useBookmarks.getState().items).toEqual([{ type: 'file', path: 'Neu.md' }]);
  });
});
