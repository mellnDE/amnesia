import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MIGRATIONS } from '../src/db.js';
import { createSseParser, messagePath, type AiChatDTO, type AiMessageDTO, type AiStreamEvent } from '@vault/shared';
import { Client, createUser, setupAdmin, sleep, startServer, waitFor, type TestServer } from './helpers.js';

/** 2.22: queue of a chat, interrupting an answer with a correction, goals (/goal) – the chat runner. */

// Answers of the fake LLM with "langsam" take about 2 s; some tests wait for several.
vi.setConfig({ testTimeout: 30_000 });

/* ---------------- fake LLM ---------------- */

interface Seen {
  system: string;
  text: string;
  tools: string[];
}
const seen: Seen[] = [];

/**
 * OpenAI-compatible: "Antwort: <question>"; "langsam" streams for about 2 s, "kaputt" fails. With the goal block in the
 * system prompt and the goal tools offered: "ziel-erreicht" calls goal_complete, "ziel-blockiert" goal_blocked,
 * "ziel-runde" goal_complete in "Runde 3" only (like the mock in routes/ai-mock.ts).
 */
function fakeLlm(): Promise<{ url: string; close: () => void }> {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', async () => {
      const body = raw ? JSON.parse(raw) : null;
      if (req.url === '/v1/models') return void res.end(JSON.stringify({ data: [{ id: 'gpt-test' }] }));
      if (req.url !== '/v1/chat/completions') {
        res.statusCode = 404;
        return void res.end('{}');
      }
      const msgs = body.messages as { role: string; content: unknown }[];
      const str = (c: unknown) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p: any) => p.text ?? '').join('') : '');
      const system = msgs.filter((m) => m.role === 'system').map((m) => str(m.content)).join('\n');
      const lastUser = msgs.map((m) => m.role).lastIndexOf('user');
      const text = str(msgs[lastUser]?.content);
      const tools = ((body.tools ?? []) as { function: { name: string } }[]).map((t) => t.function.name);
      seen.push({ system, text, tools });
      if (text.includes('kaputt')) {
        res.statusCode = 500;
        return void res.end(JSON.stringify({ error: { message: 'Modell abgestürzt' } }));
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const results = msgs.slice(lastUser).filter((m) => m.role === 'tool').length;
      // The check of a round (2.25.1, D2): a readable verdict – reached when the round reported goal_complete. Without
      // it every check failed (no JSON), and two failed checks in a row now pause the goal (D2V-09).
      if (system.startsWith('Du prüfst, ob ein KI-Assistent ein Ziel')) {
        const verdict = /<abschluss>/.test(text) ? { erreicht: true, begruendung: 'Bestätigt' } : { erreicht: false, begruendung: 'Noch nicht' };
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: JSON.stringify(verdict) } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
        return void res.end('data: [DONE]\n\n');
      }
      if (system.includes('Aktives Ziel des Nutzers')) {
        // 2.24: each round notes its progress first (it counts as progress of the round), then the goal tool.
        const round = /Runde (\d+) von/.exec(system)?.[1] ?? '?';
        const progress = tools.includes('goal_progress') && !/ziel-leer/.test(system);
        const want = /ziel-blockiert/.test(system) ? 'goal_blocked' : /ziel-erreicht/.test(system) || (/ziel-runde/.test(system) && /Runde 3 von/.test(system)) ? 'goal_complete' : null;
        const name = want && tools.find((n) => n === want || n.endsWith(want));
        const call =
          progress && results === 0
            ? { name: 'goal_progress', args: JSON.stringify({ done: [`Schritt ${round}`], open: [], next: '' }) }
            : name && results === (progress ? 1 : 0)
              ? { name, args: JSON.stringify(want === 'goal_complete' ? { summary: 'Ziel erreicht: alles erledigt' } : { reason: 'Brauche den Zugang' }) }
              : null;
        if (call) {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: `call_goal_${results}`, type: 'function', function: { name: call.name, arguments: call.args } }] }, finish_reason: 'tool_calls' }] })}\n\n`);
          return void res.end('data: [DONE]\n\n');
        }
      }
      let closed = false;
      res.on('close', () => (closed = !res.writableFinished));
      const slow = text.includes('langsam');
      const parts = slow ? Array(40).fill('x ') : ['Antwort: ', text];
      for (const p of parts) {
        if (closed) return;
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: p } }] })}\n\n`);
        await new Promise((r) => setTimeout(r, slow ? 50 : 1));
      }
      res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 7, completion_tokens: 2 } })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(server.address() as any).port}`, close: () => server.close() })));
}

/** Fake npm registry: the newest Claude Code version (the installer writes the fake CLI of ai-mock.ts). */
function fakeRegistry(): Promise<{ url: string; close: () => void }> {
  const srv = http.createServer((req, res) => {
    if (req.url === '/@anthropic-ai%2Fclaude-code/latest') return void res.end(JSON.stringify({ version: '2.1.300' }));
    res.statusCode = 404;
    res.end('{}');
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(srv.address() as any).port}`, close: () => srv.close() })));
}

let llm: { url: string; close: () => void };
let reg: { url: string; close: () => void };
let server: TestServer;
let admin: Client;
let alice: Client;
let bob: Client;
let aliceId: string;

