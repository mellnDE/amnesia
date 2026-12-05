import { create } from 'zustand';
import { basename, isBookmarked, isMarkdown, noteTitle, t, type BookmarkItem, type BookmarkOp, type NewBookmark } from '@vault/shared';
import { ApiError } from '@vault/api-client';
import { api } from '../lib/connection';
import { toast, toastError } from '../lib/store';
import { openExternal } from '../lib/util';
import { readUserItem, writeUserItem } from '../lib/user-storage';
import type { WorkspaceStore } from './store';
import { beforeReveal, revealInTree } from './tree-reveal';
import { openGraphView } from './graph-open';

/**
 * Bookmarks of the open vault (2.19, like Obsidian's core plugin): the server reads and writes
 * `.obsidian/bookmarks.json` and answers with the items this user sees. Changes go as operations addressed by index
 * path in that list (`at`: [2, 0] = first item of the third, a group). Changes of others and of Obsidian arrive as a
 * new `bookmarksVersion` in the tree document's config map: the list is loaded again.
 */

interface BookmarkState {
  vaultId: string | null;
  items: BookmarkItem[];
  loaded: boolean;
  /** The file is no valid JSON right now (Obsidian writing it, edited by hand): shown, but not changed. */
  broken: boolean;
  /** The file cannot be read right now (no permission, I/O error): shown as such, not changed. */
  unreadable: boolean;
}

export const useBookmarks = create<BookmarkState>(() => ({ vaultId: null, items: [], loaded: false, broken: false, unreadable: false }));

let loading = 0;

/** Loads the list of `vaultId` (again). An answer that comes after a newer request is dropped. */
export async function loadBookmarks(vaultId: string): Promise<boolean> {
  const mine = ++loading;
  if (useBookmarks.getState().vaultId !== vaultId) useBookmarks.setState({ vaultId, items: [], loaded: false, broken: false, unreadable: false });
  try {
    const r = await api.bookmarks(vaultId);
    if (mine !== loading || useBookmarks.getState().vaultId !== vaultId) return true;
    useBookmarks.setState({ items: r.items, loaded: true, broken: r.broken, unreadable: !!r.unreadable });
    return true;
  } catch {
    // Offline: the list stays as it was (loaded again after the reconnect, when the version arrives). Without a list
    // yet nothing is known: not "no bookmarks", the row and the saved tab stay, with the hint of an unreadable file.
    if (mine === loading && !useBookmarks.getState().loaded) {
      useBookmarks.setState({ loaded: true, unreadable: true });
      return false;
    }
    return true;
  }
}

const FIRST_LOAD_RETRY_MS = 5000;

/** The first load of a vault; if it fails, once more a little later (a brief hiccup is no unreadable file). Returns the stop. */
export function loadBookmarksFirst(vaultId: string): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  void loadBookmarks(vaultId).then((ok) => {
    if (ok || stopped) return;
    timer = setTimeout(() => void loadBookmarks(vaultId), FIRST_LOAD_RETRY_MS);
  });
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}

