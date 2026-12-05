/**
 * Runtime values of the bases expression language – a port of Obsidian's value classes
 * (Obsidian 1.14, reverse engineered from app.js). Every value is an instance of a class; the
 * class hierarchy matters for isType(), function lookup and summaries, exactly like in Obsidian:
 *
 *   Value ─┬─ NullValue, ErrorValue
 *          └─ ObjectLike ─┬─ PrimitiveValue ─┬─ StringValue ─┬─ TagValue, IconValue, UrlValue,
 *                         │                  │               └─ LinkValue, ImageValue, HtmlValue
 *                         │                  ├─ NumberValue
 *                         │                  └─ BooleanValue
 *                         ├─ ListValue ─ TagListValue
 *                         ├─ ObjectValue, RegExpValue, FormulasValue
 *                         ├─ DateValue ─ RelativeDateValue
 *                         ├─ DurationValue
 *                         └─ FileValue ─ ThisFileValue
 */

import { EVAL_LIMITS, checkList, checkString } from './budget.js';
import { getLanguage } from '@vault/shared';

export class BaseError extends Error {}

/** One file of the vault as seen by a base (from /base-data). */
export interface BaseFile {
  path: string;
  size: number;
  ctime: number;
  mtime: number;
  props?: Record<string, unknown>;
  /** Tags without "#" (body and frontmatter). */
  tags?: string[];
  /** Link targets (resolved paths where possible). */
  links?: string[];
  embeds?: string[];
  /** Body links and embeds in document order (link text as written, display text). */
  refs?: { link: string; display: string; embed: boolean }[];
}

/** What values need from the vault (implemented by BaseContext). */
export interface VaultAccess {
  byPath: Map<string, BaseFile>;
  /** Obsidian's getFirstLinkpathDest: resolves a link path (without #subpath) to a file. */
  resolveFile(linkpath: string, sourcePath: string): BaseFile | null;
  /** Obsidian's fileToLinktext: shortest unambiguous link text for a file. */
  linktext(file: BaseFile, sourcePath: string): string;
  /** Links of a note (body, embeds and frontmatter), as link texts. */
  refs(file: BaseFile): { link: string; display: string | null }[];
  embedRefs(file: BaseFile): { link: string; display: string | null }[];
  backlinks(file: BaseFile): string[];
}

/* ---------------- helpers ---------------- */

