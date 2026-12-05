/// <reference types="node" />
import { beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { setLanguage, type BookmarkItem } from '@vault/shared';

/** 2.19.1, B-15: the bookmarks tab (and with it the whole row) only exists while there is something to show. */

const api = vi.hoisted(() => ({ bookmarks: vi.fn(), bookmarkOp: vi.fn() }));
const toast = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/connection', () => ({ api, IS_NATIVE: false }));
vi.mock('../src/lib/store', () => ({ toast, toastError: vi.fn(), useApp: { getState: () => ({ user: { id: 'u1' } }) } }));
vi.mock('../src/lib/util', () => ({ openExternal: vi.fn(), formatShortcut: (s: string) => s, isMac: () => false }));
const saved = new Map<string, string>();
(globalThis as any).localStorage = { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v), removeItem: (k: string) => void saved.delete(k) };

const bm = await import('../src/workspace/bookmarks');

const ITEM: BookmarkItem = { type: 'file', path: 'Notiz.md' };
const fakeStore = () => ({ getState: () => ({ vault: { id: 'v1' }, perms: { write: true } }) }) as any;
const set = (o: Partial<ReturnType<typeof bm.useBookmarks.getState>>) => bm.useBookmarks.setState({ vaultId: 'v1', items: [], loaded: true, broken: false, unreadable: false, ...o });
const row = () => bm.leftTabsShown(bm.useBookmarks.getState(), 'v1');

beforeEach(() => {
  setLanguage('de');
  api.bookmarks.mockReset();
  api.bookmarkOp.mockReset();
  toast.mockReset();
  bm.useBookmarks.setState({ vaultId: null, items: [], loaded: false, broken: false, unreadable: false });
  bm.useLeftTab.setState({ tab: 'files' });
});

describe('when the row is there', () => {
  it('no bookmarks: no row at all, not even "Dateien"', () => {
    set({});
    expect(row()).toBe(false);
  });

  it('not loaded yet: no row, even though the list of a bookmarks vault may follow (nothing flashes)', () => {
    set({ loaded: false, items: [ITEM] });
    expect(row()).toBe(false);
  });

  it('the list of another vault (just switched): no row', () => {
    set({ vaultId: 'v2', items: [ITEM] });
    expect(row()).toBe(false);
  });

  it('with bookmarks: both tabs', () => {
    set({ items: [ITEM] });
    expect(row()).toBe(true);
  });

  it('a damaged or unreadable file: the row stays, so the hint can be reached', () => {
    set({ broken: true });
    expect(row()).toBe(true);
    set({ broken: true, unreadable: true });
    expect(row()).toBe(true);
    set({ unreadable: true });
    expect(row()).toBe(true);
  });
});

