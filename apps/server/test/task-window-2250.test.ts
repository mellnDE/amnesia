import http from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { fitShortPrompt, TASK_CHARS_PER_TOKEN, vramVerdict, VramWatch } from '../src/services/ai/vram-watch.js';
import { Client, setupAdmin, startServer, waitFor, type TestServer } from './helpers.js';

/**
 * 2.25 (R3-O04): the task model's short tasks send a small context length to Ollama (admin setting, default 8192) while
 * the model has none of its own – ministral-3:3b took Ollama's default 65 536 (9.7 GB) and pushed the main model out of a
 * 16 GB GPU after every answer. The admin sees when task model and default model push each other out (`/api/ps`).
 */

describe('fitShortPrompt', () => {
  it('leaves a prompt that fits, cuts the middle of one that does not, gives up when nothing fits', () => {
    expect(fitShortPrompt(8192, 500, 'kurz', 30)).toBe('kurz');
    const long = 'A'.repeat(20_000) + 'MITTE' + 'Z'.repeat(20_000);
    const cut = fitShortPrompt(8192, 500, long, 250)!;
    const room = (8192 - 250 - 256) * TASK_CHARS_PER_TOKEN - 500;
    expect(cut.length).toBe(room);
    expect(cut.startsWith('AAA')).toBe(true);
    expect(cut.endsWith('ZZZ')).toBe(true);
    expect(cut).toContain('\n…\n');
    expect(cut).not.toContain('MITTE');
    // The end (newest part, the user's message) keeps two thirds.
    expect(cut.split('\n…\n')[1].length).toBeGreaterThan(cut.split('\n…\n')[0].length);
    expect(fitShortPrompt(1024, 5000, 'x', 30)).toBeNull();
  });
});

describe('vramVerdict / VramWatch', () => {
  const ps = (...names: [string, number][]) => ({ models: names.map(([name, size]) => ({ name, model: name, size, size_vram: size })) });
  const now = 10_000_000;
  it('both loaded: together; one gone right after use: displaced; nothing known: null', () => {
    const main = { model: 'big:27b', lastUse: now - 5_000 };
    const task = { model: 'mini:3b', lastUse: now - 1_000 };
    expect(vramVerdict(ps(['big:27b', 14e9], ['mini:3b', 3e9]), main, task, now)).toMatchObject({ state: 'together' });
    expect(vramVerdict(ps(['mini:3b', 9.7e9]), main, task, now)).toEqual({ state: 'displaced', mainBytes: null, taskBytes: 9.7e9 });
    expect(vramVerdict(ps(['big:27b', 14.2e9]), main, task, now)).toEqual({ state: 'displaced', mainBytes: 14.2e9, taskBytes: null });
    // The missing one was not used lately (Ollama let it go after its keep-alive): nothing to say.
    expect(vramVerdict(ps(['big:27b', 14.2e9]), main, { ...task, lastUse: now - 10 * 60_000 }, now)).toBeNull();
    expect(vramVerdict(ps(), main, task, now)).toBeNull();
    // Names without a tag mean ":latest".
    expect(vramVerdict(ps(['qwen:latest', 1], ['mini:3b', 1]), { model: 'qwen', lastUse: now }, task, now)).toMatchObject({ state: 'together' });
  });

  it('keeps a sighting with the sizes of both, forgets it when both fit, asks at most once a minute after tasks', async () => {
    let answer: unknown = ps(['mini:3b', 3.25e9]);
    let asked = 0;
    const w = new VramWatch(async () => {
      asked++;
      return answer;
    });
    const c = { type: 'ollama' as const, baseUrl: 'http://o:11434', apiKey: null, headers: {} };
    const ids = { taskId: 't', mainId: 'm' };
    const recent = Date.now() - 1000;
    await w.look('c1', c, ids, { model: 'big:27b', lastUse: recent }, { model: 'mini:3b', lastUse: recent });
    answer = ps(['big:27b', 14.19e9]);
    await w.look('c1', c, ids, { model: 'big:27b', lastUse: recent }, { model: 'mini:3b', lastUse: recent });
    expect(w.sighting('c1', 't', 'm')).toMatchObject({ mainBytes: 14.19e9, taskBytes: 3.25e9 });
    expect(w.sighting('c1', 't', 'other')).toBeNull();
    w.maybeLook('c1', c, ids, { model: 'big:27b', lastUse: recent }, { model: 'mini:3b', lastUse: recent });
    expect(asked).toBe(2);
    answer = ps(['big:27b', 11e9], ['mini:3b', 3e9]);
    await w.look('c1', c, ids, { model: 'big:27b', lastUse: recent }, { model: 'mini:3b', lastUse: recent });
    expect(w.sighting('c1', 't', 'm')).toBeNull();
  });
});

