import { t } from '@vault/shared';
import { parseExpression, type Node } from './expr.js';
import { formatMoment } from './format.js';
import { EVAL_LIMITS, charge, checkList, checkString, listCost, resetSteps, stringCost, unsafeRegex } from './budget.js';
import {
  BaseError,
  BooleanValue,
  DateValue,
  DurationValue,
  ErrorValue,
  FileValue,
  HtmlValue,
  IconValue,
  ImageValue,
  LinkValue,
  ListValue,
  NULL,
  NullValue,
  NumberValue,
  ObjectLike,
  ObjectValue,
  PrimitiveValue,
  RegExpValue,
  RelativeDateValue,
  StringValue,
  TagValue,
  UrlValue,
  Value,
  fromJS,
  isOfType,
  isUrl,
  noteName,
  stripSubpath,
  findKey,
  type BaseFile,
  type VaultAccess,
} from './values.js';

/** Vault order: at every level the files of a folder (by name), then its subfolders (by name). */
function vaultOrder(a: string, b: string): number {
  const pa = a.split('/');
  const pb = b.split('/');
  for (let i = 0; ; i++) {
    const lastA = i === pa.length - 1;
    const lastB = i === pb.length - 1;
    if (pa[i] === pb[i] && !lastA && !lastB) continue;
    if (lastA !== lastB) return lastA ? -1 : 1;
    return pa[i] < pb[i] ? -1 : pa[i] > pb[i] ? 1 : 0;
  }
}

/* ================= formulas ================= */

/** A parsed expression. Syntax errors make it "invalid": it evaluates to null and never matches. */
export class Formula {
  readonly node: Node | null;
  readonly parseError: string | null;
  constructor(readonly text: string) {
    let node: Node | null = null;
    let err: string | null = null;
    if (text.trim() !== '') {
      try {
        node = parseExpression(text);
      } catch (e) {
        err = (e as Error).message;
      }
    }
    this.node = node;
    this.parseError = err;
  }
  get isEmpty() {
    return this.text.trim() === '';
  }
  toString() {
    return this.text;
  }
  /** Value; thrown errors become ErrorValues (like Obsidian's formula cells). */
  getValue(scope: Scope): Value {
    try {
      return this.evaluate(scope);
    } catch (e) {
      return new ErrorValue(e);
    }
  }
  /** Value; errors are thrown. */
  evaluate(scope: Scope): Value {
    if (!this.node) return NULL;
    return ev(this.node, scope);
  }
  /** Filter test: truthiness (errors are thrown). */
  test(scope: Scope): boolean {
    if (!this.node) return false;
    return ev(this.node, scope).isTruthy();
  }
}

const formulaCache = new Map<string, Formula>();
export function formula(text: string): Formula {
  let f = formulaCache.get(text);
  if (!f) {
    f = new Formula(text);
    if (formulaCache.size > 5000) formulaCache.clear();
    formulaCache.set(text, f);
  }
  return f;
}

/* ================= contexts ================= */

/** Anything identifiers can be resolved against. */
export interface Scope {
  ctx: BaseContext;
  getByIdentifier(name: string): Value;
}

/**
 * Shared state of one base evaluation: all files, link resolution, backlinks, formulas and the
 * file `this` refers to.
 */
export class BaseContext implements VaultAccess {
  readonly byPath = new Map<string, BaseFile>();
  private byName = new Map<string, string[]>();
  private backlinkMap: Map<string, string[]> | null = null;
  private rows = new Map<string, RowContext>();
  readonly formulas: Record<string, Formula> = {};
  readonly now: number;
  private localRow: RowContext | null | undefined;

  constructor(
    readonly files: BaseFile[],
    readonly opts: {
      formulas?: Record<string, string>;
      /** Property types from .obsidian/types.json (used for new items and editing). */
      types?: Record<string, string>;
      now?: number;
      /** File `this` refers to (the base file, or the note it is embedded in). */
      thisPath?: string | null;
    } = {},
  ) {
    this.now = opts.now ?? Date.now();
    for (const f of files) {
      this.byPath.set(f.path, f);
      const keys = new Set([noteName(f.path).toLowerCase(), f.path.slice(f.path.lastIndexOf('/') + 1).toLowerCase()]);
      for (const k of keys) {
        const list = this.byName.get(k) ?? [];
        list.push(f.path);
        this.byName.set(k, list);
      }
    }
    for (const [k, v] of Object.entries(opts.formulas ?? {})) this.formulas[k] = formula(String(v ?? ''));
  }

  /* ----- VaultAccess ----- */

  /** Obsidian's link resolution: exact path, path suffix, then name (closest folder, then shortest path). */
  private resolved = new Map<string, BaseFile | null>();
  resolveFile(linkpath: string, sourcePath = ''): BaseFile | null {
    const key = linkpath + '\0' + sourcePath;
    let r = this.resolved.get(key);
    if (r === undefined) this.resolved.set(key, (r = this.resolveUncached(linkpath, sourcePath)));
    return r;
  }
  private resolveUncached(linkpath: string, sourcePath: string): BaseFile | null {
    let p = stripSubpath(linkpath).trim();
    if (!p) return sourcePath ? (this.byPath.get(sourcePath) ?? null) : null;
    if (p.startsWith('./') || p.startsWith('../')) {
      const parts = sourcePath.split('/').slice(0, -1);
      for (const seg of p.split('/')) {
        if (seg === '..') parts.pop();
        else if (seg !== '.') parts.push(seg);
      }
      p = parts.join('/');
    }
    p = p.replace(/^\/+/, '');
    const direct = this.byPath.get(p) ?? this.byPath.get(p + '.md');
    if (direct) return direct;
    const lower = p.toLowerCase();
    if (lower.includes('/')) {
      let best: string | null = null;
      for (const path of this.byPath.keys()) {
        const pl = path.toLowerCase();
        if (pl === lower || pl === lower + '.md' || pl.endsWith('/' + lower) || pl.endsWith('/' + lower + '.md')) if (!best || path.length < best.length) best = path;
      }
      return best ? this.byPath.get(best)! : null;
    }
    const candidates = this.byName.get(lower);
    if (!candidates?.length) return null;
    if (candidates.length === 1) return this.byPath.get(candidates[0])!;
    const folder = sourcePath.slice(0, Math.max(0, sourcePath.lastIndexOf('/')));
    const same = candidates.find((c) => c.slice(0, Math.max(0, c.lastIndexOf('/'))) === folder);
    const pick = same ?? [...candidates].sort((a, b) => a.length - b.length || a.localeCompare(b))[0];
    return this.byPath.get(pick)!;
  }

  /** Shortest unambiguous link text ("Note", or "Folder/Note" when the name is not unique). */
  linktext(file: BaseFile, _sourcePath = ''): string {
    const isMd = file.path.toLowerCase().endsWith('.md');
    const name = isMd ? noteName(file.path) : file.path.slice(file.path.lastIndexOf('/') + 1);
    const same = this.byName.get(name.toLowerCase()) ?? [];
    if (same.length <= 1) return name;
    return isMd ? file.path.replace(/\.md$/i, '') : file.path;
  }

