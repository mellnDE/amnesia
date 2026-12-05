import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { answerBlocks, foldAnswerBlocks, shownAnswerText, type AiChatDTO } from '@vault/shared';
import { Client, createUser, setupAdmin, startServer, waitFor, type TestServer } from './helpers.js';

/**
 * R2-F04 (2.24): a view that follows an answer by loading the chat (a goal round, a queued question, a second tab)
 * shows text only through the answer's steps once a tool ran. The intermediate saves stored the text but not the steps,
 * so the text written after a tool step stayed invisible until the answer ended.
 */

vi.setConfig({ testTimeout: 30_000 });

/** OpenAI-compatible: a goal round notes its progress first (a tool step), then writes slowly for about 4 s. */
function fakeLlm(): Promise<{ url: string; close: () => void }> {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', async () => {
      const body = raw ? JSON.parse(raw) : null;
      if (req.url === '/v1/models') return void res.end(JSON.stringify({ data: [{ id: 'gpt-test' }] }));
      const msgs = body.messages as { role: string; content: unknown }[];
      const tools = ((body.tools ?? []) as { function: { name: string } }[]).map((t) => t.function.name);
      const lastUser = msgs.map((m) => m.role).lastIndexOf('user');
      const results = msgs.slice(lastUser).filter((m) => m.role === 'tool').length;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (tools.includes('goal_progress') && results === 0) {
        const args = JSON.stringify({ done: ['Schritt 1'], open: [], next: '' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_0', type: 'function', function: { name: 'goal_progress', arguments: args } }] }, finish_reason: 'tool_calls' }] })}\n\n`);
        return void res.end('data: [DONE]\n\n');
      }
      let closed = false;
      res.on('close', () => (closed = !res.writableFinished));
      for (let i = 0; i < 80; i++) {
        if (closed) return;
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Wort ' } }] })}\n\n`);
        await new Promise((r) => setTimeout(r, 50));
      }
      res.end('data: [DONE]\n\n');
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(server.address() as any).port}`, close: () => server.close() })));
}

let llm: { url: string; close: () => void };
let server: TestServer;
let admin: Client;
let alice: Client;

beforeAll(async () => {
  llm = await fakeLlm();
  server = await startServer({ ai: { secretKey: null, mockProvider: true } });
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice', { capabilities: ['ai.use'] });
  const conn = (await admin.post('/admin/ai/connections', { name: 'Test', type: 'openai', baseUrl: llm.url })).body.connection;
  const models = (await admin.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string }[];
  await admin.patch(`/admin/ai/models/${models[0].id}`, { enabled: true, isDefault: true });
  await admin.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600, followUps: false, autoTitle: false, memory: false, automation: { goals: true, maxGoalTurns: 5 } });
});
afterAll(async () => {
  await server.close();
  llm.close();
});

describe('R2-F04: text after a tool step while the answer runs', () => {
  it('a loaded chat shows it (the steps are saved with the text)', async () => {
    const id = (await alice.post('/ai/chats', {})).body.chat.id as string;
    expect((await alice.put(`/ai/chats/${id}/goal`, { goal: 'Schreib etwas', maxTurns: 1 })).status).toBe(200);
    let shown = '';
    await waitFor(
      async () => {
        const chat = (await alice.get(`/ai/chats/${id}`)).body.chat as AiChatDTO;
        const m = chat.messages.find((x) => x.role === 'assistant' && x.status === 'streaming');
        if (!m) return false;
        shown = shownAnswerText(foldAnswerBlocks(answerBlocks(m)));
        return !!m.extra.steps?.some((s) => s.kind === 'tool') && shown.includes('Wort');
      },
      8000,
      'text after the tool step while streaming',
    );
    expect(shown).toMatch(/^Wort( Wort)*$/);
    await waitFor(async () => ((await alice.get(`/ai/chats/${id}`)).body.chat as AiChatDTO).messages.every((m) => m.status !== 'streaming'), 10_000, 'answer done');
  });
});
