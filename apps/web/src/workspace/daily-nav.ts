import { joinPath, locale } from '@vault/shared';
// Tokens and week arithmetic shared with the formatter, so a name it writes reads back (Q-145).
import { ISO_WEEK, firstWeekOffset, formatDate, localeWeek, tokenizeDateFormat, weeksInYear } from '../lib/date-format';

/**
 * "Vorherige/Nächste Tagesnotiz" (Q-80, like Obsidian): the daily notes are the notes in the daily-note folder (and
 * below it) whose name reads as a date in the vault's format; they are ordered by that date.
 */

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A name as compared: lower case, without the dot of an abbreviation ("Jan." = "jan"). */
const norm = (s: string) => s.toLowerCase().replace(/\.$/, '');

/**
 * Month and weekday names as moment.js (Obsidian) writes them in English and German, plus the browser's in the
 * interface language (what this app writes, date-format.ts): a note keeps its name when the language changes (Q-144).
 */
const MOMENT_MONTHS = [
  'January February March April May June July August September October November December',
  'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec',
  'Januar Februar März April Mai Juni Juli August September Oktober November Dezember',
  'Jan. Feb. März Apr. Mai Juni Juli Aug. Sep. Okt. Nov. Dez.',
  'Jan Feb Mär Apr Mai Jun Jul Aug Sept Okt Nov Dez',
];
const MOMENT_WEEKDAYS = [
  'Sunday Monday Tuesday Wednesday Thursday Friday Saturday',
  'Sun Mon Tue Wed Thu Fri Sat',
  'Su Mo Tu We Th Fr Sa',
  'Sonntag Montag Dienstag Mittwoch Donnerstag Freitag Samstag',
  'So. Mo. Di. Mi. Do. Fr. Sa.',
];

let names: { key: string; months: Map<string, number>; weekdays: Map<string, number> } | null = null;

/** Name → month (1–12) and name → weekday (0 = Sunday), for the current interface language. */
function nameTables() {
  const key = locale();
  if (names?.key === key) return names;
  const months = new Map<string, number>();
  const weekdays = new Map<string, number>();
  for (const list of MOMENT_MONTHS) list.split(' ').forEach((n, i) => months.set(norm(n), i + 1));
  for (const list of MOMENT_WEEKDAYS) list.split(' ').forEach((n, i) => weekdays.set(norm(n), i));
  for (const l of new Set([key, 'de-DE', 'en-US'])) {
    for (const month of ['long', 'short'] as const)
      for (let m = 0; m < 12; m++) months.set(norm(new Date(2000, m, 15).toLocaleDateString(l, { month })), m + 1);
    // 2000-01-02 was a Sunday.
    for (const weekday of ['long', 'short'] as const)
      for (let d = 0; d < 7; d++) weekdays.set(norm(new Date(2000, 0, 2 + d).toLocaleDateString(l, { weekday })), d);
  }
  return (names = { key, months, weekdays });
}

type Part = 'Y' | 'y' | 'G' | 'g' | 'GG' | 'gg' | 'Q' | 'M' | 'MMM' | 'D' | 'DDD' | 'd' | 'ddd' | 'E' | 'e' | 'W' | 'w' | 'H' | 'm' | null;

const NUM = (digits: string) => `(\\d${digits})`;
const NAME = '([^\\d\\s.,/-]+)\\.?';
/** Ordinal suffix of moment's `Do`, `Mo` …: "5th" (English), "5." (German). */
const ORD = '(?:st|nd|rd|th|\\.)';

/** The tokens of tokenizeDateFormat (date-format.ts): [part, pattern with one group]. */
const TOKENS: Record<string, [Part, string]> = {
  YYYY: ['Y', NUM('{4}')],
  YY: ['y', NUM('{2}')],
  GGGG: ['G', NUM('{4}')],
  GG: ['GG', NUM('{2}')],
  gggg: ['g', NUM('{4}')],
  gg: ['gg', NUM('{2}')],
  Qo: ['Q', `([1-4])${ORD}`],
  Q: ['Q', '([1-4])'],
  MMMM: ['MMM', NAME],
  MMM: ['MMM', NAME],
  MM: ['M', NUM('{2}')],
  Mo: ['M', `(\\d{1,2})${ORD}`],
  M: ['M', NUM('{1,2}')],
  DDDD: ['DDD', NUM('{3}')],
  DDDo: ['DDD', `(\\d{1,3})${ORD}`],
  DDD: ['DDD', NUM('{1,3}')],
  DD: ['D', NUM('{2}')],
  Do: ['D', `(\\d{1,2})${ORD}`],
  D: ['D', NUM('{1,2}')],
  dddd: ['ddd', NAME],
  ddd: ['ddd', NAME],
  dd: ['ddd', NAME],
  do: ['d', `([0-6])${ORD}`],
  d: ['d', '([0-6])'],
  E: ['E', '([1-7])'],
  e: ['e', '([0-6])'],
  WW: ['W', NUM('{2}')],
  Wo: ['W', `(\\d{1,2})${ORD}`],
  W: ['W', NUM('{1,2}')],
  ww: ['w', NUM('{2}')],
  wo: ['w', `(\\d{1,2})${ORD}`],
  w: ['w', NUM('{1,2}')],
  HH: ['H', NUM('{2}')],
  H: ['H', NUM('{1,2}')],
  mm: ['m', NUM('{2}')],
  ss: ['m', NUM('{2}')],
};

