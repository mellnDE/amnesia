import type { Document } from 'yaml';
import { editBase, setViewKey } from './conditions.js';
import { fromPropertyId, parseBase, toPropertyId, type FilterNode, type SortSpec } from './engine.js';

/*
 * Changes to a .base file, each like the corresponding action in Obsidian 1.14 (BasesViewConfig /
 * BasesQuery). They edit the YAML document, so comments and unknown keys survive; the semantics are
 * checked against Obsidian itself (test/obsidian-oracle.test.ts).
 */

type Edit = (doc: Document) => void;

const viewOf = (text: string, index: number) => parseBase(text).config.views[index];

/**
 * Sorting from a column header (Obsidian's setSortProperty): the property moves to the front, NONE removes
 * it; TOGGLE (click on the header) goes none → ASC → DESC → none.
 */
export function editSort(text: string, index: number, prop: string, dir: 'ASC' | 'DESC' | 'NONE' | 'TOGGLE'): string {
  const id = toPropertyId(prop);
  const all = viewOf(text, index)?.sort ?? [];
  const current = all.find((s) => s.property === id);
  if (dir === 'TOGGLE') dir = !current ? 'ASC' : current.direction === 'ASC' ? 'DESC' : 'NONE';
  const sorts = all.filter((s) => s.property !== id);
  if (dir !== 'NONE') sorts.unshift({ property: id, direction: dir });
  return editBase(text, (doc) => setViewKey(doc, index, 'sort', sorts.length ? sorts.map((s) => ({ property: fromPropertyId(s.property), direction: s.direction })) : undefined));
}

/** The whole sort list (sort menu). */
export function editSortList(text: string, index: number, sorts: SortSpec[]): string {
  return editBase(text, (doc) => setViewKey(doc, index, 'sort', sorts.length ? sorts.map((s) => ({ property: fromPropertyId(s.property), direction: s.direction })) : undefined));
}

/** Group by a property (null: no grouping, also drops the manual order; another property empties it). */
export function editGroupBy(text: string, index: number, g: SortSpec | null): string {
  const old = viewOf(text, index);
  return editBase(text, (doc) => {
    if (!g) {
      setViewKey(doc, index, 'groupBy', undefined);
      setViewKey(doc, index, 'groupOrder', undefined);
      return;
    }
    setViewKey(doc, index, 'groupBy', { property: fromPropertyId(g.property), direction: g.direction });
    if (old?.groupBy && old.groupBy.property !== toPropertyId(g.property) && Array.isArray(old.groupOrder)) doc.setIn(['views', index, 'groupOrder'], doc.createNode([]));
  });
}

/** Manual group order (raw frontmatter values; null = automatic order). */
export function editGroupOrder(text: string, index: number, values: unknown[] | null): string {
  return editBase(text, (doc) => {
    if (values === null) return void doc.deleteIn(['views', index, 'groupOrder']);
    // A new key goes where Obsidian writes it (before "order"); an empty list is kept.
    if (!doc.hasIn(['views', index, 'groupOrder'])) setViewKey(doc, index, 'groupOrder', [0]);
    doc.setIn(['views', index, 'groupOrder'], doc.createNode(values));
  });
}

/** Shown properties. */
export function editOrder(text: string, index: number, ids: string[]): string {
  return editBase(text, (doc) => setViewKey(doc, index, 'order', ids.map((id) => fromPropertyId(toPropertyId(id)))));
}

/** Summary of a column (null removes it). */
export function editSummary(text: string, index: number, prop: string, name: string | null): string {
  const id = toPropertyId(prop);
  const next: Record<string, string> = {};
  for (const [k, v] of Object.entries(viewOf(text, index)?.summaries ?? {})) if (k !== id) next[fromPropertyId(k)] = v;
  if (name) next[fromPropertyId(id)] = name;
  return editBase(text, (doc) => setViewKey(doc, index, 'summaries', Object.keys(next).length ? next : undefined));
}

/** Limit (0/undefined: all results). */
export function editLimit(text: string, index: number, limit: number | undefined): string {
  return editBase(text, (doc) => setViewKey(doc, index, 'limit', limit && limit > 0 ? limit : undefined));
}

/** Any other view option (cardSize, image, coordinates …); undefined/null removes it. */
export function editViewOption(text: string, index: number, key: string, value: unknown): string {
  return editBase(text, (doc) => setViewKey(doc, index, key, value));
}

export function editViewFilters(text: string, index: number, filters: FilterNode | undefined): string {
  return editBase(text, (doc) => setViewKey(doc, index, 'filters', filters));
}

export function editGlobalFilters(text: string, filters: FilterNode | undefined): string {
  return editBase(text, (doc) => (filters === undefined ? doc.delete('filters') : doc.set('filters', doc.createNode(filters))));
}

export function editFormula(text: string, name: string, expr: string): string {
  // A new node: the style of the old value (e.g. the quotes of an empty formula) must not stick.
  return editBase(text, (doc) => doc.setIn(['formulas', name], doc.createNode(expr)));
}

