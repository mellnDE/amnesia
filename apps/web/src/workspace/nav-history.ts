import type { TreeEntry } from '@vault/shared';
import { readUserItem, writeUserItem } from '../lib/user-storage';
import { isViewPath } from './view-tabs';

/**
 * Navigation memory of the workspace (2.18.2): the back/forward history of each tab (Q-26), the recently opened
 * files for the quick switcher (Q-23), closed tabs to restore (Q-27) and whether the sidebars are open (Q-30).
 * Pure helpers; the store keeps the state.
 */

/** A file in a tab's history: the stable id follows renames by other users. */
export interface NavEntry {
  path: string;
  id?: string;
}

/** Back stack (oldest first, the newest last) and forward stack (the next one last) of a tab. */
export interface TabHistory {
  back?: NavEntry[];
  forward?: NavEntry[];
}

/** Entries kept per direction (Obsidian keeps a similar short list). */
export const HISTORY_LIMIT = 50;

/** The tab leaves `from` for another file: `from` goes onto the back stack, the forward stack is gone (like a browser). */
export function leaveFor(h: TabHistory, from: NavEntry): Required<TabHistory> {
  const back = [...(h.back ?? []), { path: from.path, ...(from.id ? { id: from.id } : {}) }].slice(-HISTORY_LIMIT);
  return { back, forward: [] };
}

/**
 * One step back or forward from `current`. Returns the file to show and the tab's new history, null when there is
 * nothing in that direction.
 */
export function step(h: TabHistory, current: NavEntry, dir: 'back' | 'forward'): { to: NavEntry; history: Required<TabHistory> } | null {
  const from = [...((dir === 'back' ? h.back : h.forward) ?? [])];
  const to = from.pop();
  if (!to) return null;
  const other = [...((dir === 'back' ? h.forward : h.back) ?? []), { path: current.path, ...(current.id ? { id: current.id } : {}) }].slice(-HISTORY_LIMIT);
  return { to, history: dir === 'back' ? { back: from, forward: other } : { back: other, forward: from } };
}

/** Follows renames (by file id) and drops files that are gone; neighbours that became the same file collapse. */
function remapList(list: NavEntry[] | undefined, entries: Map<string, TreeEntry>, byId: Map<string, string>, current: string, nearCurrentLast: boolean): NavEntry[] {
  const out: NavEntry[] = [];
  for (const e of list ?? []) {
    // View tabs (2.19, task overview) are no files: they stay.
    const path = entries.has(e.path) || isViewPath(e.path) ? e.path : e.id && byId.has(e.id) ? byId.get(e.id)! : null;
    if (!path) continue;
    if (out[out.length - 1]?.path === path) continue;
    const id = entries.get(path)?.id ?? e.id;
    out.push({ path, ...(id ? { id } : {}) });
  }
  // The step next to the current file must lead somewhere else.
  if (nearCurrentLast) while (out[out.length - 1]?.path === current) out.pop();
  return out;
}

/** The history of a tab after a tree change: renamed files keep their place under the new path, deleted ones leave. */
export function remapHistory(h: TabHistory, current: string, entries: Map<string, TreeEntry>, byId: Map<string, string>): TabHistory {
  if (!h.back?.length && !h.forward?.length) return {};
  return { back: remapList(h.back, entries, byId, current, true), forward: remapList(h.forward, entries, byId, current, true) };
}

/* ------------------------------------------------------------------ */
/* Recently opened files (quick switcher)                               */
/* ------------------------------------------------------------------ */

export const RECENT_LIMIT = 50;

/** `file` was opened: it moves to the front. */
export function touchRecentList(list: NavEntry[], file: NavEntry): NavEntry[] {
  return [{ path: file.path, ...(file.id ? { id: file.id } : {}) }, ...list.filter((e) => e.path !== file.path)].slice(0, RECENT_LIMIT);
}

/** The recent files after a tree change: renamed ones follow their id, deleted ones leave (Q-23 review). */
export function remapRecent(list: NavEntry[], entries: Map<string, TreeEntry>, byId: Map<string, string>): NavEntry[] {
  const out: NavEntry[] = [];
  const seen = new Set<string>();
  for (const e of list) {
    const path = entries.has(e.path) ? e.path : e.id && byId.has(e.id) ? byId.get(e.id)! : null;
    if (!path || seen.has(path)) continue;
    seen.add(path);
    const id = entries.get(path)?.id ?? e.id;
    out.push({ path, ...(id ? { id } : {}) });
  }
  return out;
}

/**
 * Files of the quick switcher without a query, like Obsidian: the recently opened ones first (newest first), then the
 * rest alphabetically; the file open right now comes last (you want to switch away from it).
 */
export function switcherDefaultOrder(files: string[], recent: string[], current: string | null, limit = 50): string[] {
  const have = new Set(files);
  const recentHere = recent.filter((p) => have.has(p) && p !== current);
  const seen = new Set(recentHere);
  const rest = files.filter((p) => !seen.has(p) && p !== current);
  const list = [...recentHere, ...rest].slice(0, current && have.has(current) ? limit - 1 : limit);
  return current && have.has(current) ? [...list, current] : list;
}

/* ------------------------------------------------------------------ */
/* Browser storage (per user and device; never fails)                  */
/* ------------------------------------------------------------------ */

function readJson<T>(base: string): T | null {
  try {
    return JSON.parse(readUserItem(base) ?? 'null') as T | null;
  } catch {
    return null;
  }
}
const writeJson = (base: string, value: unknown) => writeUserItem(base, JSON.stringify(value));

/** Per signed-in user (user-storage: `<base>@<userId>`, the old per-browser value is taken over). */
const recentKey = (vaultId: string) => `vault.recent.${vaultId}`;
export function loadRecent(vaultId: string): NavEntry[] {
  const v = readJson<unknown>(recentKey(vaultId));
  if (!Array.isArray(v)) return [];
  return v.flatMap((e): NavEntry[] => {
    if (typeof e === 'string') return [{ path: e }];
    if (e && typeof e === 'object' && typeof (e as NavEntry).path === 'string') {
      const { path, id } = e as NavEntry;
      return [{ path, ...(typeof id === 'string' ? { id } : {}) }];
    }
    return [];
  });
}
export function saveRecent(vaultId: string, list: NavEntry[]) {
  writeJson(recentKey(vaultId), list);
}

export interface SidebarState {
  left: boolean;
  right: boolean;
}
const SIDEBAR_KEY = 'vault.sidebars';

/**
 * Sidebars when a vault opens: on a phone both closed (they are overlays there), otherwise as the user left them –
 * the first time the left one open, the right one only on a wide window.
 */
export function initialSidebars(mobile: boolean, width: number): SidebarState {
  if (mobile) return { left: false, right: false };
  const saved = readJson<Partial<SidebarState>>(SIDEBAR_KEY);
  return { left: typeof saved?.left === 'boolean' ? saved.left : true, right: typeof saved?.right === 'boolean' ? saved.right : width > 1200 };
}
export function saveSidebars(state: SidebarState) {
  writeJson(SIDEBAR_KEY, state);
}
