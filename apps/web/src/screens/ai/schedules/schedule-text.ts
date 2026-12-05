import { locale, parseToolKey, t, tn, type AiScheduleRunDTO, type AiScheduleScope, type AiScheduleRunStatus, type AiScheduleTrigger, type AiScheduleToolKind } from '@vault/shared';
import { timeZone, zonedParts } from '../../../lib/time';

/**
 * Scheduled tasks (2.22): their triggers, times and runs in plain words – pure functions (tested in
 * apps/web/test/schedules-2220.test.ts), in the language and time zone of the interface.
 */

const DAY_MS = 86_400_000;

/** ISO weekdays 1 = Monday … 7 = Sunday: the buttons of the editor (short names). */
export const WEEKDAY_SHORT = (): string[] => [t('Mo'), t('Di'), t('Mi'), t('Do'), t('Fr'), t('Sa'), t('So')];
/** "montags" … for a single day of a weekly trigger. */
const WEEKDAY_EVERY = (): string[] => [t('montags'), t('dienstags'), t('mittwochs'), t('donnerstags'), t('freitags'), t('samstags'), t('sonntags')];

/** A wall time "HH:mm" in the interface language ("8:00", "8:00 AM"). */
export function clock(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return hhmm;
  return new Intl.DateTimeFormat(locale(), { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }).format(new Date(Date.UTC(2000, 0, 1, h, m)));
}

/** Days of a weekly trigger, sorted and without repeats; a day is switched on or off (at least one stays). */
export function toggleDay(days: number[], day: number): number[] {
  const set = new Set(days);
  if (set.has(day)) {
    if (set.size === 1) return [...set];
    set.delete(day);
  } else set.add(day);
  return [...set].sort((a, b) => a - b);
}

/** The days in words: "werktags", "am Wochenende", "freitags", "Mo, Mi, Fr"; all seven: null (= daily). */
export function daysText(days: number[]): string | null {
  const d = [...new Set(days)].filter((x) => x >= 1 && x <= 7).sort((a, b) => a - b);
  const key = d.join(',');
  if (d.length === 7 || !d.length) return null;
  if (key === '1,2,3,4,5') return t('werktags');
  if (key === '6,7') return t('am Wochenende');
  if (d.length === 1) return WEEKDAY_EVERY()[d[0] - 1];
  const names = WEEKDAY_SHORT();
  return d.map((x) => names[x - 1]).join(', ');
}

/** Minutes as a number and a unit for the editor (whole hours as hours). */
export function splitInterval(minutes: number): { n: number; unit: 'min' | 'h' } {
  return minutes >= 60 && minutes % 60 === 0 ? { n: minutes / 60, unit: 'h' } : { n: minutes, unit: 'min' };
}

/** "alle 2 Stunden", "stündlich", "alle 30 Minuten". */
export function intervalText(minutes: number): string {
  if (minutes === 60) return t('stündlich');
  const { n, unit } = splitInterval(minutes);
  return unit === 'h' ? t('alle {n} Stunden', { n }) : tn(n, 'jede Minute', 'alle {n} Minuten');
}

/** A date "YYYY-MM-DD" in the interface language ("6.11.2026"). */
function dateText(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'numeric', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, d)));
}

/** Lead time of a due trigger: "am Fälligkeitstag", "1 Tag vorher", "2 Stunden vorher". */
export function leadText(minutes: number): string {
  if (!minutes) return t('am Fälligkeitstag');
  if (minutes % (7 * 1440) === 0) return tn(minutes / (7 * 1440), '1 Woche vorher', '{n} Wochen vorher');
  if (minutes % 1440 === 0) return tn(minutes / 1440, '1 Tag vorher', '{n} Tage vorher');
  if (minutes % 60 === 0) return tn(minutes / 60, '1 Stunde vorher', '{n} Stunden vorher');
  return tn(minutes, '1 Minute vorher', '{n} Minuten vorher');
}

/** The lead times the editor offers (minutes; another stored value is added to the list). */
export const LEAD_OPTIONS = [0, 60, 1440, 2 * 1440, 3 * 1440, 7 * 1440];

const EVENT_TEXT: Record<string, () => string> = { created: () => t('neu ist'), changed: () => t('geändert wird'), deleted: () => t('gelöscht wird') };

/** "neu ist", "neu ist oder geändert wird" … */
function eventsText(events: string[]): string {
  const parts = ['created', 'changed', 'deleted'].filter((e) => events.includes(e)).map((e) => EVENT_TEXT[e]());
  if (parts.length <= 1) return parts[0] ?? '';
  return t('{a} oder {b}', { a: parts.slice(0, -1).join(', '), b: parts[parts.length - 1] });
}

/** A folder for the sentence ("/Inbox"); '' = the whole vault. */
const folderOf = (f: string) => `/${f.replace(/^\/+|\/+$/g, '')}`;

