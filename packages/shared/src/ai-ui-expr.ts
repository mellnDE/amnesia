import { locale, t } from './i18n.js';

/**
 * Formulas of interactive views (2.20): a small, JavaScript-like expression language the model writes for computed
 * values (`k * (1 + z/100) ** j`, `map(range(0, j + 1), y => …)`). Parsed and evaluated here, never with `eval`:
 * only the operators below, the state variables of the view and the functions of `FUNCTIONS`. Every evaluation has a
 * step budget and lists/strings have a size limit, so a formula cannot hang the page.
 */

export type UiValue = number | string | boolean | null | UiValue[] | { [key: string]: UiValue } | UiFn;
/** A lambda (`y => y * 2`) or built-in function as a value. */
export interface UiFn {
  readonly fn: (args: UiValue[], b: Budget) => UiValue;
}

export class UiExprError extends Error {}

type Node =
  | { t: 'lit'; v: number | string | boolean | null }
  | { t: 'id'; name: string }
  | { t: 'list'; items: Node[] }
  | { t: 'un'; op: string; a: Node }
  | { t: 'bin'; op: string; a: Node; b: Node }
  | { t: 'cond'; c: Node; a: Node; b: Node }
  | { t: 'mem'; obj: Node; name: string }
  | { t: 'idx'; obj: Node; index: Node }
  | { t: 'call'; callee: Node; args: Node[] }
  | { t: 'fn'; params: string[]; body: Node };

/** Limits of one evaluation. */
export const UI_EXPR_LIMITS = { steps: 200_000, list: 10_000, string: 20_000, source: 2000, depth: 64 } as const;

export class Budget {
  steps = 0;
  tick(n = 1) {
    this.steps += n;
    if (this.steps > UI_EXPR_LIMITS.steps) throw new UiExprError(t('Formel zu aufwendig'));
  }
}

/* ---------------- lexer ---------------- */

type Tok = { k: 'num'; v: number } | { k: 'str'; v: string } | { k: 'id'; v: string } | { k: 'op'; v: string } | { k: 'eof' };
const OPS = ['===', '!==', '**', '==', '!=', '<=', '>=', '&&', '||', '=>', '<', '>', '+', '-', '*', '/', '%', '^', '!', '?', ':', '(', ')', '[', ']', ',', '.'];

