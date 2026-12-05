/**
 * Date formats like Obsidian (moment.js tokens) for daily notes and templates: YYYY YY, Q Qo, MMMM MMM MM Mo M,
 * DDDD DDDo DDD DD Do D (day of year / month, ordinals), dddd ddd dd do d E e (weekdays), WW Wo W GGGG GG (ISO
 * weeks), ww wo w gggg gg (weeks of the language), HH H mm ss; text in [brackets] is kept literally (Q-145).
 */
import { locale, MOMENT_DE_MONTHS_SHORT, MOMENT_DE_WEEKDAYS_SHORT, t } from '@vault/shared';
import { timeZone, zonedDate, zonedParts } from './time';

const pad = (n: number, l = 2) => String(n).padStart(l, '0');

const daysInYear = (y: number) => ((y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 366 : 365);

/** moment.js week arithmetic: `dow` first day of the week (0 = Sunday), week 1 holds January `7 + dow - doy`. */
export function firstWeekOffset(year: number, dow: number, doy: number): number {
  const fwd = 7 + dow - doy;
  const fwdlw = (7 + new Date(Date.UTC(year, 0, fwd)).getUTCDay() - dow) % 7;
  return -fwdlw + fwd - 1;
}
export const weeksInYear = (year: number, dow: number, doy: number) => (daysInYear(year) - firstWeekOffset(year, dow, doy) + firstWeekOffset(year + 1, dow, doy)) / 7;

/** Weeks of the language (`w`, `gggg`, `e`) like moment's locales: US weeks in English, ISO weeks in German. */
export const localeWeek = () => (locale().startsWith('en-US') ? { dow: 0, doy: 6 } : { dow: 1, doy: 4 });
export const ISO_WEEK = { dow: 1, doy: 4 };

/** Week and week-year of a calendar day (moment's weekOfYear). */
function weekOf(year: number, dayOfYear: number, { dow, doy }: { dow: number; doy: number }): { week: number; year: number } {
  const week = Math.floor((dayOfYear - firstWeekOffset(year, dow, doy) - 1) / 7) + 1;
  if (week < 1) return { week: week + weeksInYear(year - 1, dow, doy), year: year - 1 };
  if (week > weeksInYear(year, dow, doy)) return { week: week - weeksInYear(year, dow, doy), year: year + 1 };
  return { week, year };
}

/** Ordinals like moment's locales: "1st", "22nd", "13th" in English, "5." in German. */
function ordinal(n: number): string {
  if (!locale().startsWith('en')) return `${n}.`;
  const tens = n % 100;
  const suffix = tens >= 11 && tens <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
  return `${n}${suffix}`;
}

/** The tokens this app always knew: they apply anywhere, also next to letters, exactly as before 2.18.2. */
const CLASSIC_TOKENS = ['YYYY', 'YY', 'MMMM', 'MMM', 'MM', 'M', 'DD', 'D', 'dddd', 'ddd', 'HH', 'H', 'mm', 'ss'];
/**
 * The moment.js tokens added in 2.18.2 (Q-145), longest first. Unlike moment.js they only count where no letter is
 * next to them (`GGGG-[W]WW`, `Do MMMM`, `dd, D.`, `KW W`): letters inside words of a format without brackets
 * ("Tagebuch YYYY-MM-DD", "Woche ww") stay text as before, so existing daily notes keep their names (no duplicate
 * for "Heute").
 */
const NEW_TOKENS = ['GGGG', 'GG', 'gggg', 'gg', 'Qo', 'Q', 'Mo', 'DDDD', 'DDDo', 'DDD', 'Do', 'dd', 'do', 'd', 'E', 'e', 'WW', 'Wo', 'W', 'ww', 'wo', 'w'];
const LETTER = /\p{L}/u;

export type FormatPart = { token: string } | { text: string };

/**
 * A date format split into tokens and text, the same for writing (formatDate) and reading (parseDailyName):
 * `[…]` is text; a classic token wins where it is longer than a new one at the same place (`dddd`, `DD`).
 */
export function tokenizeDateFormat(format: string): FormatPart[] {
  const out: FormatPart[] = [];
  const text = (t: string) => {
    const last = out[out.length - 1];
    if (last && 'text' in last) last.text += t;
    else out.push({ text: t });
  };
  for (let i = 0; i < format.length; ) {
    if (format[i] === '[') {
      const close = format.indexOf(']', i + 1);
      if (close >= 0) {
        text(format.slice(i + 1, close));
        i = close + 1;
        continue;
      }
    }
    const classic = CLASSIC_TOKENS.find((tok) => format.startsWith(tok, i));
    const fresh = NEW_TOKENS.find((tok) => format.startsWith(tok, i) && !LETTER.test(format[i - 1] ?? '') && !LETTER.test(format[i + tok.length] ?? ''));
    const tok = fresh && (!classic || fresh.length > classic.length) ? fresh : classic;
    if (tok) {
      out.push({ token: tok });
      i += tok.length;
    } else text(format[i++]);
  }
  return out;
}

/**
 * Formats in the interface time zone and language. `legacy`: `MMM`/`ddd` as this app wrote them before 2.18.3
 * (the browser's short name without its dot: "Okt", "Do") – to find daily notes named that way (Q-168).
 */
export function formatDate(instant: Date, format: string, { legacy = false }: { legacy?: boolean } = {}): string {
  // Wall time of the interface zone as a local Date: the tokens below read its local fields.
  const date = zonedDate(instant);
  const name = (opts: Intl.DateTimeFormatOptions) => date.toLocaleDateString(locale(), opts);
  // German like moment.js (Q-168, names in @vault/shared); English (= moment's "Oct", "Thu") and the old spelling from the browser.
  const german = !legacy && locale().startsWith('de');
  const y = date.getFullYear();
  const dayOfYear = Math.round((Date.UTC(y, date.getMonth(), date.getDate()) - Date.UTC(y, 0, 1)) / DAY_MS) + 1;
  const iso = () => weekOf(y, dayOfYear, ISO_WEEK);
  const local = () => weekOf(y, dayOfYear, localeWeek());
  const tokens: Record<string, () => string> = {
    YYYY: () => String(y),
    YY: () => pad(y % 100),
    GGGG: () => String(iso().year),
    GG: () => pad(iso().year % 100),
    gggg: () => String(local().year),
    gg: () => pad(local().year % 100),
    Q: () => String(Math.floor(date.getMonth() / 3) + 1),
    Qo: () => ordinal(Math.floor(date.getMonth() / 3) + 1),
    MMMM: () => name({ month: 'long' }),
    MMM: () => (german ? MOMENT_DE_MONTHS_SHORT[date.getMonth()] : name({ month: 'short' }).replace(/\.$/, '')),
    MM: () => pad(date.getMonth() + 1),
    Mo: () => ordinal(date.getMonth() + 1),
    M: () => String(date.getMonth() + 1),
    DDDD: () => pad(dayOfYear, 3),
    DDDo: () => ordinal(dayOfYear),
    DDD: () => String(dayOfYear),
    DD: () => pad(date.getDate()),
    Do: () => ordinal(date.getDate()),
    D: () => String(date.getDate()),
    dddd: () => name({ weekday: 'long' }),
    ddd: () => (german ? MOMENT_DE_WEEKDAYS_SHORT[date.getDay()] : name({ weekday: 'short' }).replace(/\.$/, '')),
    // moment's shortest weekday names are the first two letters in English and German ("Fr", "Mo", "Di").
    dd: () => name({ weekday: 'long' }).slice(0, 2),
    do: () => ordinal(date.getDay()),
    d: () => String(date.getDay()),
    E: () => String(date.getDay() || 7),
    e: () => String((date.getDay() - localeWeek().dow + 7) % 7),
    WW: () => pad(iso().week),
    Wo: () => ordinal(iso().week),
    W: () => String(iso().week),
    ww: () => pad(local().week),
    wo: () => ordinal(local().week),
    w: () => String(local().week),
    HH: () => pad(date.getHours()),
    H: () => String(date.getHours()),
    mm: () => pad(date.getMinutes()),
    ss: () => pad(date.getSeconds()),
  };
  return tokenizeDateFormat(format)
    .map((p) => ('token' in p ? tokens[p.token]() : p.text))
    .join('');
}

/**
 * Template placeholders like Obsidian's core "Templates": {{title}}, {{date}}, {{time}} and
 * {{date:FORMAT}} / {{time:FORMAT}}.
 */
export function applyTemplate(text: string, ctx: { title: string; date?: Date; dateFormat: string; timeFormat: string }): string {
  const d = ctx.date ?? new Date();
  return text.replace(/\{\{\s*(title|date|time)(?::([^}]*))?\s*\}\}/gi, (_, key: string, fmt?: string) => {
    const k = key.toLowerCase();
    if (k === 'title') return ctx.title;
    return formatDate(d, fmt?.trim() || (k === 'date' ? ctx.dateFormat : ctx.timeFormat));
  });
}

