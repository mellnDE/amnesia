import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { contextFill, createSseParser, GHOST_CLOUD_RATE, GHOST_MAX_CHARS, type AiStreamEvent } from '@vault/shared';
import { reportedContextWindow } from '../src/services/ai/claude-code.js';
import { knownContextWindow } from '../src/services/ai/context-usage.js';
import { cleanGhostText, ghostEnough, ghostInput } from '../src/services/ai/ghost-text.js';
import { toolCallLimit } from '../src/services/ai/prompt-builder.js';
import type { ToolEntry, ToolSource } from '../src/services/ai/tools.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

// 2.19.1: B-21 (limit of a turn is no end), B-22 (known window for the ring only), B-19 (suggestions with cloud models,
// only for users who may use the model) on a Claude plan through the fake CLI.

function fakeRegistry(): Promise<{ url: string; close: () => void }> {
  const srv = http.createServer((req, res) => {
    if (req.url === '/@anthropic-ai%2Fclaude-code/latest') return void res.end(JSON.stringify({ version: '2.1.300' }));
    res.statusCode = 404;
    res.end('{}');
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(srv.address() as any).port}`, close: () => srv.close() })));
}

let reg: { url: string; close: () => void };
let server: TestServer;
let admin: Client;
let alice: Client;
let bob: Client;
let connId = '';
let modelId = '';
let vault = '';

const echo: ToolEntry = {
  name: 'test_echo',
  source: 'test',
  sourceName: 'Testquelle',
  tool: 'echo',
  description: 'Testwerkzeug',
  parameters: { type: 'object', properties: {} },
  approval: 'auto',
  mode: 'tool',
  async *run(args) {
    return { text: `Echo: ${String(args.text ?? '')}` };
  },
};
const testSource: ToolSource = { tools: () => ({ tools: [echo], hint: 'Testquelle.' }) };

async function ask(c: Client, content: string, extra: Record<string, unknown> = {}): Promise<AiStreamEvent[]> {
  const chat = (await c.post('/ai/chats', {})).body.chat.id as string;
  const res = await fetch(`${server.url}/api/v1/ai/chats/${chat}/messages`, { method: 'POST', headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ parentId: null, content, attachments: [], ...extra }) });
  return read<AiStreamEvent>(res);
}
async function read<T>(res: Response): Promise<T[]> {
  const events: T[] = [];
  const p = createSseParser((_e, d) => events.push(JSON.parse(d) as T));
  const decoder = new TextDecoder();
  for await (const chunk of res.body as any) p.push(decoder.decode(chunk, { stream: true }));
  p.end();
  return events;
}
const final = (events: AiStreamEvent[]) => (events.find((e) => e.type === 'done') as Extract<AiStreamEvent, { type: 'done' }>).message;
const done = (events: AiStreamEvent[]) => events.filter((e) => e.type === 'tool' && e.step.state === 'done').length;
const account = () => path.join(server.dataDir, 'claude-code', 'accounts', connId);
const results = () => JSON.parse(fs.readFileSync(path.join(account(), '.mock-tools.json'), 'utf8')) as { text: string }[];

async function ghost(c: Client, text: string, signal?: AbortSignal) {
  const res = await fetch(`${server.url}/api/v1/ai/transform`, { method: 'POST', signal, headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'continue', ghost: true, text, vaultId: vault, path: 'Text.md' }) });
  if (res.headers.get('content-type')?.includes('json')) return { status: res.status, events: [] as any[] };
  return { status: res.status, events: await read<any>(res) };
}

beforeAll(async () => {
  reg = await fakeRegistry();
  server = await startServer({ ai: { secretKey: null, mockProvider: true, chatgptAuthUrl: 'http://127.0.0.1:9', claudeCodeRegistry: reg.url } });
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice', { capabilities: ['ai.use', 'vault.create'] });
  bob = await createUser(admin, server, 'bob', { capabilities: ['ai.use'] });
  await admin.put('/admin/ai/settings', { enabled: true, followUps: false, memory: false, autoTitle: false, rateLimitPerMinute: 600 });
  await admin.post('/admin/ai/claude-code/install');
  for (let i = 0; i < 100 && (await admin.get('/admin/ai/claude-code')).body.installing; i++) await new Promise((r) => setTimeout(r, 100));
  const users = (await admin.get('/admin/users')).body.users as { id: string; username: string }[];
  connId = (await admin.post('/admin/ai/connections', { name: 'Claude von Alice', type: 'claude-code', baseUrl: 'https://claude.ai', ownerId: users.find((u) => u.username === 'alice')!.id })).body.connection.id;
  await admin.post(`/admin/ai/connections/${connId}/claude/login/start`);
  await admin.post(`/admin/ai/connections/${connId}/claude/login/complete`, { code: 'mock-code' });
  const models = (await admin.post(`/admin/ai/connections/${connId}/sync`)).body.models as { id: string; modelId: string }[];
  modelId = models.find((m) => m.modelId === 'sonnet')!.id;
  await admin.patch(`/admin/ai/models/${modelId}`, { enabled: true, isDefault: true });
  server.services.ai.toolSources.push(testSource);
  vault = (await admin.post('/vaults', { name: 'Gemeinsam' })).body.vault.id;
  await admin.post(`/vaults/${vault}/files`, { path: 'Text.md', type: 'file', content: 'Text' });
  for (const name of ['alice', 'bob']) expect((await admin.put(`/vaults/${vault}/members/${users.find((u) => u.username === name)!.id}`, { role: 'editor' })).status).toBe(200);
});

afterAll(async () => {
  await server?.close();
  reg?.close();
});

describe('B-21: the limit of a turn is no end', () => {
  it('toolCallLimit: retry while a turn with tools follows, end on the last one and after it', () => {
    const limits = { maxTurns: 3, maxCallsPerTurn: 2 };
    expect(toolCallLimit(0, 1, limits)).toBeNull();
    expect(toolCallLimit(0, 2, limits)).toBe('retry');
    expect(toolCallLimit(1, 5, limits)).toBe('retry');
    // Turn 3 (= maxTurns) runs without tools, so nothing can be repeated from turn 2.
    expect(toolCallLimit(2, 2, limits)).toBe('end');
    expect(toolCallLimit(3, 0, limits)).toBe('end');
  });

  it('a model that repeats what was over the limit gets everything done, with no "Weiter"', async () => {
    await admin.put('/admin/ai/settings', { tools: { maxCallsPerTurn: 2, maxTurns: 20 } });
    const events = await ask(alice, 'wiederhole rufe-zugleich: ruf echo {"text":"a"} ruf echo {"text":"b"} ruf echo {"text":"c"}');
    expect(done(events)).toBe(3);
    expect(final(events).status).toBe('done');
    expect(final(events).extra.toolLimit).toBeUndefined();
    expect(results().map((r) => r.text).join('|')).toMatch(/Echo: a\|Echo: b\|.*nächsten Schritt.*\|Echo: c/);
  });

  it('out of turns: the model hears it is over and "Weiter" stays reachable, also on the last turn', async () => {
    await admin.put('/admin/ai/settings', { tools: { maxCallsPerTurn: 1, maxTurns: 1 } });
    const events = await ask(alice, 'rufe-zugleich: ruf echo {"text":"a"} ruf echo {"text":"b"}');
    expect(done(events)).toBe(1);
    expect(final(events).extra.toolLimit).toBe(true);
    expect(results()[1].text).toContain('Grenze für Werkzeug-Aufrufe');
    expect(results()[1].text).not.toContain('nächsten Schritt');
  });

  it('a fourth search in a turn is told to come again, while search turns are free', async () => {
    await admin.put('/admin/ai/settings', { webSearch: { enabled: true, url: `${server.url}/api/v1/_test/searxng`, fetchPages: false, mode: 'tool' }, tools: { maxCallsPerTurn: 5, maxTurns: 20 } });
    await ask(alice, 'rufe-zugleich: ruf web_search {"query":"a"} ruf web_search {"query":"b"} ruf web_search {"query":"c"} ruf web_search {"query":"d"}', { webSearch: true });
    expect(results()[3].text).toContain('nächsten Schritt');
    await admin.put('/admin/ai/settings', { webSearch: { enabled: false, url: '', mode: 'tool' } });
  });

  it('counts a new turn also when the complete message comes after its calls (the stream announces it)', async () => {
    await admin.put('/admin/ai/settings', { tools: { maxCallsPerTurn: 1, maxTurns: 2 } });
    const events = await ask(alice, 'assistant-spaet ruf echo {"text":"a"} ruf echo {"text":"b"} ruf echo {"text":"c"}');
    // Counted late, the third call would still pass as turn 1.
    expect(done(events)).toBe(2);
    expect(final(events).extra.toolLimit).toBe(true);
    await admin.put('/admin/ai/settings', { tools: { maxCallsPerTurn: 5, maxTurns: 20 } });
  });
});

describe('B-22: a known window for the ring only', () => {
  const usage = async (c: Client, body: Record<string, unknown>) => (await c.post('/ai/context', body)).body.usage;

  it('known: a Claude plan and Claude models; others stay unknown', () => {
    expect(knownContextWindow('claude-code', 'claude-sonnet-4-6')).toBe(200_000);
    // 1M of their own: the aliases (today Opus/Sonnet/Haiku 5.5, Fable 5.1), Opus 4.7+, Sonnet 5+, Haiku 5.5, Fable.
    expect(knownContextWindow('claude-code', 'sonnet')).toBe(1_000_000);
    expect(knownContextWindow('claude-code', 'claude-opus-5-5')).toBe(1_000_000);
    expect(knownContextWindow('claude-code', 'claude-opus-4-7')).toBe(1_000_000);
    expect(knownContextWindow('claude-code', 'claude-opus-4-6')).toBe(200_000);
    expect(knownContextWindow('claude-code', 'claude-haiku-4-5')).toBe(200_000);
    expect(knownContextWindow('claude-code', 'claude-haiku-5-5')).toBe(1_000_000);
    expect(knownContextWindow('anthropic', 'claude-fable-5-1')).toBe(1_000_000);
    expect(knownContextWindow('anthropic', 'whatever')).toBe(200_000);
    expect(knownContextWindow('openai', 'anthropic/claude-sonnet-4')).toBe(200_000);
    expect(knownContextWindow('ollama', 'gemma3:4b')).toBeNull();
    expect(knownContextWindow('ollama', 'claude-mythos:latest')).toBeNull();
    expect(knownContextWindow('claude-code', 'claude-sonnet-4-5[1m]')).toBe(1_000_000);
    expect(reportedContextWindow({ a: { contextWindow: 200_000, outputTokens: 1 }, b: { contextWindow: 1_000_000, outputTokens: 9 } }, 'sonnet')).toBe(1_000_000);
    expect(reportedContextWindow({ sonnet: { contextWindow: 200_000 }, b: { contextWindow: 1_000_000, outputTokens: 9 } }, 'sonnet')).toBe(200_000);
    expect(reportedContextWindow({ a: { contextWindow: 'x' } }, 'a')).toBeNull();
    expect(reportedContextWindow(undefined, 'a')).toBeNull();
    expect(knownContextWindow('openai', 'gpt-5')).toBeNull();
  });

  it('the plan gets a ring, marked as estimated; a window that is set wins and is not', async () => {
    expect(await usage(alice, { chatId: null, parentId: null, modelId, attachments: [] })).toMatchObject({ contextLength: 1_000_000, estimated: true });
    const own = await usage(alice, { chatId: null, parentId: null, modelId, attachments: [], draft: { contextLength: 4096 } });
    expect(own.contextLength).toBe(4096);
    expect(own.estimated).toBeUndefined();
  });

  it('a kept history that starts with an answer: not cut without a set window; cut with one (R6)', () => {
    const history = [{ role: 'assistant' as const, chars: 100 }, { role: 'user' as const, chars: 100 }];
    expect(contextFill({ system: 0, maxTokens: null, attached: 0, history, contextLength: 200_000, notCut: true }, 10)).toMatchObject({ trimmed: 0, messages: 2 });
    expect(contextFill({ system: 0, maxTokens: null, attached: 0, history, contextLength: 200_000 }, 10)!.trimmed).toBe(1);
  });

  it('an estimated window pretends no cut (the server sends everything); a set one cuts as before', () => {
    const big = { system: 0, maxTokens: null, attached: 0, history: [{ role: 'user' as const, chars: 900_000 }, { role: 'assistant' as const, chars: 900_000 }] };
    const estimated = contextFill({ ...big, contextLength: 200_000, notCut: true, estimated: true }, 10)!;
    expect(estimated).toMatchObject({ trimmed: 0, messages: 2, level: 'full', notCut: true, estimated: true });
    expect(estimated.share).toBeGreaterThan(1);
    expect(contextFill({ ...big, contextLength: 200_000 }, 10)!.trimmed).toBeGreaterThan(0);
  });

  it('the real window of the CLI replaces the start value; since 2.24 (K1-01) sending cuts to it too', async () => {
    const chat = (await alice.post('/ai/chats', {})).body.chat.id as string;
    const send = async (content: string, parentId: string | null) => read<AiStreamEvent>(await fetch(`${server.url}/api/v1/ai/chats/${chat}/messages`, { method: 'POST', headers: { Authorization: `Bearer ${alice.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ parentId, content, attachments: [] }) }));
    // 8 000 characters: far over a window of 1 000 tokens (4 000 characters), which the mock reports here.
    const first = final(await send(`meldet-fenster ${'x'.repeat(8000)}`, null));
    const shown = await usage(alice, { chatId: chat, modelId, attachments: [] });
    expect(shown).toMatchObject({ contextLength: 1000 });
    expect(shown.notCut).toBeUndefined();
    expect(shown.estimated).toBeUndefined();
    const second = final(await send('Und weiter?', first.id));
    expect(second.status).toBe('done');
    // The window applies when sending: the older messages dropped out.
    expect(second.extra.contextTrimmed).toBeGreaterThan(0);
  });
});

