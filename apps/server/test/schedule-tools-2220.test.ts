import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseToolKey, scheduleToolKind, type AiScheduleToolCatalog } from '@vault/shared';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/**
 * 2.22: the list of tools a scheduled task may be allowed (GET /ai/schedules/tools, editor "Ohne Nachfrage erlaubt"),
 * and the shared helpers for their keys.
 */

let server: TestServer;
let admin: Client;
let alice: Client;
let vault: string;

beforeAll(async () => {
  server = await startServer({ ai: { secretKey: null, mockProvider: true } });
  server.services.scheduler.stop();
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice', { capabilities: ['ai.use', 'vault.create'] });
  const conn = (await admin.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${server.url}/api/v1/_test/llm` })).body.connection;
  const models = (await admin.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
  for (const m of models) await admin.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  await admin.put('/admin/ai/settings', { enabled: true, followUps: false, autoTitle: false, memory: false });
  vault = (await alice.post('/vaults', { name: 'Notizen' })).body.vault.id;
});
afterAll(() => server.close());

describe('GET /ai/schedules/tools', () => {
  it('lists the tools that ask first by `source:tool`, marks them, and names those that run anyway', async () => {
    const r = await alice.get('/ai/schedules/tools');
    expect(r.status).toBe(200);
    const cat = r.body as AiScheduleToolCatalog;
    const byKey = new Map(cat.tools.map((x) => [x.key, x]));
    expect(byKey.get('vault:note_write')).toMatchObject({ source: 'vault', sourceName: 'Notizen', tool: 'note_write', kind: 'write' });
    expect(byKey.get('vault:note_delete')?.kind).toBe('danger');
    // Reading tools run without asking: not to be allowed, only shown.
    expect(byKey.has('vault:vault_search')).toBe(false);
    expect(cat.always.map((x) => x.key)).toContain('vault:vault_search');
    // Never in a task: the schedule tools themselves and the question to the user.
    expect([...cat.tools, ...cat.always].some((x) => x.key.startsWith('schedules:') || x.key.endsWith(':ask_user'))).toBe(false);
    // No key twice, nothing of the vault id (the catalog's keys hold in every vault).
    expect(new Set(cat.tools.map((x) => x.key)).size).toBe(cat.tools.length);
    expect(JSON.stringify(cat.tools)).not.toContain(vault);
  });

  it('a key of the catalog lets a run use the tool in any vault', async () => {
    const s = (await alice.post('/ai/schedules', { name: 'Schreiber', prompt: `ruf note_write json<<<{"vault":"Notizen","path":"K.md","content":"k"}>>>`, trigger: { kind: 'time', repeat: 'interval', everyMinutes: 60 }, allowedTools: ['vault:note_write'] })).body.schedule;
    await alice.post(`/ai/schedules/${s.id}/run`);
    await server.services.scheduler.idle();
    const [run] = (await alice.get(`/ai/schedules/${s.id}/runs`)).body.runs;
    expect(run).toMatchObject({ status: 'done', denied: [] });
    expect(await server.services.workspace.readText(vault, 'K.md')).toBe('k');
  });

  it('is off with the admin switch, and needs the right to use the AI', async () => {
    await admin.put('/admin/ai/settings', { automation: { schedules: false } });
    expect((await alice.get('/ai/schedules/tools')).status).toBe(403);
    await admin.put('/admin/ai/settings', { automation: { schedules: true } });
    const bob = await createUser(admin, server, 'bob', { capabilities: [] });
    expect((await bob.get('/ai/schedules/tools')).status).toBe(403);
  });
});

describe('tool keys', () => {
  it('splits keys, MCP sources keep their id', () => {
    expect(parseToolKey('vault:note_write:v1')).toEqual({ source: 'vault', tool: 'note_write', rest: 'v1' });
    expect(parseToolKey('mcp:abc:create_issue')).toEqual({ source: 'mcp:abc', tool: 'create_issue', rest: '' });
    expect(parseToolKey('vault:note_copy:a>b')).toEqual({ source: 'vault', tool: 'note_copy', rest: 'a>b' });
  });
  it('marks deleting and code as dangerous, read-only MCP tools as reading', () => {
    expect(scheduleToolKind('vault:note_delete:v1')).toBe('danger');
    expect(scheduleToolKind('code:run_code')).toBe('danger');
    expect(scheduleToolKind('skills:run_skill_script:x')).toBe('danger');
    expect(scheduleToolKind('mcp:a:get_issue', { readOnly: true })).toBe('read');
    expect(scheduleToolKind('mcp:a:drop', { readOnly: true, destructive: true })).toBe('danger');
    expect(scheduleToolKind('vault:note_move:v1')).toBe('write');
    expect(scheduleToolKind('web:web_search')).toBe('read');
    expect(scheduleToolKind('mcp:a:web_search')).toBe('write');
  });
});