const pad2 = (n: number) => String(n).padStart(2, '0');
export const printDate = (d: Date) => `${String(d.getFullYear()).padStart(4, '0')}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
export const printTime = (d: Date) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;

/** Case-insensitive key lookup like Obsidian (exact key first). */
export function findKey(obj: Record<string, unknown>, key: string): string {
  if (Object.hasOwn(obj, key)) return key;
  const lower = key.toLowerCase();
  for (const k of Object.keys(obj)) if (k.toLowerCase() === lower) return k;
  return key;
}

/** Strips a #subpath from a link path. */
export const stripSubpath = (s: string) => {
  const i = s.indexOf('#');
  return i < 0 ? s : s.slice(0, i);
};

/** new URL() succeeds (Obsidian's check for URL values). */
export function isUrl(s: string): boolean {
  if (!s) return false;
  try {
    new URL(s);
    return true;
  } catch {
    return false;
  }
}

/** Natural, case-insensitive comparison (Obsidian's sort collator). */
const collator = new Intl.Collator(undefined, { usage: 'sort', sensitivity: 'base', numeric: true });
export const naturalCompare = (a: string, b: string) => collator.compare(a, b);

export function noteName(path: string): string {
  const b = path.slice(path.lastIndexOf('/') + 1);
  return b.replace(/\.md$/i, '');
}
const extOf = (path: string) => {
  const b = path.slice(path.lastIndexOf('/') + 1);
  const i = b.lastIndexOf('.');
  return i > 0 ? b.slice(i + 1) : '';
};
/** File name as Obsidian shows it: notes without ".md", other files with extension. */
export const shortName = (path: string) => (extOf(path).toLowerCase() === 'md' ? noteName(path) : path.slice(path.lastIndexOf('/') + 1));

/* ---------------- base classes ---------------- */

type ValueClass = { type: string; prototype: Value };

export abstract class Value {
  static type = 'Any';
  icon = 'lucide-file-question';

  static toString(): string {
    return this.type;
  }
  /** Same class and equal. */
  static equals(a: Value | null | undefined, b: Value | null | undefined): boolean {
    return a === b || (!!a && !!b && a.constructor === b.constructor && a.equals(b));
  }
  /** Equality used by == and list.contains(): like equals, but across compatible types. */
  static looseEquals(a: Value | null | undefined, b: Value | null | undefined): boolean {
    if (a === b) return true;
    if (!a || !b) return false;
    if (a.constructor === b.constructor && a.equals(b)) return true;
    return a.looseEquals(b) || b.looseEquals(a);
  }

  get typeClass(): ValueClass {
    return this.constructor as unknown as ValueClass;
  }
  get typeName(): string {
    return this.typeClass.type;
  }
  abstract toString(): string;
  abstract isTruthy(): boolean;
  equals(_other: Value): boolean {
    return false;
  }
  looseEquals(_other: Value): boolean {
    return false;
  }
  keys(): string[] {
    return [];
  }
  /** Field access (`value.field`); null = no such field (an error in formulas). */
  objectAccess(_key: string): Value | null {
    return null;
  }
}

export class NullValue extends Value {
  static type = 'Null';
  static readonly value: NullValue = new NullValue();
  toString() {
    return 'null';
  }
  isTruthy() {
    return false;
  }
  equals() {
    return true;
  }
}
export const NULL = NullValue.value;

export class ErrorValue extends Value {
  static type = 'Error';
  icon = 'lucide-alert-triangle';
  readonly message: string;
  constructor(e: unknown) {
    super();
    this.message = e instanceof Error || e instanceof ErrorValue ? e.message : e == null ? '' : String(e);
  }
  toString() {
    return 'Error: ' + this.message;
  }
  isTruthy() {
    return false;
  }
  equals(o: Value) {
    return (o as ErrorValue).message === this.message;
  }
}

/** Values with fields (everything except null and errors). */
export abstract class ObjectLike extends Value {}

export abstract class PrimitiveValue<T extends string | number | boolean = string | number | boolean> extends ObjectLike {
  constructor(public data: T) {
    super();
  }
  toString() {
    return String(this.data);
  }
  isTruthy() {
    return !!this.data;
  }
  equals(o: Value) {
    return this.data === (o as PrimitiveValue).data;
  }
  looseEquals(o: Value) {
    // eslint-disable-next-line eqeqeq
    return o instanceof PrimitiveValue && this.data == o.data;
  }
}

export class StringValue extends PrimitiveValue<string> {
  static type = 'String';
  icon = 'lucide-text';
  toString() {
    return this.data;
  }
  keys() {
    return ['length'];
  }
  objectAccess(key: string): Value | null {
    return key.toLowerCase() === 'length' ? new NumberValue(this.data.length) : null;
  }
}

export class NumberValue extends PrimitiveValue<number> {
  static type = 'Number';
  icon = 'lucide-binary';
}

export class BooleanValue extends PrimitiveValue<boolean> {
  static type = 'Boolean';
  icon = 'lucide-check-square';
  isTruthy() {
    return this.data;
  }
}

/* ---------------- lists & objects ---------------- */

type Lazy = (key: any, raw: unknown) => Value;

export class ListValue extends ObjectLike {
  static type = 'List';
  icon = 'lucide-list';
  data: unknown[];
  lazyEvaluator: Lazy = (_k, raw) => fromJS(raw);
  constructor(data: unknown[]) {
    super();
    this.data = data;
  }
  length() {
    return this.data.length;
  }
  get(i: number): Value {
    const raw = this.data[i];
    if (raw === null || raw === undefined) return NULL;
    if (raw instanceof Value) return raw;
    return (this.data[i] = this.lazyEvaluator(i, raw));
  }
  items(): Value[] {
    return this.data.map((_, i) => this.get(i));
  }
  getNumbers(): number[] {
    const out: number[] = [];
    for (const v of this.data) {
      if (typeof v === 'number' && !Number.isNaN(v)) out.push(v);
      else if (v instanceof NumberValue) out.push(v.data);
    }
    return out;
  }
  getDates(): Date[] {
    const out: Date[] = [];
    for (const v of this.data) {
      const d = typeof v === 'string' ? DateValue.parseFromString(v) : v instanceof StringValue ? DateValue.parseFromString(v.data) : v instanceof DateValue ? v : null;
      if (d) out.push(d.date);
    }
    return out;
  }
  toString() {
    return this.join(', ').data;
  }
  isTruthy() {
    return this.data.length > 0;
  }
  includes(v: Value) {
    for (let i = 0; i < this.data.length; i++) if (Value.looseEquals(v, this.get(i))) return true;
    return false;
  }
  private compare(o: ListValue, eq: (a: Value, b: Value) => boolean) {
    if (this.data === o.data) return true;
    if (this.data.length !== o.data.length) return false;
    for (let i = 0; i < this.data.length; i++) if (this.data[i] !== o.data[i] && !eq(this.get(i), o.get(i))) return false;
    return true;
  }
  equals(o: Value) {
    return this.compare(o as ListValue, Value.equals);
  }
  looseEquals(o: Value): boolean {
    if (o instanceof ListValue) return this.compare(o, Value.looseEquals);
    return this.data.length === 1 && Value.looseEquals(this.get(0), o);
  }
  slice(start?: number, end?: number) {
    return new ListValue(this.data.slice(start, end));
  }
  reverse() {
    return new ListValue(this.data.slice().reverse());
  }
  flatten() {
    const out: unknown[] = [];
    const walk = (list: unknown[]) => {
      for (const v of list) {
        if (v instanceof ListValue) walk(v.data);
        else if (Array.isArray(v)) walk(v);
        else if (out.push(v) > EVAL_LIMITS.listLength) checkList(out.length);
      }
    };
    walk(this.data);
    return new ListValue(out);
  }
  unique() {
    // A plain object like Obsidian: integer-like keys come first in ascending order ([3, 1, 2] → 1, 2, 3).
    const buckets: Record<string, Value[]> = {};
    for (let i = 0; i < this.data.length; i++) {
      const v = this.get(i);
      const key = v.toString();
      if (!Object.hasOwn(buckets, key)) buckets[key] = [v];
      else if (!buckets[key].some((x) => Value.equals(v, x))) buckets[key].push(v);
    }
    return new ListValue(Object.values(buckets).flat());
  }
  sort() {
    const plain = (v: unknown) => (v instanceof PrimitiveValue ? v.data : v instanceof Value ? v.toString() : v);
    const list = this.data.slice();
    list.sort((a, b) => {
      const x = plain(a);
      const y = plain(b);
      return typeof x === 'number' && typeof y === 'number' ? x - y : naturalCompare(String(x), String(y));
    });
    return new ListValue(list);
  }
  concat(o: ListValue) {
    return new ListValue(this.data.concat(o.data));
  }
  earliest(): Value {
    const d = this.getDates();
    return d.length ? new DateValue(d.reduce((a, b) => (b < a ? b : a))) : NULL;
  }
  latest(): Value {
    const d = this.getDates();
    return d.length ? new DateValue(d.reduce((a, b) => (b > a ? b : a))) : NULL;
  }
  sum(): Value {
    const n = this.getNumbers();
    return n.length ? new NumberValue(n.reduce((a, b) => a + b, 0)) : NULL;
  }
  median(): Value {
    const n = this.getNumbers().sort((a, b) => a - b);
    const l = n.length;
    return l === 0 ? NULL : new NumberValue(l % 2 === 0 ? (n[l / 2] + n[l / 2 - 1]) / 2 : n[(l - 1) / 2]);
  }
  mean(): Value {
    const s = this.sum();
    return s instanceof NumberValue ? new NumberValue(s.data / this.length()) : NULL;
  }
  min(): Value {
    const n = this.getNumbers();
    return n.length ? new NumberValue(Math.min(...n)) : NULL;
  }
  max(): Value {
    const n = this.getNumbers();
    return n.length ? new NumberValue(Math.max(...n)) : NULL;
  }
  stddev(): Value {
    const n = this.getNumbers();
    if (!n.length) return NULL;
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
    const m = mean(n);
    return new NumberValue(Math.sqrt(mean(n.map((x) => (x - m) ** 2))));
  }
  join(sep: string) {
    const parts: string[] = [];
    let total = 0;
    for (let i = 0; i < this.data.length; i++) {
      const raw = this.data[i];
      const part = typeof raw === 'string' || typeof raw === 'boolean' || (typeof raw === 'number' && !Number.isNaN(raw)) ? String(raw) : this.get(i).toString();
      // Never build a string beyond the formula limit (Q1-01).
      total += part.length + (i ? sep.length : 0);
      checkString(total);
      parts.push(part);
    }
    return new StringValue(parts.join(sep));
  }
  keys() {
    return ['length'];
  }
  objectAccess(key: string): Value | null {
    return key.toLowerCase() === 'length' ? new NumberValue(this.data.length) : null;
  }
}

const hashTag = (s: string) => (s.charAt(0) === '#' ? s : '#' + s);

export class TagValue extends StringValue {
  lowerTag: string;
  constructor(tag: string) {
    super(hashTag(tag));
    this.lowerTag = this.data.toLowerCase();
  }
  /** "#a/b" matches "a" and "#a/b" (nested tags). */
  tagMatches(other: Value): boolean {
    if (!(other instanceof StringValue)) return false;
    const t = other instanceof TagValue ? other.lowerTag : hashTag(other.data).toLowerCase();
    return this.lowerTag.startsWith(t) && (this.lowerTag.length === t.length || this.lowerTag.charAt(t.length) === '/');
  }
}

export class TagListValue extends ListValue {
  icon = 'lucide-tags';
  constructor(tags: string[]) {
    super(tags.map((t) => new TagValue(t)));
  }
  includes(v: Value) {
    for (const t of this.data as TagValue[]) if (t.tagMatches(v)) return true;
    return false;
  }
}

export class ObjectValue extends ObjectLike {
  static type = 'Object';
  icon = 'lucide-list';
  data: Record<string, unknown>;
  lazyEvaluator: Lazy = (_k, raw) => fromJS(raw);
  constructor(data: Record<string, unknown>) {
    super();
    this.data = data;
  }
  toString() {
    const out: Record<string, string> = {};
    for (const k of Object.keys(this.data)) out[k] = this.get(k).toString();
    return JSON.stringify(out);
  }
  isTruthy() {
    return !this.isEmpty();
  }
  isEmpty() {
    return Object.keys(this.data).length === 0;
  }
  equals(o: Value) {
    const other = o as ObjectValue;
    if (this.data === other.data) return true;
    const ka = Object.keys(this.data);
    if (ka.length !== Object.keys(other.data).length) return false;
    for (const k of ka) if (!Object.hasOwn(other.data, k)) return false;
    return ka.every((k) => Value.equals(this.get(k), other.get(k)));
  }
  valuesRaw() {
    return Object.values(this.data);
  }
  get(key: string): Value {
    if (!Object.hasOwn(this.data, key)) return NULL;
    const raw = this.data[key];
    if (raw instanceof Value) return raw;
    return (this.data[key] = this.lazyEvaluator(key, raw));
  }
  getInsensitive(key: string): Value {
    return this.get(findKey(this.data, key));
  }
  keys() {
    return Object.keys(this.data);
  }
  objectAccess(key: string): Value | null {
    return this.getInsensitive(key);
  }

  /** Note properties: [[links]], URLs and dates in strings become typed values, "tags" a tag list. */
  static fromFrontMatter(vault: VaultAccess, file: BaseFile | null, fm: Record<string, unknown>): ObjectValue {
    const obj = new ObjectValue({ ...fm });
    const lazy: Lazy = (key, raw) => {
      if (typeof key === 'string' && key.toLowerCase() === 'tags') {
        if (Array.isArray(raw) && raw.every((x) => typeof x === 'string')) return new TagListValue(raw as string[]);
        if (typeof raw === 'string') return new TagListValue([raw]);
      }
      if (typeof raw === 'string') {
        const link = LinkValue.parseFromString(vault, raw, file ? file.path : '');
        if (link) return link;
        if (!raw.includes(' ') && isUrl(raw)) return new UrlValue(raw);
        const date = DateValue.parseFromString(raw);
        if (date) return date;
      }
      const v = fromJS(raw);
      if (v instanceof ListValue || v instanceof ObjectValue) v.lazyEvaluator = lazy;
      return v;
    };
    obj.lazyEvaluator = lazy;
    return obj;
  }
}

export class RegExpValue extends ObjectLike {
  static type = 'RegExp';
  icon = 'lucide-regex';
  constructor(readonly regexp: RegExp) {
    super();
  }
  toString() {
    return this.regexp.toString();
  }
  isTruthy() {
    return true;
  }
}

/* ---------------- dates & durations ---------------- */

const DATETIME_RE = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(?:\.\d{1,9})?)?(Z|[+-]\d{2}(:?\d{2})?)?$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export class DateValue extends ObjectLike {
  static type = 'Date';
  constructor(
    readonly date: Date,
    /** false for date-only values. */
    readonly time = true,
  ) {
    super();
    this.icon = time ? 'lucide-clock' : 'lucide-calendar';
  }
  get ms() {
    return this.date.getTime();
  }
  toString() {
    return this.time ? `${printDate(this.date)}T${printTime(this.date)}` : printDate(this.date);
  }
  printDate() {
    return printDate(this.date);
  }
  printTime() {
    return printTime(this.date);
  }
  dateOnly(): DateValue {
    return this.time ? new DateValue(new Date(this.printDate() + 'T00:00:00'), false) : this;
  }
  relative(now = Date.now()) {
    return fromNow(this.date.getTime(), now);
  }
  isTruthy() {
    return true;
  }
  equals(o: Value) {
    const d = o as DateValue;
    return this.time === d.time && this.date.getTime() === d.date.getTime();
  }
  looseEquals(o: Value): boolean {
    if (o instanceof StringValue) o = DateValue.parseFromString(o.data) ?? o;
    if (!(o instanceof DateValue)) return false;
    return this.time && o.time ? this.ms === o.ms : this.dateOnly().ms === o.dateOnly().ms;
  }
  keys() {
    return ['year', 'month', 'day', 'hour', 'minute', 'second', 'millisecond', 'timestamp'];
  }
  objectAccess(key: string): Value | null {
    const d = this.date;
    switch (key.toLowerCase()) {
      case 'year':
        return new NumberValue(d.getFullYear());
      case 'month':
        return new NumberValue(d.getMonth() + 1);
      case 'day':
        return new NumberValue(d.getDate());
      case 'hour':
        return new NumberValue(d.getHours());
      case 'minute':
        return new NumberValue(d.getMinutes());
      case 'second':
        return new NumberValue(d.getSeconds());
      case 'millisecond':
        return new NumberValue(d.getMilliseconds());
      case 'timestamp':
        return new NumberValue(d.getTime());
    }
    return null;
  }
  /** "YYYY-MM-DD" (date only, local) or "YYYY-MM-DD HH:mm[:ss[.SSS]][zone]". */
  static parseFromString(s: string): DateValue | null {
    // Like Obsidian: no range check – "2025-13-01" becomes an invalid date ("0NaN-NaN-NaN").
    if (DATETIME_RE.test(s)) return new DateValue(new Date(s), true);
    if (DATE_RE.test(s)) return new DateValue(new Date(s + 'T00:00:00'), false);
    return null;
  }
}

/** Result of date.relative(): a date that shows as "3 days ago". */
export class RelativeDateValue extends DateValue {
  toString() {
    return this.relative();
  }
}

/* moment.js compatible relative time and duration texts */
const REL: Record<'de' | 'en', Record<string, string | ((n: number) => string)>> = {
  en: { s: 'a few seconds', ss: (n) => `${n} seconds`, m: 'a minute', mm: (n) => `${n} minutes`, h: 'an hour', hh: (n) => `${n} hours`, d: 'a day', dd: (n) => `${n} days`, M: 'a month', MM: (n) => `${n} months`, y: 'a year', yy: (n) => `${n} years` },
  de: { s: 'ein paar Sekunden', ss: (n) => `${n} Sekunden`, m: 'eine Minute', mm: (n) => `${n} Minuten`, h: 'eine Stunde', hh: (n) => `${n} Stunden`, d: 'ein Tag', dd: (n) => `${n} Tage`, M: 'ein Monat', MM: (n) => `${n} Monate`, y: 'ein Jahr', yy: (n) => `${n} Jahre` },
};
/** German needs the dative after "vor"/"in": "vor 3 Tagen", "in einem Monat". */
const REL_DE_DATIVE: Record<string, string | ((n: number) => string)> = { s: 'ein paar Sekunden', ss: (n) => `${n} Sekunden`, m: 'einer Minute', mm: (n) => `${n} Minuten`, h: 'einer Stunde', hh: (n) => `${n} Stunden`, d: 'einem Tag', dd: (n) => `${n} Tagen`, M: 'einem Monat', MM: (n) => `${n} Monaten`, y: 'einem Jahr', yy: (n) => `${n} Jahren` };

/** moment's humanize thresholds: [key, amount] for a span in milliseconds. */
function humanizeParts(ms: number): [string, number] {
  const sec = Math.round(Math.abs(ms) / 1000);
  const min = Math.round(sec / 60);
  const hours = Math.round(min / 60);
  const days = Math.round(hours / 24);
  const months = Math.round(Math.abs(ms) / (30.436875 * 86400_000));
  const years = Math.round(months / 12);
  if (sec < 45) return ['s', sec];
  if (min <= 1) return ['m', 1];
  if (min < 45) return ['mm', min];
  if (hours <= 1) return ['h', 1];
  if (hours < 22) return ['hh', hours];
  if (days <= 1) return ['d', 1];
  if (days < 26) return ['dd', days];
  if (months <= 1) return ['M', 1];
  if (months < 11) return ['MM', months];
  if (years <= 1) return ['y', 1];
  return ['yy', years];
}

function relText(table: Record<string, string | ((n: number) => string)>, key: string, n: number) {
  const v = table[key];
  return typeof v === 'function' ? v(n) : v;
}

export function humanize(ms: number): string {
  const [key, n] = humanizeParts(ms);
  return relText(REL[getLanguage() === 'en' ? 'en' : 'de'], key, n);
}

/** moment(date).fromNow(): "3 days ago" / "vor 3 Tagen". */
export function fromNow(ms: number, now = Date.now()): string {
  const diff = ms - now;
  const [key, n] = humanizeParts(diff);
  if (getLanguage() === 'en') {
    const text = relText(REL.en, key, n);
    return diff > 0 ? `in ${text}` : `${text} ago`;
  }
  const text = relText(REL_DE_DATIVE, key, n);
  return diff > 0 ? `in ${text}` : `vor ${text}`;
}

const DURATION_UNITS = ['years', 'months', 'weeks', 'days', 'hours', 'minutes', 'seconds', 'milliseconds'] as const;

export class DurationValue extends ObjectLike {
  static type = 'Duration';
  icon = 'lucide-calendar-range';
  constructor(
    readonly years: number,
    readonly months: number,
    readonly days: number,
    readonly hours: number,
    readonly minutes: number,
    readonly seconds: number,
    readonly milliseconds: number,
  ) {
    super();
  }
  static fromMilliseconds(ms: number) {
    return new DurationValue(0, 0, 0, 0, 0, 0, ms);
  }
  toString() {
    return humanize(this.getMilliseconds());
  }
  isTruthy() {
    return !!(this.years || this.months || this.days || this.hours || this.minutes || this.seconds || this.milliseconds);
  }
  equals(o: Value) {
    const d = o as DurationValue;
    return this.years === d.years && this.months === d.months && this.days === d.days && this.hours === d.hours && this.minutes === d.minutes && this.seconds === d.seconds && this.milliseconds === d.milliseconds;
  }
  looseEquals(o: Value): boolean {
    if (o instanceof StringValue) o = DurationValue.parseFromString(o.data) ?? o;
    return o instanceof DurationValue && this.getMilliseconds() === o.getMilliseconds();
  }
  /** Calendar-aware addition (months and years keep the day of month). */
  addToDate(d: DateValue, subtract = false, base?: Date): DateValue {
    const sign = subtract ? -1 : 1;
    const out = new Date(base ?? d.date);
    let time = d.time;
    if (this.years) out.setFullYear(out.getFullYear() + sign * this.years);
    if (this.months) out.setMonth(out.getMonth() + sign * this.months);
    if (this.days) out.setDate(out.getDate() + sign * this.days);
    if (this.hours) {
      out.setHours(out.getHours() + sign * this.hours);
      time = true;
    }
    if (this.minutes) {
      out.setMinutes(out.getMinutes() + sign * this.minutes);
      time = true;
    }
    if (this.seconds) {
      out.setSeconds(out.getSeconds() + sign * this.seconds);
      time = true;
    }
    if (this.milliseconds) {
      out.setMilliseconds(out.getMilliseconds() + sign * this.milliseconds);
      time = true;
    }
    return new DateValue(out, time);
  }
  /** Length in ms, measured from now (months and years vary). */
  getMilliseconds(now = Date.now()) {
    const start = new DateValue(new Date(now));
    return this.addToDate(start).ms - start.ms;
  }
  keys() {
    return [...DURATION_UNITS];
  }
  objectAccess(key: string): Value | null {
    const unit = key.toLowerCase();
    if (!(DURATION_UNITS as readonly string[]).includes(unit)) return null;
    const start = new Date();
    const end = this.addToDate(new DateValue(start)).date;
    return new NumberValue(momentDiff(end, start, unit));
  }
  /** "P1Y2M3DT4H" (ISO, with T) or a single "<n> <unit>" ("3d", "2 weeks", "1M"). */
  static parseFromString(s: string): DurationValue | null {
    const iso = /P(?:([.,\d]+)Y)?(?:([.,\d]+)M)?(?:([.,\d]+)W)?(?:([.,\d]+)D)?T(?:([.,\d]+)H)?(?:([.,\d]+)M)?(?:([.,\d]+)S)?/.exec(s);
    if (iso) {
      const n = (x: string | undefined) => (x === undefined ? 0 : parseInt(x));
      return new DurationValue(n(iso[1]), n(iso[2]), 7 * n(iso[3]) + n(iso[4]), n(iso[5]), n(iso[6]), n(iso[7]), 0);
    }
    const m = /^(-?\d+) ?([dhmswMy]|(?:second|minute|hour|day|week|month|year)[s]?)$/.exec(s);
    if (m) {
      const n = parseFloat(m[1]);
      const u = m[2];
      if (u === 'y' || u === 'year' || u === 'years') return new DurationValue(n, 0, 0, 0, 0, 0, 0);
      if (u === 'M' || u === 'month' || u === 'months') return new DurationValue(0, n, 0, 0, 0, 0, 0);
      if (u === 'w' || u === 'week' || u === 'weeks') return new DurationValue(0, 0, 7 * n, 0, 0, 0, 0);
      if (u === 'd' || u === 'day' || u === 'days') return new DurationValue(0, 0, n, 0, 0, 0, 0);
      if (u === 'h' || u === 'hour' || u === 'hours') return new DurationValue(0, 0, 0, n, 0, 0, 0);
      if (u === 'm' || u === 'minute' || u === 'minutes') return new DurationValue(0, 0, 0, 0, n, 0, 0);
      if (u === 's' || u === 'second' || u === 'seconds') return new DurationValue(0, 0, 0, 0, 0, n, 0);
    }
    return null;
  }
}

/** moment(a).diff(b, unit, true). */
export function momentDiff(a: Date, b: Date, unit: string): number {
  if (unit === 'years' || unit === 'months') {
    const months = monthDiff(a, b);
    return unit === 'years' ? months / 12 : months;
  }
  const zoneDelta = (a.getTimezoneOffset() - b.getTimezoneOffset()) * 60_000;
  const delta = a.getTime() - b.getTime();
  switch (unit) {
    case 'weeks':
      return (delta - zoneDelta) / 6048e5;
    case 'days':
      return (delta - zoneDelta) / 864e5;
    case 'hours':
      return delta / 36e5;
    case 'minutes':
      return delta / 6e4;
    case 'seconds':
      return delta / 1e3;
  }
  return delta;
}
function addMonths(d: Date, n: number) {
  const out = new Date(d);
  const day = out.getDate();
  out.setDate(1);
  out.setMonth(out.getMonth() + n);
  out.setDate(Math.min(day, new Date(out.getFullYear(), out.getMonth() + 1, 0).getDate()));
  return out;
}
function monthDiff(a: Date, b: Date): number {
  if (a.getDate() < b.getDate()) return -monthDiff(b, a);
  const whole = (b.getFullYear() - a.getFullYear()) * 12 + (b.getMonth() - a.getMonth());
  const anchor = addMonths(a, whole);
  let adjust: number;
  if (b.getTime() - anchor.getTime() < 0) {
    const anchor2 = addMonths(a, whole - 1);
    adjust = (b.getTime() - anchor.getTime()) / (anchor.getTime() - anchor2.getTime());
  } else {
    const anchor2 = addMonths(a, whole + 1);
    adjust = (b.getTime() - anchor.getTime()) / (anchor2.getTime() - anchor.getTime());
  }
  return -(whole + adjust) || 0;
}

/* ---------------- string subtypes ---------------- */

/** icon("name"): a Lucide icon. */
export class IconValue extends StringValue {
  icon = 'lucide-image';
}

export class UrlValue extends StringValue {
  static type = 'URL';
  icon = 'lucide-link';
  constructor(
    url: string,
    readonly display: Value | null = null,
  ) {
    super(url);
  }
  equals(o: Value) {
    return this.data === (o as UrlValue).data && Value.equals(this.display, (o as UrlValue).display);
  }
}

export class LinkValue extends StringValue {
  static type = 'Link';
  icon = 'lucide-link';
  readonly display: Value | null;
  constructor(
    readonly vault: VaultAccess,
    /** Link text as written (may contain a #subpath). */
    link: string,
    readonly sourcePath: string,
    display?: Value | null,
  ) {
    super(link);
    this.display = display ?? null;
  }
  toString() {
    return `[[${this.data}${this.display ? '|' + this.display.toString() : ''}]]`;
  }
  isTruthy() {
    return true;
  }
  resolve(): BaseFile | null {
    return this.vault.resolveFile(stripSubpath(this.data), this.sourcePath);
  }
  equals(o: Value) {
    const l = o as LinkValue;
    return this.data === l.data && this.sourcePath === l.sourcePath && Value.equals(this.display, l.display);
  }
  looseEquals(o: Value): boolean {
    if (o instanceof LinkValue) {
      const a = this.resolve();
      const b = o.resolve();
      return a && b ? a.path === b.path : this.data === o.data;
    }
    if (o instanceof StringValue) {
      const l = LinkValue.parseFromString(this.vault, o.data, '');
      if (l) return this.looseEquals(l);
    }
    return o instanceof FileValue && this.resolve()?.path === o.file.path;
  }
  /** "[[Note|Alias]]" → link (null for other strings). */
  static parseFromString(vault: VaultAccess, s: string, sourcePath: string): LinkValue | null {
    if (!s.startsWith('[[') || !s.endsWith(']]')) return null;
    let inner = s.slice(2, -2);
    let display: Value | null = null;
    const bar = inner.lastIndexOf('|');
    if (bar !== -1) {
      display = new StringValue(inner.slice(bar + 1));
      inner = inner.slice(0, bar);
    }
    return new LinkValue(vault, inner, sourcePath, display);
  }
}

export class ImageValue extends StringValue {
  static type = 'Image';
  icon = 'lucide-image';
  toString() {
    return isRelativeOrPlain(this.data) ? `![[${this.data}]]` : `![](${this.data})`;
  }
}
const isRelativeOrPlain = (s: string) => s.startsWith('./') || s.startsWith('../') || s.indexOf(':') === -1;

export class HtmlValue extends StringValue {
  static type = 'HTML';
  icon = 'lucide-code-2';
}

/* ---------------- files ---------------- */

export class FileValue extends ObjectLike {
  static type = 'File';
  icon = 'lucide-file';
  private cache: { links?: ListValue; embeds?: ListValue; backlinks?: ListValue; tags?: TagListValue; props?: ObjectValue } = {};
  constructor(
    readonly vault: VaultAccess,
    readonly file: BaseFile,
  ) {
    super();
  }
  toString() {
    return this.file.path;
  }
  isTruthy() {
    return true;
  }
  equals(o: Value) {
    return this.file.path === (o as FileValue).file.path;
  }
  looseEquals(o: Value) {
    return o instanceof StringValue && this.file.path === o.data;
  }
  getLinks(): ListValue {
    return (this.cache.links ??= new ListValue(this.vault.refs(this.file).map((r) => new LinkValue(this.vault, r.link, this.file.path, r.display === null ? null : new StringValue(r.display)))));
  }
  getEmbeds(): ListValue {
    return (this.cache.embeds ??= new ListValue(this.vault.embedRefs(this.file).map((r) => new LinkValue(this.vault, r.link, this.file.path, r.display === null ? null : new StringValue(r.display)))));
  }
  getBacklinks(): ListValue {
    return (this.cache.backlinks ??= new ListValue(this.vault.backlinks(this.file).map((p) => new LinkValue(this.vault, p, '', new StringValue(shortName(p))))));
  }
  getTags(): TagListValue {
    return (this.cache.tags ??= new TagListValue([...new Set((this.file.tags ?? []).map(hashTag))]));
  }
  getProps(): ObjectValue {
    return (this.cache.props ??= ObjectValue.fromFrontMatter(this.vault, this.file, this.file.props ?? {}));
  }
  keys() {
    return ['file', 'name', 'basename', 'fullname', 'path', 'folder', 'ext', 'ctime', 'mtime', 'size', 'links', 'embeds', 'backlinks', 'tags', 'properties'];
  }
  objectAccess(key: string): Value | null {
    const f = this.file;
    const base = f.path.slice(f.path.lastIndexOf('/') + 1);
    const dot = base.lastIndexOf('.');
    switch (key.toLowerCase()) {
      case 'file':
        return this;
      case 'name':
        return new StringValue(shortName(f.path));
      case 'basename':
        return new StringValue(dot > 0 ? base.slice(0, dot) : base);
      case 'fullname':
        return new StringValue(base);
      case 'path':
        return new StringValue(f.path);
      case 'folder': {
        const i = f.path.lastIndexOf('/');
        return new StringValue(i < 0 ? '/' : f.path.slice(0, i));
      }
      case 'ext':
        return new StringValue(dot > 0 ? base.slice(dot + 1) : '');
      case 'ctime':
        return new DateValue(new Date(f.ctime));
      case 'mtime':
        return new DateValue(new Date(f.mtime));
      case 'size':
        return new NumberValue(f.size);
      case 'links':
        return this.getLinks();
      case 'embeds':
        return this.getEmbeds();
      case 'backlinks':
        return this.getBacklinks();
      case 'tags':
        return this.getTags();
      case 'properties':
        return this.getProps();
    }
    return null;
  }
}

/* ---------------- conversion ---------------- */

/** Plain JS → value (strings stay strings; frontmatter conversion is ObjectValue.fromFrontMatter). */
export function fromJS(v: unknown): Value {
  if (v instanceof Value) return v;
  if (v === null || v === undefined || typeof v === 'function') return NULL;
  if (typeof v === 'string') return new StringValue(v);
  if (typeof v === 'number') return new NumberValue(v);
  if (typeof v === 'boolean') return new BooleanValue(v);
  if (Array.isArray(v)) return new ListValue(v.slice());
  if (v instanceof Date) return new DateValue(new Date(v));
  if (typeof v === 'object') return new ObjectValue({ ...(v as Record<string, unknown>) });
  return new StringValue(String(v));
}

/** isType(): walks the class chain ("link" is also a "string", everything is "any"). */
export function isOfType(v: Value, name: string): boolean {
  const want = name.toLowerCase();
  let c: any = v.constructor;
  while (c && c !== Function.prototype) {
    if (String(c.type).toLowerCase() === want) return true;
    if (c === Value) break;
    c = Object.getPrototypeOf(c);
  }
  return false;
}

/** Text shown for a value when sorting/searching: link display text, otherwise toString(). */
export function displayText(v: Value): string {
  return (v instanceof LinkValue || v instanceof UrlValue) && v.display ? v.display.toString() : v.toString();
}

/** Plain text of a value (for exports, popups, labels). Null → "". */
export function toText(v: Value | null | undefined): string {
  if (!v || v instanceof NullValue) return '';
  if (v instanceof LinkValue) return v.display ? v.display.toString() : shortName(v.resolve()?.path ?? stripSubpath(v.data)) || v.data;
  if (v instanceof FileValue) return shortName(v.file.path);
  if (v instanceof TagValue) return v.data.slice(1);
  if (v instanceof ListValue) return v.items().map(toText).join(', ');
  return v.toString();
}

export function isEmptyValue(v: Value | null | undefined): boolean {
  if (!v || v instanceof NullValue) return true;
  if (v instanceof StringValue) return v.data === '';
  if (v instanceof ListValue) return v.length() === 0;
  if (v instanceof ObjectValue) return v.isEmpty();
  return false;
}
