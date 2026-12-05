// Notifications (2.32, Paket E): stored per user, pushed live over `GET /events` to every open tab of every user (not
// only with Ask AI – unlike `/ai/events`). A notice carries keys with parameters, names and a link, never contents.
import { randomUUID } from 'node:crypto';
import {
  NOTIFY_LIMITS,
  notifyWants,
  type NotificationDTO,
  type NotificationKind,
  type NotifyText,
  type UserLiveEvent,
} from '@vault/shared';
import { now, type Database } from '../db.js';
import type { UserService } from './users.js';

/** Where the bus writes one connection's frames (the HTTP response; a fake in tests). */
export interface UserEventSink {
  write(chunk: string): boolean;
  end(): void;
  buffered(): number;
}

interface Conn {
  id: number;
  userId: string;
  sessionId: string;
  sink: UserEventSink;
  opened: number;
  closed: boolean;
  /** The tab's own id (N-14) and the chat it shows in front. */
  tab: string | null;
  viewing: string | null;
}

const frame = (ev: UserLiveEvent) => `event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`;

/** The live channel of all users (2.32): one stream per tab; slow streams that never drain are closed. */
export class UserEvents {
  private conns = new Map<number, Conn>();
  private byUser = new Map<string, Set<Conn>>();
  private nextId = 1;
  private beat: NodeJS.Timeout | null = null;
  /** Whether a stream may stay open (checked on every heartbeat): the user is active, the session too. */
  allowed: (userId: string, sessionId: string) => boolean = () => true;
  readonly stats = { sent: 0, refused: 0, closedSlow: 0 };

  constructor(private o: { perUser: number; total: number; heartbeatMs: number; maxBuffered: number } = { perUser: NOTIFY_LIMITS.connectionsPerUser, total: NOTIFY_LIMITS.connectionsTotal, heartbeatMs: NOTIFY_LIMITS.heartbeatMs, maxBuffered: 256 * 1024 }) {}

  get connections() {
    return this.conns.size;
  }

  connect(userId: string, sessionId: string, sink: UserEventSink, tab: string | null = null): { close: () => void } | null {
    if (this.conns.size >= this.o.total) {
      this.stats.refused++;
      return null;
    }
    const mine = this.byUser.get(userId) ?? new Set<Conn>();
    while (mine.size >= this.o.perUser) this.drop([...mine].sort((a, b) => a.opened - b.opened || a.id - b.id)[0]);
    // A tab that connects again replaces its old stream (its view starts empty until it says again).
    for (const old of [...mine]) if (tab && old.tab === tab) this.drop(old);
    const c: Conn = { id: this.nextId++, userId, sessionId, sink, opened: Date.now(), closed: false, tab, viewing: null };
    this.conns.set(c.id, c);
    mine.add(c);
    this.byUser.set(userId, mine);
    this.write(c, `retry: 5000\n\n` + frame({ type: 'hello', stamp: Date.now().toString(36) }));
    if (!this.beat) {
      this.beat = setInterval(() => this.heartbeat(), this.o.heartbeatMs);
      this.beat.unref();
    }
    return { close: () => this.remove(c) };
  }

  private remove(c: Conn) {
    if (c.closed) return;
    c.closed = true;
    this.conns.delete(c.id);
    const mine = this.byUser.get(c.userId);
    mine?.delete(c);
    if (mine && !mine.size) this.byUser.delete(c.userId);
    if (!this.conns.size && this.beat) {
      clearInterval(this.beat);
      this.beat = null;
    }
  }

  private drop(c: Conn) {
    this.remove(c);
    try {
      c.sink.end();
    } catch {
      // gone already
    }
  }

  private write(c: Conn, chunk: string) {
    if (c.closed) return;
    // A stream that does not drain: closed (the client reconnects and reloads the list).
    if (c.sink.buffered() > this.o.maxBuffered) {
      this.stats.closedSlow++;
      return this.drop(c);
    }
    try {
      c.sink.write(chunk);
      this.stats.sent++;
    } catch {
      this.drop(c);
    }
  }