async function sse(c: Client, url: string, body: unknown): Promise<AiStreamEvent[]> {
  const res = await fetch(`${server.url}/api/v1${url}`, { method: 'POST', headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (res.headers.get('content-type')?.includes('json')) throw new Error(JSON.stringify({ status: res.status, body: await res.json() }));
  const events: AiStreamEvent[] = [];
  const p = createSseParser((_e, d) => events.push(JSON.parse(d)));
  p.push(await res.text());
  p.end();
  return events;
}
const meta = (events: AiStreamEvent[]) => events.find((e) => e.type === 'meta') as Extract<AiStreamEvent, { type: 'meta' }>;

const chatOf = async (c: Client, id: string): Promise<AiChatDTO> => {
  const r = await c.get(`/ai/chats/${id}`);
  if (r.status !== 200) throw new Error(JSON.stringify(r.body));
  return r.body.chat;
};
const newChat = async (c: Client = alice): Promise<string> => (await c.post('/ai/chats', {})).body.chat.id;
const pathOf = (chat: AiChatDTO): AiMessageDTO[] => messagePath(chat.messages, chat.currentLeafId);
const streaming = (chat: AiChatDTO) => chat.messages.some((m) => m.status === 'streaming');
/** Starts a question; its answer runs until the returned promise resolves. */
const startAsk = (chatId: string, content: string, parentId: string | null = null) => sse(alice, `/ai/chats/${chatId}/messages`, { parentId, content });
const whenRunning = (chatId: string) => waitFor(async () => streaming(await chatOf(alice, chatId)), 5000, 'answer running');
/** Nothing runs and nothing waits (a held queue counts as settled). */
const settled = (chatId: string, timeout = 15_000) =>
  waitFor(
    async () => {
      const c = await chatOf(alice, chatId);
      return !streaming(c) && (c.queue!.held || !c.queue!.items.length) && c.goal?.status !== 'active';
    },
    timeout,
    'chat settled',
  );
/** A goal's continuation (2.24: "[Automatische Fortsetzung – Runde n von m]" with the goal) reads "Fortsetzung". */
const short = (text: string) => (text.startsWith('[Automatische Fortsetzung') ? 'Fortsetzung' : text);
const userTexts = (chat: AiChatDTO) => pathOf(chat).filter((m) => m.role === 'user').map((m) => short(m.content));

beforeAll(async () => {
  llm = await fakeLlm();
  reg = await fakeRegistry();
  server = await startServer({ ai: { secretKey: null, mockProvider: true, chatgptAuthUrl: 'http://127.0.0.1:9', claudeCodeRegistry: reg.url } });
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice', { capabilities: ['ai.use', 'vault.create'] });
  bob = await createUser(admin, server, 'bob', { capabilities: ['ai.use'] });
  aliceId = (await admin.get('/admin/users')).body.users.find((u: any) => u.username === 'alice').id;
  const conn = (await admin.post('/admin/ai/connections', { name: 'Test', type: 'openai', baseUrl: llm.url })).body.connection;
  const models = (await admin.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string }[];
  await admin.patch(`/admin/ai/models/${models[0].id}`, { enabled: true, isDefault: true });
  await admin.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600, maxParallel: 3, followUps: false, autoTitle: false, memory: false });
});
afterAll(async () => {
  await server.close();
  llm.close();
  reg.close();
});

