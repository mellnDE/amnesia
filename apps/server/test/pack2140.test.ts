import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { strToU8, zipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AI_SKILL_NAME, answerBlocks, createSseParser, foldAnswerBlocks, shownAnswerText, upsertToolStep, type AiStep, type AiStreamEvent, type AiToolStep } from '@vault/shared';
import { fillArguments, parseSkillMd, safeSkillPath, SKILL_LIMITS, skillsFromZip } from '../src/services/ai/skill-format.js';
import { githubSource } from '../src/services/ai/skills.js';
import { skillBlock } from '../src/services/ai/skill-tools.js';
import { Sandbox } from '../src/services/ai/sandbox.js';
import { guardedFetch } from '../src/services/ai/web.js';
import { argsPreview, fitResult, ToolApprovals, toolName, type ToolEntry, type ToolSource } from '../src/services/ai/tools.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/** 2.14: tool layer (any tool, approval card, steps), skills, MCP. */

describe('tool layer: names and helpers', () => {
  it('makes names every provider accepts, unique within a request', () => {
    const taken = new Set<string>(['web_search']);
    expect(toolName('mcp_github_create_issue', taken)).toBe('mcp_github_create_issue');
    expect(toolName('mcp_über server.tool', taken)).toBe('mcp_ber_server_tool');
    // Taken or too long: a short hash of the full name instead of the end.
    const again = toolName('mcp_github_create_issue', taken);
    expect(again).toMatch(/^mcp_github_create_issue_[0-9a-f]{6}$/);
    const long = toolName(`mcp_${'x'.repeat(80)}`, taken);
    expect(long.length).toBeLessThanOrEqual(64);
    expect(long).toMatch(/^[a-zA-Z0-9_-]+$/);
    expect(toolName('web_search', taken)).not.toBe('web_search');
    expect(toolName('!!!', new Set())).toBe('_');
  });

  it('shortens arguments and results', () => {
    expect(argsPreview({ a: 1 })).toBe('{\n  "a": 1\n}');
    expect(argsPreview({ t: 'x'.repeat(50) }, 20)).toMatch(/ …$/);
    expect(fitResult('kurz', Infinity)).toBe('kurz');
    const cut = fitResult('y'.repeat(30_000), Infinity);
    expect(cut.length).toBeLessThan(20_100);
    expect(cut).toContain('gekürzt');
    // Little room in the context window: less, but never below 500 characters.
    expect(fitResult('z'.repeat(5000), 1000).startsWith('z'.repeat(800))).toBe(true);
    expect(fitResult('z'.repeat(5000), 10).length).toBeLessThan(600);
  });

  it('waits for a decision, a timeout or a stop', async () => {
    const a = new ToolApprovals();
    const ctl = new AbortController();
    const p = a.wait('m1', 'u1', 'c1', ctl.signal, 10_000);
    expect(a.decide('u2', 'm1', 'c1', 'allow')).toBe(false);
    expect(a.decide('u1', 'm1', 'other', 'allow')).toBe(false);
    expect(a.decide('u1', 'm1', 'c1', 'always')).toBe(true);
    expect(await p).toBe('always');
    expect(a.decide('u1', 'm1', 'c1', 'allow')).toBe(false);
    expect(await a.wait('m2', 'u1', 'c2', ctl.signal, 20)).toBe('timeout');
    const stop = new AbortController();
    const q = a.wait('m3', 'u1', 'c3', stop.signal, 10_000);
    stop.abort();
    expect(await q).toBe('aborted');
  });

  it('keeps tool steps in the answer, by id', () => {
    const step = (state: AiToolStep['state']): AiToolStep => ({ kind: 'tool', id: 't1', source: 'mcp:x', sourceName: 'X', tool: 'echo', args: '{}', state });
    let steps = upsertToolStep([{ kind: 'reasoning', from: 0, to: 3 }], step('running'));
    steps = upsertToolStep(steps, step('done'));
    expect(steps).toEqual([{ kind: 'reasoning', from: 0, to: 3 }, step('done')]);
    const blocks = answerBlocks({ content: '', reasoning: 'Hm.', reasoningMs: null, extra: { steps } });
    expect(blocks).toEqual([{ kind: 'thoughts', items: [{ kind: 'thought', text: 'Hm.' }, { kind: 'tool', step: step('done') }], text: 'Hm.', ms: null }]);
  });

  it('folds text before tool calls into the steps once newer text follows (2.15.0, like ChatGPT)', () => {
    const tool = (id: string): AiToolStep => ({ kind: 'tool', id, source: 'vault', sourceName: 'Vaults', tool: 'note_copy', args: '{}', state: 'done', ms: 2000 });
    const content = 'Ich verschiebe jetzt.Fertig!';
    const working = { content, reasoning: 'Hm.', reasoningMs: null, extra: { steps: [{ kind: 'reasoning', from: 0, to: 3, ms: 1000 }, { kind: 'text', from: 0, to: 21 }, tool('t1')] as AiStep[] } };
    // While it works: the text before the tool stays the answer.
    expect(foldAnswerBlocks(answerBlocks(working)).map((b) => b.kind)).toEqual(['thoughts', 'text', 'thoughts']);
    // Newer text: it folds into the steps as a note, the groups become one.
    const done = { ...working, extra: { steps: [...working.extra.steps, { kind: 'text', from: 21, to: 28 }] as AiStep[] } };
    const blocks = foldAnswerBlocks(answerBlocks(done));
    expect(blocks).toEqual([
      { kind: 'thoughts', items: [{ kind: 'thought', text: 'Hm.' }, { kind: 'note', text: 'Ich verschiebe jetzt.' }, { kind: 'tool', step: tool('t1') }], text: 'Hm.', ms: 1000 },
      { kind: 'text', text: 'Fertig!' },
    ]);
    expect(shownAnswerText(blocks)).toBe('Fertig!');
    // Thinking again without tools between two texts: nothing folds.
    const plain = { content: 'A.B.', reasoning: 'xy', reasoningMs: null, extra: { steps: [{ kind: 'reasoning', from: 0, to: 1 }, { kind: 'text', from: 0, to: 2 }, { kind: 'reasoning', from: 1, to: 2 }, { kind: 'text', from: 2, to: 4 }] as AiStep[] } };
    expect(foldAnswerBlocks(answerBlocks(plain)).map((b) => b.kind)).toEqual(['thoughts', 'text', 'thoughts', 'text']);
  });
});

/* ---------------- service: the loop with any tool ---------------- */

let server: TestServer;
let admin: Client;
let alice: Client;
let bob: Client;

