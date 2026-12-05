import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { attentionKey, chatErrorReason, createSseParser, type AiChatSummary, type AiLiveEvent, type AiStreamEvent } from '@vault/shared';
import type { ToolEntry, ToolSource } from '../src/services/ai/tools.js';
import { readerAttention } from '../src/services/ai/chat-store.js';
import { Client, createUser, setupAdmin, startServer, waitFor, type TestServer } from './helpers.js';

/**
 * Hints in the chat list (2.25.1, D1): a chat whose answer waits for the user's OK (tool approval, `ask_user`) or whose
 * last answer failed carries `attention` in its summary; the live channel tells open tabs at once; readers of a
 * shared chat see the kind only (S-200).
 */

vi.setConfig({ testTimeout: 30_000 });

describe('chatErrorReason', () => {
  it('sorts provider errors into the fixed reasons', () => {
    expect(chatErrorReason({ message: 'x', interrupted: true })).toBe('interrupted');
    expect(chatErrorReason({ message: '429: You exceeded your current quota', status: 429, code: 'insufficient_quota' })).toBe('quota');
    expect(chatErrorReason({ message: 'Das Nutzungslimit des ChatGPT-Abos ist erreicht.' })).toBe('quota');
    expect(chatErrorReason({ message: "You've hit your limit · resets 6pm" })).toBe('quota');
    expect(chatErrorReason({ message: '429: Rate limit reached' })).toBe('rate');
    expect(chatErrorReason({ message: 'Zu viele Anfragen. Bitte kurz warten.', status: 429, code: 'rate_limited' })).toBe('rate');
    expect(chatErrorReason({ message: '404: The model does not exist', code: 'model_not_found' })).toBe('model');
    expect(chatErrorReason({ message: 'Dieses Modell ist für dich nicht freigegeben' })).toBe('model');
    expect(chatErrorReason({ message: 'Verbindung fehlgeschlagen: ECONNREFUSED' })).toBe('unreachable');
    expect(chatErrorReason({ message: '503: Service Unavailable' })).toBe('unreachable');
    expect(chatErrorReason({ message: 'Das Modell hat keine Antwort geliefert.' })).toBe('other');
    expect(chatErrorReason({ message: null })).toBe('other');
  });

  it('readers get the kind only, and a key per failure', () => {
    expect(readerAttention({ kind: 'approval', messageId: 'm', tool: 'schreiben', ask: true })).toEqual({ kind: 'approval', messageId: 'm' });
    expect(readerAttention({ kind: 'error', messageId: 'm', at: 't', reason: 'quota' })).toEqual({ kind: 'error', messageId: 'm', at: 't' });
    expect(attentionKey({ kind: 'error', messageId: null, at: 't' })).not.toBe(attentionKey({ kind: 'error', messageId: null, at: 't2' }));
  });
});

let server: TestServer;
let admin: Client;
let alice: Client;
let bob: Client;
let bobId: string;

const schreiben: ToolEntry = {
  name: 'att_schreiben',
  source: 'att',
  sourceName: 'Hinweisquelle',
  tool: 'schreiben',
  description: 'Schreibt etwas',
  parameters: { type: 'object', properties: {} },
  approval: 'ask',
  mode: 'tool',
  async *run() {
    return { text: 'geschrieben' };
  },
};
const source: ToolSource = { tools: () => ({ tools: [schreiben] }) };

async function ask(c: Client, chatId: string, content: string, onEvent: (ev: AiStreamEvent) => void | Promise<void> = () => undefined): Promise<AiStreamEvent[]> {
  const res = await fetch(`${server.url}/api/v1/ai/chats/${chatId}/messages`, { method: 'POST', headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ parentId: null, content }) });
  if (res.headers.get('content-type')?.includes('json')) throw new Error(JSON.stringify({ status: res.status, body: await res.json() }));
  const events: AiStreamEvent[] = [];
  const queue: Promise<void>[] = [];
  const p = createSseParser((_e, d) => {
    const ev = JSON.parse(d) as AiStreamEvent;
    events.push(ev);
    queue.push(Promise.resolve(onEvent(ev)));
  });
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    p.push(dec.decode(value, { stream: true }));
  }
  p.end();
  await Promise.all(queue);
  return events;
}