/** Deletes a formula and its uses (order, sort, summaries, grouping) in all views, like Obsidian. */
export function editRemoveFormula(text: string, name: string): string {
  const { config } = parseBase(text);
  const id = `formula.${name}`;
  return editBase(text, (doc) => {
    doc.deleteIn(['formulas', name]);
    if (doc.hasIn(['formulas']) && !(doc.getIn(['formulas']) as any)?.items?.length) doc.deleteIn(['formulas']);
    doc.deleteIn(['properties', id]);
    config.views.forEach((v, i) => {
      if (v.order?.includes(id)) setViewKey(doc, i, 'order', v.order.filter((x) => x !== id).map(fromPropertyId));
      if (v.sort?.some((s) => s.property === id)) setViewKey(doc, i, 'sort', v.sort.filter((s) => s.property !== id).map((s) => ({ property: fromPropertyId(s.property), direction: s.direction })));
      if (v.summaries && id in v.summaries) {
        const rest = Object.fromEntries(Object.entries(v.summaries).filter(([k]) => k !== id).map(([k, x]) => [fromPropertyId(k), x]));
        setViewKey(doc, i, 'summaries', Object.keys(rest).length ? rest : undefined);
      }
      if (v.groupBy?.property === id) {
        setViewKey(doc, i, 'groupBy', undefined);
        setViewKey(doc, i, 'groupOrder', undefined);
      }
    });
  });
}

/** Display name of a property (empty removes it). Stored under the property id ("note.x") like Obsidian. */
export function editDisplayName(text: string, prop: string, name: string): string {
  const { config } = parseBase(text);
  const id = toPropertyId(prop);
  const key = config.properties[fromPropertyId(id)] && !config.properties[id] ? fromPropertyId(id) : id;
  return editBase(text, (doc) => {
    if (name) doc.setIn(['properties', key, 'displayName'], name);
    else {
      doc.deleteIn(['properties', key, 'displayName']);
      if (!(doc.getIn(['properties', key]) as any)?.items?.length) doc.deleteIn(['properties', key]);
      if (!(doc.getIn(['properties']) as any)?.items?.length) doc.deleteIn(['properties']);
    }
  });
}

const ensureViews: Edit = (doc) => {
  if (!doc.has('views')) doc.set('views', doc.createNode([]));
};

/** New view (like Obsidian: only type and name). */
export function editAddView(text: string, type: string, name: string): string {
  return editBase(text, (doc) => {
    ensureViews(doc);
    (doc.get('views') as any).add(doc.createNode({ type, name }));
  });
}

/** Copy of a view with a new name, appended at the end. */
export function editDuplicateView(text: string, index: number, name: string): string {
  return editBase(text, (doc) => {
    const copy = (doc.getIn(['views', index]) as any)?.toJSON?.() ?? {};
    (doc.get('views') as any).add(doc.createNode({ ...copy, name }));
  });
}

export function editDeleteView(text: string, index: number): string {
  return editBase(text, (doc) => doc.deleteIn(['views', index]));
}

/** Moves a view (dragging in the view list; to 0 = "default view"). */
export function editMoveView(text: string, from: number, to: number): string {
  return editBase(text, (doc) => {
    const views = doc.get('views') as any;
    if (!views?.items || from === to) return;
    const [item] = views.items.splice(from, 1);
    views.items.splice(to, 0, item);
  });
}

export function editRenameView(text: string, index: number, name: string): string {
  return editViewOption(text, index, 'name', name);
}

/** Characters Obsidian does not allow in view names (they would break ![[file.base#View]]). */
export const INVALID_VIEW_NAME = /([:#|^\\\r\n]|%%|\[\[|]])/;

/** Error message key for a view name, or null if it is valid (like Obsidian). */
export function viewNameError(names: string[], name: string, self?: string): 'empty' | 'invalid' | 'duplicate' | null {
  const n = name.trim();
  if (!n) return 'empty';
  if (INVALID_VIEW_NAME.test(n)) return 'invalid';
  if (names.some((x) => x === n && x !== self)) return 'duplicate';
  return null;
}

/** Name for a new view: base, then "base 2", "base 3" … */
export function uniqueViewName(existing: string[], base: string): string {
  const names = new Set(existing);
  if (!names.has(base)) return base;
  for (let i = 2; ; i++) if (!names.has(`${base} ${i}`)) return `${base} ${i}`;
}

/**
 * Embeds/links of a view in other notes after renaming it: "[[x.base#Alt]]" → "[[x.base#Neu]]".
 * Returns the changed text or null (only links whose subpath names the old view are touched).
 */
export function renameViewLinks(noteText: string, isTheBase: (linkpath: string) => boolean, oldName: string, newName: string): string | null {
  const norm = (s: string) => s.trim().toLowerCase();
  let changed = false;
  const out = noteText.replace(/(!?\[\[)([^\]|#\n]*)#([^\]|\n]*)((?:\|[^\]\n]*)?\]\])/g, (m, open: string, path: string, sub: string, rest: string) => {
    if (norm(sub) !== norm(oldName) || !isTheBase(path)) return m;
    changed = true;
    return `${open}${path}#${newName}${rest}`;
  });
  return changed ? out : null;
}

/**
 * What editing a cell writes, like Obsidian's updateProperty (table) and moveCardToColumn (kanban):
 * an empty value ("" or []) keeps an existing key empty (null) and leaves a missing key missing;
 * with `removeEmpty` (moving a card to "None") the key is deleted. Returns the key to use (matched
 * case-insensitively) and the new value: undefined = remove/absent.
 */
export function cellWrite(props: Record<string, unknown>, name: string, value: unknown, removeEmpty = false): { key: string; before: unknown; after: unknown } {
  const key = Object.hasOwn(props, name) ? name : (Object.keys(props).find((k) => k.toLowerCase() === name.toLowerCase()) ?? name);
  const before = Object.hasOwn(props, key) ? props[key] : undefined;
  const empty = value === null || value === undefined || value === '' || (Array.isArray(value) && !value.length);
  const after = !empty ? value : removeEmpty || before === undefined ? undefined : null;
  return { key, before, after };
}
