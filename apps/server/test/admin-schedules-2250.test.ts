import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { AdminScheduleDTO, AiScheduleDTO, UserDTO } from '@vault/shared';
import type { Scheduler } from '../src/services/ai/scheduler.js';
import { Client, createUser, setupAdmin, startServer, waitFor, type TestServer } from './helpers.js';

/**
 * 2.25 (E7, P1-11): Administration → Protokoll → Geplante Aufgaben – every user's tasks with state and last run, the
 * run history without contents (chat only for the owner), pause by the admin (the owner cannot lift it), resume, stop
 * a run going on; every step an audit entry; admins only.
 */

let server: TestServer;
let admin: Client;
let alice: Client;
let bob: Client;
let aliceUser: UserDTO;
let sch: Scheduler;
const H = 3600_000;

const create = async (body: Record<string, unknown>, c = alice): Promise<AiScheduleDTO> => {
  const r = await c.post('/ai/schedules', body);
  if (r.status !== 200) throw new Error(JSON.stringify(r.body));
  return r.body.schedule;
};
const interval = (name: string, prompt: string, c = alice) => create({ name, prompt, trigger: { kind: 'time', repeat: 'interval', everyMinutes: 60 } }, c);
const tickAt = async (ms: number) => {
  await sch.tick(ms);
  await sch.idle();
};
const overview = async (q = ''): Promise<{ schedules: AdminScheduleDTO[]; counts: Record<string, number> }> => (await admin.get(`/admin/ai/schedules${q}`)).body;
const lastAudit = async (action: string) => (await admin.get(`/admin/audit?q=${encodeURIComponent(action)}&limit=1`)).body.entries[0];