const DAY_MS = 86_400_000;
const isLeap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const daysInYear = (y: number) => (isLeap(y) ? 366 : 365);
const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** Two-digit years like moment.js: 69–99 are 1969–1999, 00–68 are 2000–2068. */
const twoDigitYear = (v: string) => Number(v) + (Number(v) > 68 ? 1900 : 2000);

/**
 * A note name in the daily-note format → its day as a number (YYYYMMDD); null when it is no date of that format.
 * Strict like Obsidian's `moment(name, format, true)` (Q-144): days that do not exist (2024-02-31) and a weekday
 * that does not fit the date are no daily note; weeks (`GGGG-[W]WW`, `gggg-ww`) give their first day (or the
 * weekday in the name); month and weekday names in English or German.
 */
export function parseDailyName(name: string, format: string): number | null {
  const parts: Part[] = [];
  // Same split into tokens and text as the formatter writes names with (Q-145: new tokens not inside words).
  const src = tokenizeDateFormat(format)
    .map((p) => {
      if ('text' in p) return escapeRe(p.text);
      const [part, pattern] = TOKENS[p.token];
      parts.push(part);
      return pattern;
    })
    .join('');
  const match = new RegExp(`^${src}$`, 'iu').exec(name);
  if (!match) return null;
  const v: Partial<Record<Exclude<Part, null>, number>> = {};
  const tables = nameTables();
  for (let i = 0; i < parts.length; i++) {
    const raw = match[i + 1];
    const kind = parts[i];
    if (raw === undefined || !kind) continue;
    let n: number | undefined;
    if (kind === 'MMM') {
      if ((n = tables.months.get(norm(raw))) === undefined) return null;
      v.M = n;
      continue;
    }
    if (kind === 'ddd') {
      if ((n = tables.weekdays.get(norm(raw))) === undefined) return null;
      v.d = n;
      continue;
    }
    n = Number(raw);
    if (kind === 'y') v.Y = twoDigitYear(raw);
    else if (kind === 'GG') v.G = twoDigitYear(raw);
    else if (kind === 'gg') v.g = twoDigitYear(raw);
    else v[kind] = n;
  }
  if ((v.H ?? 0) > 23 || (v.m ?? 0) > 59) return null;
  let date: Date;
  const month = v.M ?? (v.Q !== undefined ? (v.Q - 1) * 3 + 1 : undefined);
  if (v.Y !== undefined && v.DDD !== undefined) {
    if (v.DDD < 1 || v.DDD > daysInYear(v.Y)) return null;
    date = new Date(Date.UTC(v.Y, 0, v.DDD));
  } else if (v.Y !== undefined && month !== undefined) {
    const day = v.D ?? 1;
    if (month < 1 || month > 12 || day < 1 || day > daysInMonth(v.Y, month)) return null;
    date = new Date(Date.UTC(v.Y, month - 1, day));
  } else if (v.W !== undefined || v.w !== undefined) {
    // ISO weeks (W, GGGG, E: 1 = Monday) or the language's weeks (w, gggg, e: 0 = first day of the week).
    const iso = v.W !== undefined;
    const { dow, doy } = iso ? ISO_WEEK : localeWeek();
    const year = (iso ? v.G : v.g) ?? v.Y;
    const week = (iso ? v.W : v.w)!;
    if (year === undefined || week < 1 || week > weeksInYear(year, dow, doy)) return null;
    const weekday = v.E !== undefined ? v.E % 7 : v.e !== undefined ? (v.e + localeWeek().dow) % 7 : (v.d ?? dow);
    const dayOfYear = 1 + 7 * (week - 1) + ((7 + weekday - dow) % 7) + firstWeekOffset(year, dow, doy);
    date = new Date(Date.UTC(year, 0, 1) + (dayOfYear - 1) * DAY_MS);
  } else return null;
  // A weekday in the name must be the date's (moment's strict parsing).
  if (v.d !== undefined && v.d !== date.getUTCDay()) return null;
  if (v.E !== undefined && v.E % 7 !== date.getUTCDay()) return null;
  return date.getUTCFullYear() * 10_000 + (date.getUTCMonth() + 1) * 100 + date.getUTCDate();
}

