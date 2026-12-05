import { parseDocument, type Document } from 'yaml';
import { propKind } from './engine.js';

import { t } from '@vault/shared';

/**
 * Operators of the filter editor – the same set as Obsidian's simple filter builder. Every condition
 * is stored as a plain expression, so files stay Obsidian-compatible.
 */
const FN_OPS: [op: string, fn: string, de: string, deNot: string][] = [
  ['contains', 'contains', 'enthält', 'enthält nicht'],
  ['containsAny', 'containsAny', 'enthält eines von', 'enthält keines von'],
  ['containsAll', 'containsAll', 'enthält alle von', 'enthält nicht alle von'],
  ['startsWith', 'startsWith', 'beginnt mit', 'beginnt nicht mit'],
  ['endsWith', 'endsWith', 'endet mit', 'endet nicht mit'],
  ['empty', 'isEmpty', 'ist leer', 'ist nicht leer'],
  ['hasProperty', 'hasProperty', 'hat Eigenschaft', 'hat Eigenschaft nicht'],
  ['hasTag', 'hasTag', 'hat Tag', 'hat Tag nicht'],
  ['inFolder', 'inFolder', 'liegt in Ordner', 'liegt nicht in Ordner'],
  ['linksTo', 'hasLink', 'verlinkt auf', 'verlinkt nicht auf'],
  // link.linksTo(file) – offered for link values (formulas returning a link).
  ['linkLinksTo', 'linksTo', 'linksTo', 'linksTo'],
];
const NOT_OP: Record<string, string> = { contains: 'notContains', containsAny: 'notContainsAny', containsAll: 'notContainsAll', startsWith: 'notStartsWith', endsWith: 'notEndsWith', empty: 'notEmpty', hasProperty: 'notHasProperty', hasTag: 'notHasTag', inFolder: 'notInFolder', linksTo: 'notLinksTo', linkLinksTo: 'notLinkLinksTo' };
const FILE_FNS = new Set(['hasProperty', 'hasTag', 'inFolder', 'hasLink']);

export const CONDITION_OPS = [
  { op: 'is', get label() {
    return t('ist');
  } },
  { op: 'isNot', get label() {
    return t('ist nicht');
  } },
  { op: 'gt', label: '>' },
  { op: 'gte', label: '≥' },
  { op: 'lt', label: '<' },
  { op: 'lte', label: '≤' },
  ...FN_OPS.flatMap(([op, fn, de, deNot]) => [
    { op, fn, negated: false, noValue: fn === 'isEmpty', fileOnly: FILE_FNS.has(fn), get label() {
      return t(de);
    } },
    { op: NOT_OP[op], fn, negated: true, noValue: fn === 'isEmpty', fileOnly: FILE_FNS.has(fn), get label() {
      return t(deNot);
    } },
  ]),
] as { op: string; label: string; fn?: string; negated?: boolean; noValue?: boolean; fileOnly?: boolean }[];
export type ConditionOp = string;

export interface Condition {
  property: string;
  op: ConditionOp;
  value: string;
}

const IDENT = /^[\p{L}_$][\p{L}\p{N}_$]*$/u;

/** Expression for a property id ("status", "note.Mein Feld", "file.name", "formula.x"). */
export function propExpr(id: string): string {
  const { kind, name } = propKind(id);
  if (kind === 'file' && name === 'file') return 'file';
  if (kind === 'note') return IDENT.test(name) && !['file', 'note', 'formula', 'this', 'true', 'false', 'null'].includes(name) ? name : `note[${JSON.stringify(name)}]`;
  return IDENT.test(name) ? `${kind}.${name}` : `${kind}[${JSON.stringify(name)}]`;
}

/** Input widget of a property in Obsidian's filter editor (decides how a value is written). */
/**
 * Widget Obsidian infers from a frontmatter value (MetadataTypeManager, "XR" in 1.14): dates only as
 * YYYY-MM-DD, date-times only as YYYY-MM-DDTHH:mm (no seconds), lists only when every entry is text.
 */
export function inferWidget(value: unknown): string {
  if (value === null || value === undefined) return 'text';
  if (typeof value === 'string') return /^\d{4}-[01]\d-[0-3]\dT[0-2]\d:[0-5]\d$/.test(value) ? 'datetime' : /^\d{4}-[01]\d-[0-3]\d$/.test(value) ? 'date' : 'text';
  if (typeof value === 'number') return 'number';
  if (typeof value === 'boolean') return 'checkbox';
  if (Array.isArray(value) && value.filter((x) => x !== null && x !== undefined).every((x) => typeof x === 'string')) return 'multitext';
  return 'unknown';
}

