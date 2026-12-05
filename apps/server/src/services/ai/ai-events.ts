// Live channel of Ask AI (2.25, D1): an in-process bus that tells a user's open tabs and devices (and, with package B,
// readers of shared chats and folders) that something changed. Events carry ids and a stamp, never content: a client
// loads what it shows through the usual routes and their rights checks.
import { AI_EVENTS_LIMITS, type AiLiveEvent } from '@vault/shared';
import type { Database } from '../../db.js';

/** Where an event stream writes to (the hijacked HTTP response; a fake in tests). */
export interface AiEventSink {
  /** False: the socket's buffer is full (the bytes are kept, more should wait for `drain`). */
  write(chunk: string): boolean;
  end(): void;
  /** Bytes waiting to go out. */
  buffered(): number;
  onDrain(fn: () => void): void;
}

/**
 * Who hears of a chat or folder, and whether someone may still read it. Today: the owner only. Package B (shared
 * folders and chats) replaces these with owner + readers; `canReadChat`/`canReadFolder` are checked again when an
 * event goes out, so a revoked share hears nothing more.
 */
export interface AiEventAccess {
  recipientsForChat(chatId: string): string[];
  recipientsForFolder(folderId: string): string[];
  canReadChat(userId: string, chatId: string): boolean;
  canReadFolder(userId: string, folderId: string): boolean;
}

export interface AiEventOptions {
  perUser: number;
  total: number;
  heartbeatMs: number;
  throttleMs: number;
  /** A connection with more than this waiting is "slow": its events are dropped and it gets `resync` once it drains. */
  maxBuffered: number;
  /** A connection still congested after this many heartbeats is closed (the client reconnects and resyncs). */
  congestedBeats: number;
}

interface Conn {
  id: number;
  userId: string;
  sessionId: string;
  sink: AiEventSink;
  opened: number;
  /** Events were dropped: waiting for `drain` to send `resync`. */
  lost: boolean;
  lostBeats: number;
  closed: boolean;
}

interface Pending {
  last: number;
  timer: NodeJS.Timeout | null;
  meta: boolean;
}

/** The owner-only access of 2.25 Welle 1 (package B swaps it for owner + shares). */
export function ownerAccess(db: Database): AiEventAccess {
  const owner = (table: 'ai_chats' | 'ai_folders', id: string) => db.get<{ user_id: string }>(`SELECT user_id FROM ${table} WHERE id = ?`, id)?.user_id ?? null;
  return {
    recipientsForChat: (chatId) => {
      const o = owner('ai_chats', chatId);
      return o ? [o] : [];
    },
    recipientsForFolder: (folderId) => {
      const o = owner('ai_folders', folderId);
      return o ? [o] : [];
    },
    canReadChat: (userId, chatId) => owner('ai_chats', chatId) === userId,
    canReadFolder: (userId, folderId) => owner('ai_folders', folderId) === userId,
  };
}

const frame = (ev: AiLiveEvent) => `event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`;

export class AiEvents {
  readonly o: AiEventOptions;
  /** Replaced by package B (shares); see `AiEventAccess`. */
  access: AiEventAccess;
  /** Whether a connection may stay open: the user exists, is enabled, may use Ask AI and the session is active. */
  allowed: (userId: string, sessionId: string) => boolean = () => true;
  private conns = new Map<number, Conn>();
  private byUser = new Map<string, Set<Conn>>();
  private pending = new Map<string, Pending>();
  private seq = 0;
  private nextId = 1;
  private beat: NodeJS.Timeout | null = null;
  /** Counters for tests and measurements. */
  readonly stats = { sent: 0, dropped: 0, resyncs: 0, refused: 0, closedSlow: 0 };

  constructor(db: Database, o: Partial<AiEventOptions> = {}) {
    this.o = { perUser: AI_EVENTS_LIMITS.perUser, total: AI_EVENTS_LIMITS.total, heartbeatMs: AI_EVENTS_LIMITS.heartbeatMs, throttleMs: AI_EVENTS_LIMITS.throttleMs, maxBuffered: 64 * 1024, congestedBeats: 2, ...o };
    this.access = ownerAccess(db);
  }

  get connections(): number {
    return this.conns.size;
  }

  connectionsOf(userId: string): number {
    return this.byUser.get(userId)?.size ?? 0;
  }

  private stamp(): string {
    return `${Date.now().toString(36)}.${(++this.seq).toString(36)}`;
  }

