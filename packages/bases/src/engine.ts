import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { t } from '@vault/shared';
import { withViewBudget } from './budget.js';
import { BaseContext, EmptyScope, RowContext, SummaryScope, evaluateNode, formula, parsePropertyId, type Scope } from './evaluate.js';
import type { Node } from './expr.js';
import {
  BaseError,
  BooleanValue,
  DateValue,
  DurationValue,
  ErrorValue,
  FileValue,
  LinkValue,
  ListValue,
  NULL,
  NullValue,
  NumberValue,
  ObjectValue,
  PrimitiveValue,
  StringValue,
  UrlValue,
  Value,
  displayText,
  naturalCompare,
  type BaseFile,
} from './values.js';

/* ================= configuration ================= */

export type FilterNode = string | { and: FilterNode[] } | { or: FilterNode[] } | { not: FilterNode[] };

export interface SortSpec {
  /** Internal property id ("note.status", "file.name", "formula.x"). */
  property: string;
  direction: 'ASC' | 'DESC';
}

export interface ViewConfig {
  type: string;
  name: string;
  filters?: FilterNode;
  /** Shown properties (internal ids). */
  order?: string[];
  sort?: SortSpec[];
  groupBy?: SortSpec;
  /** Manual group order: raw values of the group property (only groups listed here are shown). */
  groupOrder?: unknown[];
  limit?: number;
  /** Summary per property (internal ids → summary name). */
  summaries?: Record<string, string>;
  /** Any other view options (columnSize, image, cardSize, coordinates …). */
  [key: string]: unknown;
}

export interface BaseConfig {
  filters?: FilterNode;
  formulas: Record<string, string>;
  /** Property configs as written (keys are usually internal ids like "note.status"). */
  properties: Record<string, { displayName?: string; [k: string]: unknown }>;
  /** Custom summary formulas (name → formula over `values`). */
  summaries: Record<string, string>;
  views: ViewConfig[];
  newItemFolder?: string;
  newItemTemplate?: string;
}

/** Core layouts; "map" is Obsidian's official Maps plugin. */
export const VIEW_TYPES = ['table', 'cards', 'list', 'kanban', 'map'] as const;

/** Internal property id: "status" → "note.status", "file" → "file.file". */
export function toPropertyId(s: string): string {
  if (s.startsWith('note.') || s.startsWith('formula.') || s.startsWith('file.')) return s;
  return s === 'file' ? 'file.file' : `note.${s}`;
}