  heartbeat() {
    for (const c of [...this.conns.values()]) {
      let ok = false;
      try {
        ok = this.allowed(c.userId, c.sessionId);
      } catch {
        ok = false;
      }
      if (!ok) this.drop(c);
      else this.write(c, ': ping\n\n');
    }
  }

  /** What a tab of this user shows in front (N-14); false when the tab has no open stream. */
  setViewing(userId: string, tab: string, chatId: string | null): boolean {
    const c = [...(this.byUser.get(userId) ?? [])].find((x) => x.tab === tab);
    if (!c) return false;
    c.viewing = chatId;
    return true;
  }

  /** Whether an open tab of the user shows this chat in front right now. */
  viewing(userId: string, chatId: string): boolean {
    return [...(this.byUser.get(userId) ?? [])].some((c) => !c.closed && c.viewing === chatId);
  }

  send(userId: string, ev: UserLiveEvent) {
    const chunk = frame(ev);
    for (const c of [...(this.byUser.get(userId) ?? [])]) this.write(c, chunk);
  }

  /** Signed out, session revoked, user disabled: their streams close at once. */
  endSession(sessionId: string) {
    for (const c of [...this.conns.values()]) if (c.sessionId === sessionId) this.drop(c);
  }

  endUser(userId: string, exceptSession?: string) {
    for (const c of [...(this.byUser.get(userId) ?? [])]) if (c.sessionId !== exceptSession) this.drop(c);
  }

  close() {
    for (const c of [...this.conns.values()]) this.drop(c);
  }
}

interface Row {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string | null;
  params_json: string;
  link: string | null;
  created_at: string;
  read_at: string | null;
}

const dto = (r: Row): NotificationDTO => {
  let params: Record<string, string | number> = {};
  try {
    params = JSON.parse(r.params_json) ?? {};
  } catch {
    params = {};
  }
  return { id: r.id, kind: r.kind, title: r.title, body: r.body, params, link: r.link, createdAt: r.created_at, readAt: r.read_at };
};

export interface NotifyInput {
  title: NotifyText;
  body?: NotifyText | null;
  params?: Record<string, string | number>;
  link?: string | null;
  /** Once per user and key (the streak once a day, a quota once a day …). */
  dedupe?: string;
}

/** The notifications of all users: stored, read, pruned – and sent live. */
export class Notifications {
  readonly events = new UserEvents();
  private pruneTimer: NodeJS.Timeout | null = null;

  constructor(private d: { db: Database; users: Pick<UserService, 'userSettings' | 'get'>; log?: (msg: string, err?: unknown) => void }) {}

  /** Starts the daily pruning (30 days, at most 300 per user). */
  start() {
    this.prune();
    this.pruneTimer = setInterval(() => this.prune(), 6 * 3600_000);
    this.pruneTimer.unref();
  }

  stop() {
    if (this.pruneTimer) clearInterval(this.pruneTimer);
    this.events.close();
  }

  /**
   * Notifies a user. Stored when the user keeps this kind in the list; sent live in any case (the popup follows the
   * user's settings, `popup` says it). Never throws: a notice must not break what caused it.
   */
  notify(userId: string, kind: NotificationKind, input: NotifyInput): NotificationDTO | null {
    try {
      const user = this.d.users.get(userId);
      if (!user || user.disabled) return null;
      const wants = notifyWants(this.d.users.userSettings(userId).notifications, kind);
      if (!wants.list && !wants.popup) return null;
      if (input.dedupe && this.d.db.get('SELECT 1 FROM notifications WHERE user_id = ? AND dedupe_key = ?', userId, input.dedupe)) return null;
      const row: Row = {
        id: randomUUID(),
        kind,
        title: input.title,
        body: input.body ?? null,
        params_json: JSON.stringify(input.params ?? {}),
        link: input.link ?? null,
        created_at: now(),
        read_at: wants.list ? null : now(),
      };
      this.d.db.run(
        'INSERT INTO notifications (id, user_id, kind, title, body, params_json, link, dedupe_key, created_at, read_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        row.id,
        userId,
        // Not kept in the list: marked hidden (and read) so the dedupe still holds; list() never shows it.
        wants.list ? row.kind : `${row.kind}:hidden`,
        row.title,
        row.body,
        row.params_json,
        row.link,
        input.dedupe ?? null,
        row.created_at,
        row.read_at,
      );
      const n = dto(row);
      this.events.send(userId, { type: 'notification', notification: n, popup: wants.popup, stored: wants.list });
      return n;
    } catch (e) {
      this.d.log?.('notification failed', e);
      return null;
    }
  }

