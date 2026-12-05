import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AI_SERVER_DEFAULTS, answerNoteMarkdown, createSseParser, USER_SETTINGS_DEFAULTS, type AiMessageDTO, type AiMessageExtra, type AiStreamEvent } from '@vault/shared';
import { buildRequest, noteTrimmed, type PromptSource } from '../src/services/ai/prompt-builder.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/** 2.18.2, package QK: an answer as a note (Q-76), older messages that no longer fit the context window (Q-82). */

const message = (id: string, parentId: string | null, role: 'user' | 'assistant', content: string, extra: AiMessageDTO['extra'] = {}): AiMessageDTO => ({ id, parentId, role, content, reasoning: '', reasoningMs: null, extra, modelId: null, modelName: null, attachments: [], status: 'done', error: null, tokensIn: null, tokensOut: null, durationMs: null, createdAt: '' });
const source = (messages: AiMessageDTO[], contextLength: number | null): PromptSource => ({
  settings: AI_SERVER_DEFAULTS,
  user: { id: 'u', username: 'u', displayName: 'U' } as never,
  prefs: USER_SETTINGS_DEFAULTS as never,
  chatId: 'c',
  chat: { params_json: '{}', system_prompt: '' },
  model: { params_json: JSON.stringify({ maxTokens: 100 }), system_prompt: '', model_id: 'm', thinking: 0, vision: 0 },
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
const long = (c: string) => c.repeat(1500);

describe('older messages left out of the context window are counted (Q-82)', () => {
  const history = [message('q1', null, 'user', long('a')), message('a1', 'q1', 'assistant', long('b')), message('q2', 'a1', 'user', long('c')), message('a2', 'q2', 'assistant', long('d')), message('q3', 'a2', 'user', 'Und jetzt?')];

  it('says how many messages went, nothing when all fit or no length is set', async () => {
    // 1100 tokens, 100 for the answer: about 4000 characters, room for the newest answer and question only.
    const tight = await buildRequest(source(history, 1100));
    expect(tight.messages.map((m) => m.text.slice(0, 1))).toEqual(['c', 'd', 'U']);
    expect(tight.contextTrimmed).toBe(2);
    expect((await buildRequest(source(history, 100_000))).contextTrimmed).toBeUndefined();
    expect((await buildRequest(source(history, null))).contextTrimmed).toBeUndefined();
  });

  it('counts an answer dropped so that the conversation starts with a question', async () => {
    // Room for the last answer and question but not the one before: the leading answer goes too.
    const h = [message('q1', null, 'user', long('a')), message('a1', 'q1', 'assistant', 'kurz'), message('q2', 'a1', 'user', long('c'))];
    const req = await buildRequest(source(h, 600));
    expect(req.messages.map((m) => m.role)).toEqual(['user']);
    expect(req.contextTrimmed).toBe(2);
  });

  it('keeps the number on the answer and drops it when a rebuilt request fits', () => {
    const extra: AiMessageExtra = {};
    noteTrimmed(extra, { contextTrimmed: 3 });
    expect(extra.contextTrimmed).toBe(3);
    noteTrimmed(extra, {});
    expect('contextTrimmed' in extra).toBe(false);
  });
});

describe('one answer as the text of a note (Q-76)', () => {
  it('writes what the answer shows and its sources, escaped like the chat export', () => {
    const md = answerNoteMarkdown({ content: '  Antwort [1]  ', reasoning: '', reasoningMs: null, extra: { sources: [{ n: 1, title: 'Titel [mit] *Stern*', url: 'https://example.com', snippet: '', fetched: false }] } });
    expect(md).toBe('Antwort [1]\n\n- \\[1\\] Titel \\[mit\\] \\*Stern\\* – https://example.com\n');
    expect(answerNoteMarkdown({ content: 'Nur Text', reasoning: '', reasoningMs: null, extra: {} })).toBe('Nur Text\n');
  });
});

let server: TestServer;
let admin: Client;
let alice: Client;

async function ask(chatId: string, body: Record<string, unknown>): Promise<AiMessageDTO> {
  const res = await fetch(`${server.url}/api/v1/ai/chats/${chatId}/messages`, { method: 'POST', headers: { Authorization: `Bearer ${alice.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ parentId: null, ...body }) });
  if (res.headers.get('content-type')?.includes('json')) throw new Error(await res.text());
  const events: AiStreamEvent[] = [];
  const p = createSseParser((_e, d) => events.push(JSON.parse(d)));
  p.push(await res.text());
  p.end();
  return (events.find((e) => e.type === 'done') as Extract<AiStreamEvent, { type: 'done' }>).message;
}

beforeAll(async () => {
  server = await startServer({ ai: { secretKey: null, mockProvider: true } });
  const mock = `${server.url}/api/v1/_test`;
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice', { capabilities: ['ai.use'] });
  const conn = (await admin.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${mock}/llm` })).body.connection;
  const models = (await admin.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
  for (const m of models) await admin.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  await admin.put('/admin/ai/settings', { rateLimitPerMinute: 600 });
});
afterAll(() => server?.close());

describe('the answer tells when older messages were not sent (Q-82)', () => {
  it('stores extra.contextTrimmed with the answer, also after reloading the chat', async () => {
    const id = (await alice.post('/ai/chats', {})).body.chat.id as string;
    // A context length of the chat (chat settings → parameters).
    await alice.patch(`/ai/chats/${id}`, { params: { contextLength: 800, maxTokens: 100 } });
    const a1 = await ask(id, { content: `erste ${'x'.repeat(1200)}` });
    expect(a1.extra.contextTrimmed).toBeUndefined();
    const a2 = await ask(id, { parentId: a1.id, content: `zweite ${'y'.repeat(1200)}` });
    const a3 = await ask(id, { parentId: a2.id, content: 'dritte' });
    expect(a3.extra.contextTrimmed).toBeGreaterThanOrEqual(2);
    const stored = ((await alice.get(`/ai/chats/${id}`)).body.chat.messages as AiMessageDTO[]).find((m) => m.id === a3.id)!;
    expect(stored.extra.contextTrimmed).toBe(a3.extra.contextTrimmed);
  });
});