  private refsOf(paths: string[]): { link: string; display: string | null }[] {
    return paths.map((p) => {
      const f = this.byPath.get(p) ?? this.resolveFile(p);
      const text = f ? this.linktext(f) : p;
      return { link: text, display: text };
    });
  }
  /** Like Obsidian's iterateRefsForFile: frontmatter links (key order), then body links in document order (with duplicates). */
  refs(file: BaseFile) {
    if (file.refs) {
      const body = (embed: boolean) => file.refs!.filter((r) => r.embed === embed).map((r) => ({ link: r.link, display: r.display }));
      // Order as measured in Obsidian 1.14: frontmatter, body links, then embeds.
      return [...this.propertyRefs(file), ...body(false), ...body(true)];
    }
    const seen = new Set<string>();
    const out: { link: string; display: string | null }[] = [];
    for (const r of [...this.refsOf(file.links ?? []), ...this.propertyRefs(file)]) {
      const key = r.link + '|' + r.display;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(r);
    }
    return out;
  }
  embedRefs(file: BaseFile) {
    if (file.refs) return file.refs.filter((r) => r.embed).map((r) => ({ link: r.link, display: r.display }));
    return this.refsOf(file.embeds ?? []);
  }
  /** [[links]] written in properties (Obsidian counts them as links of the note). */
  private propertyRefs(file: BaseFile): { link: string; display: string | null }[] {
    const out: { link: string; display: string | null }[] = [];
    const walk = (v: unknown) => {
      if (typeof v === 'string') {
        const m = /^\[\[([^\]|]*)(?:\|([^\]]*))?\]\]$/.exec(v.trim());
        if (m && m[1]) out.push({ link: m[1], display: m[2] ?? m[1].replace('#', ' > ') });
      } else if (Array.isArray(v)) v.forEach(walk);
    };
    Object.values(file.props ?? {}).forEach(walk);
    return out;
  }
  backlinks(file: BaseFile): string[] {
    if (!this.backlinkMap) {
      this.backlinkMap = new Map();
      // Sources in vault order (files of a folder before its subfolders), like Obsidian's resolvedLinks after loading.
      for (const f of [...this.files].sort((a, b) => vaultOrder(a.path, b.path))) {
        const targets = new Set<string>();
        const add = (link: string) => {
          const target = this.byPath.has(link) ? link : this.resolveFile(link, f.path)?.path;
          if (target) targets.add(target);
        };
        if (f.refs) for (const r of f.refs) add(r.link);
        else for (const l of f.links ?? []) add(l);
        for (const r of this.propertyRefs(f)) add(r.link);
        for (const target of targets) {
          const list = this.backlinkMap.get(target) ?? [];
          list.push(f.path);
          this.backlinkMap.set(target, list);
        }
      }
    }
    return this.backlinkMap.get(file.path) ?? [];
  }

  /* ----- rows ----- */

  row(file: BaseFile): RowContext {
    let r = this.rows.get(file.path);
    if (!r) this.rows.set(file.path, (r = new RowContext(this, file)));
    return r;
  }

  /** The row of `this` (null when there is none). */
  get local(): RowContext | null {
    if (this.localRow === undefined) {
      const p = this.opts.thisPath;
      if (!p) this.localRow = null;
      else this.localRow = this.row(this.byPath.get(p) ?? { path: p, size: 0, ctime: 0, mtime: 0, props: {} });
    }
    return this.localRow;
  }

  link(target: string, display?: string | null): LinkValue {
    return new LinkValue(this, target, '', display == null ? null : new StringValue(display));
  }
}

/** The evaluation context of one file (Obsidian's BasesEntry). */
export class RowContext implements Scope {
  readonly note: ObjectValue;
  readonly implicit: FileValue;
  readonly formula: FormulasValue;
  private results: Record<string, Value | typeof LOOP> = {};

  constructor(
    readonly ctx: BaseContext,
    readonly file: BaseFile,
  ) {
    this.note = ObjectValue.fromFrontMatter(ctx, file, file.props ?? {});
    this.implicit = new FileValue(ctx, file);
    this.formula = new FormulasValue(this);
  }

  get frontmatter(): Record<string, unknown> {
    return this.file.props ?? {};
  }

  /** Value of a property id ("note.status", "file.name", "formula.x"). Errors are thrown. */
  getValue(prop: string): Value {
    const { type, name } = parsePropertyId(prop);
    if (type === 'note') return this.note.objectAccess(name) ?? NULL;
    if (type === 'file') return this.implicit.objectAccess(name) ?? NULL;
    return this.getFormulaValue(name) ?? NULL;
  }

  getFormulaValue(name: string): Value | null {
    const key = findKey(this.ctx.formulas, name);
    if (Object.hasOwn(this.results, key)) {
      const r = this.results[key];
      if (r === LOOP) throw new BaseError(t('Endlosschleife in Formel erkannt'));
      return r as Value;
    }
    if (!Object.hasOwn(this.ctx.formulas, key)) return null;
    this.results[key] = LOOP;
    const v = this.ctx.formulas[key].getValue(this);
    this.results[key] = v;
    return v;
  }

  getByIdentifier(name: string): Value {
    switch (name.toLowerCase()) {
      case 'this': {
        const local = this.ctx.local;
        return local ? new ThisFileValue(this.ctx, local.file, local) : NULL;
      }
      case 'note':
        return this.note;
      case 'file':
        return this.implicit;
      case 'formula':
        return this.formula;
    }
    return this.note.getInsensitive(name);
  }

  getPropertyKeys(): string[] {
    return Object.keys(this.frontmatter);
  }

  getRawProperty(name: string): unknown {
    const key = findKey(this.frontmatter, name);
    return Object.hasOwn(this.frontmatter, key) ? this.frontmatter[key] : null;
  }
}

const LOOP = Symbol('loop');

/** formula.x */
export class FormulasValue extends ObjectLike {
  static type = 'Formulas';
  icon = 'lucide-square-function';
  constructor(readonly row: RowContext) {
    super();
  }
  toString() {
    return 'Formulas' + JSON.stringify(Object.keys(this.row.ctx.formulas));
  }
  isTruthy() {
    return true;
  }
  keys() {
    return Object.keys(this.row.ctx.formulas);
  }
  objectAccess(key: string): Value | null {
    const v = this.row.getFormulaValue(key);
    if (v instanceof ErrorValue) throw new BaseError(v.message);
    return v;
  }
}

/** `this`: the file a base is shown for; fields resolve like identifiers in its own row. */
export class ThisFileValue extends FileValue {
  static type = 'ThisFile';
  constructor(
    vault: VaultAccess,
    file: BaseFile,
    readonly entry: RowContext,
  ) {
    super(vault, file);
  }
  keys() {
    return [...this.entry.getPropertyKeys(), 'this', 'note', 'file', 'formula'];
  }
  objectAccess(key: string): Value | null {
    return this.entry.getByIdentifier(key);
  }
}