/* ---------------- with a fake Ollama ---------------- */

interface ChatCall {
  model: string;
  system: string;
  user: string;
  numCtx: number | undefined;
}
const calls: ChatCall[] = [];
let loaded: { name: string; size: number }[] = [];

function fakeOllama(): Promise<{ url: string; close: () => void }> {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : null;
      const url = req.url ?? '';
      if (url === '/api/tags') return void res.end(JSON.stringify({ models: [{ name: 'big:27b', model: 'big:27b', details: {} }, { name: 'mini:3b', model: 'mini:3b', details: {} }] }));
      if (url === '/api/show') return void res.end(JSON.stringify({ parameters: '', model_info: {} }));
      if (url === '/api/ps') return void res.end(JSON.stringify({ models: loaded.map((m) => ({ ...m, model: m.name, size_vram: m.size })) }));
      if (url === '/api/chat') {
        const msgs = body.messages as { role: string; content: string }[];
        const system = msgs.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
        calls.push({ model: body.model, system, user: msgs.filter((m) => m.role === 'user').at(-1)?.content ?? '', numCtx: body.options?.num_ctx });
        const text = /Titel/.test(system) ? 'Kürbis-Rezepte' : 'Antwort.';
        res.write(JSON.stringify({ message: { content: text } }) + '\n');
        return void res.end(JSON.stringify({ done: true, prompt_eval_count: 4, eval_count: 2 }) + '\n');
      }
      res.statusCode = 404;
      res.end('{}');
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(server.address() as any).port}`, close: () => server.close() })));
}

let ollama: { url: string; close: () => void };
let server: TestServer;
let admin: Client;
let big = '';
let mini = '';

async function ask(content: string): Promise<string> {
  const id = (await admin.post('/ai/chats', {})).body.chat.id as string;
  const r = await fetch(`${server.url}/api/v1/ai/chats/${id}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${admin.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ parentId: null, content, attachments: [] }),
  });
  await r.text();
  await waitFor(async () => !!(await admin.get(`/ai/chats/${id}`)).body.chat.title, 10_000, 'title');
  return id;
}
const titleCall = () => calls.find((c) => /Titel/.test(c.system));
const answerCall = () => calls.find((c) => !/Titel/.test(c.system));