/**
 * The trigger in words, as the list shows it: "werktags 8:00", "alle 2 Stunden", "wenn eine Notiz in /Inbox neu ist",
 * "wenn eine Aufgabe fällig wird · 1 Tag vorher, 7:30". `vaultName` names the vault when no folder narrows it.
 */
export function triggerText(trigger: AiScheduleTrigger, vaultName?: (id: string) => string | undefined): string {
  if (trigger.kind === 'time') {
    if (trigger.repeat === 'interval') return intervalText(trigger.everyMinutes ?? 60);
    if (trigger.repeat === 'once') {
      const [d, time] = (trigger.at ?? '').split('T');
      return d && time ? t('einmalig am {date}, {time}', { date: dateText(d), time: clock(time) }) : t('einmalig');
    }
    const time = clock(trigger.time ?? '08:00');
    const days = trigger.repeat === 'weekly' ? daysText(trigger.days ?? []) : null;
    return days ? t('{days} {time}', { days, time }) : t('täglich {time}', { time });
  }
  if (trigger.kind === 'note') {
    const events = eventsText(trigger.events);
    const folder = trigger.folder.replace(/^\/+|\/+$/g, '');
    const vault = vaultName?.(trigger.vaultId);
    const where = folder ? t('wenn eine Notiz in {folder} {events}', { folder: folderOf(folder), events }) : vault ? t('wenn eine Notiz in „{vault}“ {events}', { vault, events }) : t('wenn eine Notiz {events}', { events });
    return trigger.tag ? t('{text} · mit #{tag}', { text: where, tag: trigger.tag.replace(/^#/, '') }) : where;
  }
  return t('wenn eine Aufgabe fällig wird · {lead}, {time}', { lead: leadText(trigger.leadMinutes), time: clock(trigger.time) });
}

/** Day number of an instant in a zone (for "heute"/"morgen"). */
function dayNo(at: Date, tz: string | undefined): number {
  const p = zonedParts(at, tz);
  return Math.round(Date.UTC(p.year, p.month - 1, p.day) / DAY_MS);
}

/**
 * A point in time near now: "heute, 8:00", "morgen, 8:00", "gestern, 8:00", within a week "Do., 7:30", else
 * "6.11., 8:00" (with the year outside the current one). `capital`: "Heute 8:00" as at the start of a line.
 */
export function whenText(iso: string, now: Date = new Date(), { capital = false, tz = timeZone() }: { capital?: boolean; tz?: string } = {}): string {
  const at = new Date(iso);
  if (!Number.isFinite(at.getTime())) return '';
  const opts = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale(), tz ? { ...o, timeZone: tz } : o).format(at);
  const time = opts({ hour: 'numeric', minute: '2-digit' });
  const diff = dayNo(at, tz) - dayNo(now, tz);
  if (diff === 0) return capital ? t('Heute, {time}', { time }) : t('heute, {time}', { time });
  if (diff === 1) return capital ? t('Morgen, {time}', { time }) : t('morgen, {time}', { time });
  if (diff === -1) return capital ? t('Gestern, {time}', { time }) : t('gestern, {time}', { time });
  if (Math.abs(diff) < 7) return t('{day}, {time}', { day: opts({ weekday: 'short' }), time });
  const sameYear = zonedParts(at, tz).year === zonedParts(now, tz).year;
  return t('{day}, {time}', { day: opts(sameYear ? { weekday: 'short', day: 'numeric', month: 'numeric' } : { day: 'numeric', month: 'numeric', year: 'numeric' }), time });
}

/** The status of a run in a word. */
export function runStatusText(status: AiScheduleRunStatus): string {
  return status === 'done' ? t('erfolgreich') : status === 'attention' ? t('braucht dich') : status === 'error' ? t('Fehler') : status === 'skipped' ? t('übersprungen') : t('läuft');
}

/** Class of the dot before a status (`.ai-task-status.is-…`) and the badge of a run. */
export function statusTone(status: AiScheduleRunStatus | null): { dot: string; badge: string } {
  if (status === 'done') return { dot: 'is-ok', badge: 'badge-ok' };
  if (status === 'attention') return { dot: 'is-wait', badge: 'badge-warn' };
  if (status === 'error') return { dot: 'is-error', badge: 'danger' };
  if (status === 'running') return { dot: 'is-run', badge: 'accent' };
  return { dot: 'is-skip', badge: '' };
}

/** What started a run: "Zeitplan", "Von Hand („Jetzt ausführen“)", "Notiz: Inbox/a.md", "Fällig: Steuer". */
export function runTriggerText(trigger: AiScheduleRunDTO['trigger']): string {
  if (trigger.kind === 'manual') return t('Von Hand („Jetzt ausführen“)');
  if (trigger.kind === 'time') return t('Zeitplan');
  const items = trigger.items ?? [];
  if (trigger.kind === 'note') {
    if (items.length > 1) return tn(items.length, '1 Notiz geändert', '{n} Notizen geändert');
    return trigger.path ? t('Notiz: {path}', { path: trigger.path }) : t('Notiz-Ereignis');
  }
  if (items.length > 1) return tn(items.length, '1 Aufgabe fällig', '{n} Aufgaben fällig');
  return trigger.task ? t('Fällig: {task}', { task: trigger.task }) : t('Fällige Aufgabe');
}

/** Length of a run: "41 s", "2 Min."; null while it runs. */
export function runDuration(run: Pick<AiScheduleRunDTO, 'startedAt' | 'finishedAt'>): string | null {
  if (!run.finishedAt) return null;
  const s = Math.max(0, Math.round((Date.parse(run.finishedAt) - Date.parse(run.startedAt)) / 1000));
  return s < 60 ? t('{n} s', { n: s }) : t('{n} Min.', { n: Math.round(s / 60) });
}

/* ---------------- tools ---------------- */

/** Names of the built-in tools that ask first (the server names them in German). */
const TOOL_NAMES: Record<string, string> = {
  note_write: 'Notiz schreiben',
  note_move: 'Notizen verschieben und umbenennen',
  note_copy: 'Notizen kopieren',
  note_transfer: 'Notizen in einen anderen Vault verschieben',
  note_delete: 'Notizen löschen',
  vault_create: 'Vaults anlegen',
  vault_rename: 'Vaults umbenennen',
  run_code: 'Code ausführen',
  run_skill_script: 'Skript eines Skills ausführen',
  image_generate: 'Bild erzeugen',
  image_edit: 'Bild bearbeiten',
  vault_search: 'Notizen durchsuchen',
  vault_read: 'Notizen lesen',
  vault_list: 'Ordner auflisten',
  web_search: 'Websuche',
};

/** The vault-bound keys (`vault:note_write:<id>`) as the grants list words them. */
const IN_VAULT: Record<string, string> = {
  note_write: 'Notizen schreiben in „{vault}“',
  note_copy: 'Notizen kopieren nach „{vault}“',
  note_move: 'Notizen verschieben in „{vault}“',
  note_delete: 'Notizen löschen in „{vault}“',
};

/**
 * A tool key in words: "Notiz schreiben", "Notizen schreiben in „Privat“", "GitHub · create_issue". `sourceName`
 * names an MCP server (else the tool's own name stands alone).
 */
export function toolKeyLabel(key: string, vaultName: (id: string) => string | undefined = () => undefined, sourceName?: string): string {
  const { source, tool, rest } = parseToolKey(key);
  if (source === 'vault' && rest) {
    if (tool === 'note_transfer') {
      const [a, b] = rest.split('>');
      const from = vaultName(a);
      const to = vaultName(b ?? '');
      if (from && to) return t('Notizen verschieben von „{from}“ nach „{to}“', { from, to });
    }
    const vault = vaultName(rest);
    if (vault && IN_VAULT[tool]) return t(IN_VAULT[tool], { vault });
  }
  if (source !== 'mcp' && !source.startsWith('mcp:') && TOOL_NAMES[tool]) return t(TOOL_NAMES[tool]);
  if (source === 'skills' && tool === 'run_skill_script' && rest) return t('Skript des Skills „{skill}“ ausführen', { skill: rest });
  return sourceName ? `${sourceName} · ${tool}` : tool;
}

/** The word on a tool's badge. */
export function toolKindText(kind: AiScheduleToolKind): string {
  return kind === 'read' ? t('liest') : kind === 'danger' ? t('gefährlich') : t('schreibt');
}
export const toolKindTone = (kind: AiScheduleToolKind) => (kind === 'read' ? 'tone-success' : kind === 'danger' ? 'tone-danger' : 'tone-warning');

/**
 * Whether a run's turned-down key is already allowed by the task (`source:tool` covers all vaults) – then the row
 * offers no "Erlauben" any more.
 */
export function isAllowed(allowed: string[], key: string): boolean {
  if (allowed.includes(key)) return true;
  const { source, tool } = parseToolKey(key);
  return allowed.includes(`${source}:${tool}`);
}

/** The scope of a task in words (2.24): "Alle meine Vaults", "Privat", "Privat / Aquaristik", "Privat / Aquaristik/Werte". */
export function scopeText(scope: AiScheduleScope | undefined, vaultName: (id: string) => string | undefined = () => undefined): string {
  if (!scope || scope.kind === 'all') return t('Alle meine Vaults');
  const vault = vaultName(scope.vaultId) ?? t('Nicht mehr verfügbar');
  if (scope.kind === 'vault') return vault;
  return `${vault} / ${scope.kind === 'note' ? scope.path.replace(/\.md$/i, '') : scope.path}`;
}
