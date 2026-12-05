import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AiScheduleDTO, AiScheduleRunDTO, UserDTO } from '@vault/shared';
import { Scheduler, type SchedulerDeps } from '../src/services/ai/scheduler.js';
import { Client, createUser, setupAdmin, startServer, waitFor, type TestServer } from './helpers.js';

/**
 * 2.25 (P1-04): a scheduled run cut off by a restart gives back what it took – the note events (taken from `pending`)
 * or the due tasks (marked in `state.due`) – exactly once, so the next tick runs them again. A run that ends removes
 * its backlog (no second run). The restart is simulated: the run's answer ends without the run being finished (the
 * process "died"), then a new Scheduler on the same database starts.
 */

let server: TestServer;
let admin: Client;
let alice: Client;
let aliceUser: UserDTO;
let vault: string;
let sch: Scheduler;
const extra: Scheduler[] = [];

const runsOf = async (id: string): Promise<AiScheduleRunDTO[]> => (await alice.get(`/ai/schedules/${id}/runs`)).body.runs;
const create = async (body: Record<string, unknown>): Promise<AiScheduleDTO> => {
  const r = await alice.post('/ai/schedules', body);
  if (r.status !== 200) throw new Error(JSON.stringify(r.body));
  return r.body.schedule;
};
const stateOf = (id: string) => JSON.parse(server.services.db.get<{ state_json: string }>('SELECT state_json FROM ai_schedules WHERE id = ?', id)!.state_json) as { pending?: { items: { path: string; kind: string }[]; last: number; more?: number }; due?: Record<string, string> };
const backlog = (id: string) => server.services.db.all<{ run_id: string; kind: string }>('SELECT run_id, kind FROM ai_schedule_run_backlog WHERE schedule_id = ?', id);
const messages = (chatId: string) => server.services.ai.chat(aliceUser.id, chatId).messages;

/** The next tick's run dies with the server: its answer ends, the run is never finished (status stays 'running'). */
function dieInRun() {
  const spy = vi.spyOn(Scheduler.prototype as unknown as { follow: (...a: unknown[]) => Promise<void> }, 'follow').mockImplementationOnce(async (...a: unknown[]) => {
    const sent = a[4] as { stream: AsyncGenerator<unknown> };
    for await (const _ of sent.stream) void _;
  });
  return spy;
}

/** The server starts again: a new Scheduler on the same database (the old one stops hearing note events). */
function restart(): Scheduler {
  const old = sch as unknown as { deps: SchedulerDeps; offEvents: (() => void) | null; closed: boolean };
  old.offEvents?.();
  old.offEvents = null;
  old.closed = true;
  const fresh = new Scheduler(old.deps);
  fresh.start();
  fresh.stop(); // the tests drive the ticks
  extra.push(fresh);
  sch = fresh;
  return fresh;
}

const tickAt = async (ms: number) => {
  await sch.tick(ms);
  await sch.idle();
};

