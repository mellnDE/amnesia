import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AiChatDTO, EffectiveAccessDTO, UserDTO } from '@vault/shared';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/**
 * 2.25.1 (Paket C): models AND connections ("Endpunkte") restricted to users and groups. Effective = connection allowed
 * AND model allowed, for every way a model is used: model list, chat create/send/regenerate, chat model change, task
 * model (titles, search queries …), writing suggestions, scheduled tasks, live fallback, forks of shared chats, effective
 * rights with their origin, the group tab "KI" (grant, restrict, managers who are no admins).
 */

let srv: TestServer;
let admin: Client;
let alice: Client; // member of group "Team"
let bob: Client; // in no extra group
let groupId: string;
const ids: Record<string, string> = {};
/** Models by "<connection>/<model id>". */
const models: Record<string, string> = {};
const conns: Record<string, string> = {};

const db = () => srv.services.db;
const userOf = async (c: Client) => (await c.get('/auth/me')).body.user as UserDTO;
const configModels = async (c: Client) => ((await c.get('/ai/config')).body.models as { id: string }[]).map((m) => m.id);

/** Sends a question and waits for the answer (SSE); the status and the text. */
async function send(c: Client, chatId: string, body: Record<string, unknown>) {
  const res = await fetch(`${srv.url}/api/v1/ai/chats/${chatId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ parentId: null, content: 'Hallo', attachments: [], ...body }),
  });
  return { status: res.status, text: await res.text() };
}
const lastAnswer = async (c: Client, chatId: string) => ((await c.get(`/ai/chats/${chatId}`)).body.chat as AiChatDTO).messages.filter((m) => m.role === 'assistant').at(-1)!;

beforeAll(async () => {
  srv = await startServer({ ai: { secretKey: null, mockProvider: true } });
  admin = await setupAdmin(srv);
  alice = await createUser(admin, srv, 'alice', { capabilities: ['ai.use'] });
  bob = await createUser(admin, srv, 'bob', { capabilities: ['ai.use'] });
  ids.alice = (await userOf(alice)).id;
  ids.bob = (await userOf(bob)).id;
  ids.admin = (await userOf(admin)).id;
  groupId = (await admin.post('/admin/groups', { name: 'Team' })).body.group.id;
  expect((await admin.put(`/admin/groups/${groupId}/members/${ids.alice}`, {})).status).toBe(200);
  // Two connections to the mock LLM: "Lokal" and "Cloud", three models each.
  for (const name of ['Lokal', 'Cloud']) {
    const conn = (await admin.post('/admin/ai/connections', { name, type: 'openai', baseUrl: `${srv.url}/api/v1/_test/llm` })).body.connection;
    conns[name] = conn.id;
    for (const m of (await admin.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[]) {
      models[`${name}/${m.modelId}`] = m.id;
      await admin.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(name === 'Lokal' && m.modelId === 'mock-model' ? { isDefault: true } : {}) });
    }
  }
  await admin.put('/admin/ai/settings', { enabled: true, followUps: false, autoTitle: false, memory: false, rateLimitPerMinute: 600 });
});
afterAll(() => srv.close());

describe('connection access (Endpunkt)', () => {
  it('defaults to all; the DTO says so', async () => {
    const c = (await admin.get('/admin/ai')).body.connections.find((x: any) => x.id === conns.Cloud);
    expect(c).toMatchObject({ access: 'all', users: [], groups: [] });
    expect(await configModels(bob)).toContain(models['Cloud/mock-model']);
  });

  it('restricted to a group: members see and use its models, others do not (also admins without a grant)', async () => {
    const r = await admin.patch(`/admin/ai/connections/${conns.Cloud}`, { access: 'restricted', groups: [groupId] });
    expect(r.status).toBe(200);
    expect(r.body.connection).toMatchObject({ access: 'restricted', groups: [groupId], users: [], name: 'Cloud', enabled: true });
    const forAlice = await configModels(alice);
    const forBob = await configModels(bob);
    expect(forAlice).toContain(models['Cloud/mock-model']);
    expect(forBob).not.toContain(models['Cloud/mock-model']);
    expect(forBob).toContain(models['Lokal/mock-model']);
    // The same rule as at a model: an admin is not let in without a grant.
    expect(await configModels(admin)).not.toContain(models['Cloud/mock-model']);
  });

  it('a patch with only the access leaves the rest alone; unknown users/groups are dropped', async () => {
    const before = (await admin.get('/admin/ai')).body.connections.find((x: any) => x.id === conns.Cloud);
    const r = await admin.patch(`/admin/ai/connections/${conns.Cloud}`, { users: [ids.admin, 'gibt-es-nicht'], groups: [groupId, 'auch-nicht'] });
    expect(r.body.connection).toMatchObject({ name: before.name, baseUrl: before.baseUrl, access: 'restricted', users: [ids.admin], groups: [groupId] });
    expect(await configModels(admin)).toContain(models['Cloud/mock-model']);
    await admin.patch(`/admin/ai/connections/${conns.Cloud}`, { users: [] });
  });

  it('only admins (admin.settings) change it; the schema refuses other values', async () => {
    expect((await bob.patch(`/admin/ai/connections/${conns.Cloud}`, { access: 'all' })).status).toBe(403);
    expect((await admin.patch(`/admin/ai/connections/${conns.Cloud}`, { access: 'jeder' })).status).toBe(400);
  });

  it('model allowed but connection not → refused; connection allowed but model not → refused', async () => {
    // Model of the restricted connection, granted to bob personally: still not usable (the connection keeps him out).
    await admin.patch(`/admin/ai/models/${models['Cloud/mock-vision']}`, { access: 'restricted', users: [ids.bob] });
    expect(await configModels(bob)).not.toContain(models['Cloud/mock-vision']);
    // A restricted model of an open connection, granted to the group: alice yes, bob no.
    await admin.patch(`/admin/ai/models/${models['Lokal/mock-reasoner']}`, { access: 'restricted', groups: [groupId] });
    expect(await configModels(alice)).toContain(models['Lokal/mock-reasoner']);
    expect(await configModels(bob)).not.toContain(models['Lokal/mock-reasoner']);
    // Alice: connection through the group, model only for bob → no.
    expect(await configModels(alice)).not.toContain(models['Cloud/mock-vision']);
  });
});

describe('every way a model is used', () => {
  it('create, send, regenerate, change: 403 "model_unavailable" with a German text', async () => {
    const locked = models['Cloud/mock-model'];
    const created = await bob.post('/ai/chats', { modelId: locked });
    expect(created.status).toBe(403);
    expect(created.body).toMatchObject({ error: 'model_unavailable' });
    expect(JSON.stringify(created.body)).toContain('Dieses Modell steht dir nicht zur Verfügung');
    const chat = (await bob.post('/ai/chats', {})).body.chat as AiChatDTO;
    expect((await send(bob, chat.id, { modelId: locked })).status).toBe(403);
    expect((await bob.patch(`/ai/chats/${chat.id}`, { modelId: locked })).status).toBe(403);
    const ok = await send(bob, chat.id, {});
    expect(ok.status).toBe(200);
    const answer = await lastAnswer(bob, chat.id);
    expect(answer.modelId).toBe(models['Lokal/mock-model']);
    const regen = await fetch(`${srv.url}/api/v1/ai/messages/${answer.id}/regenerate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${bob.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ modelId: locked }),
    });
    expect(regen.status).toBe(403);
    expect(await regen.json()).toMatchObject({ error: 'model_unavailable' });
  });

  it('a chat whose model is withdrawn later: the next question goes to an allowed model (no leak, no error)', async () => {
    const allowed = models['Lokal/mock-vision'];
    const chat = (await bob.post('/ai/chats', { modelId: allowed })).body.chat as AiChatDTO;
    expect(chat.modelId).toBe(allowed);
    await admin.patch(`/admin/ai/models/${allowed}`, { access: 'restricted', groups: [groupId] });
    expect((await send(bob, chat.id, {})).status).toBe(200);
    expect((await lastAnswer(bob, chat.id)).modelId).toBe(models['Lokal/mock-model']);
    // Asking for the withdrawn model explicitly is refused.
    expect((await send(bob, chat.id, { modelId: allowed })).status).toBe(403);
    await admin.patch(`/admin/ai/models/${allowed}`, { access: 'all' });
  });

  it('defaults that point to a withdrawn model fall back: user default, admin default, image default', async () => {
    expect((await bob.patch("/auth/me/settings", { ai: { defaultModel: models["Cloud/mock-model"] } })).status).toBe(200);
    const cfg = (await bob.get('/ai/config')).body;
    expect(cfg.models.map((m: any) => m.id)).not.toContain(models['Cloud/mock-model']);
    expect(cfg.defaultModel).toBe(models['Lokal/mock-model']);
    // The admin's default restricted to the group: bob gets the first model he may use.
    await admin.patch(`/admin/ai/models/${models['Lokal/mock-model']}`, { access: 'restricted', groups: [groupId] });
    const cfg2 = (await bob.get('/ai/config')).body;
    expect(cfg2.defaultModel).toBe(cfg2.models[0].id);
    expect(cfg2.defaultModel).not.toBe(models['Lokal/mock-model']);
    await admin.patch(`/admin/ai/models/${models['Lokal/mock-model']}`, { access: 'all' });
  });

  it('task model (titles, search queries, "schnell"): only if the user may use it (S-194)', async () => {
    await admin.put('/admin/ai/settings', { titleModel: models['Cloud/mock-reasoner'] });
    const ai = srv.services.ai as any;
    const chatRow = ai.modelStore.usable(await userOf(bob), models['Lokal/mock-model'], 'chat');
    expect(ai.modelStore.taskModel(chatRow, await userOf(bob)).id).toBe(models['Lokal/mock-model']);
    const aliceRow = ai.modelStore.usable(await userOf(alice), models['Lokal/mock-model'], 'chat');
    expect(ai.modelStore.taskModel(aliceRow, await userOf(alice)).id).toBe(models['Cloud/mock-reasoner']);
    await admin.put('/admin/ai/settings', { titleModel: null });
  });

  it('writing suggestions: the admin model counts only for users who may use it; the picker says "some"', async () => {
    await admin.put('/admin/ai/settings', { ghostText: { enabled: true, modelId: models['Cloud/mock-model'] } });
    const ai = srv.services.ai as any;
    expect(ai.ghostModel(await userOf(bob))).toBeNull();
    expect(ai.ghostModel(await userOf(alice))?.id).toBe(models['Cloud/mock-model']);
    const choice = ai.ghostChoices().find((c: any) => c.id === models['Cloud/mock-model']);
    expect(choice.reach).toBe('some');
    expect(ai.ghostChoices().find((c: any) => c.id === models['Lokal/mock-model']).reach).toBe('all');
    await admin.put('/admin/ai/settings', { ghostText: { enabled: false, modelId: null } });
  });

  it('scheduled tasks: a withdrawn model cannot be chosen; a task whose model is withdrawn later does not run with it', async () => {
    srv.services.scheduler.stop();
    const body = { name: 'T', prompt: 'Hallo', trigger: { kind: 'time', repeat: 'interval', everyMinutes: 60 } };
    expect((await bob.post('/ai/schedules', { ...body, modelId: models['Cloud/mock-model'] })).status).toBe(404);
    const t = (await alice.post('/ai/schedules', { ...body, modelId: models['Cloud/mock-model'] })).body.schedule;
    expect(t.modelId).toBe(models['Cloud/mock-model']);
    await admin.del(`/admin/groups/${groupId}/members/${ids.alice}`);
    const run = await alice.post(`/ai/schedules/${t.id}/run`);
    await srv.services.scheduler.idle();
    const runs = (await alice.get(`/ai/schedules/${t.id}/runs`)).body.runs as { id: string; status: string; error?: string | null; chatId?: string | null }[];
    const r = runs.find((x) => x.id === run.body.run?.id) ?? runs[0];
    expect(r.status).toBe('error');
    // No answer of the withdrawn model anywhere.
    expect(db().get('SELECT 1 FROM ai_messages m JOIN ai_chats c ON c.id = m.chat_id WHERE c.user_id = ? AND m.model_id = ? AND m.role = ?', ids.alice, models['Cloud/mock-model'], 'assistant')).toBeUndefined();
    await admin.put(`/admin/groups/${groupId}/members/${ids.alice}`, {});
    await alice.del(`/ai/schedules/${t.id}`);
  });

  it('Prüfbericht 5-C: a task with a preset whose model is withdrawn fails without leaving an empty chat', async () => {
    srv.services.scheduler.stop();
    const preset = (await alice.post('/ai/presets', { name: 'Cloud-Preset', modelId: models['Cloud/mock-model'] })).body.preset;
    const t = (await alice.post('/ai/schedules', { name: 'Mit Preset 5C', prompt: 'Hallo', trigger: { kind: 'time', repeat: 'interval', everyMinutes: 60 }, presetId: preset.id })).body.schedule;
    const chatsBefore = db().get<{ n: number }>('SELECT COUNT(*) AS n FROM ai_chats WHERE user_id = ?', ids.alice)!.n;
    await admin.del(`/admin/groups/${groupId}/members/${ids.alice}`);
    try {
      const run = await alice.post(`/ai/schedules/${t.id}/run`);
      await srv.services.scheduler.idle();
      const runs = (await alice.get(`/ai/schedules/${t.id}/runs`)).body.runs as { id: string; status: string }[];
      expect((runs.find((x) => x.id === run.body.run?.id) ?? runs[0]).status).toBe('error');
      expect(db().get<{ n: number }>('SELECT COUNT(*) AS n FROM ai_chats WHERE user_id = ?', ids.alice)!.n).toBe(chatsBefore);
    } finally {
      await admin.put(`/admin/groups/${groupId}/members/${ids.alice}`, {});
      await alice.del(`/ai/schedules/${t.id}`);
      await alice.del(`/ai/presets/${preset.id}`);
    }
  });

  it('fork of a shared chat: the reader asks with an allowed model, never the owner’s restricted one', async () => {
    const chat = (await alice.post('/ai/chats', { modelId: models['Cloud/mock-model'] })).body.chat as AiChatDTO;
    expect((await send(alice, chat.id, {})).status).toBe(200);
    expect((await lastAnswer(alice, chat.id)).modelId).toBe(models['Cloud/mock-model']);
    expect((await alice.put(`/ai/chats/${chat.id}/shares`, { shares: [{ userId: ids.bob }] })).status).toBe(200);
    const fork = (await bob.post(`/ai/chats/${chat.id}/fork`, {})).body.chat as AiChatDTO;
    expect(fork.id).toBeTruthy();
    const leaf = (await bob.get(`/ai/chats/${fork.id}`)).body.chat.currentLeafId;
    expect((await send(bob, fork.id, { parentId: leaf })).status).toBe(200);
    expect((await lastAnswer(bob, fork.id)).modelId).not.toBe(models['Cloud/mock-model']);
  });
});

