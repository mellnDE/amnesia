import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import sharp from 'sharp';
import { AI_SERVER_DEFAULTS, createSseParser, type AiImageEvent, type AiStreamEvent } from '@vault/shared';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';
import { contextRoom, IMAGE_CONTEXT_CHARS, toolsRefused } from '../src/services/ai/ai-service.js';
import { McpService } from '../src/services/ai/mcp.js';
import { ProviderError, warmModel } from '../src/services/ai/providers.js';

/** Fixes of the review for 2.18.1 (register docs/plans/2026-10-18-ueberarbeitung.md, B-1, B-2, B-4, B-5, B-9, B-12). */

type Body = { model: string; system?: string; messages: { role: string; content: unknown }[]; tools?: { function?: { name: string } }[] };
let handler: (body: Body, res: http.ServerResponse) => void | Promise<void>;
const requests: Body[] = [];

/** An OpenAI-compatible provider the tests steer (`handler`), plus an Ollama `/api/chat` for warming. */
const fake = http.createServer(async (req, res) => {
  let raw = '';
  for await (const c of req) raw += c;
  if (req.url?.endsWith('/models')) {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ data: [{ id: 'fake-model' }, { id: 'fake-zwei' }, { id: 'fake-ohne' }, { id: 'fake-kaputt' }] }));
    return;
  }
  if (req.url === '/api/chat') {
    res.setHeader('content-type', 'application/x-ndjson');
    res.end(JSON.stringify({ error: 'model "nix" not found, try pulling it first' }) + '\n');
    return;
  }
  const body = JSON.parse(raw || '{}') as Body;
  requests.push(body);
  await handler(body, res);
});
const sse = (res: http.ServerResponse) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  return (chunk: unknown) => res.write(`data: ${JSON.stringify(chunk)}\n\n`);
};
const text = (res: http.ServerResponse, answer: string, tokensOut = 3) => {
  const send = sse(res);
  send({ choices: [{ delta: { content: answer } }] });
  send({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 20, completion_tokens: tokensOut } });
  res.end('data: [DONE]\n\n');
};
const sysOf = (b: Body) => String(b.messages.find((m) => m.role === 'system')?.content ?? '');
/** Answers like a plain model (also the prompt helper, which writes many tokens). */
const plain = (b: Body, res: http.ServerResponse) => text(res, sysOf(b).includes('Du schreibst Prompts') ? 'a red fox in the snow' : 'Hallo zurück', sysOf(b).includes('Du schreibst Prompts') ? 150 : 3);

let server: TestServer;
let admin: Client;
let alice: Client;
let fakeUrl = '';
const models: Record<string, string> = {};
let vault = '';