  /**
   * Opens a stream for a user's session. Null when the server is full (the route answers 503). A user's 9th
   * connection closes their oldest (a tab left open somewhere; each tab holds one).
   */
  connect(userId: string, sessionId: string, sink: AiEventSink): { close: () => void } | null {
    if (this.conns.size >= this.o.total) {
      this.stats.refused++;
      return null;
    }
    const mine = this.byUser.get(userId) ?? new Set<Conn>();
    while (mine.size >= this.o.perUser) {
      const oldest = [...mine].sort((a, b) => a.opened - b.opened || a.id - b.id)[0];
      this.drop(oldest);
    }
    const c: Conn = { id: this.nextId++, userId, sessionId, sink, opened: Date.now(), lost: false, lostBeats: 0, closed: false };
    this.conns.set(c.id, c);
    mine.add(c);
    this.byUser.set(userId, mine);
    this.write(c, `retry: ${AI_EVENTS_LIMITS.retryMs}\n\n` + frame({ type: 'hello', stamp: this.stamp() }));
    if (!this.beat) {
      this.beat = setInterval(() => this.heartbeat(), this.o.heartbeatMs);
      this.beat.unref();
    }
    return { close: () => this.remove(c) };
  }

  /** The connection went away (client closed): forgotten, nothing written. */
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

  /** Closes a connection from the server's side. */
  private drop(c: Conn) {
    this.remove(c);
    try {
      c.sink.end();
    } catch {
      // gone already
    }
  }

  /** Writes unless the connection is slow: then the event is dropped and `resync` follows once it drained. */
  private write(c: Conn, chunk: string): boolean {
    if (c.closed) return false;
    if (c.lost || c.sink.buffered() > this.o.maxBuffered) {
      this.stats.dropped++;
      this.congested(c);
      return false;
    }
    let ok: boolean;
    try {
      ok = c.sink.write(chunk);
    } catch {
      this.drop(c);
      return false;
    }
    this.stats.sent++;
    if (!ok) this.congested(c);
    return true;
  }

  private congested(c: Conn) {
    if (c.lost) return;
    c.lost = true;
    c.lostBeats = 0;
    c.sink.onDrain(() => {
      if (c.closed || !c.lost) return;
      c.lost = false;
      this.stats.resyncs++;
      this.write(c, frame({ type: 'resync', stamp: this.stamp() }));
    });
  }

  /** Keeps quiet streams open, closes those whose user or session lost the right, and slow ones that never drain. */
  heartbeat() {
    const verdict = new Map<string, boolean>();
    for (const c of [...this.conns.values()]) {
      const key = `${c.userId}\n${c.sessionId}`;
      let ok = verdict.get(key);
      if (ok === undefined) {
        try {
          ok = this.allowed(c.userId, c.sessionId);
        } catch {
          ok = false;
        }
        verdict.set(key, ok);
      }
      if (!ok) {
        this.drop(c);
        continue;
      }
      if (c.lost) {
        if (++c.lostBeats >= this.o.congestedBeats) {
          this.stats.closedSlow++;
          this.drop(c);
        }
        continue;
      }
      this.write(c, ': ping\n\n');
    }
    // Throttle entries of chats that went quiet.
    const old = Date.now() - this.o.throttleMs;
    for (const [id, p] of this.pending) if (!p.timer && p.last < old) this.pending.delete(id);
  }

  /** Sends an event to the open connections of these users (each once, whatever the list holds). */
  private deliver(ev: AiLiveEvent, users: Iterable<string>) {
    const chunk = frame(ev);
    for (const u of new Set(users)) for (const c of [...(this.byUser.get(u) ?? [])]) this.write(c, chunk);
  }

  /** Users with an open connection among `users` (cheap: nobody listening costs no rights check). */
  private listening(users: string[]): string[] {
    return users.filter((u) => this.byUser.has(u));
  }

  /**
   * A chat changed. Coalesced per chat: at most one event per `throttleMs` (an answer streaming), the last one always
   * goes out. `flush` (an answer ended): at once. `meta`: the list's view of it changed (title, place, order).
   */
  chatChanged(chatId: string, o: { meta?: boolean; flush?: boolean } = {}) {
    if (!this.conns.size) return;
    const t = Date.now();
    const p = this.pending.get(chatId);
    if (p?.timer) {
      p.meta ||= !!o.meta;
      if (!o.flush) return;
      clearTimeout(p.timer);
      p.timer = null;
    } else if (p && t - p.last < this.o.throttleMs && !o.flush) {
      p.meta = !!o.meta;
      p.timer = setTimeout(() => this.sendChanged(chatId), p.last + this.o.throttleMs - t);
      p.timer.unref?.();
      return;
    }
    const meta = !!o.meta || !!p?.meta;
    this.pending.set(chatId, { last: t, timer: null, meta: false });
    this.emitChanged(chatId, meta);
  }