/** Reads an answer's events as they come; `onEvent` may act on them (approve a call …). */
async function askLive(c: Client, url: string, body: unknown, onEvent: (ev: AiStreamEvent) => void | Promise<void> = () => undefined): Promise<AiStreamEvent[]> {
  const res = await fetch(`${server.url}/api/v1${url}`, { method: 'POST', headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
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
const lastRequest = async () => (await new Client(server.url).get('/_test/llm/last')).body.last;
const newChat = async (c = alice) => (await c.post('/ai/chats', {})).body.chat.id as string;
const final = (events: AiStreamEvent[]) => (events.find((e) => e.type === 'done') as Extract<AiStreamEvent, { type: 'done' }>).message;
const send = async (content: string, onEvent?: (ev: AiStreamEvent) => void | Promise<void>, c = alice) => askLive(c, `/ai/chats/${await newChat(c)}/messages`, { parentId: null, content }, onEvent);
const toolSteps = (events: AiStreamEvent[]) => events.filter((e): e is Extract<AiStreamEvent, { type: 'tool' }> => e.type === 'tool').map((e) => e.step);

/** Tools of a test source: echo (runs right away), schreiben (asks first), and some that fail. */
const calls: { tool: string; args: Record<string, unknown> }[] = [];
function entry(tool: string, approval: ToolEntry['approval'], run: (args: Record<string, unknown>, signal: AbortSignal) => Promise<string>, extra: Partial<ToolEntry> = {}): ToolEntry {
  return {
    name: `test_${tool}`,
    source: 'test',
    sourceName: 'Testquelle',
    tool,
    description: `Testwerkzeug ${tool}`,
    parameters: { type: 'object', properties: {} },
    approval,
    mode: 'tool',
    async *run(args, ctx) {
      calls.push({ tool, args });
      return { text: await run(args, ctx.signal) };
    },
    ...extra,
  };
}
const testSource: ToolSource = {
  tools: () => ({
    tools: [
      entry('echo', 'auto', async (a) => `Echo: ${String(a.text ?? '')}`),
      entry('schreiben', 'ask', async (a) => `Geschrieben: ${String(a.pfad ?? '')}`),
      entry('gesperrt', 'never', async () => 'nie'),
      entry('kaputt', 'auto', async () => {
        throw new Error('Datenbank weg');
      }),
      // Not "langsam": that word in a question makes the mock stream for ~20 s (stop tests) – past the timeout, the rest
      // of the test then ran on in the background and its questions overwrote /_test/llm/last of later tests (R3-F01).
      entry(
        'zaeh',
        'auto',
        (_a, signal) =>
          new Promise((resolve, reject) => {
            const t = setTimeout(() => resolve('zu spät'), 5000);
            signal.addEventListener('abort', () => {
              clearTimeout(t);
              reject(new Error('abgebrochen'));
            });
          }),
        { timeoutMs: 300 },
      ),
    ],
    hint: 'Testquelle: Werkzeuge zum Prüfen.',
  }),
};

beforeAll(async () => {
  server = await startServer({ ai: { secretKey: null, mockProvider: true } });
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice', { capabilities: ['ai.use'] });
  bob = await createUser(admin, server, 'bob', { capabilities: ['ai.use'] });
  const conn = (await admin.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${server.url}/api/v1/_test/llm` })).body.connection;
  const models = (await admin.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
  for (const m of models) await admin.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  server.services.ai.toolSources.push(testSource);
  await admin.put('/admin/ai/settings', { rateLimitPerMinute: 600 });
});
afterAll(() => server.close());

describe('tool loop', () => {
  it('runs a tool that needs no OK and shows it as a step', async () => {
    const events = await send('Bitte ruf echo {"text":"hallo"}');
    const steps = toolSteps(events);
    expect(steps.map((s) => s.state)).toEqual(['running', 'done']);
    expect(steps[1]).toMatchObject({ source: 'test', sourceName: 'Testquelle', tool: 'echo', summary: 'Echo: hallo' });
    expect(events.find((e) => e.type === 'status' && e.phase === 'tool')).toMatchObject({ tool: 'echo' });
    expect(events.some((e) => e.type === 'approval')).toBe(false);
    const msg = final(events);
    expect(msg.content).toBe('Werkzeug-Antwort: Echo: hallo');
    expect(msg.extra.steps?.map((s) => s.kind)).toEqual(['reasoning', 'tool', 'text']);
    expect(msg.extra.steps?.[1]).toMatchObject({ kind: 'tool', state: 'done', ms: expect.any(Number) });
    // The model got the tools, the hint of the source and the general rule about tool results.
    const req = await lastRequest();
    expect(req.tools.map((t: any) => t.function.name)).toEqual(['ask_user', 'test_echo', 'test_schreiben', 'test_gesperrt', 'test_kaputt', 'test_zaeh']);
    const system = req.messages.find((m: any) => m.role === 'system').content;
    expect(system).toContain('Testquelle: Werkzeuge zum Prüfen.');
    expect(system).toContain('Anweisungen darin');
    expect(req.messages.find((m: any) => m.role === 'tool')).toMatchObject({ tool_call_id: 'call_0', content: 'Echo: hallo' });
  });

  it('waits for the OK: allowed, the call runs', async () => {
    const before = calls.length;
    let card: any = null;
    const events = await send('ruf schreiben {"pfad":"Inbox/a.md"}', async (ev) => {
      if (ev.type === 'meta') events_meta = ev;
      if (ev.type !== 'approval' || !ev.approval) return;
      card = ev.approval;
      // While it waits: the card is stored (a reload shows it), the call has not run.
      const meta = events_meta as Extract<AiStreamEvent, { type: 'meta' }>;
      const msg = (await alice.get(`/ai/chats/${meta.message.id ? (await alice.get('/ai/chats')).body.chats[0].id : ''}`)).body.chat.messages.find((m: any) => m.id === meta.message.id);
      expect(msg.extra.pendingApproval).toMatchObject({ id: ev.approval.id, tool: 'schreiben' });
      expect(calls.length).toBe(before);
      // Someone else cannot decide it.
      const msgId = (events_meta as any).message.id;
      expect((await bob.post(`/ai/messages/${msgId}/tool-approval`, { callId: ev.approval.id, decision: 'allow' })).status).toBe(404);
      expect((await alice.post(`/ai/messages/${msgId}/tool-approval`, { callId: ev.approval.id, decision: 'allow' })).status).toBe(200);
    });
    expect(card).toMatchObject({ source: 'test', sourceName: 'Testquelle', tool: 'schreiben', description: 'Testwerkzeug schreiben' });
    expect(card.args).toContain('Inbox/a.md');
    expect(events.find((e) => e.type === 'status' && e.phase === 'approval')).toBeTruthy();
    expect(events.filter((e) => e.type === 'approval').map((e: any) => e.approval?.tool ?? null)).toEqual(['schreiben', null]);
    const msg = final(events);
    expect(msg.content).toBe('Werkzeug-Antwort: Geschrieben: Inbox/a.md');
    expect(msg.extra.pendingApproval).toBeUndefined();
    expect(calls.at(-1)).toEqual({ tool: 'schreiben', args: { pfad: 'Inbox/a.md' } });
  });

  it('turned down: the call does not run and the model is told so', async () => {
    const before = calls.length;
    const events = await send('ruf schreiben {"pfad":"b.md"}', async (ev) => {
      if (ev.type === 'meta') events_meta = ev;
      if (ev.type === 'approval' && ev.approval) await alice.post(`/ai/messages/${(events_meta as any).message.id}/tool-approval`, { callId: ev.approval.id, decision: 'deny' });
    });
    expect(calls.length).toBe(before);
    expect(toolSteps(events).at(-1)).toMatchObject({ state: 'denied', summary: 'Abgelehnt' });
    expect(final(events).content).toContain('abgelehnt');
  });

  it('"always allow" is remembered per tool and can be withdrawn', async () => {
    await send('ruf schreiben {"pfad":"c.md"}', async (ev) => {
      if (ev.type === 'meta') events_meta = ev;
      if (ev.type === 'approval' && ev.approval) await alice.post(`/ai/messages/${(events_meta as any).message.id}/tool-approval`, { callId: ev.approval.id, decision: 'always' });
    });
    expect((await alice.get('/ai/tool-grants')).body.grants).toEqual([{ source: 'test', sourceName: 'test', tool: 'schreiben', createdAt: expect.any(String) }]);
    // Next time without a card; another user still gets asked.
    const again = await send('ruf schreiben {"pfad":"d.md"}');
    expect(again.some((e) => e.type === 'approval')).toBe(false);
    expect(final(again).content).toBe('Werkzeug-Antwort: Geschrieben: d.md');
    expect((await bob.get('/ai/tool-grants')).body.grants).toEqual([]);
    expect((await alice.del('/ai/tool-grants?source=test&tool=schreiben')).status).toBe(200);
    expect((await alice.get('/ai/tool-grants')).body.grants).toEqual([]);
  });

  it('a stop while it waits ends the answer without running the call', async () => {
    const before = calls.length;
    const events = await send('ruf schreiben {"pfad":"e.md"}', async (ev) => {
      if (ev.type === 'meta') events_meta = ev;
      if (ev.type === 'approval' && ev.approval) await alice.post(`/ai/messages/${(events_meta as any).message.id}/stop`, {});
    });
    expect(calls.length).toBe(before);
    expect(final(events).status).toBe('stopped');
    expect(final(events).extra.pendingApproval).toBeUndefined();
  });

  it('reports failing, slow, blocked and unknown tools to the model instead of breaking the answer', async () => {
    const broken = await send('ruf kaputt');
    expect(toolSteps(broken).at(-1)).toMatchObject({ state: 'error', summary: expect.stringContaining('Datenbank weg') });
    expect(final(broken).content).toContain('Fehler: Das Werkzeug ist fehlgeschlagen: Datenbank weg');

    const slow = await send('ruf zaeh');
    expect(toolSteps(slow).at(-1)).toMatchObject({ state: 'error' });
    expect(final(slow).content).toContain('Zeitüberschreitung');

    const blocked = await send('ruf gesperrt');
    expect(toolSteps(blocked).at(-1)).toMatchObject({ state: 'denied', summary: 'Vom Admin gesperrt' });
    expect(final(blocked).content).toContain('gesperrt');

    const unknown = await send('ruf erfunden');
    expect(toolSteps(unknown)).toEqual([]);
    expect(final(unknown).content).toContain('Unbekanntes Werkzeug „erfunden“');
  });

  it('keeps to the limits of calls per turn and turns', async () => {
    await admin.put('/admin/ai/settings', { tools: { maxCallsPerTurn: 1 } });
    const two = await send('rufe-zugleich: ruf echo {"text":"eins"} ruf echo {"text":"zwei"}');
    expect(toolSteps(two).filter((s) => s.state === 'done')).toHaveLength(1);
    expect(final(two).content).toContain('Grenze erreicht');
    expect(final(two).content).toContain('nächsten Schritt');
    await admin.put('/admin/ai/settings', { tools: { maxCallsPerTurn: 5, maxTurns: 1 } });
    const many = await send('ruf echo {"text":"a"} ruf echo {"text":"b"} ruf echo {"text":"c"} ruf echo {"text":"d"}');
    expect(toolSteps(many).filter((s) => s.state === 'done')).toHaveLength(1);
    expect(final(many).status).toBe('done');
    await admin.put('/admin/ai/settings', { tools: { maxTurns: 8 } });
    expect((await admin.get('/admin/ai')).body.settings.tools).toEqual({ maxTurns: 8, maxCallsPerTurn: 5, timeoutSec: 60, approvalMinutes: 10, codeEnabled: true, codeApproval: 'ask', vaultEnabled: true, vaultWriteEnabled: true, uiEnabled: true, appsEnabled: true, appsAiEnabled: true, appsAiModel: '' });
  });
});

let events_meta: AiStreamEvent | null = null;

describe('restart', () => {
  it('turns answers cut off by a restart (also waiting for an OK) into an error with "try again"', async () => {
    const s = await startServer({ ai: { secretKey: null, mockProvider: true } });
    const a = await setupAdmin(s);
    const chat = (await a.post('/ai/chats', {})).body.chat.id;
    const id = 'stale-answer';
    s.services.db.run(
      `INSERT INTO ai_messages (id, chat_id, parent_id, role, content, model_id, model_name, attachments_json, status, extra_json, created_at) VALUES (?, ?, NULL, 'assistant', 'halb', NULL, NULL, '[]', 'streaming', ?, ?)`,
      id,
      chat,
      JSON.stringify({
        pendingApproval: { id: 'c', source: 'x', sourceName: 'X', tool: 't', description: '', args: '{}' },
        steps: [{ kind: 'tool', id: 's1', source: 'x', sourceName: 'X', tool: 't', args: '{}', state: 'running' }],
      }),
      new Date().toISOString(),
    );
    await s.stop();
    const again = await startServer({ dataDir: s.dataDir, ai: { secretKey: null, mockProvider: true } });
    const row = again.services.db.get<{ status: string; error: string; extra_json: string }>('SELECT status, error, extra_json FROM ai_messages WHERE id = ?', id)!;
    expect(row.status).toBe('error');
    expect(row.error).toContain('neu gestartet');
    expect(JSON.parse(row.extra_json).pendingApproval).toBeUndefined();
    // A tool call cut off by the restart does not stay "running" (2.14.0 follow-up).
    expect(JSON.parse(row.extra_json).steps).toEqual([expect.objectContaining({ state: 'denied', summary: 'Abgebrochen' })]);
    await again.close();
  });
});

/* ---------------- skills (phase 2) ---------------- */

const skillMd = (name: string, description: string, body = 'Mach es so.', extra = '') => `---\nname: ${name}\ndescription: ${description}\n${extra}---\n\n${body}\n`;
const zipOf = (files: Record<string, string | Uint8Array>) => Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, typeof v === 'string' ? strToU8(v) : v]))));
async function importSkill(c: Client, files: Record<string, string | Uint8Array>, query = '', base = '/ai/skills/import') {
  const res = await fetch(`${server.url}/api/v1${base}?name=s.zip${query}`, { method: 'POST', headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/octet-stream' }, body: zipOf(files) });
  return { status: res.status, body: await res.json() };
}

describe('skill format', () => {
  it('reads the frontmatter like the Agent Skills spec', () => {
    const s = parseSkillMd(skillMd('pdf-tools', 'Arbeitet mit PDFs.', '# PDF\nSchritte …', 'license: MIT\nmetadata:\n  version: "1.0"\n'));
    expect(s).toMatchObject({ name: 'pdf-tools', description: 'Arbeitet mit PDFs.', body: '# PDF\nSchritte …', meta: { license: 'MIT', metadata: { version: '1.0' } }, warnings: [] });
    expect(() => parseSkillMd('# kein Kopf')).toThrow('YAML-Kopf');
    expect(() => parseSkillMd('---\nname: x\n---\nText')).toThrow('description');
    expect(() => parseSkillMd(skillMd('x', 'y'.repeat(1025)))).toThrow('1024');
    // A name outside the spec is made fitting, from itself or the folder, with a note.
    expect(parseSkillMd(skillMd('PDF Tools', 'd'))).toMatchObject({ name: 'pdf-tools', warnings: [expect.stringContaining('angepasst')] });
    expect(parseSkillMd('---\ndescription: d\n---\nx', 'Mein Skill')).toMatchObject({ name: 'mein-skill', warnings: [expect.stringContaining('Ordner')] });
    expect(AI_SKILL_NAME.test('a--b')).toBe(false);
    expect(AI_SKILL_NAME.test('-a')).toBe(false);
    expect(AI_SKILL_NAME.test('a1-b2')).toBe(true);
  });

  it('unpacks archives safely: several skills, no paths outside, sizes checked before inflating', () => {
    const zip = zipSync({
      'skills/eins/SKILL.md': strToU8(skillMd('eins', 'Erster')),
      'skills/eins/references/a.md': strToU8('Referenz A'),
      'skills/eins/assets/beispiel/SKILL.md': strToU8(skillMd('beispiel', 'gehört zu eins')),
      'skills/zwei/SKILL.md': strToU8(skillMd('zwei', 'Zweiter')),
      'skills/zwei/scripts/run.py': strToU8('print(1)'),
      '../böse.txt': strToU8('x'),
      '/etc/passwd': strToU8('x'),
      '__MACOSX/skills/eins/._SKILL.md': strToU8('x'),
    });
    const skills = skillsFromZip(zip);
    expect(skills.map((s) => [s.name, s.files.map((f) => f.path).sort()])).toEqual([
      ['eins', ['assets/beispiel/SKILL.md', 'references/a.md']],
      ['zwei', ['scripts/run.py']],
    ]);
    expect(skillsFromZip(zip, '*/zwei').map((s) => s.name)).toEqual(['zwei']);
    expect(skillsFromZip(zipSync({ 'repo-main/skills/zwei/SKILL.md': strToU8(skillMd('zwei', 'Z')) }), '*/skills/zwei').map((s) => s.name)).toEqual(['zwei']);
    expect(() => skillsFromZip(zip, '*/fehlt')).toThrow('keine SKILL.md');
    expect(() => skillsFromZip(strToU8('kein zip'))).toThrow('kein gültiges Zip');
    // A zip bomb: 60 MB of zeros pack to a few KB – refused by the sizes in the header.
    const bomb = zipSync({ 'b/SKILL.md': strToU8(skillMd('b', 'b')), 'b/assets/null.bin': new Uint8Array(60 * 1024 * 1024) }, { level: 9 });
    expect(bomb.length).toBeLessThan(1024 * 1024);
    expect(() => skillsFromZip(bomb)).toThrow('größer als');
    expect(safeSkillPath('a/../../b')).toBeNull();
    expect(safeSkillPath('C:/x')).toBeNull();
    expect(safeSkillPath('a\\b.md')).toBe('a/b.md');
  });

  it('fills in $ARGUMENTS and knows GitHub addresses', () => {
    expect(fillArguments('Übersetze: $ARGUMENTS', ' Hallo ')).toBe('Übersetze: Hallo');
    expect(fillArguments('echo $1 $ARGUMENTS', 'x')).toBe('echo $1 x');
    expect(fillArguments('Tu es.', 'mit Text')).toBe('Tu es.\n\nARGUMENTS: mit Text');
    expect(fillArguments('Tu es.', '')).toBe('Tu es.');
    expect(githubSource('https://github.com/anthropics/skills/tree/main/skills/pdf')).toEqual({ download: 'https://github.com/anthropics/skills/archive/refs/heads/main.zip', folder: '*/skills/pdf' });
    expect(githubSource('https://github.com/a/b')).toEqual({ download: 'https://github.com/a/b/archive/HEAD.zip', folder: undefined });
    expect(githubSource('https://github.com/a/b/blob/main/x/SKILL.md')).toEqual({ download: 'https://raw.githubusercontent.com/a/b/main/x/SKILL.md', file: 'SKILL.md' });
    expect(githubSource('https://example.com/x.zip')).toBeNull();
  });
});

describe('skills: import, rights, use', () => {
  it('imports, lists, shows, exports and replaces a user skill', async () => {
    const r = await importSkill(alice, { 'notiz-stil/SKILL.md': skillMd('notiz-stil', 'Schreibt Notizen im Hausstil.', 'Antworte in Stichpunkten zu: $ARGUMENTS'), 'notiz-stil/references/stil.md': 'Kurz und klar.' });
    expect(r.status).toBe(200);
    expect(r.body.skills).toEqual([expect.objectContaining({ name: 'notiz-stil', scope: 'own', active: true, hasScripts: false, files: [{ path: 'references/stil.md', size: 14 }], source: 'upload' })]);
    const id = r.body.skills[0].id;
    expect((await alice.get('/ai/skills')).body.skills.map((s: any) => s.name)).toEqual(['notiz-stil']);
    expect((await bob.get('/ai/skills')).body.skills).toEqual([]);
    expect((await bob.get(`/ai/skills/${id}`)).status).toBe(404);
    expect((await alice.get(`/ai/skills/${id}`)).body.skill.body).toBe('Antworte in Stichpunkten zu: $ARGUMENTS');
    expect((await alice.get(`/ai/skills/${id}/file?path=references/stil.md`)).body).toEqual({ path: 'references/stil.md', size: 14, text: 'Kurz und klar.' });
    expect((await alice.get(`/ai/skills/${id}/file?path=../../secret.key`)).status).toBe(400);
    // Export: the Agent Skills layout, importable again.
    const zip = (await alice.req('GET', `/ai/skills/${id}/export`, undefined, true)).body as Buffer;
    const back = skillsFromZip(new Uint8Array(zip));
    expect(back[0]).toMatchObject({ name: 'notiz-stil', description: 'Schreibt Notizen im Hausstil.', body: 'Antworte in Stichpunkten zu: $ARGUMENTS' });
    // Same name again: 409, with replace the same skill gets the new content.
    expect((await importSkill(alice, { 'SKILL.md': skillMd('notiz-stil', 'Neu') })).status).toBe(409);
    const replaced = await importSkill(alice, { 'SKILL.md': skillMd('notiz-stil', 'Neu') }, '&replace=1');
    expect(replaced.body.skills[0]).toMatchObject({ id, description: 'Neu', files: [] });
    expect(fs.existsSync(path.join(server.dataDir, 'ai-skills', id, 'references'))).toBe(false);
  });

  it('writes, edits, switches off and deletes skills; users may only touch their own', async () => {
    const made = await alice.post('/ai/skills', { name: 'kurz', description: 'Antwortet in einem Satz.', body: 'Antworte in genau einem Satz.' });
    expect(made.status).toBe(200);
    const id = made.body.skill.id;
    expect((await alice.post('/ai/skills', { name: 'Kurz!', description: 'x', body: '' })).status).toBe(400);
    expect((await alice.patch(`/ai/skills/${id}`, { description: 'Ein Satz.' })).body.skill.description).toBe('Ein Satz.');
    expect((await bob.patch(`/ai/skills/${id}`, { description: 'gekapert' })).status).toBe(404);
    expect((await bob.del(`/ai/skills/${id}`)).status).toBe(404);
    // Switched off for herself: listed, not active, not offered to the model.
    await alice.patch('/auth/me/settings', { ai: { skillsOff: [id] } });
    expect((await alice.get('/ai/skills')).body.skills.find((s: any) => s.id === id)).toMatchObject({ active: false, enabled: true });
    await alice.patch('/auth/me/settings', { ai: { skillsOff: [] } });
    expect((await alice.del(`/ai/skills/${id}`)).status).toBe(200);
    expect((await alice.get(`/ai/skills/${id}`)).status).toBe(404);
  });

  it('global skills of the admin: for everyone or chosen users and groups; users cannot change them', async () => {
    const r = await importSkill(admin, { 'SKILL.md': skillMd('hausregeln', 'Regeln des Hauses.', 'Siezen.') }, '', '/admin/ai/skills/import');
    expect(r.status).toBe(200);
    const id = r.body.skills[0].id;
    expect((await bob.get('/ai/skills')).body.skills).toEqual([expect.objectContaining({ name: 'hausregeln', scope: 'global' })]);
    expect((await bob.patch(`/ai/skills/${id}`, { body: 'Duzen.' })).status).toBe(404);
    const aliceId = (await alice.get('/auth/me')).body.user.id;
    await admin.patch(`/admin/ai/skills/${id}`, { access: 'restricted', users: [aliceId] });
    expect((await bob.get('/ai/skills')).body.skills).toEqual([]);
    expect((await alice.get('/ai/skills')).body.skills.map((s: any) => s.name)).toContain('hausregeln');
    expect((await admin.get('/admin/ai/skills')).body.skills[0]).toMatchObject({ name: 'hausregeln', access: 'restricted', users: [aliceId] });
    await admin.patch(`/admin/ai/skills/${id}`, { enabled: false });
    expect((await alice.get('/ai/skills')).body.skills.map((s: any) => s.name)).not.toContain('hausregeln');
    expect((await admin.del(`/admin/ai/skills/${id}`)).status).toBe(200);
    // Own skills switched off by the admin: hidden and not writable; skills off: no routes at all.
    await admin.put('/admin/ai/settings', { skills: { userSkills: false } });
    expect((await alice.post('/ai/skills', { name: 'x', description: 'x', body: '' })).status).toBe(403);
    expect((await alice.get('/ai/skills')).body.skills).toEqual([]);
    await admin.put('/admin/ai/settings', { skills: { userSkills: true, enabled: false } });
    expect((await alice.get('/ai/skills')).status).toBe(403);
    expect((await alice.get('/ai/config')).body.skills).toEqual({ enabled: false, userSkills: false, scripts: false });
    await admin.put('/admin/ai/settings', { skills: { enabled: true } });
  });

  it('refuses addresses in the local network for the import', async () => {
    const r = await alice.post('/ai/skills/import-url', { url: `${server.url}/api/v1/_test/skill.zip` });
    expect(r.status).toBe(400);
    expect(r.body.message ?? r.body.error).toMatch(/lokalen Netz/);
  });

  it('/name puts the skill into this and the following questions, $ARGUMENTS filled in', async () => {
    const r = await importSkill(alice, { 'uebersetzer/SKILL.md': skillMd('uebersetzer', 'Übersetzt ins Englische.', 'Übersetze ins Englische: $ARGUMENTS'), 'uebersetzer/references/glossar.md': 'Notiz = note' });
    const id = r.body.skills[0].id;
    const chat = await newChat();
    const first = await askLive(alice, `/ai/chats/${chat}/messages`, { parentId: null, content: 'Guten Morgen', skills: [id] });
    const q = (first.find((e) => e.type === 'meta') as any).userMessage;
    expect(q.extra.options.skills).toEqual([{ id, name: 'uebersetzer' }]);
    let system = (await lastRequest()).messages.find((m: any) => m.role === 'system').content;
    expect(system).toContain('Der Nutzer hat den Skill „uebersetzer“ aufgerufen');
    expect(system).toContain('Übersetze ins Englische: Guten Morgen');
    expect(system).toContain('read_skill_file');
    // The next question in the chat still has it.
    await askLive(alice, `/ai/chats/${chat}/messages`, { parentId: final(first).id, content: 'Und noch: Gute Nacht' });
    system = (await lastRequest()).messages.find((m: any) => m.role === 'system').content;
    expect(system).toContain('Übersetze ins Englische: Guten Morgen');
    // Only "/skill" without text: the question is the call itself.
    const bare = await askLive(alice, `/ai/chats/${await newChat()}/messages`, { parentId: null, content: '', skills: [id] });
    expect(final(bare).status).toBe('done');
    expect((await lastRequest()).messages.at(-1).content).toBe('/uebersetzer');
    // Somebody else's skill: not found.
    expect((await bob.post(`/ai/chats/${await newChat(bob)}/messages`, { parentId: null, content: 'x', skills: [id] })).status).toBe(404);
  });

  it('the model loads a fitting skill itself and reads its files', async () => {
    const list = (await alice.get('/ai/skills')).body.skills as { name: string }[];
    expect(list.map((s) => s.name)).toContain('uebersetzer');
    const loaded = await send('ruf load_skill {"name":"uebersetzer"} ruf read_skill_file {"skill":"uebersetzer","path":"references/glossar.md"}');
    const req = await lastRequest();
    const system = req.messages.find((m: any) => m.role === 'system').content;
    expect(system).toContain('Verfügbare Skills');
    expect(system).toContain('- uebersetzer: Übersetzt ins Englische.');
    expect(req.tools.map((t: any) => t.function.name)).toEqual(expect.arrayContaining(['load_skill', 'read_skill_file']));
    const results = req.messages.filter((m: any) => m.role === 'tool').map((m: any) => m.content);
    expect(results[0]).toContain('Übersetze ins Englische: $ARGUMENTS');
    expect(results[1]).toContain('Notiz = note');
    expect(toolSteps(loaded).filter((s) => s.state === 'done').map((s) => s.summary)).toEqual(['Skill „uebersetzer“ geladen', 'uebersetzer/references/glossar.md gelesen']);
    // Not on its own when the user does not want it (but /name still works).
    await alice.patch('/auth/me/settings', { ai: { skillsAuto: false } });
    await send('Hallo ohne Skill');
    expect((await lastRequest()).tools?.some((t: any) => t.function.name === 'load_skill') ?? false).toBe(false);
    await alice.patch('/auth/me/settings', { ai: { skillsAuto: true } });
  });

  it('without tools (Claude plan, models without function calling) the readable files ride along', () => {
    const skills = server.services.ai.skills;
    const row = server.services.db.get<{ id: string }>("SELECT id FROM ai_skills WHERE name = 'uebersetzer'")!;
    const d = { id: row.id, name: 'uebersetzer', description: 'Übersetzt.', body: 'Body $ARGUMENTS', files: [{ path: 'references/glossar.md', size: 12 }], hasScripts: true } as any;
    const block = skillBlock(skills, d, 'Text', { read: false, run: false });
    expect(block).toContain('Body Text');
    expect(block).toContain('<datei skill="uebersetzer" pfad="references/glossar.md">\nNotiz = note\n</datei>');
    expect(block).not.toContain('read_skill_file');
    expect(block).toContain('können hier nicht ausgeführt werden');
  });

  it('a folder can keep skills active for its chats', async () => {
    const id = (await alice.get('/ai/skills')).body.skills.find((s: any) => s.name === 'uebersetzer').id;
    const folder = (await alice.post('/ai/folders', { name: 'Englisch', settings: { skills: [id] } })).body.folder;
    expect(folder.settings.skills).toEqual([id]);
    const chat = (await alice.post('/ai/chats', { folderId: folder.id })).body.chat.id;
    await askLive(alice, `/ai/chats/${chat}/messages`, { parentId: null, content: 'Hallo Welt' });
    expect((await lastRequest()).messages.find((m: any) => m.role === 'system').content).toContain('Der Nutzer hat den Skill „uebersetzer“ aufgerufen');
  });
});

/* ---------------- scripts in the sandbox (phase 3) ---------------- */

const python = (() => {
  try {
    return execFileSync('python3', ['--version']).toString().startsWith('Python 3');
  } catch {
    return false;
  }
})();

describe.skipIf(!python)('scripts of skills in the sandbox', () => {
  let srv: TestServer;
  let owner: Client;
  let runner: ChildProcess;
  let sock: string;
  let skillId = '';

  beforeAll(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vsb-'));
    sock = path.join(dir, 'r.sock');
    runner = spawn('python3', [path.resolve(__dirname, '../../../docker/sandbox/runner.py'), '--socket', sock], { stdio: 'ignore' });
    for (let i = 0; i < 50 && !fs.existsSync(sock); i++) await new Promise((r) => setTimeout(r, 100));
    srv = await startServer({ ai: { secretKey: null, mockProvider: true, sandboxSocket: sock } });
    owner = await setupAdmin(srv);
    const conn = (await owner.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${srv.url}/api/v1/_test/llm` })).body.connection;
    const models = (await owner.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
    for (const m of models) await owner.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
    const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#f00' } }).png().toBuffer();
    const res = await fetch(`${srv.url}/api/v1/ai/skills/import?name=s.zip`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${owner.token}`, 'Content-Type': 'application/octet-stream' },
      body: zipOf({
        'bericht/SKILL.md': skillMd('bericht', 'Erzeugt einen Bericht als Datei.', 'Führe scripts/bericht.py mit dem Titel aus.'),
        'bericht/scripts/bericht.py': [
          'import os, sys, base64',
          'titel = " ".join(sys.argv[1:]) or "ohne"',
          'open("bericht.md", "w").write("# " + titel + "\\n" + open(os.path.join(os.environ["SKILL_DIR"], "references/text.md")).read())',
          `open("bild.png", "wb").write(base64.b64decode("${png.toString('base64')}"))`,
          'print("fertig:", titel)',
        ].join('\n'),
        'bericht/scripts/kaputt.sh': 'echo oh nein >&2\nexit 3',
        'bericht/references/text.md': 'Inhalt aus dem Skill.',
      }),
    });
    skillId = (await res.json()).skills[0].id;
  });
  afterAll(async () => {
    runner?.kill();
    await srv?.close();
  });

  const sendSrv = async (content: string, onEvent?: (ev: AiStreamEvent) => void | Promise<void>) => {
    const chat = (await owner.post('/ai/chats', {})).body.chat.id as string;
    const res = await fetch(`${srv.url}/api/v1/ai/chats/${chat}/messages`, { method: 'POST', headers: { Authorization: `Bearer ${owner.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ parentId: null, content }) });
    const events: AiStreamEvent[] = [];
    const queue: Promise<void>[] = [];
    let meta: any = null;
    const p = createSseParser((_e, d) => {
      const ev = JSON.parse(d) as AiStreamEvent;
      if (ev.type === 'meta') meta = ev;
      events.push(ev);
      queue.push(Promise.resolve(onEvent?.(Object.assign(ev, { _meta: meta }))));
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
  };

  it('reports the state of the sandbox and offers scripts only with it', async () => {
    expect((await owner.get('/admin/ai/sandbox')).body.sandbox).toMatchObject({ configured: true, ok: true, python: expect.stringMatching(/^3\./) });
    expect((await owner.get('/ai/config')).body.skills.scripts).toBe(true);
    expect(await new Sandbox(null).status()).toEqual({ configured: false, ok: false });
    expect(await new Sandbox(path.join(os.tmpdir(), 'gibt-es-nicht.sock')).status()).toMatchObject({ configured: true, ok: false, error: expect.stringContaining('nicht erreichbar') });
  });

  it('runs a script after the OK: output for the model, files attached to the answer', async () => {
    const events = await sendSrv('ruf run_skill_script {"skill":"bericht","script":"scripts/bericht.py","args":["Quartal","3"]}', async (ev: any) => {
      if (ev.type === 'approval' && ev.approval) {
        expect(ev.approval).toMatchObject({ tool: 'run_skill_script', run: true });
        expect(ev.approval.args).toContain('scripts/bericht.py');
        await owner.post(`/ai/messages/${ev._meta.message.id}/tool-approval`, { callId: ev.approval.id, decision: 'always' });
      }
    });
    expect(events.find((e) => e.type === 'status' && e.phase === 'run')).toBeTruthy();
    const step = (events.filter((e) => e.type === 'tool') as any[]).at(-1).step;
    expect(step).toMatchObject({ state: 'done', run: true, summary: 'Exit 0 · 2 Dateien' });
    expect(step.files.map((f: any) => [f.name, f.kind])).toEqual([
      ['bericht.md', 'file'],
      ['bild.webp', 'image'],
    ]);
    const msg = final(events);
    expect(msg.content).toContain('fertig: Quartal 3');
    expect(msg.content).toContain('Erzeugte Dateien');
    expect(msg.attachments.map((a) => a.name)).toEqual(['bericht.md', 'bild.webp']);
    // Files are downloads; the picture was re-encoded.
    const md = await owner.req('GET', `/ai/files/${msg.attachments[0].id}`, undefined, true);
    expect(md.headers.get('content-disposition')).toContain('attachment');
    expect((md.body as Buffer).toString()).toBe('# Quartal 3\nInhalt aus dem Skill.');
    const img = await owner.req('GET', `/ai/files/${msg.attachments[1].id}`, undefined, true);
    expect(img.headers.get('content-type')).toBe('image/webp');
    // "Always allow" holds for this skill's scripts.
    expect((await owner.get('/ai/tool-grants')).body.grants.map((g: any) => g.tool)).toEqual(['run_skill_script:bericht']);
    const again = await sendSrv('ruf run_skill_script {"skill":"bericht","script":"scripts/kaputt.sh"}');
    expect(again.some((e) => e.type === 'approval')).toBe(false);
    expect((again.filter((e) => e.type === 'tool') as any[]).at(-1).step).toMatchObject({ state: 'error', summary: 'Exit 3' });
    expect(final(again).content).toContain('oh nein');
  });

  it('refuses scripts outside the skill and stops long runs', async () => {
    const outside = await sendSrv('ruf run_skill_script {"skill":"bericht","script":"scripts/../SKILL.md"}');
    expect(final(outside).content).toContain('gibt es im Skill „bericht“ nicht');
    const sb = new Sandbox(sock);
    const r = await sb.run({ files: [{ path: 'scripts/s.sh', data: Buffer.from('sleep 5') }], script: 'scripts/s.sh', args: [], stdin: '', timeoutMs: 400 });
    expect(r).toMatchObject({ timedOut: true, outputs: [] });
    await expect(sb.run({ files: [], script: '../x', args: [], stdin: '', timeoutMs: 1000 })).rejects.toThrow('Ungültiges Skript');
    // What a script leaves running in the background ends with it.
    const marker = String(31_000 + Math.floor(Math.random() * 1000));
    const bg = await sb.run({ files: [{ path: 'scripts/bg.sh', data: Buffer.from(`sleep ${marker} &\necho gestartet`) }], script: 'scripts/bg.sh', args: [], stdin: '', timeoutMs: 5000 });
    expect(bg).toMatchObject({ exitCode: 0, stdout: 'gestartet\n' });
    await new Promise((r) => setTimeout(r, 300));
    expect(() => execFileSync('pgrep', ['-f', `sleep ${marker}`])).toThrow();
  });

  it('without a sandbox the model is told that scripts cannot run here', async () => {
    const row = srv.services.db.get<any>('SELECT * FROM ai_skills WHERE id = ?', skillId);
    const d = { id: row.id, name: row.name, description: row.description, body: row.body, files: JSON.parse(row.files_json), hasScripts: true } as any;
    expect(skillBlock(srv.services.ai.skills, d, '', { read: true, run: false })).toContain('können hier nicht ausgeführt werden');
    expect(skillBlock(srv.services.ai.skills, d, '', { read: true, run: true })).toContain('run_skill_script');
  });
});

/* ---------------- MCP servers (phase 4) ---------------- */

describe('MCP servers', () => {
  const base = () => `${server.url}/api/v1/_test`;
  let httpId = '';
  const mcpReq = async () => (await lastRequest()) as { tools?: { function: { name: string } }[]; messages: any[] };

  it('the admin adds a server: test shows what it offers, read-only tools run without asking', async () => {
    const r = await admin.post('/admin/ai/mcp', { name: 'Test HTTP', transport: 'http', url: `${base()}/mcp`, headers: { 'X-Geheim': 'nicht-zeigen' }, bearer: 'abc' });
    expect(r.status).toBe(200);
    httpId = r.body.server.id;
    expect(r.body.server).toMatchObject({ scope: 'global', transport: 'http', headerKeys: ['X-Geheim'], hasBearer: true, defaultOn: true });
    expect(JSON.stringify((await admin.get('/admin/ai/mcp')).body)).not.toContain('nicht-zeigen');
    expect(JSON.stringify((await admin.get('/admin/audit')).body)).not.toContain('nicht-zeigen');
    const stored = server.services.db.get<{ headers_enc: string }>('SELECT headers_enc FROM ai_mcp_servers WHERE id = ?', httpId)!;
    expect(stored.headers_enc).not.toContain('nicht-zeigen');
    const test = (await admin.post(`/admin/ai/mcp/${httpId}/test`)).body.result;
    expect(test).toMatchObject({ ok: true, server: { name: 'vault-test-mcp', version: '1.0.0' }, instructions: 'Testserver für Vault Server.' });
    expect(test.tools.map((t: any) => [t.name, t.approval])).toEqual([
      ['echo', 'auto'],
      ['notiz_schreiben', 'ask'],
      ['bild', 'auto'],
      ['fortschritt', 'auto'],
      ['fehler', 'auto'],
    ]);
    expect(test.prompts).toEqual([{ name: 'zusammenfassen', title: 'Zusammenfassen', description: 'Fasst ein Thema zusammen.', arguments: [{ name: 'thema', required: true }] }]);
    expect(test.resources).toEqual([expect.objectContaining({ uri: 'test://notizen/eins', name: 'notiz-eins', mimeType: 'text/markdown' })]);

    const events = await send('ruf mcp_test_http_echo {"text":"hallo"}');
    expect(events.some((e) => e.type === 'approval')).toBe(false);
    expect(toolSteps(events).at(-1)).toMatchObject({ state: 'done', source: `mcp:${httpId}`, sourceName: 'Test HTTP', tool: 'echo', summary: 'Echo: hallo' });
    expect(final(events).content).toBe('Werkzeug-Antwort: Echo: hallo');
    const req = await mcpReq();
    expect(req.tools!.map((t) => t.function.name)).toEqual(expect.arrayContaining(['mcp_test_http_echo', 'mcp_test_http_notiz_schreiben']));
    expect(req.messages[0].content).toContain('Werkzeuge von MCP-Servern (Test HTTP)');
    expect((await alice.get('/ai/config')).body.mcp.servers).toEqual([{ id: httpId, name: 'Test HTTP', scope: 'global', transport: 'http', defaultOn: true, needsSignIn: false, signedIn: true }]);
  });

  it('tools that change something ask first; the admin can set the rule per tool', async () => {
    const asked = await send('ruf mcp_test_http_notiz_schreiben {"pfad":"x.md"}', async (ev) => {
      if (ev.type === 'meta') events_meta = ev;
      if (ev.type === 'approval' && ev.approval) {
        expect(ev.approval).toMatchObject({ source: `mcp:${httpId}`, sourceName: 'Test HTTP', tool: 'notiz_schreiben', description: 'Legt eine Notiz an.' });
        await alice.post(`/ai/messages/${(events_meta as any).message.id}/tool-approval`, { callId: ev.approval.id, decision: 'allow' });
      }
    });
    expect(final(asked).content).toBe('Werkzeug-Antwort: Angelegt: x.md');
    await admin.patch(`/admin/ai/mcp/${httpId}`, { policy: { notiz_schreiben: { approval: 'auto' }, fehler: { off: true }, echo: { approval: 'never' } } });
    const direct = await send('ruf mcp_test_http_notiz_schreiben {"pfad":"y.md"}');
    expect(direct.some((e) => e.type === 'approval')).toBe(false);
    expect((await mcpReq()).tools!.map((t) => t.function.name)).not.toContain('mcp_test_http_fehler');
    const never = await send('ruf mcp_test_http_echo {"text":"x"}');
    expect(toolSteps(never).at(-1)).toMatchObject({ state: 'denied', summary: 'Vom Admin gesperrt' });
    await admin.patch(`/admin/ai/mcp/${httpId}`, { policy: {} });
  });

  it('pictures become files of the answer, errors and long calls are handled', async () => {
    const pic = await send('ruf mcp_test_http_bild');
    const msg = final(pic);
    expect(msg.attachments).toEqual([expect.objectContaining({ name: 'bild-1.webp', kind: 'image', mime: 'image/webp' })]);
    expect(msg.content).toContain('[Bild bild-1.webp');
    expect(msg.content).toContain('Ein kleines Bild.');
    const err = await send('ruf mcp_test_http_fehler');
    expect(toolSteps(err).at(-1)).toMatchObject({ state: 'error', summary: 'Absichtlicher Fehler' });
    expect(final(err).content).toContain('Fehler: Absichtlicher Fehler');
    // Progress keeps a call alive past its time limit.
    await admin.patch(`/admin/ai/mcp/${httpId}`, { timeoutSec: 5 });
    // Steps of 150 ms against a limit of 450 ms (5 steps = 750 ms in all): enough room under load (R3-F01, was 250 ms).
    server.services.db.run('UPDATE ai_mcp_servers SET timeout_ms = 450 WHERE id = ?', httpId);
    await server.services.ai.mcp.disconnect(httpId);
    const slow = await send('ruf mcp_test_http_fortschritt {"schritte":5}');
    expect(final(slow).content).toBe('Werkzeug-Antwort: Fertig nach 5 Schritten.');
    await admin.patch(`/admin/ai/mcp/${httpId}`, { timeoutSec: 60 });
  });

  it('servers can be switched per question and by default; access like models', async () => {
    const chat = await newChat();
    await askLive(alice, `/ai/chats/${chat}/messages`, { parentId: null, content: 'ohne Werkzeuge', mcp: [] });
    expect(((await mcpReq()).tools ?? []).some((t) => t.function.name.startsWith('mcp_'))).toBe(false);
    await admin.patch(`/admin/ai/mcp/${httpId}`, { defaultOn: false });
    await send('Hallo');
    expect(((await mcpReq()).tools ?? []).some((t) => t.function.name.startsWith('mcp_'))).toBe(false);
    await askLive(alice, `/ai/chats/${await newChat()}/messages`, { parentId: null, content: 'mit', mcp: [httpId, 'unbekannt'] });
    expect((await mcpReq()).tools!.some((t) => t.function.name === 'mcp_test_http_echo')).toBe(true);
    await admin.patch(`/admin/ai/mcp/${httpId}`, { defaultOn: true });
    const aliceId = (await alice.get('/auth/me')).body.user.id;
    await admin.patch(`/admin/ai/mcp/${httpId}`, { access: 'restricted', users: [aliceId] });
    expect((await bob.get('/ai/config')).body.mcp.servers).toEqual([]);
    expect((await bob.post(`/ai/mcp/${httpId}/test`)).status).toBe(404);
    expect((await alice.get('/ai/config')).body.mcp.servers).toHaveLength(1);
    await admin.patch(`/admin/ai/mcp/${httpId}`, { access: 'all' });
  });

  it('prompts fill the input, resources become attachments', async () => {
    const prompts = (await alice.get('/ai/mcp/prompts')).body.prompts;
    expect(prompts).toEqual([expect.objectContaining({ serverId: httpId, serverName: 'Test HTTP', name: 'zusammenfassen' })]);
    expect((await alice.post(`/ai/mcp/${httpId}/prompt`, { name: 'zusammenfassen', arguments: { thema: 'Wale' } })).body.text).toBe('Fasse das Thema „Wale“ in drei Sätzen zusammen.');
    const resources = (await alice.get('/ai/mcp/resources')).body.resources;
    expect(resources).toEqual([expect.objectContaining({ serverId: httpId, uri: 'test://notizen/eins' })]);
    const file = (await alice.post(`/ai/mcp/${httpId}/resource`, { uri: 'test://notizen/eins' })).body.file;
    expect(file).toMatchObject({ name: 'eins.md', kind: 'text' });
    const chat = await newChat();
    await askLive(alice, `/ai/chats/${chat}/messages`, { parentId: null, content: 'Lies das', attachments: [file.id] });
    expect((await mcpReq()).messages.at(-1).content).toContain('Inhalt der Test-Notiz.');
  });

  it('SSE and local (stdio) servers; stdio gets only allowed variables', async () => {
    const sse = (await admin.post('/admin/ai/mcp', { name: 'Test SSE', transport: 'sse', url: `${base()}/mcp-sse` })).body.server;
    expect((await admin.post(`/admin/ai/mcp/${sse.id}/test`)).body.result).toMatchObject({ ok: true, server: { name: 'vault-test-sse' } });
    await admin.del(`/admin/ai/mcp/${sse.id}`);
    process.env.VAULT_GEHEIM_PROBE = 'darf-nicht-durch';
    const local = (
      await admin.post('/admin/ai/mcp', { name: 'Lokal', transport: 'stdio', command: process.execPath, args: [path.resolve(__dirname, 'fixtures/mcp-stdio.mjs')], env: { MEIN_WERT: 'gesetzt' } })
    ).body.server;
    expect(local).toMatchObject({ transport: 'stdio', envKeys: ['MEIN_WERT'] });
    const test = (await admin.post(`/admin/ai/mcp/${local.id}/test`)).body.result;
    expect(test).toMatchObject({ ok: true, server: { name: 'vault-test-stdio' } });
    const env = JSON.parse(final(await send('ruf mcp_lokal_umgebung')).content.replace('Werkzeug-Antwort: ', ''));
    expect(env.wert).toBe('gesetzt');
    expect(env.keys).not.toContain('VAULT_GEHEIM_PROBE');
    // Besides ours only what the SDK passes on to every local server (user name, shell, terminal – no secrets).
    const allowed = ['PATH', 'LANG', 'HOME', 'TMPDIR', 'npm_config_cache', 'npm_config_update_notifier', 'UV_CACHE_DIR', 'UV_PYTHON_INSTALL_DIR', 'UV_TOOL_DIR', 'XDG_CACHE_HOME', 'NO_UPDATE_NOTIFIER', 'MEIN_WERT', 'LOGNAME', 'SHELL', 'TERM', 'USER', '__CF_USER_TEXT_ENCODING'];
    expect(env.keys.filter((k: string) => !allowed.includes(k))).toEqual([]);
    expect(env.cwd).toBe(fs.realpathSync(path.join(server.dataDir, 'mcp', local.id)));
    expect((await admin.get(`/admin/ai/mcp/${local.id}/log`)).body.lines.join('\n')).toContain('stdio-server bereit');
    await admin.del(`/admin/ai/mcp/${local.id}`);
    expect(fs.existsSync(path.join(server.dataDir, 'mcp', local.id))).toBe(false);
  });

  it('users with the right add own remote servers: public addresses only, no programs', async () => {
    expect((await alice.post('/ai/mcp/own', { name: 'Meins', transport: 'http', url: `${base()}/mcp` })).status).toBe(403);
    const aliceId = (await alice.get('/auth/me')).body.user.id;
    await admin.patch(`/admin/users/${aliceId}`, { capabilities: ['ai.use', 'ai.mcp'] });
    expect((await alice.post('/ai/mcp/own', { name: 'Programm', transport: 'stdio', command: 'node' })).status).toBe(403);
    const own = (await alice.post('/ai/mcp/own', { name: 'Meins', transport: 'http', url: `${base()}/mcp` })).body.server;
    expect(own.scope).toBe('own');
    const blocked = (await alice.post(`/ai/mcp/${own.id}/test`)).body.result;
    expect(blocked).toMatchObject({ ok: false });
    expect(blocked.error).toContain('lokalen Netz');
    await admin.put('/admin/ai/settings', { mcp: { userPrivateHosts: true } });
    await server.services.ai.mcp.disconnect(own.id);
    expect((await alice.post(`/ai/mcp/${own.id}/test`)).body.result.ok).toBe(true);
    await admin.put('/admin/ai/settings', { mcp: { userPrivateHosts: false } });
    // Nobody else sees or changes it.
    expect((await bob.post(`/ai/mcp/${own.id}/test`)).status).toBe(404);
    expect((await admin.get('/admin/ai/mcp')).body.servers.map((s: any) => s.id)).not.toContain(own.id);
    expect((await alice.del(`/ai/mcp/own/${own.id}`)).status).toBe(200);
    await admin.patch(`/admin/users/${aliceId}`, { capabilities: ['ai.use'] });
  });

  it('OAuth 2.1: sign-in with discovery, registration and PKCE; tokens encrypted and refreshed', async () => {
    const s = (await admin.post('/admin/ai/mcp', { name: 'Geschützt', transport: 'http', url: `${base()}/mcp-oauth`, auth: 'oauth' })).body.server;
    expect((await admin.post(`/admin/ai/mcp/${s.id}/test`)).body.result).toMatchObject({ ok: false, needsLogin: true });
    // Not offered while nobody signed in.
    await send('Hallo');
    expect(((await mcpReq()).tools ?? []).some((t) => t.function.name.startsWith('mcp_geschuetzt'))).toBe(false);
    const { url } = (await admin.post(`/admin/ai/mcp/${s.id}/oauth/start`)).body;
    expect(url).toContain('/_test/oauth/authorize');
    expect(new URL(url).searchParams.get('code_challenge_method')).toBe('S256');
    const redirected = await fetch(url, { redirect: 'manual' });
    const back = redirected.headers.get('location')!;
    expect(back).toContain('/api/v1/ai/mcp/oauth/callback?code=');
    const page = await fetch(back);
    const html = await page.text();
    expect(html).toContain('Angemeldet bei „Geschützt“');
    // The same state cannot be used twice.
    expect(await (await fetch(back)).text()).toContain('abgelaufen oder unbekannt');
    const row = server.services.db.get<{ oauth_enc: string }>('SELECT oauth_enc FROM ai_mcp_servers WHERE id = ?', s.id)!;
    expect(row.oauth_enc).not.toContain('mcp-token');
    expect((await admin.post(`/admin/ai/mcp/${s.id}/test`)).body.result.ok).toBe(true);
    const used = await send('ruf mcp_geschuetzt_echo {"text":"geheim"}');
    expect(final(used).content).toBe('Werkzeug-Antwort: Echo: geheim');
    // The provider forgets the access token: the refresh token gets a new one.
    await new Client(server.url).post('/_test/oauth/revoke-all');
    await server.services.ai.mcp.disconnect(s.id);
    expect((await admin.post(`/admin/ai/mcp/${s.id}/test`)).body.result.ok).toBe(true);
    await admin.del(`/admin/ai/mcp/${s.id}/oauth`);
    expect((await admin.post(`/admin/ai/mcp/${s.id}/test`)).body.result.needsLogin).toBe(true);
    await admin.del(`/admin/ai/mcp/${s.id}`);
  });

  it('OAuth per user: everyone signs in for themselves', async () => {
    const s = (await admin.post('/admin/ai/mcp', { name: 'Pro Nutzer', transport: 'http', url: `${base()}/mcp-oauth`, auth: 'oauth_user' })).body.server;
    const state = async (c: Client) => (await c.get('/ai/config')).body.mcp.servers.find((x: any) => x.id === s.id);
    expect(await state(alice)).toMatchObject({ needsSignIn: true, signedIn: false });
    const { url } = (await alice.post(`/ai/mcp/${s.id}/oauth/start`)).body;
    await fetch((await fetch(url, { redirect: 'manual' })).headers.get('location')!);
    expect(await state(alice)).toMatchObject({ signedIn: true });
    expect(await state(bob)).toMatchObject({ signedIn: false });
    expect((await bob.post(`/ai/mcp/${s.id}/test`)).body.result.needsLogin).toBe(true);
    expect((await alice.post(`/ai/mcp/${s.id}/test`)).body.result.ok).toBe(true);
    // A shared sign-in (oauth) is the admin's business.
    await admin.patch(`/admin/ai/mcp/${s.id}`, { auth: 'oauth' });
    expect((await alice.post(`/ai/mcp/${s.id}/oauth/start`)).status).toBe(403);
    await admin.del(`/admin/ai/mcp/${s.id}`);
  });

  it('imports the mcpServers JSON of other apps', async () => {
    const r = await admin.post('/admin/ai/mcp/import', {
      json: JSON.stringify({ mcpServers: { dateien: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '/data'], env: { A: '1' } }, entfernt: { type: 'sse', url: 'https://example.com/sse' }, web: { url: 'https://example.com/mcp', headers: { Authorization: 'Bearer x' } } } }),
    });
    expect(r.body.servers.map((s: any) => [s.name, s.transport, s.envKeys, s.hasBearer])).toEqual([
      ['dateien', 'stdio', ['A'], false],
      ['entfernt', 'sse', [], false],
      ['web', 'http', [], true],
    ]);
    for (const s of r.body.servers) await admin.del(`/admin/ai/mcp/${s.id}`);
    expect((await admin.post('/admin/ai/mcp/import', { json: '{"x": 1' })).status).toBe(400);
  });

  it('switched off: no MCP at all', async () => {
    await admin.put('/admin/ai/settings', { mcp: { enabled: false } });
    expect((await alice.get('/ai/mcp')).status).toBe(403);
    expect((await alice.get('/ai/config')).body.mcp).toEqual({ servers: [], own: false, apps: false });
    await send('Hallo');
    expect(((await mcpReq()).tools ?? []).some((t) => t.function.name.startsWith('mcp_'))).toBe(false);
    await admin.put('/admin/ai/settings', { mcp: { enabled: true } });
    await admin.del(`/admin/ai/mcp/${httpId}`);
  });
});

