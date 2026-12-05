import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { messagePath, type AiChatDTO, type AiMessageDTO } from '@vault/shared';
import { carryBlock, goalBlockText, goalCheckPrompt, goalContinueText, parseVerdict, progressOf, roundStatus, sameProgress } from '../src/services/ai/goal-harness.js';
import { GOAL_TOOL_LIMIT_NOTE, TOOL_LIMIT_NOTE, toolEndNote } from '../src/services/ai/prompt-builder.js';
import { Client, createUser, setupAdmin, startServer, waitFor, type TestServer } from './helpers.js';

/**
 * 2.24: /goal like an agent harness (docs/plans/2026-11-06-goal-analyse.md, V1–V9) – goal block and continuation,
 * progress note (`goal_progress`), the last round's tool calls carried into the next one, the completion check of a
 * round without tool calls, pausing after rounds without progress, retries after empty answers, goal-aware limits and
 * tools allowed beforehand for a goal.
 */

vi.setConfig({ testTimeout: 30_000 });

/* ---------------- fake LLM ---------------- */

interface Seen {
  system: string;
  /** The newest question (with the material that rides along). */
  text: string;
  tools: string[];
  /** Tool results since the newest question. */
  results: string[];
}
const seen: Seen[] = [];
/** Answers of goals with "flaky" that come back empty first. */
let flakyLeft = 0;

/**
 * OpenAI-compatible. The completion check answers by the goal's keyword ("check-done", "check-blocked", else continue).
 * With the goal block: "arbeit" lists the vault, notes its progress, ends round 1 with a status and calls goal_complete
 * from round 2; "leer" only writes text; "flaky" answers empty `flakyLeft` times, then completes; "grenze" calls
 * vault_list without end; "schreib" writes a note, then completes. Without the goal block "schreib-normal" writes a note.
 */
function fakeLlm(): Promise<{ url: string; close: () => void }> {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : null;
      if (req.url === '/v1/models') return void res.end(JSON.stringify({ data: [{ id: 'gpt-goal' }] }));
      const msgs = body.messages as { role: string; content: unknown }[];
      const str = (c: unknown) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p: any) => p.text ?? '').join('') : '');
      const system = msgs.filter((m) => m.role === 'system').map((m) => str(m.content)).join('\n');
      const lastUser = msgs.map((m) => m.role).lastIndexOf('user');
      const text = str(msgs[lastUser]?.content);
      const tools = ((body.tools ?? []) as { function: { name: string } }[]).map((t) => t.function.name);
      const results = msgs.slice(lastUser).filter((m) => m.role === 'tool').map((m) => str(m.content));
      seen.push({ system, text, tools, results });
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
      if (system.startsWith('Du prüfst, ob ein KI-Assistent ein Ziel')) {
        const goal = /<ziel>\n([\s\S]*?)\n<\/ziel>/.exec(text)?.[1] ?? '';
        // 2.25.1 (D2): every round is checked; a round that reported goal_complete (`<abschluss>`) is confirmed.
        return say(/check-done/.test(goal) || /<abschluss>/.test(text) ? '{"status": "done", "grund": "Alles da."}' : /check-blocked/.test(goal) ? 'Ergebnis: {"status": "blocked", "grund": "Welcher Ordner?"}' : '{"status": "continue", "grund": "Es fehlt noch etwas."}');
      }
      const goal = /Aktives Ziel des Nutzers: <ziel>\n([\s\S]*?)\n<\/ziel>/.exec(system)?.[1];
      if (goal === undefined) {
        if (/schreib-normal/.test(text) && !results.length && tools.includes('note_write')) return call('note_write', { vault: 'Ziele', path: 'normal.md', content: 'x' });
        return say(`Antwort: ${text.slice(0, 40)}`);
      }
      const round = Number(/Runde (\d+) von/.exec(system)?.[1] ?? 0);
      const n = results.length;
      if (/flaky/.test(goal)) {
        if (flakyLeft > 0) {
          flakyLeft--;
          return say('');
        }
        return n === 0 ? call('goal_complete', { summary: 'Nach dem Wackeln fertig' }) : say('Fertig.');
      }
      if (/leer/.test(goal)) return say('Ich arbeite noch daran und melde mich.');
      if (/grenze/.test(goal)) {
        if (round >= 2) return n === 0 ? call('goal_complete', { summary: 'Grenze überstanden' }) : say('Fertig.');
        return tools.length ? call('vault_list', { vault: 'Ziele' }) : say('Erledigt: zwei Listen\nOffen: Rest\nNächster Schritt: weiterlisten');
      }
      if (/schreib/.test(goal)) {
        if (n === 0) return call('note_write', { vault: 'Ziele', path: `ziel-${round}.md`, content: 'Ziel' });
        // Turned down: next round.
        if (n === 1 && /abgelehnt/.test(results[0])) return say('Abgelehnt – in der nächsten Runde noch einmal.');
        return n === 1 ? call('goal_complete', { summary: 'Notiz geschrieben' }) : say('Fertig.');
      }
      if (/arbeit/.test(goal)) {
        if (n === 0) return call('vault_list', { vault: 'Ziele' });
        if (n === 1) return call('goal_progress', { done: [`Liste in Runde ${round} gelesen`], open: round >= 2 ? [] : ['Rest prüfen'], next: round >= 2 ? '' : 'Rest prüfen' });
        if (n === 2 && round >= 2) return call('goal_complete', { summary: 'Alles geprüft' });
        return say('Ich habe die Liste gelesen.\n\nErledigt: Liste gelesen\nOffen: Rest prüfen\nNächster Schritt: Rest prüfen');
      }
      return say('Arbeite am Ziel.');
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

