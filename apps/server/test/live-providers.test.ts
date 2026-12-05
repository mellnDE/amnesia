import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LIVE_IN_RATE, type LiveServerMessage } from '@vault/shared';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/**
 * 2.18.0-beta.3: the live mode with every kind of connection, as the chosen (thorough) model and as the fast one
 * (router): Claude Code (fake CLI), the ChatGPT plan (fake Responses API) and Ollama (a fake server here).
 */

let server: TestServer;
let admin: Client;
let alice: Client;
let reg: { url: string; close: () => void };
let ollama: { url: string; close: () => void };
/** Requests the fake Ollama got: warm-ups (no messages) and chats; `closed` when the client hung up early. */
const ollamaCalls: { body: any; closed: boolean }[] = [];
const ids: Record<string, string> = {};

function fakeRegistry(): Promise<{ url: string; close: () => void }> {
  const srv = http.createServer((req, res) => {
    if (req.url === '/@anthropic-ai%2Fclaude-code/latest') return void res.end(JSON.stringify({ version: '2.1.300' }));
    res.statusCode = 404;
    res.end('{}');
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(srv.address() as any).port}`, close: () => srv.close() })));
}

/**
 * Ollama as far as the live mode needs it: /api/tags (qwen3:4b thinks, ministral not), /api/chat with an empty
 * `messages` (loads the model), else streamed NDJSON: thoughts when asked to think, the router's word, or words of an
 * answer ("lang" in the question: slowly, for an interruption).
 */
function fakeOllama(): Promise<{ url: string; close: () => void }> {
  const srv = http.createServer((req, res) => {
    if (req.url === '/api/tags') return void res.end(JSON.stringify({ models: [{ name: 'qwen3:4b', capabilities: ['completion', 'thinking'] }, { name: 'ministral:3b', capabilities: ['completion'] }] }));
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', async () => {
      const body = JSON.parse(raw || '{}');
      const call = { body, closed: false };
      ollamaCalls.push(call);
      res.on('close', () => (call.closed = !res.writableFinished));
      if (!body.messages?.length) return void res.end(JSON.stringify({ model: body.model, done: true, done_reason: 'load' }));
      const sys = body.messages.find((m: any) => m.role === 'system')?.content ?? '';
      const q = String(body.messages.filter((m: any) => m.role === 'user').at(-1)?.content ?? '');
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      const line = (o: unknown) => res.write(`${JSON.stringify(o)}\n`);
      if (sys.includes('Du sortierst gesprochene Fragen')) {
        line({ message: { role: 'assistant', content: /erklär/i.test(q) ? 'SCHWER' : 'EINFACH' }, done: false });
      } else {
        if (body.think === true) line({ message: { role: 'assistant', content: '', thinking: 'Ich überlege kurz. ' }, done: false });
        const words = `Antwort von ${body.model}: Das ist eine kurze Antwort.`.split(/(?<= )/);
        for (const w of /lang/i.test(q) ? [...words, ...words, ...words, ...words] : words) {
          if (res.destroyed) return;
          line({ message: { role: 'assistant', content: w }, done: false });
          await new Promise((r) => setTimeout(r, /lang/i.test(q) ? 150 : 5));
        }
      }
      line({ message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop', prompt_eval_count: 12, eval_count: 9 });
      res.end();
    });
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(srv.address() as any).port}`, close: () => srv.close() })));
}

