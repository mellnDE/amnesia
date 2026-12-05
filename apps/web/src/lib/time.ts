/**
 * Time zone of the interface (setting "Sprache & Region"): clocks, greetings and date formats show
 * the wall time of this zone. Undefined = the browser's zone.
 */
let zone: string | undefined;

export function setTimeZone(tz: string | undefined): void {
  zone = tz && tz !== 'auto' ? tz : undefined;
  formatters.clear();
}

export const timeZone = (): string | undefined => zone;

/** The browser's own zone (for "Automatisch"). */
export const browserTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

export interface ZonedParts {
  year: number;
  /** 1–12 */
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  /** 0 = Sunday … 6 = Saturday */
  weekday: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Wall-clock parts of `date` in the interface time zone (or `tz`). */
export function zonedParts(date: Date, tz: string | undefined = zone): ZonedParts {
  if (!tz) {
    return { year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate(), hour: date.getHours(), minute: date.getMinutes(), second: date.getSeconds(), weekday: date.getDay() };
  }
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', weekday: 'short' });
    formatters.set(tz, f);
  }
  const p: Record<string, string> = {};
  for (const x of f.formatToParts(date)) p[x.type] = x.value;
  return { year: +p.year, month: +p.month, day: +p.day, hour: +p.hour % 24, minute: +p.minute, second: +p.second, weekday: WEEKDAYS.indexOf(p.weekday) };
}

/** A Date whose local fields equal the zoned wall time (for code that reads getHours() etc.). */
export function zonedDate(date: Date, tz: string | undefined = zone): Date {
  if (!tz) return date;
  const p = zonedParts(date, tz);
  return new Date(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}