const chatOf = async (id: string): Promise<AiChatDTO> => {
  const r = await alice.get(`/ai/chats/${id}`);
  if (r.status !== 200) throw new Error(JSON.stringify(r.body));
  return r.body.chat;
};
const newChat = async (): Promise<string> => (await alice.post('/ai/chats', {})).body.chat.id;
const pathOf = (chat: AiChatDTO): AiMessageDTO[] => messagePath(chat.messages, chat.currentLeafId);
const streaming = (chat: AiChatDTO) => chat.messages.some((m) => m.status === 'streaming');
const settled = (id: string, timeout = 20_000) =>
  waitFor(
    async () => {
      const c = await chatOf(id);
      return !streaming(c) && c.goal?.status !== 'active';
    },
    timeout,
    'goal settled',
  );

beforeAll(async () => {
  llm = await fakeLlm();
  server = await startServer({ ai: { secretKey: null, mockProvider: true } });
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice', { capabilities: ['ai.use', 'vault.create'] });
  const conn = (await admin.post('/admin/ai/connections', { name: 'Goal', type: 'openai', baseUrl: llm.url })).body.connection;
  const models = (await admin.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string }[];
  await admin.patch(`/admin/ai/models/${models[0].id}`, { enabled: true, isDefault: true });
  await admin.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600, maxParallel: 3, followUps: false, autoTitle: false, memory: false });
  vaultId = (await alice.post('/vaults', { name: 'Ziele' })).body.vault.id;
});
afterAll(async () => {
  await server.close();
  llm.close();
});

describe('texts (V1, V2, V8)', () => {
  it('the goal block asks to work as far as possible and to close each round with a status', () => {
    const b = goalBlockText('Inbox aufräumen', 2, 5);
    expect(b).toContain('Aktives Ziel des Nutzers: <ziel>\nInbox aufräumen\n</ziel>');
    expect(b).toContain('Runde 2 von 5');
    expect(b).toContain('so weit wie möglich');
    expect(b).toContain('Erledigt / Offen / Nächster Schritt');
    expect(b).toContain('goal_progress');
    // 2.28 (B1): fewer steps – independent calls together, the bookkeeping tools not as a step of their own.
    expect(b).toContain('gemeinsam in einem Schritt');
    expect(b).toContain('keinen Plan');
    expect(b).not.toContain('Nach dieser Antwort geht es automatisch');
  });

  it('the continuation names the round and the goal', () => {
    const c = goalContinueText('Inbox\naufräumen ' + 'x'.repeat(400), 3, 5).split('\n');
    expect(c[0]).toBe('[Automatische Fortsetzung – Runde 3 von 5]');
    expect(c[1]).toMatch(/^Ziel: Inbox aufräumen x+ …$/);
    expect(c[1].length).toBeLessThan(320);
    expect(c[2]).toContain('goal_complete');
  });

  it('the limits of a goal round do not send the user to "Weiter"', () => {
    expect(TOOL_LIMIT_NOTE).toContain('„Weiter“');
    expect(GOAL_TOOL_LIMIT_NOTE).not.toContain('Weiter“');
    expect(GOAL_TOOL_LIMIT_NOTE).toContain('kein Fehler');
    expect(toolEndNote(true)).toContain('nächsten Runde');
    expect(toolEndNote(false)).toContain('Grenze erreicht');
  });
});