function lex(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (/\d/.test(c) || (c === '.' && /\d/.test(src[i + 1] ?? ''))) {
      const m = /^(\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(src.slice(i))!;
      out.push({ k: 'num', v: parseFloat(m[0]) });
      i += m[0].length;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      let s = '';
      while (j < src.length && src[j] !== c) {
        if (src[j] === '\\' && j + 1 < src.length) {
          const n = src[j + 1];
          s += n === 'n' ? '\n' : n === 't' ? '\t' : n;
          j += 2;
        } else s += src[j++];
      }
      if (j >= src.length) throw new UiExprError(t('Zeichenkette nicht abgeschlossen'));
      out.push({ k: 'str', v: s });
      i = j + 1;
      continue;
    }
    if (/[\p{L}_$]/u.test(c)) {
      let j = i + 1;
      while (j < src.length && /[\p{L}\p{N}_$]/u.test(src[j])) j++;
      out.push({ k: 'id', v: src.slice(i, j) });
      i = j;
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (!op) throw new UiExprError(t('Unerwartetes Zeichen „{c}“', { c }));
    out.push({ k: 'op', v: op });
    i += op.length;
  }
  out.push({ k: 'eof' });
  return out;
}

/* ---------------- parser ---------------- */

class Parser {
  private i = 0;
  private depth = 0;
  constructor(private toks: Tok[]) {}
  private peek(o = 0) {
    return this.toks[Math.min(this.i + o, this.toks.length - 1)];
  }
  private isOp(v: string, o = 0) {
    const tk = this.peek(o);
    return tk.k === 'op' && tk.v === v;
  }
  private eat(v: string) {
    if (!this.isOp(v)) throw new UiExprError(t('„{op}“ erwartet', { op: v }));
    this.i++;
  }
  parse(): Node {
    const n = this.expr();
    if (this.peek().k !== 'eof') throw new UiExprError(t('Unerwartetes Ende der Formel'));
    return n;
  }
  private nest<T>(f: () => T): T {
    if (++this.depth > UI_EXPR_LIMITS.depth) throw new UiExprError(t('Formel zu tief verschachtelt'));
    try {
      return f();
    } finally {
      this.depth--;
    }
  }
  private expr(): Node {
    return this.nest(() => {
      // Lambdas: `x => …` and `(a, b) => …`.
      const a = this.peek();
      if (a.k === 'id' && this.isOp('=>', 1)) {
        this.i += 2;
        return { t: 'fn', params: [a.v], body: this.expr() };
      }
      if (this.isOp('(')) {
        let j = 1;
        const params: string[] = [];
        while (this.peek(j).k === 'id') {
          params.push((this.peek(j) as { v: string }).v);
          if (this.isOp(',', j + 1)) j += 2;
          else {
            j++;
            break;
          }
        }
        if ((params.length === 0 && this.isOp(')', 1) && this.isOp('=>', 2)) || (params.length && this.isOp(')', j) && this.isOp('=>', j + 1))) {
          this.i += params.length ? j + 2 : 3;
          return { t: 'fn', params, body: this.expr() };
        }
      }
      return this.cond();
    });
  }
  private cond(): Node {
    const c = this.or();
    if (!this.isOp('?')) return c;
    this.i++;
    const a = this.expr();
    this.eat(':');
    return { t: 'cond', c, a, b: this.expr() };
  }
  private binary(next: () => Node, ops: string[]): Node {
    let a = next();
    for (;;) {
      const tk = this.peek();
      if (tk.k !== 'op' || !ops.includes(tk.v)) return a;
      this.i++;
      a = { t: 'bin', op: tk.v, a, b: next() };
    }
  }
  private or = (): Node => this.binary(this.and, ['||']);
  private and = (): Node => this.binary(this.eq, ['&&']);
  private eq = (): Node => this.binary(this.cmp, ['==', '!=', '===', '!==']);
  private cmp = (): Node => this.binary(this.add, ['<', '<=', '>', '>=']);
  private add = (): Node => this.binary(this.mul, ['+', '-']);
  private mul = (): Node => this.binary(this.unary, ['*', '/', '%']);
  private unary = (): Node =>
    this.nest(() => {
      const tk = this.peek();
      if (tk.k === 'op' && (tk.v === '!' || tk.v === '-' || tk.v === '+')) {
        this.i++;
        return { t: 'un', op: tk.v, a: this.unary() };
      }
      return this.pow();
    });
  private pow(): Node {
    const a = this.postfix();
    if (this.isOp('**') || this.isOp('^')) {
      this.i++;
      return { t: 'bin', op: '**', a, b: this.unary() };
    }
    return a;
  }
  private postfix(): Node {
    let n = this.primary();
    for (;;) {
      if (this.isOp('[')) {
        this.i++;
        const index = this.expr();
        this.eat(']');
        n = { t: 'idx', obj: n, index };
      } else if (this.isOp('(')) {
        this.i++;
        n = { t: 'call', callee: n, args: this.list(')') };
      } else if (this.isOp('.')) {
        this.i++;
        const id = this.peek();
        if (id.k !== 'id') throw new UiExprError(t('Name nach „.“ erwartet'));
        this.i++;
        n = { t: 'mem', obj: n, name: id.v };
      } else return n;
    }
  }
  private list(end: string): Node[] {
    const items: Node[] = [];
    if (this.isOp(end)) {
      this.i++;
      return items;
    }
    for (;;) {
      items.push(this.expr());
      if (this.isOp(',')) {
        this.i++;
        if (this.isOp(end)) break;
        continue;
      }
      break;
    }
    this.eat(end);
    return items;
  }
  private primary(): Node {
    const tk = this.peek();
    if (tk.k === 'num' || tk.k === 'str') {
      this.i++;
      return { t: 'lit', v: tk.v };
    }
    if (tk.k === 'id') {
      this.i++;
      if (tk.v === 'true' || tk.v === 'false') return { t: 'lit', v: tk.v === 'true' };
      if (tk.v === 'null') return { t: 'lit', v: null };
      return { t: 'id', name: tk.v };
    }
    if (this.isOp('(')) {
      this.i++;
      const n = this.expr();
      this.eat(')');
      return n;
    }
    if (this.isOp('[')) {
      this.i++;
      return { t: 'list', items: this.list(']') };
    }
    throw new UiExprError(tk.k === 'eof' ? t('Formel endet zu früh') : t('Unerwartetes „{tok}“', { tok: tk.k === 'op' ? tk.v : String((tk as { v: unknown }).v) }));
  }
}

const cache = new Map<string, Node | UiExprError>();

/** The parsed formula (cached); throws `UiExprError` with a readable message. */
export function parseUiExpr(src: string): Node {
  if (src.length > UI_EXPR_LIMITS.source) throw new UiExprError(t('Formel zu lang'));
  let n = cache.get(src);
  if (!n) {
    try {
      n = new Parser(lex(src)).parse();
    } catch (e) {
      n = e instanceof UiExprError ? e : new UiExprError(String(e));
    }
    if (cache.size > 2000) cache.clear();
    cache.set(src, n);
  }
  if (n instanceof UiExprError) throw n;
  return n;
}

/* ---------------- values ---------------- */

/**
 * Display formats. `percent`: the value is already in percent (6.5 → "6,5 %", like a slider for an interest rate);
 * `ratio`: a share from 0 to 1 shown as percent (done/total = 0.25 → "25 %").
 */
export const UI_FORMATS = ['number', 'currency', 'eur', 'percent', 'ratio', 'text', 'date', 'integer'] as const;
export type UiFormat = (typeof UI_FORMATS)[number];

/** A value for display (`format`: number, currency/eur, percent, ratio, integer, date, text). */
export function formatUiValue(v: UiValue, format?: UiFormat, digits?: number, unit?: string): string {
  const loc = locale();
  const n = uiNum(v);
  const suffix = unit ? ` ${unit}` : '';
  if (typeof v === 'number' || (format && format !== 'text' && format !== 'date' && Number.isFinite(n) && typeof v !== 'boolean')) {
    if (!Number.isFinite(n)) return '–';
    switch (format) {
      case 'currency':
      case 'eur':
        return n.toLocaleString(loc, { style: 'currency', currency: 'EUR', maximumFractionDigits: digits ?? (Math.abs(n) >= 1000 ? 0 : 2), minimumFractionDigits: digits ?? (Math.abs(n) >= 1000 ? 0 : 2) });
      case 'percent':
        return `${n.toLocaleString(loc, { maximumFractionDigits: digits ?? 1 })} %`;
      case 'ratio':
        return `${(n * 100).toLocaleString(loc, { maximumFractionDigits: digits ?? 1 })} %`;
      case 'integer':
        return Math.round(n).toLocaleString(loc) + suffix;
      default:
        return n.toLocaleString(loc, { maximumFractionDigits: digits ?? (Math.abs(n) >= 100 ? 0 : 2), minimumFractionDigits: digits ?? 0 }) + suffix;
    }
  }
  if (format === 'date' && typeof v === 'string') {
    const d = new Date(v);
    if (!Number.isNaN(d.getTime())) return d.toLocaleDateString(loc);
  }
  return uiText(v) + suffix;
}

const isFn = (v: UiValue): v is UiFn => typeof v === 'object' && v !== null && !Array.isArray(v) && typeof (v as UiFn).fn === 'function';
const isObj = (v: UiValue): v is { [key: string]: UiValue } => typeof v === 'object' && v !== null && !Array.isArray(v) && !isFn(v);

export function uiNum(v: UiValue): number {
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v.replace(',', '.')))) return Number(v.replace(',', '.'));
  if (v === null) return 0;
  return NaN;
}