/** Built-in property types of Obsidian (always set, like in .obsidian/types.json). */
export const BUILTIN_WIDGETS: Record<string, string> = { aliases: 'aliases', cssclasses: 'multitext', tags: 'tags' };

/**
 * Property widgets like Obsidian's MetadataTypeManager: assigned types (types.json) and the built-in
 * ones first, otherwise the first non-null value (files sorted by path) decides; keys are case-insensitive.
 * The result is keyed by the lower-cased name.
 */
export function propertyWidgets(files: { path?: string; props?: Record<string, unknown> }[], assigned: Record<string, string> = {}): Record<string, string> {
  // Obsidian walks its metadata cache, which it loads from IndexedDB sorted by path (code units).
  files = [...files].sort((a, b) => ((a.path ?? '') < (b.path ?? '') ? -1 : (a.path ?? '') > (b.path ?? '') ? 1 : 0));
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(BUILTIN_WIDGETS)) out[k] = v;
  for (const [k, v] of Object.entries(assigned)) out[k.toLowerCase()] = v;
  const seen = new Set(Object.keys(out));
  for (const f of files)
    for (const [k, v] of Object.entries(f.props ?? {})) {
      const key = k.toLowerCase();
      if (seen.has(key)) continue;
      if (v === null || v === undefined) {
        out[key] ??= '';
        continue;
      }
      out[key] = inferWidget(v);
      seen.add(key);
    }
  // Seen only empty: "text".
  for (const k of Object.keys(out)) if (out[k] === '') out[k] = 'text';
  return out;
}

export function widgetOf(property: string, types: Record<string, string> = {}): string {
  const { kind, name } = propKind(property);
  if (kind === 'file') {
    if (name === 'size') return 'number';
    if (name === 'ctime' || name === 'mtime') return 'datetime';
    if (name === 'tags') return 'tags';
    if (name === 'links' || name === 'backlinks' || name === 'embeds') return 'multitext';
    return 'text';
  }
  if (kind === 'formula') return types[`formula.${name}`] ?? 'unknown';
  const t = types[name] ?? types[name.toLowerCase()] ?? types[Object.keys(types).find((k) => k.toLowerCase() === name.toLowerCase()) ?? ''];
  return t ?? 'unknown';
}

const LIST_WIDGETS = ['multitext', 'tags', 'aliases'];

/**
 * Operators Obsidian's filter editor offers for a property, in its order (updateOperators): "is"/"is
 * not", comparisons for numbers and dates, then the boolean functions of the value's type, then their
 * negations. Unknown types (no value, mixed lists, formulas) only get is / is not / is empty.
 */
export function operatorsFor(property: string, widget: string): string[] {
  const withNot = (ops: string[]) => [...ops, ...ops.map((o) => NOT_OP[o])];
  if (property === 'file.file' || widget === 'file-object') return withNot(['linksTo', 'inFolder', 'hasTag', 'hasProperty']);
  const eq = ['is', 'isNot'];
  switch (widget) {
    case 'number':
    case 'date':
    case 'datetime':
      return [...eq, 'lt', 'lte', 'gt', 'gte', ...withNot(['empty'])];
    case 'checkbox':
    case 'duration':
      return eq;
    case 'link':
      return [...eq, ...withNot(['startsWith', 'endsWith', 'empty', 'contains', 'containsAny', 'containsAll', 'linkLinksTo'])];
    case 'multitext':
    case 'tags':
    case 'aliases':
      return [...eq, ...withNot(['empty', 'contains', 'containsAny', 'containsAll'])];
    case 'text':
    case 'file':
    case 'folder':
      return [...eq, ...withNot(['startsWith', 'endsWith', 'empty', 'contains', 'containsAny', 'containsAll'])];
    default:
      return [...eq, ...withNot(['empty'])];
  }
}

const FN_LABELS: Record<string, [string, string]> = {
  hasProperty: ['has property', 'does not have property'],
  empty: ['is empty', 'is not empty'],
  startsWith: ['starts with', 'does not start with'],
  endsWith: ['ends with', 'does not end with'],
  contains: ['contains', 'does not contain'],
  containsAny: ['contains any of', 'does not contain any of'],
  containsAll: ['contains all of', 'does not contain all of'],
  linksTo: ['links to', 'does not link to'],
  inFolder: ['in folder', 'is not in folder'],
  hasTag: ['has tag', 'does not have tag'],
  // No display name registered in Obsidian: the function name is shown.
  linkLinksTo: ['linksTo', 'linksTo'],
};

