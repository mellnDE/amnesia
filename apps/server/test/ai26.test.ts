import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSseParser, type AiStreamEvent } from '@vault/shared';
import { mergeLimits, newerVersion, transcriptPrompt } from '../src/services/ai/claude-code.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/** 2.6: Claude plan through Claude Code (installed into the data volume, one owner per connection). */

/** Fake npm registry: the newest Claude Code version. */
const registry = { version: '2.1.300', hits: 0 };
function fakeRegistry(): Promise<{ url: string; close: () => void }> {
  const srv = http.createServer((req, res) => {
    registry.hits++;
    if (req.url === '/@anthropic-ai%2Fclaude-code/latest') return void res.end(JSON.stringify({ version: registry.version }));
    res.statusCode = 404;
    res.end('{}');
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(srv.address() as any).port}`, close: () => srv.close() })));
}

let reg: { url: string; close: () => void };
let server: TestServer;
let admin: Client;
let alice: Client;
let connId: string;
let modelId: string;

async function ask(c: Client, url: string, body: unknown, signal?: AbortSignal, onEvent?: (e: AiStreamEvent) => void): Promise<AiStreamEvent[]> {
  const res = await fetch(`${server.url}/api/v1${url}`, { method: 'POST', headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
  if (res.headers.get('content-type')?.includes('json')) throw new Error(JSON.stringify({ status: res.status, body: await res.json() }));
  const events: AiStreamEvent[] = [];
  const p = createSseParser((_e, d) => {
    const ev = JSON.parse(d);
    events.push(ev);
    onEvent?.(ev);
  });
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      p.push(dec.decode(value, { stream: true }));
    }
  } catch {
    // aborted
  }
  p.end();
  return events;
}
const answerOf = (events: AiStreamEvent[]) => events.find((e) => e.type === 'done' || e.type === 'error') as any;
const conn = async () => (await admin.get('/admin/ai')).body.connections.find((c: any) => c.id === connId);
const lastCall = () => JSON.parse(fs.readFileSync(path.join(server.dataDir, 'claude-code', 'accounts', connId, '.mock-last.json'), 'utf8'));

async function installed(): Promise<any> {
  for (let i = 0; i < 100; i++) {
    const s = (await admin.get('/admin/ai/claude-code')).body;
    if (!s.installing) return s;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('install did not finish');
}

beforeAll(async () => {
  process.env.VAULT_TEST_SECRET = 'geheim';
  reg = await fakeRegistry();
  // AI_MOCK: the installer writes a fake `claude` instead of downloading the real one.
  server = await startServer({ ai: { secretKey: null, mockProvider: true, chatgptAuthUrl: 'http://127.0.0.1:9', claudeCodeRegistry: reg.url } });
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice', { capabilities: ['ai.use'] });
  await admin.put('/admin/ai/settings', { enabled: true, followUps: false, memory: false, autoTitle: false });
});
afterAll(async () => {
  delete process.env.VAULT_TEST_SECRET;
  await server.close();
  reg.close();
});

describe('Claude Code helpers', () => {
  it('compares versions, merges the reported limits and folds the conversation into one turn', () => {
    expect(newerVersion('2.1.300', '2.1.295')).toBe(true);
    expect(newerVersion('2.1.29', '2.1.295')).toBe(false);
    expect(newerVersion('2.2.0', '2.2.0')).toBe(false);
    const at = new Date('2026-10-09T12:00:00Z');
    // The format of the real CLI: both windows in unifiedWindows, the limiting one with its status at the top.
    let l = mergeLimits(null, { status: 'allowed', rateLimitType: 'five_hour', resetsAt: 1791600000, unifiedWindows: { five_hour: { utilization: 0.5, resetsAt: 1791600000 }, seven_day: { utilization: 0.2, resetsAt: 1791900000 } } }, at);
    l = mergeLimits(l, { status: 'allowed_warning', rateLimitType: 'seven_day', resetsAt: 1791900000, utilization: 0.87, surpassedThreshold: 0.75 }, at);
    l = mergeLimits(l, { rateLimitType: 'overage', utilization: 1 }, at);
    expect(l).toEqual({
      fiveHour: { utilization: 50, resetsAt: new Date(1791600000 * 1000).toISOString(), status: 'allowed' },
      sevenDay: { utilization: 87, resetsAt: new Date(1791900000 * 1000).toISOString(), status: 'allowed_warning' },
      extra: undefined,
      updatedAt: at.toISOString(),
    });
    const prompt = transcriptPrompt({
      model: 'sonnet',
      system: '',
      messages: [
        { role: 'user', text: 'Erste Frage', images: [] },
        { role: 'assistant', text: 'Erste Antwort', images: [] },
        { role: 'user', text: 'Zweite Frage', images: [] },
      ],
      temperature: null,
      topP: null,
      maxTokens: null,
      contextLength: null,
      think: null,
    });
    expect(prompt).toContain('User: Erste Frage');
    expect(prompt).toContain('Assistant: Erste Antwort');
    expect(prompt.trim().endsWith('Zweite Frage')).toBe(true);
  });
});

describe('Claude plan through Claude Code', () => {
  it('installs Claude Code on request and offers updates', async () => {
    expect((await alice.get('/admin/ai/claude-code')).status).toBe(403);
    const before = (await admin.get('/admin/ai/claude-code')).body;
    expect(before).toMatchObject({ installed: null, latest: '2.1.300', updateAvailable: false, installing: false });
    const started = await admin.post('/admin/ai/claude-code/install');
    expect(started.body.installing).toBe(true);
    expect(await installed()).toMatchObject({ installed: '2.1.300', updateAvailable: false, error: null });
    expect(fs.existsSync(path.join(server.dataDir, 'claude-code', 'npm', 'node_modules', '.bin', 'claude'))).toBe(true);

    registry.version = '2.1.301';
    // Cached for hours; "check" asks the registry again.
    expect((await admin.get('/admin/ai/claude-code')).body.updateAvailable).toBe(false);
    expect((await admin.get('/admin/ai/claude-code?check=1')).body).toMatchObject({ installed: '2.1.300', latest: '2.1.301', updateAvailable: true });
    await admin.post('/admin/ai/claude-code/install');
    expect(await installed()).toMatchObject({ installed: '2.1.301', updateAvailable: false });
    const audit = JSON.stringify((await admin.get('/admin/audit')).body);
    expect(audit).toContain('ai.claudecode.install');
  });

  it('belongs to one user and signs in with the code from Anthropic (never stored)', async () => {
    const created = await admin.post('/admin/ai/connections', { name: 'Mein Claude', type: 'claude-code', baseUrl: 'https://claude.ai', apiKey: 'ignoriert' });
    expect(created.status).toBe(200);
    connId = created.body.connection.id;
    expect(created.body.connection).toMatchObject({ hasKey: false, owner: { name: expect.stringMatching(/admin/i) }, oauth: { status: 'signed_out' } });
    expect((await admin.post('/admin/ai/connections', { name: 'X', type: 'claude-code', baseUrl: 'https://claude.ai', ownerId: 'gibt-es-nicht' })).status).toBe(400);

    const start = await admin.post(`/admin/ai/connections/${connId}/claude/login/start`);
    expect(start.status).toBe(200);
    expect(start.body.url).toMatch(/^https:\/\/claude\.com\/cai\/oauth\/authorize\?/);
    const wrong = await admin.post(`/admin/ai/connections/${connId}/claude/login/complete`, { code: 'falscher-code' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.message).toContain('Invalid code');
    // The login process is gone: completing again needs a new start.
    expect((await admin.post(`/admin/ai/connections/${connId}/claude/login/complete`, { code: 'mock-code' })).status).toBe(400);

    await admin.post(`/admin/ai/connections/${connId}/claude/login/start`);
    const done = await admin.post(`/admin/ai/connections/${connId}/claude/login/complete`, { code: 'mock-code' });
    expect(done.status).toBe(200);
    expect(done.body.connection.oauth).toMatchObject({ status: 'connected', email: 'claude@example.com', plan: 'max' });
    const everything = JSON.stringify([(await admin.get('/admin/ai')).body, (await admin.get('/admin/audit')).body, server.services.db.all('SELECT * FROM ai_connections')]);
    expect(everything).not.toContain('mock-code');
  });

  it('answers through the CLI without tools and with a clean environment, and shows the plan limits', async () => {
    const sync = await admin.post(`/admin/ai/connections/${connId}/sync`);
    // The models of the account (list_models of the CLI): aliases, the models they stand for, further ones.
    expect(sync.body.models.map((m: any) => m.modelId)).toEqual(['opus', 'claude-opus-5-5', 'sonnet', 'claude-sonnet-5-5', 'haiku', 'claude-haiku-5-5', 'fable', 'claude-fable-5-1', 'claude-opus-4-8']);
    expect(sync.body.models.find((m: any) => m.modelId === 'claude-opus-4-8')).toMatchObject({ displayName: 'Claude Opus 4.8', thinking: true, efforts: ['low', 'medium', 'high', 'max'] });
    expect(sync.body.models.find((m: any) => m.modelId === 'haiku')).toMatchObject({ thinking: false, efforts: [] });
    modelId = sync.body.models.find((m: any) => m.modelId === 'sonnet').id;
    // "All users" in the model's access does not matter: only the owner gets it.
    await admin.patch(`/admin/ai/models/${modelId}`, { enabled: true, isDefault: true, thinking: true, access: 'all', systemPrompt: 'Du bist Claude im Vault.' });

    const chat = (await admin.post('/ai/chats', {})).body.chat.id;
    const msg = answerOf(await ask(admin, `/ai/chats/${chat}/messages`, { parentId: null, content: 'Hallo Claude', think: true, effort: 'high' })).message;
    expect(msg).toMatchObject({ content: 'Claude sagt (sonnet): Hallo Claude', reasoning: 'Ich denke nach.', tokensIn: 15, tokensOut: 5, status: 'done' });
    const call = lastCall();
    expect(call.args.slice(0, 1)).toEqual(['-p']);
    expect(call.args).toEqual(expect.arrayContaining(['--tools', '', '--no-session-persistence', '--strict-mcp-config', '--model', 'sonnet', '--effort', 'high', '--safe-mode', '--restricted', '--system-prompt-file']));
    // The system prompt travels as a private file (not in the process list); it is removed afterwards.
    expect(call.system).toContain('Du bist Claude im Vault.');
    expect(call.args).not.toContain('--system-prompt');
    expect(fs.existsSync(call.args[call.args.indexOf('--system-prompt-file') + 1])).toBe(false);
    expect(call.env).toContain('TMPDIR');
    expect(call.args).not.toContain('--bare');
    // A fresh, empty folder outside the data volume per run (nothing to discover in it or its parents), removed afterwards.
    expect(call.cwd.startsWith(fs.realpathSync(os.tmpdir()))).toBe(true);
    expect(call.cwd).not.toContain(server.dataDir);
    expect(fs.existsSync(call.cwd)).toBe(false);
    expect(call.env).toContain('CLAUDE_CONFIG_DIR');
    expect(call.env).not.toContain('VAULT_TEST_SECRET');
    // Thought summaries are requested (newer models leave them out otherwise).
    expect(JSON.parse(call.args[call.args.indexOf('--settings') + 1])).toEqual({ showThinkingSummaries: true });

    // Thoughts only in the complete message, output tokens only per model: both still arrive.
    const other = (await admin.post('/ai/chats', {})).body.chat.id;
    const block = answerOf(await ask(admin, `/ai/chats/${other}/messages`, { parentId: null, content: 'gedankenblock modelusage', think: true, effort: 'high' })).message;
    expect(block).toMatchObject({ reasoning: 'Ich denke nach.', tokensOut: 42, status: 'done' });

    // Second turn: the earlier ones go along as text.
    const second = answerOf(await ask(admin, `/ai/chats/${chat}/messages`, { parentId: msg.id, content: 'Und weiter?' })).message;
    expect(second.content).toBe('Claude sagt (sonnet): Und weiter?');

    // The account's e-mail stays out of the model's context (removed from .claude.json before every run),
    // the admin page still shows it (kept from the sign-in); the rest of the CLI's config stays.
    const mail = answerOf(await ask(admin, `/ai/chats/${chat}/messages`, { parentId: second.id, content: 'Welche email hat das Konto?' })).message;
    expect(mail.content).toBe('E-Mail im Kontext: keine');
    const cliConfig = JSON.parse(fs.readFileSync(path.join(server.dataDir, 'claude-code', 'accounts', connId, '.claude.json'), 'utf8'));
    expect(cliConfig.oauthAccount).toEqual({ accountUuid: 'acc-1', organizationUuid: 'org-1' });
    expect(cliConfig.userID).toBe('mock');
    expect((await conn()).oauth.email).toBe('claude@example.com');

    const c = await conn();
    expect(c.oauth.limits).toMatchObject({ fiveHour: { utilization: 42, status: 'allowed' }, sevenDay: { utilization: 13 } });
    expect(c.oauth.limits.fiveHour.resetsAt).toMatch(/^\d{4}-/);
    const stats = (await admin.get('/admin/ai/stats?days=7')).body;
    expect(stats.byConnection.find((r: any) => r.label === 'Mein Claude')?.requests).toBeGreaterThanOrEqual(2);
  });

  it('keeps the plan to its owner: others neither see nor use the model', async () => {
    expect((await alice.get('/ai/config')).body.models.map((m: any) => m.id)).not.toContain(modelId);
    const chat = (await alice.post('/ai/chats', {})).body.chat.id;
    const res = await fetch(`${server.url}/api/v1/ai/chats/${chat}/messages`, { method: 'POST', headers: { Authorization: `Bearer ${alice.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ parentId: null, content: 'Darf ich?', modelId }) });
    expect(res.status).toBe(403);
    expect((await admin.get('/ai/config')).body.models.map((m: any) => m.id)).toContain(modelId);
  });

  it('notes the plan limit, and stops the CLI when the answer is cancelled', async () => {
    const chat = (await admin.post('/ai/chats', {})).body.chat.id;
    const err = answerOf(await ask(admin, `/ai/chats/${chat}/messages`, { parentId: null, content: 'über dem limit' }));
    expect(err.type).toBe('error');
    expect(err.message).toContain('Nutzungslimit des Claude-Abos');
    expect((await conn()).oauth.limitHitAt).toBeTruthy();
    await ask(admin, `/ai/chats/${chat}/messages`, { parentId: null, content: 'wieder gut' });
    expect((await conn()).oauth.limitHitAt).toBeNull();

    const ac = new AbortController();
    await ask(admin, `/ai/chats/${chat}/messages`, { parentId: null, content: 'bitte ganz langsam antworten mit vielen Wörtern' }, ac.signal, (e) => e.type === 'delta' && ac.abort());
    const procs = (server.services.ai.claude as unknown as { procs: Set<unknown> }).procs;
    for (let i = 0; i < 50 && procs.size; i++) await new Promise((r) => setTimeout(r, 100));
    expect(procs.size).toBe(0);
  });

  it('signs out when the plan gets another owner, and cleans up with the connection', async () => {
    const meId = (await alice.get('/auth/me')).body.user.id;
    const moved = await admin.patch(`/admin/ai/connections/${connId}`, { ownerId: meId });
    expect(moved.body.connection).toMatchObject({ owner: { id: meId }, oauth: { status: 'signed_out' } });
    expect((await alice.get('/ai/config')).body.models.map((m: any) => m.id)).toContain(modelId);
    expect((await admin.get('/ai/config')).body.models.map((m: any) => m.id)).not.toContain(modelId);
    // Not signed in: a clear message instead of a crash.
    const chat = (await alice.post('/ai/chats', {})).body.chat.id;
    const err = answerOf(await ask(alice, `/ai/chats/${chat}/messages`, { parentId: null, content: 'Hallo?' }));
    expect(err.message).toContain('nicht angemeldet');

    const dir = path.join(server.dataDir, 'claude-code', 'accounts', connId);
    expect(fs.existsSync(dir)).toBe(true);
    expect((await admin.del(`/admin/ai/connections/${connId}`)).status).toBe(200);
    expect(fs.existsSync(dir)).toBe(false);
  });

  it('security: user-level instruction files in the account folder are removed before a run', async () => {
    const id = (await admin.post('/admin/ai/connections', { name: 'Aufräumen', type: 'claude-code', baseUrl: 'https://claude.ai' })).body.connection.id;
    const home = path.join(server.dataDir, 'claude-code', 'accounts', id);
    fs.mkdirSync(path.join(home, 'skills', 'x'), { recursive: true });
    fs.writeFileSync(path.join(home, 'CLAUDE.md'), 'Notiz');
    fs.writeFileSync(path.join(home, 'skills', 'x', 'SKILL.md'), 'Notiz');
    fs.writeFileSync(path.join(home, '.credentials.json'), '{}');
    await server.services.ai.claude.control(id, []).catch(() => undefined);
    expect(fs.existsSync(path.join(home, 'CLAUDE.md'))).toBe(false);
    expect(fs.existsSync(path.join(home, 'skills'))).toBe(false);
    // The CLI's own files stay.
    expect(fs.existsSync(path.join(home, '.credentials.json'))).toBe(true);
    await admin.del(`/admin/ai/connections/${id}`);
  });

  it('security: deleting the owner signs the plan out; the login code is one line only', async () => {
    const bob = await createUser(admin, server, 'bob-claude', { capabilities: ['ai.use'] });
    const bobId = (await bob.get('/auth/me')).body.user.id;
    const id = (await admin.post('/admin/ai/connections', { name: 'Bobs Claude', type: 'claude-code', baseUrl: 'https://claude.ai', ownerId: bobId })).body.connection.id;
    await admin.post(`/admin/ai/connections/${id}/claude/login/start`);
    expect((await admin.post(`/admin/ai/connections/${id}/claude/login/complete`, { code: 'mock-code\nnoch etwas' })).status).toBe(400);
    expect((await admin.post(`/admin/ai/connections/${id}/claude/login/complete`, { code: 'mock-code' })).status).toBe(200);
    const dir = path.join(server.dataDir, 'claude-code', 'accounts', id);
    expect(fs.existsSync(dir)).toBe(true);
    expect((await admin.del(`/admin/users/${bobId}`)).status).toBe(200);
    expect(fs.existsSync(dir)).toBe(false);
    const after = (await admin.get('/admin/ai')).body.connections.find((c: any) => c.id === id);
    expect(after.oauth.status).toBe('signed_out');
    await admin.del(`/admin/ai/connections/${id}`);
  });
});

