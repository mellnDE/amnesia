import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { AiScheduleDTO, AiScheduleRunDTO, UserDTO } from '@vault/shared';
import type { Scheduler } from '../src/services/ai/scheduler.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/**
 * 2.26 (T3): a scheduled task with more than one round works like /goal – the task is the goal of the run's chat, the
 * model plans rounds and notes its progress, a checker looks after every round. Before, a fixed "Mach mit der Aufgabe
 * weiter" went out as long as the model used tools.
 */

let server: TestServer;
let admin: Client;
let alice: Client;
let aliceUser: UserDTO;
let sch: Scheduler;

const H = 3600_000;
const runsOf = async (id: string): Promise<AiScheduleRunDTO[]> => (await alice.get(`/ai/schedules/${id}/runs`)).body.runs;
const create = async (body: Record<string, unknown>): Promise<AiScheduleDTO> => {
  const r = await alice.post('/ai/schedules', body);
  if (r.status !== 200) throw new Error(JSON.stringify(r.body));
  return r.body.schedule;
};
const interval = (name: string, prompt: string, extra: Record<string, unknown> = {}) => create({ name, prompt, trigger: { kind: 'time', repeat: 'interval', everyMinutes: 60 }, ...extra });
const runOnce = async (s: AiScheduleDTO) => {
  await sch.tick(Date.now() + 2 * H);
  await sch.idle();
  const [run] = await runsOf(s.id);
  return run;
};
const messages = (chatId: string) => server.services.ai.chat(aliceUser.id, chatId).messages;
const goalOf = async (chatId: string) => server.services.runner.goal(aliceUser.id, chatId);

beforeAll(async () => {
  server = await startServer({ ai: { secretKey: null, mockProvider: true } });
  sch = server.services.scheduler;
  sch.stop();
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice', { capabilities: ['ai.use', 'vault.create'] });
  aliceUser = (await alice.get('/auth/me')).body.user;
  const conn = (await admin.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${server.url}/api/v1/_test/llm` })).body.connection;
  const models = (await admin.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
  for (const m of models) await admin.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  await admin.put('/admin/ai/settings', { enabled: true, followUps: false, autoTitle: false, memory: false, rateLimitPerMinute: 600 });
  await alice.post('/vaults', { name: 'Notizen' });
});
afterAll(() => server.close());
afterEach(async () => {
  await sch.idle();
  server.services.db.run('DELETE FROM ai_schedules');
});

describe('scheduled runs as goals (T3)', () => {
  it('plans, notes its progress and ends when the checker confirms – the chat keeps the goal with plan and checks', async () => {
    const s = await interval('Plan', 'Räum die Notizen auf ziel-plan pruef-ab-runde-2', { maxTurns: 4 });
    const run = await runOnce(s);
    expect(run).toMatchObject({ status: 'done', needsAttention: false, error: null });
    const users = messages(run.chatId!).filter((m) => m.role === 'user');
    expect(users).toHaveLength(2);
    // Round 2 works on the second item of the plan the model made in round 1.
    expect(users[1].extra.auto).toMatchObject({ kind: 'schedule', turn: 2, max: 4, focus: 'Notiz schreiben' });
    expect(users[1].content).toMatch(/Fokus dieser Runde: Notiz schreiben/);
    const goal = (await goalOf(run.chatId!))!;
    expect(goal).toMatchObject({ status: 'done', turnsUsed: 2, maxTurns: 4 });
    expect(goal.plan!.map((x: { focus: string }) => x.focus).slice(0, 2)).toEqual(['Bestand aufnehmen', 'Notiz schreiben']);
    expect(goal.checks!.map((c: { reached: boolean }) => c.reached)).toEqual([false, true]);
    expect(goal.progress?.done).toEqual(['Schritt 2 erledigt']);
  });

  it('the model reporting it cannot go on without the user: the run needs the user, with the reason', async () => {
    const s = await interval('Blockiert', 'Bestell neue Filter ziel-blockiert', { maxTurns: 3 });
    const run = await runOnce(s);
    expect(run).toMatchObject({ status: 'attention', needsAttention: true });
    expect(run.error).toMatch(/Brauche Zugang/);
    expect(messages(run.chatId!).filter((m) => m.role === 'user')).toHaveLength(1);
    expect((await goalOf(run.chatId!))?.status).toBe('blocked');
  });

  it('rounds used up without the checker confirming: the run needs the user and says why; the goal ends as "budget"', async () => {
    const s = await interval('Endlos', 'Mach weiter', { maxTurns: 2 });
    const run = await runOnce(s);
    expect(run).toMatchObject({ status: 'attention', needsAttention: true });
    expect(run.error).toMatch(/^Nach 2 Runden laut Prüfung noch nicht erledigt: Noch nicht fertig \(Mock-Prüfung\)/);
    expect(messages(run.chatId!).filter((m) => m.role === 'user')).toHaveLength(2);
    expect((await goalOf(run.chatId!))?.status).toBe('budget');
  });

  it('rounds without progress pause it early (no tool call, no note)', async () => {
    const s = await interval('Leer', 'Nichts tun ziel-leer', { maxTurns: 5 });
    const run = await runOnce(s);
    expect(run.status).toBe('attention');
    expect(run.error).toMatch(/^Kein Fortschritt: 2 Runden in Folge/);
    expect(messages(run.chatId!).filter((m) => m.role === 'user')).toHaveLength(2);
    expect((await goalOf(run.chatId!))?.status).toBe('paused');
  });

  it('one round: no goal, as before (one answer, done)', async () => {
    const s = await interval('Einmal', 'Fasse zusammen', { maxTurns: 1 });
    const run = await runOnce(s);
    expect(run.status).toBe('done');
    expect(messages(run.chatId!).filter((m) => m.role === 'user')).toHaveLength(1);
    expect(await goalOf(run.chatId!)).toBeNull();
  });

  it('goals switched off by the admin: the rounds go on the old way', async () => {
    await admin.put('/admin/ai/settings', { automation: { goals: false } });
    try {
      const s = await interval('Alt', `ruf vault_list json<<<{"vault":"Notizen"}>>>`, { maxTurns: 3 });
      const run = await runOnce(s);
      expect(run.status).toBe('done');
      const users = messages(run.chatId!).filter((m) => m.role === 'user');
      expect(users[1]?.content).toMatch(/^Mach mit der Aufgabe weiter/);
    } finally {
      await admin.put('/admin/ai/settings', { automation: { goals: true } });
    }
  });

  it('the chat runner does not drive the goal after the run: a reused chat stays quiet', async () => {
    const s = await interval('Ruhe', 'Mach weiter', { maxTurns: 2, target: 'same' });
    const run = await runOnce(s);
    await new Promise((r) => setTimeout(r, 500));
    expect(messages(run.chatId!).filter((m) => m.role === 'user')).toHaveLength(2);
  });
});