describe('back to the files', () => {
  it('the last bookmark removed while the tab is open: the tree is shown and the tab is "files"', async () => {
    set({ items: [ITEM] });
    bm.useLeftTab.setState({ tab: 'bookmarks' });
    api.bookmarkOp.mockResolvedValue([]);
    await bm.changeBookmarks(fakeStore(), { op: 'remove', at: [0], key: 'file|Notiz.md' } as any);
    expect(bm.useLeftTab.getState().tab).toBe('files');
    expect(row()).toBe(false);
  });

  it('removing one of several keeps the open tab', async () => {
    set({ items: [ITEM, { type: 'file', path: 'B.md' }] });
    bm.useLeftTab.setState({ tab: 'bookmarks' });
    api.bookmarkOp.mockResolvedValue([ITEM]);
    await bm.changeBookmarks(fakeStore(), { op: 'remove', at: [1], key: 'file|B.md' } as any);
    expect(bm.useLeftTab.getState().tab).toBe('bookmarks');
  });

  it('saved tab "bookmarks" on a vault without any: files once the list has loaded, the saved tab stays for other vaults', async () => {
    bm.useLeftTab.setState({ tab: 'bookmarks' });
    api.bookmarks.mockResolvedValue({ items: [], broken: false });
    const load = bm.loadBookmarks('v1');
    // Loading: the store keeps the choice, the panel shows the tree meanwhile.
    expect(bm.useLeftTab.getState().tab).toBe('bookmarks');
    expect(bm.shownLeftTab('bookmarks', bm.leftTabsShown(bm.useBookmarks.getState(), 'v1'))).toBe('files');
    await load;
    expect(bm.useLeftTab.getState().tab).toBe('files');
  });

  it('the saved tab really stays "bookmarks" when a vault without any falls back to the tree', async () => {
    bm.useLeftTab.getState().set('bookmarks');
    api.bookmarks.mockResolvedValue({ items: [], broken: false });
    await bm.loadBookmarks('v1');
    expect(bm.useLeftTab.getState().tab).toBe('files');
    // The next vault (or visit) reads what was saved.
    bm.restoreLeftTab();
    expect(bm.useLeftTab.getState().tab).toBe('bookmarks');
  });

  it('a failed first load is not "no bookmarks": the row stays with the hint, the saved tab too', async () => {
    bm.useLeftTab.getState().set('bookmarks');
    api.bookmarks.mockRejectedValue(new Error('offline'));
    await bm.loadBookmarks('v1');
    expect(row()).toBe(true);
    expect(bm.useBookmarks.getState().unreadable).toBe(true);
    expect(bm.useLeftTab.getState().tab).toBe('bookmarks');
    // Back online: the true list.
    api.bookmarks.mockResolvedValue({ items: [], broken: false });
    await bm.loadBookmarks('v1');
    expect(bm.useBookmarks.getState().unreadable).toBe(false);
    expect(row()).toBe(false);
  });

  it('a failed reload keeps the list it has, without a hint', async () => {
    set({ items: [ITEM] });
    api.bookmarks.mockRejectedValue(new Error('offline'));
    await bm.loadBookmarks('v1');
    expect(bm.useBookmarks.getState().items).toEqual([ITEM]);
    expect(bm.useBookmarks.getState().unreadable).toBe(false);
  });

  it('saved tab "bookmarks" on a vault with bookmarks: opens there after loading', async () => {
    bm.useLeftTab.setState({ tab: 'bookmarks' });
    api.bookmarks.mockResolvedValue({ items: [ITEM], broken: false });
    await bm.loadBookmarks('v1');
    expect(bm.useLeftTab.getState().tab).toBe('bookmarks');
    expect(bm.shownLeftTab('bookmarks', bm.leftTabsShown(bm.useBookmarks.getState(), 'v1'))).toBe('bookmarks');
  });

  it('a damaged file keeps the tab open', async () => {
    bm.useLeftTab.setState({ tab: 'bookmarks' });
    api.bookmarks.mockResolvedValue({ items: [], broken: true });
    await bm.loadBookmarks('v1');
    expect(bm.useLeftTab.getState().tab).toBe('bookmarks');
  });
});

describe('adding and the command', () => {
  it('the first bookmark makes the row appear, the tree stays in front', async () => {
    set({});
    api.bookmarkOp.mockResolvedValue([ITEM]);
    await bm.toggleBookmark(fakeStore(), { type: 'file', path: 'Notiz.md' });
    expect(api.bookmarkOp).toHaveBeenCalled();
    expect(row()).toBe(true);
    expect(bm.useLeftTab.getState().tab).toBe('files');
  });

  it('"Lesezeichen anzeigen" with none says so instead of doing nothing; with some it opens the tab', () => {
    set({});
    bm.showBookmarks();
    expect(toast).toHaveBeenCalledWith('Noch keine Lesezeichen');
    expect(bm.useLeftTab.getState().tab).toBe('files');
    set({ items: [ITEM] });
    bm.showBookmarks();
    expect(bm.useLeftTab.getState().tab).toBe('bookmarks');
  });
});

describe('focus when the row goes', () => {
  const doc = (active: unknown, target: { focus: ReturnType<typeof vi.fn> } | null) => ({ activeElement: active, body: 'body', querySelector: vi.fn(() => target) }) as any;
  it('focus had fallen to the page: into the tree', () => {
    const target = { focus: vi.fn() };
    const d = doc('body', target);
    bm.focusTreeIfLost(d);
    expect(d.querySelector).toHaveBeenCalledWith('#left-panel-files [role="tree"] [tabindex="0"], #left-panel-files [role="tree"]');
    expect(target.focus).toHaveBeenCalledOnce();
  });
  it('focus elsewhere stays there; no tree, no error', () => {
    const target = { focus: vi.fn() };
    bm.focusTreeIfLost(doc('editor', target));
    expect(target.focus).not.toHaveBeenCalled();
    bm.focusTreeIfLost(doc('body', null));
  });
});

