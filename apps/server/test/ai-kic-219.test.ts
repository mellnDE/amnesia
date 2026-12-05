import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AI_SERVER_DEFAULTS, contextFill, createSseParser, USER_SETTINGS_DEFAULTS, type AiChatDTO, type AiContextUsage, type AiMessageDTO, type AiStreamEvent } from '@vault/shared';
import { buildRequest, type PromptSource } from '../src/services/ai/prompt-builder.js';
import { contextUsage } from '../src/services/ai/context-usage.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/** 2.19, KI-C: context ring (K7), thumbs up/down (K12), comparing two models (K11). */

const message = (id: string, parentId: string | null, role: 'user' | 'assistant', content: string): AiMessageDTO => ({ id, parentId, role, content, reasoning: '', reasoningMs: null, extra: {}, modelId: null, modelName: null, attachments: [], status: 'done', error: null, tokensIn: null, tokensOut: null, durationMs: null, createdAt: '' });
const source = (messages: AiMessageDTO[], contextLength: number | null, maxTokens: number | null = 100): PromptSource => ({
  settings: AI_SERVER_DEFAULTS,
  user: { id: 'u', username: 'u', displayName: 'U' } as never,
  prefs: USER_SETTINGS_DEFAULTS as never,
  chatId: 'c',
  chat: { params_json: '{}', system_prompt: 'Sei knapp.' },
  model: { params_json: JSON.stringify(maxTokens ? { maxTokens } : {}), system_prompt: '', model_id: 'm', thinking: 0, vision: 0 },
  answer: message('a-new', messages.at(-1)!.id, 'assistant', ''),
  messages,
  memories: [],
  contextProviders: [],
  contextLength,
  keepAlive: () => undefined,
  file: () => undefined,
  imageBase64: () => '',
  codeUsable: () => false,
});

describe('the fill of the context window is measured like the server cuts (K7)', () => {
  it('no known window: nothing to show', async () => {
    const u = await contextUsage(source([message('q1', null, 'user', 'x')], null), { parentId: 'q1', attachments: [] });
    expect(u.contextLength).toBeNull();
    expect(contextFill(u, 100)).toBeNull();
  });

  it('counts system prompt, history and the typed text; colours at 80 % and 95 %', async () => {
    const h = [message('q1', null, 'user', 'a'.repeat(400)), message('a1', 'q1', 'assistant', 'b'.repeat(800))];
    const u = await contextUsage(source(h, 1000), { parentId: 'a1', attachments: [] });
    expect(u.contextLength).toBe(1000);
    expect(u.system).toBe('Sei knapp.'.length);
    expect(u.history).toEqual([
      { role: 'user', chars: 400 },
      { role: 'assistant', chars: 800 },
    ]);
    const f = contextFill(u, 400)!;
    expect(f.parts).toEqual({ system: 3, attached: 0, history: 300, input: 100 });
    expect(f.used).toBe(403);
    expect(f.level).toBe('ok');
    expect(f.trimmed).toBe(0);
    // 80 %: the window of 1000 tokens holds 800 for the answer's 100 left free… warn from 800 tokens on.
    expect(contextFill(u, 4 * 500)!.level).toBe('warn');
    expect(contextFill({ ...u, maxTokens: 10 }, 4 * 650)!.level).toBe('full');
  });

  it('says how many messages will drop out – the same number buildRequest leaves out (Q-82)', async () => {
    const sizes = [300, 1200, 50, 900, 2000, 10, 700, 1500];
    for (const window of [400, 700, 1100, 2000, 5000]) {
      for (const typed of [0, 500, 3000]) {
        const h: AiMessageDTO[] = [];
        sizes.forEach((n, i) => h.push(message(`m${i}`, i ? `m${i - 1}` : null, i % 2 ? 'assistant' : 'user', 'z'.repeat(n))));
        const u = await contextUsage(source(h, window), { parentId: h.at(-1)!.id, attachments: [] });
        const f = contextFill(u, typed)!;
        // The real request with the typed question.
        const asked = [...h, message('q-new', h.at(-1)!.id, 'user', 'y'.repeat(typed))];
        const req = await buildRequest(source(asked, window));
        expect([window, typed, f.trimmed]).toEqual([window, typed, req.contextTrimmed ?? 0]);
        expect(f.messages).toBe(req.messages.length - 1);
        if (f.trimmed) expect(f.level).toBe('full');
      }
    }
  });

  it('a chat without its own window takes the model’s; max. tokens default to 1024 free', async () => {
    const h = [message('q1', null, 'user', 'a'.repeat(40))];
    const u = await contextUsage({ ...source(h, null, null), chat: { params_json: JSON.stringify({ contextLength: 4096 }), system_prompt: '' } }, { parentId: 'q1', attachments: [] });
    expect(u.contextLength).toBe(4096);
    expect(u.maxTokens).toBeNull();
    expect(u.system).toBe(0);
  });
});