async function stream<T>(c: Client, path: string, body: unknown, onEvent: (ev: T) => unknown = () => undefined): Promise<T[]> {
  const res = await fetch(`${server.url}/api/v1${path}`, { method: 'POST', headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (res.headers.get('content-type')?.includes('json')) throw Object.assign(new Error('http'), { status: res.status, body: await res.json() });
  const events: T[] = [];
  const p = createSseParser((_e, d) => {
    const ev = JSON.parse(d) as T;
    events.push(ev);
    void onEvent(ev);
  });
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    p.push(dec.decode(value, { stream: true }));
  }
  p.end();
  return events;
}
const newChat = async () => (await alice.post('/ai/chats', {})).body.chat.id as string;
const ask = (chat: string, body: Record<string, unknown>, onEvent?: (ev: AiStreamEvent) => unknown) => stream<AiStreamEvent>(alice, `/ai/chats/${chat}/messages`, { parentId: null, ...body }, onEvent);
const doneOf = (events: AiStreamEvent[]) => (events.find((e) => e.type === 'done') as Extract<AiStreamEvent, { type: 'done' }> | undefined)?.message;
const errorOf = (events: AiStreamEvent[]) => events.find((e) => e.type === 'error') as Extract<AiStreamEvent, { type: 'error' }> | undefined;
const aliceId = async () => (await alice.get('/auth/me')).body.user.id as string;

beforeAll(async () => {
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
  fakeUrl = `http://127.0.0.1:${(fake.address() as { port: number }).port}`;
  handler = plain;
  server = await startServer({ ai: { secretKey: null, mockProvider: true, chatgptAuthUrl: 'http://127.0.0.1:9/x' } });
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice', { capabilities: ['ai.use', 'vault.create'] });
  await admin.put('/admin/ai/settings', { enabled: true, followUps: false, memory: false, autoTitle: false, rateLimitPerMinute: 600, maxParallel: 10 });
  const conn = async (name: string, baseUrl: string) => (await admin.post('/admin/ai/connections', { name, type: 'openai', baseUrl, apiKey: 'geheim-1234' })).body.connection.id as string;
  const enable = async (connId: string, modelId: string) => {
    const list = (await admin.post(`/admin/ai/connections/${connId}/sync`)).body.models as { id: string; modelId: string }[];
    const m = list.find((x) => x.modelId === modelId)!;
    await admin.patch(`/admin/ai/models/${m.id}`, { enabled: true });
    return m.id;
  };
  const f = await conn('Fake', `${fakeUrl}/v1`);
  for (const id of ['fake-model', 'fake-zwei', 'fake-ohne', 'fake-kaputt']) models[id] = await enable(f, id);
  await admin.patch(`/admin/ai/models/${models['fake-model']}`, { isDefault: true });
  const img = await conn('OpenAI Bilder', `${server.url}/api/v1/_test/img/openai/v1`);
  models.gpt = await enable(img, 'gpt-image-1');
  // A vault, so that the vault tools are offered.
  vault = (await alice.post('/vaults', { name: 'Tresor' })).body.vault.id;
  await alice.post(`/vaults/${vault}/files`, { path: 'Notiz.md', type: 'file', content: '# Notiz\n' });
});
afterAll(async () => {
  await server?.close();
  await new Promise((r) => fake.close(r));
});

describe('B-1: the prompt helper does not count as pictures', () => {
  it('is logged as its own kind; the day counts only the picture', async () => {
    handler = plain;
    await admin.put('/admin/ai/settings', { imageGen: { enhance: 'always' } });
    const before = (await alice.get('/ai/config')).body.imageGen.usedToday as number;
    const events = await stream<AiImageEvent>(alice, '/ai/images', { prompt: 'Ein Fuchs', modelId: models.gpt });
    const done = events.find((e) => e.type === 'done') as Extract<AiImageEvent, { type: 'done' }>;
    expect(done.revisedPrompt).toBe('a red fox in the snow');
    expect((await alice.get('/ai/config')).body.imageGen.usedToday).toBe(before + done.images.length);
    const row = server.services.db.get<{ tokens_out: number; model_id: string }>("SELECT tokens_out, model_id FROM ai_usage WHERE kind = 'prompt' ORDER BY id DESC LIMIT 1");
    expect(row).toMatchObject({ tokens_out: 150, model_id: models['fake-model'] });
    const kinds = (await admin.get('/admin/ai/stats?days=1')).body.byKind as { key: string; tokensOut: number }[];
    expect(kinds.find((k) => k.key === 'prompt')?.tokensOut).toBeGreaterThanOrEqual(150);
    expect(kinds.find((k) => k.key === 'image')?.tokensOut).toBe(before + done.images.length);
    await admin.put('/admin/ai/settings', { imageGen: { enhance: 'optional' } });
  });
});

describe('B-2: deleting a chat while its answer streams', () => {
  it('ends the stream quietly (no internal error) and the server goes on', async () => {
    handler = async (_b, res) => {
      const send = sse(res);
      for (let i = 0; i < 100 && !res.destroyed; i++) {
        send({ choices: [{ delta: { content: `wort${i} ` } }] });
        await new Promise((r) => setTimeout(r, 30));
      }
      res.end('data: [DONE]\n\n');
    };
    const chat = await newChat();
    let deleted: Promise<unknown> | null = null;
    const events = await ask(chat, { content: 'Erzähl lange' }, (ev) => {
      if (ev.type === 'delta' && !deleted) deleted = alice.req('DELETE', `/ai/chats/${chat}`);
    });
    expect(await deleted).toMatchObject({ status: 200 });
    expect(errorOf(events)).toBeUndefined();
    expect(doneOf(events)).toBeUndefined();
    expect(server.services.db.get('SELECT 1 FROM ai_chats WHERE id = ?', chat)).toBeUndefined();
    handler = plain;
    expect(doneOf(await ask(await newChat(), { content: 'Noch da?' }))?.content).toBe('Hallo zurück');
  });

  it('files of a tool are not stored for a chat that is gone', async () => {
    const user = { id: await aliceId() } as never;
    const ai = server.services.ai as unknown as { saveToolFiles: (u: unknown, c: string, m: string, f: { name: string; data: Buffer }[]) => Promise<unknown[]> };
    await expect(ai.saveToolFiles(user, 'weg', 'weg', [{ name: 'a.txt', data: Buffer.from('hallo') }])).resolves.toEqual([]);
    expect(server.services.db.get("SELECT 1 FROM ai_files WHERE chat_id = 'weg'")).toBeUndefined();
  });

  it('pictures of a chat deleted while they are made: gallery for a normal chat, gone for a temporary one', async () => {
    handler = plain;
    const deps = (server.services.ai.images as unknown as { deps: { record: (u: { ok: boolean }) => void } }).deps;
    const record = deps.record;
    const userId = await aliceId();
    const count = () => server.services.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM ai_images WHERE user_id = ?', userId)!.n;
    const files = () => server.services.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM ai_files WHERE user_id = ? AND kind = 'image'", userId)!.n;
    try {
      for (const temporary of [false, true]) {
        const chat = (await alice.post('/ai/chats', { temporary })).body.chat.id as string;
        // Deleted right after the picture came back from the service, before it is stored.
        deps.record = (u) => {
          record(u);
          if (u.ok) server.services.ai.deleteChat(userId, chat);
        };
        const [images, stored] = [count(), files()];
        const events = await ask(chat, { content: 'Ein Fuchs', modelId: models.gpt });
        expect(errorOf(events)).toBeUndefined();
        expect(server.services.db.get('SELECT 1 FROM ai_chats WHERE id = ?', chat)).toBeUndefined();
        expect(count(), `temporary: ${temporary}`).toBe(temporary ? images : images + 1);
        expect(files()).toBe(temporary ? stored : stored + 1);
        if (!temporary) expect(server.services.db.get('SELECT chat_id, message_id FROM ai_images WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1', userId)).toEqual({ chat_id: null, message_id: null });
      }
    } finally {
      deps.record = record;
    }
  });

  it('retention stops a running answer of a chat it deletes', async () => {
    handler = async (_b, res) => {
      const send = sse(res);
      for (let i = 0; i < 100 && !res.destroyed; i++) {
        send({ choices: [{ delta: { content: `wort${i} ` } }] });
        await new Promise((r) => setTimeout(r, 30));
      }
      res.end('data: [DONE]\n\n');
    };
    await admin.put('/admin/ai/settings', { retentionDays: 1 });
    const chat = await newChat();
    let swept = false;
    const events = await ask(chat, { content: 'Erzähl lange' }, (ev) => {
      if (ev.type === 'delta' && !swept) {
        swept = true;
        server.services.db.run('UPDATE ai_chats SET updated_at = ? WHERE id = ?', new Date(Date.now() - 3 * 86_400_000).toISOString(), chat);
        server.services.ai.cleanup();
      }
    });
    expect(swept).toBe(true);
    expect(errorOf(events)).toBeUndefined();
    expect(events.filter((e) => e.type === 'delta').length).toBeLessThan(50);
    await admin.put('/admin/ai/settings', { retentionDays: 0 });
    handler = plain;
  });
});

describe('B-4: tools refused only for real "no tools" errors', () => {
  it('recognises the refusals, not other errors that mention a tool', () => {
    for (const m of [
      '400: registry.ollama.ai/library/gemma:2b does not support tools',
      '400: "auto" tool choice requires --enable-auto-tool-choice and --tool-call-parser to be set',
      '400: tools param requires --jinja flag',
      '404: No endpoints found that support tool use.',
      '400: Function calling is not enabled for this model',
      '400: This model does not support function calling',
    ])
      expect(toolsRefused(new ProviderError(m)), m).toBe(true);
    for (const m of ['500: error parsing tool call: raw=\'{"a":\' err=unexpected end of JSON input', '400: Invalid schema for function \'note_read\'', '500: tool_calls[0] missing id', 'Verbindung fehlgeschlagen: ECONNREFUSED'])
      expect(toolsRefused(new ProviderError(m)), m).toBe(false);
  });

  it('a broken tool call does not take the tools away for good', async () => {
    handler = (b, res) => {
      if (b.tools?.length) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'error parsing tool call: raw=\'{"path":\' err=unexpected end of JSON input' } }));
      } else plain(b, res);
    };
    const first = await ask(await newChat(), { content: 'Lies die Notiz', modelId: models['fake-kaputt'] });
    expect(errorOf(first)?.message).toContain('error parsing tool call');
    requests.length = 0;
    await ask(await newChat(), { content: 'Nochmal', modelId: models['fake-kaputt'] });
    expect(requests[0].tools?.length).toBeGreaterThan(0);
    handler = plain;
  });

  it('after a refusal the request carries no word of the tools', async () => {
    handler = (b, res) => {
      if (b.tools?.length) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'registry/fake-ohne does not support tools' } }));
      } else plain(b, res);
    };
    requests.length = 0;
    const events = await ask(await newChat(), { content: 'Lies die Notiz', modelId: models['fake-ohne'] });
    expect(doneOf(events)?.content).toBe('Hallo zurück');
    expect(requests).toHaveLength(2);
    expect(sysOf(requests[0])).toContain('Du kannst Werkzeuge aufrufen');
    expect(requests[1].tools).toBeUndefined();
    expect(JSON.stringify(requests[1].messages)).not.toContain('Du kannst Werkzeuge aufrufen');
    handler = plain;
  });
});