export const uiTruthy = (v: UiValue): boolean => (Array.isArray(v) ? v.length > 0 : typeof v === 'number' ? v !== 0 && !Number.isNaN(v) : !!v);

export function uiText(v: UiValue): string {
  if (v === null) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? String(Math.round(v * 1e10) / 1e10) : '–';
  if (typeof v === 'string') return v;
  if (typeof v === 'boolean') return v ? t('ja') : t('nein');
  if (Array.isArray(v)) return v.map(uiText).join(', ');
  if (isFn(v)) return 'ƒ';
  return JSON.stringify(v);
}

function list(v: UiValue, name: string): UiValue[] {
  if (Array.isArray(v)) return v;
  throw new UiExprError(t('{name} erwartet eine Liste', { name }));
}
function fnOf(v: UiValue, name: string): UiFn {
  if (isFn(v)) return v;
  throw new UiExprError(t('{name} erwartet eine Funktion', { name }));
}
function cap<T>(a: T[]): T[] {
  if (a.length > UI_EXPR_LIMITS.list) throw new UiExprError(t('Liste zu lang (höchstens {n} Einträge)', { n: UI_EXPR_LIMITS.list }));
  return a;
}
function capStr(s: string): string {
  if (s.length > UI_EXPR_LIMITS.string) throw new UiExprError(t('Text zu lang'));
  return s;
}
const nums = (args: UiValue[]) => (args.length === 1 && Array.isArray(args[0]) ? args[0] : args).map(uiNum);