beforeAll(async () => {
  server = await startServer({ ai: { secretKey: null, mockProvider: true } });
  sch = server.services.scheduler;
  sch.stop();
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice', { capabilities: ['ai.use', 'vault.create'] });
  bob = await createUser(admin, server, 'bob', { capabilities: ['ai.use', 'vault.create'] });
  aliceUser = (await alice.get('/auth/me')).body.user;
  const mock = `${server.url}/api/v1/_test`;
  const conn = (await admin.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${mock}/llm` })).body.connection;
  const models = (await admin.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
  for (const m of models) await admin.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  await admin.put('/admin/ai/settings', { enabled: true, followUps: false, autoTitle: false, memory: false, rateLimitPerMinute: 600 });
});
afterAll(() => server.close());
afterEach(async () => {
  await sch.idle();
  server.services.db.run('DELETE FROM ai_schedules');
});

describe('overview', () => {
  it('lists every user’s tasks with owner, trigger, scope, last run and status; filter and search on the server', async () => {
    const a = await interval('Morgenbericht', 'GEHEIM-A Fasse zusammen');
    const b = await interval('Bobs Liste', 'GEHEIM-B', bob);
    await alice.patch(`/ai/schedules/${a.id}`, { enabled: false });
    await tickAt(Date.now() + 2 * H);
    const all = await overview();
    expect(all.counts).toMatchObject({ all: 2, active: 1, paused: 1, problems: 0 });
    const row = all.schedules.find((s) => s.id === b.id)!;
    expect(row).toMatchObject({ name: 'Bobs Liste', owner: { username: 'bob' }, status: 'active', trigger: { kind: 'time', repeat: 'interval' }, scope: { kind: 'all' }, adminPaused: null, running: null });
    expect(row.lastRun).toMatchObject({ status: 'done', error: null });
    // No prompt in the overview.
    expect(JSON.stringify(all)).not.toContain('GEHEIM');
    expect((await overview('?filter=paused')).schedules.map((s) => s.id)).toEqual([a.id]);
    expect((await overview('?q=bob')).schedules.map((s) => s.id)).toEqual([b.id]);
    expect((await overview('?q=Morgen')).schedules.map((s) => s.id)).toEqual([a.id]);
    // LIKE wildcards are text.
    expect((await overview('?q=%25')).schedules).toEqual([]);
  });

  it('problems: an error run and a run that needs the owner', async () => {
    const s = await interval('Fehler', 'x');
    const t = await interval('Braucht', `ruf note_write json<<<{"vault":"Nix","path":"a.md","content":"x"}>>>`);
    server.services.db.run("INSERT INTO ai_schedule_runs (id, schedule_id, user_id, status, error, started_at, finished_at) VALUES ('r-err', ?, ?, 'error', 'Modell nicht erreichbar', ?, ?)", s.id, aliceUser.id, new Date().toISOString(), new Date().toISOString());
    server.services.db.run("INSERT INTO ai_schedule_runs (id, schedule_id, user_id, status, needs_attention, started_at, finished_at) VALUES ('r-att', ?, ?, 'attention', 1, ?, ?)", t.id, aliceUser.id, new Date().toISOString(), new Date().toISOString());
    const res = await overview('?filter=problems');
    expect(res.schedules.map((x) => [x.name, x.status]).sort()).toEqual([
      ['Braucht', 'attention'],
      ['Fehler', 'error'],
    ]);
    expect(res.schedules.find((x) => x.id === s.id)!.lastRun!.error).toBe('Modell nicht erreichbar');
  });

  it('run history: 5 by default, up to 50, no chat of other users, the admin’s own task with its chat', async () => {
    const s = await interval('Verlauf', 'hallo');
    // Runs as the scheduler stores them (a real run takes about a second with the mock).
    const run = (id: string, task: string, user: string, i: number, chat: string | null = null) =>
      server.services.db.run(
        "INSERT INTO ai_schedule_runs (id, schedule_id, user_id, chat_id, trigger_info_json, status, started_at, finished_at) VALUES (?, ?, ?, ?, '{\"kind\":\"time\"}', 'done', ?, ?)",
        id, task, user, chat, new Date(Date.now() - (10 - i) * H).toISOString(), new Date(Date.now() - (10 - i) * H + 5000).toISOString(),
      );
    for (let i = 0; i < 7; i++) run(`v${i}`, s.id, aliceUser.id, i, 'chat-of-alice');
    const five = (await admin.get(`/admin/ai/schedules/${s.id}/runs`)).body;
    expect(five.runs).toHaveLength(5);
    expect(five.more).toBe(true);
    expect(five.runs[0]).toMatchObject({ id: 'v6', trigger: 'time', status: 'done', chatId: null });
    expect(Object.keys(five.runs[0]).sort()).toEqual(['chatId', 'error', 'finishedAt', 'id', 'needsAttention', 'startedAt', 'status', 'trigger']);
    const more = (await admin.get(`/admin/ai/schedules/${s.id}/runs?limit=500`)).body;
    expect(more.runs).toHaveLength(7);
    expect(more.more).toBe(false);
    expect((await admin.get(`/admin/ai/schedules/${s.id}/runs?limit=1`)).body.runs).toHaveLength(5);
    // The admin's own task: the chat link is there.
    const adminId = (await admin.get('/auth/me')).body.user.id;
    const own = await interval('Meine', 'hallo', admin);
    run('m1', own.id, adminId, 1, 'chat-of-admin');
    expect((await admin.get(`/admin/ai/schedules/${own.id}/runs`)).body.runs[0].chatId).toBe('chat-of-admin');
    expect((await admin.get('/admin/ai/schedules/nix/runs')).status).toBe(404);
  });
});

describe('pause by the admin', () => {
  it('pauses; the owner sees it and cannot switch it on or run it; the admin resumes; audit entries', async () => {
    const s = await interval('Pausierbar', 'hallo');
    expect((await admin.post(`/admin/ai/schedules/${s.id}/pause`)).body).toMatchObject({ ok: true, changed: true });
    expect((await admin.post(`/admin/ai/schedules/${s.id}/pause`)).body.changed).toBe(false);
    const seen = (await alice.get(`/ai/schedules/${s.id}`)).body.schedule as AiScheduleDTO;
    expect(seen.enabled).toBe(false);
    expect(seen.adminPaused?.at).toBeTruthy();
    expect(seen.nextRunAt).toBeNull();
    const on = await alice.patch(`/ai/schedules/${s.id}`, { enabled: true });
    expect(on.status).toBe(403);
    expect(on.body.error?.message ?? on.body.message ?? JSON.stringify(on.body)).toMatch(/vom Admin pausiert/);
    expect((await alice.post(`/ai/schedules/${s.id}/run`)).status).toBe(403);
    // Other edits stay possible.
    expect((await alice.patch(`/ai/schedules/${s.id}`, { name: 'Umbenannt' })).status).toBe(200);
    // The tick does not run it.
    await tickAt(Date.now() + 3 * H);
    expect((await alice.get(`/ai/schedules/${s.id}/runs`)).body.runs).toEqual([]);
    expect((await overview()).schedules[0]).toMatchObject({ status: 'admin-paused', adminPaused: { by: 'admin' } });
    expect(await lastAudit('ai.schedule.admin.pause')).toMatchObject({ action: 'ai.schedule.admin.pause', target: s.id, targetName: 'Umbenannt', area: 'schedules', details: { owner: 'alice' } });

    const res = (await admin.post(`/admin/ai/schedules/${s.id}/resume`)).body;
    expect(res).toMatchObject({ changed: true, enabled: true });
    const back = (await alice.get(`/ai/schedules/${s.id}`)).body.schedule as AiScheduleDTO;
    expect(back.enabled).toBe(true);
    expect(back.adminPaused).toBeNull();
    expect(Date.parse(back.nextRunAt!)).toBeGreaterThan(Date.now());
    expect(await lastAudit('ai.schedule.admin.resume')).toMatchObject({ details: { enabled: true } });
    // Now the owner may switch it off and on again.
    expect((await alice.patch(`/ai/schedules/${s.id}`, { enabled: false })).status).toBe(200);
    expect((await alice.patch(`/ai/schedules/${s.id}`, { enabled: true })).status).toBe(200);
  });

  it('a task the owner had switched off stays off after resume', async () => {
    const s = await interval('Aus', 'hallo');
    await alice.patch(`/ai/schedules/${s.id}`, { enabled: false });
    await admin.post(`/admin/ai/schedules/${s.id}/pause`);
    expect((await admin.post(`/admin/ai/schedules/${s.id}/resume`)).body).toMatchObject({ changed: true, enabled: false });
    expect(((await alice.get(`/ai/schedules/${s.id}`)).body.schedule as AiScheduleDTO).enabled).toBe(false);
  });

  it('the owner is told live (schedule.changed)', async () => {
    const s = await interval('Live', 'hallo');
    const spy = server.services.ai.events.scheduleChanged.bind(server.services.ai.events);
    const calls: [string, string | undefined][] = [];
    (server.services.ai.events as any).scheduleChanged = (u: string, id?: string) => (calls.push([u, id]), spy(u, id));
    try {
      await admin.post(`/admin/ai/schedules/${s.id}/pause`);
      await admin.post(`/admin/ai/schedules/${s.id}/resume`);
    } finally {
      (server.services.ai.events as any).scheduleChanged = spy;
    }
    expect(calls.filter(([u, id]) => u === aliceUser.id && id === s.id).length).toBeGreaterThanOrEqual(2);
  });
});

describe('stop', () => {
  it('stops the run going on („Vom Admin gestoppt“), pauses on request, audit; 404 without a run', async () => {
    const s = await interval('Langsam', 'langsam bitte, ganz langsam');
    expect((await admin.post(`/admin/ai/schedules/${s.id}/stop`, {})).status).toBe(404);
    const ticking = sch.tick(Date.now() + 2 * H);
    await waitFor(() => !!sch.liveRun(s.id), 5000, 'run going on');
    expect((await overview()).schedules.find((x) => x.id === s.id)!.status).toBe('running');
    const r = await admin.post(`/admin/ai/schedules/${s.id}/stop`, { pause: true });
    expect(r.body).toMatchObject({ ok: true, paused: true });
    await ticking;
    await sch.idle();
    const [run] = (await alice.get(`/ai/schedules/${s.id}/runs`)).body.runs;
    expect(run).toMatchObject({ status: 'error', error: 'Vom Admin gestoppt' });
    expect(((await alice.get(`/ai/schedules/${s.id}`)).body.schedule as AiScheduleDTO).adminPaused).toBeTruthy();
    expect(await lastAudit('ai.schedule.admin.stop')).toMatchObject({ target: s.id, details: { runId: run.id, pausedAfter: true, owner: 'alice' } });
  });
});

describe('rights', () => {
  it('admins only: 403 for everyone else, also for the owner', async () => {
    const s = await interval('Recht', 'hallo');
    for (const [m, u] of [
      ['get', '/admin/ai/schedules'],
      ['get', `/admin/ai/schedules/${s.id}/runs`],
      ['post', `/admin/ai/schedules/${s.id}/pause`],
      ['post', `/admin/ai/schedules/${s.id}/resume`],
      ['post', `/admin/ai/schedules/${s.id}/stop`],
      ['get', '/admin/audit'],
      ['get', '/admin/audit.csv'],
      ['get', '/admin/audit/users'],
      ['get', '/admin/audit/retention'],
    ] as const) {
      expect((await (alice as any)[m](u)).status, `${m} ${u}`).toBe(403);
      expect((await (bob as any)[m](u)).status, `${m} ${u}`).toBe(403);
      expect((await (new Client(server.url) as any)[m](u)).status, `${m} ${u}`).toBe(401);
    }
  });
});
