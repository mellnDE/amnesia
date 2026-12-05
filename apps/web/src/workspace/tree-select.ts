import { basename, dirname, joinPath, t, tn } from '@vault/shared';
import { foldPath } from './paste-files';
import type { TreeRow } from './tree-keys';
import { readUserItem, writeUserItem } from '../lib/user-storage';

/**
 * Multiple selection and personal sort order of the file tree (2.19, Q-27 rest), kept free of React so they can be
 * tested. Like Obsidian: Alt/Opt+click toggles a row, Shift+click selects a range (from the row clicked last), and
 * Shift+↑/↓ extend it with the keyboard. On touch screens "Auswählen" in the long-press menu starts a selection mode
 * (taps toggle).
 */

export interface TreeSelection {
  /** Selected rows (vault paths), in no particular order. */
  paths: ReadonlySet<string>;
  /** Where a range starts (the row clicked or toggled last). */
  anchor: string | null;
}

export const NO_SELECTION: TreeSelection = { paths: new Set(), anchor: null };

/** Rows that can be selected: files and folders, not the "Gesperrt – entsperren" hint rows. */
const selectable = (rows: readonly TreeRow[]) => rows.filter((r) => r.kind !== 'unlock');

/** Paths from `a` to `b` (both included) in display order; empty when one of them is not shown. */
function range(rows: readonly TreeRow[], a: string, b: string): string[] {
  const list = selectable(rows);
  const i = list.findIndex((r) => r.key === a);
  const j = list.findIndex((r) => r.key === b);
  if (i < 0 || j < 0) return [];
  return list.slice(Math.min(i, j), Math.max(i, j) + 1).map((r) => r.path);
}

/**
 * A click with a modifier on the row `key`: 'toggle' (Alt/Opt, or a tap in the selection mode) adds or removes it,
 * 'range' (Shift) selects from the anchor to it. Without an anchor the range starts at `from` (the open file's row or
 * the focused one), else it is just this row.
 */
export function clickSelect(sel: TreeSelection, rows: readonly TreeRow[], key: string, how: 'toggle' | 'range', from: string | null = null): TreeSelection {
  if (!selectable(rows).some((r) => r.key === key)) return sel;
  if (how === 'toggle') {
    const paths = new Set(sel.paths);
    if (paths.has(key)) paths.delete(key);
    else paths.add(key);
    return { paths, anchor: key };
  }
  const anchor = sel.anchor && selectable(rows).some((r) => r.key === sel.anchor) ? sel.anchor : from && selectable(rows).some((r) => r.key === from) ? from : key;
  return { paths: new Set(range(rows, anchor, key)), anchor };
}

/**
 * Shift+↑/↓ on the row `current`: the focus goes to the next/previous row and the selection reaches from the anchor
 * (the row where it started) to there. Null for other keys.
 */