function equal(a: UiValue, b: UiValue): boolean {
  if (typeof a === 'number' || typeof b === 'number') return uiNum(a) === uiNum(b);
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => equal(x, b[i]));
  return a === b;
}
function compare(a: UiValue, b: UiValue): number {
  if (typeof a === 'string' && typeof b === 'string') return a.localeCompare(b);
  return uiNum(a) - uiNum(b);
}

/** Built-in functions (names are case-insensitive). */
const F: Record<string, (args: UiValue[], b: Budget) => UiValue> = {
  round: ([x, d]) => {
    const f = 10 ** Math.max(0, Math.min(10, Math.trunc(uiNum(d ?? 0))));
    return Math.round(uiNum(x) * f) / f;
  },
  floor: ([x]) => Math.floor(uiNum(x)),
  ceil: ([x]) => Math.ceil(uiNum(x)),
  abs: ([x]) => Math.abs(uiNum(x)),
  sqrt: ([x]) => Math.sqrt(uiNum(x)),
  pow: ([x, y]) => uiNum(x) ** uiNum(y),
  exp: ([x]) => Math.exp(uiNum(x)),
  log: ([x]) => Math.log(uiNum(x)),
  log10: ([x]) => Math.log10(uiNum(x)),
  sin: ([x]) => Math.sin(uiNum(x)),
  cos: ([x]) => Math.cos(uiNum(x)),
  tan: ([x]) => Math.tan(uiNum(x)),
  min: (a) => (nums(a).length ? Math.min(...nums(a)) : null),
  max: (a) => (nums(a).length ? Math.max(...nums(a)) : null),
  sum: (a) => nums(a).reduce((s, x) => s + x, 0),
  avg: (a) => (nums(a).length ? nums(a).reduce((s, x) => s + x, 0) / nums(a).length : null),
  clamp: ([x, lo, hi]) => Math.min(uiNum(hi), Math.max(uiNum(lo), uiNum(x))),
  len: ([x]) => (Array.isArray(x) ? x.length : typeof x === 'string' ? x.length : isObj(x) ? Object.keys(x).length : 0),
  range: ([a, b, s]) => {
    let from = uiNum(a);
    let to = uiNum(b);
    if (b === undefined) [from, to] = [0, from];
    const step = s === undefined ? 1 : uiNum(s);
    if (!Number.isFinite(from) || !Number.isFinite(to) || !Number.isFinite(step) || step === 0) throw new UiExprError(t('range: ungültige Werte'));
    const n = Math.max(0, Math.ceil((to - from) / step));
    cap(new Array(Math.min(n, UI_EXPR_LIMITS.list + 1)));
    return Array.from({ length: n }, (_, i) => Math.round((from + i * step) * 1e10) / 1e10);
  },
  map: ([l, f], b) => {
    const fn = fnOf(f, 'map');
    return list(l, 'map').map((x, i) => (b.tick(), fn.fn([x, i], b)));
  },
  filter: ([l, f], b) => {
    const fn = fnOf(f, 'filter');
    return list(l, 'filter').filter((x, i) => (b.tick(), uiTruthy(fn.fn([x, i], b))));
  },
  reduce: ([l, f, init], b) => {
    const fn = fnOf(f, 'reduce');
    return list(l, 'reduce').reduce<UiValue>((acc, x, i) => (b.tick(), fn.fn([acc, x, i], b)), init ?? 0);
  },
  sort: ([l, f], b) => {
    const a = [...list(l, 'sort')];
    if (f === undefined) return a.sort(compare);
    const fn = fnOf(f, 'sort');
    return a.sort((x, y) => (b.tick(), uiNum(fn.fn([x, y], b))));
  },
  reverse: ([l]) => [...list(l, 'reverse')].reverse(),
  slice: ([l, s, e]) => (typeof l === 'string' ? l.slice(uiNum(s), e === undefined ? undefined : uiNum(e)) : list(l, 'slice').slice(uiNum(s), e === undefined ? undefined : uiNum(e))),
  concat: (a) => cap(a.flatMap((x) => (Array.isArray(x) ? x : [x]))),
  join: ([l, sep]) => capStr(list(l, 'join').map(uiText).join(sep === undefined ? ', ' : uiText(sep))),
  contains: ([h, n]) => (typeof h === 'string' ? h.toLowerCase().includes(uiText(n).toLowerCase()) : Array.isArray(h) ? h.some((x) => equal(x, n)) : false),
  indexof: ([l, v]) => (Array.isArray(l) ? l.findIndex((x) => equal(x, v)) : typeof l === 'string' ? l.indexOf(uiText(v)) : -1),
  keys: ([o]) => (isObj(o) ? Object.keys(o) : []),
  values: ([o]) => (isObj(o) ? Object.values(o) : []),
  if: ([c, a, b]) => (uiTruthy(c) ? (a ?? null) : (b ?? null)),
  number: ([x]) => uiNum(x),
  text: ([x]) => uiText(x),
  fixed: ([x, d]) => uiNum(x).toFixed(Math.max(0, Math.min(10, Math.trunc(uiNum(d ?? 2))))),
  upper: ([x]) => uiText(x).toUpperCase(),
  lower: ([x]) => uiText(x).toLowerCase(),
  trim: ([x]) => uiText(x).trim(),
  split: ([x, sep]) => cap(uiText(x).split(sep === undefined ? ',' : uiText(sep))),
  repeat: ([x, n]) => capStr(uiText(x).repeat(Math.max(0, Math.min(UI_EXPR_LIMITS.string, Math.trunc(uiNum(n)))))),
  isnumber: ([x]) => typeof x === 'number' && Number.isFinite(x),
  // Money: payment per period of a loan, and the future value of regular savings (rate per period).
  pmt: ([rate, n, pv]) => {
    const r = uiNum(rate);
    const p = uiNum(n);
    return r === 0 ? uiNum(pv) / p : (uiNum(pv) * r) / (1 - (1 + r) ** -p);
  },
  fv: ([rate, n, pmt, pv]) => {
    const r = uiNum(rate);
    const p = uiNum(n);
    const g = (1 + r) ** p;
    return uiNum(pv ?? 0) * g + (r === 0 ? uiNum(pmt) * p : (uiNum(pmt) * (g - 1)) / r);
  },
  // Dates as "YYYY-MM-DD": today, the days between two dates, a date plus days.
  today: () => new Date().toISOString().slice(0, 10),
  days: ([a, b]) => Math.round((Date.parse(uiText(b)) - Date.parse(uiText(a))) / 86_400_000),
  adddays: ([a, n]) => {
    const d = new Date(Date.parse(uiText(a)) + uiNum(n) * 86_400_000);
    return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
  },
};
F.mean = F.avg;
F.count = F.len;
F.string = F.text;
F.parsefloat = F.number;
F.trunc = ([x]) => Math.trunc(uiNum(x));
F.parseint = F.trunc;
F.sign = ([x]) => Math.sign(uiNum(x));
F.find = ([l, f], b) => {
  const fn = fnOf(f, 'find');
  return list(l, 'find').find((x, i) => (b.tick(), uiTruthy(fn.fn([x, i], b)))) ?? null;
};
F.findindex = ([l, f], b) => {
  const fn = fnOf(f, 'findIndex');
  return list(l, 'findIndex').findIndex((x, i) => (b.tick(), uiTruthy(fn.fn([x, i], b))));
};
F.some = ([l, f], b) => {
  const fn = fnOf(f, 'some');
  return list(l, 'some').some((x, i) => (b.tick(), uiTruthy(fn.fn([x, i], b))));
};
F.every = ([l, f], b) => {
  const fn = fnOf(f, 'every');
  return list(l, 'every').every((x, i) => (b.tick(), uiTruthy(fn.fn([x, i], b))));
};
// Exact (case-sensitive) like JavaScript; `contains` ignores case.
F.includes = ([h, n]) => (typeof h === 'string' ? h.includes(uiText(n)) : Array.isArray(h) ? h.some((x) => equal(x, n)) : false);
F.startswith = ([x, p]) => uiText(x).startsWith(uiText(p));
F.endswith = ([x, p]) => uiText(x).endsWith(uiText(p));
/** A value as the view shows it: format(v, "currency"), format(v, "percent", 1). */
F.format = ([v, f, d]) => formatUiValue(v ?? null, (UI_FORMATS as readonly string[]).includes(uiText(f ?? null)) ? (uiText(f ?? null) as UiFormat) : undefined, d === undefined || d === null ? undefined : Math.max(0, Math.min(10, Math.trunc(uiNum(d)))));

