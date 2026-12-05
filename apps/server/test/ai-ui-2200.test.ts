import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSseParser, splitUiBlocks } from '@vault/shared';
import { APP_SANDBOX_CSP } from '../src/routes/app-sandbox.js';
import { askFields, askValues, uiPrompt } from '../src/services/ai/ui-tools.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/** 2.20: interactive views – prompt per switch, `ask_user`, kept state, the mini app sandbox. */

type Ev = { type: string; message?: { id: string; content: string; extra: Record<string, unknown> }; ask?: { id: string; answer?: unknown; skipped?: boolean } | null };

async function sse(res: Response, onEvent: (ev: Ev) => void = () => undefined): Promise<Ev[]> {
  const events: Ev[] = [];
  const p = createSseParser((_e, d) => {
    const ev = JSON.parse(d) as Ev;
    events.push(ev);
    onEvent(ev);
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

let srv: TestServer;
let owner: Client;
let bob: Client;

beforeAll(async () => {
  srv = await startServer({ ai: { secretKey: null, mockProvider: true } });
  owner = await setupAdmin(srv);
  bob = await createUser(owner, srv, 'bob', { capabilities: ['ai.use'] });
  const conn = (await owner.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${srv.url}/api/v1/_test/llm` })).body.connection;
  const models = (await owner.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
  for (const m of models) await owner.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  await owner.put('/admin/ai/settings', { rateLimitPerMinute: 600 });
});
afterAll(() => srv?.close());

async function ask(c: Client, content: string, extra: Record<string, unknown> = {}, onEvent?: (ev: Ev, mid: string) => void) {
  const chat = (await c.post('/ai/chats', {})).body.chat.id as string;
  const res = await fetch(`${srv.url}/api/v1/ai/chats/${chat}/messages`, { method: 'POST', headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ parentId: null, content, ...extra }) });
  let mid = '';
  const events = await sse(res, (ev) => {
    if (ev.type === 'meta') mid = ev.message!.id;
    onEvent?.(ev, mid);
  });
  const done = events.find((e) => e.type === 'done')!;
  return { chat, events, done: done.message!, meta: events.find((e) => e.type === 'meta') as unknown as { userMessage: { id: string; extra: Record<string, unknown> } } };
}

const lastSystem = async () => {
  const last = (await owner.get('/_test/llm/last')).body.last as { messages: { role: string; content: unknown }[] };
  return last.messages
    .filter((m) => m.role === 'system')
    .map((m) => String(m.content))
    .join('\n');
};

describe('switches and the system prompt', () => {
  it('teaches views and mini apps by default, and only what is on', async () => {
    const cfg = (await bob.get('/ai/config')).body as { tools: { ui?: boolean; apps?: boolean } };
    expect(cfg.tools).toMatchObject({ ui: true, apps: true });
    const r = await ask(bob, 'zeig-ansicht bitte');
    const sys = await lastSystem();
    expect(sys).toContain('## Interaktive Ansichten');
    expect(sys).toContain('## Mini-Apps');
    const blocks = splitUiBlocks(r.done.content).filter((s) => s.kind === 'ui');
    expect(blocks).toHaveLength(1);
    // Per question off: neither paragraph, the mock answers without a view.
    const off = await ask(bob, 'zeig-ansicht', { tools: { ui: false, apps: false } });
    expect(await lastSystem()).not.toContain('## Interaktive Ansichten');
    expect(off.done.content).toContain('Ohne Ansichten');
    // The user's own default.
    expect((await bob.patch('/auth/me/settings', { ai: { toolsApps: false } })).status).toBe(200);
    await ask(bob, 'hallo');
    const s2 = await lastSystem();
    expect(s2).toContain('## Interaktive Ansichten');
    expect(s2).not.toContain('## Mini-Apps');
    await bob.patch('/auth/me/settings', { ai: { toolsApps: true } });
  });

  it('switched off by the admin: not in the prompt, not in the client config, not by a switch of the question', async () => {
    await owner.put('/admin/ai/settings', { tools: { uiEnabled: false } });
    expect((await bob.get('/ai/config')).body.tools.ui).toBe(false);
    await ask(bob, 'hallo', { tools: { ui: true } });
    expect(await lastSystem()).not.toContain('## Interaktive Ansichten');
    await owner.put('/admin/ai/settings', { tools: { uiEnabled: true } });
  });

  it('builds the paragraph from the kinds', () => {
    expect(uiPrompt({ ui: false, apps: false })).toBeNull();
    expect(uiPrompt({ ui: true, apps: false }, { ask: true })).toContain('ask_user');
    expect(uiPrompt({ ui: false, apps: true })).not.toContain('vault-ui mit JSON');
    expect(uiPrompt({ ui: true, apps: true }, { spoken: true })).toContain('Sprachgespräch');
    // Short enough for small local models (about 1.5k tokens at ~4 characters each).
    expect(uiPrompt({ ui: true, apps: true }, { ask: true })!.length).toBeLessThan(6500);
    // Small windows get the short form.
    expect(uiPrompt({ ui: true, apps: true }, { compact: true })!.length).toBeLessThan(1500);
  });
});

describe('ask_user', () => {
  // `ask_user` only comes next to other tools: a vault gives the owner the notes tools.
  beforeAll(async () => {
    expect((await owner.post('/vaults', { name: 'Vault für Rückfragen' })).status).toBe(200);
  });

  const call = 'ruf ask_user json<<<{"title":"Rückfrage","fields":[{"id":"dauer","label":"Wie lange?","type":"choice","options":["1 Woche","2 Wochen"],"required":true},{"id":"budget","label":"Budget","type":"number"}]}>>>';

  it('shows the form, waits and goes on with the answer', async () => {
    let asked: Ev['ask'] = null;
    const r = await ask(owner, call, {}, (ev, mid) => {
      if (ev.type === 'ask' && ev.ask && ev.ask.answer === undefined && !ev.ask.skipped) {
        asked = ev.ask;
        // Someone else cannot answer it.
        void bob.post(`/ai/messages/${mid}/ask-answer`, { callId: ev.ask.id, values: { dauer: '2 Wochen' } }).then((x) => {
          expect(x.status).toBe(404);
          void owner.post(`/ai/messages/${mid}/ask-answer`, { callId: ev.ask!.id, values: { dauer: '1 Woche', budget: '900', fremd: 'x' } });
        });
      }
    });
    expect(asked).toBeTruthy();
    expect(r.done.content).toContain('Antworten des Nutzers');
    expect(r.done.content).toContain('"1 Woche"');
    expect(r.done.content).toContain('900');
    expect(r.done.content).not.toContain('fremd');
    expect(r.done.extra.pendingAsk).toMatchObject({ answer: { dauer: '1 Woche', budget: 900 } });
  });

  it('skipping lets the model assume', async () => {
    const r = await ask(owner, call, {}, (ev, mid) => {
      if (ev.type === 'ask' && ev.ask && ev.ask.answer === undefined && !ev.ask.skipped) void owner.post(`/ai/messages/${mid}/ask-answer`, { callId: ev.ask.id, skipped: true });
    });
    expect(r.done.content).toContain('übersprungen');
    expect(r.done.extra.pendingAsk).toMatchObject({ skipped: true });
  });

  it('cleans the fields and the answers', () => {
    const fields = askFields([{ id: 'a', label: 'A', type: 'choice', options: ['x', 'y'], multi: true }, { id: 'a', label: 'doppelt', type: 'text' }, { id: 'b c', label: 'kaputt', type: 'text' }, { id: 'n', label: 'N', type: 'number' }, { id: 'c', label: 'leer', type: 'choice' }]);
    expect(fields.map((f) => f.id)).toEqual(['a', 'n', 'c']);
    expect(fields[2].type).toBe('text');
    expect(askValues(fields, { a: ['x', 'z'], n: 'abc', c: 'frei' })).toEqual({ a: ['x'], c: 'frei' });
  });
});

describe('kept state and sent inputs', () => {
  it('keeps the values of a view, only for the owner and within the limit', async () => {
    const r = await ask(bob, 'zeig-ansicht');
    const mid = r.done.id;
    const ok = await bob.put(`/ai/messages/${mid}/ui-state`, { block: 0, state: { a: 7 } });
    expect(ok.status).toBe(200);
    expect(ok.body.uiState).toEqual({ '0': { a: 7 } });
    const chat = (await bob.get(`/ai/chats/${r.chat}`)).body.chat as { messages: { id: string; extra: { uiState?: unknown } }[] };
    expect(chat.messages.find((m) => m.id === mid)?.extra.uiState).toEqual({ '0': { a: 7 } });
    expect((await owner.put(`/ai/messages/${mid}/ui-state`, { block: 0, state: { a: 1 } })).status).toBe(404);
    expect((await bob.put(`/ai/messages/${mid}/ui-state`, { block: 1, state: { big: 'x'.repeat(70_000) } })).status).toBe(400);
    expect((await bob.put(`/ai/messages/${r.meta.userMessage.id}/ui-state`, { block: 0, state: { a: 1 } })).status).toBe(400);
    expect((await bob.put(`/ai/messages/${mid}/ui-state`, { block: 0, state: null })).body.uiState).toEqual({});
  });

  it('stores what a view sent with the question', async () => {
    const r = await ask(bob, 'Eingaben aus „Testrechner“\n\n```json\n{"a":3}\n```', { uiInput: { title: 'Testrechner', summary: 'Zahl: 3', messageId: 'x1', block: 0, kind: 'ui' } });
    expect(r.meta.userMessage.extra.uiInput).toEqual({ title: 'Testrechner', summary: 'Zahl: 3', messageId: 'x1', block: 0, kind: 'ui' });
  });
});

describe('the mini app sandbox', () => {
  it('serves the page with an opaque origin, no network and no popups', async () => {
    const res = await fetch(`${srv.url}/api/v1/ai/app-sandbox`);
    expect(res.status).toBe(200);
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toBe(APP_SANDBOX_CSP);
    expect(csp).toContain("connect-src 'none'");
    expect(csp).toContain("frame-src 'none'");
    expect(csp).toContain("form-action 'none'");
    expect(csp).toMatch(/sandbox allow-scripts$/);
    expect(csp).not.toContain('allow-popups');
    expect(csp).not.toContain('allow-same-origin');
    expect(csp).not.toMatch(/https:/);
    expect(await res.text()).toContain('vault-app-ready');
  });
});
