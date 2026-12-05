import { AUDIT_AREA_NAMES, AUDIT_AREA_RULES, AUDIT_AREAS, AUDIT_LABELS, auditArea, type AuditArea, type AuditEntryDTO, type AuditFilter } from '@vault/shared';
import type { Database } from '../db.js';

/**
 * Administration → Protokoll (2.25, E7): reading the audit log with filters (area, user, time, text), paging by id
 * ("Ältere laden") and the CSV export. Failed sign-ins are summed up per address and minute (`LoginFailures`).
 */

export const AUDIT_PAGE_MAX = 200;
/** Most rows one CSV export writes (the filters narrow it; the file says when it was cut). */
export const AUDIT_CSV_MAX = 100_000;

const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
/** Upper end of the codes starting with `p` (BINARY order; U+FFFF sorts after every ASCII byte). */
const prefixRange = (p: string): [string, string] => [p, `${p}￿`];

/** SQL condition (on `a.action`) for the codes of an area – the same rules as `auditArea`. */
export function auditAreaSql(area: AuditArea): [string, unknown[]] {
  const match = (r: (typeof AUDIT_AREA_RULES)[number]): [string, unknown[]] => {
    const parts: string[] = [];
    const params: unknown[] = [];
    // `+a.action` (R3-P04): no index on the action. With the index SQLite collected every row of the area and sorted it
    // (auth on 200 000 rows: 40–200 ms per page); walking the ids backwards finds a page at once, a rare area costs one
    // scan (~20 ms).
    if (r.exact.length) {
      parts.push(`+a.action IN (${r.exact.map(() => '?').join(', ')})`);
      params.push(...r.exact);
    }
    for (const p of r.prefixes) {
      parts.push('(+a.action >= ? AND +a.action < ?)');
      params.push(...prefixRange(p));
    }
    return [`(${parts.join(' OR ')})`, params];
  };
  // The first matching rule wins: an area is "its rule and none before it"; "server" is "none of them".
  const idx = AUDIT_AREA_RULES.findIndex((r) => r.area === area);
  const before = idx < 0 ? AUDIT_AREA_RULES : AUDIT_AREA_RULES.slice(0, idx);
  const parts: string[] = [];
  const params: unknown[] = [];
  if (idx >= 0) {
    const [sql, p] = match(AUDIT_AREA_RULES[idx]);
    parts.push(sql);
    params.push(...p);
  }
  for (const r of before) {
    const [sql, p] = match(r);
    parts.push(`NOT ${sql}`);
    params.push(...p);
  }
  return [`(${parts.join(' AND ')})`, params];
}

/** Checks and cuts the query parameters of the audit routes (unknown or broken values → no filter). */
export function auditFilterOf(q: Record<string, unknown>): AuditFilter {
  const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
  const time = (v: unknown) => {
    const s = str(v, 40);
    if (!s) return undefined;
    const ms = Date.parse(s);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
  };
  const area = str(q.area, 20);
  return {
    ...(area && (AUDIT_AREAS as readonly string[]).includes(area) ? { area: area as AuditArea } : {}),
    ...(str(q.user, 64) ? { user: str(q.user, 64) } : {}),
    ...(time(q.from) ? { from: time(q.from) } : {}),
    ...(time(q.to) ? { to: time(q.to) } : {}),
    ...(str(q.q, 200) ? { q: str(q.q, 200) } : {}),
  };
}

function whereOf(f: AuditFilter, before?: number): [string, unknown[]] {
  const parts: string[] = [];
  const params: unknown[] = [];
  if (before !== undefined) {
    parts.push('a.id < ?');
    params.push(before);
  }
  if (f.area) {
    const [sql, p] = auditAreaSql(f.area);
    parts.push(sql);
    params.push(...p);
  }
  if (f.user === 'system') parts.push('a.user_id IS NULL');
  else if (f.user) {
    parts.push('a.user_id = ?');
    params.push(f.user);
  }
  if (f.from) {
    parts.push('a.at >= ?');
    params.push(f.from);
  }
  if (f.to) {
    parts.push('a.at < ?');
    params.push(f.to);
  }
  if (f.q) {
    const like = `%${likeEscape(f.q)}%`;
    // The readable name counts, too: "Anmeldung" finds `login.failed`.
    const needle = f.q.toLocaleLowerCase('de');
    const named = Object.entries(AUDIT_LABELS)
      .filter(([, label]) => label.toLocaleLowerCase('de').includes(needle))
      .map(([code]) => code);
    // The people once (R3-P04): `u.username LIKE` per row of the join made a search without hits 2.5× slower.
    const or = [
      "a.action LIKE ? ESCAPE '\\'",
      "a.target LIKE ? ESCAPE '\\'",
      "a.details LIKE ? ESCAPE '\\'",
      "a.user_id IN (SELECT id FROM users WHERE username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\')",
    ];
    params.push(like, like, like, like, like);
    if (named.length) {
      or.push(`a.action IN (${named.map(() => '?').join(', ')})`);
      params.push(...named);
    }
    parts.push(`(${or.join(' OR ')})`);
  }
  return [parts.length ? `WHERE ${parts.join(' AND ')}` : '', params];
}