describe('B-5: settings heal field by field', () => {
  it('one invalid field falls back alone; the others keep their values', async () => {
    const ai = server.services.ai;
    const before = ai.updateSettings({ banner: 'Hallo Team', retentionDays: 5, webSearch: { results: 7, engines: 'duckduckgo' } });
    expect(before.banner).toBe('Hallo Team');
    const stored = JSON.parse(server.services.db.get<{ value: string }>("SELECT value FROM settings WHERE key = 'ai'")!.value);
    stored.rateLimitPerMinute = 'kaputt';
    stored.webSearch.results = 999;
    stored.tools = 'kein Objekt';
    // A bad entry of a list resets the list, not just that place (no mix of own and default entries).
    stored.suggestions = ['Eigene Frage', '', 'Noch eine'];
    server.services.db.run("UPDATE settings SET value = ? WHERE key = 'ai'", JSON.stringify(stored));
    // Cached: a write past the service is not seen until the cache is cleared.
    expect(ai.settings().webSearch.results).toBe(7);
    (ai as unknown as { settingsCache: unknown }).settingsCache = null;
    const s = ai.settings();
    expect(s.enabled).toBe(true);
    expect(s.banner).toBe('Hallo Team');
    expect(s.retentionDays).toBe(5);
    expect(s.rateLimitPerMinute).toBe(AI_SERVER_DEFAULTS.rateLimitPerMinute);
    expect(s.webSearch.results).toBe(AI_SERVER_DEFAULTS.webSearch.results);
    expect(s.webSearch.engines).toBe('duckduckgo');
    expect(s.tools).toEqual(AI_SERVER_DEFAULTS.tools);
    expect(s.suggestions).toEqual(AI_SERVER_DEFAULTS.suggestions);
    // Frozen and shared (X-17): changing it throws and changes nothing.
    expect(() => {
      s.banner = 'verändert';
    }).toThrow(TypeError);
    expect(() => {
      s.webSearch.results = 1;
    }).toThrow(TypeError);
    expect(ai.settings()).toBe(s);
    expect(ai.settings().banner).toBe('Hallo Team');
    // Writing replaces the cache.
    expect(ai.updateSettings({ banner: '', rateLimitPerMinute: 600 }).banner).toBe('');
    expect(ai.settings().rateLimitPerMinute).toBe(600);
  });
});