/** Operator label as Obsidian shows it (English in every language, depending on the value type). */
export function operatorLabel(op: string, widget: string): string {
  const num = widget === 'number';
  const date = widget === 'date' || widget === 'datetime';
  const list = LIST_WIDGETS.includes(widget);
  const fixed: Record<string, string> = {
    is: num ? '=' : date ? 'on' : list ? 'is exactly' : 'is',
    isNot: num ? '≠' : date ? 'not on' : list ? 'is not exactly' : 'is not',
    lt: date ? 'before' : '<',
    lte: date ? 'on or before' : '≤',
    gt: date ? 'after' : '>',
    gte: date ? 'on or after' : '≥',
  };
  if (op in fixed) return fixed[op];
  const pos = Object.entries(NOT_OP).find(([, n]) => n === op)?.[0];
  return pos ? FN_LABELS[pos][1] : (FN_LABELS[op]?.[0] ?? op);
}

/**
 * Value as Obsidian's filter editor writes it: numbers only for number properties, true/false for
 * checkboxes, "[[x]]" as link("x"), everything else as a quoted string (also dates).
 */
export function typedValueExpr(raw: string, widget: string): string {
  const v = raw.trim();
  if (widget === 'number' && /^-?\d+(?:[.,]\d+)?$/.test(v)) return v.replace(',', '.');
  if (widget === 'checkbox' && (v === 'true' || v === 'false')) return v;
  const link = /^\[\[([^\]|]*)(?:\|([^\]]*))?\]\]$/.exec(v);
  if (link) return link[2] !== undefined ? `link(${JSON.stringify(link[1])}, ${JSON.stringify(link[2])})` : `link(${JSON.stringify(link[1])})`;
  return JSON.stringify(raw);
}

/** Literal for a value without type information (numbers and booleans typed, dates as date()). */
export function valueExpr(raw: string): string {
  const v = raw.trim();
  if (/^-?\d+(?:[.,]\d+)?$/.test(v)) return v.replace(',', '.');
  if (v === 'true' || v === 'false') return v;
  if (/^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?)?$/.test(v)) return `date(${JSON.stringify(v)})`;
  const link = /^\[\[([^\]|]*)(?:\|([^\]]*))?\]\]$/.exec(v);
  if (link) return link[2] !== undefined ? `link(${JSON.stringify(link[1])}, ${JSON.stringify(link[2])})` : `link(${JSON.stringify(link[1])})`;
  return JSON.stringify(raw);
}

/** Expression for a condition. With `types` (types.json) values are written like Obsidian's editor does. */
export function buildCondition(c: Condition, types?: Record<string, string>): string {
  const val = (raw: string) => (types ? typedValueExpr(raw, widgetOf(c.property, types)) : valueExpr(raw));
  const cmp: Record<string, string> = { is: '==', isNot: '!=', gt: '>', gte: '>=', lt: '<', lte: '<=' };
  if (cmp[c.op]) return `${propExpr(c.property)} ${cmp[c.op]} ${val(c.value)}`;
  const op = CONDITION_OPS.find((o) => o.op === c.op);
  if (!op?.fn) return `${propExpr(c.property)} == ${valueExpr(c.value)}`;
  const subject = op.fileOnly ? 'file' : propExpr(c.property);
  let args = '';
  if (!op.noValue) {
    const v = op.fn === 'hasTag' ? c.value.replace(/^#/, '') : c.value;
    const text = (x: string) => (types ? typedValueExpr(x, 'text') : valueExpr(x));
    args =
      op.fn === 'containsAny' || op.fn === 'containsAll' || op.fn === 'hasTag'
        ? splitValues(v).map(text).join(', ')
        : op.fn === 'hasLink' || op.fn === 'linksTo'
          ? typedValueExpr(v, 'file')
          : op.fn === 'inFolder' || op.fn === 'hasProperty'
            ? JSON.stringify(v)
            : text(v);
  }
  return `${op.negated ? '!' : ''}${subject}.${op.fn}(${args})`;
}

/** "a, b" → ["a", "b"] (for containsAny/containsAll/hasTag). */
function splitValues(v: string): string[] {
  const parts = v.split(',').map((x) => x.trim()).filter(Boolean);
  return parts.length ? parts : [v];
}

const P = String.raw`((?:file|formula|note)\.[\p{L}_$][\p{L}\p{N}_$]*|(?:file|formula|note)\["(?:[^"\\]|\\.)*"\]|[\p{L}_$][\p{L}\p{N}_$]*)`;
const V = String.raw`("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|-?\d+(?:\.\d+)?|true|false|date\(\s*"[^"]*"\s*\)|link\(\s*"[^"]*"\s*(?:,\s*"[^"]*"\s*)?\))`;

function propId(expr: string): string {
  const m = /^(file|formula|note)\[("(?:[^"\\]|\\.)*")\]$/.exec(expr);
  if (m) return `${m[1]}.${JSON.parse(m[2])}`;
  if (expr === 'file') return 'file.file';
  if (/^(file|formula|note)\./.test(expr)) return expr;
  return 'note.' + expr;
}

function literal(v: string): string {
  if (v.startsWith('"')) return JSON.parse(v);
  if (v.startsWith("'")) return v.slice(1, -1).replace(/\\(.)/g, '$1');
  const d = /^date\(\s*"([^"]*)"\s*\)$/.exec(v);
  if (d) return d[1];
  const l = /^link\(\s*"([^"]*)"\s*(?:,\s*"([^"]*)"\s*)?\)$/.exec(v);
  if (l) return l[2] !== undefined ? `[[${l[1]}|${l[2]}]]` : `[[${l[1]}]]`;
  return v;
}