type AuditRow = { id: number; at: string; user_id: string | null; action: string; target: string | null; details: string | null; username: string | null; display_name: string | null };

const parseDetails = (s: string | null): unknown => {
  if (!s) return null;
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
};

/** Names of the targets of one page (users, vaults, groups, tasks, AI folders) in a few IN queries – no N+1. */
function targetNames(db: Database, ids: string[]): Map<string, string> {
  const names = new Map<string, string>();
  const unique = [...new Set(ids)].filter((x) => x && x.length <= 64).slice(0, 500);
  if (!unique.length) return names;
  const marks = unique.map(() => '?').join(', ');
  const tables: [string, string][] = [
    ['users', "display_name || ' (@' || username || ')'"],
    ['vaults', 'name'],
    ['groups', 'name'],
    ['ai_schedules', 'name'],
    ['ai_folders', 'name'],
  ];
  for (const [table, col] of tables)
    for (const r of db.all<{ id: string; name: string }>(`SELECT id, ${col} AS name FROM ${table} WHERE id IN (${marks})`, ...unique)) if (!names.has(r.id)) names.set(r.id, r.name);
  return names;
}

const SELECT = 'SELECT a.id, a.at, a.user_id, a.action, a.target, a.details, u.username, u.display_name FROM audit_log a LEFT JOIN users u ON u.id = a.user_id';

function toDto(r: AuditRow, names: Map<string, string>): AuditEntryDTO {
  return {
    id: r.id,
    at: r.at,
    userId: r.user_id,
    username: r.username,
    displayName: r.display_name,
    action: r.action,
    area: auditArea(r.action),
    target: r.target,
    targetName: r.target ? (names.get(r.target) ?? null) : null,
    details: parseDetails(r.details),
  };
}

/** One page of the log, newest first; `next` is the cursor for "Ältere laden" (null: nothing older). */
export function queryAudit(db: Database, f: AuditFilter, o: { before?: number; limit: number }): { entries: AuditEntryDTO[]; next: number | null } {
  const limit = Math.max(1, Math.min(Math.trunc(o.limit) || 50, 1000));
  const [where, params] = whereOf(f, o.before);
  const rows = db.all<AuditRow>(`${SELECT} ${where} ORDER BY a.id DESC LIMIT ?`, ...params, limit + 1);
  const page = rows.slice(0, limit);
  const names = targetNames(db, page.map((r) => r.target ?? ''));
  return { entries: page.map((r) => toDto(r, names)), next: rows.length > limit ? page[page.length - 1].id : null };
}

/**
 * One CSV cell: always quoted; a value that a spreadsheet would read as a formula (= + - @, tab, CR at the start)
 * gets a leading apostrophe (CSV injection, OWASP).
 */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

export const AUDIT_CSV_HEADER = ['Zeit (UTC)', 'Benutzer', 'Bereich', 'Aktion', 'Aktions-Code', 'Ziel', 'Details'];

/**
 * The CSV of every entry the filters match, newest first, in pages of 1000 (a generator: the route streams it and the
 * database is read page by page, never as a whole). At most `max` rows; a last line says when it was cut.
 */
export function* auditCsv(db: Database, f: AuditFilter, max = AUDIT_CSV_MAX): Generator<string> {
  // BOM: spreadsheets read the file as UTF-8 (umlauts).
  yield `﻿${AUDIT_CSV_HEADER.map(csvCell).join(',')}\r\n`;
  let before: number | undefined;
  let n = 0;
  while (n < max) {
    const { entries, next } = queryAudit(db, f, { before, limit: Math.min(1000, max - n) });
    let chunk = '';
    for (const e of entries) {
      const who = e.username ? `${e.displayName ?? e.username} (@${e.username})` : e.userId ? '' : 'System';
      const target = e.target ? (e.targetName ? `${e.targetName} [${e.target}]` : e.target) : '';
      chunk += `${[e.at, who, AUDIT_AREA_NAMES[e.area], AUDIT_LABELS[e.action] ?? e.action, e.action, target, e.details === null ? '' : JSON.stringify(e.details)].map(csvCell).join(',')}\r\n`;
    }
    n += entries.length;
    if (chunk) yield chunk;
    if (next === null) return;
    before = next;
  }
  yield `${csvCell(`… gekürzt nach ${max} Einträgen – Filter enger stellen`)}\r\n`;
}

/**
 * `auditCsv` for the route (R3-P04): the server's event loop runs between two pages. `Readable.from` pulls a sync
 * generator in one go as long as the client reads fast enough – 100 000 rows blocked every other request for ~0.6 s.
 */