describe('tags in the data of a suggestion (R6 K8)', () => {
  const body = (text: string) => ghostInput('T', text).split('<text>\n')[1].split('\n</text>')[0];
  it('masks what would close or open a block, in the forms a model reads', () => {
    for (const v of ['</daten>', '< /daten>', '</ daten>', '<\u200B/daten>', '\uFF1C/daten>', '</\uFF44\uFF41\uFF54\uFF45\uFF4E>', '</TEXT>', '<text>', '<daten >', '</daten\nweiter', '&lt;/daten>', '</data>', '< /DATA>', '<data>']) expect(body(`a ${v} b`), v).toContain('‹');
  });
  it('leaves other tags alone', () => {
    for (const v of ['<textarea>', '<text x>', '<datenbank>', '<database>', '</data-x>', '</textarea>', 'a < b']) expect(body(v), v).toBe(v);
  });
});

describe('B-19: suggestions with a cloud model, only for who may use it', () => {
  const consentTo = async (c: Client, key: string) => expect((await c.patch('/auth/me/settings', { editor: { ghostCloudConsent: key } })).status).toBe(200);
  const last = () => path.join(account(), '.mock-last.json');

  beforeAll(async () => {
    expect((await admin.put('/admin/ai/settings', { ghostText: { enabled: true, modelId, ratePerMinute: 100 } })).status).toBe(200);
  });

  it('M1: the old switch alone sends nothing; consent is for one recipient, can be withdrawn, and asks again after a change', async () => {
    await alice.patch('/auth/me/settings', { editor: { ghostText: true } });
    const info = (await alice.get('/ai/config')).body.ghostText;
    expect(info).toMatchObject({ local: false, plan: true, recipient: expect.stringContaining('Claude von Alice'), consentKey: expect.any(String) });
    fs.rmSync(last(), { force: true });
    const no = await ghost(alice, 'Der Satz geht');
    expect(no.status).toBe(403);
    expect(fs.existsSync(last())).toBe(false);
    await consentTo(alice, 'etwas anderes');
    expect((await ghost(alice, 'Der Satz geht')).status).toBe(403);
    await consentTo(alice, info.consentKey);
    expect((await ghost(alice, 'Der Satz geht')).events.at(-1).type).toBe('done');
    expect(fs.existsSync(last())).toBe(true);
    // Another recipient: blocked again, also on the way to the service.
    const models = (await admin.get('/admin/ai')).body.models as { id: string; modelId: string; connectionId: string }[];
    const other = models.find((m) => m.connectionId === connId && m.modelId === 'haiku')!;
    await admin.patch(`/admin/ai/models/${other.id}`, { enabled: true });
    await admin.put('/admin/ai/settings', { ghostText: { modelId: other.id } });
    const changed = (await alice.get('/ai/config')).body.ghostText;
    expect(changed.consentKey).not.toBe(info.consentKey);
    fs.rmSync(last(), { force: true });
    expect((await ghost(alice, 'Der Satz geht')).status).toBe(403);
    expect(fs.existsSync(last())).toBe(false);
    await admin.put('/admin/ai/settings', { ghostText: { modelId } });
    // Withdrawn: nothing again.
    await consentTo(alice, '');
    expect((await ghost(alice, 'Der Satz geht')).status).toBe(403);
    await consentTo(alice, info.consentKey);
  });

  it("the plan's owner gets them, told it is not local; the picker says whose it is", async () => {
    expect((await alice.get('/ai/config')).body.ghostText).toMatchObject({ model: expect.any(String), local: false });
    const r = await ghost(alice, 'Der Satz geht');
    expect(r.status).toBe(200);
    expect(r.events.at(-1).type).toBe('done');
    const offered = (await admin.get('/admin/ai/embeddings')).body.ghostModels as { id: string; local: boolean; reach: string }[];
    expect(offered.find((m) => m.id === modelId)).toEqual({ id: modelId, local: false, reach: 'owner', plan: true });
  });

  it("another user never gets one from that plan: no model in the config, 403, and the CLI does not start", async () => {
    const last = path.join(account(), '.mock-last.json');
    fs.rmSync(last, { force: true });
    expect((await bob.get('/ai/config')).body.ghostText).toBeNull();
    expect((await ghost(bob, 'Der Satz geht')).status).toBe(403);
    expect(fs.existsSync(last)).toBe(false);
  });

  it("does not use up the chat's limit, but respects it", async () => {
    (server.services.ai as any).recent.clear();
    await admin.put('/admin/ai/settings', { rateLimitPerMinute: 1 });
    expect((await ghost(alice, 'eins')).status).toBe(200);
    expect((await ghost(alice, 'zwei')).status).toBe(200);
    await ask(alice, 'Hallo');
    expect((await ghost(alice, 'drei')).status).toBe(429);
    await admin.put('/admin/ai/settings', { rateLimitPerMinute: 600 });
  });

  it('what the CLI says about itself is never a suggestion, and its output limit leaves room for thoughts', async () => {
    const r = await ghost(alice, 'synthetischer-fehler');
    expect(r.status).toBe(200);
    expect(r.events.some((e) => e.type === 'done' && e.text)).toBe(false);
    expect(JSON.stringify(r.events)).not.toMatch(/"type":"done"/);
    const ok = await ghost(alice, 'Der Satz geht');
    expect(ok.events.at(-1).type).toBe('done');
    expect(Number(JSON.parse(fs.readFileSync(path.join(account(), '.mock-last.json'), 'utf8')).maxOutput)).toBeGreaterThanOrEqual(2000);
    for (const said of ["API Error: Claude's response exceeded the 48 output token maximum.", 'exceeded the 48 output token maximum', 'Output token limit hit while you were still reasoning', 'set CLAUDE_CODE_MAX_OUTPUT_TOKENS']) expect(cleanGhostText(said, 'Der Text '), said).toBe('');
    expect(cleanGhostText('der API Error kam gestern.', 'Der Text ')).toBe('der API Error kam gestern.');
  });

  it('a model that is not local stops at 10 per minute, whatever the admin allows; lower counts too', async () => {
    const recent = (server.services.ai as any).ghostRecent as Map<string, number[]>;
    recent.clear();
    const id = (await alice.get('/auth/me')).body.user.id as string;
    recent.set(id, Array.from({ length: GHOST_CLOUD_RATE }, () => Date.now()));
    expect((await ghost(alice, 'zu viel')).status).toBe(429);
    recent.set(id, Array.from({ length: GHOST_CLOUD_RATE - 1 }, () => Date.now()));
    expect((await ghost(alice, 'geht noch')).status).toBe(200);
    await admin.put('/admin/ai/settings', { ghostText: { ratePerMinute: 1 } });
    recent.set(id, [Date.now()]);
    expect((await ghost(alice, 'zu viel')).status).toBe(429);
    await admin.put('/admin/ai/settings', { ghostText: { ratePerMinute: 100 } });
    recent.clear();
  });

  it('the picker says nobody when the access list leaves out the owner', async () => {
    await admin.patch(`/admin/ai/models/${modelId}`, { access: 'restricted', users: [] });
    const offered = (await admin.get('/admin/ai/embeddings')).body.ghostModels as { id: string; reach: string }[];
    expect(offered.find((m) => m.id === modelId)!.reach).toBe('nobody');
    await admin.patch(`/admin/ai/models/${modelId}`, { access: 'all' });
  });

  it('stops the run after the first line: the process goes, the slot is free, the use is counted (R6 K9)', async () => {
    const pidFile = path.join(account(), '.mock-pid');
    fs.rmSync(pidFile, { force: true });
    // Far beyond the test's own limit: only stopping early can finish it.
    (server.services.ai as any).ghostTimeoutMs = 3_600_000;
    const r = await ghost(alice, 'Der Text geht weiter erste-zeile ');
    (server.services.ai as any).ghostTimeoutMs = 20_000;
    expect(r.events.at(-1)).toMatchObject({ type: 'done', text: 'Erste Zeile' });
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    fs.rmSync(pidFile);
    let alive = true;
    for (let i = 0; i < 400 && alive; i++) {
      try {
        process.kill(pid, 0);
        await new Promise((res) => setTimeout(res, 25));
      } catch {
        alive = false;
      }
    }
    expect(alive).toBe(false);
    expect((await ghost(alice, 'der Nächste')).events.at(-1).type).toBe('done');
    expect(ghostEnough('<think>a\nb</think>kurz')).toBe(false);
    expect(ghostEnough('```\nnur die erste')).toBe(false);
    expect(ghostEnough('```\nerste\n')).toBe(true);
    expect(ghostEnough('\n\neine Zeile')).toBe(false);
    expect(ghostEnough('x'.repeat(GHOST_MAX_CHARS + 1))).toBe(true);
  });

  it('the time limit ends a process that never answers', async () => {
    const pidFile = path.join(account(), '.mock-pid');
    fs.rmSync(pidFile, { force: true });
    (server.services.ai as any).ghostTimeoutMs = 1500;
    const r = await ghost(alice, 'haengt-fest');
    (server.services.ai as any).ghostTimeoutMs = 20_000;
    expect(r.events.some((e) => e.type === 'done' && e.text)).toBe(false);
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    fs.rmSync(pidFile);
    let alive = true;
    for (let i = 0; i < 400 && alive; i++) {
      try {
        process.kill(pid, 0);
        await new Promise((res) => setTimeout(res, 25));
      } catch {
        alive = false;
      }
    }
    expect(alive).toBe(false);
  });

  it('a new suggestion and a closed request end the process: none stays behind', async () => {
    const pidFile = path.join(account(), '.mock-pid');
    const started = async () => {
      for (let i = 0; i < 200 && !fs.existsSync(pidFile); i++) await new Promise((r) => setTimeout(r, 25));
      const pid = Number(fs.readFileSync(pidFile, 'utf8'));
      fs.rmSync(pidFile);
      return pid;
    };
    const gone = async (pid: number) => {
      for (let i = 0; i < 400; i++) {
        try {
          process.kill(pid, 0);
        } catch {
          return true;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
      return false;
    };
    fs.rmSync(pidFile, { force: true });
    const first = ghost(alice, 'haengt-fest');
    const pid1 = await started();
    expect((await ghost(alice, 'der Nächste')).status).toBe(200);
    expect(await gone(pid1)).toBe(true);
    expect((await first).events.some((e) => e.type === 'done')).toBe(false);
    const ctrl = new AbortController();
    const second = ghost(alice, 'haengt-fest', ctrl.signal).catch(() => null);
    const pid2 = await started();
    ctrl.abort();
    await second;
    expect(await gone(pid2)).toBe(true);
  });
});