describe('effective rights and the group tab', () => {
  it('effective access lists each model with its origin', async () => {
    const a = (await admin.get(`/admin/users/${ids.alice}/access`)).body.access as EffectiveAccessDTO;
    const list = a.models.list!;
    const by = (id: string) => list.find((m) => m.id === id)!;
    expect(by(models['Lokal/mock-model'])).toMatchObject({ usable: true, source: 'all' });
    expect(by(models['Cloud/mock-model'])).toMatchObject({ usable: true, source: 'group', groups: ['Team'] });
    expect(by(models['Lokal/mock-reasoner'])).toMatchObject({ usable: true, source: 'group' });
    expect(by(models['Cloud/mock-vision'])).toMatchObject({ usable: false, blocked: 'model' });
    const b = (await admin.get(`/admin/users/${ids.bob}/access`)).body.access as EffectiveAccessDTO;
    const bl = (id: string) => b.models.list!.find((m) => m.id === id)!;
    expect(bl(models['Cloud/mock-vision'])).toMatchObject({ usable: false, blocked: 'connection' });
    expect(bl(models['Cloud/mock-model'])).toMatchObject({ usable: false, blocked: 'connection' });
    expect(b.models.usable).toBe(b.models.list!.filter((m) => m.usable).length);
    // The own account dialog shows the same.
    expect(((await bob.get('/auth/me/access')).body.access as EffectiveAccessDTO).models.list!.length).toBe(b.models.list!.length);
  });

  it('group tab: connections and models with grants; granting a connection lets members in', async () => {
    const other = (await admin.post('/admin/groups', { name: 'Gäste' })).body.group.id as string;
    await admin.put(`/admin/groups/${other}/members/${ids.bob}`, {});
    const p = (await admin.get(`/admin/groups/${other}/policy`)).body;
    expect(p.connections.find((c: any) => c.id === conns.Cloud)).toMatchObject({ access: 'restricted', granted: false, models: 3 });
    expect(p.connections.find((c: any) => c.id === conns.Lokal)).toMatchObject({ access: 'all' });
    expect(p.models.find((m: any) => m.id === models['Cloud/mock-model'])).toMatchObject({ connectionBlocked: true });
    const r = await admin.patch(`/admin/groups/${other}/policy`, { connections: [{ id: conns.Cloud, granted: true }] });
    expect(r.body.connections.find((c: any) => c.id === conns.Cloud).granted).toBe(true);
    expect(await configModels(bob)).toContain(models['Cloud/mock-model']);
    // "Einschränken" from the group tab: a model open to all becomes restricted with this group only.
    const r2 = await admin.patch(`/admin/groups/${other}/policy`, { models: [{ id: models['Lokal/mock-vision'], granted: true, restrict: true }] });
    expect(r2.body.models.find((m: any) => m.id === models['Lokal/mock-vision'])).toMatchObject({ access: 'restricted', granted: true });
    expect(await configModels(alice)).not.toContain(models['Lokal/mock-vision']);
    expect(await configModels(bob)).toContain(models['Lokal/mock-vision']);
    // The same for a connection open to all.
    await admin.patch(`/admin/groups/${other}/policy`, { connections: [{ id: conns.Lokal, granted: true, restrict: true }] });
    // Alice (Team: Cloud only) loses every model of "Lokal"; her default is one of Cloud now.
    const lokal = Object.entries(models).filter(([k]) => k.startsWith('Lokal/')).map(([, v]) => v);
    expect((await configModels(alice)).filter((id) => lokal.includes(id))).toEqual([]);
    expect((await alice.get('/ai/config')).body.defaultModel).toBe(models['Cloud/mock-model']);
    // Taking the grant back: bob loses Cloud again.
    await admin.patch(`/admin/groups/${other}/policy`, { connections: [{ id: conns.Cloud, granted: false }, { id: conns.Lokal, granted: false }] });
    expect(await configModels(bob)).toEqual([]);
    // Clean up: Lokal open again, the model too.
    await admin.patch(`/admin/ai/connections/${conns.Lokal}`, { access: 'all' });
    await admin.patch(`/admin/ai/models/${models['Lokal/mock-vision']}`, { access: 'all' });
    expect(await configModels(bob)).toContain(models['Lokal/mock-model']);
    await admin.del(`/admin/groups/${other}`);
  });

  it('group managers who are no admins change no connections or models of a group', async () => {
    const mgr = await createUser(admin, srv, 'mgr', { capabilities: ['ai.use', 'group.manage'] });
    expect((await mgr.patch(`/admin/groups/${groupId}/policy`, { connections: [{ id: conns.Cloud, granted: false }] })).status).toBe(403);
    expect((await mgr.patch(`/admin/groups/${groupId}/policy`, { models: [{ id: models['Lokal/mock-model'], granted: true, restrict: true }] })).status).toBe(403);
    const p = (await mgr.get(`/admin/groups/${groupId}/policy`)).body;
    expect(p.connections).toEqual([]);
    expect(p.models).toEqual([]);
  });

  it('deleting a connection removes its access rows (cascade)', async () => {
    const c = (await admin.post('/admin/ai/connections', { name: 'Weg', type: 'openai', baseUrl: `${srv.url}/api/v1/_test/llm` })).body.connection;
    await admin.patch(`/admin/ai/connections/${c.id}`, { access: 'restricted', users: [ids.bob], groups: [groupId] });
    expect(db().get('SELECT COUNT(*) AS n FROM ai_connection_groups WHERE connection_id = ?', c.id)!.n).toBe(1);
    await admin.del(`/admin/ai/connections/${c.id}`);
    for (const t of ['ai_connection_access', 'ai_connection_users', 'ai_connection_groups']) expect(db().get(`SELECT COUNT(*) AS n FROM ${t} WHERE connection_id = ?`, c.id)!.n).toBe(0);
  });
});

