import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSseParser, type AiStreamEvent } from '@vault/shared';
import { bridgeAnswer, bridgeTools, transcriptContent } from '../src/services/ai/claude-code.js';
import type { ToolEntry, ToolSource } from '../src/services/ai/tools.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/** 2.16.0: the Claude plan with all tools – our tools reach Claude Code as one MCP server over the control protocol. */

describe('bridge helpers', () => {
  it('lists our tools with names that fit behind the prefix and finds them again', () => {
    const long = `mcp_${'x'.repeat(58)}`;
    const { list, names } = bridgeTools([
      { name: 'vault_read', description: 'Liest', parameters: { type: 'object', properties: { path: { type: 'string' } } } },
      { name: long, description: 'Lang', parameters: { type: 'object', properties: {} } },
    ]);
    expect(list[0]).toEqual({ name: 'vault_read', description: 'Liest', inputSchema: { type: 'object', properties: { path: { type: 'string' } } } });
    expect(`mcp__vault__${list[1].name}`.length).toBeLessThanOrEqual(64);
    expect(list[1].name).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(names.get(list[1].name)).toBe(long);
    expect(names.get('vault_read')).toBe('vault_read');
  });

  it('answers the MCP handshake and the list; calls go to the caller; unknown methods are errors', () => {
    const { list } = bridgeTools([{ name: 'a', description: 'A', parameters: {} }]);
    expect(bridgeAnswer({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-11-25' } }, list)).toMatchObject({ id: 0, result: { protocolVersion: '2025-11-25', capabilities: { tools: {} } } });
    expect(bridgeAnswer({ jsonrpc: '2.0', method: 'notifications/initialized' }, list)).toEqual({ jsonrpc: '2.0', id: null, result: {} });
    expect(bridgeAnswer({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, list)).toEqual({ jsonrpc: '2.0', id: 1, result: { tools: list } });
    expect(bridgeAnswer({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'a' } }, list)).toBeNull();
    expect(bridgeAnswer({ jsonrpc: '2.0', id: 3, method: 'resources/list' }, list)).toMatchObject({ id: 3, error: { code: -32601 } });
  });

  it('sends pictures of earlier questions along, the newest within the limit', () => {
    const img = (n: number) => ({ mime: 'image/png', base64: `b${n}` });
    const content = transcriptContent({
      model: 'sonnet',
      system: '',
      messages: [
        { role: 'user', text: 'Was ist auf dem Bild?', images: [img(1)] },
        { role: 'assistant', text: 'Eine Katze.', images: [] },
        { role: 'user', text: 'Und hier?', images: [img(2)] },
      ],
      temperature: null,
      topP: null,
      maxTokens: null,
      contextLength: null,
      think: null,
    }) as { type: string; text?: string; source?: { data: string } }[];
    expect(content.map((b) => b.type)).toEqual(['text', 'text', 'image', 'text', 'image']);
    expect(content[1].text).toContain('Was ist auf dem Bild?');
    expect(content.filter((b) => b.type === 'image').map((b) => b.source!.data)).toEqual(['b1', 'b2']);
    const many = transcriptContent({ model: 's', system: '', messages: [{ role: 'user', text: 'viele', images: Array.from({ length: 25 }, (_, i) => img(i)) }, { role: 'user', text: 'neu', images: [] }], temperature: null, topP: null, maxTokens: null, contextLength: null, think: null }) as { type: string; source?: { data: string } }[];
    const shown = many.filter((b) => b.type === 'image').map((b) => b.source!.data);
    expect(shown).toHaveLength(20);
    expect(shown.at(-1)).toBe('b24');
  });
});

/** Fake npm registry: the newest Claude Code version. */
function fakeRegistry(): Promise<{ url: string; close: () => void }> {
  const srv = http.createServer((req, res) => {
    if (req.url === '/@anthropic-ai%2Fclaude-code/latest') return void res.end(JSON.stringify({ version: '2.1.300' }));
    res.statusCode = 404;
    res.end('{}');
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(srv.address() as any).port}`, close: () => srv.close() })));
}

let reg: { url: string; close: () => void };
let server: TestServer;
let admin: Client;
let alice: Client;
let connId = '';
let own = '';
let foreign = '';

/** Tools of a test source: echo (runs right away) and schreiben (asks first). */
const calls: { tool: string; args: Record<string, unknown> }[] = [];
function entry(tool: string, approval: ToolEntry['approval']): ToolEntry {
  return {
    name: `test_${tool}`,
    source: 'test',
    sourceName: 'Testquelle',
    tool,
    description: `Testwerkzeug ${tool}`,
    parameters: { type: 'object', properties: {} },
    approval,
    mode: 'tool',
    async *run(args) {
      calls.push({ tool, args });
      return { text: tool === 'echo' ? `Echo: ${String(args.text ?? '')}` : `Geschrieben: ${String(args.pfad ?? '')}` };
    },
  };
}
const testSource: ToolSource = { tools: () => ({ tools: [entry('echo', 'auto'), entry('schreiben', 'ask')], hint: 'Testquelle: Werkzeuge zum Prüfen.' }) };

async function askLive(c: Client, body: Record<string, unknown>, onEvent: (ev: AiStreamEvent, mid: string) => unknown = () => undefined): Promise<AiStreamEvent[]> {
  const chat = (await c.post('/ai/chats', {})).body.chat.id as string;
  const res = await fetch(`${server.url}/api/v1/ai/chats/${chat}/messages`, { method: 'POST', headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ parentId: null, ...body }) });
  if (res.headers.get('content-type')?.includes('json')) throw new Error(JSON.stringify({ status: res.status, body: await res.json() }));
  const events: AiStreamEvent[] = [];
  const queue: Promise<unknown>[] = [];
  let mid = '';
  const p = createSseParser((_e, d) => {
    const ev = JSON.parse(d) as AiStreamEvent;
    if (ev.type === 'meta') mid = ev.message.id;
    events.push(ev);
    queue.push(Promise.resolve(onEvent(ev, mid)));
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
const final = (events: AiStreamEvent[]) => (events.find((e) => e.type === 'done') as Extract<AiStreamEvent, { type: 'done' }>)?.message;
const toolSteps = (events: AiStreamEvent[]) => events.filter((e): e is Extract<AiStreamEvent, { type: 'tool' }> => e.type === 'tool' && e.step.state !== 'running').map((e) => e.step);
const account = () => path.join(server.dataDir, 'claude-code', 'accounts', connId);
const lastCall = () => JSON.parse(fs.readFileSync(path.join(account(), '.mock-last.json'), 'utf8'));
const toolResults = () => JSON.parse(fs.readFileSync(path.join(account(), '.mock-tools.json'), 'utf8')) as { name: string; text: string; isError: boolean }[];
const NO_TOOLS = { tools: { vault: false, code: false, skills: false }, mcp: [] };

beforeAll(async () => {
  reg = await fakeRegistry();
  server = await startServer({ ai: { secretKey: null, mockProvider: true, chatgptAuthUrl: 'http://127.0.0.1:9', claudeCodeRegistry: reg.url } });
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice', { capabilities: ['ai.use', 'vault.create'] });
  await admin.put('/admin/ai/settings', { enabled: true, followUps: false, memory: false, autoTitle: false, rateLimitPerMinute: 600 });
  await admin.post('/admin/ai/claude-code/install');
  for (let i = 0; i < 100 && (await admin.get('/admin/ai/claude-code')).body.installing; i++) await new Promise((r) => setTimeout(r, 100));
  // The plan belongs to alice: she has her own vault, admin has one she cannot see.
  const aliceId = (await admin.get('/admin/users')).body.users.find((u: any) => u.username === 'alice').id;
  connId = (await admin.post('/admin/ai/connections', { name: 'Claude von Alice', type: 'claude-code', baseUrl: 'https://claude.ai', ownerId: aliceId })).body.connection.id;
  await admin.post(`/admin/ai/connections/${connId}/claude/login/start`);
  expect((await admin.post(`/admin/ai/connections/${connId}/claude/login/complete`, { code: 'mock-code' })).status).toBe(200);
  const models = (await admin.post(`/admin/ai/connections/${connId}/sync`)).body.models as { id: string; modelId: string }[];
  await admin.patch(`/admin/ai/models/${models.find((m) => m.modelId === 'sonnet')!.id}`, { enabled: true, isDefault: true, thinking: true });
  server.services.ai.toolSources.push(testSource);
  own = (await alice.post('/vaults', { name: 'Eigener' })).body.vault.id;
  await alice.post(`/vaults/${own}/files`, { path: 'Start.md', type: 'file', content: '# Start\nDas Passwort für den Kühlschrank ist Käse.' });
  foreign = (await admin.post('/vaults', { name: 'Fremder' })).body.vault.id;
  await admin.post(`/vaults/${foreign}/files`, { path: 'Geheim.md', type: 'file', content: 'nur für admin' });
});
afterAll(async () => {
  await server?.close();
  reg?.close();
});

describe('Claude plan with tools (2.16.0)', () => {
  it('gets only our MCP server, no tools of its own, and runs a tool through it', async () => {
    const events = await askLive(alice, { content: 'Bitte ruf echo {"text":"hallo"}' });
    const msg = final(events);
    expect(msg.content).toBe('Werkzeug-Antwort: Echo: hallo');
    expect(toolSteps(events)).toEqual([expect.objectContaining({ source: 'test', tool: 'echo', state: 'done', summary: 'Echo: hallo' })]);
    expect(msg.extra.steps?.map((s) => s.kind)).toEqual(['reasoning', 'tool', 'text']);
    expect(calls.at(-1)).toEqual({ tool: 'echo', args: { text: 'hallo' } });
    const { args, env, system } = lastCall();
    // Still no built-in tools, no settings, the hardening – and as the only MCP server ours, in this process.
    expect(args[args.indexOf('--tools') + 1]).toBe('');
    expect(args).toEqual(expect.arrayContaining(['--strict-mcp-config', '--safe-mode', '--restricted', '--disable-slash-commands', '--no-session-persistence']));
    expect(JSON.parse(args[args.indexOf('--mcp-config') + 1])).toEqual({ mcpServers: { vault: { type: 'sdk', name: 'vault' } } });
    expect(args.filter((a: string) => a === '--mcp-config')).toHaveLength(1);
    expect(args[args.indexOf('--allowedTools') + 1]).toBe('mcp__vault');
    expect(Number(args[args.indexOf('--max-turns') + 1])).toBeGreaterThan(1);
    expect(env).toContain('MCP_TOOL_TIMEOUT');
    // From 2.1.300 on the thoughts need the hidden option (the setting alone gave empty thinking blocks).
    expect(args.slice(args.indexOf('--thinking-display'), args.indexOf('--thinking-display') + 2)).toEqual(['--thinking-display', 'summarized']);
    // The hint of the source and the skills reach the model like with every other model.
    expect(system).toContain('Testquelle: Werkzeuge zum Prüfen.');
  });

  it('waits for the OK: allowed runs, turned down tells the model, a stop ends the CLI', async () => {
    const allowed = await askLive(alice, { content: 'ruf schreiben {"pfad":"a.md"}' }, (ev, mid) => ev.type === 'approval' && ev.approval && alice.post(`/ai/messages/${mid}/tool-approval`, { callId: ev.approval.id, decision: 'allow' }));
    expect(final(allowed).content).toBe('Werkzeug-Antwort: Geschrieben: a.md');
    expect(calls.at(-1)).toEqual({ tool: 'schreiben', args: { pfad: 'a.md' } });

    const before = calls.length;
    const denied = await askLive(alice, { content: 'ruf schreiben {"pfad":"b.md"}' }, (ev, mid) => ev.type === 'approval' && ev.approval && alice.post(`/ai/messages/${mid}/tool-approval`, { callId: ev.approval.id, decision: 'deny' }));
    expect(calls.length).toBe(before);
    expect(toolSteps(denied).at(-1)).toMatchObject({ state: 'denied' });
    expect(final(denied).content).toContain('abgelehnt');

    const stopped = await askLive(alice, { content: 'ruf schreiben {"pfad":"c.md"}' }, (ev, mid) => ev.type === 'approval' && ev.approval && alice.post(`/ai/messages/${mid}/stop`, {}));
    expect(calls.length).toBe(before);
    expect(final(stopped).status).toBe('stopped');
    // The CLI does not keep running (it would wait for the result forever).
    for (let i = 0; i < 50 && (server.services.ai as any).claude.procs.size; i++) await new Promise((r) => setTimeout(r, 100));
    expect((server.services.ai as any).claude.procs.size).toBe(0);
  });

  it('reads notes with the rights of the user: own vault yes, a foreign one no', async () => {
    const ok = await askLive(alice, { content: 'ruf vault_read {"vault":"Eigener","path":"Start.md"}' });
    expect(final(ok).content).toContain('Kühlschrank ist Käse');
    const no = await askLive(alice, { content: 'ruf vault_read {"vault":"Fremder","path":"Geheim.md"}' });
    expect(final(no).content).not.toContain('nur für admin');
    expect(toolResults()[0].text).not.toContain('nur für admin');
  });

  it('searches the web as a tool while thinking and cites the sources', async () => {
    await admin.put('/admin/ai/settings', { webSearch: { enabled: true, url: `${server.url}/api/v1/_test/searxng`, fetchPages: false, mode: 'tool' } });
    const events = await askLive(alice, { content: 'Erzähl mit werkzeug zwischentext mehr', webSearch: true });
    const msg = final(events);
    expect(msg.content).toMatch(/^Ich schaue kurz nach\.[\s\S]*Antwort mit Werkzeug: .*\[1\]/);
    expect(msg.extra.searchQueries).toEqual(['mock suche']);
    expect(msg.extra.sources?.length).toBeGreaterThan(0);
    expect(msg.extra.steps?.map((s) => s.kind)).toEqual(['text', 'search', 'reasoning', 'text']);
    // No search before the answer: the model searched itself.
    expect(events.filter((e) => e.type === 'status' && e.phase === 'search')).toHaveLength(1);
    // Off for a question while it is set up: the model hears where to switch it on (live test: it said it could not search).
    await askLive(alice, { content: 'Was gibt es Neues?', webSearch: false });
    expect(lastCall().system).toContain('„Werkzeuge“ → „Websuche“');
    await admin.put('/admin/ai/settings', { webSearch: { enabled: false, url: '', mode: 'tool' } });
    await askLive(alice, { content: 'Was gibt es Neues?', webSearch: false });
    expect(lastCall().system).not.toContain('„Werkzeuge“ → „Websuche“');
  });

  it('keeps to the limits of calls per turn and turns', async () => {
    await admin.put('/admin/ai/settings', { tools: { maxCallsPerTurn: 1 } });
    const two = await askLive(alice, { content: 'rufe-zugleich: ruf echo {"text":"eins"} ruf echo {"text":"zwei"}' });
    expect(toolSteps(two).filter((s) => s.state === 'done')).toHaveLength(1);
    expect(final(two).content).toContain('Grenze erreicht');
    expect(final(two).content).toContain('nächsten Schritt');
    expect(final(two).extra.toolLimit).toBeUndefined();
    await admin.put('/admin/ai/settings', { tools: { maxCallsPerTurn: 5, maxTurns: 1 } });
    const many = await askLive(alice, { content: 'ruf echo {"text":"a"} ruf echo {"text":"b"} ruf echo {"text":"c"}' });
    expect(toolSteps(many).filter((s) => s.state === 'done')).toHaveLength(1);
    expect(final(many)).toMatchObject({ status: 'done', extra: { toolLimit: true } });
    expect(toolResults()[1].text).toContain('Grenze für Werkzeug-Aufrufe');
    // The CLI's own limit sits above ours.
    expect(Number(lastCall().args[lastCall().args.indexOf('--max-turns') + 1])).toBe(3);
    await admin.put('/admin/ai/settings', { tools: { maxTurns: 20 } });
  });

  it('without tools it answers as before: no MCP server, stdin closed after the question', async () => {
    // The test source offers its tools always: away for this question.
    const sources = server.services.ai.toolSources;
    sources.splice(sources.indexOf(testSource), 1);
    const events = await askLive(alice, { content: 'Hallo ohne Werkzeuge', ...NO_TOOLS });
    sources.push(testSource);
    expect(final(events).content).toContain('Hallo ohne Werkzeuge');
    const { args, env } = lastCall();
    expect(args).not.toContain('--mcp-config');
    expect(args).not.toContain('--allowedTools');
    expect(env).not.toContain('MCP_TOOL_TIMEOUT');
  });

  it('security: tools the server did not offer are refused by the bridge', async () => {
    const events = await askLive(alice, { content: 'ruf erfunden_xyz {}' });
    expect(toolSteps(events)).toEqual([]);
    expect(toolResults()[0]).toMatchObject({ isError: true, text: expect.stringContaining('Unbekanntes Werkzeug') });
  });
});