beforeAll(async () => {
  server = await startServer({ ai: { secretKey: null, mockProvider: true } });
  sch = server.services.scheduler;
  sch.stop();
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice', { capabilities: ['ai.use', 'vault.create'] });
  aliceUser = (await alice.get('/auth/me')).body.user;
  const mock = `${server.url}/api/v1/_test`;
  const conn = (await admin.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${mock}/llm` })).body.connection;
  const models = (await admin.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
  for (const m of models) await admin.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  await admin.put('/admin/ai/settings', { enabled: true, followUps: false, autoTitle: false, memory: false, rateLimitPerMinute: 600, automation: { maxRunsPerHour: 500 } });
  vault = (await alice.post('/vaults', { name: 'Notizen' })).body.vault.id;
  // The vault's first entry loads its tree (its note event comes before any task exists).
  await server.services.workspace.createEntry(vault, 'Start.md', 'file', 'x');
});
afterAll(async () => {
  for (const s of extra) s.close();
  await server.close();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await sch.idle();
  server.services.db.run('DELETE FROM ai_schedules');
});

describe('P1-04: a run cut off by a restart', () => {
  it('gives its note events back once; the next tick runs them (20 shown, the rest counted); events that came meanwhile stay', async () => {
    const s = await create({ name: 'Inbox', prompt: 'Sortiere', trigger: { kind: 'note', vaultId: vault, folder: 'Inbox', events: ['created', 'changed'], quietMinutes: 1 } });
    for (let i = 1; i <= 22; i++) await server.services.workspace.createEntry(vault, `Inbox/N${String(i).padStart(2, '0')}.md`, 'file', `Inhalt ${i}`);
    await waitFor(() => (stateOf(s.id).pending?.items.length ?? 0) >= 22, 5000, 'events');
    const spy = dieInRun();
    await tickAt(Date.now() + 2 * 60_000);
    expect(spy).toHaveBeenCalledTimes(1);
    const [cut] = await runsOf(s.id);
    expect(cut).toMatchObject({ status: 'running', trigger: { kind: 'note' } });
    expect((cut.trigger as { items: string[] }).items).toHaveLength(20);
    expect(backlog(s.id)).toEqual([{ run_id: cut.id, kind: 'note' }]);
    expect(stateOf(s.id).pending).toBeUndefined(); // taken by the run
    // A note changes while the run goes on: it waits for the next run (as before).
    server.services.workspace.noteEvents.emit({ vaultId: vault, path: 'Inbox/N05.md', kind: 'changed' });
    // (The file watcher may report a late change of another note as well – it waits likewise.)
    const waiting = stateOf(s.id).pending!;
    expect(waiting.items).toContainEqual({ path: 'Inbox/N05.md', kind: 'changed' });
    const lastBefore = waiting.last;

    restart();
    const [ended] = await runsOf(s.id);
    expect(ended).toMatchObject({ id: cut.id, status: 'error' });
    expect(ended.error).toBe(`Unterbrochen: Der Server wurde neu gestartet – ${22 - waiting.items.length} Notiz-Ereignisse werden im nächsten Lauf nachgeholt`);
    const p = stateOf(s.id).pending!;
    // The older events first; N05 only once (its newer event stands for it), the quiet time of the newer one counts.
    expect(p.items).toHaveLength(22);
    expect(p.items.filter((x) => x.path === 'Inbox/N05.md')).toEqual([{ path: 'Inbox/N05.md', kind: 'changed' }]);
    expect(new Set(p.items.map((x) => x.path)).size).toBe(22);
    expect(p.items.slice(-waiting.items.length)).toEqual(waiting.items);
    expect(p.last).toBe(lastBefore);
    expect(backlog(s.id)).toEqual([]);

    // Another restart gives nothing back a second time.
    restart();
    expect(stateOf(s.id).pending!.items).toHaveLength(22);
    expect(await runsOf(s.id)).toHaveLength(1);

    // The next tick after the quiet time: one run with them, which ends normally and leaves no backlog.
    await tickAt(Date.now() + 2 * 60_000);
    const runs = await runsOf(s.id);
    expect(runs).toHaveLength(2);
    expect(runs[0]).toMatchObject({ status: 'done', trigger: { kind: 'note' } });
    expect((runs[0].trigger as { items: string[] }).items).toHaveLength(20);
    expect(messages(runs[0].chatId!).find((m) => m.role === 'user')!.content).toContain('- … und 2 weitere');
    expect(backlog(s.id)).toEqual([]);
    expect(stateOf(s.id).pending).toBeUndefined();
    // Nothing waits any more, also after a further restart.
    restart();
    await tickAt(Date.now() + 10 * 60_000);
    expect(await runsOf(s.id)).toHaveLength(2);
    // 22 notes and two runs: ~3 s alone, over 5 s on a loaded machine (Gegenprüfung Welle 1, R3-EV03).
  }, 30_000);

  it('frees the due keys it marked once; the next tick reminds again, then never more', async () => {
    const day = new Date(Date.now() + 3 * 86400_000).toISOString().slice(0, 10);
    const s = await create({ name: 'Fällig', prompt: 'Erinnere mich', trigger: { kind: 'due', vaultId: vault, folder: 'Todo', time: '09:00', leadMinutes: 0, tz: 'UTC' } });
    await server.services.workspace.createEntry(vault, 'Todo/Liste.md', 'file', `- [ ] Steuer abgeben 📅 ${day}\n- [ ] Zahnarzt 📅 ${day}\n`);
    await waitFor(() => !!server.services.db.get("SELECT 1 FROM note_tasks WHERE vault_id = ? AND path = 'Todo/Liste.md'", vault), 5000, 'index');
    const at = Date.parse(`${day}T09:00:00Z`) + 1000;
    dieInRun();
    await tickAt(at);
    const [cut] = await runsOf(s.id);
    expect(cut.status).toBe('running');
    expect(Object.keys(stateOf(s.id).due ?? {})).toHaveLength(2);

    restart();
    const [ended] = await runsOf(s.id);
    expect(ended.error).toBe('Unterbrochen: Der Server wurde neu gestartet – 2 fällige Aufgaben werden im nächsten Lauf nachgeholt');
    expect(stateOf(s.id).due ?? {}).toEqual({});
    restart();
    expect(await runsOf(s.id)).toHaveLength(1);

    await tickAt(at + 60_000);
    const runs = await runsOf(s.id);
    expect(runs).toHaveLength(2);
    expect(runs[0]).toMatchObject({ status: 'done', trigger: { kind: 'due', task: 'Steuer abgeben', due: day } });
    expect(Object.keys(stateOf(s.id).due ?? {})).toHaveLength(2);
    await tickAt(at + 2 * 3600_000);
    expect(await runsOf(s.id)).toHaveLength(2);
  });

  it('a run that ended (also with an error) gives nothing back; a task switched off or with another trigger neither', async () => {
    const s = await create({ name: 'Normal', prompt: 'x', trigger: { kind: 'note', vaultId: vault, folder: 'Normal', events: ['created'], quietMinutes: 1 } });
    await server.services.workspace.createEntry(vault, 'Normal/a.md', 'file', 'a');
    await tickAt(Date.now() + 2 * 60_000);
    expect((await runsOf(s.id))[0].status).toBe('done');
    expect(backlog(s.id)).toEqual([]);
    restart();
    expect(stateOf(s.id).pending).toBeUndefined();
    expect((await runsOf(s.id))[0].status).toBe('done');

    // Cut off, but switched off before the restart: what waited for it goes (as when switching off).
    const off = await create({ name: 'Aus', prompt: 'x', trigger: { kind: 'note', vaultId: vault, folder: 'Aus', events: ['created'], quietMinutes: 1 } });
    await server.services.workspace.createEntry(vault, 'Aus/a.md', 'file', 'a');
    dieInRun();
    await tickAt(Date.now() + 2 * 60_000);
    server.services.db.run('UPDATE ai_schedules SET enabled = 0 WHERE id = ?', off.id);
    // Cut off, then another vault as trigger: nothing goes back either.
    const other = (await alice.post('/vaults', { name: 'Anderer' })).body.vault.id as string;
    const moved = await create({ name: 'Umgezogen', prompt: 'x', trigger: { kind: 'note', vaultId: vault, folder: 'Um', events: ['created'], quietMinutes: 1 } });
    await server.services.workspace.createEntry(vault, 'Um/a.md', 'file', 'a');
    dieInRun();
    await tickAt(Date.now() + 2 * 60_000);
    server.services.db.run('UPDATE ai_schedules SET trigger_json = ? WHERE id = ?', JSON.stringify({ kind: 'note', vaultId: other, folder: 'Um', tag: '', events: ['created'], quietMinutes: 1 }), moved.id);
    restart();
    for (const id of [off.id, moved.id]) {
      const [r] = await runsOf(id);
      expect(r.error).toBe('Unterbrochen: Der Server wurde neu gestartet');
      expect(stateOf(id).pending).toBeUndefined();
      expect(backlog(id)).toEqual([]);
    }
  });

  it('the shutdown gives back as well (close), and the start after it finds nothing more', async () => {
    const s = await create({ name: 'Ende', prompt: 'x', trigger: { kind: 'note', vaultId: vault, folder: 'Ende', events: ['created'], quietMinutes: 1 } });
    await server.services.workspace.createEntry(vault, 'Ende/a.md', 'file', 'a');
    dieInRun();
    await tickAt(Date.now() + 2 * 60_000);
    const doomed = sch;
    // A scheduler that shuts down marks its runs and gives back (it is the one that will not hear events any more).
    (doomed as unknown as { recoverInterrupted: (r: string) => void }).recoverInterrupted('Unterbrochen: Der Server wurde beendet');
    const [r] = await runsOf(s.id);
    expect(r.error).toBe('Unterbrochen: Der Server wurde beendet – ein Notiz-Ereignis wird im nächsten Lauf nachgeholt');
    expect(stateOf(s.id).pending!.items).toEqual([{ path: 'Ende/a.md', kind: 'created' }]);
    restart();
    expect(stateOf(s.id).pending!.items).toHaveLength(1);
    await tickAt(Date.now() + 2 * 60_000);
    expect((await runsOf(s.id)).map((x) => x.status)).toEqual(['done', 'error']);
  });
});
