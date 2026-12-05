import { getLanguage, locale, MOMENT_DE_MONTHS_SHORT, MOMENT_DE_WEEKDAYS_SHORT } from '@vault/shared';

/* Moment.js compatible date formatting (date.format() and how Obsidian displays dates). */

const pad = (n: number, l = 2) => String(Math.abs(Math.trunc(n))).padStart(l, '0');
const isEn = () => getLanguage() === 'en';
const monthName = (d: Date, style: 'long' | 'short') => d.toLocaleString(locale(), { month: style }).replace(/\.$/, isEn() ? '' : '.');
const weekdayName = (d: Date, style: 'long' | 'short') => d.toLocaleString(locale(), { weekday: style });
/** `MMM`/`ddd` like moment.js: German with the abbreviation's dot ("Okt.", "Do."), as Obsidian's Bases (2.18.3, Q-168). */
const monthShort = (d: Date) => (isEn() ? monthName(d, 'short') : MOMENT_DE_MONTHS_SHORT[d.getMonth()]);
const weekdayShort = (d: Date) => (isEn() ? weekdayName(d, 'short') : MOMENT_DE_WEEKDAYS_SHORT[d.getDay()]);

function isoWeek(d: Date): [week: number, year: number] {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return [Math.ceil(((t.getTime() - yearStart.getTime()) / 86400_000 + 1) / 7), t.getUTCFullYear()];
}
/** Locale week: German = ISO; English (moment "en") = weeks start Sunday, week 1 contains Jan 1. */
function localeWeek(d: Date): [week: number, year: number] {
  if (!isEn()) return isoWeek(d);
  const t = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  t.setDate(t.getDate() + (6 - t.getDay())); // Saturday of this week decides the year
  const year = t.getFullYear();
  const jan1 = new Date(year, 0, 1);
  const firstSat = new Date(year, 0, 1 + ((6 - jan1.getDay() + 7) % 7));
  return [Math.round((t.getTime() - firstSat.getTime()) / (7 * 86400_000)) + 1, year];
}
const ordinal = (n: number) => {
  if (!isEn()) return `${n}.`;
  const s = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th';
  return n + (['st', 'nd', 'rd'].includes(s) ? s : 'th');
};

const LONG: Record<'de' | 'en', Record<string, string>> = {
  de: { LTS: 'HH:mm:ss', LT: 'HH:mm', L: 'DD.MM.YYYY', LL: 'D. MMMM YYYY', LLL: 'D. MMMM YYYY HH:mm', LLLL: 'dddd, D. MMMM YYYY HH:mm', l: 'D.M.YYYY', ll: 'D. MMM YYYY', lll: 'D. MMM YYYY HH:mm', llll: 'ddd, D. MMM YYYY HH:mm' },
  en: { LTS: 'h:mm:ss A', LT: 'h:mm A', L: 'MM/DD/YYYY', LL: 'MMMM D, YYYY', LLL: 'MMMM D, YYYY h:mm A', LLLL: 'dddd, MMMM D, YYYY h:mm A', l: 'M/D/YYYY', ll: 'MMM D, YYYY', lll: 'MMM D, YYYY h:mm A', llll: 'ddd, MMM D, YYYY h:mm A' },
};

const TOKEN_RE = /\[([^\]]*)\]|LTS|LT|LLLL|LLL|LL|L|llll|lll|ll|l|YYYYYY|YYYY|YY|Y|Q|Qo|MMMM|MMM|MM|Mo|M|DDDD|DDDo|DDD|DD|Do|D|dddd|ddd|dd|do|d|E|e|WW|Wo|W|ww|wo|w|GGGG|gggg|HH|H|hh|h|kk|k|mm|m|ss|s|SSS|SS|S|A|a|ZZ|Z|X|x/g;