/** Property id as written into the .base file: "note.status" → "status" (unless ambiguous). */
export function fromPropertyId(id: string): string {
  if (id.length > 5 && id.startsWith('note.')) {
    const rest = id.slice(5);
    return ['file', 'formula', 'note'].includes(rest.split('.')[0]) ? id : rest;
  }
  return id === 'file.file' ? 'file' : id;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Validates a filter tree like Obsidian (string or exactly one of and/or/not with a list). */
function checkFilter(f: unknown): FilterNode {
  if (typeof f === 'string') return f;
  if (typeof f !== 'object' || f === null) throw new BaseError(t('„Filter“ erwartet Zeichenfolge oder Objekt'));
  const keys = Object.keys(f);
  if (keys.length !== 1 || !['and', 'or', 'not'].includes(keys[0])) throw new BaseError(t('„Filter“ dürfen nur eines der folgenden Schlüsselwörter enthalten: „and“, „or“, „not“.'));
  const list = (f as Record<string, unknown>)[keys[0]];
  if (!Array.isArray(list)) throw new BaseError(t('„{conjunction}“ Filter muss eine Liste sein', { conjunction: keys[0] }));
  return { [keys[0]]: list.map(checkFilter) } as FilterNode;
}

function parseView(raw: unknown, index: number): ViewConfig {
  if (!isObj(raw)) throw new BaseError(t('Elemente einer „Sicht“ müssen YAML-Objekte sein, Element {index} ist keines', { index }));
  const name = raw.name;
  if (!name || typeof name !== 'string') throw new BaseError(t('„Name“ in Sicht {index} fehlt oder ist ungültig', { index }));
  const type = raw.type;
  if (!type) throw new BaseError(t('„{key}“ ist erforderlich in Sicht „{viewName}“', { key: 'type', viewName: name }));
  if (typeof type !== 'string') throw new BaseError(t('„{key}“ muss vom Typ {type} sein in Sicht „{viewName}“', { key: 'type', type: 'string', viewName: name }));
  const view: ViewConfig = { type, name };
  for (const [key, value] of Object.entries(raw)) {
    switch (key) {
      case 'type':
      case 'name':
        break;
      case 'filters':
        try {
          view.filters = checkFilter(value);
        } catch (e) {
          throw new BaseError(t('Filter in Sicht „{viewName}“ konnten nicht aufgelöst werden: {message}', { viewName: name, message: (e as Error).message }));
        }
        break;
      case 'groupBy': {
        if (!isObj(value) || !Object.hasOwn(value, 'property') || !Object.hasOwn(value, 'direction')) throw new BaseError(t('„{key}“ muss vom Typ {type} sein in Sicht „{viewName}“', { key: 'groupBy', type: 'object', viewName: name }));
        if (value.property && typeof value.property === 'string' && (value.direction === 'ASC' || value.direction === 'DESC')) view.groupBy = { property: toPropertyId(value.property), direction: value.direction };
        break;
      }
      case 'groupOrder':
        if (Array.isArray(value)) view.groupOrder = value.slice();
        break;
      case 'summaries': {
        if (!isObj(value)) throw new BaseError(t('„{key}“ muss vom Typ {type} sein in Sicht „{viewName}“', { key: 'summaries', type: 'object', viewName: name }));
        view.summaries = {};
        for (const [k, v] of Object.entries(value)) {
          if (typeof v !== 'string') throw new BaseError(t('„{key}“ Werte müssen alle vom Typ {type} sein in Sicht „{viewName}“', { key: 'summaries', type: 'string', viewName: name }));
          view.summaries[toPropertyId(k)] = v;
        }
        break;
      }
      case 'order':
        if (!Array.isArray(value)) throw new BaseError(t('„{key}“ muss vom Typ {type} sein in Sicht „{viewName}“', { key: 'order', type: 'array', viewName: name }));
        view.order = value.map((x) => toPropertyId(String(x)));
        break;
      case 'sort':
        if (Array.isArray(value)) {
          view.sort = [];
          for (const s of value) {
            if (!isObj(s)) continue;
            const prop = s.column ?? s.property;
            if (prop && typeof prop === 'string' && (s.direction === 'ASC' || s.direction === 'DESC')) view.sort.push({ property: toPropertyId(prop), direction: s.direction });
          }
        }
        break;
      case 'limit':
        if (typeof value === 'number' && value > 0) view.limit = value;
        break;
      default:
        view[key] = value;
    }
  }
  if (!view.groupBy) delete view.groupOrder;
  return view;
}

/** Parses a .base file like Obsidian. Structural errors are reported (and the base shows nothing). */
export function parseBase(text: string): { config: BaseConfig; error: string | null } {
  const empty = (): BaseConfig => ({ formulas: {}, properties: {}, summaries: {}, views: [{ type: 'table', name: t('Sicht') }] });
  if ((text ?? '').trim() === '') return { config: empty(), error: null };
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (e) {
    return { config: empty(), error: t('YAML-Fehler: {message}', { message: (e as Error).message.split('\n')[0] }) };
  }
  try {
    if (!isObj(raw)) throw new BaseError(t('Ungültiges Abfrage-Format. YAML-Objekt erwartet.'));
    const config: BaseConfig = { formulas: {}, properties: {}, summaries: {}, views: [] };
    const views = raw.views === undefined || raw.views === null ? [] : raw.views;
    if (!Array.isArray(views)) throw new BaseError(t('Sichten müssen eine Liste sein'));
    views.forEach((v, i) => config.views.push(parseView(v, i + 1)));
    if (!config.views.length) config.views.push({ type: 'table', name: t('Sicht') });
    if (raw.filters) config.filters = checkFilter(raw.filters);
    if (raw.properties) {
      if (!isObj(raw.properties)) throw new BaseError(t('Ungültige Eigenschaftskonfiguration.'));
      for (const [k, v] of Object.entries(raw.properties)) {
        if (v === null || v === undefined) continue;
        if (!isObj(v)) throw new BaseError(t('Ungültige Eigenschaftskonfiguration.'));
        config.properties[k] = v as BaseConfig['properties'][string];
      }
    }
    if (raw.display) {
      // Legacy "display" section: display names.
      if (!isObj(raw.display)) throw new BaseError(t('„{key}“ muss vom Typ {type} sein', { key: 'display', type: 'object' }));
      for (const [k, v] of Object.entries(raw.display)) {
        if (typeof v !== 'string') throw new BaseError(t('Zeichenfolge als Anzeigewert erwartet. Wert für Eigenschaft {key} ist keine Zeichenfolge.', { key: k }));
        const id = toPropertyId(k);
        config.properties[id] = { ...config.properties[id], displayName: config.properties[id]?.displayName ?? v };
      }
    }
    if (raw.formulas) {
      if (!isObj(raw.formulas)) throw new BaseError(t('„{key}“ muss vom Typ {type} sein', { key: 'formulas', type: 'object' }));
      for (const [k, v] of Object.entries(raw.formulas)) {
        if (typeof v !== 'string') throw new BaseError(t('Zeichenfolge als Formelwert erwartet. Wert für Eigenschaft {key} ist keine Zeichenfolge.', { key: k }));
        config.formulas[k] = v;
      }
    }
    if (raw.summaries) {
      if (!isObj(raw.summaries)) throw new BaseError(t('„{key}“ muss vom Typ {type} sein', { key: 'summaries', type: 'object' }));
      for (const [k, v] of Object.entries(raw.summaries)) {
        if (typeof v !== 'string') throw new BaseError(t('Zeichenfolge als Formelwert erwartet. Wert für Eigenschaft {key} ist keine Zeichenfolge.', { key: k }));
        config.summaries[k] = v;
      }
    }
    if (raw.newItemFolder) {
      if (typeof raw.newItemFolder !== 'string') throw new BaseError(t('„{key}“ muss vom Typ {type} sein', { key: 'newItemFolder', type: 'string' }));
      config.newItemFolder = raw.newItemFolder;
    }
    if (raw.newItemTemplate) {
      if (typeof raw.newItemTemplate !== 'string') throw new BaseError(t('„{key}“ muss vom Typ {type} sein', { key: 'newItemTemplate', type: 'string' }));
      config.newItemTemplate = raw.newItemTemplate;
    }
    return { config, error: null };
  } catch (e) {
    return { config: empty(), error: (e as Error).message };
  }
}

/* ================= property ids & labels ================= */

export const FILE_PROPERTIES = ['file.file', 'file.name', 'file.basename', 'file.fullname', 'file.path', 'file.folder', 'file.ext', 'file.ctime', 'file.mtime', 'file.size', 'file.links', 'file.backlinks', 'file.embeds', 'file.tags'] as const;

const FILE_LABELS: Record<string, () => string> = {
  'file.file': () => t('Datei'),
  'file.name': () => t('Dateiname'),
  'file.basename': () => t('Dateiname ohne Endung'),
  'file.fullname': () => t('Vollständiger Dateiname'),
  'file.path': () => t('Dateipfad'),
  'file.folder': () => t('Ordner'),
  'file.ext': () => t('Dateiendung'),
  'file.ctime': () => t('Erstellt'),
  'file.mtime': () => t('Geändert'),
  'file.size': () => t('Dateigröße'),
  'file.links': () => t('Dateiverknüpfungen'),
  'file.backlinks': () => t('Datei-Rückverweise'),
  'file.embeds': () => t('Dateieinbettungen'),
  'file.tags': () => t('Datei-Tags'),
};

/** Kind and name of a property id (bare names are note properties). */
export function propKind(id: string): { kind: 'file' | 'formula' | 'note'; name: string } {
  const { type, name } = parsePropertyId(id);
  return { kind: type, name };
}

export function sameProp(a: string, b: string): boolean {
  return toPropertyId(a) === toPropertyId(b);
}

/** Property config (display name …) for an id; tolerant of "status" vs "note.status" keys. */
export function propertyConfig(config: BaseConfig, id: string): BaseConfig['properties'][string] | undefined {
  const internal = toPropertyId(id);
  return config.properties[internal] ?? config.properties[fromPropertyId(internal)];
}

export function propLabel(config: BaseConfig, id: string): string {
  const internal = toPropertyId(id);
  const dn = propertyConfig(config, internal)?.displayName;
  if (dn) return String(dn);
  if (FILE_LABELS[internal]) return FILE_LABELS[internal]();
  return parsePropertyId(internal).name;
}

/** All property ids for pickers: file properties, note properties of the files, formulas. */
export function availableProperties(config: BaseConfig, files: BaseFile[]): string[] {
  const notes = new Map<string, string>();
  for (const f of files) for (const k of Object.keys(f.props ?? {})) if (!notes.has(k.toLowerCase())) notes.set(k.toLowerCase(), k);
  return [
    ...FILE_PROPERTIES,
    ...[...notes.values()].sort((a, b) => naturalCompare(a, b)).map((k) => 'note.' + k),
    ...Object.keys(config.formulas).map((k) => 'formula.' + k),
  ];
}

/* ================= running a view ================= */

export interface ResultGroup {
  /** Group value (NULL = no value). */
  key: Value;
  label: string;
  rows: RowContext[];
}

export interface ViewResult {
  view: ViewConfig;
  index: number;
  /** Shown properties (internal ids). */
  properties: string[];
  /** Sorted and limited rows. */
  rows: RowContext[];
  /** Groups (one group without key when the view is not grouped). */
  groups: ResultGroup[];
  grouped: boolean;
  /** Matching files (after the manual group filter, before search and limit). */
  total: number;
  /** Rows after the search, before the limit. */
  searched: number;
  errors: string[];
  context: BaseContext;
  config: BaseConfig;
}

export interface RunOptions {
  types?: Record<string, string>;
  /** File `this` refers to: the base itself, or the note it is embedded in. */
  thisPath?: string | null;
  now?: number;
  /** Search box text (filters by the shown properties). */
  search?: string;
}

function evalFilter(node: FilterNode | undefined, row: RowContext): boolean {
  if (node === undefined || node === null) return true;
  if (typeof node === 'string') return formula(node).test(row);
  if ('and' in node) return node.and.every((n) => evalFilter(n, row));
  if ('or' in node) return node.or.some((n) => evalFilter(n, row));
  if ('not' in node) return !node.not.some((n) => evalFilter(n, row));
  return true;
}

/** Combined filter of base and view (empty groups are dropped like Obsidian's optimizer). */
function hasContent(f: FilterNode | undefined): boolean {
  if (f === undefined || f === null) return false;
  if (typeof f === 'string') return true;
  const list = Object.values(f)[0] as FilterNode[];
  return list.some(hasContent);
}
function optimize(f: FilterNode | undefined): FilterNode | undefined {
  if (!hasContent(f)) return undefined;
  if (typeof f === 'string') return f;
  const [conj, list] = Object.entries(f!)[0] as ['and' | 'or' | 'not', FilterNode[]];
  const items = list.map(optimize).filter((x): x is FilterNode => x !== undefined);
  if (conj !== 'not' && items.length === 1) return items[0];
  return { [conj]: items } as FilterNode;
}

/** Search tokens: words split at whitespace, lower case (Obsidian treats quotes as part of a word). */
export function searchTokens(q: string): string[] {
  return q.toLowerCase().split(/\s+/).filter(Boolean);
}

/** Group key comparison (Obsidian: loosely equal, or a text key equal to the value's text). */
function groupKeyMatches(key: Value, v: Value): boolean {
  return Value.looseEquals(key, v) || (key instanceof StringValue && key.data === v.toString());
}

/** groupOrder values as typed values of the group property. */
export function groupOrderKeys(ctx: BaseContext, view: ViewConfig): Value[] | null {
  if (!view.groupBy || !Array.isArray(view.groupOrder)) return null;
  const name = parsePropertyId(view.groupBy.property).name;
  return view.groupOrder.map((raw) => ObjectValue.fromFrontMatter(ctx, ctx.local?.file ?? null, { [name]: raw }).get(name));
}

function safeValue(row: RowContext, prop: string): Value {
  try {
    return row.getValue(prop) ?? NULL;
  } catch {
    return NULL;
  }
}

/** Sort comparison of two values (Obsidian: nulls last in both directions, booleans by truthiness). */
function sortCompare(a: Value, b: Value): number | 'nullA' | 'nullB' {
  if (a instanceof NullValue && b instanceof NullValue) return 0;
  if (a instanceof BooleanValue || b instanceof BooleanValue) return (a.isTruthy() ? 1 : -1) - (b.isTruthy() ? 1 : -1);
  if (a instanceof NullValue) return 'nullA';
  if (b instanceof NullValue) return 'nullB';
  if (a instanceof NumberValue && b instanceof NumberValue) return a.data - b.data;
  if (a instanceof DateValue && b instanceof DateValue) return a.ms - b.ms;
  if (a instanceof DurationValue && b instanceof DurationValue) return a.getMilliseconds() - b.getMilliseconds();
  return naturalCompare(displayText(a), displayText(b));
}

/** Group heading order (numbers numerically, others by text, groups without key last). */
function groupCompare(a: Value, b: Value): number {
  if (Value.equals(a, b)) return 0;
  if (a instanceof NumberValue && b instanceof NumberValue) return a.data - b.data;
  return naturalCompare(a.toString(), b.toString());
}
const hasKey = (g: ResultGroup) => !!g.key && !Value.equals(g.key, NULL);

export function groupLabel(v: Value): string {
  if (Value.equals(v, NULL)) return t('Keine');
  if (v instanceof LinkValue) return v.display ? v.display.toString() : v.resolve() ? noteNameOf(v.resolve()!.path) : v.data;
  if (v instanceof FileValue) return noteNameOf(v.file.path);
  if (v instanceof ListValue) return v.items().map(groupLabel).join(', ');
  return v.toString();
}
const noteNameOf = (p: string) => p.slice(p.lastIndexOf('/') + 1).replace(/\.md$/i, '');

/** Shown properties: the view's order without unknown file properties and missing formulas. */
export function shownProperties(config: BaseConfig, view: ViewConfig): string[] {
  const order = view.order ?? ['file.name'];
  return order.filter((id) => {
    const { type, name } = parsePropertyId(id);
    if (type === 'file') return (FILE_PROPERTIES as readonly string[]).includes(id);
    if (type === 'formula') return Object.hasOwn(config.formulas, name);
    return true;
  });
}

/** Evaluates a view; all rows share one step budget (`EVAL_LIMITS.viewSteps`, Q1-01), so no base blocks for long. */
export function runView(config: BaseConfig, viewIndex: number, files: BaseFile[], opts: RunOptions = {}): ViewResult {
  return withViewBudget(() => runViewInner(config, viewIndex, files, opts));
}

function runViewInner(config: BaseConfig, viewIndex: number, files: BaseFile[], opts: RunOptions): ViewResult {
  const index = Math.max(0, Math.min(config.views.length - 1, viewIndex));
  const view = config.views[index];
  const context = new BaseContext(files, { formulas: config.formulas, types: opts.types, now: opts.now, thisPath: opts.thisPath });
  const errors = new Set<string>();
  const filter = optimize(config.filters && view.filters ? { and: [config.filters, view.filters] } : (config.filters ?? view.filters));
  for (const [name, f] of Object.entries(context.formulas)) if (f.parseError) errors.add(t('Formel „{name}“: {message}', { name, message: f.parseError }));

  let rows: RowContext[] = [];
  for (const f of files) {
    const row = context.row(f);
    try {
      if (!filter || evalFilter(filter, row)) rows.push(row);
    } catch (e) {
      errors.add(t('Filter konnte nicht ausgewertet werden: {message}', { message: (e as Error).message }));
    }
  }

  // Manual group order: only listed groups are shown.
  const orderKeys = groupOrderKeys(context, view);
  if (orderKeys) rows = rows.filter((r) => orderKeys.some((k) => groupKeyMatches(k, safeValue(r, view.groupBy!.property))));
  const total = rows.length;

  const properties = shownProperties(config, view);
  const tokens = searchTokens(opts.search ?? '');
  if (tokens.length)
    rows = rows.filter((r) => {
      const left = [...tokens];
      for (const p of properties) {
        const v = safeValue(r, p);
        if (v instanceof NullValue) continue;
        const text = displayText(v).toLowerCase();
        for (let i = left.length - 1; i >= 0; i--) if (text.includes(left[i])) left.splice(i, 1);
        if (!left.length) return true;
      }
      return false;
    });
  const searched = rows.length;

  rows.sort((a, b) => naturalCompare(a.file.path, b.file.path));
  // Sort: only properties that exist (else by file name).
  const known = new Set<string>([...FILE_PROPERTIES, ...Object.keys(config.formulas).map((k) => 'formula.' + k)]);
  for (const r of rows) for (const k of r.getPropertyKeys()) known.add('note.' + k.toLowerCase());
  let sorts = (view.sort ?? []).filter((s) => known.has(parsePropertyId(s.property).type === 'note' ? 'note.' + parsePropertyId(s.property).name.toLowerCase() : s.property));
  if (!sorts.length) sorts = [{ property: 'file.name', direction: 'ASC' }];
  const cmp = (a: RowContext, b: RowContext, i = 0): number => {
    if (i >= sorts.length) return 0;
    const s = sorts[i];
    let x: Value;
    let y: Value;
    try {
      x = a.getValue(s.property);
      y = b.getValue(s.property);
    } catch {
      return 0;
    }
    const c = sortCompare(x, y);
    if (c === 'nullA') return 1;
    if (c === 'nullB') return -1;
    if (c === 0 || Number.isNaN(c)) return cmp(a, b, i + 1);
    return s.direction === 'ASC' ? c : -c;
  };
  rows.sort((a, b) => cmp(a, b));
  if (view.limit && view.limit > 0 && rows.length > view.limit) rows = rows.slice(0, view.limit);

  let groups: ResultGroup[];
  const g = view.groupBy;
  if (!g) groups = [{ key: NULL, label: '', rows }];
  else if (orderKeys) groups = manualGroups(orderKeys, rows, g.property).filter((x) => x.rows.length > 0);
  else {
    groups = [];
    for (const r of rows) {
      const v = safeValue(r, g.property);
      let grp = groups.find((x) => Value.looseEquals(x.key, v));
      if (!grp) groups.push((grp = { key: v, label: groupLabel(v), rows: [] }));
      grp.rows.push(r);
    }
    const dir = g.direction === 'ASC' ? 1 : -1;
    groups.sort((a, b) => (hasKey(a) && hasKey(b) ? groupCompare(a.key, b.key) * dir : hasKey(a) ? -1 : hasKey(b) ? 1 : 0));
  }

  return { view, index, properties, rows, groups, grouped: !!g, total, searched, errors: [...errors], context, config };
}

/** Groups in groupOrder order (also empty ones); rows of unlisted groups are left out. */
function manualGroups(keys: Value[], rows: RowContext[], prop: string): ResultGroup[] {
  const groups: ResultGroup[] = keys.map((k) => ({ key: k, label: groupLabel(k), rows: [] }));
  for (const r of rows) {
    const v = safeValue(r, prop);
    const i = keys.findIndex((k) => groupKeyMatches(k, v));
    if (i < 0) continue;
    const grp = groups[i];
    if (!grp.rows.length) {
      grp.key = v;
      grp.label = groupLabel(v);
    }
    grp.rows.push(r);
  }
  return groups;
}

/**
 * Kanban columns: in manual order all listed groups (also empty ones); otherwise the groups with
 * the "no value" column first.
 */
export function kanbanColumns(result: ViewResult): ResultGroup[] {
  const g = result.view.groupBy;
  if (!g) return [];
  const keys = groupOrderKeys(result.context, result.view);
  if (keys) return manualGroups(keys, result.rows, g.property);
  const none = result.groups.find((x) => !hasKey(x));
  return none ? [none, ...result.groups.filter((x) => hasKey(x))] : result.groups;
}

/** All groups for the group editor: listed (visible) ones first, then the others (hidden). */
export function allGroups(result: ViewResult, files: BaseFile[]): { key: Value; label: string; count: number; visible: boolean }[] {
  const g = result.view.groupBy;
  if (!g) return [];
  const ctx = result.context;
  const filter = optimize(result.config.filters && result.view.filters ? { and: [result.config.filters, result.view.filters] } : (result.config.filters ?? result.view.filters));
  const rows: RowContext[] = [];
  for (const f of files) {
    const row = ctx.row(f);
    try {
      if (!filter || evalFilter(filter, row)) rows.push(row);
    } catch {
      /* reported by runView */
    }
  }
  const keys = groupOrderKeys(ctx, result.view) ?? [];
  const listed = manualGroups(keys, rows, g.property).map((x) => ({ key: x.key, label: x.label, count: x.rows.length, visible: true }));
  const rest: { key: Value; label: string; count: number; visible: boolean }[] = [];
  for (const r of rows) {
    const v = safeValue(r, g.property);
    if (keys.some((k) => groupKeyMatches(k, v))) continue;
    const grp = rest.find((x) => Value.looseEquals(x.key, v));
    if (grp) grp.count++;
    else rest.push({ key: v, label: groupLabel(v), count: 1, visible: false });
  }
  return [...listed, ...rest];
}

/* ================= summaries ================= */

const BUILTIN_SUMMARIES: [Function, Record<string, string>][] = [
  [NumberValue, { Average: 'values.mean().round(2)', Min: 'values.min()', Max: 'values.max()', Sum: 'values.sum().round(2)', Range: 'values.max() - values.min()', Median: 'values.median()', Stddev: 'values.stddev().round(2)' }],
  [DateValue, { Earliest: 'values.earliest()', Latest: 'values.latest()', Range: '(values.latest() - values.earliest())' }],
  [BooleanValue, { Checked: 'values.filter(value == true).length', Unchecked: 'values.filter(value == false).length' }],
  [Value, { Empty: 'values.filter(value.isType("null")).length', Filled: 'values.filter(!value.isType("null")).length', Unique: 'values.unique().length' }],
];

/** Built-in summaries for a value class (own class first, then parents). */
export function builtinSummaries(type: Function | null): Record<string, string> {
  let out: Record<string, string> = {};
  let c: any = type ?? Value;
  while (c) {
    const entry = BUILTIN_SUMMARIES.find(([k]) => k === c);
    if (entry) out = { ...entry[1], ...out };
    if (c === Value) break;
    c = Object.getPrototypeOf(c);
  }
  return out;
}

export const SUMMARY_LABELS: Record<string, () => string> = {
  Average: () => t('Durchschnitt'),
  Min: () => t('Minimum'),
  Max: () => t('Maximum'),
  Sum: () => t('Summe'),
  Range: () => t('Spanne'),
  Median: () => t('Median'),
  Stddev: () => t('Standardabweichung'),
  Earliest: () => t('Frühestes'),
  Latest: () => t('Spätestes'),
  Checked: () => t('Abgehakt'),
  Unchecked: () => t('Nicht abgehakt'),
  Empty: () => t('Leer'),
  Filled: () => t('Ausgefüllt'),
  Unique: () => t('Eindeutig'),
};
export const summaryLabel = (name: string) => SUMMARY_LABELS[name]?.() ?? name;

/** Class of the first non-null value of a property (decides which summaries apply). */
export function valueClass(rows: RowContext[], prop: string): Function | null {
  for (const r of rows) {
    const v = safeValue(r, prop);
    if (v !== NULL) return v.constructor;
  }
  return null;
}

/** Summary names offered for a property: built-ins for its type, then the base's own summaries. */
export function summaryOptions(config: BaseConfig, rows: RowContext[], prop: string): string[] {
  return [...Object.keys(builtinSummaries(valueClass(rows, prop))), ...Object.keys(config.summaries).filter((k) => !(k in SUMMARY_LABELS))];
}

/** Value of summary `name` for a property over rows (null value when the summary does not apply). */
export function summaryValue(config: BaseConfig, ctx: BaseContext, rows: RowContext[], prop: string, name: string): Value {
  const src = Object.hasOwn(config.summaries, name) ? config.summaries[name] : (builtinSummaries(valueClass(rows, prop))[name] ?? null);
  if (src === null) return NULL;
  return formula(src).getValue(new SummaryScope(ctx, rows.map((r) => safeValue(r, prop))));
}

/* ================= writing values back ================= */

/** A value as frontmatter (links as "[[…]]", lists as arrays, null removes). */
export function toFrontmatter(v: Value | null | undefined, ctx: BaseContext, sourcePath = ''): unknown {
  if (!v) return null;
  if (v instanceof FileValue) return `[[${ctx.linktext(v.file, sourcePath)}]]`;
  if (v instanceof LinkValue) {
    const f = v.resolve();
    const text = f ? ctx.linktext(f, sourcePath) : v.data;
    return `[[${text}${v.display ? '|' + v.display.toString() : ''}]]`;
  }
  if (v instanceof PrimitiveValue) return v.data;
  if (v instanceof NullValue) return null;
  if (v instanceof ListValue) return v.items().map((x) => toFrontmatter(x, ctx, sourcePath));
  if (v instanceof ObjectValue) return Object.fromEntries(v.keys().map((k) => [k, toFrontmatter(v.get(k), ctx, sourcePath)]));
  return v.toString();
}

/** Whether cards can be moved between kanban columns (note property, or the folder). */
export function canMoveBetweenGroups(groupBy: string | undefined): boolean {
  if (!groupBy) return false;
  const { type, name } = parsePropertyId(toPropertyId(groupBy));
  return type === 'note' || (type === 'file' && name === 'folder');
}

/** Frontmatter value for moving a card into a group (multitext properties get a list). */
export function groupValueFor(key: Value, prop: string, ctx: BaseContext, sourcePath: string, types: Record<string, string> = {}): unknown {
  const v = toFrontmatter(key, ctx, sourcePath);
  const name = parsePropertyId(prop).name;
  const type = types[name] ?? types[Object.keys(types).find((k) => k.toLowerCase() === name.toLowerCase()) ?? ''];
  return type === 'multitext' && v !== null && !Array.isArray(v) ? [v] : v;
}

/* ================= new items ================= */

interface Rule {
  node: Node;
  negated: boolean;
}

/** All filter expressions with their negation (inside "not"). */
function filterRules(f: FilterNode | undefined, negated = false): Rule[] {
  if (f === undefined || f === null) return [];
  if (typeof f === 'string') {
    const parsed = formula(f).node;
    return parsed ? [{ node: parsed, negated }] : [];
  }
  const [conj, list] = Object.entries(f)[0] as [string, FilterNode[]];
  return list.flatMap((x) => filterRules(x, negated !== (conj === 'not')));
}

/** Left-hand side of a filter as a property (note.x, file.x, formula.x). */
function lhs(n: Node): { type: string; name: string } {
  if (n.t === 'mem' && n.obj.t === 'id') {
    const id = n.obj.name;
    return id === 'note' || id === 'file' || id === 'formula' ? { type: id, name: n.name } : { type: 'note', name: `${id}.${n.name}` };
  }
  if (n.t === 'idx' && n.obj.t === 'id' && n.index.t === 'lit' && ['note', 'file', 'formula'].includes(n.obj.name)) return { type: n.obj.name, name: String(n.index.v) };
  if (n.t === 'id') return n.name === 'file' ? { type: 'file', name: 'file' } : { type: 'note', name: n.name };
  if (n.t === 'call' && n.callee.t === 'id' && n.callee.name === 'list' && n.args.length === 1) return lhs(n.args[0]);
  throw new BaseError('unsupported');
}

/**
 * Frontmatter and folder for a new note so it matches the filters (like Obsidian): equality and
 * "contains" conditions set properties, file.inFolder()/file.folder == decide the folder,
 * file.hasTag() adds tags, `!x.isEmpty()` creates an empty property; shown note properties are
 * created empty.
 */
export function newItemDefaults(config: BaseConfig, view: ViewConfig, ctx: BaseContext, types: Record<string, string> = {}): { frontmatter: Record<string, unknown>; folder: string } {
  const fm: Record<string, unknown> = {};
  let folder = '';
  const typeOf = (name: string) => types[name] ?? types[Object.keys(types).find((k) => k.toLowerCase() === name.toLowerCase()) ?? ''];
  const scope: Scope = new EmptyScope(ctx);
  const value = (args: Node[]): unknown => {
    if (!args.length) throw new BaseError('no args');
    const vals = args.map((a) => toFrontmatter(formulaFromNode(a, scope), ctx));
    return vals.length > 1 ? vals : vals[0];
  };
  const filter = optimize(config.filters && view.filters ? { and: [config.filters, view.filters] } : (config.filters ?? view.filters));
  for (const rule of filterRules(filter)) {
    if (rule.negated) continue;
    const n = rule.node;
    try {
      if (n.t === 'un' && n.op === '!') {
        const inner = n.a;
        if (inner.t === 'call' && inner.callee.t === 'mem' && inner.callee.name === 'isEmpty') {
          const l = lhs(inner.callee.obj);
          if (l.type === 'note' && !Object.hasOwn(fm, l.name)) fm[l.name] = '';
        }
      } else if (n.t === 'bin') {
        if (!['>=', '<=', '=='].includes(n.op)) continue;
        const l = lhs(n.a);
        const v = value([n.b]);
        if (l.type === 'note') fm[l.name] = v;
        else if (l.type === 'file' && l.name === 'folder' && n.op === '==' && typeof v === 'string') folder = v;
      } else if (n.t === 'call' && n.callee.t === 'mem') {
        const l = lhs(n.callee.obj);
        const name = n.callee.name;
        const v = value(n.args);
        if (l.type === 'note') {
          if (['startsWith', 'endsWith', 'contains', 'containsAll'].includes(name)) fm[l.name] = typeOf(l.name) === 'multitext' && !Array.isArray(v) ? [v] : v;
          else if (name === 'containsAny') {
            const first = Array.isArray(v) ? v[0] : v;
            fm[l.name] = typeOf(l.name) === 'multitext' ? [first] : first;
          }
        } else if (l.type === 'file') {
          if (name === 'hasTag' && typeof v === 'string') {
            const tags = Array.isArray(fm.tags) ? fm.tags : [];
            tags.push(v);
            fm.tags = tags;
          } else if (name === 'inFolder' && typeof v === 'string') folder = v;
          else if (name === 'hasProperty' && typeof v === 'string') fm[v] = null;
          else if (l.name === 'tags') {
            if (name === 'containsAny') fm.tags = [Array.isArray(v) ? v[0] : v];
            else if (name === 'contains' || name === 'containsAll') fm.tags = Array.isArray(v) ? v : [v];
          }
        }
      }
    } catch {
      /* conditions that cannot be turned into values are skipped */
    }
  }
  for (const id of view.order ?? []) {
    const { type, name } = parsePropertyId(id);
    if (type === 'note' && !Object.hasOwn(fm, name)) fm[name] = null;
  }
  return { frontmatter: fm, folder };
}

function formulaFromNode(n: Node, scope: Scope): Value {
  try {
    return evaluateNode(n, scope);
  } catch {
    return NULL;
  }
}

/** Frontmatter block ("---\n…\n---\n") for a new note; null values become empty keys. */
export function frontmatterBlock(fm: Record<string, unknown>): string {
  if (!Object.keys(fm).length) return '';
  const yaml = stringifyYaml(fm, { lineWidth: 0, nullStr: '' }).replace(/: *$/gm, ':');
  return `---\n${yaml}---\n`;
}

/* ================= helpers for the UI ================= */

export function errorOf(row: RowContext, prop: string): string | null {
  try {
    const v = row.getValue(prop);
    return v instanceof ErrorValue ? v.message : null;
  } catch (e) {
    return (e as Error).message;
  }
}