/** Context of summary formulas: only `values`. */
export class SummaryScope implements Scope {
  constructor(
    readonly ctx: BaseContext,
    readonly values: Value[],
  ) {}
  getByIdentifier(name: string): Value {
    return name.toLowerCase() === 'values' ? new ListValue(this.values) : NULL;
  }
}

/** Context without a file (view options such as a map center when there is no `this`). */
export class EmptyScope implements Scope {
  constructor(readonly ctx: BaseContext) {}
  getByIdentifier(name: string): Value {
    if (name.toLowerCase() === 'this') {
      const local = this.ctx.local;
      return local ? new ThisFileValue(this.ctx, local.file, local) : NULL;
    }
    return NULL;
  }
}

/** Lambda variables (value, index, acc, key) on top of another scope. */
class LocalScope implements Scope {
  constructor(
    readonly parent: Scope,
    readonly vars: Record<string, Value>,
  ) {}
  get ctx() {
    return this.parent.ctx;
  }
  getByIdentifier(name: string): Value {
    return Object.hasOwn(this.vars, name) ? this.vars[name] : this.parent.getByIdentifier(name);
  }
}

/* ================= property ids ================= */

/** "status" → note, "note.status", "file.name", "formula.x"; other dotted names are note properties. */
export function parsePropertyId(id: string): { type: 'note' | 'file' | 'formula'; name: string } {
  const i = id.indexOf('.');
  if (i === -1) return { type: 'note', name: id };
  const prefix = id.slice(0, i);
  if (prefix !== 'note' && prefix !== 'formula' && prefix !== 'file') return { type: 'note', name: id };
  return { type: prefix, name: id.slice(i + 1) };
}

/* ================= evaluation ================= */

/** Evaluates an expression in a scope. Errors are thrown. */
export function evaluate(src: string, scope: Scope): Value {
  const f = formula(src);
  if (f.parseError) throw new BaseError(f.parseError);
  return f.evaluate(scope);
}

const typeName = (v: Value) => v.typeName;

/** Evaluates a parsed node (errors are thrown). */
export function evaluateNode(n: Node, s: Scope): Value {
  return ev(n, s);
}

/** Nesting of the running evaluation; 0 = a new top-level evaluation with a fresh step budget (Q1-01). */
let depth = 0;

function ev(n: Node, s: Scope): Value {
  if (depth === 0) resetSteps();
  if (depth >= EVAL_LIMITS.depth) throw new BaseError(t('Formel zu tief verschachtelt'));
  charge();
  depth++;
  try {
    const v = evNode(n, s);
    // Big results cost extra and must stay within the limits.
    if (v instanceof StringValue) {
      checkString(v.data.length);
      charge(stringCost(v.data.length));
    } else if (v instanceof ListValue) {
      checkList(v.length());
      charge(listCost(v.length()));
    }
    return v;
  } finally {
    depth--;
  }
}

/** A regular expression from a formula: patterns that can backtrack exponentially are refused (Q1-02). */
function safeRegExp(source: string, flags: string): RegExp {
  if (unsafeRegex(source)) throw new BaseError(t('Regulärer Ausdruck zu aufwendig (verschachtelte Wiederholungen oder Rückverweise)'));
  try {
    return new RegExp(source, flags);
  } catch {
    throw new BaseError(t('Ungültiger regulärer Ausdruck'));
  }
}

/** Text a regular expression runs on: at most `regexInput` characters. */
function regexInput(text: string): string {
  if (text.length > EVAL_LIMITS.regexInput) throw new BaseError(t('Text zu lang für einen regulären Ausdruck (höchstens {max} Zeichen)', { max: EVAL_LIMITS.regexInput }));
  return text;
}

/** String.replace with a regular expression, but the result never grows beyond the string limit. */
function boundedReplace(text: string, re: RegExp, replacement: string): string {
  let total = text.length;
  const out = text.replace(re, (...m: unknown[]) => {
    const hasGroups = typeof m[m.length - 1] === 'object' && m[m.length - 1] !== null;
    const groups = (hasGroups ? m[m.length - 1] : undefined) as Record<string, string> | undefined;
    const end = hasGroups ? m.length - 3 : m.length - 2;
    const match = m[0] as string;
    const offset = m[end] as number;
    const caps = m.slice(1, end) as (string | undefined)[];
    const r = substitution(replacement, match, offset, text, caps, groups);
    total += r.length - match.length;
    checkString(total);
    charge(1 + stringCost(r.length));
    return r;
  });
  return out;
}

/** GetSubstitution of the ECMAScript spec ($$, $&, $`, $', $n, $nn, $<name>). */
function substitution(rep: string, match: string, pos: number, str: string, caps: (string | undefined)[], groups?: Record<string, string>): string {
  if (!rep.includes('$')) return rep;
  let out = '';
  for (let i = 0; i < rep.length; i++) {
    const c = rep[i];
    if (c !== '$' || i === rep.length - 1) {
      out += c;
      continue;
    }
    const n = rep[i + 1];
    if (n === '$') {
      out += '$';
      i++;
    } else if (n === '&') {
      out += match;
      i++;
    } else if (n === '`') {
      out += str.slice(0, pos);
      i++;
    } else if (n === "'") {
      out += str.slice(pos + match.length);
      i++;
    } else if (/\d/.test(n)) {
      const two = rep.slice(i + 1, i + 3);
      if (/^\d\d$/.test(two) && +two >= 1 && +two <= caps.length) {
        out += caps[+two - 1] ?? '';
        i += 2;
      } else if (+n >= 1 && +n <= caps.length) {
        out += caps[+n - 1] ?? '';
        i++;
      } else out += c;
    } else if (n === '<' && groups) {
      const close = rep.indexOf('>', i + 2);
      if (close < 0) out += c;
      else {
        out += groups[rep.slice(i + 2, close)] ?? '';
        i = close;
      }
    } else out += c;
    checkString(out.length);
  }
  return out;
}

function evNode(n: Node, s: Scope): Value {
  switch (n.t) {
    case 'lit':
      return fromJS(n.v);
    case 'regex':
      return new RegExpValue(safeRegExp(n.source, n.flags));
    case 'list':
      checkList(n.items.length);
      return new ListValue(n.items.map((i) => ev(i, s)));
    case 'id':
      return s.getByIdentifier(n.name) ?? NULL;
    case 'un': {
      const v = ev(n.a, s);
      if (n.op === '!') return v === NULL ? v : new BooleanValue(!v.isTruthy());
      if (v === NULL) return v;
      if (!(v instanceof NumberValue)) throw new BaseError(t('Kann {value} nicht negieren', { value: v.toString() }));
      return new NumberValue(-v.data);
    }
    case 'bin':
      return binary(n, s);
    case 'mem': {
      const obj = ev(n.obj, s);
      if (!obj || obj === NULL) return NULL;
      const r = obj.objectAccess(n.name);
      if (r === null) throw new BaseError(t('„{index}“ gibt es beim Typ {type} nicht', { index: n.name, type: typeName(obj) }));
      return r;
    }
    case 'idx':
      return indexAccess(ev(n.obj, s), ev(n.index, s));
    case 'call':
      return call(n, s);
  }
}