beforeAll(async () => {
  ollama = await fakeOllama();
  server = await startServer({ ai: { secretKey: null } });
  admin = await setupAdmin(server);
  const conn = (await admin.post('/admin/ai/connections', { name: 'GPU', type: 'ollama', baseUrl: ollama.url })).body.connection;
  const models = (await admin.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
  big = models.find((m) => m.modelId === 'big:27b')!.id;
  mini = models.find((m) => m.modelId === 'mini:3b')!.id;
  await admin.patch(`/admin/ai/models/${big}`, { enabled: true, isDefault: true });
  await admin.patch(`/admin/ai/models/${mini}`, { enabled: true });
  await admin.put('/admin/ai/settings', { enabled: true, titleModel: mini, autoTitle: true, followUps: false, memory: false, rateLimitPerMinute: 600 });
});
afterAll(async () => {
  await server.close();
  ollama.close();
});
beforeEach(() => {
  calls.length = 0;
});

describe('the task model with a small window (fake Ollama)', () => {
  it('the title goes to the task model with num_ctx 8192 (default), the answer without', async () => {
    expect((await admin.get('/admin/ai')).body.settings.taskContextLength).toBe(8192);
    await ask('Rezepte mit Kürbis');
    expect(answerCall()).toMatchObject({ model: 'big:27b', numCtx: undefined });
    expect(titleCall()).toMatchObject({ model: 'mini:3b', numCtx: 8192 });
  });

  it('the admin changes it; 0 sends none; a model with its own length keeps it', async () => {
    await admin.put('/admin/ai/settings', { taskContextLength: 4096 });
    await ask('Noch eine Frage');
    expect(titleCall()?.numCtx).toBe(4096);
    calls.length = 0;
    await admin.put('/admin/ai/settings', { taskContextLength: 0 });
    await ask('Und noch eine');
    expect(titleCall()?.numCtx).toBeUndefined();
    calls.length = 0;
    await admin.put('/admin/ai/settings', { taskContextLength: 8192 });
    await admin.patch(`/admin/ai/models/${mini}`, { params: { temperature: null, topP: null, maxTokens: null, contextLength: 2048 } });
    await ask('Mit eigener Länge');
    expect(titleCall()?.numCtx).toBe(2048);
    await admin.patch(`/admin/ai/models/${mini}`, { params: { temperature: null, topP: null, maxTokens: null, contextLength: null } });
  });

  it('not for a chat that uses the task model itself, nor when the task model is the default model', async () => {
    const id = (await admin.post('/ai/chats', {})).body.chat.id as string;
    const r = await fetch(`${server.url}/api/v1/ai/chats/${id}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${admin.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ parentId: null, content: 'Mit dem kleinen', attachments: [], modelId: mini }),
    });
    await r.text();
    await waitFor(async () => !!(await admin.get(`/ai/chats/${id}`)).body.chat.title, 10_000, 'title');
    expect(titleCall()).toMatchObject({ model: 'mini:3b', numCtx: undefined });
    calls.length = 0;
    await admin.put('/admin/ai/settings', { titleModel: big });
    await ask('Alles mit dem großen');
    expect(titleCall()).toMatchObject({ model: 'big:27b', numCtx: undefined });
    await admin.put('/admin/ai/settings', { titleModel: mini });
  });

  it('a long first message is cut to fit the window', async () => {
    await admin.put('/admin/ai/settings', { taskContextLength: 1024 });
    await ask(`Anfang ${'Wort '.repeat(3000)} Ende`);
    const t = titleCall()!;
    expect(t.numCtx).toBe(1024);
    expect(t.user.length + t.system.length).toBeLessThanOrEqual((1024 - 30 - 256) * TASK_CHARS_PER_TOKEN);
    await admin.put('/admin/ai/settings', { taskContextLength: 8192 });
  });

  it('the admin status names the pair that pushes each other out, and nothing when both fit', async () => {
    // The default model answered, then the title pushed it out: only the task model is loaded.
    loaded = [{ name: 'mini:3b', size: 9.76e9 }];
    await ask('Frage für die Prüfung');
    let st = (await admin.get('/admin/ai/task-model-status')).body.status;
    expect(st).toMatchObject({ modelId: mini, reachable: true, vram: { mainName: 'big:27b', taskBytes: 9.76e9 } });
    // The next answer loads the default model again and pushes the task model out: both sizes are known now.
    loaded = [{ name: 'big:27b', size: 14.19e9 }];
    st = (await admin.get('/admin/ai/task-model-status')).body.status;
    expect(st.vram).toMatchObject({ mainBytes: 14.19e9, taskBytes: 9.76e9 });
    // Both fit (smaller windows): no hint.
    loaded = [{ name: 'big:27b', size: 7.7e9 }, { name: 'mini:3b', size: 3.25e9 }];
    st = (await admin.get('/admin/ai/task-model-status')).body.status;
    expect(st.vram).toBeUndefined();
    loaded = [];
  });
});