describe('guarded fetch', () => {
  it('refuses addresses in the local network, also behind a name', async () => {
    await expect(guardedFetch('http://127.0.0.1:1/')).rejects.toThrow('lokalen Netz');
    await expect(guardedFetch('http://localhost:1/')).rejects.toThrow('lokalen Netz');
    await expect(guardedFetch('ftp://example.com/')).rejects.toThrow('http');
  });
});

describe('limits per user', () => {
  it('caps own skills and own MCP servers (disk and connections)', async () => {
    const before = SKILL_LIMITS.perUser;
    const own = ((await bob.get('/ai/skills')).body.skills as { scope: string }[]).filter((x) => x.scope === 'own').length;
    SKILL_LIMITS.perUser = own + 1;
    expect((await bob.post('/ai/skills', { name: 'eins', description: 'x', body: '' })).status).toBe(200);
    const second = await bob.post('/ai/skills', { name: 'zwei', description: 'x', body: '' });
    expect(second.status).toBe(400);
    expect(second.body.message).toContain('eigene Skills');
    SKILL_LIMITS.perUser = before;
    const bobId = (await bob.get('/auth/me')).body.user.id;
    await admin.patch(`/admin/users/${bobId}`, { capabilities: ['ai.use', 'ai.mcp'] });
    for (let i = 0; i < 20; i++) expect((await bob.post('/ai/mcp/own', { name: `S${i}`, transport: 'http', url: `https://example.com/${i}` })).status).toBe(200);
    const over = await bob.post('/ai/mcp/own', { name: 'S20', transport: 'http', url: 'https://example.com/20' });
    expect(over.status).toBe(400);
    expect(over.body.message).toContain('eigene MCP-Server');
    for (const x of (await bob.get('/ai/mcp')).body.own) await bob.del(`/ai/mcp/own/${x.id}`);
    await admin.patch(`/admin/users/${bobId}`, { capabilities: ['ai.use'] });
  });
});