/**
 * JavaScript methods models write out of habit (`x.toFixed(2)`, `liste.map(…)`, `s.toUpperCase()`): `a.name(args)` calls
 * the built-in function `name(a, args)`; these are the names that differ. Every other built-in works as a method, too.
 */
const METHODS: Record<string, string> = { tofixed: 'fixed', touppercase: 'upper', tolowercase: 'lower', tostring: 'text', length: 'len' };
/** Names shown in the error of an unknown method. */
const METHOD_HINT = 'fixed(x, 2), round(x, 2), len, sum, map, filter, find, reduce, join, slice, includes, upper, lower, format(x, "currency")';

export const UI_FUNCTIONS = Object.keys(F);
const CONSTANTS: Record<string, number> = { PI: Math.PI, E: Math.E };

/** A name of the view, a constant or a built-in function. */
function resolve(name: string, vars: UiVars): UiValue {
  if (Object.hasOwn(vars, name)) return vars[name];
  if (Object.hasOwn(CONSTANTS, name)) return CONSTANTS[name];
  // Own entries only: `constructor`, `__proto__` … of the object would reach JavaScript itself.
  const key = name.toLowerCase();
  if (Object.hasOwn(F, key)) return { fn: F[key] };
  throw new UiExprError(t('Unbekannter Name „{name}“', { name }));
}