/* ---------------- chat times (2.18.2, A-5) ---------------- */

const DAY_MS = 86_400_000;
const formatCache = new Map<string, Intl.DateTimeFormat>();

/** Cached formatter in the interface language and time zone. */
function formatter(opts: Intl.DateTimeFormatOptions, tz: string | undefined = timeZone()): Intl.DateTimeFormat {
  const l = locale();
  const key = `${l}|${tz ?? ''}|${JSON.stringify(opts)}`;
  let f = formatCache.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(l, tz ? { ...opts, timeZone: tz } : opts);
    formatCache.set(key, f);
  }
  return f;
}

/** The instant of an ISO time; missing or invalid (e.g. a message still streaming) = now. */
export function toInstant(iso: string | null | undefined, now: Date = new Date()): Date {
  const ms = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(ms) ? new Date(ms) : now;
}

/** Calendar day of `instant` in the interface time zone, as a running day number (for comparisons). */
export function dayNumber(instant: Date, tz: string | undefined = timeZone()): number {
  const p = zonedParts(instant, tz);
  return Math.round(Date.UTC(p.year, p.month - 1, p.day) / DAY_MS);
}

/** Calendar days between `instant` and `now` in the interface time zone (0 = today, 1 = yesterday). */
export function daysAgo(instant: Date, now: Date = new Date()): number {
  return dayNumber(now) - dayNumber(instant);
}