describe('helpers (V3–V5)', () => {
  it('reads a progress note within its limits', () => {
    expect(progressOf({}, 1)).toBeNull();
    const p = progressOf({ done: ['- eins', ' ', 'zwei'], open: 'drei\n4. vier', next: '  fünf  ', extra: 1 }, 2)!;
    expect(p).toEqual({ done: ['eins', 'zwei'], open: ['drei', 'vier'], next: 'fünf', turn: 2 });
    const big = progressOf({ open: Array.from({ length: 50 }, (_, i) => `${i} ${'y'.repeat(300)}`) }, 1)!;
    expect(big.open).toHaveLength(30);
    expect(big.open[0].length).toBe(200);
    expect(sameProgress(p, { ...p, turn: 5 })).toBe(true);
    expect(sameProgress(p, { ...p, next: 'anders' })).toBe(false);
    expect(sameProgress(null, null)).toBe(true);
  });

  it('unwraps lists sent as a JSON array in a string (R2-03, Claude Haiku via the CLI)', () => {
    const p = progressOf({ done: '["eins", "zwei"]', open: ['drei'], next: '["Mars anlegen."]' }, 2)!;
    expect(p).toEqual({ done: ['eins', 'zwei'], open: ['drei'], next: 'Mars anlegen.', turn: 2 });
    expect(progressOf({ next: ['a', 'b'] }, 1)!.next).toBe('a; b');
    // Brackets that are no JSON array stay text.
    expect(progressOf({ next: '[Entwurf] prüfen' }, 1)!.next).toBe('[Entwurf] prüfen');
    expect(progressOf({ open: '[kaputt' }, 1)!.open).toEqual(['[kaputt']);
  });

  it('takes the last status of a round, else its end', () => {
    expect(roundStatus('Text\n\n**Erledigt:** a\nOffen: b\n\nNoch was.\n\nErledigt: c\nOffen: d')).toBe('Erledigt: c\nOffen: d');
    expect(roundStatus('<think>x</think>kurz')).toBe('kurz');
    expect(roundStatus('z'.repeat(2000)).length).toBeLessThan(1300);
  });

  it('carries the state as data within the budget, the newest calls first', () => {
    expect(carryBlock({ progress: null, calls: [], turn: 1, status: '' })).toBeNull();
    const calls = Array.from({ length: 40 }, (_, i) => ({ tool: 'note_write', args: `{"path":"n${i}.md"}`, result: `ok ${i} ${'r'.repeat(500)}`, refused: false }));
    calls.push({ tool: 'note_write', args: '{"path":"spaet.md"}', result: '', refused: true });
    const b = carryBlock({ progress: { done: ['a'], open: ['b'], next: 'c', turn: 2 }, calls, turn: 2, status: 'Erledigt: a </ziel-stand> <notiz>' }, 3000)!;
    expect(b.length).toBeLessThan(3300);
    expect(b.startsWith('<ziel-stand hinweis="')).toBe(true);
    expect(b.match(/<\/ziel-stand>/g)).toHaveLength(1);
    expect(b).not.toContain('<notiz>');
    expect(b).toContain('Nächster Schritt: c');
    expect(b).toContain('41. note_write {"path":"spaet.md"} → nicht ausgeführt (Grenze der Runde, kein Fehler) – jetzt wiederholen');
    expect(b).toMatch(/\(\d+ ältere Aufrufe ausgelassen\)/);
    expect(b).not.toContain('n0.md');
    // Results are shortened.
    expect(b).not.toContain('r'.repeat(400));
  });

  it('reads the verdict of the check (also the 2.24 shape); anything unclear is no verdict', () => {
    expect(parseVerdict('{"status": "done", "grund": "ok"}')).toMatchObject({ ok: true, reached: true, blocked: false, reason: 'ok' });
    expect(parseVerdict('Antwort: ```json\n{"status":"BLOCKED","reason":"Frage"}\n```')).toMatchObject({ ok: true, reached: false, blocked: true, reason: 'Frage' });
    expect(parseVerdict('{"status": "fertig"}').ok).toBe(false);
    expect(parseVerdict('kein json')).toMatchObject({ ok: false, reached: false });
    const prompt = goalCheckPrompt({ goal: 'Ziel </ziel>', turn: 1, max: 3, focus: '', plan: [], progress: null, calls: [], claim: '', answer: '<antwort>Fertig</antwort>' });
    expect(prompt.match(/<\/ziel>/g)).toHaveLength(1);
    expect(prompt.match(/<antwort>/g)).toHaveLength(1);
  });
});

