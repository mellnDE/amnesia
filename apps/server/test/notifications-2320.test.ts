import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NOTIFY_TEXTS, notifyWants, NOTIFICATION_SETTINGS_DEFAULTS, type NotificationDTO, type UserLiveEvent } from '@vault/shared';
import { UserEvents } from '../src/services/notifications.js';
import { LoginFailures, loginFailuresOf } from '../src/services/audit-log.js';
import { localDay, localHour } from '../src/services/course-learn.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/** 2.32 Paket E: notifications – store, settings per kind, the live channel /events, the triggers. */

let server: TestServer;
let admin: Client;
let alice: Client;
let aliceId: string;
let bob: Client;

const list = async (c: Client) => (await c.get('/notifications')).body as { notifications: NotificationDTO[]; unread: number; more: boolean };

/** Reads frames of /events until `until` says enough (or the time is up). */
async function listen(c: Client, until: (evs: UserLiveEvent[]) => boolean, action: () => Promise<unknown>, ms = 4000): Promise<UserLiveEvent[]> {
  const ctl = new AbortController();
  const res = await fetch(`${server.url}/api/v1/events`, { headers: { Authorization: `Bearer ${c.token}` }, signal: ctl.signal });
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toContain('text/event-stream');
  const reader = res.body!.getReader();
  const evs: UserLiveEvent[] = [];
  let buf = '';
  const dec = new TextDecoder();
  const deadline = Date.now() + ms;
  let acted = false;
  try {
    while (Date.now() < deadline) {
      const r = await Promise.race([reader.read(), new Promise<null>((res) => setTimeout(() => res(null), 200))]);
      if (r && r.done) break;
      if (r && r.value) {
        buf += dec.decode(r.value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const data = block.split('\n').find((l) => l.startsWith('data: '));
          if (data) evs.push(JSON.parse(data.slice(6)));
        }
      }
      if (!acted && evs.some((e) => e.type === 'hello')) {
        acted = true;
        await action();
      }
      if (acted && until(evs)) break;
    }
  } finally {
    ctl.abort();
  }
  return evs;
}

beforeAll(async () => {
  server = await startServer({ ai: { secretKey: null, mockProvider: true } });
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice', { capabilities: ['ai.use'] });
  bob = await createUser(admin, server, 'bob', { capabilities: ['ai.use', 'vault.create', 'vault.share'] });
  aliceId = (await alice.get('/auth/me')).body.user.id;
});
afterAll(() => server.close());

describe('settings (shared)', () => {
  it('kinds default on; "nur wichtige" keeps only important popups; "aus" none; a kind off leaves the list', () => {
    const d = NOTIFICATION_SETTINGS_DEFAULTS;
    expect(notifyWants(d, 'chat.done')).toEqual({ list: true, popup: true });
    expect(notifyWants(d, 'share')).toEqual({ list: true, popup: false });
    expect(notifyWants({ ...d, popups: 'important' }, 'chat.done').popup).toBe(false);
    expect(notifyWants({ ...d, popups: 'important' }, 'schedule.failed').popup).toBe(true);
    expect(notifyWants({ ...d, popups: 'off' }, 'admin').popup).toBe(false);
    expect(notifyWants({ ...d, kinds: { streak: { list: false } } }, 'streak')).toEqual({ list: false, popup: true });
  });

  it('time zones: the day and the hour follow the zone; an unknown zone falls back', () => {
    const t = new Date('2026-11-27T23:30:00Z');
    expect(localDay(t, 'Europe/Berlin')).toBe('2026-11-28');
    expect(localDay(t, 'America/New_York')).toBe('2026-11-27');
    expect(localHour(t, 'Europe/Berlin')).toBe(0);
    expect(localHour(t, 'America/New_York')).toBe(18);
    expect(localDay(t, 'Mars/Olympus')).toBe(localDay(t));
  });
});