/** `state.x` is the variable x and `Math.floor` the function floor (models write them out of JavaScript habit). */
function pseudo(n: Node, name: string, vars: UiVars): { v: UiValue } | null {
  if (n.t !== 'id' || Object.hasOwn(vars, n.name)) return null;
  if (n.name === 'state') return { v: resolve(name, vars) };
  if (n.name === 'Math') {
    if (Object.hasOwn(CONSTANTS, name)) return { v: CONSTANTS[name] };
    const key = name.toLowerCase();
    if (Object.hasOwn(F, key)) return { v: { fn: F[key] } };
    throw new UiExprError(t('Unbekannter Name „{name}“', { name: `Math.${name}` }));
  }
  return null;
}

/** Variables a formula sees (state and computed values of the view; lambdas add their parameters). */
export type UiVars = Record<string, UiValue>;

function ev(n: Node, vars: UiVars, b: Budget): UiValue {
  b.tick();
  switch (n.t) {
    case 'lit':
      return n.v;
    case 'id':
      return resolve(n.name, vars);
    case 'list':
      return cap(n.items.map((x) => ev(x, vars, b)));
    case 'un': {
      const a = ev(n.a, vars, b);
      return n.op === '!' ? !uiTruthy(a) : n.op === '-' ? -uiNum(a) : uiNum(a);
    }
    case 'cond':
      return uiTruthy(ev(n.c, vars, b)) ? ev(n.a, vars, b) : ev(n.b, vars, b);
    case 'bin': {
      if (n.op === '&&') {
        const a = ev(n.a, vars, b);
        return uiTruthy(a) ? ev(n.b, vars, b) : a;
      }
      if (n.op === '||') {
        const a = ev(n.a, vars, b);
        return uiTruthy(a) ? a : ev(n.b, vars, b);
      }
      const a = ev(n.a, vars, b);
      const c = ev(n.b, vars, b);
      switch (n.op) {
        case '+':
          if (typeof a === 'string' || typeof c === 'string') return capStr(uiText(a) + uiText(c));
          if (Array.isArray(a) && Array.isArray(c)) return cap([...a, ...c]);
          return uiNum(a) + uiNum(c);
        case '-':
          return uiNum(a) - uiNum(c);
        case '*':
          return uiNum(a) * uiNum(c);
        case '/':
          return uiNum(a) / uiNum(c);
        case '%':
          return uiNum(a) % uiNum(c);
        case '**':
          return uiNum(a) ** uiNum(c);
        case '==':
        case '===':
          return equal(a, c);
        case '!=':
        case '!==':
          return !equal(a, c);
        case '<':
          return compare(a, c) < 0;
        case '<=':
          return compare(a, c) <= 0;
        case '>':
          return compare(a, c) > 0;
        case '>=':
          return compare(a, c) >= 0;
      }
      throw new UiExprError(t('Unbekannter Operator'));
    }
    case 'mem': {
      const p = pseudo(n.obj, n.name, vars);
      if (p) return p.v;
      const o = ev(n.obj, vars, b);
      if (n.name === 'length' && (Array.isArray(o) || typeof o === 'string')) return o.length;
      if (isObj(o) && Object.hasOwn(o, n.name)) return o[n.name];
      return null;
    }
    case 'idx': {
      const i = ev(n.index, vars, b);
      if (n.obj.t === 'id' && n.obj.name === 'state' && !Object.hasOwn(vars, 'state')) return resolve(uiText(i), vars);
      const o = ev(n.obj, vars, b);
      if (Array.isArray(o) || typeof o === 'string') {
        const k = Math.trunc(uiNum(i));
        const v = o[k < 0 ? o.length + k : k];
        return v === undefined ? null : v;
      }
      if (isObj(o)) {
        const k = uiText(i);
        return Object.hasOwn(o, k) ? o[k] : null;
      }
      return null;
    }
    case 'call': {
      const m = n.callee;
      if (m.t === 'mem' && !(m.obj.t === 'id' && !Object.hasOwn(vars, m.obj.name) && (m.obj.name === 'state' || m.obj.name === 'Math'))) {
        // Method sugar: `a.toFixed(2)` → fixed(a, 2), `liste.map(fn)` → map(liste, fn).
        const lower = m.name.toLowerCase();
        const key = Object.hasOwn(METHODS, lower) ? METHODS[lower] : lower;
        if (!Object.hasOwn(F, key)) throw new UiExprError(t('Unbekannte Methode „.{name}()“. Erlaubt sind nur die Funktionen der Ansicht, z. B. {list}.', { name: m.name, list: METHOD_HINT }));
        const self = ev(m.obj, vars, b);
        const args = n.args.map((x) => ev(x, vars, b));
        // JavaScript's toFixed() without digits rounds to whole numbers; fixed() defaults to 2.
        if (key === 'fixed' && !args.length) args.push(0);
        return F[key]([self, ...args], b);
      }
      const f = fnOf(ev(n.callee, vars, b), n.callee.t === 'id' ? n.callee.name : t('Aufruf'));
      return f.fn(
        n.args.map((x) => ev(x, vars, b)),
        b,
      );
    }
    case 'fn': {
      const { params, body } = n;
      return {
        fn: (args, bb) => {
          const inner: UiVars = Object.create(null);
          Object.assign(inner, vars);
          params.forEach((p, i) => (inner[p] = args[i] ?? null));
          return ev(body, inner, bb);
        },
      };
    }
  }
}

