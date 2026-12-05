import type { AiDueTrigger, AiNoteTrigger, AiTimeTrigger } from '@vault/shared';

/**
 * Times of scheduled tasks (2.22), as pure functions: the next run of a time trigger in a time zone (IANA, daylight
 * saving included, via Intl – no date library), when a task becomes due, and whether a note event fits a note trigger.
 */

const MINUTE = 60_000;
const formatters = new Map<string, Intl.DateTimeFormat>();

/** A valid IANA time zone name. */
export function isTimeZone(tz: string): boolean {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** The zone of a trigger: its own, else the user's (unless 'auto'), else the server's. */
export function resolveTz(own: string, user?: string | null): string {
  if (own && isTimeZone(own)) return own;
  if (user && user !== 'auto' && isTimeZone(user)) return user;
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short' });
    formatters.set(tz, f);
  }
  return f;
}

const WEEKDAYS: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

export interface LocalTime {
  y: number;
  m: number;
  d: number;
  h: number;
  min: number;
  /** ISO weekday: 1 = Monday … 7 = Sunday. */
  weekday: number;
}

/** Wall clock time of an instant in a zone. */
export function localTime(ms: number, tz: string): LocalTime {
  const parts: Record<string, string> = {};
  for (const p of formatter(tz).formatToParts(new Date(ms))) parts[p.type] = p.value;
  return { y: +parts.year, m: +parts.month, d: +parts.day, h: +parts.hour % 24, min: +parts.minute, weekday: WEEKDAYS[parts.weekday] ?? 1 };
}

/** Offset of the zone at an instant (local minus UTC), in ms, to the minute. */
function offsetAt(ms: number, tz: string): number {
  const l = localTime(ms, tz);
  const asUtc = Date.UTC(l.y, l.m - 1, l.d, l.h, l.min);
  return asUtc - Math.floor(ms / MINUTE) * MINUTE;
}

/**
 * The instant of a wall clock time in a zone. A time that does not exist (skipped when the clocks go forward, e.g.
 * 02:30 on the last Sunday of March in Berlin) counts with the offset before the change – it becomes 03:30. A time
 * that exists twice (the clocks go back) is the first one.
 */
export function zonedTime(y: number, m: number, d: number, h: number, min: number, tz: string): number {
  const wall = Date.UTC(y, m - 1, d, h, min);
  const before = offsetAt(wall - 14 * 3600_000, tz);
  const after = offsetAt(wall + 14 * 3600_000, tz);
  const fits = (t: number) => {
    const l = localTime(t, tz);
    return Date.UTC(l.y, l.m - 1, l.d, l.h, l.min) === wall;
  };
  const candidates = [...new Set([wall - before, wall - after])].filter(fits).sort((a, b) => a - b);
  return candidates[0] ?? wall - before;
}

/** The calendar date `days` after a local date. */
function addDays(y: number, m: number, d: number, days: number): { y: number; m: number; d: number; weekday: number } {
  const t = new Date(Date.UTC(y, m - 1, d + days));
  const wd = t.getUTCDay();
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(), weekday: wd === 0 ? 7 : wd };
}

const hm = (time: string | undefined): [number, number] | null => {
  const m = /^(\d{2}):(\d{2})$/.exec(time ?? '');
  return m ? [+m[1], +m[2]] : null;
};

/** What a time trigger lacks for its kind (a German message for the user), or null. */
export function timeTriggerError(t: AiTimeTrigger): string | null {
  if (t.repeat === 'once' && !t.at) return 'Für „einmal“ fehlt der Zeitpunkt';
  if ((t.repeat === 'daily' || t.repeat === 'weekly') && !hm(t.time)) return 'Die Uhrzeit fehlt';
  if (t.repeat === 'weekly' && !t.days?.length) return 'Wähle mindestens einen Wochentag';
  if (t.repeat === 'interval' && !t.everyMinutes) return 'Der Abstand in Minuten fehlt';
  if (t.tz && !isTimeZone(t.tz)) return 'Unbekannte Zeitzone';
  return null;
}

/**
 * The next run of a time trigger strictly after `from`, in zone `tz`; null when there is none (once, in the past).
 * Daily and weekly times keep their wall clock time over daylight saving changes; intervals count real minutes.
 */
export function nextRun(t: AiTimeTrigger, from: Date | number, tz: string): Date | null {
  const now = typeof from === 'number' ? from : from.getTime();
  if (t.repeat === 'once') {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(t.at ?? '');
    if (!m) return null;
    const at = zonedTime(+m[1], +m[2], +m[3], +m[4], +m[5], tz);
    return at > now ? new Date(at) : null;
  }
  if (t.repeat === 'interval') {
    const every = Math.max(5, t.everyMinutes ?? 60) * MINUTE;
    return new Date(Math.floor(now / MINUTE) * MINUTE + every);
  }
  const time = hm(t.time);
  if (!time) return null;
  const days = t.repeat === 'weekly' ? new Set(t.days ?? []) : null;
  if (days && !days.size) return null;
  const today = localTime(now, tz);
  for (let i = 0; i <= 8; i++) {
    const day = addDays(today.y, today.m, today.d, i);
    if (days && !days.has(day.weekday)) continue;
    const at = zonedTime(day.y, day.m, day.d, time[0], time[1], tz);
    if (at > now) return new Date(at);
  }
  return null;
}

/** When a task due on `due` (YYYY-MM-DD) starts the trigger: at its time of day in the zone, `leadMinutes` before. */
export function dueAt(due: string, t: Pick<AiDueTrigger, 'time' | 'leadMinutes'>, tz: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(due);
  const time = hm(t.time) ?? [8, 0];
  if (!m) return null;
  return zonedTime(+m[1], +m[2], +m[3], time[0], time[1], tz) - (t.leadMinutes ?? 0) * MINUTE;
}

/** A path inside a folder of the vault ('' = everywhere). */
export function inFolder(path: string, folder: string): boolean {
  const f = folder.replace(/^\/+|\/+$/g, '');
  if (!f) return true;
  const fold = (s: string) => s.normalize('NFC').toLowerCase();
  return fold(path).startsWith(`${fold(f)}/`);
}

/** A tag of a note fits the wanted one: the same (without '#', any case) or a nested tag below it ("projekt/a"). */
export function tagFits(tags: string[], wanted: string): boolean {
  const w = wanted.replace(/^#/, '').trim().toLowerCase();
  if (!w) return true;
  return tags.some((t) => {
    const x = t.replace(/^#/, '').toLowerCase();
    return x === w || x.startsWith(`${w}/`);
  });
}

/** Whether a note event fits a note trigger (vault, folder, kind); the tag is checked when the run starts (index). */
export function noteEventFits(t: AiNoteTrigger, e: { vaultId: string; path: string; kind: 'created' | 'changed' | 'deleted' }): boolean {
  return t.vaultId === e.vaultId && t.events.includes(e.kind) && inFolder(e.path, t.folder);
}