let server: TestServer;
let admin: Client;
let alice: Client;
let bob: Client;
let vault = '';
const models: Record<string, string> = {};

async function streamOf(url: string, c: Client, body: Record<string, unknown>): Promise<AiStreamEvent[]> {
  const res = await fetch(`${server.url}/api/v1${url}`, { method: 'POST', headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (res.headers.get('content-type')?.includes('json')) throw Object.assign(new Error(await res.text()), { status: res.status });
  const events: AiStreamEvent[] = [];
  const p = createSseParser((_e, d) => events.push(JSON.parse(d)));
  p.push(await res.text());
  p.end();
  return events;
}
const done = (events: AiStreamEvent[]) => (events.find((e) => e.type === 'done') as Extract<AiStreamEvent, { type: 'done' }>).message;
const ask = async (c: Client, chatId: string, body: Record<string, unknown>) => done(await streamOf(`/ai/chats/${chatId}/messages`, c, { parentId: null, ...body }));
const chatOf = async (c: Client, id: string) => (await c.get(`/ai/chats/${id}`)).body.chat as AiChatDTO;
const usage = async (c: Client, body: Record<string, unknown>) => (await c.post('/ai/context', body)).body.usage as AiContextUsage;

beforeAll(async () => {
  server = await startServer({ ai: { secretKey: null, mockProvider: true } });
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice', { capabilities: ['ai.use'] });
  bob = await createUser(admin, server, 'bob', { capabilities: ['ai.use'] });
  const conn = (await admin.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${server.url}/api/v1/_test/llm` })).body.connection;
  for (const m of (await admin.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[]) {
    models[m.modelId] = m.id;
    await admin.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  }
  await admin.put('/admin/ai/settings', { rateLimitPerMinute: 600 });
  vault = (await admin.post('/vaults', { name: 'Kontext' })).body.vault.id;
  await admin.post(`/vaults/${vault}/files`, { path: 'Offen.md', type: 'file', content: 'n'.repeat(2000) });
  await admin.post(`/vaults/${vault}/files`, { path: 'Geheim.md', type: 'file', content: 'g'.repeat(2000) });
  expect((await admin.post(`/vaults/${vault}/protections`, { path: 'Geheim.md', password: 'pw-1234', lockRead: true })).status).toBe(200);
  await admin.post(`/vaults/${vault}/files`, { path: 'Mappe/Eins.md', type: 'file', content: 'e'.repeat(2000) });
  await admin.post(`/vaults/${vault}/files`, { path: 'Mappe/Zu.md', type: 'file', content: 'z'.repeat(2000) });
  expect((await admin.post(`/vaults/${vault}/protections`, { path: 'Mappe/Zu.md', password: 'pw-1234', lockRead: true })).status).toBe(200);
  const aliceId = (await alice.get('/auth/me')).body.user.id;
  expect((await admin.put(`/vaults/${vault}/members/${aliceId}`, { role: 'viewer' })).status).toBe(200);
});
afterAll(() => server?.close());

describe('POST /ai/context (K7)', () => {
  it('without a known window shows the default window (estimated, 2.24 K1-01), measures with a set one', async () => {
    const id = (await alice.post('/ai/chats', {})).body.chat.id as string;
    const a1 = await ask(alice, id, { content: 'Hallo Welt' });
    expect(await usage(alice, { chatId: id })).toMatchObject({ contextLength: 32_768, estimated: true });
    await alice.patch(`/ai/chats/${id}`, { params: { contextLength: 2048, maxTokens: 256 }, systemPrompt: 'Antworte kurz.' });
    const u = await usage(alice, { chatId: id });
    expect(u).toMatchObject({ contextLength: 2048, maxTokens: 256, attached: 0 });
    expect(u.system).toBeGreaterThanOrEqual('Antworte kurz.'.length);
    // The visible conversation: question and answer.
    expect(u.history.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(u.history[1].chars).toBe(a1.content.length);
    // Another place in the tree (an edit of the first question): no history.
    expect((await usage(alice, { chatId: id, parentId: null })).history).toEqual([]);
  });

  it('counts attachments of the user only and the open note unless it is protected', async () => {
    const id = (await alice.post('/ai/chats', {})).body.chat.id as string;
    await alice.patch(`/ai/chats/${id}`, { params: { contextLength: 8192 } });
    const file = (await alice.req('POST', '/ai/files?name=notiz.txt', Buffer.from('t'.repeat(1000)))).body.file;
    const foreign = (await bob.req('POST', '/ai/files?name=fremd.txt', Buffer.from('f'.repeat(5000)))).body.file;
    expect(file?.id && foreign?.id).toBeTruthy();
    const withFile = await usage(alice, { chatId: id, attachments: [file.id] });
    expect(withFile.attached).toBeGreaterThan(1000);
    expect((await usage(alice, { chatId: id, attachments: [foreign.id] })).attached).toBe(0);
    const note = await usage(alice, { chatId: id, context: { vaultId: vault, path: 'Offen.md' } });
    expect(note.attached).toBeGreaterThan(2000);
    // Protected (read lock): it never goes to a model, so it does not count either; no error for the ring.
    const locked = await alice.post('/ai/context', { chatId: id, context: { vaultId: vault, path: 'Geheim.md' } });
    expect(locked.status).toBe(200);
    expect(locked.body.usage.attached).toBe(0);
  });

  it('counts the picked notes (K1 chips) as sending reads them: protected and foreign ones not', async () => {
    const id = (await alice.post('/ai/chats', {})).body.chat.id as string;
    await alice.patch(`/ai/chats/${id}`, { params: { contextLength: 8192 } });
    const open = await usage(alice, { chatId: id, notes: [{ vaultId: vault, path: 'Offen.md' }] });
    expect(open.attached).toBeGreaterThan(2000);
    // A folder brings its notes (the protected one stays out).
    const folder = await usage(alice, { chatId: id, notes: [{ vaultId: vault, path: 'Mappe', folder: true }] });
    expect(folder.attached).toBeGreaterThan(2000);
    expect(folder.attached).toBeLessThan(4000);
    expect((await usage(alice, { chatId: id, notes: [{ vaultId: vault, path: 'Geheim.md' }] })).attached).toBe(0);
    // A vault bob may not read: nothing counts, no error for the ring.
    const foreign = await bob.post('/ai/context', { notes: [{ vaultId: vault, path: 'Offen.md' }] });
    expect(foreign.status).toBe(200);
    expect(foreign.body.usage.attached).toBe(0);
  });

  it('a chat not created yet counts its chosen settings; a folder’s instructions count (draft and chat)', async () => {
    const draft = await usage(alice, { draft: { contextLength: 3000, maxTokens: 300, systemPrompt: 'Entwurfsprompt' } });
    expect(draft).toMatchObject({ contextLength: 3000, maxTokens: 300 });
    expect(draft.system).toBeGreaterThanOrEqual('Entwurfsprompt'.length);
    const folder = (await alice.post('/ai/folders', { name: 'Projekt', settings: { systemPrompt: 'O'.repeat(500) } })).body.folder;
    const inFolder = await usage(alice, { draft: { contextLength: 3000, folderId: folder.id } });
    expect(inFolder.system).toBeGreaterThanOrEqual(500);
    // Someone else's folder does not count.
    expect((await usage(bob, { draft: { contextLength: 3000, folderId: folder.id } })).system).toBeLessThan(500);
    const chatId = (await alice.post('/ai/chats', { folderId: folder.id })).body.chat.id as string;
    await alice.patch(`/ai/chats/${chatId}`, { params: { contextLength: 3000 } });
    const u = await usage(alice, { chatId });
    expect(u.system).toBeGreaterThanOrEqual(500);
    expect(u.system).toBeLessThan(1000);
  });

  it('a new chat uses the chosen model’s window; foreign chats and image models do not answer', async () => {
    await admin.patch(`/admin/ai/models/${models['mock-vision']}`, { params: { contextLength: 16_000 } });
    expect((await usage(alice, { modelId: models['mock-vision'] })).contextLength).toBe(16_000);
    expect((await usage(alice, {})).contextLength).toBe(32_768);
    const own = (await alice.post('/ai/chats', {})).body.chat.id as string;
    expect((await bob.post('/ai/context', { chatId: own })).status).toBe(404);
    expect((await alice.post('/ai/context', { chatId: own, parentId: 'nicht-da' })).status).toBe(404);
  });
});

describe('thumbs up/down on answers (K12)', () => {
  let chatId = '';
  let answer: AiMessageDTO;
  it('rates, changes and removes; the chat carries the rating', async () => {
    chatId = (await alice.post('/ai/chats', {})).body.chat.id;
    answer = await ask(alice, chatId, { content: 'Wie tief ein Fundament?' });
    expect((await alice.put(`/ai/messages/${answer.id}/feedback`, { rating: 1, reasons: ['long'], comment: 'egal' })).body.feedback).toEqual({ rating: 1, reasons: [] });
    expect((await chatOf(alice, chatId)).messages.find((m) => m.id === answer.id)!.feedback).toEqual({ rating: 1, reasons: [] });
    const down = await alice.put(`/ai/messages/${answer.id}/feedback`, { rating: -1, reasons: ['long', 'notes', 'long'], comment: '  zu ausschweifend ' });
    expect(down.body.feedback).toEqual({ rating: -1, reasons: ['long', 'notes'], comment: 'zu ausschweifend' });
    expect((await chatOf(alice, chatId)).messages.find((m) => m.id === answer.id)!.feedback).toEqual(down.body.feedback);
    expect(server.services.db.get('SELECT COUNT(*) AS n FROM ai_feedback WHERE message_id = ?', answer.id)!.n).toBe(1);
    expect((await alice.del(`/ai/messages/${answer.id}/feedback`)).status).toBe(200);
    expect((await chatOf(alice, chatId)).messages.find((m) => m.id === answer.id)!.feedback).toBeUndefined();
  });

  it('refuses foreign answers, questions, unknown reasons and running answers', async () => {
    expect((await bob.put(`/ai/messages/${answer.id}/feedback`, { rating: 1 })).status).toBe(404);
    expect((await bob.del(`/ai/messages/${answer.id}/feedback`)).status).toBe(404);
    expect((await alice.put(`/ai/messages/${answer.parentId}/feedback`, { rating: 1 })).status).toBe(400);
    expect((await alice.put(`/ai/messages/${answer.id}/feedback`, { rating: 2 })).status).toBe(400);
    expect((await alice.put(`/ai/messages/${answer.id}/feedback`, { rating: -1, reasons: ['frech'] })).status).toBe(400);
    server.services.db.run("UPDATE ai_messages SET status = 'streaming' WHERE id = ?", answer.id);
    expect((await alice.put(`/ai/messages/${answer.id}/feedback`, { rating: 1 })).status).toBe(409);
    server.services.db.run("UPDATE ai_messages SET status = 'done' WHERE id = ?", answer.id);
  });

  it('counts per model in the statistics; a deleted chat keeps the numbers, not the comment', async () => {
    await alice.put(`/ai/messages/${answer.id}/feedback`, { rating: -1, reasons: ['wrong'], comment: 'privat' });
    const other = await ask(alice, chatId, { parentId: answer.id, content: 'Und bei Frost?' });
    await alice.put(`/ai/messages/${other.id}/feedback`, { rating: 1 });
    const stats = (await admin.get('/admin/ai/stats?days=30')).body;
    const row = stats.feedback.byModel.find((r: { key: string }) => r.key === models['mock-model']);
    expect(row).toMatchObject({ label: 'mock-model', up: 1, down: 1 });
    expect(stats.feedback.reasons).toEqual([{ reason: 'wrong', count: 1 }]);
    expect(JSON.stringify(stats)).not.toContain('privat');
    expect((await alice.get('/admin/ai/stats')).status).toBe(403);
    expect((await alice.del(`/ai/chats/${chatId}`)).status).toBe(200);
    const kept = server.services.db.all('SELECT * FROM ai_feedback WHERE model_id = ?', models['mock-model']);
    expect(kept.length).toBeGreaterThanOrEqual(2);
    expect(kept.every((r) => r.message_id === null && r.comment === null && r.user_id === null)).toBe(true);
    expect((await admin.get('/admin/ai/stats?days=30')).body.feedback.byModel.find((r: { key: string }) => r.key === models['mock-model'])).toMatchObject({ up: 1, down: 1 });
  });

  it('the table and its trigger survive running the migration again', () => {
    const db = server.services.db;
    expect(db.get("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'ai_feedback'")?.ok).toBe(1);
    expect(db.get("SELECT 1 AS ok FROM sqlite_master WHERE type = 'trigger' AND name = 'ai_feedback_message_gone'")?.ok).toBe(1);
    const sql = (db.raw.prepare("SELECT sql FROM sqlite_master WHERE name = 'ai_feedback'").get() as { sql: string }).sql;
    expect(sql).toContain('message_id TEXT UNIQUE');
  });
});

describe('comparing two models (K11)', () => {
  it('asks a second model next to an answer, keeps the pair through the stream, counts both requests', async () => {
    const chatId = (await alice.post('/ai/chats', {})).body.chat.id as string;
    const a = await ask(alice, chatId, { content: 'Punktfundament Tiefe?' });
    const before = Number(server.services.db.get("SELECT COUNT(*) AS n FROM ai_usage WHERE kind = 'chat' AND model_id = ?", models['mock-reasoner'])!.n);
    const events = await streamOf(`/ai/messages/${a.id}/regenerate`, alice, { modelId: models['mock-reasoner'], compare: true });
    const meta = events.find((e) => e.type === 'meta') as Extract<AiStreamEvent, { type: 'meta' }>;
    expect(meta.message.extra.arena).toEqual({ pair: a.id });
    const b = done(events);
    expect(b.modelId).toBe(models['mock-reasoner']);
    expect(b.parentId).toBe(a.parentId);
    // Stored with the answer (generate writes its extra at the end).
    const chat = await chatOf(alice, chatId);
    expect(chat.messages.find((m) => m.id === b.id)!.extra.arena).toEqual({ pair: a.id });
    expect(chat.currentLeafId).toBe(b.id);
    expect(Number(server.services.db.get("SELECT COUNT(*) AS n FROM ai_usage WHERE kind = 'chat' AND model_id = ?", models['mock-reasoner'])!.n)).toBe(before + 1);
    // Without `compare` a regenerated answer is a plain variant.
    const plain = done(await streamOf(`/ai/messages/${a.id}/regenerate`, alice, {}));
    expect(plain.extra.arena).toBeUndefined();

    // "Diese nehmen" on the first: it becomes the visible answer, the second stays a variant; the pick rates it.
    expect((await bob.post(`/ai/messages/${a.id}/arena`, { verdict: 'this' })).status).toBe(404);
    expect((await alice.post(`/ai/messages/${plain.id}/arena`, { verdict: 'this' })).status).toBe(400);
    server.services.db.run("UPDATE ai_messages SET status = 'streaming' WHERE id = ?", b.id);
    expect((await alice.post(`/ai/messages/${a.id}/arena`, { verdict: 'this' })).status).toBe(409);
    server.services.db.run("UPDATE ai_messages SET status = 'done' WHERE id = ?", b.id);
    const picked = (await alice.post(`/ai/messages/${a.id}/arena`, { verdict: 'this' })).body.chat as AiChatDTO;
    expect(picked.currentLeafId).toBe(a.id);
    expect(picked.messages.find((m) => m.id === b.id)!.extra.arena).toEqual({ pair: a.id, picked: a.id });
    expect(picked.messages.find((m) => m.id === a.id)!.feedback).toEqual({ rating: 1, reasons: [], source: 'arena' });
    expect(picked.messages.find((m) => m.id === b.id)!.feedback).toBeUndefined();
    const stats = (await admin.get('/admin/ai/stats?days=30')).body.feedback;
    expect(stats.byModel.find((r: { key: string }) => r.key === models['mock-model']).arena).toBeGreaterThanOrEqual(1);
  });

  it('a chain: A|B with B picked, then B|C – “Diese nehmen” on B decides B|C, not A|B again', async () => {
    const chatId = (await alice.post('/ai/chats', {})).body.chat.id as string;
    const a = await ask(alice, chatId, { content: 'Kette' });
    const b = done(await streamOf(`/ai/messages/${a.id}/regenerate`, alice, { modelId: models['mock-reasoner'], compare: true }));
    expect((await alice.post(`/ai/messages/${b.id}/arena`, { verdict: 'this' })).body.chat.currentLeafId).toBe(b.id);
    const c = done(await streamOf(`/ai/messages/${b.id}/regenerate`, alice, { modelId: models['mock-vision'], compare: true }));
    expect(c.extra.arena).toEqual({ pair: b.id });
    const chat = (await alice.post(`/ai/messages/${b.id}/arena`, { verdict: 'this' })).body.chat as AiChatDTO;
    expect(chat.currentLeafId).toBe(b.id);
    expect(chat.messages.find((m) => m.id === c.id)!.extra.arena).toEqual({ pair: b.id, picked: b.id });
    expect(chat.messages.find((m) => m.id === b.id)!.extra.arena).toEqual({ pair: a.id, picked: b.id });
    // Decided both: a pick on B now takes the newest comparison (B|C) again, never A|B.
    const again = (await alice.post(`/ai/messages/${b.id}/arena`, { verdict: 'tie' })).body.chat as AiChatDTO;
    expect(again.messages.find((m) => m.id === c.id)!.extra.arena?.picked).toBe('tie');
    expect(again.messages.find((m) => m.id === b.id)!.extra.arena?.picked).toBe(b.id);
  });

  it('“both good” and “both bad” rate both, but never over the user’s own thumbs', async () => {
    const chatId = (await alice.post('/ai/chats', {})).body.chat.id as string;
    const a = await ask(alice, chatId, { content: 'Zweite Frage' });
    const b = done(await streamOf(`/ai/messages/${a.id}/regenerate`, alice, { modelId: models['mock-vision'], compare: true }));
    await alice.put(`/ai/messages/${a.id}/feedback`, { rating: 1 });
    const chat = (await alice.post(`/ai/messages/${b.id}/arena`, { verdict: 'bad' })).body.chat as AiChatDTO;
    expect(chat.messages.find((m) => m.id === a.id)!.feedback).toEqual({ rating: 1, reasons: [] });
    expect(chat.messages.find((m) => m.id === b.id)!.feedback).toEqual({ rating: -1, reasons: [], source: 'arena' });
    expect(chat.messages.find((m) => m.id === b.id)!.extra.arena?.picked).toBe('bad');
    // The view stays where it was.
    expect(chat.currentLeafId).toBe(b.id);
  });
});