/** A live connection (as in live.test.ts): JSON messages, audio bytes per seq, one utterance at a time. */
async function connect(token: string, hello: Record<string, unknown> = {}) {
  const ws = new WebSocket(server.url.replace(/^http/, 'ws') + '/live');
  ws.binaryType = 'arraybuffer';
  const msgs: LiveServerMessage[] = [];
  const audio = new Map<number, number>();
  let closed = false;
  ws.onmessage = (e) => {
    if (typeof e.data === 'string') msgs.push(JSON.parse(e.data));
    else {
      const buf = Buffer.from(e.data as ArrayBuffer);
      audio.set(buf.readUInt32BE(0), (audio.get(buf.readUInt32BE(0)) ?? 0) + buf.length - 4);
    }
  };
  ws.onclose = () => (closed = true);
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error('ws error'));
  });
  const send = (m: unknown) => ws.send(JSON.stringify(m));
  const until = async <T>(pick: () => T | undefined | null | false, ms = 10_000): Promise<T> => {
    const end = Date.now() + ms;
    for (;;) {
      const v = pick();
      if (v) return v;
      if (Date.now() > end) throw new Error(`timeout; got ${JSON.stringify(msgs.map((m) => (m.type === 'error' ? `error: ${m.message}` : m.type)))}`);
      await new Promise((r) => setTimeout(r, 30));
    }
  };
  const find = <K extends LiveServerMessage['type']>(type: K, from = 0) => msgs.slice(from).find((m) => m.type === type) as Extract<LiveServerMessage, { type: K }> | undefined;
  send({ type: 'hello', token, chatId: null, modelId: null, ...hello });
  await until(() => find('ready'));
  const say = () => {
    const from = msgs.length;
    send({ type: 'speech_start' });
    const pcm = Buffer.alloc(LIVE_IN_RATE * 2);
    for (let i = 0; i < pcm.length; i += 3200) ws.send(pcm.subarray(i, i + 3200));
    send({ type: 'turn_end', prosody: null, frames: [] });
    return from;
  };
  const turn = async () => {
    const from = say();
    const done = await until(() => find('answer_done', from));
    return { from, done, route: find('route', from) };
  };
  const bye = async () => {
    send({ type: 'bye' });
    await until(() => closed);
  };
  return { msgs, audio, send, until, find, say, turn, bye };
}

const voiceNext = (texts: string[]) => new Client(server.url).post('/_test/voice/next', { texts, reset: true });

beforeAll(async () => {
  reg = await fakeRegistry();
  ollama = await fakeOllama();
  server = await startServer({ ai: { secretKey: null, mockProvider: true, chatgptAuthUrl: 'http://127.0.0.1:9', claudeCodeRegistry: reg.url } });
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice', { capabilities: ['ai.use'] });
  await admin.put('/admin/ai/settings', {
    enabled: true,
    followUps: false,
    memory: false,
    autoTitle: false,
    rateLimitPerMinute: 600,
    voice: { enabled: true, sttEngine: 'server', ttsEngine: 'server', tone: 'neutral', url: `${server.url}/api/v1/_test/voice/v1`, sttModel: 'mock-stt', ttsModel: 'mock-tts', voices: '', fillers: false, backchannels: false },
  });
  const enable = async (connId: string, modelId: string, patch: Record<string, unknown> = {}) => {
    const models = (await admin.post(`/admin/ai/connections/${connId}/sync`)).body.models as { id: string; modelId: string }[];
    const m = models.find((x) => x.modelId === modelId)!;
    await admin.patch(`/admin/ai/models/${m.id}`, { enabled: true, access: 'all', ...patch });
    return m.id;
  };
  // Claude Code (the plan of alice, fake CLI).
  await admin.post('/admin/ai/claude-code/install');
  for (let i = 0; i < 100 && (await admin.get('/admin/ai/claude-code')).body.installing; i++) await new Promise((r) => setTimeout(r, 100));
  const aliceId = (await admin.get('/admin/users')).body.users.find((u: any) => u.username === 'alice').id;
  const claude = (await admin.post('/admin/ai/connections', { name: 'Claude', type: 'claude-code', baseUrl: 'https://claude.ai', ownerId: aliceId })).body.connection.id;
  await admin.post(`/admin/ai/connections/${claude}/claude/login/start`);
  expect((await admin.post(`/admin/ai/connections/${claude}/claude/login/complete`, { code: 'mock-code' })).status).toBe(200);
  ids.claude = claude;
  ids.sonnet = await enable(claude, 'sonnet', { thinking: true, isDefault: true });
  ids.haiku = await enable(claude, 'haiku');
  // The ChatGPT plan (signed in by hand, as in pack2170).
  const chatgpt = (await admin.post('/admin/ai/connections', { name: 'ChatGPT', type: 'chatgpt', baseUrl: `${server.url}/api/v1/_test/chatgpt/v1` })).body.connection.id;
  const ai = server.services.ai as any;
  server.services.db.run('UPDATE ai_connections SET api_key_enc = ? WHERE id = ?', ai.secrets.encrypt(JSON.stringify({ accessToken: 'tok', refreshToken: 'r', expiresAt: Date.now() + 3600_000 })), chatgpt);
  ids.gpt = await enable(chatgpt, 'gpt-mock');
  // Ollama.
  const oll = (await admin.post('/admin/ai/connections', { name: 'Ollama', type: 'ollama', baseUrl: ollama.url })).body.connection.id;
  ids.qwen = await enable(oll, 'qwen3:4b', { thinking: true });
  ids.ministral = await enable(oll, 'ministral:3b');
});
afterAll(async () => {
  await server?.close();
  reg?.close();
  ollama?.close();
});