export function keySelect(e: { key: string; shiftKey?: boolean; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean }, sel: TreeSelection, rows: readonly TreeRow[], current: string | null): { focus: string; sel: TreeSelection } | null {
  if (!e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return null;
  const i = rows.findIndex((r) => r.key === current);
  if (i < 0) return null;
  const step = e.key === 'ArrowDown' ? 1 : -1;
  let j = i + step;
  while (rows[j] && rows[j]!.kind === 'unlock') j += step;
  const to = rows[j];
  if (!to) return null;
  const startHere = rows[i]!.kind !== 'unlock' ? rows[i]!.key : to.key;
  const anchor = sel.paths.size && sel.anchor && rows.some((r) => r.key === sel.anchor) ? sel.anchor : startHere;
  return { focus: to.key, sel: { paths: new Set(range(rows, anchor, to.key)), anchor } };
}

/** The selection without rows that are no longer shown (deleted, renamed, inside a folder that was closed). */
export function pruneSelection(sel: TreeSelection, rows: readonly TreeRow[]): TreeSelection {
  if (!sel.paths.size) return sel;
  const shown = new Set(selectable(rows).map((r) => r.key));
  const paths = [...sel.paths].filter((p) => shown.has(p));
  if (paths.length === sel.paths.size) return sel;
  return { paths: new Set(paths), anchor: sel.anchor && shown.has(sel.anchor) ? sel.anchor : null };
}

/**
 * Selected paths without those inside a selected folder (they go with it), sorted by path. Each path looks up its
 * parent folders in a set: O(N · depth), not O(N²) – it runs on every render of a large selection.
 */
export function topLevelPaths(paths: Iterable<string>): string[] {
  const all = new Set(paths);
  const out: string[] = [];
  for (const p of all) {
    let inside = false;
    for (let d = dirname(p); d && !inside; d = dirname(d)) inside = all.has(d);
    if (!inside) out.push(p);
  }
  return out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** What an action on the row `path` acts on: the whole selection when the row is part of it, else the row alone. */
export function targetsOf(sel: TreeSelection, path: string): string[] {
  return sel.paths.has(path) && sel.paths.size > 1 ? topLevelPaths(sel.paths) : [path];
}

/* ------------------------------------------------------------------ moving and deleting several entries */

/**
 * Why moving `paths` into `folder` is refused as a whole – checked before the first step, so that nothing moves half:
 * a folder into itself, a name taken in the target (in any spelling the server takes for the same file) or twice in
 * the selection, and every refusal of a single move (`refusal`: read protection, locks; see moveRefusal).
 */
export function moveManyProblem(
  paths: readonly string[],
  folder: string,
  existing: Iterable<string>,
  refusal: (path: string) => string | null,
): string | null {
  const taken = new Set([...existing].map(foldPath));
  const names = new Set<string>();
  for (const p of paths) {
    if (folder === p || folder.startsWith(p + '/')) return t('Ein Ordner lässt sich nicht in sich selbst verschieben.');
    if (dirname(p) === folder) continue;
    const to = foldPath(joinPath(folder, basename(p)));
    if (taken.has(to) || names.has(to)) return t('Im Zielordner gibt es bereits einen Eintrag mit dem Namen „{name}“.', { name: basename(p) });
    names.add(to);
    const refused = refusal(p);
    if (refused) return paths.length > 1 ? `${basename(p)}: ${refused}` : refused;
  }
  return null;
}

/** The notice after moving or deleting several entries of which some failed: how many worked and the first error. */
export function partialMessage(kind: 'move' | 'delete', done: number, total: number, failed: { path: string; message: string }[]): string {
  const first = failed[0];
  const head =
    kind === 'move'
      ? tn(total, '{done} von {n} Element verschoben.', '{done} von {n} Elementen verschoben.', { done })
      : tn(total, '{done} von {n} Element gelöscht.', '{done} von {n} Elementen gelöscht.', { done });
  if (!first) return head;
  const more = failed.length > 1 ? ' ' + tn(failed.length - 1, '(und {n} weiterer Fehler)', '(und {n} weitere Fehler)') : '';
  return `${head} „${basename(first.path)}“: ${first.message}${more}`;
}

/* ------------------------------------------------------------------ personal sort order */

/** Sort order of the tree: 'vault' follows the vault's setting "Struktur" (alphabetical or the custom order). */
export type TreeSort = 'vault' | 'name-asc' | 'name-desc' | 'mtime-desc' | 'mtime-asc' | 'ctime-desc' | 'ctime-asc';

export const TREE_SORTS: readonly Exclude<TreeSort, 'vault'>[] = ['name-asc', 'name-desc', 'mtime-desc', 'mtime-asc', 'ctime-desc', 'ctime-asc'];

/** Menu labels, like Obsidian's "Change sort order"; the default says which order of the vault applies. */
export function treeSortLabel(sort: TreeSort, customOrder = false): string {
  switch (sort) {
    case 'vault':
      return customOrder ? t('Wie im Vault (eigene Reihenfolge)') : t('Wie im Vault (Dateiname A–Z)');
    case 'name-asc':
      return t('Dateiname (A–Z)');
    case 'name-desc':
      return t('Dateiname (Z–A)');
    case 'mtime-desc':
      return t('Bearbeitet (neu zuerst)');
    case 'mtime-asc':
      return t('Bearbeitet (alt zuerst)');
    case 'ctime-desc':
      return t('Erstellt (neu zuerst)');
    case 'ctime-asc':
      return t('Erstellt (alt zuerst)');
  }
}

const isSort = (v: unknown): v is TreeSort => v === 'vault' || (TREE_SORTS as readonly unknown[]).includes(v);

/** The sort order this user chose for the vault (per user and browser, like the open folders). */
export function loadTreeSort(vaultId: string): TreeSort {
  try {
    const v = readUserItem(`vault.treeSort.${vaultId}`);
    return isSort(v) ? v : 'vault';
  } catch {
    return 'vault';
  }
}

export function saveTreeSort(vaultId: string, sort: TreeSort): void {
  try {
    writeUserItem(`vault.treeSort.${vaultId}`, sort);
  } catch {
    /* ignore */
  }
}

interface SortNode {
  entry: { path: string; type: 'file' | 'folder'; mtime?: number; ctime?: number };
  name: string;
}

const byName = (a: SortNode, b: SortNode) => a.name.localeCompare(b.name, 'de', { numeric: true, sensitivity: 'base' });

/**
 * Comparator of a personal sort order: folders first like in Obsidian (by name; reversed for Z–A), files by name or by
 * modified/created time (ties by name). Null for 'vault' – then the vault's own order applies.
 */
export function treeComparator(sort: TreeSort): ((a: SortNode, b: SortNode) => number) | null {
  if (sort === 'vault') return null;
  const desc = sort.endsWith('-desc');
  const field = sort.startsWith('mtime') ? 'mtime' : sort.startsWith('ctime') ? 'ctime' : null;
  return (a, b) => {
    if (a.entry.type !== b.entry.type) return a.entry.type === 'folder' ? -1 : 1;
    if (!field || a.entry.type === 'folder') return sort === 'name-desc' ? byName(b, a) : byName(a, b);
    const ta = a.entry[field] ?? a.entry.mtime ?? 0;
    const tb = b.entry[field] ?? b.entry.mtime ?? 0;
    return ta !== tb ? (desc ? tb - ta : ta - tb) : byName(a, b);
  };
}
