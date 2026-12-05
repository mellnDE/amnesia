import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { AiScheduleDTO, AiScheduleRunDTO, UserDTO } from '@vault/shared';
import type { Scheduler } from '../src/services/ai/scheduler.js';
import { scopeGate } from '../src/services/ai/schedule-scope.js';
import { Client, createUser, setupAdmin, startServer, waitFor, type TestServer } from './helpers.js';

/**
 * 2.24: scheduled tasks with a scope (all vaults / one vault / one folder / one note), tools, MCP servers and skills
 * per task (S-96), and the fixes of the review round 1 (P1-01 … P1-10).
 */

let server: TestServer;
let admin: Client;
let alice: Client;
let bob: Client;
let aliceUser: UserDTO;
let bobId: string;
let vault: string;
let privat: string;
let sch: Scheduler;

const H = 3600_000;
const OUT = ['DRAUSSEN-GEHEIM', 'PRIVAT-GEHEIM', 'NACHBAR-GEHEIM'];
const create = async (body: Record<string, unknown>, c = alice): Promise<AiScheduleDTO> => {
  const r = await c.post('/ai/schedules', body);
  if (r.status !== 200) throw new Error(JSON.stringify(r.body));
  return r.body.schedule;
};
const task = (prompt: string, extra: Record<string, unknown> = {}) => create({ name: 'Bereich', prompt, trigger: { kind: 'time', repeat: 'interval', everyMinutes: 60 }, ...extra });
const folderScope = () => ({ kind: 'folder', vaultId: vault, path: 'Ordner' });
/** Runs a task by hand and waits for its end. */
const run = async (id: string): Promise<AiScheduleRunDTO> => {
  const r = await alice.post(`/ai/schedules/${id}/run`);
  if (r.status !== 200) throw new Error(JSON.stringify(r.body));
  await sch.idle();
  return ((await alice.get(`/ai/schedules/${id}/runs`)).body.runs as AiScheduleRunDTO[]).find((x) => x.id === r.body.run.id)!;
};
const answerOf = (r: AiScheduleRunDTO) => server.services.ai.chat(aliceUser.id, r.chatId!).messages.filter((m) => m.role === 'assistant').map((m) => m.content).join('\n');
const lastRequest = async () => JSON.stringify((await new Client(server.url).get('/_test/llm/last')).body.last ?? {});
const allow = (id: string, keys: string[]) => server.services.db.run('UPDATE ai_schedules SET allowed_tools_json = ? WHERE id = ?', JSON.stringify(keys), id);
const text = (v: string, p: string) => server.services.workspace.readText(v, p).catch(() => null);