describe('rounds (V3, V4, V5, V7)', () => {
  it('keeps a progress note and gives the next round its note, the last round\'s calls and its status', async () => {
    seen.length = 0;
    const id = await newChat();
    expect((await alice.put(`/ai/chats/${id}/goal`, { goal: 'arbeit: Vault prüfen', maxTurns: 5, options: TOOLS })).status).toBe(200);
    await settled(id);
    const chat = await chatOf(id);
    expect(chat.goal).toMatchObject({ status: 'done', turnsUsed: 2, summary: 'Alles geprüft' });
    expect(chat.goal!.progress).toEqual({ done: ['Liste in Runde 2 gelesen'], open: [], next: '', turn: 2 });
    // The goal tools are offered, goal_progress among them.
    expect(seen.find((s) => s.system.includes('arbeit'))!.tools).toEqual(expect.arrayContaining(['goal_complete', 'goal_blocked', 'goal_progress', 'vault_list']));
    // Round 2 got the state of round 1 as data with its question.
    const second = seen.find((s) => s.text.includes('[Automatische Fortsetzung – Runde 2 von 5]'))!;
    expect(second.text).toContain('<ziel-stand hinweis=');
    expect(second.text).toContain('Fortschrittsnotiz (zuletzt in Runde 1 festgehalten)');
    expect(second.text).toContain('- Rest prüfen');
    expect(second.text).toMatch(/1\. vault_list \{ "vault": "Ziele" \} → „Ziele“ ist leer\./);
    expect(second.text).toContain('Abschluss der vorigen Runde (Runde 1):\nErledigt: Liste gelesen');
    // The material goes before the question, the question itself is the continuation.
    expect(second.text.indexOf('<ziel-stand')).toBeLessThan(second.text.indexOf('[Automatische Fortsetzung'));
    // Not in the system prompt (tool results are untrusted).
    expect(second.system).not.toContain('<ziel-stand');
    // Round 1 started without any carried state.
    expect(seen.find((s) => s.text === 'arbeit: Vault prüfen')).toBeTruthy();
  });

  it('a round without tool calls is checked: done ends it as reached', async () => {
    const id = await newChat();
    await alice.put(`/ai/chats/${id}/goal`, { goal: 'leer check-done', maxTurns: 5 });
    await settled(id);
    const chat = await chatOf(id);
    expect(chat.goal).toMatchObject({ status: 'done', turnsUsed: 1, summary: 'Alles da. (vom Prüfer erkannt)' });
    // The check went without tools.
    expect(seen.filter((s) => s.system.startsWith('Du prüfst')).every((s) => !s.tools.length)).toBe(true);
  });

  it('a question back is blocked', async () => {
    const id = await newChat();
    await alice.put(`/ai/chats/${id}/goal`, { goal: 'leer check-blocked', maxTurns: 5 });
    await settled(id);
    expect((await chatOf(id)).goal).toMatchObject({ status: 'blocked', turnsUsed: 1, summary: 'Welcher Ordner?' });
  });

  it('two rounds in a row without progress pause it with "kein Fortschritt"', async () => {
    const id = await newChat();
    await alice.put(`/ai/chats/${id}/goal`, { goal: 'leer weiter', maxTurns: 6 });
    await settled(id);
    const goal = (await chatOf(id)).goal!;
    expect(goal).toMatchObject({ status: 'paused', turnsUsed: 2 });
    expect(goal.summary).toMatch(/^Kein Fortschritt: 2 Runden in Folge/);
    expect(goal.summary).toContain('Es fehlt noch etwas.');
    expect(goal.notice).toBeUndefined();
    // Resuming counts anew: two more rounds, then it pauses again.
    await alice.patch(`/ai/chats/${id}/goal`, { status: 'active' });
    await settled(id);
    expect((await chatOf(id)).goal).toMatchObject({ status: 'paused', turnsUsed: 4 });
  });
});

