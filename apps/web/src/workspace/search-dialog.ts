import type { SearchHit } from '@vault/shared';
import { readUserItem, writeUserItem } from '../lib/user-storage';

/** Places listed per note in the vault search before "more places" (Q-74: the rest unfolds). */
export const PLACES_PER_NOTE = 5;

export type SearchRow =
  | { kind: 'place'; hit: SearchHit; snippet: string; nth: number | undefined; first: boolean; total: number }
  /** "n more places" of a note: picking it unfolds them. */
  | { kind: 'more'; hit: SearchHit; more: number };

/**
 * The rows of the vault search: every place of a note is its own row (the first with the note's title), like
 * Obsidian's search pane – up to PLACES_PER_NOTE, then one row that unfolds the rest (notes in `expanded`).
 */
export function searchRows(hits: SearchHit[], expanded: ReadonlySet<string>): SearchRow[] {
  return hits.flatMap((h): SearchRow[] => {
    const total = h.total ?? h.matches?.length ?? 1;
    const all = h.matches?.length ? h.matches : [{ snippet: h.snippet, nth: undefined as number | undefined }];
    const shown = expanded.has(h.path) ? all : all.slice(0, PLACES_PER_NOTE);
    const rows: SearchRow[] = shown.map((m, i) => ({ kind: 'place', hit: h, snippet: m.snippet, nth: m.nth, first: i === 0, total }));
    if (shown.length < all.length) rows.push({ kind: 'more', hit: h, more: all.length - shown.length });
    return rows;
  });
}

/** The last query of the vault search, per vault and user (Q-74: the search opens with it again). */
const lastKey = (vaultId: string) => `vault.search.${vaultId}`;
export const loadLastSearch = (vaultId: string): string => readUserItem(lastKey(vaultId)) ?? '';
export const saveLastSearch = (vaultId: string, q: string): void => writeUserItem(lastKey(vaultId), q.slice(0, 500));
