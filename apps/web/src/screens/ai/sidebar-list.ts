// Order and labels of the chat column (2.18.2, Q-47 and Q-54).
import { chatTagMatches, locale, t, tn } from '@vault/shared';
import { clockTime, daysAgo, toInstant } from '../../lib/date-format';
import { timeZone, zonedParts } from '../../lib/time';

/**
 * Pinned first, then by the last message, newest first – as the server lists them. The list changed in place
 * (restored from the archive, unpinned, moved) keeps this order without a reload.
 */
export function byLastUse<T extends { pinned: boolean; updatedAt: string }>(chats: readonly T[]): T[] {
  return [...chats].sort((a, b) => Number(b.pinned) - Number(a.pinned) || toInstant(b.updatedAt).getTime() - toInstant(a.updatedAt).getTime());
}

/** Chats a folder shows in the column at most (2.35): the rest is on the folder page. */
export const FOLDER_PREVIEW_MAX = 10;

/**
 * The chats a folder shows in the column (2.35, Nutzerwunsch): the first `max` (already ordered by `byLastUse`); the
 * open chat beyond them is added on its own line so it never disappears from the column. `hidden` are the rest.
 */
export function folderPreview<T extends { id: string }>(chats: readonly T[], activeId: string | null, max = FOLDER_PREVIEW_MAX): { shown: T[]; extraActive: T | null; hidden: T[]; total: number } {
  const shown = chats.slice(0, max);
  const rest = chats.slice(max);
  const extraActive = (activeId && rest.find((c) => c.id === activeId)) || null;
  return { shown, extraActive, hidden: extraActive ? rest.filter((c) => c !== extraActive) : rest, total: chats.length };
}

/** Chats of the folder page whose title holds the typed text (case-insensitive; empty = all). */
export function filterByTitle<T>(chats: readonly T[], query: string, title: (c: T) => string): T[] {
  const q = query.trim().toLocaleLowerCase();
  return q ? chats.filter((c) => title(c).toLocaleLowerCase().includes(q)) : [...chats];
}

/** Short time of a search hit: the clock today, "Gestern", else the day (with the year outside the current one). */
export function hitDate(updatedAt: string, now: Date = new Date()): string {
  const at = toInstant(updatedAt, now);
  const ago = daysAgo(at, now);
  if (ago === 0) return clockTime(at);
  if (ago === 1) return t('Gestern');
  const tz = timeZone();
  const sameYear = zonedParts(at).year === zonedParts(now).year;
  const opts: Intl.DateTimeFormatOptions = sameYear ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' };
  return new Intl.DateTimeFormat(locale(), tz ? { ...opts, timeZone: tz } : opts).format(at);
}

/** What the live region of the column says about a search: nothing without one, "Suche …" while it runs, else the count. */
export function searchAnnouncement(searching: boolean, busy: boolean, count: number): string {
  if (!searching) return '';
  if (busy) return t('Suche …');
  if (!count) return t('Keine Treffer');
  return tn(count, '1 Treffer', '{n} Treffer');
}

/**
 * A hit found only in the chat title (`messageId` null, 2.18.2, Q-94): the title split around the match the server
 * marked in its snippet, so the row marks it in the title instead of repeating the title as snippet. Null when the
 * match is not in the title (then the title stays plain).
 */
export function titleMatch(title: string, snippet: string): { before: string; match: string; after: string } | null {
  const m = /<mark>([\s\S]*?)<\/mark>/.exec(snippet);
  if (!m) return null;
  const needle = m[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const at = needle ? title.toLowerCase().indexOf(needle.toLowerCase()) : -1;
  if (at < 0) return null;
  return { before: title.slice(0, at), match: title.slice(at, at + needle.length), after: title.slice(at + needle.length) };
}

/* Tags of chats (2.19, K10). */

/** The tags in use, most used first (then by name), with their number of chats. */
export function tagCounts(chats: readonly { tags?: string[] }[]): [string, number][] {
  const n = new Map<string, number>();
  for (const c of chats) for (const tag of c.tags ?? []) n.set(tag, (n.get(tag) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

/** The chats carrying every tag of the filter (a tag also matches the tags nested below it, like Obsidian). */
export function filterByTags<T extends { tags?: string[] }>(chats: readonly T[], filter: readonly string[]): T[] {
  if (!filter.length) return [...chats];
  return chats.filter((c) => filter.every((f) => (c.tags ?? []).some((tag) => chatTagMatches(tag, f))));
}

/** "Alle auswählen" of the import: all importable chats on, or all of them off (others stay as they are). */
export function importSelection(importable: readonly { id: string }[], chosen: ReadonlySet<string>, on: boolean): Set<string> {
  const next = new Set(chosen);
  for (const c of importable) {
    if (on) next.add(c.id);
    else next.delete(c.id);
  }
  return next;
}

/** Tags in use offered in the tag dialog: not on the chat yet, starting with what is typed, at most `max`. */
export function tagSuggestions(used: readonly string[], have: readonly string[], typed: string | null, max = 12): string[] {
  return used.filter((tag) => !have.includes(tag) && (!typed || tag.startsWith(typed))).slice(0, max);
}

/**
 * A row of the column that depends on the settings (2.24: "Dateien", "Meine Apps", "Geplante Aufgaben"): while they
 * load (or the server has not said yet whether the feature is on, `enabled` null) it keeps its place as a quiet
 * placeholder, then shows or goes – it never shows up and vanishes again.
 */
export function configRowState(loading: boolean, on: boolean, enabled: boolean | null = true): 'row' | 'placeholder' | 'hidden' {
  if (loading) return 'placeholder';
  if (!on || enabled === false) return 'hidden';
  return enabled === null ? 'placeholder' : 'row';
}