/** The part of a daily-note format after its last folder separator (a "/" outside of [literal text]). */
export function lastFormatPart(format: string): string {
  let cut = -1;
  let literal = false;
  for (let i = 0; i < format.length; i++) {
    if (format[i] === '[') literal = true;
    else if (format[i] === ']') literal = false;
    else if (format[i] === '/' && !literal) cut = i;
  }
  return format.slice(cut + 1);
}

/**
 * The daily note before (`dir` -1) or after (+1) the open one; when the open note is no daily note, before/after
 * `today` (YYYYMMDD). Null when there is none.
 */
export function adjacentDailyNote(paths: Iterable<string>, opts: { folder: string; format: string; current: string | null; today: number; dir: -1 | 1 }): string | null {
  const folder = opts.folder.replace(/^\/+|\/+$/g, '');
  const prefix = folder ? folder + '/' : '';
  // Like Obsidian: every note below the folder (also in subfolders, e.g. format "YYYY/MM/YYYY-MM-DD") whose name
  // reads as a date in the last part of the format.
  const format = lastFormatPart(opts.format);
  const days: { path: string; day: number }[] = [];
  for (const p of paths) {
    if (!p.startsWith(prefix) || !/\.md$/i.test(p)) continue;
    const day = parseDailyName(p.slice(p.lastIndexOf('/') + 1, -3), format);
    if (day !== null) days.push({ path: p, day });
  }
  const own = opts.current ? days.find((d) => d.path === opts.current) : undefined;
  const ref = own?.day ?? opts.today;
  // Same day twice (other spelling): the order of the paths decides.
  const sorted = days.sort((a, b) => a.day - b.day || a.path.localeCompare(b.path));
  if (own) {
    const i = sorted.indexOf(own);
    return sorted[i + opts.dir]?.path ?? null;
  }
  const pick = opts.dir < 0 ? sorted.filter((d) => d.day < ref).pop() : sorted.find((d) => d.day > ref);
  return pick?.path ?? null;
}

/**
 * Today's daily note ("Heutige Notiz"): folder, name and path in the vault's format. Since 2.18.3 German `MMM`/`ddd`
 * carry moment's dot in the note's name ("Do. 22. Okt. 2026", Q-168); a note of today in the spelling before
 * ("Do 22. Okt 2026") is still today's – it is opened instead of making a second one. `exists`: one of the two is in
 * the vault. Folder parts of the format ("YYYY/MMM/…") keep the spelling without the dot: a folder name may not end
 * with "." (normalizeVaultPath), and the months' folders made so far stay in use – only the last part is read back
 * (adjacentDailyNote), so the folders never need to parse.
 */
/** The name a daily note gets today, as the settings preview shows it: folder parts without moment's dot (Q-168). */
export const dailyNotePreview = (format: string, now: Date = new Date()) => todaysDailyNote({ folder: '', format }, () => false, now).name;

export function todaysDailyNote(d: { folder: string; format: string }, has: (path: string) => boolean, now: Date = new Date()): { folder: string; name: string; path: string; exists: boolean } {
  const folder = d.folder.replace(/^\/+|\/+$/g, '');
  const file = lastFormatPart(d.format);
  const dirs = file.length < d.format.length ? `${formatDate(now, d.format.slice(0, d.format.length - file.length - 1), { legacy: true })}/` : '';
  const at = (legacy: boolean) => {
    // A "/" inside [text] or an unclosed "[" still splits folders after formatting: no folder may end with "." or " "
    // (the server rejects such parts), so they are trimmed; only the file name keeps moment's dot (Q-168 review).
    const name = (dirs + formatDate(now, file, { legacy }))
      .replace(/[\\:*?"<>|]/g, '-')
      .split('/')
      .map((part, i, all) => (i < all.length - 1 ? part.replace(/[. ]+$/, '') : part))
      .join('/');
    return { folder, name, path: joinPath(folder, `${name}.md`) };
  };
  const current = at(false);
  if (has(current.path)) return { ...current, exists: true };
  const old = at(true);
  if (old.path !== current.path && has(old.path)) return { ...old, exists: true };
  return { ...current, exists: false };
}