export async function* auditCsvStream(db: Database, f: AuditFilter, max = AUDIT_CSV_MAX): AsyncGenerator<string> {
  for (const chunk of auditCsv(db, f, max)) {
    yield chunk;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

/* ---------------- failed sign-ins (2.25, E7) ---------------- */

const perServer = new WeakMap<object, LoginFailures>();
/** The one `LoginFailures` of a server (keyed by its UserService): the login route records, the audit route flushes. */
export function loginFailuresOf(users: { audit: (userId: string | null, action: string, target?: string, details?: unknown) => void }): LoginFailures {
  let f = perServer.get(users);
  if (!f) {
    f = new LoginFailures((details) => users.audit(null, 'login.failed', undefined, details));
    perServer.set(users, f);
  }
  return f;
}

/** Failed sign-ins in 10 minutes (all addresses) from which the admins get a notice (2.32, E). */
export const LOGIN_FAIL_NOTIFY = 20;

/** Window per address: the first failure is logged at once, the rest of the minute as one entry. */
export const LOGIN_FAIL_WINDOW_MS = 60_000;
/** Addresses with an own entry per window; beyond that a wave from many addresses is one entry (`ip: '*'`). */
const LOGIN_FAIL_ADDRESSES = 100;
/** Distinct user names kept per entry. */
const LOGIN_FAIL_NAMES = 10;

type Bucket = { start: number; count: number; names: Set<string>; more: number };

/** A user name as tried: one line, no control characters, short (never a password: only the name field goes in). */
export function triedName(raw: unknown): string {
  // eslint-disable-next-line no-control-regex
  return String(raw ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').trim().toLowerCase().slice(0, 64);
}

/**
 * Failed sign-ins in the audit log without flooding it (2.25, E7): per address the first failure of a minute is an
 * entry of its own (`attempts: 1`); later ones of that minute are counted and written as one entry when the minute is
 * over (`attempts`, `usernames`, `seconds`). More than `LOGIN_FAIL_ADDRESSES` addresses in one window: the rest goes into
 * one bucket for all (`ip: '*'`, `addresses`). Passwords are never logged.
 */
export class LoginFailures {
  private buckets = new Map<string, Bucket>();
  private overflow: (Bucket & { addresses: Set<string> }) | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private write: (details: Record<string, unknown>) => void,
    private now: () => number = Date.now,
  ) {}

  /** 2.32 (E): failures of the last 10 minutes (all addresses) and who hears of many. */
  private recent: number[] = [];
  many: ((n: number) => void) | null = null;

  record(ip: string, username: string) {
    const t = this.now();
    this.recent = this.recent.filter((x) => t - x < 10 * 60_000);
    if (this.recent.length < 10_000) this.recent.push(t);
    if (this.many && this.recent.length >= LOGIN_FAIL_NOTIFY) {
      try {
        this.many(this.recent.length);
      } catch {
        // a notice must not break the sign-in
      }
    }
    this.flush(t);
    const b = this.buckets.get(ip);
    if (b) {
      b.count++;
      if (b.names.size < LOGIN_FAIL_NAMES) b.names.add(username);
      else if (!b.names.has(username)) b.more++;
      return;
    }
    if (this.buckets.size >= LOGIN_FAIL_ADDRESSES) {
      const o = (this.overflow ??= { start: t, count: 0, names: new Set(), more: 0, addresses: new Set() });
      o.count++;
      if (o.addresses.size < 10_000) o.addresses.add(ip);
      if (o.names.size < LOGIN_FAIL_NAMES) o.names.add(username);
      else if (!o.names.has(username)) o.more++;
      return;
    }
    // The first of the window: at once (an admin sees it without waiting a minute).
    this.write({ ip, username, attempts: 1 });
    this.buckets.set(ip, { start: t, count: 0, names: new Set(), more: 0 });
    this.arm();
  }

  /** Writes the buckets whose minute is over (`all`: every bucket, e.g. at shutdown). */
  flush(t = this.now(), all = false) {
    for (const [ip, b] of this.buckets) {
      if (!all && t - b.start < LOGIN_FAIL_WINDOW_MS) continue;
      this.buckets.delete(ip);
      if (b.count) this.write({ ip, attempts: b.count, usernames: [...b.names], ...(b.more ? { moreUsernames: b.more } : {}), seconds: Math.round(Math.min(t - b.start, LOGIN_FAIL_WINDOW_MS) / 1000), summary: true });
    }
    const o = this.overflow;
    if (o && (all || t - o.start >= LOGIN_FAIL_WINDOW_MS)) {
      this.overflow = null;
      this.write({ ip: '*', addresses: o.addresses.size, attempts: o.count, usernames: [...o.names], ...(o.more ? { moreUsernames: o.more } : {}), seconds: Math.round(Math.min(t - o.start, LOGIN_FAIL_WINDOW_MS) / 1000), summary: true });
    }
    if (!this.buckets.size && !this.overflow && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private arm() {
    if (this.timer) return;
    this.timer = setInterval(() => this.flush(), LOGIN_FAIL_WINDOW_MS / 4);
    this.timer.unref?.();
  }

  close() {
    this.flush(this.now(), true);
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