describe('queue', () => {
  it('sends at once when nothing runs, else queues; after the answer the queue goes out in its order', async () => {
    const id = await newChat();
    const now = await alice.post(`/ai/chats/${id}/queue`, { content: 'sofort' });
    expect(now.status).toBe(200);
    expect(now.body.queued).toBeNull();
    expect(now.body.sent.userMessage.extra.auto).toBeUndefined();
    await settled(id);

    const first = startAsk(id, 'langsam eins', (await chatOf(alice, id)).currentLeafId);
    await whenRunning(id);
    const a = (await alice.post(`/ai/chats/${id}/queue`, { content: 'zwei' })).body;
    expect(a.sent).toBeNull();
    expect(a.queued).toMatchObject({ content: 'zwei', position: 0 });
    const b = (await alice.post(`/ai/chats/${id}/queue`, { content: 'drei', webSearch: false })).body;
    expect(b.queue.items.map((i: any) => i.content)).toEqual(['zwei', 'drei']);
    expect(b.queued.extras).toMatchObject({ webSearch: false, attachments: [] });
    // Another order, an edited text; the chat carries the queue.
    expect((await alice.put(`/ai/chats/${id}/queue/order`, { ids: [b.queued.id, a.queued.id] })).body.queue.items.map((i: any) => i.content)).toEqual(['drei', 'zwei']);
    expect((await alice.patch(`/ai/chats/${id}/queue/${a.queued.id}`, { content: 'zwei neu' })).status).toBe(200);
    expect((await chatOf(alice, id)).queue).toMatchObject({ held: false, items: [{ content: 'drei' }, { content: 'zwei neu' }] });
    await first;
    await settled(id);
    const chat = await chatOf(alice, id);
    expect(userTexts(chat)).toEqual(['sofort', 'langsam eins', 'drei', 'zwei neu']);
    // Each queued question answers the answer before it (the leaf), marked as sent by the server.
    const p = pathOf(chat);
    expect(p.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant', 'user', 'assistant', 'user', 'assistant']);
    expect(p.every((m) => m.status === 'done')).toBe(true);
    expect(p[4].extra.auto).toEqual({ kind: 'queue' });
    expect(p[3].extra.auto).toBeUndefined();
    expect(chat.queue).toEqual({ items: [], held: false });
  });

  it('reads the notes of a queued question when it is sent', async () => {
    const vault = (await alice.post('/vaults', { name: 'Notizen' })).body.vault.id;
    await alice.post(`/vaults/${vault}/files`, { path: 'Plan.md', type: 'file', content: 'Der Plan steht in dieser Notiz.' });
    const id = await newChat();
    const run = startAsk(id, 'langsam vorab');
    await whenRunning(id);
    await alice.post(`/ai/chats/${id}/queue`, { content: 'Was steht im Plan?', context: { vaultId: vault, path: 'Plan.md' } });
    await run;
    await settled(id);
    const q = pathOf(await chatOf(alice, id)).filter((m) => m.role === 'user').at(-1)!;
    expect(q.extra.context).toMatchObject({ path: 'Plan.md', text: 'Der Plan steht in dieser Notiz.' });
  });

  it('holds after a stop until "Fortsetzen"; items can be removed; at most 20', async () => {
    const id = await newChat();
    const run = startAsk(id, 'langsam a');
    await whenRunning(id);
    const item = (await alice.post(`/ai/chats/${id}/queue`, { content: 'b' })).body.queued;
    await alice.post(`/ai/chats/${id}/queue`, { content: 'weg' });
    const answer = (await chatOf(alice, id)).messages.find((m) => m.status === 'streaming')!;
    expect((await alice.post(`/ai/messages/${answer.id}/stop`)).body.ok).toBe(true);
    await run;
    await sleep(200);
    let chat = await chatOf(alice, id);
    expect(chat.queue!.held).toBe(true);
    expect(chat.queue!.items).toHaveLength(2);
    expect(streaming(chat)).toBe(false);
    // Held: a new question waits too, up to 20.
    const extra = (await alice.post(`/ai/chats/${id}/queue`, { content: 'c' })).body;
    expect(extra.sent).toBeNull();
    for (let i = 0; i < 17; i++) await alice.post(`/ai/chats/${id}/queue`, { content: `n${i}` });
    const over = await alice.post(`/ai/chats/${id}/queue`, { content: 'zu viel' });
    expect(over.status).toBe(400);
    for (const it of (await chatOf(alice, id)).queue!.items.slice(1)) await alice.del(`/ai/chats/${id}/queue/${it.id}`);
    expect((await alice.get(`/ai/chats/${id}/queue`)).body.queue).toMatchObject({ held: true, items: [{ id: item.id, content: 'b' }] });
    expect((await alice.post(`/ai/chats/${id}/queue/resume`)).status).toBe(200);
    await settled(id);
    chat = await chatOf(alice, id);
    expect(userTexts(chat)).toEqual(['langsam a', 'b']);
    expect(chat.queue).toEqual({ items: [], held: false });
  });

  it('holds after an error; an answer of the user that ends normally lets it go on', async () => {
    const id = await newChat();
    const run = startAsk(id, 'langsam dann');
    await whenRunning(id);
    // The next queued question fails: the queue holds with the rest.
    await alice.post(`/ai/chats/${id}/queue`, { content: 'kaputt' });
    await alice.post(`/ai/chats/${id}/queue`, { content: 'danach' });
    await run;
    await waitFor(async () => (await chatOf(alice, id)).queue!.held, 5000, 'held');
    let chat = await chatOf(alice, id);
    expect(pathOf(chat).at(-1)!.status).toBe('error');
    expect(chat.queue!.items.map((i) => i.content)).toEqual(['danach']);
    await startAsk(id, 'selbst', chat.currentLeafId);
    await settled(id);
    chat = await chatOf(alice, id);
    expect(userTexts(chat)).toEqual(['langsam dann', 'kaputt', 'selbst', 'danach']);
    expect(chat.queue).toEqual({ items: [], held: false });
  });

  it('tries again when the limits refuse, then holds', async () => {
    const recent = (server.services.ai as any).recent as Map<string, number[]>;
    const id = await newChat();
    // Refused once, then free again: the second try goes through.
    const run = startAsk(id, 'langsam vorher');
    await whenRunning(id);
    await alice.post(`/ai/chats/${id}/queue`, { content: 'nach dem warten' });
    const refuse = setInterval(() => recent.set(aliceId, Array(600).fill(Date.now())), 20);
    await run;
    // The first try (right after the answer) is refused, the one after 300 ms goes through.
    await sleep(100);
    expect((await chatOf(alice, id)).queue!.items).toHaveLength(1);
    clearInterval(refuse);
    recent.set(aliceId, []);
    await settled(id);
    expect(userTexts(await chatOf(alice, id))).toEqual(['langsam vorher', 'nach dem warten']);
    // Refused on every try (mock: 300, 600, 900 ms): held, the question stays.
    const run2 = startAsk(id, 'langsam nochmal', (await chatOf(alice, id)).currentLeafId);
    await whenRunning(id);
    await alice.post(`/ai/chats/${id}/queue`, { content: 'bleibt' });
    const block = setInterval(() => recent.set(aliceId, Array(600).fill(Date.now())), 20);
    await run2;
    await waitFor(async () => (await chatOf(alice, id)).queue!.held, 5000, 'held');
    clearInterval(block);
    recent.set(aliceId, []);
    expect((await chatOf(alice, id)).queue!.items.map((i) => i.content)).toEqual(['bleibt']);
    await alice.post(`/ai/chats/${id}/queue/resume`);
    await settled(id);
    expect(userTexts(await chatOf(alice, id)).at(-1)).toBe('bleibt');
  });
});

describe('interrupt', () => {
  it('stops the answer, keeps its partial text and answers the correction to it; the queue goes on', async () => {
    const id = await newChat();
    const run = startAsk(id, 'langsam erzähl');
    await whenRunning(id);
    await alice.post(`/ai/chats/${id}/queue`, { content: 'später' });
    await sleep(300);
    const answer = (await chatOf(alice, id)).messages.find((m) => m.status === 'streaming')!;
    const events = await sse(alice, `/ai/messages/${answer.id}/interrupt`, { content: 'Nein, kürzer bitte' });
    await run;
    const m = meta(events);
    expect(m.userMessage).toMatchObject({ parentId: answer.id, content: 'Nein, kürzer bitte', extra: { correction: true } });
    expect(events.some((e) => e.type === 'done')).toBe(true);
    await settled(id);
    const chat = await chatOf(alice, id);
    const stopped = chat.messages.find((x) => x.id === answer.id)!;
    expect(stopped.status).toBe('stopped');
    expect(stopped.content.length).toBeGreaterThan(0);
    // The stop of the interrupt did not hold the queue: "später" followed the correction.
    expect(userTexts(chat)).toEqual(['langsam erzähl', 'Nein, kürzer bitte', 'später']);
    expect(chat.queue).toEqual({ items: [], held: false });
  });

  it('an answer that already ended: sent as usual to the leaf, no correction', async () => {
    const id = await newChat();
    await startAsk(id, 'fertig');
    const chat = await chatOf(alice, id);
    const answer = pathOf(chat).at(-1)!;
    const events = await sse(alice, `/ai/messages/${answer.id}/interrupt`, { content: 'noch was' });
    expect(meta(events).userMessage).toMatchObject({ parentId: chat.currentLeafId });
    expect(meta(events).userMessage!.extra.correction).toBeUndefined();
  });
});

describe('goals', () => {
  it('goes on turn by turn until goal_complete', async () => {
    const id = await newChat();
    const r = await alice.put(`/ai/chats/${id}/goal`, { goal: 'Plane die Reise ziel-runde', maxTurns: 5 });
    expect(r.status).toBe(200);
    expect(r.body.goal).toMatchObject({ status: 'active', maxTurns: 5, turnsUsed: 1 });
    await settled(id);
    const chat = await chatOf(alice, id);
    expect(chat.goal).toMatchObject({ status: 'done', turnsUsed: 3, summary: 'Ziel erreicht: alles erledigt' });
    const users = pathOf(chat).filter((m) => m.role === 'user');
    expect(users.map((m) => short(m.content))).toEqual(['Plane die Reise ziel-runde', 'Fortsetzung', 'Fortsetzung']);
    expect(users[1].content.split('\n').slice(0, 2)).toEqual(['[Automatische Fortsetzung – Runde 2 von 5]', 'Ziel: Plane die Reise ziel-runde']);
    expect(users.map((m) => m.extra.auto)).toEqual([1, 2, 3].map((turn) => ({ kind: 'goal', turn, max: 5 })));
    // The goal block and its tools went with each turn.
    const asked = seen.filter((s) => s.system.includes('Plane die Reise ziel-runde'));
    expect(asked.some((s) => s.system.includes('Runde 1 von 5'))).toBe(true);
    expect(asked.every((s) => s.tools.includes('goal_complete') && s.tools.includes('goal_blocked'))).toBe(true);
    // The step of the call is shown with the last answer.
    expect(JSON.stringify(pathOf(chat).at(-1)!.extra.steps)).toContain('goal_complete');
    // No goal tools in chats without an active goal.
    seen.length = 0;
    await startAsk(id, 'ohne Ziel jetzt', chat.currentLeafId);
    expect(seen.at(-1)!.tools).not.toContain('goal_complete');
    expect(seen.at(-1)!.system).not.toContain('Aktives Ziel');
  });

  it('stops when the turns are used up; the admin caps them', async () => {
    const id = await newChat();
    await alice.put(`/ai/chats/${id}/goal`, { goal: 'Endlos weiter', maxTurns: 2 });
    await settled(id);
    expect((await chatOf(alice, id)).goal).toMatchObject({ status: 'budget', turnsUsed: 2, maxTurns: 2 });
    // More turns: it goes on.
    expect((await alice.patch(`/ai/chats/${id}/goal`, { maxTurns: 3, status: 'active' })).body.goal).toMatchObject({ status: 'active', maxTurns: 3 });
    await settled(id);
    expect((await chatOf(alice, id)).goal).toMatchObject({ status: 'budget', turnsUsed: 3 });
    await admin.put('/admin/ai/settings', { automation: { maxGoalTurns: 4 } });
    const capped = await newChat();
    expect((await alice.put(`/ai/chats/${capped}/goal`, { goal: 'ziel-erreicht', maxTurns: 50 })).body.goal.maxTurns).toBe(4);
    await settled(capped);
    // Without a number: the user's setting (10), capped as well.
    const own = await newChat();
    expect((await alice.put(`/ai/chats/${own}/goal`, { goal: 'ziel-erreicht' })).body.goal.maxTurns).toBe(4);
    await settled(own);
    await admin.put('/admin/ai/settings', { automation: { maxGoalTurns: 30 } });
    expect((await alice.put(`/ai/chats/${own}/goal`, { goal: 'ziel-erreicht' })).body.goal.maxTurns).toBe(10);
    await settled(own);
    expect((await chatOf(alice, own)).goal).toMatchObject({ status: 'done', turnsUsed: 1 });
  });

  it('goal_blocked stops it with the reason', async () => {
    const id = await newChat();
    await alice.put(`/ai/chats/${id}/goal`, { goal: 'Geht nicht ziel-blockiert' });
    await settled(id);
    expect((await chatOf(alice, id)).goal).toMatchObject({ status: 'blocked', turnsUsed: 1, summary: 'Brauche den Zugang' });
  });

  it('a stop pauses it; resuming sends the next turn; deleting ends it', async () => {
    const id = await newChat();
    // Two turns: the fast second one may end before the DELETE below.
    await alice.put(`/ai/chats/${id}/goal`, { goal: 'langsam am Ziel', maxTurns: 2 });
    await whenRunning(id);
    const answer = (await chatOf(alice, id)).messages.find((m) => m.status === 'streaming')!;
    await alice.post(`/ai/messages/${answer.id}/stop`);
    await settled(id);
    expect((await chatOf(alice, id)).goal).toMatchObject({ status: 'paused', turnsUsed: 1 });
    await sleep(200);
    expect(streaming(await chatOf(alice, id))).toBe(false);
    expect((await alice.patch(`/ai/chats/${id}/goal`, { status: 'active' })).body.goal).toMatchObject({ status: 'active', turnsUsed: 2 });
    expect(userTexts(await chatOf(alice, id)).at(-1)).toBe('Fortsetzung');
    expect((await alice.del(`/ai/chats/${id}/goal`)).status).toBe(200);
    await settled(id);
    const chat = await chatOf(alice, id);
    expect(chat.goal).toBeNull();
    expect(userTexts(chat)).toHaveLength(2);
  });

  it('an error pauses it with the error; a goal set while an answer runs starts after it', async () => {
    const id = await newChat();
    const run = startAsk(id, 'langsam zuerst');
    await whenRunning(id);
    expect((await alice.put(`/ai/chats/${id}/goal`, { goal: 'kaputt' })).body.goal).toMatchObject({ status: 'active', turnsUsed: 0 });
    await run;
    await settled(id);
    const chat = await chatOf(alice, id);
    expect(userTexts(chat)).toEqual(['langsam zuerst', 'kaputt']);
    expect(chat.goal!.status).toBe('paused');
    expect(chat.goal!.summary).toContain('abgestürzt');
  });

  it('queued questions go before the next turn; an interrupt does not pause it', async () => {
    const id = await newChat();
    await alice.put(`/ai/chats/${id}/goal`, { goal: 'langsam ziel-runde', maxTurns: 5 });
    await whenRunning(id);
    await alice.post(`/ai/chats/${id}/queue`, { content: 'Zwischenfrage' });
    await settled(id);
    let chat = await chatOf(alice, id);
    expect(userTexts(chat)).toEqual(['langsam ziel-runde', 'Zwischenfrage', 'Fortsetzung', 'Fortsetzung']);
    expect(chat.goal).toMatchObject({ status: 'done', turnsUsed: 3 });

    const other = await newChat();
    await alice.put(`/ai/chats/${other}/goal`, { goal: 'langsam ziel-runde', maxTurns: 5 });
    await whenRunning(other);
    await sleep(200);
    const answer = (await chatOf(alice, other)).messages.find((m) => m.status === 'streaming')!;
    await sse(alice, `/ai/messages/${answer.id}/interrupt`, { content: 'Lieber kürzer' });
    await settled(other);
    chat = await chatOf(alice, other);
    expect(userTexts(chat)).toEqual(['langsam ziel-runde', 'Lieber kürzer', 'Fortsetzung', 'Fortsetzung']);
    expect(chat.goal).toMatchObject({ status: 'done', turnsUsed: 3 });
  });

  it('a limit refusing the next turn: tried again, then paused', async () => {
    const recent = (server.services.ai as any).recent as Map<string, number[]>;
    const id = await newChat();
    await alice.put(`/ai/chats/${id}/goal`, { goal: 'langsam ohne Ende', maxTurns: 3 });
    await whenRunning(id);
    const block = setInterval(() => recent.set(aliceId, Array(600).fill(Date.now())), 20);
    await waitFor(async () => (await chatOf(alice, id)).goal!.status !== 'active', 10_000, 'paused');
    clearInterval(block);
    recent.set(aliceId, []);
    expect((await chatOf(alice, id)).goal).toMatchObject({ status: 'paused', turnsUsed: 1, summary: 'Zu viele Anfragen. Bitte kurz warten.' });
  });

  it('the admin switch turns goals off', async () => {
    const id = await newChat();
    await alice.put(`/ai/chats/${id}/goal`, { goal: 'ziel-erreicht' });
    await settled(id);
    await admin.put('/admin/ai/settings', { automation: { goals: false } });
    try {
      expect((await alice.put(`/ai/chats/${id}/goal`, { goal: 'neu' })).status).toBe(403);
      expect((await alice.patch(`/ai/chats/${id}/goal`, { status: 'active' })).status).toBe(403);
      expect((await alice.del(`/ai/chats/${id}/goal`)).status).toBe(403);
      expect((await chatOf(alice, id)).goal).toBeNull();
      expect((await alice.get('/ai/config')).body.automation).toMatchObject({ goals: false });
      // An active goal left from before: no block, no tools, no next turn.
      server.services.db.run("UPDATE ai_chat_goals SET status = 'active' WHERE chat_id = ?", id);
      seen.length = 0;
      await startAsk(id, 'normal', (await chatOf(alice, id)).currentLeafId);
      await sleep(300);
      expect(seen).toHaveLength(1);
      expect(seen[0].tools).not.toContain('goal_complete');
      expect(seen[0].system).not.toContain('Aktives Ziel');
      // The queue does not depend on the switch.
      expect((await alice.get(`/ai/chats/${id}/queue`)).status).toBe(200);
    } finally {
      await admin.put('/admin/ai/settings', { automation: { goals: true } });
      server.services.db.run("UPDATE ai_chat_goals SET status = 'done' WHERE chat_id = ?", id);
    }
  });

  it('checks its input', async () => {
    const id = await newChat();
    expect((await alice.put(`/ai/chats/${id}/goal`, { goal: '' })).status).toBe(400);
    expect((await alice.put(`/ai/chats/${id}/goal`, { goal: 'x', maxTurns: 0 })).status).toBe(400);
    expect((await alice.patch(`/ai/chats/${id}/goal`, { status: 'done' })).status).toBe(400);
    expect((await alice.patch(`/ai/chats/${id}/goal`, { status: 'paused' })).status).toBe(404);
    expect((await alice.post(`/ai/chats/${id}/queue`, { content: 'x', parentId: 'y' })).status).toBe(200);
    expect((await alice.put(`/ai/chats/${id}/queue/order`, { ids: 'x' })).status).toBe(400);
    await settled(id);
  });
});

describe('rights', () => {
  it('another user reaches neither queue, goal nor interrupt of a chat', async () => {
    const id = await newChat();
    const run = startAsk(id, 'langsam privat');
    await whenRunning(id);
    const item = (await alice.post(`/ai/chats/${id}/queue`, { content: 'geheim' })).body.queued;
    const answer = (await chatOf(alice, id)).messages.find((m) => m.status === 'streaming')!;
    expect((await bob.get(`/ai/chats/${id}/queue`)).status).toBe(404);
    expect((await bob.post(`/ai/chats/${id}/queue`, { content: 'von bob' })).status).toBe(404);
    expect((await bob.patch(`/ai/chats/${id}/queue/${item.id}`, { content: 'bob' })).status).toBe(404);
    expect((await bob.del(`/ai/chats/${id}/queue/${item.id}`)).status).toBe(404);
    expect((await bob.put(`/ai/chats/${id}/queue/order`, { ids: [item.id] })).status).toBe(404);
    expect((await bob.post(`/ai/chats/${id}/queue/resume`)).status).toBe(404);
    expect((await bob.put(`/ai/chats/${id}/goal`, { goal: 'bob' })).status).toBe(404);
    expect((await bob.patch(`/ai/chats/${id}/goal`, { status: 'paused' })).status).toBe(404);
    expect((await bob.del(`/ai/chats/${id}/goal`)).status).toBe(404);
    const r = await fetch(`${server.url}/api/v1/ai/messages/${answer.id}/interrupt`, { method: 'POST', headers: { Authorization: `Bearer ${bob.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ content: 'stopp' }) });
    expect(r.status).toBe(404);
    // A queue item of another chat of alice's cannot be reached through this one.
    const otherChat = await newChat();
    expect((await alice.del(`/ai/chats/${otherChat}/queue/${item.id}`)).status).toBe(404);
    // Users without the right at all.
    // Own rights only (out of „Standard“, which has Ask AI on a fresh server).
    const carol = await createUser(admin, server, 'carol', { capabilities: [] });
    expect((await carol.get(`/ai/chats/${id}/queue`)).status).toBe(403);
    await run;
    await settled(id);
    const chat = await chatOf(alice, id);
    expect(userTexts(chat)).toEqual(['langsam privat', 'geheim']);
  });

  it('a chat deleted while its queue waits is skipped silently', async () => {
    const id = await newChat();
    const run = startAsk(id, 'langsam weg');
    await whenRunning(id);
    await alice.post(`/ai/chats/${id}/queue`, { content: 'nie' });
    await alice.put(`/ai/chats/${id}/goal`, { goal: 'nie' });
    expect((await alice.del(`/ai/chats/${id}`)).status).toBe(200);
    await run.catch(() => undefined);
    await sleep(300);
    expect(server.services.db.get('SELECT 1 FROM ai_chat_queue WHERE chat_id = ?', id)).toBeUndefined();
    expect(server.services.db.get('SELECT 1 FROM ai_chat_goals WHERE chat_id = ?', id)).toBeUndefined();
  });
});

describe('mocks of the end-to-end tests', () => {
  it('the mock LLM calls the goal tools ("ziel-runde": in turn 3)', async () => {
    const mock = (await admin.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${server.url}/api/v1/_test/llm` })).body.connection;
    const models = (await admin.post(`/admin/ai/connections/${mock.id}/sync`)).body.models as { id: string; modelId: string }[];
    const model = models.find((m) => m.modelId === 'mock-model')!;
    await admin.patch(`/admin/ai/models/${model.id}`, { enabled: true });
    const id = (await alice.post('/ai/chats', { modelId: model.id })).body.chat.id;
    await alice.put(`/ai/chats/${id}/goal`, { goal: 'Test ziel-runde', maxTurns: 5, options: { modelId: model.id } });
    await settled(id);
    const chat = await chatOf(alice, id);
    expect(chat.goal).toMatchObject({ status: 'done', turnsUsed: 3, summary: 'Ziel erreicht (Mock)' });
    expect(pathOf(chat)[1].content).toContain('Arbeite am Ziel (Runde 1 von 5)');
    const blocked = (await alice.post('/ai/chats', { modelId: model.id })).body.chat.id;
    await alice.put(`/ai/chats/${blocked}/goal`, { goal: 'ziel-blockiert', options: { modelId: model.id } });
    await settled(blocked);
    expect((await chatOf(alice, blocked)).goal).toMatchObject({ status: 'blocked', summary: 'Brauche Zugang (Mock)' });
    await admin.patch(`/admin/ai/models/${model.id}`, { enabled: false });
  });

  it('goal_complete goes over the MCP bridge of the Claude plan (fake CLI)', async () => {
    await admin.post('/admin/ai/claude-code/install');
    for (let i = 0; i < 100 && (await admin.get('/admin/ai/claude-code')).body.installing; i++) await sleep(100);
    const connId = (await admin.post('/admin/ai/connections', { name: 'Claude von Alice', type: 'claude-code', baseUrl: 'https://claude.ai', ownerId: aliceId })).body.connection.id;
    await admin.post(`/admin/ai/connections/${connId}/claude/login/start`);
    expect((await admin.post(`/admin/ai/connections/${connId}/claude/login/complete`, { code: 'mock-code' })).status).toBe(200);
    const models = (await admin.post(`/admin/ai/connections/${connId}/sync`)).body.models as { id: string; modelId: string }[];
    const sonnet = models.find((m) => m.modelId === 'sonnet')!;
    await admin.patch(`/admin/ai/models/${sonnet.id}`, { enabled: true });
    const id = (await alice.post('/ai/chats', { modelId: sonnet.id })).body.chat.id;
    await alice.put(`/ai/chats/${id}/goal`, { goal: 'Über Claude ziel-erreicht', options: { modelId: sonnet.id, tools: { vault: false, code: false, skills: false }, mcp: [] } });
    await settled(id, 20_000);
    const chat = await chatOf(alice, id);
    expect(chat.goal).toMatchObject({ status: 'done', turnsUsed: 1, summary: 'Ziel erreicht (Mock)' });
    expect(pathOf(chat).at(-1)!.content).toContain('Ziel gemeldet: goal_complete');
    // 2.24: goal_progress goes over the bridge too.
    expect(chat.goal!.progress).toMatchObject({ done: ['Schritt 1 erledigt'], turn: 1 });
    const last = JSON.parse(fs.readFileSync(path.join(server.dataDir, 'claude-code', 'accounts', connId, '.mock-last.json'), 'utf8'));
    // 2.25.1 (D2): the last request is the check after the round – with the chat's model, over the CLI as well (its
    // answer is no verdict, so the model's own goal_complete counted). The goal block went with the round (goal_complete).
    expect(last.system).toContain('Du prüfst, ob ein KI-Assistent ein Ziel');
    expect(chat.goal!.checks).toMatchObject([{ turn: 1, reached: true, source: 'claim' }]);
    await admin.patch(`/admin/ai/models/${sonnet.id}`, { enabled: false });
  }, 30_000);
});

describe('review 2.22 (S-86, S-87)', () => {
  const goalRow = (id: string) => server.services.db.get<{ status: string; summary: string; turns_used: number }>('SELECT status, summary, turns_used FROM ai_chat_goals WHERE chat_id = ?', id)!;

  it('a goal pauses when Ask AI is switched off meanwhile – no further turns', async () => {
    const id = await newChat();
    await alice.put(`/ai/chats/${id}/goal`, { goal: 'Schreib was', maxTurns: 8 });
    await admin.put('/admin/ai/settings', { enabled: false });
    try {
      await waitFor(() => goalRow(id).status === 'paused', 10_000, 'goal paused');
      expect(goalRow(id).summary).toBe('Ask AI ist deaktiviert');
      const turns = goalRow(id).turns_used;
      await sleep(500);
      expect(goalRow(id).turns_used).toBe(turns);
      expect(server.services.ai.chatBusy(id)).toBe(false);
    } finally {
      await admin.put('/admin/ai/settings', { enabled: true });
    }
  });

  it('the queue holds when the user lost "ai.use" meanwhile', async () => {
    const id = await newChat();
    const run = startAsk(id, 'langsam vorneweg');
    await whenRunning(id);
    await alice.post(`/ai/chats/${id}/queue`, { content: 'darf nicht mehr' });
    await admin.patch(`/admin/users/${aliceId}`, { capabilities: ['vault.create'] });
    try {
      await run;
      await sleep(500);
      expect(server.services.db.get('SELECT 1 FROM ai_chat_queue_held WHERE chat_id = ?', id)).toBeTruthy();
      expect(server.services.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM ai_messages WHERE chat_id = ? AND role = 'user'", id)!.n).toBe(1);
    } finally {
      await admin.patch(`/admin/users/${aliceId}`, { capabilities: ['ai.use', 'vault.create'] });
    }
  });

  it('a question while an answer runs in the chat: 409 chat_busy (queue or interrupt instead)', async () => {
    const id = await newChat();
    const run = startAsk(id, 'langsam eins');
    await whenRunning(id);
    const r = await alice.post(`/ai/chats/${id}/messages`, { parentId: null, content: 'zwei' });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe('chat_busy');
    await run;
    await settled(id);
    expect((await startAsk(id, 'zwei', (await chatOf(alice, id)).currentLeafId)).some((e) => e.type === 'done')).toBe(true);
  });

  it('interrupting an answer that ended while another runs: that one is stopped, never two at once', async () => {
    const id = await newChat();
    await startAsk(id, 'erst');
    const first = pathOf(await chatOf(alice, id)).at(-1)!;
    const run = startAsk(id, 'langsam dann', first.id);
    await whenRunning(id);
    const second = (await chatOf(alice, id)).messages.find((m) => m.status === 'streaming')!;
    const events = await sse(alice, `/ai/messages/${first.id}/interrupt`, { content: 'anders' });
    await run;
    expect(meta(events).userMessage).toMatchObject({ parentId: second.id, extra: { correction: true } });
    await settled(id);
    const chat = await chatOf(alice, id);
    expect(chat.messages.find((m) => m.id === second.id)!.status).toBe('stopped');
  });

  it('the chat stays busy after the wait (a run holds it): 409, nothing sent; a queued question being sent cannot be edited', async () => {
    const runner = server.services.runner as unknown as { interruptWaitMs: number; sending: Set<string> };
    const id = await newChat();
    await startAsk(id, 'fertig');
    const answer = pathOf(await chatOf(alice, id)).at(-1)!;
    const wait = runner.interruptWaitMs;
    runner.interruptWaitMs = 200;
    server.services.ai.reserveChat(id, 'schedule:probe');
    try {
      const r = await alice.post(`/ai/messages/${answer.id}/interrupt`, { content: 'noch was' });
      expect(r.status).toBe(409);
      expect(r.body.error).toBe('chat_busy');
      expect(userTexts(await chatOf(alice, id))).toEqual(['fertig']);
      const q = (await alice.post(`/ai/chats/${id}/queue`, { content: 'wartet' })).body.queued;
      runner.sending.add(q.id);
      expect((await alice.patch(`/ai/chats/${id}/queue/${q.id}`, { content: 'geändert' })).status).toBe(409);
      runner.sending.delete(q.id);
    } finally {
      runner.interruptWaitMs = wait;
      server.services.ai.releaseChat(id, 'schedule:probe');
    }
    await waitFor(async () => userTexts(await chatOf(alice, id)).includes('wartet'), 5000, 'queue went on');
  });
});

describe('restart', () => {
  it('pauses active goals and holds waiting queues; the migrations run again', async () => {
    const id = await newChat();
    const run = startAsk(id, 'langsam bis zum Neustart');
    await whenRunning(id);
    await alice.post(`/ai/chats/${id}/queue`, { content: 'wartet' });
    await alice.put(`/ai/chats/${id}/goal`, { goal: 'Ziel über den Neustart' });
    expect((await chatOf(alice, id)).goal!.status).toBe('active');
    const dataDir = server.dataDir;
    server.services.db.run(`PRAGMA user_version = ${MIGRATIONS.length - 3}`);
    await server.stop();
    await run.catch(() => undefined);
    server = await startServer({ dataDir, ai: { secretKey: null, mockProvider: true } });
    alice = Object.assign(new Client(server.url), { token: alice.token });
    const chat = await chatOf(alice, id);
    expect(chat.goal).toMatchObject({ status: 'paused', turnsUsed: 0 });
    expect(chat.queue).toMatchObject({ held: true, items: [{ content: 'wartet' }] });
    await sleep(300);
    expect(streaming(await chatOf(alice, id))).toBe(false);
    expect(server.services.db.get<{ user_version: number }>('PRAGMA user_version')!.user_version).toBe(MIGRATIONS.length);
  });
});