describe('store and routes', () => {
  it('stores, lists newest first, marks read (ids and all), deletes – only the own ones', async () => {
    const n = server.services.notify;
    const a = n.notify(aliceId, 'chat.done', { title: NOTIFY_TEXTS.chatDone, params: { name: 'Eins' }, link: '#/ai/x' })!;
    const b = n.notify(aliceId, 'chat.done', { title: NOTIFY_TEXTS.chatDone, params: { name: 'Zwei' }, link: '#/ai/y' })!;
    let l = await list(alice);
    expect(l.unread).toBeGreaterThanOrEqual(2);
    expect(l.notifications.map((x) => x.id).slice(0, 2).sort()).toEqual([a.id, b.id].sort());
    expect(l.notifications[0].title).toBe(NOTIFY_TEXTS.chatDone);
    // Bob neither sees nor changes Alice's.
    expect((await list(bob)).notifications.some((x) => x.id === a.id)).toBe(false);
    await bob.post('/notifications/read', { ids: [a.id] });
    await bob.del(`/notifications/${a.id}`);
    l = await list(alice);
    expect(l.notifications.find((x) => x.id === a.id)?.readAt).toBeNull();
    // Read by id, then all; delete.
    expect((await alice.post('/notifications/read', { ids: [a.id] })).status).toBe(200);
    expect((await list(alice)).notifications.find((x) => x.id === a.id)?.readAt).not.toBeNull();
    expect((await alice.post('/notifications/read', { all: true })).body.unread).toBe(0);
    await alice.del(`/notifications/${b.id}`);
    expect((await list(alice)).notifications.some((x) => x.id === b.id)).toBe(false);
    // Wrong bodies are refused.
    expect((await alice.post('/notifications/read', { ids: [] })).status).toBe(400);
    expect((await alice.post('/notifications/read', { all: false })).status).toBe(400);
    expect((await new Client(server.url).get('/notifications')).status).toBe(401);
  });

  it('dedupe: the same key once; a kind off for the list is not listed (but still deduped)', async () => {
    const n = server.services.notify;
    expect(n.notify(aliceId, 'quota', { title: NOTIFY_TEXTS.quotaFiles, dedupe: 'q:test' })).not.toBeNull();
    expect(n.notify(aliceId, 'quota', { title: NOTIFY_TEXTS.quotaFiles, dedupe: 'q:test' })).toBeNull();
    server.services.users.updateUserSettings(aliceId, { notifications: { kinds: { streak: { list: false } } } });
    expect(n.notify(aliceId, 'streak', { title: NOTIFY_TEXTS.streak, dedupe: 's:test' })).not.toBeNull();
    expect((await list(alice)).notifications.some((x) => x.kind === 'streak')).toBe(false);
    expect(n.notify(aliceId, 'streak', { title: NOTIFY_TEXTS.streak, dedupe: 's:test' })).toBeNull();
    // Both off: nothing at all.
    server.services.users.updateUserSettings(aliceId, { notifications: { kinds: { streak: { list: false, popup: false } } } });
    expect(n.notify(aliceId, 'streak', { title: NOTIFY_TEXTS.streak })).toBeNull();
    server.services.users.updateUserSettings(aliceId, { notifications: { kinds: {} } });
  });

  it('prune keeps at most 300 per user and nothing older than 30 days', () => {
    const { db, notify } = server.services;
    const old = new Date(Date.now() - 31 * 86_400_000).toISOString();
    db.run("INSERT INTO notifications (id, user_id, kind, title, body, params_json, link, dedupe_key, created_at, read_at) VALUES ('old-2320', ?, 'chat.done', 't', NULL, '{}', NULL, NULL, ?, NULL)", aliceId, old);
    for (let i = 0; i < 310; i++) notify.notify(aliceId, 'chat.done', { title: NOTIFY_TEXTS.chatDone, params: { name: `n${i}` } });
    notify.prune();
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ?', aliceId)!.n).toBe(300);
    expect(db.get("SELECT 1 FROM notifications WHERE id = 'old-2320'")).toBeUndefined();
    db.run('DELETE FROM notifications WHERE user_id = ?', aliceId);
  });
});