  /** Several users (a share with a group, all admins). */
  notifyMany(userIds: Iterable<string>, kind: NotificationKind, input: NotifyInput | ((userId: string) => NotifyInput)) {
    for (const u of new Set(userIds)) this.notify(u, kind, typeof input === 'function' ? input(u) : input);
  }

  /** The newest first; `before` = createdAt of the last one shown (paging). */
  list(userId: string, before?: string): { notifications: NotificationDTO[]; unread: number; more: boolean } {
    const rows = this.d.db.all<Row>(
      `SELECT * FROM notifications WHERE user_id = ? AND kind NOT LIKE '%:hidden' ${before ? 'AND created_at < ?' : ''} ORDER BY created_at DESC, id DESC LIMIT ?`,
      userId,
      ...(before ? [before] : []),
      NOTIFY_LIMITS.page + 1,
    );
    return { notifications: rows.slice(0, NOTIFY_LIMITS.page).map(dto), unread: this.unread(userId), more: rows.length > NOTIFY_LIMITS.page };
  }

  unread(userId: string): number {
    return this.d.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL AND kind NOT LIKE '%:hidden'", userId)?.n ?? 0;
  }

  markRead(userId: string, ids: string[] | 'all') {
    const t = now();
    if (ids === 'all') this.d.db.run('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL', t, userId);
    else this.d.db.transaction(() => ids.forEach((id) => this.d.db.run('UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ? AND read_at IS NULL', t, id, userId)));
    this.events.send(userId, { type: 'notifications.read', ids });
  }

  delete(userId: string, ids: string[]) {
    this.d.db.transaction(() => ids.forEach((id) => this.d.db.run('DELETE FROM notifications WHERE id = ? AND user_id = ?', id, userId)));
    this.events.send(userId, { type: 'notifications.deleted', ids });
  }

  /** Deletes a user's notifications of a kind with this link (a chat's "fertig", N-14/N-16); returns how many. */
  deleteByLink(userId: string, kind: NotificationKind, link: string): number {
    const ids = this.d.db.all<{ id: string }>('SELECT id FROM notifications WHERE user_id = ? AND kind = ? AND link = ?', userId, kind, link).map((r) => r.id);
    if (ids.length) this.delete(userId, ids);
    return ids.length;
  }

  /** Older than 30 days, and beyond the newest 300 of a user, go. */
  prune() {
    try {
      const cut = new Date(Date.now() - NOTIFY_LIMITS.keepDays * 86_400_000).toISOString();
      this.d.db.run('DELETE FROM notifications WHERE created_at < ?', cut);
      for (const u of this.d.db.all<{ user_id: string }>('SELECT user_id FROM notifications GROUP BY user_id HAVING COUNT(*) > ?', NOTIFY_LIMITS.perUser))
        this.d.db.run('DELETE FROM notifications WHERE user_id = ? AND id NOT IN (SELECT id FROM notifications WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?)', u.user_id, u.user_id, NOTIFY_LIMITS.perUser);
    } catch (e) {
      this.d.log?.('notification prune failed', e);
    }
  }
}