function indexAccess(obj: Value, idx: Value): Value {
  if (!obj || obj === NULL || !idx || idx === NULL) return NULL;
  if (obj instanceof ListValue) {
    if (!(idx instanceof NumberValue)) throw new BaseError(t('Listenindex muss eine Zahl sein, erhalten: {type}', { type: typeName(idx) }));
    let i = idx.data;
    if (i < 0) i += obj.length();
    return obj.get(i);
  }
  if (obj instanceof ObjectValue) {
    if (!(idx instanceof StringValue)) throw new BaseError(t('Objektzugriff braucht eine Zeichenkette, erhalten: {type}', { type: typeName(idx) }));
    return obj.objectAccess(idx.data) ?? NULL;
  }
  if (obj instanceof StringValue) {
    if (!(idx instanceof NumberValue)) throw new BaseError(t('Index einer Zeichenkette muss eine Zahl sein, erhalten: {type}', { type: typeName(idx) }));
    return new StringValue(obj.data.charAt(idx.data));
  }
  if (idx instanceof StringValue) {
    const r = obj.objectAccess(idx.toString());
    if (r === null) throw new BaseError(t('„{index}“ gibt es beim Typ {type} nicht', { index: idx.data, type: typeName(obj) }));
    return r;
  }
  throw new BaseError(t('Index „{index}“ ist nur bei Listen möglich', { index: idx.toString() }));
}

/** Raw comparable of a value for <, >, <=, >= (like Obsidian: dates/durations as ms, numbers, else text). */
function comparable(v: Value): number | string {
  if (v instanceof DateValue) return v.ms;
  if (v instanceof DurationValue) return v.getMilliseconds();
  if (v instanceof NumberValue) return v.data;
  return v.toString();
}

function binary(n: Extract<Node, { t: 'bin' }>, s: Scope): Value {
  if (n.op === '&&') return new BooleanValue(ev(n.a, s).isTruthy() && ev(n.b, s).isTruthy());
  if (n.op === '||') return new BooleanValue(ev(n.a, s).isTruthy() || ev(n.b, s).isTruthy());
  let a = ev(n.a, s);
  let b = ev(n.b, s);
  switch (n.op) {
    case '==':
      return new BooleanValue(Value.looseEquals(a, b));
    case '!=':
      return new BooleanValue(!Value.looseEquals(a, b));
    case '<':
    case '>':
    case '<=':
    case '>=': {
      if (a === NULL || b === NULL) return NULL;
      if (a instanceof DateValue && b instanceof StringValue) b = DateValue.parseFromString(b.data) ?? b;
      else if (a instanceof DurationValue && b instanceof StringValue) b = DurationValue.parseFromString(b.data) ?? b;
      const x = comparable(a);
      const y = comparable(b);
      return new BooleanValue(n.op === '<' ? x < y : n.op === '>' ? x > y : n.op === '<=' ? x <= y : x >= y);
    }
  }
  // Arithmetic.
  const op = n.op;
  if (a instanceof NumberValue && b instanceof NumberValue) {
    switch (op) {
      case '+':
        return new NumberValue(a.data + b.data);
      case '-':
        return new NumberValue(a.data - b.data);
      case '*':
        return new NumberValue(a.data * b.data);
      case '/':
        return new NumberValue(a.data / b.data);
      case '%':
        return new NumberValue(a.data % b.data);
    }
    throw new BaseError(t('Unbekannter Operator {op}', { op }));
  }
  if (a instanceof DateValue && b instanceof StringValue) b = DurationValue.parseFromString(b.data) ?? b;
  if (a instanceof DateValue && b instanceof DurationValue) {
    if (op !== '+' && op !== '-') throw new BaseError(t('Ungültiger Operator für Datum'));
    return b.addToDate(a, op === '-');
  }
  if (a instanceof DurationValue && b instanceof NumberValue && (op === '*' || op === '/')) {
    const f = op === '*' ? b.data : 1 / b.data;
    return new DurationValue(a.years * f, a.months * f, a.days * f, a.hours * f, a.minutes * f, a.seconds * f, a.milliseconds * f);
  }
  if (a instanceof DurationValue && b instanceof DurationValue && (op === '+' || op === '-')) {
    const f = op === '+' ? 1 : -1;
    return new DurationValue(a.years + b.years * f, a.months + b.months * f, a.days + b.days * f, a.hours + b.hours * f, a.minutes + b.minutes * f, a.seconds + b.seconds * f, a.milliseconds + b.milliseconds * f);
  }
  if (a instanceof ListValue && b instanceof ListValue && op === '+') {
    checkList(a.length() + b.length());
    return a.concat(b);
  }
  if (op === '+' && (a instanceof StringValue || b instanceof StringValue)) {
    const x = a === NULL ? '' : a.toString();
    const y = b === NULL ? '' : b.toString();
    checkString(x.length + y.length);
    return new StringValue(x + y);
  }
  if (op === '-' && a instanceof DateValue && b instanceof DateValue) return DurationValue.fromMilliseconds(a.ms - b.ms);
  if (a === NULL || b === NULL) return NULL;
  throw new BaseError(t('Ungültiger Operator zwischen {a} und {b}', { a: typeName(a), b: typeName(b) }));
}

/* ================= functions ================= */

type Ctor = abstract new (...args: any[]) => Value;
interface Param {
  name: string;
  types: Ctor[];
  optional?: boolean;
  variadic?: boolean;
  /** Input widget in the filter editor. */
  widget?: string;
}
export interface BaseFunction {
  name: string;
  params: Param[];
  /** Returns a boolean – usable as an operator in the filter editor. */
  operator?: boolean;
  apply(scope: Scope, ...args: (Value | null)[]): Value;
}

const p = (name: string, ...types: Ctor[]): Param => ({ name, types });
const opt = (name: string, ...types: Ctor[]): Param => ({ name, types, optional: true });
const rest = (name: string, ...types: Ctor[]): Param => ({ name, types, variadic: true });
const ANY = Value as unknown as Ctor;
const OBJ = ObjectLike as unknown as Ctor;
const STR = StringValue as unknown as Ctor;
const NUM = NumberValue as unknown as Ctor;
const BOOL = BooleanValue as unknown as Ctor;
const LIST = ListValue as unknown as Ctor;
const OBJECT = ObjectValue as unknown as Ctor;
const DATE = DateValue as unknown as Ctor;
const FILE = FileValue as unknown as Ctor;
const LINK = LinkValue as unknown as Ctor;
const URL_ = UrlValue as unknown as Ctor;
const REGEXP = RegExpValue as unknown as Ctor;
const TAG = TagValue as unknown as Ctor;
const NUL = NullValue as unknown as Ctor;