/** Recognizes expressions produced by buildCondition (and equivalent hand-written ones). */
export function parseCondition(expr: string): Condition | null {
  const s = expr.trim();
  let m: RegExpExecArray | null;
  if ((m = new RegExp(String.raw`^(!?)${P}\.(\w+)\(\s*((?:${V}\s*(?:,\s*${V}\s*)*)?)\)$`, 'u').exec(s))) {
    const negated = m[1] === '!';
    const subject = m[2];
    const fn = m[3];
    const entry = FN_OPS.find(([, f]) => f === fn);
    if (!entry) return null;
    const isFile = FILE_FNS.has(fn);
    if (isFile !== (subject === 'file')) return null;
    const values = [...(m[4] ?? '').matchAll(new RegExp(V, 'gu'))].map((x) => literal(x[0]));
    if (fn === 'isEmpty' ? values.length !== 0 : values.length === 0) return null;
    if (values.length > 1 && !['containsAny', 'containsAll', 'hasTag'].includes(fn)) return null;
    const op = negated ? NOT_OP[entry[0]] : entry[0];
    // Like Obsidian: file functions belong to the property "file" (file.file).
    const property = isFile ? 'file.file' : propId(subject);
    return { property, op, value: values.join(', ') };
  }
  if ((m = new RegExp(String.raw`^${P}\s*(==|!=|>=|<=|>|<)\s*${V}$`, 'u').exec(s))) {
    const ops: Record<string, ConditionOp> = { '==': 'is', '!=': 'isNot', '>': 'gt', '>=': 'gte', '<': 'lt', '<=': 'lte' };
    return { property: propId(m[1]), op: ops[m[2]], value: literal(m[3]) };
  }
  return null;
}

/** Applies a change to the YAML of a .base file (comments and unknown keys survive). */
export function editBase(text: string, mutate: (doc: Document) => void): string {
  const doc = parseDocument(text || '');
  if (doc.errors.length) throw new Error(t('Die Base-Datei enthält YAML-Fehler – bitte im Quelltext korrigieren'));
  if (!doc.contents) doc.contents = doc.createNode({}) as any;
  mutate(doc);
  // Like Obsidian: empty values as "key:" / "- ".
  return doc.toString({ lineWidth: 0, indentSeq: true, nullStr: '' });
}

/** Key order Obsidian writes a view in (other options follow in their own order). */
const VIEW_KEY_ORDER = ['type', 'name', 'filters', 'groupBy', 'groupOrder', 'order', 'sort', 'limit', 'summaries'];

/** Sets (or with undefined: removes) a key of a view; new keys go where Obsidian would write them. */
export function setViewKey(doc: Document, view: number, key: string, value: unknown) {
  if (value === undefined || value === null || (Array.isArray(value) && value.length === 0)) return void doc.deleteIn(['views', view, key]);
  const map = doc.getIn(['views', view]) as any;
  const rank = VIEW_KEY_ORDER.indexOf(key);
  if (!map?.items || map.has(key) || rank < 0) return void doc.setIn(['views', view, key], doc.createNode(value));
  const keyOf = (p: any) => String(p.key?.value ?? p.key);
  let at = map.items.findIndex((p: any) => {
    const r = VIEW_KEY_ORDER.indexOf(keyOf(p));
    return r < 0 || r > rank;
  });
  if (at < 0) at = map.items.length;
  map.items.splice(at, 0, doc.createPair(key, value));
}