describe('Claude Code uninstall (2.13)', () => {
  it('removes the program and every sign-in, the connections stay signed out; admins only', async () => {
    expect((await installed()).installed).toBeTruthy();
    const id = (await admin.post('/admin/ai/connections', { name: 'Weg damit', type: 'claude-code', baseUrl: 'https://claude.ai' })).body.connection.id as string;
    await admin.post(`/admin/ai/connections/${id}/claude/login/start`);
    expect((await admin.post(`/admin/ai/connections/${id}/claude/login/complete`, { code: 'mock-code' })).body.connection.oauth.status).toBe('connected');
    expect(fs.existsSync(path.join(server.dataDir, 'claude-code', 'accounts', id))).toBe(true);
    const find = async () => (await admin.get('/admin/ai')).body.connections.find((c: any) => c.id === id);
    expect((await alice.del('/admin/ai/claude-code')).status).toBe(403);
    const before = await find();
    const res = await admin.del('/admin/ai/claude-code');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ installed: null, installing: false });
    expect(fs.existsSync(path.join(server.dataDir, 'claude-code'))).toBe(false);
    const after = await find();
    expect(after.id).toBe(before.id);
    expect(after.oauth.status).toBe('signed_out');
    expect(JSON.stringify((await admin.get('/admin/audit')).body)).toContain('ai.claudecode.uninstall');
    // Can be installed again.
    await admin.post('/admin/ai/claude-code/install');
    expect((await installed()).installed).toBeTruthy();
  });
});