describe('errors and limits (V6, V8)', () => {
  it('an empty answer is tried again (same question, no extra round)', async () => {
    flakyLeft = 2;
    const id = await newChat();
    await alice.put(`/ai/chats/${id}/goal`, { goal: 'flaky Ziel', maxTurns: 5 });
    await settled(id);
    const chat = await chatOf(id);
    expect(chat.goal).toMatchObject({ status: 'done', turnsUsed: 1, summary: 'Nach dem Wackeln fertig' });
    const question = chat.messages.find((m) => m.role === 'user')!;
    const answers = chat.messages.filter((m) => m.parentId === question.id);
    expect(answers.map((m) => m.status)).toEqual(['error', 'error', 'done']);
    expect(chat.messages.filter((m) => m.role === 'user')).toHaveLength(1);
  });

  it('after the last try it pauses with the reason', async () => {
    flakyLeft = 100;
    const id = await newChat();
    await alice.put(`/ai/chats/${id}/goal`, { goal: 'flaky immer', maxTurns: 5 });
    await settled(id);
    const goal = (await chatOf(id)).goal!;
    flakyLeft = 0;
    expect(goal.status).toBe('paused');
    expect(goal.summary).toMatch(/^Runde 1 ist nach 3 neuen Versuchen weiter fehlgeschlagen: Das Modell hat keine Antwort geliefert/);
    expect((await chatOf(id)).messages.filter((m) => m.role === 'assistant')).toHaveLength(4);
  });

  it('the limit of a goal round says that the next round goes on', async () => {
    await admin.put('/admin/ai/settings', { tools: { maxTurns: 2 } });
    try {
      seen.length = 0;
      const id = await newChat();
      await alice.put(`/ai/chats/${id}/goal`, { goal: 'grenze', maxTurns: 4, options: TOOLS });
      await settled(id);
      expect((await chatOf(id)).goal).toMatchObject({ status: 'done', turnsUsed: 2 });
      const last = seen.find((s) => !s.tools.length && s.system.includes('grenze'))!;
      expect(last.results.at(-1)).toContain(GOAL_TOOL_LIMIT_NOTE);
      expect(last.results.join('\n')).not.toContain('„Weiter“');
    } finally {
      await admin.put('/admin/ai/settings', { tools: { maxTurns: 20 } });
    }
  });
});

