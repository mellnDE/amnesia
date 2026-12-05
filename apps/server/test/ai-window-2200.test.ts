import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { contextFill, type AiContextUsage } from '@vault/shared';
import { ModelWindows, ollamaWindow, openaiWindow } from '../src/services/ai/model-window.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

// 2.20: the context ring for Ollama and OpenAI-compatible servers. Without a context length set, the window the
// provider really runs the model with (Ollama num_ctx of the Modelfile or of the loaded model, vLLM max_model_len …).

describe('the window a provider runs a model with', () => {
  // Real /api/show output (Ollama 0.40.3): a Modelfile with num_ctx and one without.
  const withCtx = { parameters: 'num_ctx                        49152\nnum_predict                    -1\ntemperature                    0.7', model_info: { 'qwen35.context_length': 262144 } };
  const without = { parameters: 'temperature                    1\ntop_k                          20', model_info: { 'qwen35.context_length': 262144 } };

  it('Ollama: the Modelfile num_ctx decides, then the loaded model, never the theoretical maximum', () => {
    expect(ollamaWindow(withCtx, { models: [] }, 'qwen3.8-27b-iq3-tools:latest')).toBe(49152);
    // The Modelfile wins over what a loaded model happens to run with.
    expect(ollamaWindow(withCtx, { models: [{ name: 'qwen3.8-27b-iq3-tools:latest', context_length: 8192 }] }, 'qwen3.8-27b-iq3-tools:latest')).toBe(49152);
    // Not loaded, no Modelfile value: Ollama's default depends on its configuration – unknown, not model_info's 262144.
    expect(ollamaWindow(without, { models: [] }, 'qwen3.5:9b')).toBeNull();
    expect(ollamaWindow(without, null, 'qwen3.5:9b')).toBeNull();
    expect(ollamaWindow(without, { models: [{ name: 'qwen3.5:9b', model: 'qwen3.5:9b', context_length: 32768 }] }, 'qwen3.5:9b')).toBe(32768);
    // "name" without a tag is ":latest"; another model does not count.
    expect(ollamaWindow(null, { models: [{ model: 'gemma3:latest', context_length: 4096 }] }, 'gemma3')).toBe(4096);
    expect(ollamaWindow(null, { models: [{ model: 'gemma3:27b', context_length: 4096 }] }, 'gemma3')).toBeNull();
    expect(ollamaWindow({ parameters: 'num_ctx 0' }, { models: [{ model: 'x:latest', context_length: 'viel' }] }, 'x')).toBeNull();
  });

  it('OpenAI-compatible: vLLM, LM Studio, OpenRouter, Groq; nothing for plain OpenAI', () => {
    expect(openaiWindow({ data: [{ id: 'Qwen/Qwen3-8B', max_model_len: 32768 }] }, 'Qwen/Qwen3-8B')).toBe(32768);
    expect(openaiWindow({ data: [{ id: 'local', loaded_context_length: 8192, max_context_length: 131072 }] }, 'local')).toBe(8192);
    expect(openaiWindow({ data: [{ id: 'a/b', context_length: 200000, top_provider: { context_length: 100000 } }] }, 'a/b')).toBe(200000);
    expect(openaiWindow({ data: [{ id: 'a/b', top_provider: { context_length: 100000 } }] }, 'a/b')).toBe(100000);
    expect(openaiWindow({ data: [{ id: 'llama-3.3-70b', context_window: 131072 }] }, 'llama-3.3-70b')).toBe(131072);
    expect(openaiWindow({ data: [{ id: 'gpt-5', object: 'model' }] }, 'gpt-5')).toBeNull();
    expect(openaiWindow({ data: [{ id: 'other', max_model_len: 1 }] }, 'gpt-5')).toBeNull();
    expect(openaiWindow({ models: [{ model: 'm', context_length: '4096' }] }, 'm')).toBe(4096);
    expect(openaiWindow('kaputt', 'm')).toBeNull();
  });

  it('asks once a minute per model, only Ollama and OpenAI-compatible, and forgets after a sync', async () => {
    const calls: string[] = [];
    const w = new ModelWindows(async (url) => {
      calls.push(url);
      if (url.endsWith('/api/show')) return withCtx;
      if (url.endsWith('/api/ps')) return { models: [] };
      if (url.endsWith('/v1/models')) return { data: [{ id: 'm', max_model_len: 16384 }] };
      throw new Error('unexpected');
    });
    const ollama = { type: 'ollama' as const, baseUrl: 'http://o:11434/', apiKey: null, headers: {} };
    expect(await w.window('c1', ollama, 'qwen')).toBe(49152);
    expect(await w.window('c1', ollama, 'qwen')).toBe(49152);
    expect(calls).toEqual(['http://o:11434/api/show', 'http://o:11434/api/ps']);
    w.forget('c1');
    await w.window('c1', ollama, 'qwen');
    expect(calls).toHaveLength(4);
    expect(await w.window('c2', { type: 'openai', baseUrl: 'http://v:8000', apiKey: 'k', headers: {} }, 'm')).toBe(16384);
    expect(calls.at(-1)).toBe('http://v:8000/v1/models');
    expect(await w.window('c3', { type: 'anthropic', baseUrl: 'x', apiKey: 'k', headers: {} }, 'm')).toBeNull();
    // A provider that cannot be reached: unknown, no error.
    const down = new ModelWindows(async () => {
      throw new Error('ECONNREFUSED');
    });
    expect(await down.window('c4', { type: 'openai', baseUrl: 'http://v', apiKey: null, headers: {} }, 'm')).toBeNull();
  });
});

