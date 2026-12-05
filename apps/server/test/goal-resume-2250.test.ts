import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AiChatDTO } from '@vault/shared';
import { Client, createUser, setupAdmin, startServer, waitFor, type TestServer } from './helpers.js';

/**
 * 2.25 (R3-O02): a goal paused while its round waits on a card. Tools allowed beforehand count only while the goal is
 * active, so the round asked. On resuming, a card the goal now allows is allowed by the server (the round goes on);
 * any other card stays for the user.
 */

vi.setConfig({ testTimeout: 30_000 });

/** OpenAI-compatible: with a goal "schreib <name>" it writes `<name>-<round>.md`, then completes the goal. */
function fakeLlm(): Promise<{ url: string; close: () => void }> {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : null;
      if (req.url === '/v1/models') return void res.end(JSON.stringify({ data: [{ id: 'gpt-resume' }] }));
      const msgs = body.messages as { role: string; content: unknown }[];
      const str = (c: unknown) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p: any) => p.text ?? '').join('') : '');
      const system = msgs.filter((m) => m.role === 'system').map((m) => str(m.content)).join('\n');
      const lastUser = msgs.map((m) => m.role).lastIndexOf('user');
      const results = msgs.slice(lastUser).filter((m) => m.role === 'tool').map((m) => str(m.content));
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const say = (content: string) => {
        if (content) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 7, completion_tokens: 2 } })}\n\n`);
        res.end('data: [DONE]\n\n');
      };
      const call = (name: string, args: unknown) => {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: `call_${results.length}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: 'tool_calls' }] })}\n\n`);
        res.end('data: [DONE]\n\n');
      };
      // 2.25.1 (D2): every round is checked; a reported goal_complete (`<abschluss>`) is confirmed.
      if (system.startsWith('Du prüfst, ob ein KI-Assistent ein Ziel')) return say(/<abschluss>/.test(str(msgs[lastUser]?.content)) ? '{"erreicht": true, "begruendung": "ok"}' : '{"status": "continue", "grund": "weiter"}');
      const goal = /Aktives Ziel des Nutzers: <ziel>\n([\s\S]*?)\n<\/ziel>/.exec(system)?.[1];
      const round = Number(/Runde (\d+) von/.exec(system)?.[1] ?? 0);
      const name = /schreib (\S+)/.exec(goal ?? '')?.[1];
      if (!name) return say('Ok.');
      if (results.length === 0) return call('note_write', { vault: 'Resume', path: `${name}-${round}.md`, content: 'x' });
      if (results.length === 1 && !/abgelehnt/.test(results[0])) return call('goal_complete', { summary: `${name} geschrieben` });
      return say('Fertig.');
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(server.address() as any).port}`, close: () => server.close() })));
}

let llm: { url: string; close: () => void };
let server: TestServer;
let admin: Client;
let alice: Client;
let vaultId: string;
const TOOLS = { tools: { vault: true, vaultWrite: true } };

const chatOf = async (id: string): Promise<AiChatDTO> => (await alice.get(`/ai/chats/${id}`)).body.chat;
const newChat = async (): Promise<string> => (await alice.post('/ai/chats', {})).body.chat.id;
const card = async (id: string) => (await chatOf(id)).messages.find((m) => m.status === 'streaming' && !!m.extra.pendingApproval) ?? null;

beforeAll(async () => {
  llm = await fakeLlm();
  server = await startServer({ ai: { secretKey: null, mockProvider: true } });
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice', { capabilities: ['ai.use', 'vault.create'] });
  const conn = (await admin.post('/admin/ai/connections', { name: 'Resume', type: 'openai', baseUrl: llm.url })).body.connection;
  const models = (await admin.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string }[];
  await admin.patch(`/admin/ai/models/${models[0].id}`, { enabled: true, isDefault: true });
  await admin.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600, maxParallel: 3, followUps: false, autoTitle: false, memory: false });
  vaultId = (await alice.post('/vaults', { name: 'Resume' })).body.vault.id;
});
afterAll(async () => {
  await server.close();
  llm.close();
});

describe('R3-O02: resuming a goal whose round waits on a card', () => {
  it('a card the goal allows now is allowed on resuming; the round goes on and the goal ends', async () => {
    const id = await newChat();
    await alice.put(`/ai/chats/${id}/goal`, { goal: 'schreib eins', maxTurns: 3, options: TOOLS });
    await waitFor(async () => !!(await card(id)), 10_000, 'approval card');
    // Paused while the card waits, the tool allowed for the goal, then resumed.
    expect((await alice.patch(`/ai/chats/${id}/goal`, { status: 'paused' })).status).toBe(200);
    expect((await alice.patch(`/ai/chats/${id}/goal`, { allowedTools: [`vault:note_write:${vaultId}`] })).status).toBe(200);
    // Allowing beforehand alone leaves the waiting card to the user.
    expect(await card(id)).not.toBeNull();
    expect((await alice.patch(`/ai/chats/${id}/goal`, { status: 'active' })).status).toBe(200);
    await waitFor(async () => (await chatOf(id)).goal?.status === 'done', 15_000, 'goal done');
    const chat = await chatOf(id);
    expect(chat.goal).toMatchObject({ status: 'done', summary: 'eins geschrieben', turnsUsed: 1 });
    expect(chat.messages.some((m) => m.extra.pendingApproval)).toBe(false);
    expect((await alice.get(`/vaults/${vaultId}/content?path=eins-1.md`)).status).toBe(200);
  });

  it('a card the goal does not allow stays after resuming and waits for the user', async () => {
    const id = await newChat();
    await alice.put(`/ai/chats/${id}/goal`, { goal: 'schreib zwei', maxTurns: 3, options: TOOLS });
    await waitFor(async () => !!(await card(id)), 10_000, 'approval card');
    await alice.patch(`/ai/chats/${id}/goal`, { status: 'paused' });
    await alice.patch(`/ai/chats/${id}/goal`, { status: 'active' });
    await new Promise((r) => setTimeout(r, 300));
    const waiting = await card(id);
    expect(waiting).not.toBeNull();
    expect((await chatOf(id)).goal?.status).toBe('active');
    expect((await alice.get(`/vaults/${vaultId}/content?path=zwei-1.md`)).status).toBe(404);
    // The user decides: the round goes on.
    await alice.post(`/ai/messages/${waiting!.id}/tool-approval`, { callId: waiting!.extra.pendingApproval!.id, decision: 'allow' });
    await waitFor(async () => (await chatOf(id)).goal?.status === 'done', 15_000, 'goal done');
    expect((await alice.get(`/vaults/${vaultId}/content?path=zwei-1.md`)).status).toBe(200);
  });

  it('only the cards of this chat and of its owner are asked again', () => {
    const ai = server.services.ai;
    expect(ai.recheckApprovals('niemand', 'kein-chat')).toBe(0);
  });
});