/** Formats a date with a moment.js format string ("YYYY-MM-DD", "L LT", "dddd, Do MMMM" …). */
export function formatMoment(date: Date, fmt: string): string {
  const d = date;
  const table = LONG[isEn() ? 'en' : 'de'];
  // Expand localized long formats first (they may contain other tokens).
  const expanded = fmt.replace(/\[[^\]]*\]|LTS|LT|LLLL|LLL|LL|L|llll|lll|ll|l/g, (tok) => (tok.startsWith('[') ? tok : table[tok]));
  const dayOfYear = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() - new Date(d.getFullYear(), 0, 1).getTime()) / 86400_000) + 1;
  const tokens: Record<string, () => string> = {
    YYYYYY: () => (d.getFullYear() < 0 ? '-' : '+') + pad(d.getFullYear(), 6),
    YYYY: () => pad(d.getFullYear(), 4),
    YY: () => pad(d.getFullYear() % 100),
    Y: () => String(d.getFullYear()),
    Q: () => String(Math.floor(d.getMonth() / 3) + 1),
    Qo: () => ordinal(Math.floor(d.getMonth() / 3) + 1),
    MMMM: () => monthName(d, 'long'),
    MMM: () => monthShort(d),
    MM: () => pad(d.getMonth() + 1),
    Mo: () => ordinal(d.getMonth() + 1),
    M: () => String(d.getMonth() + 1),
    DDDD: () => pad(dayOfYear, 3),
    DDDo: () => ordinal(dayOfYear),
    DDD: () => String(dayOfYear),
    DD: () => pad(d.getDate()),
    Do: () => ordinal(d.getDate()),
    D: () => String(d.getDate()),
    dddd: () => weekdayName(d, 'long'),
    ddd: () => weekdayShort(d),
    dd: () => weekdayName(d, 'short').slice(0, 2),
    do: () => ordinal(d.getDay()),
    d: () => String(d.getDay()),
    E: () => String(d.getDay() || 7),
    e: () => String(isEn() ? d.getDay() : (d.getDay() + 6) % 7),
    WW: () => pad(isoWeek(d)[0]),
    Wo: () => ordinal(isoWeek(d)[0]),
    W: () => String(isoWeek(d)[0]),
    ww: () => pad(localeWeek(d)[0]),
    wo: () => ordinal(localeWeek(d)[0]),
    w: () => String(localeWeek(d)[0]),
    GGGG: () => pad(isoWeek(d)[1], 4),
    gggg: () => pad(localeWeek(d)[1], 4),
    HH: () => pad(d.getHours()),
    H: () => String(d.getHours()),
    hh: () => pad(d.getHours() % 12 || 12),
    h: () => String(d.getHours() % 12 || 12),
    kk: () => pad(d.getHours() || 24),
    k: () => String(d.getHours() || 24),
    mm: () => pad(d.getMinutes()),
    m: () => String(d.getMinutes()),
    ss: () => pad(d.getSeconds()),
    s: () => String(d.getSeconds()),
    SSS: () => pad(d.getMilliseconds(), 3),
    SS: () => pad(Math.floor(d.getMilliseconds() / 10)),
    S: () => String(Math.floor(d.getMilliseconds() / 100)),
    A: () => (d.getHours() < 12 ? 'AM' : 'PM'),
    a: () => (d.getHours() < 12 ? 'am' : 'pm'),
    ZZ: () => tz(d, ''),
    Z: () => tz(d, ':'),
    X: () => String(Math.floor(d.getTime() / 1000)),
    x: () => String(d.getTime()),
  };
  return expanded.replace(TOKEN_RE, (tok, lit) => (lit !== undefined ? lit : tokens[tok] ? tokens[tok]() : tok));
}

function tz(d: Date, sep: string): string {
  const off = -d.getTimezoneOffset();
  return (off >= 0 ? '+' : '-') + pad(Math.floor(Math.abs(off) / 60)) + sep + pad(Math.abs(off) % 60);
}

/** How Obsidian shows a date value: moment "L" or "L LT" in the app language. */
export function displayDate(date: Date, withTime: boolean): string {
  return formatMoment(date, withTime ? 'L LT' : 'L');
}
