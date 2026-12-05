import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AI_SERVER_DEFAULTS, createSseParser, USER_SETTINGS_DEFAULTS, type AiMessageDTO, type AiUiContextEntry } from '@vault/shared';
import { buildRequest, type PromptSource } from '../src/services/ai/prompt-builder.js';
import { Client, setupAdmin, startServer, type TestServer } from './helpers.js';

/** 2.20: silent context of the views – the values of the cards go with the next question as `<ansicht>` data, no chip. */

const message = (id: string, parentId: string | null, role: 'user' | 'assistant', content: string, extra: AiMessageDTO['extra'] = {}): AiMessageDTO => ({
  id,
  parentId,
  role,
  content,
  reasoning: '',
  reasoningMs: null,
  extra,
  modelId: null,
  modelName: null,
  attachments: [],
  status: 'done',
  error: null,
  tokensIn: null,
  tokensOut: null,
  durationMs: null,
  createdAt: '',
});
const source = (messages: AiMessageDTO[]): PromptSource => ({
  settings: AI_SERVER_DEFAULTS,
  user: { id: 'u', username: 'u', displayName: 'U' } as never,
  prefs: USER_SETTINGS_DEFAULTS as never,
  chatId: 'c',
  chat: { params_json: '{}', system_prompt: '' },
  model: { params_json: '{}', system_prompt: '', model_id: 'm', thinking: 0, vision: 0 },
  answer: message('a-new', messages.at(-1)!.id, 'assistant', ''),
  messages,
  memories: [],
  contextProviders: [],
  contextLength: null,
  keepAlive: () => undefined,
  file: () => undefined,
  imageBase64: () => '',
  codeUsable: () => false,
});
const entry: AiUiContextEntry = { messageId: 'a1', block: 0, kind: 'ui', title: 'Kredit', values: { zins: 7 }, computed: { rate: 70 } };

describe('prompt', () => {
  it('the question carries its cards as marked data before the text; the system prompt stays as it is', async () => {
    const h = [message('q1', null, 'user', 'Rechne'), message('a1', 'q1', 'assistant', 'Hier'), message('q2', 'a1', 'user', 'Und jetzt?', { uiContext: [entry] })];
    const req = await buildRequest(source(h));
    const q = req.messages.at(-1)!;
    expect(q.role).toBe('user');
    expect(q.text).toMatch(/^<ansicht titel="Kredit" art="Ansicht" hinweis="[^"]+">\{"eingaben":\{"zins":7\},"berechnet":\{"rate":70\}\}<\/ansicht>\n\nUnd jetzt\?$/);
    expect(req.messages[0].text).toBe('Rechne');
    expect(req.system).not.toContain('<ansicht');
  });
});

let srv: TestServer;
let owner: Client;

beforeAll(async () => {
  srv = await startServer({ ai: { secretKey: null, mockProvider: true } });
  owner = await setupAdmin(srv);
  const conn = (await owner.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${srv.url}/api/v1/_test/llm` })).body.connection;
  const models = (await owner.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
  for (const m of models) await owner.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  await owner.put('/admin/ai/settings', { rateLimitPerMinute: 600 });
});
afterAll(() => srv?.close());

async function ask(body: Record<string, unknown>) {
  const chat = (await owner.post('/ai/chats', {})).body.chat.id as string;
  const res = await fetch(`${srv.url}/api/v1/ai/chats/${chat}/messages`, { method: 'POST', headers: { Authorization: `Bearer ${owner.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ parentId: null, ...body }) });
  expect(res.status).toBe(200);
  const events: { type: string; userMessage?: AiMessageDTO }[] = [];
  const p = createSseParser((_e, d) => events.push(JSON.parse(d)));
  p.push(await res.text());
  p.end();
  const user = events.find((e) => e.type === 'meta')!.userMessage!;
  const last = (await owner.get('/_test/llm/last')).body.last as { messages: { role: string; content: unknown }[] };
  const asked = String(last.messages.filter((m) => m.role === 'user').at(-1)?.content ?? '');
  return { user, asked, stored: (await owner.get(`/ai/chats/${chat}`)).body.chat.messages.find((m: AiMessageDTO) => m.id === user.id) as AiMessageDTO };
}

describe('POST /ai/chats/:id/messages with uiContext', () => {
  it('kept with the question and sent to the model', async () => {
    const r = await ask({ content: 'Was kostet das?', uiContext: [entry] });
    expect(r.user.extra.uiContext).toEqual([entry]);
    expect(r.stored.extra.uiContext).toEqual([entry]);
    expect(r.user.extra.uiInput).toBeUndefined();
    expect(r.asked).toContain('<ansicht titel="Kredit"');
    expect(r.asked).toContain('"zins":7');
  });

  it('dropped with the views switched off, for mini apps with apps off, and with a question sent by a card', async () => {
    expect((await ask({ content: 'a', uiContext: [entry], tools: { ui: false } })).user.extra.uiContext).toBeUndefined();
    const app: AiUiContextEntry = { messageId: 'a1', block: 1, kind: 'app', title: 'Zähler', values: { n: 1 } };
    expect((await ask({ content: 'b', uiContext: [entry, app], tools: { apps: false } })).user.extra.uiContext).toEqual([entry]);
    const sent = await ask({ content: 'c', uiContext: [entry], uiInput: { title: 'Kredit', summary: 's', messageId: 'a1', block: 0, kind: 'ui' } });
    expect(sent.user.extra.uiContext).toBeUndefined();
    expect(sent.asked).not.toContain('<ansicht');
    await owner.put('/admin/ai/settings', { tools: { uiEnabled: false } });
    expect((await ask({ content: 'd', uiContext: [entry] })).user.extra.uiContext).toBeUndefined();
    await owner.put('/admin/ai/settings', { tools: { uiEnabled: true } });
  });

  it('too much context is cut to the cap, a malformed one refused', async () => {
    const big = (i: number): AiUiContextEntry => ({ ...entry, block: i, values: { text: 'x'.repeat(250), more: 'y'.repeat(250) }, computed: { list: Array.from({ length: 40 }, (_, k) => k) } });
    const r = await ask({ content: 'e', uiContext: Array.from({ length: 8 }, (_, i) => big(i)) });
    expect(JSON.stringify(r.user.extra.uiContext).length).toBeLessThanOrEqual(4096);
    expect(r.user.extra.uiContext!.length).toBeGreaterThan(0);
    const chat = (await owner.post('/ai/chats', {})).body.chat.id as string;
    expect((await owner.post(`/ai/chats/${chat}/messages`, { parentId: null, content: 'f', uiContext: [{ ...entry, kind: 'evil' }] })).status).toBe(400);
  });
});