describe('live channel /events', () => {
  it('hello, then a notification and the read state – only to its user', async () => {
    const evs = await listen(
      alice,
      (e) => e.some((x) => x.type === 'notifications.read'),
      async () => {
        server.services.notify.notify(aliceId, 'chat.done', { title: NOTIFY_TEXTS.chatDone, params: { name: 'Live' } });
        server.services.notify.notify((await bob.get('/auth/me')).body.user.id, 'chat.done', { title: NOTIFY_TEXTS.chatDone, params: { name: 'Bob' } });
        await alice.post('/notifications/read', { all: true });
      },
    );
    expect(evs[0].type).toBe('hello');
    const got = evs.filter((e) => e.type === 'notification') as Extract<UserLiveEvent, { type: 'notification' }>[];
    expect(got.map((e) => e.notification.params.name)).toEqual(['Live']);
    expect(got[0].popup).toBe(true);
    expect(evs.some((e) => e.type === 'notifications.read')).toBe(true);
  });

  it('without sign-in: 401; signing out closes the stream', async () => {
    expect((await new Client(server.url).get('/events')).status).toBe(401);
    const carol = await createUser(admin, server, 'carol2320');
    const res = await fetch(`${server.url}/api/v1/events`, { headers: { Authorization: `Bearer ${carol.token}` } });
    const reader = res.body!.getReader();
    await reader.read();
    await carol.post('/auth/logout');
    const end = await Promise.race([
      (async () => {
        for (;;) if ((await reader.read()).done) return 'closed';
      })(),
      new Promise((r) => setTimeout(() => r('open'), 3000)),
    ]);
    expect(end).toBe('closed');
  });

  it('bus: at most n per user (the oldest goes), slow streams are closed, heartbeat drops revoked sessions', () => {
    const bus = new UserEvents({ perUser: 2, total: 3, heartbeatMs: 60_000, maxBuffered: 10 });
    const sink = () => {
      const s = { out: [] as string[], ended: false, buf: 0, write: (c: string) => (s.out.push(c), true), end: () => void (s.ended = true), buffered: () => s.buf };
      return s;
    };
    const a1 = sink();
    const a2 = sink();
    const a3 = sink();
    bus.connect('a', 's1', a1);
    bus.connect('a', 's1', a2);
    bus.connect('a', 's1', a3);
    expect(a1.ended).toBe(true);
    expect(bus.connections).toBe(2);
    bus.connect('b', 's2', sink());
    expect(bus.connect('c', 's3', sink())).toBeNull();
    a2.buf = 100;
    bus.send('a', { type: 'resync', stamp: 'x' });
    expect(a2.ended).toBe(true);
    bus.allowed = (_u, s) => s !== 's1';
    bus.heartbeat();
    expect(a3.ended).toBe(true);
    bus.close();
    expect(bus.connections).toBe(0);
  });
});