const globals: Record<string, BaseFunction> = {};
const byType = new Map<Function, Record<string, BaseFunction>>();

function addGlobal(f: BaseFunction) {
  globals[f.name.toLowerCase()] = f;
}
function addFor(type: Function, f: BaseFunction) {
  let table = byType.get(type);
  if (!table) byType.set(type, (table = {}));
  table[f.name.toLowerCase()] = f;
}
const fn = (name: string, params: Param[], apply: BaseFunction['apply'], operator = false): BaseFunction => ({ name, params, apply, operator });
const test = (name: string, params: Param[], check: (scope: Scope, ...args: any[]) => boolean): BaseFunction => fn(name, params, (s, ...a) => new BooleanValue(check(s, ...a)), true);

/** Functions available for a value (own class first, then its parents). */
export function functionsFor(v: Value): Record<string, BaseFunction> {
  let out: Record<string, BaseFunction> = {};
  let c: any = v.constructor;
  while (c) {
    const table = byType.get(c);
    if (table) out = { ...table, ...out };
    if (c === Value) break;
    c = Object.getPrototypeOf(c);
  }
  return out;
}
function findFor(v: Value, name: string): BaseFunction | null {
  const lower = name.toLowerCase();
  let c: any = v.constructor;
  while (c) {
    const table = byType.get(c);
    if (table && Object.hasOwn(table, lower)) return table[lower];
    if (c === Value) break;
    c = Object.getPrototypeOf(c);
  }
  return null;
}
export const globalFunctions = () => Object.values(globals);

const ctxOf = (s: Scope) => s.ctx;

/* ----- global functions ----- */

addGlobal(fn('now', [], (s) => new DateValue(new Date(ctxOf(s).now), true)));
addGlobal(fn('today', [], (s) => new DateValue(new Date(ctxOf(s).now)).dateOnly()));
addGlobal(
  fn('date', [p('input', STR, DATE)], (_s, v) => {
    if (v instanceof DateValue) return v;
    const str = (v as StringValue).data;
    const d = DateValue.parseFromString(str);
    if (d) return d;
    if (/^\d{12}$/.test(str)) return new DateValue(new Date(+str.slice(0, 4), +str.slice(4, 6) - 1, +str.slice(6, 8), +str.slice(8, 10), +str.slice(10, 12)), true);
    if (/^\d{8}$/.test(str)) return new DateValue(new Date(+str.slice(0, 4), +str.slice(4, 6) - 1, +str.slice(6, 8)), false);
    return NULL;
  }),
);
addGlobal(fn('random', [], () => new NumberValue(Math.random())));
for (const name of ['min', 'max'] as const)
  addGlobal(
    fn(name, [rest('inputs', NUM)], (_s, ...vals) => {
      const nums = vals.filter(Boolean).map((v) => (v as NumberValue).data);
      return nums.length ? new NumberValue(name === 'min' ? Math.min(...nums) : Math.max(...nums)) : NULL;
    }),
  );
addGlobal(fn('list', [p('self', OBJ)], (_s, v) => (v instanceof ListValue ? v : new ListValue([v]))));
addGlobal(
  fn('link', [p('self', STR, FILE), opt('display', ANY)], (s, v, display) => {
    if (v instanceof UrlValue || (v instanceof StringValue && !(v instanceof LinkValue) && isUrl(v.data))) return new UrlValue((v as StringValue).data, display);
    if (v instanceof FileValue) return new LinkValue(ctxOf(s), v.file.path, '', display);
    const str = (v as StringValue).data;
    return LinkValue.parseFromString(ctxOf(s), str, '') ?? new LinkValue(ctxOf(s), str, '', display);
  }),
);
addGlobal(
  fn('number', [p('input', OBJ)], (_s, v) => {
    if (v instanceof NumberValue) return v;
    if (v instanceof StringValue) {
      const n = parseFloat(v.data);
      if (Number.isNaN(n)) throw new BaseError(t('„{value}“ ist keine Zahl', { value: v.data }));
      return new NumberValue(n);
    }
    if (v instanceof BooleanValue) return new NumberValue(v.data ? 1 : 0);
    if (v instanceof DateValue) return new NumberValue(v.ms);
    throw new BaseError(t('{type} lässt sich nicht in eine Zahl umwandeln', { type: typeName(v!) }));
  }),
);
addGlobal(fn('duration', [p('input', STR)], (_s, v) => DurationValue.parseFromString((v as StringValue).data) ?? NULL));
addGlobal(
  fn('image', [p('input', STR, FILE, LINK, URL_)], (_s, v) => {
    if (v instanceof LinkValue) {
      const f = v.resolve();
      return f ? new ImageValue(f.path) : NULL;
    }
    if (v instanceof StringValue) return new ImageValue(v.data);
    if (v instanceof FileValue) return new ImageValue(v.file.path);
    return NULL;
  }),
);
addGlobal(fn('icon', [p('input', STR)], (_s, v) => new IconValue((v as StringValue).data)));
addGlobal(
  fn('file', [p('input', STR, LINK, FILE)], (s, v) => {
    if (v instanceof FileValue) return v;
    const f = v instanceof LinkValue ? v.resolve() : ctxOf(s).resolveFile(stripSubpath((v as StringValue).data), '');
    return f ? new FileValue(ctxOf(s), f) : NULL;
  }),
);
addGlobal(fn('html', [p('input', STR)], (_s, v) => new HtmlValue((v as StringValue).data)));
addGlobal(fn('escapeHTML', [p('input', STR)], (_s, v) => new StringValue((v as StringValue).data.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!))));

/* ----- any value ----- */

addFor(Value, fn('toString', [p('self', ANY)], (_s, v) => new StringValue(v!.toString())));
addFor(Value, fn('isTruthy', [p('self', ANY)], (_s, v) => new BooleanValue(v!.isTruthy())));
addFor(Value, fn('isType', [p('self', ANY), p('type', STR)], (_s, v, type) => new BooleanValue(isOfType(v!, (type as StringValue).data))));
addFor(NullValue, test('isEmpty', [p('self', NUL)], () => true));

/* ----- strings ----- */