/* ---------------- through the server: POST /ai/context with a fake Ollama and a fake vLLM ---------------- */

let fake: { url: string; close: () => void; loaded: { name: string; context_length: number }[] };
function fakeProviders(): Promise<typeof fake> {
  const loaded: { name: string; context_length: number }[] = [];
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/ollama/api/tags') return void res.end(JSON.stringify({ models: [{ name: 'eigen:latest', model: 'eigen:latest', capabilities: ['completion'] }, { name: 'standard:latest', model: 'standard:latest', capabilities: ['completion'] }] }));
      if (req.url === '/ollama/api/show') {
        const model = JSON.parse(body || '{}').model;
        return void res.end(JSON.stringify({ parameters: model === 'eigen:latest' ? 'num_ctx                        8192' : 'temperature                    1', model_info: { 'x.context_length': 262144 } }));
      }
      if (req.url === '/ollama/api/ps') return void res.end(JSON.stringify({ models: loaded }));
      if (req.url === '/vllm/v1/models') return void res.end(JSON.stringify({ object: 'list', data: [{ id: 'Qwen/Qwen3-8B', object: 'model', max_model_len: 16384 }] }));
      res.statusCode = 404;
      res.end('{}');
    });
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(srv.address() as any).port}`, close: () => srv.close(), loaded })));
}

let server: TestServer;
let admin: Client;
let alice: Client;
const models: Record<string, string> = {};
const conns: Record<string, string> = {};
const usage = async (c: Client, body: Record<string, unknown>) => (await c.post('/ai/context', body)).body.usage as AiContextUsage;

beforeAll(async () => {
  fake = await fakeProviders();
  server = await startServer({ ai: { secretKey: null, mockProvider: true } });
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice', { capabilities: ['ai.use'] });
  for (const [name, type, baseUrl] of [
    ['Ollama', 'ollama', `${fake.url}/ollama`],
    ['vLLM', 'openai', `${fake.url}/vllm`],
  ] as const) {
    const conn = (await admin.post('/admin/ai/connections', { name, type, baseUrl })).body.connection;
    conns[name] = conn.id;
    for (const m of (await admin.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[]) {
      models[m.modelId] = m.id;
      await admin.patch(`/admin/ai/models/${m.id}`, { enabled: true });
    }
  }
});
afterAll(() => {
  server?.close();
  fake?.close();
});

describe('POST /ai/context for Ollama and OpenAI-compatible models', () => {
  it('shows the num_ctx of the Modelfile as the reported window (since 2.24 K1-01 the server cuts to it too)', async () => {
    const u = await usage(alice, { modelId: models['eigen:latest'] });
    expect(u).toMatchObject({ contextLength: 8192 });
    expect(u.notCut).toBeUndefined();
    expect(u.estimated).toBeUndefined();
    expect(contextFill(u, 100)).toMatchObject({ limit: 8192, trimmed: 0 });
  });

  it('no Modelfile value: the default window (estimated) until the model is loaded, then what Ollama runs it with', async () => {
    const before = await usage(alice, { modelId: models['standard:latest'] });
    expect(before).toMatchObject({ contextLength: 32_768, estimated: true });
    fake.loaded.push({ name: 'standard:latest', context_length: 4096 });
    // A sync forgets what was asked (and a model not known yet is asked again after 10 s anyway).
    await admin.post(`/admin/ai/connections/${conns.Ollama}/sync`);
    expect((await usage(alice, { modelId: models['standard:latest'] })).contextLength).toBe(4096);
  });

  it('vLLM: max_model_len', async () => {
    const u = await usage(alice, { modelId: models['Qwen/Qwen3-8B'] });
    expect(u).toMatchObject({ contextLength: 16384 });
    expect(u.notCut).toBeUndefined();
  });

  it('a context length that is set wins and cuts (what the server sends as num_ctx)', async () => {
    expect(await usage(alice, { modelId: models['eigen:latest'], draft: { contextLength: 2048 } })).toMatchObject({ contextLength: 2048 });
    expect((await usage(alice, { modelId: models['eigen:latest'], draft: { contextLength: 2048 } })).notCut).toBeUndefined();
    await admin.patch(`/admin/ai/models/${models['Qwen/Qwen3-8B']}`, { params: { contextLength: 4000 } });
    const u = await usage(alice, { modelId: models['Qwen/Qwen3-8B'] });
    expect(u.contextLength).toBe(4000);
    expect(u.notCut).toBeUndefined();
  });
});

/* ---------------- Claude Code: alias names, older models added by full id ---------------- */

describe('Claude Code models: aliases move on, full ids stay', () => {
  it('names aliases, full ids and 1M variants', async () => {
    const { claudeModelName, CLAUDE_MODEL_ID } = await import('../src/services/ai/claude-code.js');
    expect(claudeModelName('opus')).toBe('Claude Opus');
    expect(claudeModelName('opus[1m]')).toBe('Claude Opus 1M');
    expect(claudeModelName('claude-opus-4-6')).toBe('Claude Opus 4.6');
    expect(claudeModelName('claude-opus-4-6[1m]')).toBe('Claude Opus 4.6 1M');
    for (const ok of ['opus', 'opusplan', 'claude-opus-4-6', 'claude-sonnet-4-6[1m]', 'claude-sonnet-4-5-20250929']) expect(CLAUDE_MODEL_ID.test(ok)).toBe(true);
    for (const bad of ['--dangerously-skip-permissions', '-p', 'opus model', 'opus;rm', 'opus[2m]', '']) expect(CLAUDE_MODEL_ID.test(bad)).toBe(false);
  });

  it('an admin adds an older model by full id; aliases keep their family name', async () => {
    const me = (await admin.get('/auth/me')).body.user.id;
    const conn = (await admin.post('/admin/ai/connections', { name: 'Claude', type: 'claude-code', baseUrl: 'https://claude.ai', ownerId: me })).body.connection;
    const synced = (await admin.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string; displayName: string }[];
    expect(synced.find((m) => m.modelId === 'opus')!.displayName).toBe('Claude Opus');

    const added = await admin.post(`/admin/ai/connections/${conn.id}/models`, { modelId: 'claude-opus-4-6[1m]' });
    expect(added.status).toBe(200);
    expect(added.body.model).toMatchObject({ modelId: 'claude-opus-4-6[1m]', displayName: 'Claude Opus 4.6 1M', vision: true, thinking: true, enabled: false });
    expect((await admin.post(`/admin/ai/connections/${conn.id}/models`, { modelId: '--dangerously-skip-permissions' })).status).toBe(400);
  });
});