/** Sends a change; the answer is the new list. An item changed meanwhile elsewhere: the list is loaded again. */
export async function changeBookmarks(store: WorkspaceStore, op: BookmarkOp): Promise<boolean> {
  const vaultId = store.getState().vault.id;
  const mine = ++loading;
  try {
    const items = await api.bookmarkOp(vaultId, op);
    if (mine === loading && useBookmarks.getState().vaultId === vaultId) useBookmarks.setState({ items, loaded: true, broken: false, unreadable: false });
    return true;
  } catch (e) {
    if (e instanceof ApiError && (e.code === 'bookmark_gone' || e.status === 409 || e.status === 503)) void loadBookmarks(vaultId);
    toastError(e);
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* Display                                                             */
/* ------------------------------------------------------------------ */

export type BookmarkKind = 'file' | 'heading' | 'block' | 'folder' | 'search' | 'group' | 'url' | 'graph' | 'other';

export function bookmarkKind(item: BookmarkItem): BookmarkKind {
  if (item.type === 'file' || item.type === 'heading' || item.type === 'block') {
    const sub = item.subpath ?? '';
    if (sub.startsWith('#^')) return 'block';
    if (sub.length > 1) return 'heading';
    return item.type === 'block' ? 'block' : item.type === 'heading' ? 'heading' : 'file';
  }
  if (item.type === 'folder' || item.type === 'search' || item.type === 'group' || item.type === 'url' || item.type === 'graph') return item.type;
  return 'other';
}

/** The shown name: the title, else what it points at ("Note › Heading" like the preview). */
export function bookmarkLabel(item: BookmarkItem): string {
  if (item.title) return item.title;
  const kind = bookmarkKind(item);
  const path = item.path ?? '';
  const name = isMarkdown(path) ? noteTitle(path) : basename(path);
  switch (kind) {
    case 'file':
      return name || path;
    case 'heading':
    case 'block':
      return `${name} › ${(item.subpath ?? '').replace(/^#/, '')}`;
    case 'folder':
      return basename(path) || path;
    case 'search':
      return item.query ?? '';
    case 'url':
      return item.url ?? '';
    case 'graph':
      return t('Graph');
    case 'group':
      return '';
    default:
      return item.type;
  }
}

/** It points at a file or folder that is not in the vault (any more). */
export function bookmarkMissing(item: BookmarkItem, entries: Map<string, unknown>): boolean {
  const kind = bookmarkKind(item);
  return (kind === 'file' || kind === 'heading' || kind === 'block' || kind === 'folder') && !entries.has(item.path ?? '');
}

/* ------------------------------------------------------------------ */
/* Rows, keyboard and dragging                                         */
/* ------------------------------------------------------------------ */

export interface BookmarkRow {
  item: BookmarkItem;
  at: number[];
  /** "2.0" – the row's key (index path). */
  key: string;
  depth: number;
}

/** Collapsed groups are remembered per user and vault by their titles from the top ("Garten/Beete"). */
export const groupId = (items: BookmarkItem[], at: number[]): string => {
  const titles: string[] = [];
  let list = items;
  for (const i of at) {
    const it = list[i];
    if (!it) break;
    titles.push(it.title ?? '');
    list = it.items ?? [];
  }
  return titles.join('/');
};

/** The rows shown (inside open groups), in display order. */
export function bookmarkRows(items: BookmarkItem[], collapsed: Set<string>): BookmarkRow[] {
  const rows: BookmarkRow[] = [];
  const walk = (list: BookmarkItem[], parent: number[]) =>
    list.forEach((item, i) => {
      const at = [...parent, i];
      rows.push({ item, at, key: at.join('.'), depth: parent.length });
      if (item.type === 'group' && Array.isArray(item.items) && !collapsed.has(groupId(items, at))) walk(item.items, at);
    });
  walk(items, []);
  return rows;
}

/**
 * Where a row dropped onto a row goes: before or after it, or into a group (middle of a group row: at its end).
 * Null when it would go into itself. Parent and index count the list before the move (like the server).
 */
export function bookmarkDropTarget(from: number[] | null, onto: number[], zone: 'before' | 'after' | 'into'): { parent: number[]; index: number } | null {
  const target = zone === 'into' ? { parent: onto, index: Number.MAX_SAFE_INTEGER } : { parent: onto.slice(0, -1), index: onto[onto.length - 1]! + (zone === 'after' ? 1 : 0) };
  // Into itself or below itself.
  if (from && from.length <= target.parent.length && from.every((n, i) => target.parent[i] === n)) return null;
  return target;
}

/** Keyboard in the list (role tree): ↑/↓, Home/End, → opens a group or goes into it, ← closes it or goes to its group. */
export function bookmarkKeyAction(
  e: { key: string },
  rows: BookmarkRow[],
  current: string | null,
  collapsed: Set<string>,
  items: BookmarkItem[],
): { focus?: string; toggle?: string; open?: string } | null {
  const i = Math.max(0, rows.findIndex((r) => r.key === current));
  const row = rows[i];
  if (!rows.length) return null;
  switch (e.key) {
    case 'ArrowDown':
      return { focus: rows[Math.min(rows.length - 1, i + 1)]!.key };
    case 'ArrowUp':
      return { focus: rows[Math.max(0, i - 1)]!.key };
    case 'Home':
      return { focus: rows[0]!.key };
    case 'End':
      return { focus: rows[rows.length - 1]!.key };
    case 'ArrowRight': {
      if (row?.item.type !== 'group') return null;
      const id = groupId(items, row.at);
      if (collapsed.has(id)) return { toggle: id };
      const child = rows[i + 1];
      return child && child.depth > row.depth ? { focus: child.key } : null;
    }
    case 'ArrowLeft': {
      if (!row) return null;
      if (row.item.type === 'group' && !collapsed.has(groupId(items, row.at))) return { toggle: groupId(items, row.at) };
      return row.at.length > 1 ? { focus: row.at.slice(0, -1).join('.') } : null;
    }
    case 'Enter':
    case ' ':
      if (!row) return null;
      return row.item.type === 'group' ? { toggle: groupId(items, row.at) } : { open: row.key };
    default:
      return null;
  }
}

const collapsedKey = (vaultId: string) => `vault.bookmarks.collapsed.${vaultId}`;

export function loadCollapsed(vaultId: string): Set<string> {
  try {
    const v = JSON.parse(readUserItem(collapsedKey(vaultId)) ?? '[]');
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

export function saveCollapsed(vaultId: string, collapsed: Set<string>) {
  writeUserItem(collapsedKey(vaultId), JSON.stringify([...collapsed]));
}

/* ------------------------------------------------------------------ */
/* Left sidebar tab                                                    */
/* ------------------------------------------------------------------ */

export type LeftTab = 'files' | 'bookmarks';
const TAB_KEY = 'vault.leftTab';

export const useLeftTab = create<{ tab: LeftTab; set: (tab: LeftTab) => void }>((set) => ({
  tab: 'files',
  set: (tab) => {
    writeUserItem(TAB_KEY, tab);
    set({ tab });
  },
}));

// "Im Dateibaum zeigen" from anywhere (tab menu, command, a folder bookmark): the tree's tab comes to the front.
beforeReveal.add(() => {
  if (useLeftTab.getState().tab !== 'files') useLeftTab.getState().set('files');
});

/** The tab of the last visit (per user). */
export function restoreLeftTab() {
  const v = readUserItem(TAB_KEY);
  useLeftTab.setState({ tab: v === 'bookmarks' ? 'bookmarks' : 'files' });
}

/**
 * The tab row only exists when there is something to show (2.19.1, B-15): the list of this vault is loaded and has
 * items, or the file is damaged or unreadable (the hint must stay reachable). Not while loading, so nothing flashes.
 */
export function leftTabsShown(s: Pick<BookmarkState, 'vaultId' | 'items' | 'loaded' | 'broken' | 'unreadable'>, vaultId: string): boolean {
  return s.vaultId === vaultId && s.loaded && (s.items.length > 0 || s.broken || s.unreadable);
}

/** The panel to show: the chosen tab, but the tree whenever the tab row is gone (also before the list has loaded). */
export const shownLeftTab = (tab: LeftTab, tabsShown: boolean): LeftTab => (tabsShown ? tab : 'files');

// The last bookmark removed, or the saved tab on a vault without bookmarks: back to the tree. Not written to the saved
// tab: it is per user, another vault may still have its list open there.
useBookmarks.subscribe((s) => {
  if (s.vaultId && s.loaded && !leftTabsShown(s, s.vaultId) && useLeftTab.getState().tab === 'bookmarks') useLeftTab.setState({ tab: 'files' });
});

/** The focus is in the tab row or the list (asked before they go: afterwards it has fallen to the page). */
export function focusInLeftTabs(doc: Pick<Document, 'activeElement'>): boolean {
  return !!doc.activeElement?.closest('.left-tabs, #left-panel-bookmarks');
}

/** The tab row went while it (or the list) had the focus: the focus fell to the page, it goes on in the tree. */
export function focusTreeIfLost(doc: Pick<Document, 'activeElement' | 'body' | 'querySelector'>) {
  if (doc.activeElement && doc.activeElement !== doc.body) return;
  doc.querySelector<HTMLElement>('#left-panel-files [role="tree"] [tabindex="0"], #left-panel-files [role="tree"]')?.focus();
}

/** "Lesezeichen anzeigen": with none there is no tab to bring up, so say so instead of doing nothing. */
export function showBookmarks() {
  const s = useBookmarks.getState();
  if (s.vaultId && s.loaded && !leftTabsShown(s, s.vaultId)) return void toast(t('Noch keine Lesezeichen'));
  useLeftTab.getState().set('bookmarks');
}

/* ------------------------------------------------------------------ */
/* Actions                                                             */
/* ------------------------------------------------------------------ */

/** Opens what a bookmark points at, like Obsidian. */
export function openBookmark(store: WorkspaceStore, item: BookmarkItem, opts: { newTab?: boolean } = {}) {
  const s = store.getState();
  const kind = bookmarkKind(item);
  const path = item.path ?? '';
  switch (kind) {
    case 'file':
    case 'heading':
    case 'block':
      if (!s.entries.has(path)) return void toast(t('Die Datei gibt es nicht mehr'), 'error');
      s.openFile(path, { newTab: opts.newTab, ...(kind !== 'file' ? { heading: (item.subpath ?? '').replace(/^#/, '') } : {}) });
      return;
    case 'folder':
      if (!s.entries.has(path)) return void toast(t('Den Ordner gibt es nicht mehr'), 'error');
      // Shown in the file tree: its tab comes to the front.
      revealInTree(store, path);
      return;
    case 'search':
      s.setModal('search', item.query ?? '');
      return;
    case 'graph':
      // 2.20: the graph view is a tab.
      openGraphView(store);
      return;
    case 'url':
      if (item.url && /^https?:\/\//i.test(item.url)) openExternal(item.url);
      return;
    default:
      return;
  }
}

/** What "Lesezeichen setzen/entfernen" acts on. */
export interface BookmarkTarget {
  type: 'file' | 'folder';
  path: string;
  /** "#Heading" or "#^block" for a heading or block. */
  subpath?: string;
}

export const hasBookmark = (target: BookmarkTarget): boolean => isBookmarked(useBookmarks.getState().items, target.type, target.path, target.subpath ?? '');

/** Sets the bookmark (at the end of the list, like Obsidian) or removes every bookmark of it. */
export async function toggleBookmark(store: WorkspaceStore, target: BookmarkTarget): Promise<void> {
  const s = store.getState();
  if (!s.perms.write) return;
  // The list of this vault must be known, or a second bookmark would be set instead of removing it.
  if (useBookmarks.getState().vaultId !== s.vault.id || !useBookmarks.getState().loaded) await loadBookmarks(s.vault.id);
  if (useBookmarks.getState().unreadable) return void toast(t('Die Lesezeichen-Datei ist gerade nicht lesbar – bitte gleich noch einmal versuchen'), 'error');
  if (useBookmarks.getState().broken) return void toast(t('Die Lesezeichen-Datei ist beschädigt – bitte in Obsidian oder per Hand reparieren'), 'error');
  if (hasBookmark(target)) {
    if (await changeBookmarks(store, { op: 'unbookmark', type: target.type, path: target.path, ...(target.subpath ? { subpath: target.subpath } : {}) })) toast(t('Lesezeichen entfernt'), 'success');
    return;
  }
  const item: NewBookmark = target.type === 'folder' ? { type: 'folder', path: target.path } : { type: 'file', path: target.path, ...(target.subpath ? { subpath: target.subpath } : {}) };
  if (await changeBookmarks(store, { op: 'add', item })) toast(t('Lesezeichen gesetzt'), 'success');
}

/** A bookmark dragged from the file tree: added at that place (already bookmarked there: nothing). */
export function addBookmarkAt(store: WorkspaceStore, item: NewBookmark, parent: number[], index?: number) {
  return changeBookmarks(store, { op: 'add', item, parent, ...(index !== undefined ? { index } : {}) });
}