/** Clock time of a message ("14:05", "2:05 PM"). */
export function clockTime(instant: Date): string {
  return formatter({ timeStyle: 'short' }).format(instant);
}

/** Full date with time, for tooltips ("Dienstag, 20. Oktober 2026 um 14:05"). */
export function fullDateTime(instant: Date): string {
  return formatter({ dateStyle: 'full', timeStyle: 'short' }).format(instant);
}

/** Day label of a divider: "Heute", "Gestern", otherwise the date (the year only outside the current one). */
export function dayLabel(instant: Date, now: Date = new Date()): string {
  const ago = daysAgo(instant, now);
  if (ago === 0) return t('Heute');
  if (ago === 1) return t('Gestern');
  const sameYear = zonedParts(instant).year === zonedParts(now).year;
  return formatter(sameYear ? { weekday: 'long', day: 'numeric', month: 'long' } : { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(instant);
}

/**
 * Day dividers of a conversation (the visible path, in its order): the label before each message that starts a new
 * day, null otherwise. The first message gets one only when it is not from today (a chat of today stays plain).
 */
export function dayBreaks(messages: readonly { createdAt: string }[], now: Date = new Date()): (string | null)[] {
  const today = dayNumber(now);
  let prev: number | null = null;
  return messages.map((m) => {
    const at = toInstant(m.createdAt, now);
    const day = dayNumber(at);
    const show = prev === null ? day !== today : day !== prev;
    prev = day;
    return show ? dayLabel(at, now) : null;
  });
}

/** Group of the chat list by last use: 0 pinned, 1 today, 2 yesterday, 3 last 7 days, 4 last 30 days, 5 older. */
export function chatGroup(updatedAt: string, pinned: boolean, now: Date = new Date()): 0 | 1 | 2 | 3 | 4 | 5 {
  if (pinned) return 0;
  const ago = daysAgo(toInstant(updatedAt, now), now);
  return ago <= 0 ? 1 : ago === 1 ? 2 : ago <= 7 ? 3 : ago <= 30 ? 4 : 5;
}