const str = (v: unknown) => (v as StringValue).data;
addFor(StringValue, test('startsWith', [p('self', STR), p('query', STR)], (_s, a, b) => str(a).startsWith(str(b))));
addFor(StringValue, test('endsWith', [p('self', STR), p('query', STR)], (_s, a, b) => str(a).endsWith(str(b))));
addFor(StringValue, fn('trim', [p('self', STR)], (_s, a) => (str(a).trim() === str(a) ? a! : new StringValue(str(a).trim()))));
addFor(StringValue, fn('title', [p('self', STR)], (_s, a) => new StringValue(str(a).split(' ').map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' '))));
addFor(StringValue, test('isEmpty', [p('self', STR)], (_s, a) => str(a).length === 0));
addFor(
  StringValue,
  fn('replace', [p('value', STR), p('pattern', STR, REGEXP), p('replacement', STR)], (_s, a, pattern, rep) => {
    if (pattern instanceof RegExpValue) return new StringValue(boundedReplace(regexInput(str(a)), pattern.regexp, str(rep)));
    if (str(pattern) === '') return a!;
    const parts = str(a).split(str(pattern));
    checkString(str(a).length + (parts.length - 1) * (str(rep).length - str(pattern).length));
    return new StringValue(parts.join(str(rep)));
  }),
);
addFor(StringValue, fn('reverse', [p('self', STR)], (_s, a) => new StringValue(str(a).split('').reverse().join(''))));
addFor(StringValue, fn('lower', [p('self', STR)], (_s, a) => new StringValue(str(a).toLowerCase())));
addFor(
  StringValue,
  fn('split', [p('self', STR), p('separator', STR, REGEXP), opt('n', NUM)], (_s, a, sep, n) => {
    const by = sep instanceof RegExpValue ? sep.regexp : str(sep);
    const text = sep instanceof RegExpValue ? regexInput(str(a)) : str(a);
    // At most one item more than allowed, so an oversized result is an error and never allocated (Q1-01).
    const max = EVAL_LIMITS.listLength + 1;
    const parts = text.split(by as string, n ? Math.max(0, Math.min(max, (n as NumberValue).data)) : max);
    checkList(parts.length);
    return new ListValue(parts);
  }),
);
addFor(StringValue, test('contains', [p('self', STR), p('value', STR)], (_s, a, b) => str(b) !== '' && str(a).toLowerCase().includes(str(b).toLowerCase())));
addFor(StringValue, test('containsAny', [p('self', STR), rest('values', STR)], (_s, a, ...vals) => vals.some((v) => str(a).toLowerCase().includes(str(v).toLowerCase()))));
addFor(StringValue, test('containsAll', [p('self', STR), rest('values', STR)], (_s, a, ...vals) => vals.every((v) => str(a).toLowerCase().includes(str(v).toLowerCase()))));
addFor(StringValue, fn('slice', [p('self', STR), p('start', NUM), opt('end', NUM)], (_s, a, start, end) => new StringValue(str(a).slice((start as NumberValue).data, end ? (end as NumberValue).data : undefined))));
addFor(StringValue, fn('repeat', [p('self', STR), p('count', NUM)], (_s, a, n) => {
  const count = Math.max(0, Math.min(100_000, Math.floor((n as NumberValue).data) || 0));
  checkString(str(a).length * count);
  return new StringValue(str(a).repeat(count));
}));

/* ----- numbers ----- */

const num = (v: unknown) => (v as NumberValue).data;
addFor(
  NumberValue,
  fn('round', [p('self', NUM), opt('digits', NUM)], (_s, a, digits) => {
    if (digits && num(digits) > 0) {
      const f = 10 ** num(digits);
      return new NumberValue(Math.round(num(a) * f) / f);
    }
    return new NumberValue(Math.round(num(a)));
  }),
);
addFor(NumberValue, fn('ceil', [p('self', NUM)], (_s, a) => new NumberValue(Math.ceil(num(a)))));
addFor(NumberValue, fn('floor', [p('self', NUM)], (_s, a) => new NumberValue(Math.floor(num(a)))));
addFor(NumberValue, fn('abs', [p('self', NUM)], (_s, a) => new NumberValue(Math.abs(num(a)))));
addFor(
  NumberValue,
  fn('toFixed', [p('self', NUM), p('precision', NUM)], (_s, a, prec) => {
    try {
      return new StringValue(num(a).toFixed(num(prec)));
    } catch (e) {
      throw new BaseError((e as Error).message);
    }
  }),
);
addFor(NumberValue, test('isEmpty', [p('self', NUM)], () => false));

/* ----- lists ----- */

const list = (v: unknown) => v as ListValue;
addFor(ListValue, test('isEmpty', [p('self', LIST)], (_s, a) => list(a).length() === 0));
addFor(ListValue, fn('earliest', [p('self', LIST)], (_s, a) => list(a).earliest()));
addFor(ListValue, fn('latest', [p('self', LIST)], (_s, a) => list(a).latest()));
addFor(ListValue, fn('median', [p('self', LIST)], (_s, a) => list(a).median()));
addFor(ListValue, fn('mean', [p('self', LIST)], (_s, a) => list(a).mean()));
addFor(ListValue, fn('max', [p('self', LIST)], (_s, a) => list(a).max()));
addFor(ListValue, fn('min', [p('self', LIST)], (_s, a) => list(a).min()));
addFor(ListValue, fn('sum', [p('self', LIST)], (_s, a) => list(a).sum()));
addFor(ListValue, fn('stddev', [p('self', LIST)], (_s, a) => list(a).stddev()));
addFor(ListValue, fn('join', [p('self', LIST), p('separator', STR)], (_s, a, sep) => list(a).join(str(sep))));
addFor(ListValue, fn('reverse', [p('self', LIST)], (_s, a) => list(a).reverse()));
addFor(ListValue, fn('flat', [p('self', LIST)], (_s, a) => list(a).flatten()));
addFor(ListValue, fn('unique', [p('self', LIST)], (_s, a) => list(a).unique()));
addFor(ListValue, test('contains', [p('self', LIST), { name: 'value', types: [ANY], widget: 'text' }], (_s, a, v) => list(a).includes(v)));
const listHasAll = (a: ListValue, vals: Value[], every: boolean) => {
  const items = vals.length === 1 && vals[0] instanceof ListValue ? (vals[0] as ListValue).items() : vals;
  return every ? items.every((v) => a.includes(v)) : items.some((v) => a.includes(v));
};
addFor(ListValue, test('containsAny', [p('self', LIST), rest('values', ANY)], (_s, a, ...vals) => listHasAll(list(a), vals, false)));
addFor(ListValue, test('containsAll', [p('self', LIST), rest('values', ANY)], (_s, a, ...vals) => listHasAll(list(a), vals, true)));
addFor(ListValue, fn('slice', [p('self', LIST), p('start', NUM), opt('end', NUM)], (_s, a, start, end) => list(a).slice(num(start), end ? num(end) : undefined)));
addFor(ListValue, fn('sort', [p('self', LIST)], (_s, a) => list(a).sort()));
// map/filter/reduce are evaluated lazily in call(); these entries exist for discovery.
addFor(ListValue, fn('map', [p('self', LIST), p('value', ANY)], (_s, a) => a!));
addFor(ListValue, fn('filter', [p('self', LIST), p('value', BOOL)], (_s, a) => a!));
addFor(ListValue, fn('reduce', [p('self', LIST), p('value', ANY), p('acc', ANY)], (_s, a) => a!));

/* ----- objects ----- */