describe('focus before the row goes (R6 K1)', () => {
  it('only in the row or the list', () => {
    const el = (hit: boolean) => ({ closest: vi.fn(() => (hit ? {} : null)) });
    const inside = el(true);
    expect(bm.focusInLeftTabs({ activeElement: inside } as any)).toBe(true);
    expect(inside.closest).toHaveBeenCalledWith('.left-tabs, #left-panel-bookmarks');
    expect(bm.focusInLeftTabs({ activeElement: el(false) } as any)).toBe(false);
    expect(bm.focusInLeftTabs({ activeElement: null } as any)).toBe(false);
  });
});

describe('a failed first load (R6 K2)', () => {
  const settle = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };
  it('tries once more later, and only once', async () => {
    vi.useFakeTimers();
    api.bookmarks.mockRejectedValue(new Error('offline'));
    bm.loadBookmarksFirst('v1');
    await settle();
    expect(bm.useBookmarks.getState().unreadable).toBe(true);
    expect(api.bookmarks).toHaveBeenCalledTimes(1);
    api.bookmarks.mockResolvedValue({ items: [ITEM], broken: false });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(api.bookmarks).toHaveBeenCalledTimes(2);
    expect(bm.useBookmarks.getState()).toMatchObject({ unreadable: false, items: [ITEM] });
    vi.useRealTimers();
  });
  it('no retry after a success, after leaving, or while the answer is still out', async () => {
    vi.useFakeTimers();
    api.bookmarks.mockResolvedValue({ items: [], broken: false });
    bm.loadBookmarksFirst('v1');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(api.bookmarks).toHaveBeenCalledTimes(1);
    api.bookmarks.mockReset();
    bm.useBookmarks.setState({ vaultId: null, items: [], loaded: false, broken: false, unreadable: false });
    api.bookmarks.mockRejectedValue(new Error('offline'));
    const stopAfter = bm.loadBookmarksFirst('v1');
    await settle();
    stopAfter();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(api.bookmarks).toHaveBeenCalledTimes(1);
    api.bookmarks.mockReset();
    bm.useBookmarks.setState({ vaultId: null, items: [], loaded: false, broken: false, unreadable: false });
    api.bookmarks.mockRejectedValue(new Error('offline'));
    const stopBefore = bm.loadBookmarksFirst('v1');
    stopBefore();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(api.bookmarks).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});

describe('the layout follows', () => {
  const read = (f: string) => fs.readFileSync(path.resolve(new URL('.', import.meta.url).pathname, '../src/workspace', f), 'utf8');
  const src = read('Workspace.tsx');

  it('"Lesezeichen anzeigen" goes through showBookmarks (it says when there are none)', () => {
    expect(read('commands.ts')).toMatch(/id: 'bookmarks\.show', name: t\('Lesezeichen anzeigen'\), run: \(\) => \(s\.setLeft\(true\), showBookmarks\(\)\)/);
  });

  it('the row moves the focus into the tree when it goes; the list has no loading text', () => {
    const panel = read('BookmarksPanel.tsx');
    expect(panel).toMatch(/if \(wasShown\.current && !shown\) hadFocus\.current = focusInLeftTabs\(document\)/);
    expect(panel).toMatch(/if \(wasShown\.current && !shown && hadFocus\.current\) focusTreeIfLost\(document\)/);
    expect(panel).not.toContain("t('Lade …')");
  });

  it('the row renders nothing without something to show', () => {
    const panel = read('BookmarksPanel.tsx');
    expect(panel).toContain('const shown = useBookmarks((s) => leftTabsShown(s, vaultId));');
    expect(panel).toContain('if (!shown) return null;');
  });

  it('the panel comes from the shown tab, the tree is only a tab panel when the tabs exist', () => {
    expect(src).toMatch(/const leftTab = shownLeftTab\(useLeftTab\(\(s\) => s\.tab\), leftTabsVisible\)/);
    expect(src).toMatch(/id="left-panel-files" \{\.\.\.\(leftTabsVisible \? \{ role: 'tabpanel', 'aria-labelledby': 'left-tab-files' \} : \{\}\)\}/);
  });
});
