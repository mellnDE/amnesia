import { isMarkdown } from '@vault/shared';

/**
 * Order and pinning of tabs (2.19, Q-27 rest), kept free of React so they can be tested. Pinned tabs stay on the left
 * (narrow, with an icon), do not close by middle click, "Andere/Alle Tabs schließen" or the close shortcut, and a file
 * opened from a pinned tab goes into a new tab – like Obsidian.
 */

interface TabLike {
  pinned?: boolean;
}

/** How many tabs are pinned (they are always the first ones, see normalizePinned). */
export const pinnedCount = (tabs: readonly TabLike[]) => tabs.filter((t) => t.pinned).length;

/** Pinned tabs first (keeping their order), the active tab stays the same tab. */
export function normalizePinned<T extends TabLike>(tabs: T[], active: number): { tabs: T[]; active: number } {
  const p = pinnedCount(tabs);
  if (tabs.slice(0, p).every((t) => t.pinned)) return { tabs, active };
  const current = tabs[active];
  const next = [...tabs.filter((t) => t.pinned), ...tabs.filter((t) => !t.pinned)];
  return { tabs: next, active: current ? next.indexOf(current) : active };
}

/** The positions a tab at `i` may take: within the pinned tabs or within the others. */
export function tabRange(tabs: readonly TabLike[], i: number): [number, number] {
  const p = pinnedCount(tabs);
  return tabs[i]?.pinned ? [0, Math.max(0, p - 1)] : [p, Math.max(p, tabs.length - 1)];
}

/** Moves the tab at `from` to the position `to` (clamped to its group); the active tab stays the same tab. */
export function moveTabIn<T extends TabLike>(tabs: T[], active: number, from: number, to: number): { tabs: T[]; active: number } {
  const tab = tabs[from];
  if (!tab) return { tabs, active };
  const [lo, hi] = tabRange(tabs, from);
  const at = Math.max(lo, Math.min(hi, to));
  if (at === from) return { tabs, active };
  const current = tabs[active];
  const next = tabs.filter((_, i) => i !== from);
  next.splice(at, 0, tab);
  return { tabs: next, active: current ? next.indexOf(current) : active };
}

/** Pins or unpins the tab at `i`: it goes to the end of the pinned tabs or to the start of the others. */
export function setPinnedIn<T extends TabLike>(tabs: T[], active: number, i: number, pinned: boolean): { tabs: T[]; active: number } {
  const tab = tabs[i];
  if (!tab || !!tab.pinned === pinned) return { tabs, active };
  const changed = { ...tab, pinned: pinned || undefined } as T;
  if (!pinned) delete (changed as TabLike).pinned;
  const next = tabs.map((t, j) => (j === i ? changed : t));
  return normalizePinned(next, active);
}

/**
 * Closes the tabs `close` picks (pinned ones never): the tabs left, the new active index (the active tab if it stays,
 * else the nearest one left of it) and the closed tabs with their former index (for "Geschlossenen Tab
 * wiederherstellen").
 */
export function closeTabsWhere<T extends TabLike>(tabs: T[], active: number, close: (tab: T, i: number) => boolean): { tabs: T[]; active: number; closed: { tab: T; index: number }[] } {
  const closed: { tab: T; index: number }[] = [];
  const left: T[] = [];
  tabs.forEach((t, i) => (!t.pinned && close(t, i) ? closed.push({ tab: t, index: i }) : left.push(t)));
  if (!closed.length) return { tabs, active, closed };
  const current = tabs[active];
  let next = current ? left.indexOf(current) : -1;
  if (next < 0) {
    // The active tab closed: the nearest tab left of it that stays (else the first).
    for (let i = active - 1; i >= 0 && next < 0; i--) next = left.indexOf(tabs[i]!);
    if (next < 0) next = 0;
  }
  return { tabs: left, active: left.length ? next : 0, closed };
}

/**
 * Where a dragged tab lands (its index afterwards): the number of other tabs whose middle lies left of the pointer.
 * `mids` are the horizontal centres of all tabs in their current order.
 */
export function tabDropIndex(mids: readonly number[], from: number, x: number): number {
  let n = 0;
  mids.forEach((m, i) => {
    if (i !== from && m < x) n++;
  });
  return n;
}

/** "Zufällige Notiz öffnen" (Obsidian's core plugin "Random note"): any Markdown note but the open one, null if none. */
export function pickRandomNote(files: readonly string[], active: string | null, random: () => number = Math.random): string | null {
  const notes = files.filter((f) => isMarkdown(f));
  const others = notes.length > 1 ? notes.filter((f) => f !== active) : notes;
  if (!others.length) return null;
  return others[Math.min(others.length - 1, Math.floor(random() * others.length))]!;
}
