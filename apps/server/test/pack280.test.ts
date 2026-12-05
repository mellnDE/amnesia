import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSseParser, type AiStreamEvent } from '@vault/shared';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';
import { streamChat, type ConnectionConfig, type StreamRequest } from '../src/services/ai/providers.js';
import { claudeModelName, fallbackModels, limitsFromUsage, mergeLimits, modelsFromCli } from '../src/services/ai/claude-code.js';

/**
 * 2.8: view of the login galaxy, reasoning levels (slider in the input) for every provider, the limits of the
 * Claude plan in the format of the real CLI (`unifiedWindows`, `get_usage`) and all models of the account.
 */

function fakeRegistry(): Promise<{ url: string; close: () => void }> {
  const srv = http.createServer((req, res) => {
    if (req.url === '/@anthropic-ai%2Fclaude-code/latest') return void res.end(JSON.stringify({ version: '2.1.300' }));
    res.statusCode = 404;
    res.end('{}');
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(srv.address() as any).port}`, close: () => srv.close() })));
}

/** Records request bodies and ends every stream right away (each provider's way). */
function capture(): Promise<{ url: string; bodies: any[]; close: () => void }> {
  const bodies: any[] = [];
  const srv = http.createServer((req, res) => {
    let d = '';
    req.on('data', (c) => (d += c));
    req.on('end', () => {
      bodies.push(JSON.parse(d || '{}'));
      if (req.url?.endsWith('/api/chat')) return void res.end('{"done":true}\n');
      res.setHeader('Content-Type', 'text/event-stream');
      if (req.url?.endsWith('/messages')) return void res.end('event: message_stop\ndata: {"type":"message_stop"}\n\n');
      if (req.url?.endsWith('/responses')) return void res.end('data: {"type":"response.completed","response":{}}\n\n');
      res.end('data: [DONE]\n\n');
    });
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(srv.address() as any).port}`, bodies, close: () => srv.close() })));
}

let reg: { url: string; close: () => void };
let server: TestServer;
let admin: Client;
let alice: Client;