beforeAll(async () => {
  server = await startServer({ ai: { secretKey: null, mockProvider: true } });
  sch = server.services.scheduler;
  sch.stop();
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice', { capabilities: ['ai.use', 'vault.create'] });
  bob = await createUser(admin, server, 'bob', { capabilities: ['ai.use', 'vault.create', 'vault.share'] });
  aliceUser = (await alice.get('/auth/me')).body.user;
  bobId = (await bob.get('/auth/me')).body.user.id;
  const mock = `${server.url}/api/v1/_test`;
  const conn = (await admin.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${mock}/llm` })).body.connection;
  const models = (await admin.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
  for (const m of models) await admin.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  await admin.put('/admin/ai/settings', { enabled: true, followUps: false, autoTitle: false, memory: false, rateLimitPerMinute: 600, automation: { maxRunsPerHour: 500 } });
  vault = (await alice.post('/vaults', { name: 'Notizen' })).body.vault.id;
  privat = (await alice.post('/vaults', { name: 'Privat' })).body.vault.id;
  const ws = server.services.workspace;
  await ws.createEntry(vault, 'Ordner/a.md', 'file', 'INNEN-TEXT eins');
  await ws.createEntry(vault, 'Ordner/Sub/b.md', 'file', 'INNEN-TEXT zwei');
  await ws.createEntry(vault, 'Ordner2/c.md', 'file', 'NACHBAR-GEHEIM');
  await ws.createEntry(vault, 'Draussen.md', 'file', 'DRAUSSEN-GEHEIM');
  await ws.createEntry(privat, 'p.md', 'file', 'PRIVAT-GEHEIM');
  await waitFor(() => server.services.indexer.search(vault, 'GEHEIM', 10).length >= 2 && server.services.indexer.search(vault, 'INNEN', 10).length >= 2, 8000, 'index');
});
afterAll(() => server.close());
afterEach(async () => {
  await sch.idle();
  server.services.db.run('DELETE FROM ai_schedules');
});

describe('scope gate', () => {
  it('compares normalized paths: no "..", the prefix ends at a slash, the root of the scope is not removable', () => {
    const g = scopeGate({ kind: 'folder', vaultId: 'v', path: 'Ordner' })!;
    expect(g.inside('v', 'Ordner/a.md')).toBe(true);
    expect(g.inside('v', 'Ordner')).toBe(true);
    expect(g.inside('v', 'Ordner2/c.md')).toBe(false);
    expect(g.inside('v', 'Ordner/../Draussen.md')).toBe(false);
    expect(g.inside('v', 'Ordner//a.md')).toBe(true);
    expect(g.inside('w', 'Ordner/a.md')).toBe(false);
    expect(g.writable('v', 'Ordner')).toBe(false);
    expect(g.removable('v', 'Ordner')).toBe(false);
    expect(g.removable('v', 'Ordner/a.md')).toBe(true);
    const n = scopeGate({ kind: 'note', vaultId: 'v', path: 'Ordner/a.md' })!;
    expect(n.inside('v', 'Ordner/a.md')).toBe(true);
    expect(n.inside('v', 'Ordner/a.md.bak')).toBe(false);
    expect(n.writable('v', 'Ordner/a.md')).toBe(true);
    expect(n.removable('v', 'Ordner/a.md')).toBe(false);
    expect(scopeGate({ kind: 'all' })).toBeNull();
  });
});

describe('saving a scope', () => {
  it('is checked: readable vault, existing folder or note, no traversal; other users get 404; old tasks read as all', async () => {
    const t = await task('x', { scope: folderScope() });
    expect(t.scope).toEqual(folderScope());
    expect((await task('x')).scope).toEqual({ kind: 'all' });
    const bad = (scope: unknown, c = alice) => c.post('/ai/schedules', { name: 'x', prompt: 'x', trigger: { kind: 'time', repeat: 'interval', everyMinutes: 60 }, scope });
    expect((await bad({ kind: 'folder', vaultId: vault, path: 'Ordner/../Draussen' })).status).toBe(400);
    expect((await bad({ kind: 'folder', vaultId: vault, path: '.obsidian' })).status).toBe(400);
    expect((await bad({ kind: 'folder', vaultId: vault, path: 'Gibtsnicht' })).status).toBe(404);
    expect((await bad({ kind: 'note', vaultId: vault, path: 'Ordner' })).status).toBe(400);
    expect((await bad({ kind: 'note', vaultId: vault, path: 'Ordner/x.md' })).status).toBe(404);
    expect((await bad({ kind: 'vault', vaultId: vault }, bob)).status).toBe(404);
    // IDOR: bob cannot read or change alice's task (and not its scope).
    expect((await bob.get(`/ai/schedules/${t.id}`)).status).toBe(404);
    expect((await bob.patch(`/ai/schedules/${t.id}`, { scope: { kind: 'all' } })).status).toBe(404);
    expect((await alice.get(`/ai/schedules/${t.id}`)).body.schedule.scope).toEqual(folderScope());
    // A task stored before 2.24 (no extras row) reads as all vaults and the user's defaults.
    server.services.db.run('DELETE FROM ai_schedule_extras WHERE schedule_id = ?', t.id);
    expect((await alice.get(`/ai/schedules/${t.id}`)).body.schedule).toMatchObject({ scope: { kind: 'all' }, tools: {}, mcp: null, skills: [] });
  });
});

describe('vault tools in a run with a scope', () => {
  it('reading, searching and listing see only the folder (nothing outside, not even its name)', async () => {
    const t = await task(
      [
        'ruf vault_search {"query":"GEHEIM"}',
        'ruf vault_search {"query":"INNEN"}',
        'ruf vault_read {"vault":"Notizen","path":"Draussen.md"}',
        'ruf vault_read {"vault":"Notizen","path":"Ordner/../Draussen.md"}',
        'ruf vault_read {"vault":"Notizen","path":"Ordner2/c.md"}',
        'ruf vault_read {"vault":"Notizen","path":"c"}',
        'ruf vault_read {"vault":"Privat","path":"p.md"}',
        'ruf vault_list {"vault":"Notizen"}',
        'ruf vault_read {"vault":"Notizen","path":"Ordner/a.md"}',
      ].join('; '),
      { scope: folderScope() },
    );
    const r = await run(t.id);
    expect(r.status).toBe('done');
    const answer = answerOf(r);
    expect(answer).toContain('INNEN-TEXT eins');
    expect(answer).toContain('Ordner/Sub/b.md');
    for (const s of OUT) expect(answer).not.toContain(s);
    // Errors name only the model's own arguments; lists name nothing outside.
    expect(answer).not.toContain('Notizen, Privat');
    expect(answer).not.toMatch(/Ordner2\/ |Ordner2\/$|Draussen\.md Ordner/);
    const last = await lastRequest();
    for (const s of OUT) expect(last).not.toContain(s);
    expect(last).toContain('Diese geplante Aufgabe arbeitet nur im Ordner');
  });

  it('writing, moving, copying and deleting end at the border (prefix trick, traversal, other vault)', async () => {
    await server.services.workspace.createEntry(vault, 'Ordner/weg.md', 'file', 'kann weg');
    const t = await task(
      [
        'ruf note_write json<<<{"vault":"Notizen","path":"Draussen.md","content":"überschrieben","mode":"replace"}>>>',
        'ruf note_write json<<<{"vault":"Notizen","path":"Ordner2/x.md","content":"x"}>>>',
        'ruf note_write json<<<{"vault":"Notizen","path":"Ordner/neu.md","content":"neu im Bereich"}>>>',
        'ruf note_write json<<<{"vault":"Privat","path":"p.md","content":"x","mode":"replace"}>>>',
        'ruf note_move json<<<{"vault":"Notizen","moves":[{"from":"Ordner/a.md","to":"Raus.md"},{"from":"Draussen.md","to":"Ordner/d.md"},{"from":"Ordner","to":"Anders"}]}>>>',
        'ruf note_copy json<<<{"from_vault":"Notizen","paths":["Ordner/a.md"],"to_vault":"Notizen","to_folder":"Ordner2"}>>>',
        'ruf note_copy json<<<{"from_vault":"Privat","paths":["p.md"],"to_vault":"Notizen","to_folder":"Ordner"}>>>',
        'ruf note_delete json<<<{"vault":"Notizen","paths":["Draussen.md","Ordner","Ordner/weg.md"]}>>>',
      ].join('; '),
      { scope: folderScope() },
    );
    allow(t.id, ['vault:note_write', 'vault:note_move', 'vault:note_copy', 'vault:note_delete']);
    const r = await run(t.id);
    expect(r.status).toBe('done');
    expect(await text(vault, 'Draussen.md')).toBe('DRAUSSEN-GEHEIM');
    expect(await text(vault, 'Ordner2/x.md')).toBeNull();
    expect(await text(vault, 'Ordner2/a.md')).toBeNull();
    expect(await text(vault, 'Ordner/neu.md')).toBe('neu im Bereich');
    expect(await text(vault, 'Ordner/a.md')).toBe('INNEN-TEXT eins');
    expect(await text(vault, 'Raus.md')).toBeNull();
    expect(await text(vault, 'Ordner/d.md')).toBeNull();
    expect(await text(vault, 'Ordner/p.md')).toBeNull();
    expect(await text(privat, 'p.md')).toBe('PRIVAT-GEHEIM');
    expect(await text(vault, 'Ordner/weg.md')).toBeNull(); // inside: deleted
    const answer = answerOf(r);
    for (const s of OUT) expect(answer).not.toContain(s);
    expect(answer).toContain('Außerhalb des Bereichs');
  });

  it('a note scope sees one note; "Vault schreiben" off offers no writing tools; the vault scope keeps other vaults out', async () => {
    const n = await task('ruf vault_list {"vault":"Notizen"}; ruf vault_read {"vault":"Notizen","path":"Ordner/Sub/b.md"}', { scope: { kind: 'note', vaultId: vault, path: 'Ordner/a.md' }, tools: { vaultWrite: false } });
    const r = await run(n.id);
    const answer = answerOf(r);
    expect(answer).toContain('Ordner/a.md');
    expect(answer).not.toContain('INNEN-TEXT zwei');
    const last = await lastRequest();
    expect(last).not.toContain('"note_write"');
    expect(last).toContain('"vault_read"');
    const v = await task('ruf vault_search {"query":"GEHEIM"}', { scope: { kind: 'vault', vaultId: vault } });
    const a2 = answerOf(await run(v.id));
    expect(a2).toContain('DRAUSSEN-GEHEIM');
    expect(a2).not.toContain('PRIVAT-GEHEIM');
  });
});

describe('knowledge and contexts in a run with a scope', () => {
  it('the folder knowledge and the vault search of the chat folder stay inside the scope', async () => {
    const folder = (await alice.post('/ai/folders', { name: 'Wissen', settings: { vaultKnowledge: true } })).body.folder.id;
    expect((await alice.post(`/ai/folders/${folder}/knowledge`, { kind: 'note', vaultId: vault, path: 'Draussen.md' })).status).toBe(200);
    expect((await alice.post(`/ai/folders/${folder}/knowledge`, { kind: 'note', vaultId: privat, path: 'p.md' })).status).toBe(200);
    const t = await task('Was steht über GEHEIM und INNEN in meinen Notizen?', { scope: folderScope(), folderId: folder });
    const r = await run(t.id);
    expect(r.status).toBe('done');
    const last = await lastRequest();
    for (const s of OUT) expect(last).not.toContain(s);
    // Without a scope the same task sees them (the test would prove nothing otherwise).
    await alice.patch(`/ai/schedules/${t.id}`, { scope: { kind: 'all' } });
    await run(t.id);
    expect(await lastRequest()).toContain('DRAUSSEN-GEHEIM');
  });

  it('note events outside the scope start nothing and are not named', async () => {
    const t = await create({ name: 'Eingang', prompt: 'x', trigger: { kind: 'note', vaultId: vault, folder: '', events: ['created'], quietMinutes: 1 }, scope: folderScope() });
    await server.services.workspace.createEntry(vault, 'Fremd.md', 'file', 'DRAUSSEN-GEHEIM 2');
    await sch.tick(Date.now() + 2 * 60_000);
    await sch.idle();
    expect((await alice.get(`/ai/schedules/${t.id}/runs`)).body.runs).toHaveLength(0);
    await server.services.workspace.createEntry(vault, 'Ordner/rein.md', 'file', 'INNEN-TEXT drei');
    await sch.tick(Date.now() + 4 * 60_000);
    await sch.idle();
    const runs = (await alice.get(`/ai/schedules/${t.id}/runs`)).body.runs as AiScheduleRunDTO[];
    expect(runs.map((x) => x.trigger.path)).toEqual(['Ordner/rein.md']);
  });
});

describe('rights at run time', () => {
  it('a scope whose vault is no longer readable skips the run with a reason', async () => {
    const shared = (await bob.post('/vaults', { name: 'Geteilt' })).body.vault.id;
    await bob.put(`/vaults/${shared}/members/${aliceUser.id}`, { role: 'editor' });
    const t = await task('x', { scope: { kind: 'vault', vaultId: shared } });
    await bob.del(`/vaults/${shared}/members/${aliceUser.id}`);
    const r = await run(t.id);
    expect(r).toMatchObject({ status: 'skipped', error: 'Kein Zugriff mehr auf den Bereich der Aufgabe' });
    expect(r.chatId).toBeNull();
  });
});

describe('tools, MCP and skills of a task', () => {
  it('an MCP server not chosen is not offered; a chosen one is; unknown servers and skills are refused', async () => {
    const srv = (await admin.post('/admin/ai/mcp', { name: 'Echo', transport: 'http', url: `${server.url}/api/v1/_test/mcp`, defaultOn: true })).body.server;
    try {
      const off = await task('Hallo', { mcp: [] });
      await run(off.id);
      expect(await lastRequest()).not.toContain('mcp_echo_echo');
      const on = await task('Hallo', { mcp: [srv.id] });
      await run(on.id);
      expect(await lastRequest()).toContain('mcp_echo_echo');
      const cat = (await alice.get('/ai/schedules/tools?all=1')).body;
      expect([...cat.tools, ...cat.always].some((e: { key: string }) => e.key.startsWith(`mcp:${srv.id}:`))).toBe(true);
      expect((await alice.post('/ai/schedules', { name: 'x', prompt: 'x', trigger: { kind: 'time', repeat: 'interval', everyMinutes: 60 }, mcp: ['gibtsnicht'] })).status).toBe(404);
    } finally {
      await admin.del(`/admin/ai/mcp/${srv.id}`);
    }
  });

  it('a chosen skill goes with the run as if called with /name; another user cannot use it', async () => {
    const skill = (await alice.post('/ai/skills', { name: 'kurz', description: 'Antwortet kurz.', body: 'SKILL-ANWEISUNG-4711' })).body.skill;
    const t = await task('Hallo', { skills: [skill.id] });
    const r = await run(t.id);
    const q = server.services.ai.chat(aliceUser.id, r.chatId!).messages.find((m) => m.role === 'user')!;
    expect(q.extra.options?.skills).toEqual([{ id: skill.id, name: 'kurz' }]);
    expect(await lastRequest()).toContain('SKILL-ANWEISUNG-4711');
    expect((await bob.post('/ai/schedules', { name: 'x', prompt: 'x', trigger: { kind: 'time', repeat: 'interval', everyMinutes: 60 }, skills: [skill.id] })).status).toBe(404);
  });

  it('the web search goes along only when the task (or its preset) asks for it', async () => {
    const t = await task('Hallo', { tools: { web: false, code: false } });
    const r = await run(t.id);
    const q = server.services.ai.chat(aliceUser.id, r.chatId!).messages.find((m) => m.role === 'user')!;
    expect(q.extra.options?.webSearch).toBeUndefined();
    expect(q.extra.options?.tools).toMatchObject({ code: false });
  });
});

describe('review round 1 (P1)', () => {
  it('P1-01: deleting or switching off a task stops its run; "Lauf stoppen" ends it; others get 404', async () => {
    const t = await task('ruf vault_list {"vault":"Notizen"}; ruf vault_list {"vault":"Notizen"}', { maxTurns: 5 });
    const started = (await alice.post(`/ai/schedules/${t.id}/run`)).body.run as AiScheduleRunDTO;
    expect((await bob.post(`/ai/schedules/${t.id}/runs/${started.id}/stop`)).status).toBe(404);
    expect((await alice.post(`/ai/schedules/${t.id}/runs/${started.id}/stop`)).status).toBe(200);
    await sch.idle();
    const [r] = (await alice.get(`/ai/schedules/${t.id}/runs`)).body.runs as AiScheduleRunDTO[];
    expect(r).toMatchObject({ status: 'error', error: 'Gestoppt' });
    // Switched off while it runs: no further turn.
    const t2 = await task('ruf vault_list {"vault":"Notizen"}', { maxTurns: 5 });
    await alice.post(`/ai/schedules/${t2.id}/run`);
    await alice.patch(`/ai/schedules/${t2.id}`, { enabled: false });
    await sch.idle();
    const [r2] = (await alice.get(`/ai/schedules/${t2.id}/runs`)).body.runs as AiScheduleRunDTO[];
    expect(r2.error).toBe('Abgebrochen: Die Aufgabe wurde abgeschaltet');
    const turns = server.services.ai.chat(aliceUser.id, r2.chatId!).messages.filter((m) => m.role === 'user').length;
    expect(turns).toBe(1);
    // Deleted while it runs: it ends too (the history goes with the task).
    const t3 = await task('ruf vault_list {"vault":"Notizen"}', { maxTurns: 5 });
    const r3 = (await alice.post(`/ai/schedules/${t3.id}/run`)).body.run as AiScheduleRunDTO;
    await alice.del(`/ai/schedules/${t3.id}`);
    await sch.idle();
    expect(server.services.ai.chat(aliceUser.id, r3.chatId!).messages.filter((m) => m.role === 'user').length).toBe(1);
  });

  it('P1-02: a task the AI sets up with a note trigger works in the vault of its trigger by default', async () => {
    const tools = await server.services.ai.toolSources.find((s) => s.grantLabel?.(aliceUser, 'schedules', 'cancel_scheduled_task'))!.tools({ user: aliceUser, chatId: 'x', options: {} });
    const make = tools.tools.find((e) => e.name === 'schedule_task')!;
    const card = await make.cardOf!({ name: 'Eingang', prompt: 'p'.repeat(6000), trigger: { kind: 'note', vault: 'Notizen', events: ['created'] } });
    expect(card).toMatchObject({ schedule: { scope: { kind: 'vault', vaultId: vault }, scopeVault: 'Notizen' } });
    // P1-07: the card shows the whole prompt.
    expect((card as { schedule: { prompt: string } }).schedule.prompt).toHaveLength(6000);
  });

  it('P1-03: switching a due task off and on again does not start it for old due dates', async () => {
    const day = new Date(Date.now() - 86400_000).toISOString().slice(0, 10);
    await server.services.workspace.createEntry(vault, 'Todo/Liste.md', 'file', `- [ ] Alte Sache 📅 ${day}\n`);
    await waitFor(() => !!server.services.db.get("SELECT 1 FROM note_tasks WHERE vault_id = ? AND path = 'Todo/Liste.md'", vault), 5000, 'index');
    const t = await create({ name: 'Fällig', prompt: 'x', trigger: { kind: 'due', vaultId: vault, time: '00:00', tz: 'UTC' } });
    // Set up a week ago: the old due date counts once.
    server.services.db.run('UPDATE ai_schedules SET created_at = ? WHERE id = ?', new Date(Date.now() - 7 * 86400_000).toISOString(), t.id);
    await sch.tick(Date.now());
    await sch.idle();
    expect((await alice.get(`/ai/schedules/${t.id}/runs`)).body.runs).toHaveLength(1);
    await alice.patch(`/ai/schedules/${t.id}`, { enabled: false });
    await alice.patch(`/ai/schedules/${t.id}`, { enabled: true });
    await sch.tick(Date.now() + 1000);
    await sch.idle();
    expect((await alice.get(`/ai/schedules/${t.id}/runs`)).body.runs).toHaveLength(1);
  });

  it('P1-06: the quiet time is at least one minute', async () => {
    expect((await alice.post('/ai/schedules', { name: 'x', prompt: 'x', trigger: { kind: 'note', vaultId: vault, events: ['created'], quietMinutes: 0 } })).status).toBe(400);
  });

  it('P1-09: keys of unknown MCP servers and of vaults the user cannot read are refused', async () => {
    const base = { name: 'x', prompt: 'x', trigger: { kind: 'time', repeat: 'interval', everyMinutes: 60 } };
    expect((await alice.post('/ai/schedules', { ...base, allowedTools: ['mcp:fake:anything'] })).status).toBe(400);
    const other = (await bob.post('/vaults', { name: 'Bobs' })).body.vault.id;
    expect((await alice.post('/ai/schedules', { ...base, allowedTools: [`vault:note_write:${other}`] })).status).toBe(400);
    expect((await alice.post('/ai/schedules', { ...base, allowedTools: [`vault:note_write:${vault}`] })).status).toBe(200);
    void bobId;
  });

  it('P1-10: due tasks have an index by date', () => {
    expect(server.services.db.get("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'note_tasks_due'")).toBeTruthy();
  });

  it('P1-05: the hourly limit keeps note events for a later tick', async () => {
    await admin.put('/admin/ai/settings', { automation: { maxRunsPerHour: 1 } });
    try {
      const busy = await task('x');
      await run(busy.id);
      const t = await create({ name: 'Eingang', prompt: 'x', trigger: { kind: 'note', vaultId: vault, folder: 'Limit', events: ['created'], quietMinutes: 1 } });
      await server.services.workspace.createEntry(vault, 'Limit/a.md', 'file', 'a');
      await sch.tick(Date.now() + 2 * 60_000);
      await sch.idle();
      const pending = JSON.parse(server.services.db.get<{ state_json: string }>('SELECT state_json FROM ai_schedules WHERE id = ?', t.id)!.state_json);
      expect(pending.pending.items).toEqual([{ path: 'Limit/a.md', kind: 'created' }]);
    } finally {
      await admin.put('/admin/ai/settings', { automation: { maxRunsPerHour: 500 } });
    }
    void H;
  });
});