addFor(ObjectValue, test('isEmpty', [p('self', OBJECT)], (_s, a) => (a as ObjectValue).isEmpty()));
addFor(ObjectValue, fn('keys', [p('self', OBJECT)], (_s, a) => new ListValue((a as ObjectValue).keys())));
addFor(ObjectValue, fn('values', [p('self', OBJECT)], (_s, a) => new ListValue((a as ObjectValue).valuesRaw())));
addFor(ObjectValue, fn('map', [p('self', OBJECT), p('value', ANY)], (_s, a) => new ListValue((a as ObjectValue).valuesRaw())));
addFor(ObjectValue, fn('filter', [p('self', OBJECT), p('value', BOOL)], (_s, a) => a!));

/* ----- regular expressions ----- */

addFor(
  RegExpValue,
  test('matches', [p('self', REGEXP), p('value', STR)], (_s, re, v) => {
    const r = (re as RegExpValue).regexp;
    r.lastIndex = 0;
    return r.test(regexInput(str(v)));
  }),
);

/* ----- dates ----- */

const date = (v: unknown) => v as DateValue;
addFor(DateValue, fn('format', [p('self', DATE), p('format', STR)], (_s, a, f) => new StringValue(formatMoment(date(a).date, str(f)))));
addFor(DateValue, fn('date', [p('self', DATE)], (_s, a) => (date(a).time ? date(a).dateOnly() : a!)));
addFor(DateValue, fn('time', [p('self', DATE)], (_s, a) => new StringValue(date(a).printTime())));
addFor(DateValue, fn('relative', [p('self', DATE)], (_s, a) => new RelativeDateValue(date(a).date, date(a).time)));
addFor(DateValue, test('isEmpty', [p('self', DATE)], () => false));

/* ----- files and links ----- */

addFor(FileValue, fn('asLink', [p('self', FILE), opt('display', ANY)], (s, f, display) => new LinkValue(ctxOf(s), (f as FileValue).file.path, '', display)));
addFor(
  FileValue,
  test('hasLink', [p('self', FILE), { name: 'dest', types: [FILE, LINK, STR], widget: 'file' }], (s, f, dest) => {
    let target: BaseFile | null;
    let raw: string;
    if (dest instanceof FileValue) {
      target = dest.file;
      raw = dest.file.path;
    } else if (dest instanceof LinkValue) {
      target = dest.resolve();
      raw = target ? target.path : dest.data;
    } else {
      target = ctxOf(s).resolveFile(stripSubpath(str(dest)), '');
      raw = str(dest);
    }
    const links = (f as FileValue).getLinks();
    for (let i = 0; i < links.length(); i++) {
      const l = links.get(i);
      if (!(l instanceof LinkValue)) continue;
      if (target && l.resolve()?.path === target.path) return true;
      if (!target && l.data === raw) return true;
    }
    return false;
  }),
);
addFor(
  FileValue,
  test('inFolder', [p('self', FILE), { name: 'folder', types: [STR], widget: 'folder' }], (_s, f, folder) => {
    let dir = str(folder).replace(/[\\/]+/g, '/').replace(/^\/+|\/+$/g, '');
    if (dir === '') dir = '/';
    dir = dir.normalize('NFC');
    return dir === '/' || (f as FileValue).file.path.startsWith(dir + '/');
  }),
);
addFor(
  FileValue,
  test('hasTag', [p('self', FILE), { name: 'values', types: [STR], variadic: true, widget: 'tags' }], (_s, f, ...tags) => {
    const wanted = tags.map((x) => new TagValue(str(x)));
    const own = (f as FileValue).getTags();
    for (let i = 0; i < own.length(); i++) {
      const tag = own.get(i) as TagValue;
      if (wanted.some((w) => tag.tagMatches(w))) return true;
    }
    return false;
  }),
);
addFor(FileValue, test('hasProperty', [p('self', FILE), { name: 'property', types: [STR], widget: 'property' }], (_s, f, prop) => (f as FileValue).getProps().keys().includes(str(prop))));
addFor(
  LinkValue,
  test('linksTo', [p('self', LINK), p('file', FILE)], (s, l, f) => ctxOf(s).resolveFile(stripSubpath((l as LinkValue).data), '')?.path === (f as FileValue).file.path),
);
addFor(
  LinkValue,
  fn('asFile', [p('self', LINK)], (s, l) => {
    const f = (l as LinkValue).resolve();
    return f ? new FileValue(ctxOf(s), f) : NULL;
  }),
);
addFor(TagValue, test('matches', [p('self', TAG), p('tag', STR)], (_s, tag, other) => (tag as TagValue).tagMatches(other!)));

/* ----- calls ----- */