async function ask(c: Client, url: string, body: unknown): Promise<AiStreamEvent[]> {
  const res = await fetch(`${server.url}/api/v1${url}`, { method: 'POST', headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (res.headers.get('content-type')?.includes('json')) throw new Error(JSON.stringify({ status: res.status, body: await res.json() }));
  const events: AiStreamEvent[] = [];
  const p = createSseParser((_e, d) => events.push(JSON.parse(d)));
  p.push(await res.text());
  p.end();
  return events;
}
const done = (events: AiStreamEvent[]) => (events.find((e) => e.type === 'done') as Extract<AiStreamEvent, { type: 'done' }>).message;
const lastRequest = async () => (await new Client(server.url).get('/_test/llm/last')).body.last;

beforeAll(async () => {
  reg = await fakeRegistry();
  server = await startServer({ ai: { secretKey: null, mockProvider: true, chatgptAuthUrl: 'http://127.0.0.1:9', claudeCodeRegistry: reg.url } });
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice', { capabilities: ['ai.use'] });
  await admin.put('/admin/ai/settings', { enabled: true, followUps: false, memory: false, autoTitle: false });
});
afterAll(async () => {
  await server.close();
  reg.close();
});

describe('galaxy view', () => {
  it('is set by the admin for everyone and shown to visitors', async () => {
    expect((await admin.get('/admin/settings')).body.settings.galaxyView).toBe('full');
    expect((await new Client(server.url).get('/info')).body.galaxyView).toBe('full');
    expect((await admin.put('/admin/settings', { galaxyView: 'nah' })).status).toBe(400);
    expect((await alice.put('/admin/settings', { galaxyView: 'zoom' })).status).toBe(403);
    expect((await admin.put('/admin/settings', { galaxyView: 'zoom' })).body.settings.galaxyView).toBe('zoom');
    expect((await new Client(server.url).get('/info')).body.galaxyView).toBe('zoom');
    await admin.put('/admin/settings', { galaxyView: 'full' });
  });
});

describe('reasoning levels', () => {
  it('go to OpenAI-compatible servers as reasoning_effort, from the question or the personal default', async () => {
    const conn = (await admin.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${server.url}/api/v1/_test/llm` })).body.connection;
    const models = (await admin.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as any[];
    const reasoner = models.find((m) => m.modelId === 'mock-reasoner');
    expect(reasoner).toMatchObject({ thinking: true, efforts: ['low', 'medium', 'high'] });
    expect(models.find((m) => m.modelId === 'mock-model')).toMatchObject({ thinking: false, efforts: [] });
    await admin.patch(`/admin/ai/models/${reasoner.id}`, { enabled: true, isDefault: true, access: 'all' });
    expect((await alice.get('/ai/config')).body.models.find((m: any) => m.id === reasoner.id).efforts).toEqual(['low', 'medium', 'high']);

    const chat = (await alice.post('/ai/chats', {})).body.chat.id;
    // Personal default: medium.
    const first = done(await ask(alice, `/ai/chats/${chat}/messages`, { parentId: null, content: 'Frage eins' }));
    expect((await lastRequest()).reasoning_effort).toBe('medium');
    // The slider: "high" for this question, stored with it (shown under the question, used again on regenerate).
    await ask(alice, `/ai/chats/${chat}/messages`, { parentId: first.id, content: 'Frage zwei', think: true, effort: 'high' });
    expect((await lastRequest()).reasoning_effort).toBe('high');
    const msgs = (await alice.get(`/ai/chats/${chat}`)).body.chat.messages as any[];
    expect(msgs.find((m) => m.content === 'Frage zwei').extra.options).toEqual({ think: true, effort: 'high' });
    // "max" is more than the model offers: its highest level.
    await ask(alice, `/ai/chats/${chat}/messages`, { parentId: first.id, content: 'Frage drei', effort: 'max' });
    expect((await lastRequest()).reasoning_effort).toBe('high');
    // Off: nothing is sent.
    await ask(alice, `/ai/chats/${chat}/messages`, { parentId: first.id, content: 'Frage vier', think: false, effort: 'high' });
    expect((await lastRequest()).reasoning_effort).toBeUndefined();
    // A changed default.
    await alice.patch('/auth/me/settings', { ai: { effort: 'low' } });
    await ask(alice, `/ai/chats/${chat}/messages`, { parentId: first.id, content: 'Frage fünf' });
    expect((await lastRequest()).reasoning_effort).toBe('low');
    expect((await ask(alice, `/ai/chats/${chat}/messages`, { parentId: first.id, content: 'x', effort: 'extrem' }).catch((e) => e.message)) as string).toContain('400');
  });

  it('are mapped per provider: Anthropic budget, ChatGPT reasoning.effort, Ollama gpt-oss level', async () => {
    const cap = await capture();
    try {
      const req = (o: Partial<StreamRequest>): StreamRequest => ({ model: 'm', system: '', messages: [{ role: 'user', text: 'hi', images: [] }], temperature: null, topP: null, maxTokens: null, contextLength: null, think: true, effort: 'high', ...o });
      const run = async (c: ConnectionConfig, r: StreamRequest) => {
        for await (const _ of streamChat(c, r, new AbortController().signal)) void _;
        return cap.bodies.at(-1);
      };
      const anthropic: ConnectionConfig = { type: 'anthropic', baseUrl: cap.url, apiKey: 'k', headers: {} };
      expect((await run(anthropic, req({}))).thinking).toEqual({ type: 'enabled', budget_tokens: 24_000 });
      expect((await run(anthropic, req({})))?.max_tokens).toBeGreaterThan(24_000);
      expect((await run(anthropic, req({ effort: 'low' }))).thinking.budget_tokens).toBe(2048);
      expect((await run(anthropic, req({ think: false }))).thinking).toBeUndefined();

      const chatgpt: ConnectionConfig = { type: 'chatgpt', baseUrl: cap.url, apiKey: 'k', headers: {} };
      expect((await run(chatgpt, req({ effort: 'max' }))).reasoning).toEqual({ summary: 'auto', effort: 'high' });

      const ollama: ConnectionConfig = { type: 'ollama', baseUrl: cap.url, apiKey: null, headers: {} };
      expect((await run(ollama, req({ model: 'gpt-oss:20b', effort: 'low' }))).think).toBe('low');
      expect((await run(ollama, req({ model: 'qwen3:8b' }))).think).toBe(true);
      expect((await run(ollama, req({ model: 'qwen3:8b', think: false }))).think).toBe(false);
    } finally {
      cap.close();
    }
  });
});

describe('Claude plan: limits and models', () => {
  it('reads both windows from every event, also above 100 %, and keeps the status of the limiting one', () => {
    const at = new Date('2026-10-09T12:00:00Z');
    // Far from the limit: no share at the top, both windows in unifiedWindows.
    let l = mergeLimits(null, { status: 'allowed', rateLimitType: 'five_hour', resetsAt: 1791600000, isUsingOverage: false, unifiedWindows: { five_hour: { utilization: 0.23, resetsAt: 1791600000 }, seven_day: { utilization: 0.41, resetsAt: 1792000000 } } }, at);
    expect(l).toMatchObject({ fiveHour: { utilization: 23, status: 'allowed' }, sevenDay: { utilization: 41, status: 'allowed' } });
    // Over the limit (fractions above 1 occur) and rejected.
    l = mergeLimits(l, { status: 'rejected', rateLimitType: 'five_hour', resetsAt: 1791600000, unifiedWindows: { five_hour: { utilization: 1.05, resetsAt: 1791600000 }, seven_day: { utilization: 0.5, resetsAt: 1792000000 } } }, at);
    expect(l).toMatchObject({ fiveHour: { utilization: 105, status: 'rejected' }, sevenDay: { utilization: 50, status: 'allowed' } });
    // A window of one model family.
    l = mergeLimits(l, { status: 'allowed_warning', rateLimitType: 'seven_day_opus', resetsAt: 1792000000, utilization: 0.8 }, at);
    expect(l?.extra).toEqual([{ label: 'Woche (Opus)', window: { utilization: 80, resetsAt: new Date(1792000000 * 1000).toISOString(), status: 'allowed_warning' } }]);
    // Nothing usable: unchanged.
    expect(mergeLimits(l, { status: 'allowed', rateLimitType: 'overage' }, at)).toBe(l);
  });

  it('reads the usage page of claude.ai (percent, ISO times)', () => {
    const at = new Date('2026-10-09T12:00:00Z');
    const l = limitsFromUsage({ rate_limits_available: true, rate_limits: { five_hour: { utilization: 37, resets_at: '2026-10-09T14:00:00Z' }, seven_day: { utilization: 100, resets_at: '2026-10-13T00:00:00Z' }, seven_day_sonnet: { utilization: 3, resets_at: '2026-10-13T00:00:00Z' }, model_scoped: [{ display_name: 'Fable', utilization: 9, resets_at: '2026-10-13T00:00:00Z' }] } }, at);
    expect(l).toEqual({
      fiveHour: { utilization: 37, resetsAt: '2026-10-09T14:00:00.000Z', status: 'allowed' },
      sevenDay: { utilization: 100, resetsAt: '2026-10-13T00:00:00.000Z', status: 'rejected' },
      extra: [
        { label: 'Woche (Sonnet)', window: { utilization: 3, resetsAt: '2026-10-13T00:00:00.000Z', status: 'allowed' } },
        { label: 'Woche (Fable)', window: { utilization: 9, resetsAt: '2026-10-13T00:00:00.000Z', status: 'allowed' } },
      ],
      updatedAt: at.toISOString(),
    });
    expect(limitsFromUsage({ rate_limits_available: false, rate_limits: null })).toBeNull();
  });

  it('names the models of the account and knows the current ones without asking', () => {
    expect(claudeModelName('claude-opus-4-8')).toBe('Claude Opus 4.8');
    expect(claudeModelName('claude-sonnet-5')).toBe('Claude Sonnet 5');
    expect(claudeModelName('claude-sonnet-4-5-20250929')).toBe('Claude Sonnet 4.5');
    const ids = fallbackModels().map((m) => m.id);
    expect(ids).toEqual(expect.arrayContaining(['opus', 'sonnet', 'claude-opus-5-5', 'claude-opus-4-8', 'claude-sonnet-4-6', 'claude-haiku-4-5', 'claude-fable-5-1']));
    const fromCli = modelsFromCli([
      { value: 'default', displayName: 'Default' },
      { value: 'opus', resolvedModel: 'claude-opus-5-5', supportsEffort: true, supportedEffortLevels: ['low', 'xhigh', 'max'] },
      { value: 'claude-opus-5-5', displayName: 'Opus 5.5', supportsEffort: true },
      { value: 'off', disabled: true },
    ]);
    expect(fromCli).toEqual([
      { id: 'opus', name: 'Claude Opus', vision: true, thinking: true, known: true, efforts: ['low', 'xhigh', 'max'] },
      { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', vision: true, thinking: true, known: true, efforts: ['low', 'xhigh', 'max'] },
    ]);
  });

  it('syncs all models of the account and refreshes the limits on request, through the CLI', async () => {
    await admin.post('/admin/ai/claude-code/install');
    for (let i = 0; i < 100 && (await admin.get('/admin/ai/claude-code')).body.installing; i++) await new Promise((r) => setTimeout(r, 100));
    const me = (await admin.get('/auth/me')).body.user.id;
    const conn = (await admin.post('/admin/ai/connections', { name: 'Claude', type: 'claude-code', baseUrl: 'https://claude.ai', ownerId: me })).body.connection;

    // Not signed in: the known models, and no limits to fetch.
    const before = (await admin.post(`/admin/ai/connections/${conn.id}/sync`)).body.models.map((m: any) => m.modelId);
    expect(before).toEqual(expect.arrayContaining(['opus', 'claude-opus-5-5', 'claude-sonnet-4-5']));
    expect((await admin.post(`/admin/ai/connections/${conn.id}/claude/usage`)).status).toBe(400);
    for (const m of (await admin.get('/admin/ai')).body.models.filter((m: any) => m.connectionId === conn.id)) await admin.del(`/admin/ai/models/${m.id}`);

    await admin.post(`/admin/ai/connections/${conn.id}/claude/login/start`);
    expect((await admin.post(`/admin/ai/connections/${conn.id}/claude/login/complete`, { code: 'mock-code' })).status).toBe(200);
    const models = (await admin.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as any[];
    expect(models.find((m) => m.modelId === 'claude-opus-4-8')).toMatchObject({ displayName: 'Claude Opus 4.8', efforts: ['low', 'medium', 'high', 'max'] });
    // The control session: no question asked, nonessential traffic allowed, telemetry not.
    const control = JSON.parse(fs.readFileSync(path.join(server.dataDir, 'claude-code', 'accounts', conn.id, '.mock-control.json'), 'utf8'));
    expect(control.env).not.toContain('CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC');
    expect(control.env).toEqual(expect.arrayContaining(['DISABLE_TELEMETRY', 'CLAUDE_CONFIG_DIR']));
    expect(control.args).not.toContain('--model');

    const usage = await admin.post(`/admin/ai/connections/${conn.id}/claude/usage`);
    expect(usage.status).toBe(200);
    expect(usage.body.connection.oauth.limits).toMatchObject({ fiveHour: { utilization: 37 }, sevenDay: { utilization: 12.5 }, extra: [{ label: 'Woche (Opus)', window: { utilization: 4 } }] });
    expect((await alice.post(`/admin/ai/connections/${conn.id}/claude/usage`)).status).toBe(403);

    // Levels: "max" where the model offers it, else its highest.
    const opus48 = models.find((m) => m.modelId === 'claude-opus-4-8');
    const sonnet = models.find((m) => m.modelId === 'sonnet');
    for (const m of [opus48, sonnet]) await admin.patch(`/admin/ai/models/${m.id}`, { enabled: true });
    const chat = (await admin.post('/ai/chats', {})).body.chat.id;
    const lastArgs = () => JSON.parse(fs.readFileSync(path.join(server.dataDir, 'claude-code', 'accounts', conn.id, '.mock-last.json'), 'utf8')).args as string[];
    const effortArg = () => lastArgs()[lastArgs().indexOf('--effort') + 1];
    const a = done(await ask(admin, `/ai/chats/${chat}/messages`, { parentId: null, content: 'Hallo', modelId: opus48.id, effort: 'max' }));
    expect(effortArg()).toBe('max');
    expect(a.reasoning).toBe('Ich denke nach.');
    await ask(admin, `/ai/chats/${chat}/messages`, { parentId: a.id, content: 'Und?', modelId: sonnet.id, effort: 'max' });
    expect(effortArg()).toBe('high');
    // The answer's event carries both windows.
    const limits = (await admin.get('/admin/ai')).body.connections.find((c: any) => c.id === conn.id).oauth.limits;
    expect(limits).toMatchObject({ fiveHour: { utilization: 42 }, sevenDay: { utilization: 13 } });
  });
});