/** The next question goes on from the current leaf. */
async function askOn(c: Client, chatId: string, content: string) {
  const chat = (await c.get(`/ai/chats/${chatId}`)).body.chat;
  const res = await fetch(`${server.url}/api/v1/ai/chats/${chatId}/messages`, { method: 'POST', headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ parentId: chat.currentLeafId, content }) });
  await res.text();
}

const newChat = async (c = alice) => (await c.post('/ai/chats', {})).body.chat.id as string;
const listed = async (id: string, c = alice): Promise<AiChatSummary | undefined> => ((await c.get('/ai/chats')).body.chats as AiChatSummary[]).find((x) => x.id === id);

async function openStream(c: Client) {
  const ctl = new AbortController();
  const res = await fetch(`${server.url}/api/v1/ai/events`, { headers: { Accept: 'text/event-stream', Authorization: `Bearer ${c.token}` }, signal: ctl.signal });
  const events: AiLiveEvent[] = [];
  const parser = createSseParser((_e, data) => events.push(JSON.parse(data)));
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  void (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parser.push(dec.decode(value, { stream: true }));
      }
    } catch {
      // aborted
    }
  })();
  await waitFor(() => events.some((e) => e.type === 'hello'), 3000, 'hello');
  return { events, close: () => ctl.abort() };
}