describe('triggers', () => {
  it('vault member: the added user hears of it, not the one who added', async () => {
    const bobId = (await bob.get('/auth/me')).body.user.id;
    const v = (await bob.post('/vaults', { name: 'Team 2320' })).body.vault;
    expect((await bob.put(`/vaults/${v.id}/members/${aliceId}`, { role: 'editor' })).status).toBeLessThan(300);
    const mine = (await list(alice)).notifications.find((x) => x.kind === 'vault.member');
    expect(mine?.params.name).toBe('Team 2320');
    expect(mine?.link).toBe(`#/vault/${v.id}`);
    expect((await list(bob)).notifications.some((x) => x.kind === 'vault.member')).toBe(false);
    expect(bobId).toBeTruthy();
  });

  it('course done and badges (only with the game on), once each', () => {
    const { courseLearn, db } = server.services;
    db.run('DELETE FROM notifications WHERE user_id = ?', aliceId);
    db.run("INSERT INTO vaults (id, name, owner_id, created_at, updated_at) SELECT 'v-2320', 'Kurs 2320', id, '2026-01-01', '2026-01-01' FROM users WHERE id = ?", aliceId);
    courseLearn.award(aliceId, 'v-2320', 'lesson', 'a.md', 10);
    courseLearn.award(aliceId, 'v-2320', 'course', '', 50);
    const rows = db.all<{ title: string; params_json: string }>('SELECT title, params_json FROM notifications WHERE user_id = ? ORDER BY created_at', aliceId);
    expect(rows.map((r) => r.title)).toEqual(expect.arrayContaining([NOTIFY_TEXTS.badge, NOTIFY_TEXTS.courseDone]));
    expect(rows.filter((r) => r.title === NOTIFY_TEXTS.badge).map((r) => JSON.parse(r.params_json).badge)).toEqual(['first-lesson', 'first-course']);
    // Again: nothing new.
    courseLearn.award(aliceId, 'v-2320', 'course', '', 50);
    expect(db.all('SELECT 1 FROM notifications WHERE user_id = ?', aliceId).length).toBe(rows.length);
    // Game off: no badge, the course still.
    server.services.users.updateUserSettings(aliceId, { appearance: { courseGame: false } });
    for (let i = 0; i < 12; i++) courseLearn.award(aliceId, 'v-2320', 'quiz', `q${i}`, 10);
    expect(db.all("SELECT 1 FROM notifications WHERE user_id = ? AND title = ? AND params_json LIKE '%xp-100%'", aliceId, NOTIFY_TEXTS.badge).length).toBe(0);
    server.services.users.updateUserSettings(aliceId, { appearance: { courseGame: true } });
  });

  it('streak: active yesterday, not today, from 19 o\'clock in the user\'s zone – once a day', () => {
    const { courseLearn, db } = server.services;
    db.run('DELETE FROM course_xp WHERE user_id = ?', aliceId);
    db.run('DELETE FROM notifications WHERE user_id = ?', aliceId);
    // A zone where it is evening now: UTC offset so the local hour is ≥ 19.
    const h = new Date().getUTCHours();
    const zone = ['Etc/GMT-14', 'Etc/GMT-12', 'Etc/GMT-10', 'Etc/GMT-8', 'Etc/GMT-6', 'Etc/GMT-4', 'Etc/GMT-2', 'Etc/GMT', 'Etc/GMT+2', 'Etc/GMT+4', 'Etc/GMT+6', 'Etc/GMT+8', 'Etc/GMT+10', 'Etc/GMT+12'].find((z) => localHour(new Date(), z) >= 19 && localHour(new Date(), z) <= 23)!;
    expect(zone, `UTC hour ${h}`).toBeTruthy();
    server.services.users.updateUserSettings(aliceId, { locale: { timeZone: zone } });
    const today = courseLearn.today(aliceId);
    const d = new Date(`${today}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 1);
    const yesterday = d.toISOString().slice(0, 10);
    db.run("INSERT INTO course_xp (user_id, vault_id, kind, ref, xp, day, at) VALUES (?, 'v-2320', 'lesson', 'y.md', 10, ?, ?)", aliceId, yesterday, new Date().toISOString());
    expect(courseLearn.streakAtRisk(aliceId)).toBe(1);
    server.services.checkStreaks!();
    server.services.checkStreaks!();
    const rows = db.all<{ title: string }>("SELECT title FROM notifications WHERE user_id = ? AND kind = 'streak'", aliceId);
    expect(rows.map((r) => r.title)).toEqual([NOTIFY_TEXTS.streak]);
    // Learned today: no risk.
    courseLearn.award(aliceId, 'v-2320', 'lesson', 'heute.md', 10);
    expect(courseLearn.streakAtRisk(aliceId)).toBe(0);
    server.services.users.updateUserSettings(aliceId, { locale: { timeZone: 'auto' } });
  });

  it('quota: the library past 90 % gives one notice a day', async () => {
    const { db, ai } = server.services;
    expect((await admin.put('/admin/ai/settings', { files: { libraryMaxMb: 1 } })).status).toBe(200);
    db.run("INSERT INTO ai_files (id, user_id, chat_id, name, mime, size, kind, text_content, created_at) VALUES ('f-2320', ?, NULL, 'a.bin', 'application/octet-stream', ?, 'file', NULL, ?)", aliceId, 800_000, new Date().toISOString());
    db.run("INSERT INTO ai_library (file_id, origin, created_at) VALUES ('f-2320', 'upload', ?)", new Date().toISOString());
    ai.quotaUsed(aliceId, 'files');
    const count = () => db.all("SELECT 1 FROM notifications WHERE user_id = ? AND kind = 'quota' AND title = ?", aliceId, NOTIFY_TEXTS.quotaFiles).length;
    const before = count();
    db.run("UPDATE ai_files SET size = 1000000 WHERE id = 'f-2320'");
    ai.quotaUsed(aliceId, 'files');
    ai.quotaUsed(aliceId, 'files');
    expect(count()).toBe(before + 1);
    await admin.put('/admin/ai/settings', { files: { libraryMaxMb: 0 } });
  });

  it('many failed sign-ins: the admins hear of it once an hour', async () => {
    const f = new LoginFailures(() => undefined);
    let heard = 0;
    f.many = () => heard++;
    for (let i = 0; i < 25; i++) f.record('1.2.3.4', 'x');
    expect(heard).toBe(6);
    const adminId = (await admin.get('/auth/me')).body.user.id;
    // The route's rate limit stops a burst before 20; the server's own counter is the same one the route records into.
    const real = loginFailuresOf(server.services.users);
    for (let i = 0; i < 22; i++) real.record(`10.0.0.${i}`, 'niemand');
    const rows = server.services.db.all<{ title: string }>("SELECT title FROM notifications WHERE user_id = ? AND kind = 'admin'", adminId);
    expect(rows.filter((r) => r.title === NOTIFY_TEXTS.adminLogins).length).toBe(1);
  });
});