describe('Gegenprüfung C (CV-01 … CV-05)', () => {
  it('"Modelle abrufen" keeps the restrictions of the connection and its models', async () => {
    expect((await admin.post(`/admin/ai/connections/${conns.Cloud}/sync`)).status).toBe(200);
    const c = (await admin.get('/admin/ai')).body.connections.find((x: any) => x.id === conns.Cloud);
    expect(c).toMatchObject({ access: 'restricted', groups: [groupId] });
    expect(db().get<{ access: string }>('SELECT access FROM ai_models WHERE id = ?', models['Cloud/mock-vision'])!.access).toBe('restricted');
    expect(await configModels(bob)).not.toContain(models['Cloud/mock-model']);
  });

  it('CV-03: the check of a goal round whose model was withdrawn meanwhile uses an allowed model (no 403 each round)', async () => {
    const chat = (await alice.post('/ai/chats', { modelId: models['Cloud/mock-model'] })).body.chat as AiChatDTO;
    expect((await send(alice, chat.id, {})).status).toBe(200);
    const answer = await lastAnswer(alice, chat.id);
    expect(answer.modelId).toBe(models['Cloud/mock-model']);
    await admin.del(`/admin/groups/${groupId}/members/${ids.alice}`);
    try {
      const ai = srv.services.ai as any;
      const before = db().get<{ n: number }>("SELECT COUNT(*) AS n FROM ai_usage WHERE kind = 'goal' AND model_id = ?", models['Cloud/mock-model'])!.n;
      await expect(ai.goalCheck(await userOf(alice), answer.id, 'Prüfe.', 'Ziel erreicht?')).resolves.toEqual(expect.any(String));
      expect(db().get<{ n: number }>("SELECT COUNT(*) AS n FROM ai_usage WHERE kind = 'goal' AND model_id = ?", models['Cloud/mock-model'])!.n).toBe(before);
    } finally {
      await admin.put(`/admin/groups/${groupId}/members/${ids.alice}`, {});
    }
  });

  it('Prüfbericht 5-A: a goal set with a model withdrawn meanwhile goes on with the chat model when resumed', async () => {
    const chat = (await alice.post('/ai/chats', { modelId: models['Lokal/mock-model'] })).body.chat as AiChatDTO;
    const at = new Date().toISOString();
    db().run("INSERT INTO ai_chat_goals (chat_id, user_id, goal, status, turns_used, max_turns, summary, created_at, updated_at) VALUES (?, ?, 'Ein Ziel', 'paused', 0, 1, '', ?, ?)", chat.id, ids.alice, at, at);
    db().run('INSERT OR REPLACE INTO ai_chat_goal_options (chat_id, options_json) VALUES (?, ?)', chat.id, JSON.stringify({ modelId: models['Cloud/mock-model'] }));
    await admin.del(`/admin/groups/${groupId}/members/${ids.alice}`);
    try {
      expect((await alice.patch(`/ai/chats/${chat.id}/goal`, { status: 'active' })).status).toBe(200);
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline && !(await lastAnswer(alice, chat.id).catch(() => null))?.modelId) await new Promise((r) => setTimeout(r, 100));
      expect((await lastAnswer(alice, chat.id)).modelId).toBe(models['Lokal/mock-model']);
      expect(JSON.parse(db().get<{ options_json: string }>('SELECT options_json FROM ai_chat_goal_options WHERE chat_id = ?', chat.id)?.options_json ?? '{}').modelId).toBeUndefined();
    } finally {
      await admin.put(`/admin/groups/${groupId}/members/${ids.alice}`, {});
    }
  });

  it('Prüfbericht 5-D: a preset takes only a model the user may use; one stored before stays', async () => {
    expect((await bob.post('/ai/presets', { name: 'Gesperrt', modelId: models['Cloud/mock-model'] })).status).toBe(403);
    const ok = await bob.post('/ai/presets', { name: 'Offen', modelId: models['Lokal/mock-model'] });
    expect(ok.status).toBe(200);
    expect((await bob.patch(`/ai/presets/${ok.body.preset.id}`, { modelId: models['Cloud/mock-model'] })).status).toBe(403);
    expect((await bob.patch(`/ai/presets/${ok.body.preset.id}`, { name: 'Offen 2', modelId: models['Lokal/mock-model'] })).status).toBe(200);
    await bob.del(`/ai/presets/${ok.body.preset.id}`);
  });

  it('no model allowed at all: empty list, a question is refused, nothing falls back to a locked model', async () => {
    await admin.patch(`/admin/ai/connections/${conns.Lokal}`, { access: 'restricted', groups: [groupId] });
    try {
      const cfg = (await bob.get('/ai/config')).body;
      expect(cfg.models).toEqual([]);
      expect(cfg.defaultModel ?? null).toBeNull();
      const chat = (await bob.post('/ai/chats', {})).body.chat as AiChatDTO;
      const r = await send(bob, chat.id, {});
      expect(r.status).toBe(400);
      expect(r.text).toContain('Kein Modell verfügbar');
      expect(db().get("SELECT 1 FROM ai_messages WHERE chat_id = ? AND role = 'assistant'", chat.id)).toBeUndefined();
    } finally {
      await admin.patch(`/admin/ai/connections/${conns.Lokal}`, { access: 'all' });
    }
  });
});