  private sendChanged(chatId: string) {
    const p = this.pending.get(chatId);
    if (!p) return;
    const meta = p.meta;
    p.timer = null;
    p.meta = false;
    p.last = Date.now();
    this.emitChanged(chatId, meta);
  }

  private emitChanged(chatId: string, meta: boolean) {
    this.forChat(chatId, { type: 'chat.changed', chatId, stamp: this.stamp(), ...(meta ? { meta: true } : {}) });
  }

  /** An event about a chat: to whoever may read it now (rights checked at sending). */
  private forChat(chatId: string, ev: AiLiveEvent) {
    if (!this.conns.size) return;
    const to = this.listening(this.access.recipientsForChat(chatId)).filter((u) => this.access.canReadChat(u, chatId));
    if (to.length) this.deliver(ev, to);
  }

  chatCreated(chatId: string | undefined, userId?: string) {
    if (!this.conns.size) return;
    if (chatId) this.forChat(chatId, { type: 'chat.created', chatId, stamp: this.stamp() });
    else if (userId) this.deliver({ type: 'chat.created', stamp: this.stamp() }, [userId]);
  }

  /** A chat is gone: its readers are known only before the delete, so they are passed in (no read check left). */
  chatDeleted(chatId: string, recipients: string[]) {
    const p = this.pending.get(chatId);
    if (p?.timer) clearTimeout(p.timer);
    this.pending.delete(chatId);
    if (!this.conns.size) return;
    this.deliver({ type: 'chat.deleted', chatId, stamp: this.stamp() }, this.listening(recipients));
  }

  /** Folders of a user changed; with an id, its readers hear of it too (package B). */
  folderChanged(folderId: string | undefined, userId?: string) {
    if (!this.conns.size) return;
    const to = new Set<string>(userId ? [userId] : []);
    if (folderId) for (const u of this.listening(this.access.recipientsForFolder(folderId))) if (this.access.canReadFolder(u, folderId)) to.add(u);
    if (to.size) this.deliver({ type: 'folder.changed', ...(folderId ? { folderId } : {}), stamp: this.stamp() }, to);
  }

  goal(chatId: string) {
    this.forChat(chatId, { type: 'goal', chatId, stamp: this.stamp() });
  }

  queue(chatId: string) {
    this.forChat(chatId, { type: 'queue', chatId, stamp: this.stamp() });
  }

  scheduleChanged(userId: string, scheduleId?: string) {
    if (!this.byUser.has(userId)) return;
    this.deliver({ type: 'schedule.changed', ...(scheduleId ? { scheduleId } : {}), stamp: this.stamp() }, [userId]);
  }

  /**
   * Sharing changed (package B). `users`: everyone whose view changed – also those who lost access (they get no
   * content, only the hint to load their lists again, where the chat is gone then).
   */
  shareChanged(users: string[], ids: { chatId?: string; folderId?: string } = {}) {
    if (!this.conns.size) return;
    this.deliver({ type: 'share.changed', ...ids, stamp: this.stamp() }, this.listening(users));
  }

  /** A login session ended (logout, revoked, expired): its streams close. */
  endSession(sessionId: string) {
    for (const c of [...this.conns.values()]) if (c.sessionId === sessionId) this.drop(c);
  }

  /** Disabled, deleted, new password, signed out everywhere: all streams of the user close (but `exceptSessionId`). */
  endUser(userId: string, exceptSessionId?: string) {
    for (const c of [...(this.byUser.get(userId) ?? [])]) if (c.sessionId !== exceptSessionId) this.drop(c);
  }

  /** The user's rights changed: streams close unless the user may still use Ask AI. */
  recheckUser(userId: string) {
    for (const c of [...(this.byUser.get(userId) ?? [])]) {
      let ok = false;
      try {
        ok = this.allowed(c.userId, c.sessionId);
      } catch {
        ok = false;
      }
      if (!ok) this.drop(c);
    }
  }

  /** Server shutdown (or Ask AI switched off): every stream closes. */
  closeAll() {
    for (const c of [...this.conns.values()]) this.drop(c);
    for (const p of this.pending.values()) if (p.timer) clearTimeout(p.timer);
    this.pending.clear();
  }
}