beforeAll(async () => {
  server = await startServer({ ai: { secretKey: null, mockProvider: true } });
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice', { capabilities: ['ai.use'] });
  bob = await createUser(admin, server, 'bob', { capabilities: ['ai.use'] });
  bobId = (await bob.get('/auth/me')).body.user.id;
  const conn = (await admin.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${server.url}/api/v1/_test/llm` })).body.connection;
  const models = (await admin.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
  for (const m of models) await admin.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  server.services.ai.toolSources.push(source);
  await admin.put('/admin/ai/settings', { rateLimitPerMinute: 600, followUps: false, autoTitle: false, memory: false });
});
afterAll(() => server.close());

describe('attention in the chat list', () => {
  it('a failed answer: error with its reason until the next good answer', async () => {
    const id = await newChat();
    const events = await ask(alice, id, 'mock-fehler-kontingent bitte');
    const err = events.find((e) => e.type === 'error') as Extract<AiStreamEvent, { type: 'error' }>;
    expect(err.final?.extra.errorReason).toBe('quota');
    const s = await listed(id);
    expect(s?.attention).toMatchObject({ kind: 'error', reason: 'quota', messageId: err.final!.id });
    // The open chat says the same.
    expect((await alice.get(`/ai/chats/${id}`)).body.chat.attention).toMatchObject({ kind: 'error', reason: 'quota' });
    await askOn(alice, id, 'jetzt normal');
    expect((await listed(id))?.attention).toBeUndefined();
  });

  it('rate limit and model refused get their own reasons', async () => {
    const a = await newChat();
    await ask(alice, a, 'mock-fehler-rate');
    expect((await listed(a))?.attention).toMatchObject({ kind: 'error', reason: 'rate' });
    const b = await newChat();
    await ask(alice, b, 'mock-fehler-modell');
    expect((await listed(b))?.attention).toMatchObject({ kind: 'error', reason: 'model' });
  });

  it('provider not reachable (after its retries)', async () => {
    const id = await newChat();
    await ask(alice, id, 'mock-fehler-erreichbar');
    expect((await listed(id))?.attention).toMatchObject({ kind: 'error', reason: 'unreachable' });
  });

  it('waiting for an OK: approval with the tool, told live, gone after the decision', async () => {
    const live = await openStream(alice);
    const id = await newChat();
    let seen: AiChatSummary | undefined;
    let changedWhileWaiting = false;
    const events = await ask(alice, id, 'ruf schreiben {}', async (ev) => {
      if (ev.type !== 'approval' || !ev.approval) return;
      await waitFor(() => live.events.some((e) => e.type === 'chat.changed' && e.chatId === id && e.meta), 3000, 'chat.changed');
      changedWhileWaiting = true;
      seen = await listed(id);
      const meta = events_meta(id);
      await alice.post(`/ai/messages/${(await meta).id}/tool-approval`, { callId: ev.approval.id, decision: 'deny' });
    });
    expect(changedWhileWaiting).toBe(true);
    expect(seen?.attention).toMatchObject({ kind: 'approval', tool: 'schreiben' });
    expect(events.some((e) => e.type === 'done')).toBe(true);
    expect((await listed(id))?.attention).toBeUndefined();
    live.close();
  });

  it('a run of the server that could not start an answer leaves an alert until the next answer', async () => {
    const id = await newChat();
    await askOn(alice, id, 'hallo');
    const live = await openStream(alice);
    server.services.ai.chatAlert(id, 'Zu viele Anfragen. Bitte kurz warten.');
    await waitFor(() => live.events.some((e) => e.type === 'chat.changed' && e.chatId === id && e.meta), 3000, 'chat.changed');
    expect((await listed(id))?.attention).toMatchObject({ kind: 'error', reason: 'rate', messageId: null });
    await askOn(alice, id, 'weiter');
    expect((await listed(id))?.attention).toBeUndefined();
    live.close();
  });

  it('S-200: a reader of a shared chat sees the kind, not the reason', async () => {
    const id = await newChat();
    await ask(alice, id, 'mock-fehler-kontingent');
    expect((await alice.put(`/ai/chats/${id}/shares`, { shares: [{ userId: bobId }] })).status).toBe(200);
    const shared = (await bob.get('/ai/shared')).body.chats as AiChatSummary[];
    const mine = shared.find((c) => c.id === id);
    expect(mine?.attention).toEqual({ kind: 'error', messageId: expect.any(String), at: expect.any(String) });
    const chat = (await bob.get(`/ai/chats/${id}`)).body.chat;
    expect(chat.attention).toEqual({ kind: 'error', messageId: expect.any(String), at: expect.any(String) });
    expect(chat.messages.find((m: any) => m.role === 'assistant').extra.errorReason).toBeUndefined();
    // The owner still has it.
    expect((await alice.get(`/ai/chats/${id}`)).body.chat.messages.find((m: any) => m.role === 'assistant').extra.errorReason).toBe('quota');
  });
});

describe('Gegenprüfung D1', () => {
  it('D1V-02: a copy or fork of a chat whose last answer failed carries no hint (the failure is the original\'s)', async () => {
    const id = await newChat();
    await ask(alice, id, 'mock-fehler-kontingent');
    expect((await listed(id))?.attention).toMatchObject({ kind: 'error' });
    await new Promise((r) => setTimeout(r, 5));
    const clone = (await alice.post(`/ai/chats/${id}/clone`, {})).body.chat;
    const fork = (await alice.post(`/ai/chats/${id}/fork`, {})).body.chat;
    expect(clone.messages.some((m: any) => m.status === 'error')).toBe(true);
    expect((await listed(clone.id))?.attention).toBeUndefined();
    expect((await listed(fork.id))?.attention).toBeUndefined();
    // A new failure in the copy is its own again.
    await askOn(alice, clone.id, 'mock-fehler-rate');
    expect((await listed(clone.id))?.attention).toMatchObject({ kind: 'error', reason: 'rate' });
    // The original keeps its hint.
    expect((await listed(id))?.attention).toMatchObject({ kind: 'error', reason: 'quota' });
  });

  it('D1V-01: choosing the good answer of a comparison clears the hint, told live with `meta`', async () => {
    const id = await newChat();
    await ask(alice, id, 'Vergleich');
    const a = (await alice.get(`/ai/chats/${id}`)).body.chat.currentLeafId as string;
    const models = (await alice.get('/ai/config')).body.models as { id: string; modelId?: string; name: string }[];
    const current = (await alice.get(`/ai/chats/${id}`)).body.chat.modelId as string;
    const other = models.find((m) => m.id !== current)!;
    const res = await fetch(`${server.url}/api/v1/ai/messages/${a}/regenerate`, { method: 'POST', headers: { Authorization: `Bearer ${alice.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ modelId: other.id, compare: true }) });
    await res.text();
    const b = (await alice.get(`/ai/chats/${id}`)).body.chat.currentLeafId as string;
    expect(b).not.toBe(a);
    server.services.db.run("UPDATE ai_messages SET status = 'error', error = '503: Service Unavailable' WHERE id = ?", b);
    expect((await listed(id))?.attention).toMatchObject({ kind: 'error', messageId: b });
    const live = await openStream(alice);
    expect((await alice.post(`/ai/messages/${a}/arena`, { verdict: 'this' })).status).toBe(200);
    await waitFor(() => live.events.some((e) => e.type === 'chat.changed' && e.chatId === id && e.meta), 3000, 'chat.changed meta');
    expect((await listed(id))?.attention).toBeUndefined();
    live.close();
  });

  it('stopping an answer that waits for an OK clears the hint', async () => {
    const id = await newChat();
    let during: AiChatSummary | undefined;
    await ask(alice, id, 'ruf schreiben {}', async (ev) => {
      if (ev.type !== 'approval' || !ev.approval) return;
      during = await listed(id);
      await alice.post(`/ai/messages/${(await events_meta(id)).id}/stop`, {});
    });
    expect(during?.attention).toMatchObject({ kind: 'approval' });
    expect((await listed(id))?.attention).toBeUndefined();
  });

  it('an alert goes with its chat, and an alert for a chat that is gone is not written', async () => {
    const id = await newChat();
    server.services.ai.chatAlert(id, 'Dein KI-Kontingent ist aufgebraucht');
    expect((await listed(id))?.attention).toMatchObject({ kind: 'error', reason: 'quota', messageId: null });
    expect((await alice.del(`/ai/chats/${id}`)).status).toBe(200);
    expect(server.services.db.get('SELECT 1 FROM ai_chat_alerts WHERE chat_id = ?', id)).toBeUndefined();
    server.services.ai.chatAlert(id, 'x');
    expect(server.services.db.get('SELECT 1 FROM ai_chat_alerts WHERE chat_id = ?', id)).toBeUndefined();
  });

  it('a reader of a shared chat sees no reason of an alert either, and someone else gets nothing', async () => {
    const id = await newChat();
    server.services.ai.chatAlert(id, 'Zu viele Anfragen');
    expect((await alice.put(`/ai/chats/${id}/shares`, { shares: [{ userId: bobId }] })).status).toBe(200);
    expect(((await bob.get('/ai/shared')).body.chats as AiChatSummary[]).find((c) => c.id === id)?.attention).toEqual({ kind: 'error', messageId: null, at: expect.any(String) });
    expect((await bob.get(`/ai/chats/${id}`)).body.chat.attention).toEqual({ kind: 'error', messageId: null, at: expect.any(String) });
    expect((await alice.put(`/ai/chats/${id}/shares`, { shares: [] })).status).toBe(200);
    expect((await bob.get(`/ai/chats/${id}`)).status).toBe(404);
  });

  it('one query for a long list (2 000 chats, a few with hints)', () => {
    const store = (server.services.ai as unknown as { chatStore: { attentionOf(ids: string[]): Map<string, unknown> } }).chatStore;
    const db = server.services.db;
    const userId = (db.get('SELECT id FROM users WHERE username = ?', 'alice') as { id: string }).id;
    const ids: string[] = [];
    db.transaction(() => {
      for (let i = 0; i < 2000; i++) {
        const cid = `perf-att-${i}`;
        ids.push(cid);
        db.run("INSERT INTO ai_chats (id, user_id, title, system_prompt, params_json, created_at, updated_at) VALUES (?, ?, 'p', '', '{}', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')", cid, userId);
        if (i % 100 === 0) {
          db.run("INSERT INTO ai_messages (id, chat_id, parent_id, role, content, status, error, extra_json, created_at) VALUES (?, ?, NULL, 'assistant', '', 'error', '503: down', '{}', '2026-01-02T00:00:00.000Z')", `${cid}-m`, cid);
          db.run('UPDATE ai_chats SET current_leaf_id = ? WHERE id = ?', `${cid}-m`, cid);
        }
      }
    });
    const t = performance.now();
    const map = store.attentionOf(ids);
    const ms = performance.now() - t;
    expect(map.size).toBe(20);
    expect(map.get('perf-att-0')).toMatchObject({ kind: 'error', reason: 'unreachable' });
    expect(ms).toBeLessThan(500);
    db.run("DELETE FROM ai_chats WHERE id LIKE 'perf-att-%'");
  });
});

/** The running answer of a chat (the one waiting). */
async function events_meta(chatId: string): Promise<{ id: string }> {
  const chat = (await alice.get(`/ai/chats/${chatId}`)).body.chat;
  return chat.messages.find((m: any) => m.status === 'streaming');
}