describe('B-9: a new key survives the switch from a plan', () => {
  it('keeps the key sent with the switch to a key-based type', async () => {
    const id = (await admin.post('/admin/ai/connections', { name: 'Abo', type: 'chatgpt', baseUrl: `${server.url}/api/v1/_test/chatgpt/v1` })).body.connection.id as string;
    const r = await admin.patch(`/admin/ai/connections/${id}`, { type: 'openai', baseUrl: `${fakeUrl}/v1`, apiKey: 'sk-neu-9876' });
    expect(r.body.connection).toMatchObject({ type: 'openai', hasKey: true, keyHint: '…9876' });
    // Switching back to a plan drops it; switching again without a key leaves none.
    expect((await admin.patch(`/admin/ai/connections/${id}`, { type: 'chatgpt' })).body.connection.hasKey).toBe(false);
    expect((await admin.patch(`/admin/ai/connections/${id}`, { type: 'openai' })).body.connection.hasKey).toBe(false);
    await admin.req('DELETE', `/admin/ai/connections/${id}`);
  });
});

describe('B-12: small things', () => {
  it('only tool calls until the limit: an error with the "Weiter" notice, not an empty answer', async () => {
    await admin.put('/admin/ai/settings', { tools: { maxTurns: 1 } });
    handler = (_b, res) => {
      const send = sse(res);
      send({ choices: [{ delta: { tool_calls: [{ index: 0, id: `c${requests.length}`, type: 'function', function: { name: 'gibt_es_nicht', arguments: '{}' } }] } }] });
      send({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] });
      res.end('data: [DONE]\n\n');
    };
    const events = await ask(await newChat(), { content: 'Mach was' });
    const err = errorOf(events);
    expect(err?.message).toContain('nur Werkzeuge aufgerufen');
    expect(err?.final?.status).toBe('error');
    expect(err?.final?.extra.toolLimit).toBe(true);
    await admin.put('/admin/ai/settings', { tools: { maxTurns: 20 } });
    handler = plain;
  });

  it("a chat whose model was switched off answers with the default instead of 403", async () => {
    handler = plain;
    const chat = await newChat();
    expect(doneOf(await ask(chat, { content: 'Erste', modelId: models['fake-zwei'] }))?.modelId).toBe(models['fake-zwei']);
    await admin.patch(`/admin/ai/models/${models['fake-zwei']}`, { enabled: false });
    const leaf = (await alice.get(`/ai/chats/${chat}`)).body.chat.currentLeafId as string;
    const events = await ask(chat, { content: 'Zweite', parentId: leaf });
    expect(doneOf(events)?.modelId).toBe(models['fake-model']);
    // Regenerating the old answer: the default as well.
    const regen = await stream<AiStreamEvent>(alice, `/ai/messages/${leaf}/regenerate`, {});
    expect(doneOf(regen)?.modelId).toBe(models['fake-model']);
    // An explicit choice of the switched-off model is still refused.
    await expect(ask(chat, { content: 'Dritte', modelId: models['fake-zwei'] })).rejects.toMatchObject({ status: 403 });
    await admin.patch(`/admin/ai/models/${models['fake-zwei']}`, { enabled: true });
  });

  it('pictures count the same in the history budget and in the room for tool results', () => {
    const req = { system: '', contextLength: 10_000, maxTokens: 1000, messages: [{ role: 'user' as const, text: '', images: [{ mime: 'image/png', base64: '' }] }] };
    expect(contextRoom(req as never)).toBe(9000 * 4 - IMAGE_CONTEXT_CHARS);
  });

  it('MCP pictures go to models that can see (real pictures only)', async () => {
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#f00' } }).png().toBuffer();
    const r = McpService.toResult({
      content: [
        { type: 'text', text: 'Hier' },
        { type: 'image', mimeType: 'image/png', data: png.toString('base64') },
        { type: 'image', mimeType: 'image/png', data: Buffer.from('<svg/>').toString('base64') },
      ],
    } as never);
    expect(r.files).toHaveLength(2);
    expect(r.images).toEqual([{ mime: 'image/png', base64: png.toString('base64') }]);
  });

  it('warming a model reports an error of Ollama instead of success', async () => {
    await expect(warmModel({ type: 'ollama', baseUrl: fakeUrl, apiKey: null, headers: {} }, 'nix')).rejects.toThrow(/not found/);
  });

  it('old prompt-helper rows logged as pictures are repaired once (migration 24), real pictures stay', async () => {
    const user = await aliceId();
    const today = new Date().toISOString();
    const row = (model: string, tokensIn: number | null, tokensOut: number) =>
      server.services.db.run(
        "INSERT INTO ai_usage (ts, user_id, user_name, connection_id, connection_name, provider, model_id, model_name, kind, tokens_in, tokens_out, duration_ms, ok) VALUES (?, ?, 'alice', '', '', 'openai', ?, 'x', 'image', ?, ?, 5, 1)",
        today,
        user,
        model,
        tokensIn,
        tokensOut,
      );
    row(models['fake-model'], 40, 120); // helper with tokens
    row(models['fake-model'], null, 80); // helper of a text model, no tokens reported
    row(models.gpt, null, 2); // two real pictures
    const used = (await alice.get('/ai/config')).body.imageGen.usedToday as number;
    const dataDir = server.dataDir;
    server.services.db.run('PRAGMA user_version = 23');
    await server.stop();
    server = await startServer({ dataDir, ai: { secretKey: null, mockProvider: true, chatgptAuthUrl: 'http://127.0.0.1:9/x' } });
    expect(server.services.ai.images.usedToday(user)).toBe(used - 200);
    expect(server.services.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM ai_usage WHERE kind = 'image' AND model_id = ? AND tokens_out = 2", models.gpt)!.n).toBe(1);
  });
});