/** Evaluates a formula; throws `UiExprError` (also for a used-up budget). */
export function evalUiExpr(src: string, vars: UiVars, budget = new Budget()): UiValue {
  const v = ev(parseUiExpr(src), vars, budget);
  if (typeof v === 'number' && Number.isNaN(v)) return v;
  return v;
}

/** The names of variables a formula reads (for "which values does this depend on"). */
export function uiExprNames(src: string): string[] {
  const out = new Set<string>();
  const walk = (n: Node, bound: Set<string>) => {
    switch (n.t) {
      case 'id':
        if (!bound.has(n.name)) out.add(n.name);
        return;
      case 'list':
        return n.items.forEach((x) => walk(x, bound));
      case 'un':
        return walk(n.a, bound);
      case 'bin':
        walk(n.a, bound);
        return walk(n.b, bound);
      case 'cond':
        walk(n.c, bound);
        walk(n.a, bound);
        return walk(n.b, bound);
      case 'mem':
        if (n.obj.t === 'id' && !bound.has(n.obj.name) && (n.obj.name === 'state' || n.obj.name === 'Math')) {
          if (n.obj.name === 'state') out.add(n.name);
          return;
        }
        return walk(n.obj, bound);
      case 'idx':
        walk(n.obj, bound);
        return walk(n.index, bound);
      case 'call':
        walk(n.callee, bound);
        return n.args.forEach((x) => walk(x, bound));
      case 'fn':
        return walk(n.body, new Set([...bound, ...n.params]));
    }
  };
  try {
    walk(parseUiExpr(src), new Set());
  } catch {
    return [];
  }
  return [...out].filter((x) => !Object.hasOwn(F, x.toLowerCase()) && !Object.hasOwn(CONSTANTS, x));
}