describe('tools allowed beforehand (V9, S-133)', () => {
  it('lists the catalog and refuses keys outside it', async () => {
    const cat = (await alice.get('/ai/goal-tools')).body;
    expect(cat.tools.map((t: { key: string }) => t.key)).toContain('vault:note_write');
    const id = await newChat();
    expect((await alice.put(`/ai/chats/${id}/goal`, { goal: 'x', allowedTools: ['mcp:fremd:tool'] })).status).toBe(400);
    expect((await alice.put(`/ai/chats/${id}/goal`, { goal: 'x', allowedTools: ['goal:goal_complete'] })).status).toBe(400);
    // A vault the user cannot read.
    const other = (await admin.post('/vaults', { name: 'Fremd' })).body.vault.id;
    expect((await alice.put(`/ai/chats/${id}/goal`, { goal: 'x', allowedTools: [`vault:note_write:${other}`] })).status).toBe(400);
    expect((await chatOf(id)).goal).toBeNull();
  });

  it('a pre-allowed tool runs without the card in the goal\'s rounds only', async () => {
    const id = await newChat();
    const r = await alice.put(`/ai/chats/${id}/goal`, { goal: 'schreib eine Notiz', maxTurns: 3, options: TOOLS, allowedTools: [`vault:note_write:${vaultId}`] });
    expect(r.status).toBe(200);
    expect(r.body.goal.allowedTools).toEqual([`vault:note_write:${vaultId}`]);
    await settled(id);
    const chat = await chatOf(id);
    expect(chat.goal).toMatchObject({ status: 'done', summary: 'Notiz geschrieben' });
    const step = pathOf(chat).at(-1)!.extra.steps!.find((s) => s.kind === 'tool' && s.tool === 'note_write');
    expect(step).toMatchObject({ state: 'done' });
    expect((await alice.get(`/vaults/${vaultId}/content?path=ziel-1.md`)).status).toBe(200);
    // Ended with the goal: a question of the user asks again.
    const ask = fetch(`${server.url}/api/v1/ai/chats/${id}/messages`, { method: 'POST', headers: { Authorization: `Bearer ${alice.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ parentId: chat.currentLeafId, content: 'schreib-normal', attachments: [], tools: { vault: true, vaultWrite: true } }) }).then((x) => x.text());
    await waitFor(async () => (await chatOf(id)).messages.some((m) => m.status === 'streaming' && !!m.extra.pendingApproval), 10_000, 'approval card');
    const waiting = (await chatOf(id)).messages.find((m) => m.status === 'streaming')!;
    await alice.post(`/ai/messages/${waiting.id}/stop`);
    await ask;
  });

  it('without allowed tools the round waits for the card; the patch allows from the next call on', async () => {
    const id = await newChat();
    await alice.put(`/ai/chats/${id}/goal`, { goal: 'schreib noch eine', maxTurns: 3, options: TOOLS });
    await waitFor(async () => (await chatOf(id)).messages.some((m) => m.status === 'streaming' && !!m.extra.pendingApproval), 10_000, 'approval card');
    // The patch checks the keys like a task's.
    expect((await alice.patch(`/ai/chats/${id}/goal`, { allowedTools: ['vault:unbekannt'] })).status).toBe(400);
    const patched = await alice.patch(`/ai/chats/${id}/goal`, { allowedTools: ['vault:note_write'] });
    expect(patched.body.goal.allowedTools).toEqual(['vault:note_write']);
    const waiting = (await chatOf(id)).messages.find((m) => m.status === 'streaming')!;
    await alice.post(`/ai/messages/${waiting.id}/tool-approval`, { callId: waiting.extra.pendingApproval!.id, decision: 'deny' });
    await settled(id);
    // Round 2 wrote without asking (the kind alone allows every vault the user may write).
    const chat = await chatOf(id);
    expect(chat.goal).toMatchObject({ status: 'done', turnsUsed: 2 });
    expect((await alice.get(`/vaults/${vaultId}/content?path=ziel-2.md`)).status).toBe(200);
    // A new goal starts without them.
    expect((await alice.put(`/ai/chats/${id}/goal`, { goal: 'leer check-done' })).body.goal.allowedTools).toEqual([]);
    await settled(id);
  });
});

describe('the mock LLM of the end-to-end tests', () => {
  it('notes progress each round, "ziel-leer" with "pruef-fertig" is reached by the check', async () => {
    const mock = (await admin.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${server.url}/api/v1/_test/llm` })).body.connection;
    const models = (await admin.post(`/admin/ai/connections/${mock.id}/sync`)).body.models as { id: string; modelId: string }[];
    const model = models.find((m) => m.modelId === 'mock-model')!;
    await admin.patch(`/admin/ai/models/${model.id}`, { enabled: true });
    const id = (await alice.post('/ai/chats', { modelId: model.id })).body.chat.id;
    await alice.put(`/ai/chats/${id}/goal`, { goal: 'Mock ziel-runde', maxTurns: 5, options: { modelId: model.id } });
    await settled(id);
    let chat = await chatOf(id);
    expect(chat.goal).toMatchObject({ status: 'done', turnsUsed: 3 });
    expect(chat.goal!.progress).toMatchObject({ done: ['Schritt 3 erledigt'], next: 'Abschließen', turn: 3 });
    const other = (await alice.post('/ai/chats', { modelId: model.id })).body.chat.id;
    await alice.put(`/ai/chats/${other}/goal`, { goal: 'ziel-leer pruef-fertig', maxTurns: 5, options: { modelId: model.id } });
    await settled(other);
    chat = await chatOf(other);
    expect(chat.goal).toMatchObject({ status: 'done', turnsUsed: 1, summary: 'Alles erledigt (Mock-Prüfung) (vom Prüfer erkannt)' });
    expect(chat.goal!.progress).toBeNull();
    await admin.patch(`/admin/ai/models/${model.id}`, { enabled: false });
  });
});