function call(n: Extract<Node, { t: 'call' }>, s: Scope): Value {
  let subjectNode: Node | null = null;
  let name: string;
  if (n.callee.t === 'mem') {
    subjectNode = n.callee.obj;
    name = n.callee.name;
  } else if (n.callee.t === 'id') name = n.callee.name;
  else throw new BaseError(t('Ungültiger Funktionsname'));
  let args = n.args;

  if (name === 'if') {
    const count = args.length + (subjectNode ? 1 : 0);
    if (count < 2) throw new BaseError(t('Funktion „{function}“: zu wenige Argumente', { function: name }));
    if (count > 3) throw new BaseError(t('Funktion „{function}“: zu viele Argumente', { function: name }));
    let cond = subjectNode;
    if (!cond) {
      cond = args[0];
      args = args.slice(1);
    }
    return ev(cond, s).isTruthy() ? ev(args[0], s) : args.length === 2 ? ev(args[1], s) : NULL;
  }

  let subject: Value | null = null;
  let f: BaseFunction | null;
  if (subjectNode) {
    subject = ev(subjectNode, s) ?? NULL;
    f = findFor(subject, name);
    if (!f && subject === NULL) return NULL;
  } else f = Object.hasOwn(globals, name.toLowerCase()) ? globals[name.toLowerCase()] : null;

  if (subject instanceof ListValue && (name === 'reduce' || name === 'filter' || name === 'map')) {
    const items = subject;
    if (name === 'reduce') {
      if (args.length < 2) throw new BaseError(t('Funktion „{function}“: zu wenige Argumente', { function: name }));
      if (args.length > 2) throw new BaseError(t('Funktion „{function}“: zu viele Argumente', { function: name }));
      let acc = ev(args[1], s);
      for (let i = 0; i < items.length(); i++) acc = ev(args[0], new LocalScope(s, { index: new NumberValue(i), value: items.get(i), acc }));
      return acc;
    }
    if (args.length < 1) throw new BaseError(t('Funktion „{function}“: zu wenige Argumente', { function: name }));
    if (args.length > 1) throw new BaseError(t('Funktion „{function}“: zu viele Argumente', { function: name }));
    const out: Value[] = [];
    for (let i = 0; i < items.length(); i++) {
      const value = items.get(i);
      const local = new LocalScope(s, { index: new NumberValue(i), value });
      if (name === 'filter') {
        if (ev(args[0], local).isTruthy()) out.push(value);
      } else out.push(ev(args[0], local));
    }
    return new ListValue(out);
  }
  if (subject instanceof ObjectValue && (name === 'filter' || name === 'map')) {
    if (args.length < 1) throw new BaseError(t('Funktion „{function}“: zu wenige Argumente', { function: name }));
    if (args.length > 1) throw new BaseError(t('Funktion „{function}“: zu viele Argumente', { function: name }));
    const obj = subject;
    if (name === 'filter') {
      const out: Record<string, Value> = {};
      for (const key of obj.keys()) {
        const value = obj.get(key);
        if (ev(args[0], new LocalScope(s, { key: new StringValue(key), value })).isTruthy()) out[key] = value;
      }
      return new ObjectValue(out);
    }
    return new ListValue(obj.keys().map((key) => ev(args[0], new LocalScope(s, { key: new StringValue(key), value: obj.get(key) }))));
  }

  if (!f) {
    throw new BaseError(
      subject ? t('Funktion „{function}“ gibt es für den Typ {type} nicht', { function: name, type: typeName(subject) }) : t('Funktion „{function}“ nicht gefunden', { function: name }),
    );
  }

  // Argument binding with type checks (a missing value makes the whole call null).
  const params = f.params;
  let pi = 0;
  const bound: (Value | null)[] = [];
  const bind = (v: Value): boolean => {
    if (pi === params.length) {
      if (!params[params.length - 1]?.variadic) throw new BaseError(t('Funktion „{function}“: zu viele Argumente', { function: name }));
      pi--;
    }
    const param = params[pi];
    if (param.optional && v === NULL) bound.push(null);
    else {
      if (!param.types.some((c) => v instanceof c)) {
        if (v === NULL) return false;
        throw new BaseError(t('Typfehler in „{function}“, Parameter „{parameter}“: erwartet {expected}, erhalten {given}', { function: name, parameter: param.name, expected: String((param.types[0] as any).type), given: typeName(v) }));
      }
      bound.push(v);
    }
    pi++;
    return true;
  };
  if (subject && !bind(subject)) return NULL;
  for (const a of args) if (!bind(ev(a, s) ?? NULL)) return NULL;
  for (let i = pi; i < params.length; i++) if (!params[i].optional && !params[i].variadic) throw new BaseError(t('Funktion „{function}“: zu wenige Argumente', { function: name }));
  return f.apply(s, ...bound) ?? NULL;
}

/** Kept for callers that need a primitive number (summaries, charts). */
export function toNumber(v: Value): number | null {
  if (v instanceof NumberValue) return Number.isNaN(v.data) ? null : v.data;
  if (v instanceof PrimitiveValue && typeof v.data === 'string') {
    const n = Number(v.data.trim());
    return v.data.trim() === '' || Number.isNaN(n) ? null : n;
  }
  return null;
}

/* ================= completion catalog (formula editor) ================= */

export interface CompletionItem {
  label: string;
  /** "function" (inserted with parentheses), "method", "field", "property", "keyword". */
  kind: 'function' | 'method' | 'field' | 'property' | 'keyword';
  detail?: string;
}

const FILE_FIELDS = ['file', 'name', 'basename', 'fullname', 'path', 'folder', 'ext', 'ctime', 'mtime', 'size', 'links', 'embeds', 'backlinks', 'tags', 'properties'];

function methodsOf(type: Function): CompletionItem[] {
  const out = new Map<string, CompletionItem>();
  let c: any = type;
  while (c) {
    const table = byType.get(c);
    if (table) for (const f of Object.values(table)) if (!out.has(f.name)) out.set(f.name, { label: f.name, kind: 'method', detail: String(c.type) });
    if (c === Value) break;
    c = Object.getPrototypeOf(c);
  }
  return [...out.values()];
}

/**
 * Suggestions for the formula editor at the end of `before` (the text left of the cursor):
 * after "file." file fields and methods, after "formula." formulas, after "note." properties,
 * after another "." every method and field, otherwise functions, properties and keywords.
 * Returns the typed prefix that the chosen item replaces.
 */
export function completions(before: string, ctx: { properties: string[]; formulas: string[] }): { from: number; items: CompletionItem[] } {
  const m = /(?:([\p{L}_$][\p{L}\p{N}_$]*)?(\.))?([\p{L}_$][\p{L}\p{N}_$]*)?$/u.exec(before)!;
  const word = m[3] ?? '';
  const from = before.length - word.length;
  const owner = m[2] ? (m[1] ?? '') : null;
  // Inside a string literal: no suggestions.
  const quotes = (before.match(/"/g) ?? []).length + (before.match(/'/g) ?? []).length;
  if (quotes % 2 === 1) return { from, items: [] };
  let items: CompletionItem[];
  if (owner === null) {
    if (/[\p{N}]$/u.test(before.slice(0, from))) return { from, items: [] };
    items = [
      ...globalFunctions().map((f) => ({ label: f.name, kind: 'function' as const })),
      ...['file', 'note', 'formula', 'this'].map((k) => ({ label: k, kind: 'keyword' as const })),
      ...ctx.properties.map((p) => ({ label: p, kind: 'property' as const })),
      ...['true', 'false', 'null'].map((k) => ({ label: k, kind: 'keyword' as const })),
    ];
  } else if (owner === 'file') items = [...FILE_FIELDS.map((f) => ({ label: f, kind: 'field' as const })), ...methodsOf(FileValue)];
  else if (owner === 'formula') items = ctx.formulas.map((f) => ({ label: f, kind: 'property' as const }));
  else if (owner === 'note') items = ctx.properties.map((p) => ({ label: p, kind: 'property' as const }));
  else if (owner === 'this') items = [...['file', 'note', 'formula'].map((k) => ({ label: k, kind: 'keyword' as const })), ...ctx.properties.map((p) => ({ label: p, kind: 'property' as const }))];
  else {
    const all = new Map<string, CompletionItem>();
    for (const t of [StringValue, NumberValue, ListValue, ObjectValue, DateValue, DurationValue, FileValue, LinkValue, RegExpValue, TagValue, NullValue])
      for (const it of methodsOf(t)) if (!all.has(it.label)) all.set(it.label, it);
    for (const f of ['length', 'year', 'month', 'day', 'hour', 'minute', 'second', 'millisecond', 'timestamp', 'years', 'months', 'weeks', 'days', 'hours', 'minutes', 'seconds', 'milliseconds', ...FILE_FIELDS])
      if (!all.has(f)) all.set(f, { label: f, kind: 'field' });
    items = [...all.values()];
  }
  const w = word.toLowerCase();
  const seen = new Set<string>();
  const filtered = items.filter((i) => i.label.toLowerCase().startsWith(w) && i.label !== word && !seen.has(i.label) && seen.add(i.label));
  return { from, items: filtered.slice(0, 50) };
}