describe('live mode per connection (beta.3)', () => {
  it('Claude Code speaks: thinking off as --effort low, the cap, the costs; an interruption ends the CLI', async () => {
    await voiceNext(['Hallo Claude, wie geht es?', 'Erzähl mir langsam eine Geschichte.']);
    const c = await connect(alice.token!, { modelId: ids.sonnet, options: { think: true, effort: 'high' } });
    const { done } = await c.turn();
    expect(done.content.length).toBeGreaterThan(0);
    expect(done.meta).toMatchObject({ modelId: ids.sonnet });
    const segments = c.msgs.filter((m): m is Extract<LiveServerMessage, { type: 'segment' }> => m.type === 'segment');
    expect(segments.length).toBeGreaterThan(0);
    expect(c.audio.get(segments[0].seq)).toBeGreaterThan(0);
    const last = server.services.ai as any;
    const fs = await import('node:fs');
    const path = await import('node:path');
    const call = JSON.parse(fs.readFileSync(path.join(server.dataDir, 'claude-code', 'accounts', ids.claude, '.mock-last.json'), 'utf8'));
    // The input said "think hard": the live mode overrules it (no thoughts before the first word).
    expect(call.args.slice(call.args.indexOf('--effort'), call.args.indexOf('--effort') + 2)).toEqual(['--effort', 'low']);
    expect(call.env).toContain('CLAUDE_CODE_MAX_OUTPUT_TOKENS');
    // Interrupted while it streams slowly: the CLI does not keep running.
    const from = c.say();
    const first = await c.until(() => c.msgs.slice(from).find((m) => m.type === 'segment' && c.audio.get(m.seq)) as Extract<LiveServerMessage, { type: 'segment' }> | undefined, 15_000);
    c.send({ type: 'interrupt', playedSeq: first.seq, playedMs: 100 });
    // (Under load the answer may be complete by then: it is cut all the same, after its first answer_done.)
    expect(await c.until(() => c.msgs.slice(from).find((m) => m.type === 'answer_done' && m.interrupted), 15_000)).toBeTruthy();
    for (let i = 0; i < 50 && last.claude.procs.size; i++) await new Promise((r) => setTimeout(r, 100));
    expect(last.claude.procs.size).toBe(0);
    await c.bye();
  });

  it('the ChatGPT plan speaks, with its tokens', async () => {
    await voiceNext(['Hallo ChatGPT.']);
    const c = await connect(alice.token!, { modelId: ids.gpt });
    const { done } = await c.turn();
    expect(done.content).toContain('ChatGPT sagt: Hallo ChatGPT.');
    expect(done.meta).toMatchObject({ tokensIn: 21 });
    await c.bye();
  });

  it('Ollama: warmed at the start, thinking off, the cap as num_predict, a router of its own, stopped on interruption', async () => {
    await admin.put('/admin/ai/settings', { voice: { routerModel: ids.ministral, thinking: 'auto' } });
    try {
      ollamaCalls.length = 0;
      await voiceNext(['Wie hoch ist der Brocken?', 'Erklär mir bitte Koffein.', 'Erzähl mir lang von Koffein.']);
      const c = await connect(alice.token!, { modelId: ids.qwen });
      // Both the chosen model and the router are loaded right at the start.
      await c.until(() => ollamaCalls.filter((x) => !x.body.messages?.length).length >= 2);
      // With the live context length (8k): the same as the questions to come, else Ollama loads them again (L-19).
      expect(ollamaCalls.filter((x) => !x.body.messages?.length).map((x) => [x.body.model, x.body.keep_alive, x.body.options?.num_ctx]).sort()).toEqual([
        ['ministral:3b', '15m', 8192],
        ['qwen3:4b', '15m', 8192],
      ]);
      // Simple: the router (ministral) answers itself, without thinking, capped.
      const simple = await c.turn();
      expect(simple.route?.route).toMatchObject({ decision: 'simple', modelId: ids.ministral });
      expect(simple.done.content).toContain('Antwort von ministral:3b');
      const chats = () => ollamaCalls.filter((x) => x.body.messages?.length && !String(x.body.messages[0]?.content).includes('Du sortierst'));
      expect(chats().at(-1)!.body).toMatchObject({ model: 'ministral:3b', keep_alive: '15m', options: { num_predict: 600, num_ctx: 8192 } });
      // The router itself: a few tokens, no thinking, the same context length (beta.4) and kept loaded (L-17).
      expect(ollamaCalls.find((x) => String(x.body.messages?.[0]?.content).includes('Du sortierst'))!.body).toMatchObject({ keep_alive: '15m', options: { num_predict: 8, num_ctx: 8192 } });
      // Hard: qwen3 thinks ("auto"), its thoughts reach the details; no cap while thinking.
      const hard = await c.turn();
      expect(hard.route?.route).toMatchObject({ decision: 'hard', modelId: ids.qwen });
      expect(chats().at(-1)!.body).toMatchObject({ model: 'qwen3:4b', think: true });
      expect(chats().at(-1)!.body.options.num_predict).toBeUndefined();
      expect(c.find('reasoning', hard.from)?.text).toContain('Ich überlege');
      expect(hard.done.meta).toMatchObject({ tokensIn: 12, tokensOut: 9 });
      // Interrupted: the request to Ollama is closed (the GPU stops). The router off for this conversation (beta.4).
      c.send({ type: 'update', routerModelId: '' });
      await c.until(() => c.msgs.filter((m) => m.type === 'models').length === 2);
      const from = c.say();
      const first = await c.until(() => c.msgs.slice(from).find((m) => m.type === 'segment' && c.audio.get(m.seq)) as Extract<LiveServerMessage, { type: 'segment' }> | undefined, 15_000);
      c.send({ type: 'interrupt', playedSeq: first.seq, playedMs: 100 });
      expect((await c.until(() => c.find('answer_done', from))).interrupted).toBe(true);
      expect(chats().at(-1)!.body).toMatchObject({ model: 'qwen3:4b', think: false, options: { num_predict: 600 + 4096 } });
      await c.until(() => chats().at(-1)!.closed);
      await c.bye();
      // After the conversation the models have their usual context length again.
      await c.until(() => (server.services.ai as any).liveUse.size === 0);
    } finally {
      await admin.put('/admin/ai/settings', { voice: { routerModel: '', thinking: 'off' } });
    }
  });

  it('Ollama: a context length of the model wins over the live one, also for warming and the router (L-19)', async () => {
    const qwen = (await admin.get('/admin/ai')).body.models.find((m: any) => m.id === ids.qwen);
    await admin.patch(`/admin/ai/models/${ids.qwen}`, { params: { ...qwen.params, contextLength: 4096 } });
    await admin.put('/admin/ai/settings', { voice: { contextLength: 0 } });
    try {
      ollamaCalls.length = 0;
      await voiceNext(['Hallo, wie geht es?']);
      const c = await connect(alice.token!, { modelId: ids.qwen });
      await c.until(() => ollamaCalls.some((x) => !x.body.messages?.length));
      expect(ollamaCalls.find((x) => !x.body.messages?.length)!.body.options).toEqual({ num_ctx: 4096 });
      await c.turn();
      expect(ollamaCalls.filter((x) => x.body.messages?.length).at(-1)!.body.options.num_ctx).toBe(4096);
      await c.bye();
      // Live context length 0: the Ollama server's default for models without one.
      ollamaCalls.length = 0;
      await voiceNext(['Hallo.']);
      const d = await connect(alice.token!, { modelId: ids.ministral });
      await d.turn();
      expect(ollamaCalls.filter((x) => x.body.messages?.length).at(-1)!.body.options.num_ctx).toBeUndefined();
      await d.bye();
    } finally {
      await admin.patch(`/admin/ai/models/${ids.qwen}`, { params: { ...qwen.params, contextLength: null } });
      await admin.put('/admin/ai/settings', { voice: { contextLength: 8192 } });
    }
  });

  it('the user picks the model for conversations and may turn the router off', async () => {
    await admin.put('/admin/ai/settings', { voice: { routerModel: ids.ministral } });
    await alice.patch('/auth/me/settings', { ai: { liveModel: ids.qwen, liveRouter: false } });
    try {
      expect((await alice.get('/ai/config')).body.live).toMatchObject({ routerModel: ids.ministral });
      await voiceNext(['Hallo.']);
      // The chat's model is ChatGPT, the user's model for conversations Ollama: Ollama answers, without the router.
      const c = await connect(alice.token!, { modelId: ids.gpt });
      const { route, done } = await c.turn();
      expect(route).toBeUndefined();
      expect(done.content).toContain('Antwort von qwen3:4b');
      await c.bye();
    } finally {
      await alice.patch('/auth/me/settings', { ai: { liveModel: '', liveRouter: true } });
      await admin.put('/admin/ai/settings', { voice: { routerModel: '' } });
    }
  });

  it('the thorough and the fast model: defaults of the admin, choice of the user, changed in the conversation (beta.4)', async () => {
    // Admin: qwen thorough, ministral fast. The chat's model (ChatGPT) comes after the admin's default.
    await admin.put('/admin/ai/settings', { voice: { mainModel: ids.qwen, routerModel: ids.ministral } });
    try {
      await voiceNext(['Hallo.', 'Erklär mir das.', 'Hallo nochmal.', 'Hallo zum Schluss.']);
      const c = await connect(alice.token!, { modelId: ids.gpt });
      expect(c.find('models')).toMatchObject({ main: { id: ids.qwen, name: 'qwen3:4b' }, router: { id: ids.ministral, name: 'ministral:3b' } });
      // Simple: the fast model answers; the chat keeps the thorough one (L-12: it switched to the router before).
      const simple = await c.turn();
      expect(simple.done.content).toContain('Antwort von ministral:3b');
      const ready = c.find('ready')!;
      expect((await alice.get(`/ai/chats/${ready.chatId}`)).body.chat.modelId).toBe(ids.qwen);
      // Changed in the conversation: the thorough model is ChatGPT now, no fast one; from the next question on.
      c.send({ type: 'update', modelId: ids.gpt, routerModelId: '' });
      await c.until(() => c.msgs.filter((m) => m.type === 'models').length === 2);
      expect(c.msgs.filter((m) => m.type === 'models').at(-1)).toMatchObject({ main: { id: ids.gpt }, router: null });
      const hard = await c.turn();
      expect(hard.route).toBeUndefined();
      expect(hard.done.content).toContain('ChatGPT sagt');
      // A model the user may not use: refused, nothing changes – the other fields of the change still apply (R-23).
      const before = c.msgs.length;
      c.send({ type: 'update', modelId: 'gibt-es-nicht', routerModelId: ids.ministral });
      expect((await c.until(() => c.find('error', before))).message).toBe('Das ausführliche Modell ist nicht verfügbar.');
      expect((await c.until(() => c.find('models', before))).router).toMatchObject({ id: ids.ministral });
      c.send({ type: 'update', routerModelId: '' });
      await c.until(() => c.msgs.filter((m) => m.type === 'models').length === 4);
      expect((await c.turn()).done.content).toContain('ChatGPT sagt');
      // The switches change too (the next question uses them).
      c.send({ type: 'update', options: { webSearch: false, think: false } });
      await c.turn();
      await c.bye();
      // The user's settings come before the admin's: thorough ministral, no fast model (beta.3's "off" is carried over).
      await alice.patch('/auth/me/settings', { ai: { liveModel: ids.ministral, liveRouter: false } });
      expect((await alice.get('/auth/me/settings')).body.settings.ai.liveRouterModel).toBe('off');
      await voiceNext(['Hallo.']);
      const d = await connect(alice.token!, { modelId: ids.gpt });
      expect(d.find('models')).toMatchObject({ main: { id: ids.ministral }, router: null });
      await d.bye();
      // The user's own fast model.
      await alice.patch('/auth/me/settings', { ai: { liveModel: ids.qwen, liveRouterModel: ids.ministral } });
      const e = await connect(alice.token!);
      expect(e.find('models')).toMatchObject({ main: { id: ids.qwen }, router: { id: ids.ministral } });
      await e.bye();
    } finally {
      await alice.patch('/auth/me/settings', { ai: { liveModel: '', liveRouter: true, liveRouterModel: '' } });
      await admin.put('/admin/ai/settings', { voice: { mainModel: '', routerModel: '' } });
    }
  });

  it('Claude Code as the router of another model: left off, the chosen model answers (2.34, LL-8)', async () => {
    await admin.put('/admin/ai/settings', { voice: { routerModel: ids.haiku } });
    try {
      await voiceNext(['Wie hoch ist der Brocken?']);
      const c = await connect(alice.token!, { modelId: ids.qwen });
      // The CLI starts anew for every question (seconds, ROUTER_MS is 2 s): no router, said once.
      expect((await c.until(() => c.find('notice'))).message).toContain('über ein Abo');
      expect(c.find('models')).toMatchObject({ router: null });
      const { route, done } = await c.turn();
      expect(route).toBeUndefined();
      expect(done.content).toContain('Antwort von qwen3:4b');
      await c.bye();
    } finally {
      await admin.put('/admin/ai/settings', { voice: { routerModel: '' } });
    }
  });
});
