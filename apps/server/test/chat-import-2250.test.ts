import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { claudeConversation, claudeExport, claudeSimple } from '../../../scripts/perf/claude-export.mjs';
import { bufferSource, CHAT_VALUES_MAX, exportItems, IMPORT_LIMITS, JsonArraySplitter, normalizeChat, ROW_ALLOWANCE, type ExportItem, type ImportLimits } from '../src/services/ai/chat-import.js';
import { Client, createUser, setupAdmin, startServer, waitFor, type TestServer } from './helpers.js';

/** 2.25 (W1-11): large Claude chats counted as broken in the import preview. */

const LABEL = 'Anhang nicht importiert';
const json = (v: unknown) => strToU8(JSON.stringify(v));

async function items(data: Uint8Array, limits: ImportLimits = IMPORT_LIMITS): Promise<ExportItem[]> {
  const out: ExportItem[] = [];
  for await (const it of exportItems(bufferSource(data), limits)) out.push(it);
  return out;
}
const norm = (item: ExportItem, label = LABEL) => ('raw' in item ? normalizeChat(item.raw, item.hash, { attachmentLabel: label, bytes: item.bytes }) : null);

/** Splits `text` fed in pieces of `step` bytes; the elements parsed (null for dropped ones). */
function split(text: string, step: number, maxBytes = 1 << 20) {
  const s = new JsonArraySplitter(maxBytes);
  const bytes = strToU8(text);
  for (let i = 0; i < bytes.length; i += step) s.feed(bytes.subarray(i, i + step));
  return s.out.map((el) => (el ? JSON.parse(new TextDecoder().decode(el)) : null));
}

describe('W1-11: cause 1 – row cost of short messages', () => {
  it('chats of short questions and answers (sender/text only) are no longer broken', async () => {
    const all = await items(json([claudeSimple({ id: 's30', pairs: 30 }), claudeSimple({ id: 's200', pairs: 200 }), claudeSimple({ id: 's1', pairs: 1 })]));
    const chats = all.map((i) => norm(i));
    expect(chats.map((c) => c?.messages.length)).toEqual([60, 400, 2]);
    // A line, the last answer shown.
    const c = chats[0]!;
    expect(c.messages[1].parent).toBe(c.messages[0].key);
    expect(c.messages.at(-1)!.content).toBe('Antwort 30');
    expect(c.leaf).toBe(c.messages.at(-1)!.key);
  });

  it('the room for rows is bounded: thousands of tiny messages still count as broken (KI-I M4)', async () => {
    const tiny = (id: string, n: number) => ({ uuid: id, chat_messages: Array.from({ length: n }, (_, k) => ({ sender: k % 2 ? 'assistant' : 'human', text: 'a' })) });
    const [few, many, huge] = await items(json([tiny('few', 400), tiny('many', 1200), tiny('huge', 20_000)]));
    expect(norm(few)).not.toBeNull();
    expect(norm(many)).toBeNull();
    expect(norm(huge)).toBeNull();
    // The text alone stays within the JSON (KI-I H1/M3): the room is only for rows.
    expect(ROW_ALLOWANCE).toBeLessThanOrEqual(128 * 1024);
  });
});

describe('W1-11: cause 2 – size of real Claude exports', () => {
  it('a realistic chat of 2 000 messages (thinking, tool blocks, attachments) is read whole', async () => {
    const conv = claudeConversation({ id: 'big', messages: 2000 });
    const all = await items(claudeExport([conv]));
    expect(all).toHaveLength(1);
    const c = norm(all[0])!;
    expect(c).not.toBeNull();
    expect(c.messages).toHaveLength(2000);
    expect(c.source).toBe('claude');
    expect(c.title).toBe('Großer Chat big');
    // Thinking as reasoning, tool blocks left out, attachments as placeholders (named, without their text).
    const answer = c.messages[1];
    expect(answer.role).toBe('assistant');
    expect(answer.reasoning.length).toBeGreaterThan(0);
    expect(answer.content).not.toContain('art-1');
    expect(c.messages[0].content).toContain(`[${LABEL}: notizen-0.txt]`);
    expect(c.attachments).toBeGreaterThan(0);
    // Unused values (attachment text, artifact inputs, search results' citations) never reach the parsed chat.
    const raw = (all[0] as { raw: { chat_messages: { attachments: { extracted_content: unknown }[]; content: { type: string; input?: unknown }[] }[] } }).raw;
    expect(raw.chat_messages[0].attachments[0].extracted_content).toBeNull();
    expect(raw.chat_messages[1].content.find((b) => b.type === 'tool_use')!.input).toBeNull();
    expect((all[0] as { bytes: number }).bytes).toBeLessThan(JSON.stringify(conv).length);
  });

  it('a chat above the old limit of 8 MB fits (long answers), one above chatBytes stays broken', async () => {
    const conv = claudeConversation({ id: 'long', messages: 2000, answerChars: 4000, toolEvery: 0, attachEvery: 0 });
    const size = JSON.stringify(conv).length;
    expect(size).toBeGreaterThan(8 * 1024 * 1024);
    const [item] = await items(claudeExport([conv]));
    expect(norm(item)?.messages).toHaveLength(2000);
    // The same chat with a smaller limit: broken, the next chat still read.
    const small = await items(claudeExport([conv, claudeSimple({ id: 'next', pairs: 2 })]), { ...IMPORT_LIMITS, chatBytes: 8 * 1024 * 1024 });
    expect(small.map((i) => ('broken' in i ? 'broken' : 'raw'))).toEqual(['broken', 'raw']);
  }, 30_000);

  it('dropped values still count toward the archive budget (zip bombs, jsonBytes)', async () => {
    const bomb = [{ uuid: 'b', chat_messages: [{ sender: 'human', text: 'x', attachments: [{ file_name: 'a.txt', extracted_content: 'A'.repeat(4 * 1024 * 1024) }] }] }];
    const zip = zipSync({ 'conversations.json': json(bomb) });
    expect(zip.length).toBeLessThan(64 * 1024);
    await expect(items(zip, { ...IMPORT_LIMITS, jsonBytes: 1024 * 1024 })).rejects.toThrow('conversations.json ist zu groß');
    // Within the budget: read, the text of the attachment dropped.
    const [ok] = await items(zip);
    expect(norm(ok)!.messages[0].content).toBe(`[${LABEL}: a.txt]\n\nx`);
    expect((ok as { bytes: number }).bytes).toBeLessThan(1024);
  });
});

describe('JsonArraySplitter: dropping values of unused keys', () => {
  const text = JSON.stringify([
    { a: 1, extracted_content: 'Text mit "Anführung", {Klammern} und [Listen] \\ ü', b: 'bleibt', input: { x: [1, { y: '}' }], z: 'citations' }, citations: [], display_content: null },
    { input: 42, keep: { inner: true, input: -1.5e3 }, last: 'input' },
    { text: 'input', 'input': true },
    ['input', { search_result_groups: [[{ deep: 'x' }]] }],
  ]);
  const expected = [
    { a: 1, extracted_content: null, b: 'bleibt', input: null, citations: null, display_content: null },
    { input: null, keep: { inner: true, input: null }, last: 'input' },
    { text: 'input', input: null },
    ['input', { search_result_groups: null }],
  ];

  it('replaces them by null in any piece size; strings that only look like keys stay', () => {
    for (const step of [1, 2, 3, 7, 64, 1 << 16]) expect(split(text, step)).toEqual(expected);
  });

  it('dropped bytes do not count toward maxBytes, kept ones do', () => {
    const big = JSON.stringify([{ uuid: 'u', extracted_content: 'x'.repeat(10_000) }, { uuid: 'v', text: 'x'.repeat(10_000) }]);
    expect(split(big, 100, 1000)).toEqual([{ uuid: 'u', extracted_content: null }, null]);
  });

  it('nesting inside dropped values is still limited (KI-I M1b)', () => {
    const deep = '['.repeat(100) + ']'.repeat(100);
    expect(split(`[{"input": ${deep}}, {"ok": 1}]`, 5)).toEqual([null, { ok: 1 }]);
  });
});

describe('JsonArraySplitter: values per conversation (R3-EV02, Gegenprüfung Welle 1)', () => {
  it('a conversation of millions of tiny values is dropped before JSON.parse (was 715 MB heap, 2.2 s blocked)', async () => {
    // ~9 MB of `{},` – far below chatBytes (32 MB), 3 million objects.
    const n = 3_000_000;
    const bomb = '[{"uuid":"bomb","chat_messages":[' + '{},'.repeat(n) + '{}]},{"uuid":"ok","chat_messages":[]}]';
    const t = performance.now();
    const all = await items(strToU8(bomb));
    expect(all.map((i) => ('broken' in i ? 'broken' : (i.raw as { uuid: string }).uuid))).toEqual(['broken', 'ok']);
    expect(performance.now() - t).toBeLessThan(5_000);
    // Dropped values (attachment texts, tool inputs) do not count; kept ones up to the bound do.
    const s = new JsonArraySplitter(1 << 20, 64, undefined, 10);
    s.feed(strToU8('[{"input":[1,2,3,4,5,6,7,8,9,10,11,12],"a":[1,2,3]},{"a":[1,2,3,4,5,6,7,8,9,10,11]}]'));
    expect(s.out.map((el) => (el ? JSON.parse(new TextDecoder().decode(el)) : null))).toEqual([{ input: null, a: [1, 2, 3] }, null]);
  });

  it('a real chat at the node limit stays far below the bound', () => {
    // 20 000 messages (the node limit) of the realistic export: thinking, tool blocks, attachments.
    const conv = claudeConversation({ id: 'many', messages: 20_000, answerChars: 40, attachEvery: 50 });
    const text = JSON.stringify([conv]);
    // Bytes aside (37 MB with the dropped values, a matter of chatBytes): the value bound does not drop it.
    const s = new JsonArraySplitter(1 << 30);
    s.feed(strToU8(text));
    expect(s.out[0]).not.toBeNull();
    // ~32 values per message (also counting commas inside texts): ~630 000, well below CHAT_VALUES_MAX.
    const values = (text.match(/[,{[]/g) ?? []).length;
    expect(values).toBeLessThan(CHAT_VALUES_MAX / 2);
  });
});

/* ---------------- over the API ---------------- */

describe('import of a large Claude export over the API', () => {
  let server: TestServer;
  let admin: Client;
  let ann: Client;

  beforeAll(async () => {
    server = await startServer();
    admin = await setupAdmin(server);
    ann = await createUser(admin, server, 'ann', { capabilities: ['ai.use'] });
    await admin.put('/admin/ai/settings', { enabled: true });
  });
  afterAll(() => server.close());

  it('lists and imports the chats of W1-11 and a 2 000-message chat without "broken"', async () => {
    const zip = claudeExport([claudeConversation({ id: 'big', messages: 2000 }), claudeSimple({ id: 's30', pairs: 30 }), claudeSimple({ id: 's200', pairs: 200 })]);
    const res = await ann.req('POST', '/ai/import/preview?name=claude.zip', Buffer.from(zip));
    expect(res.status).toBe(200);
    const pv = res.body.preview;
    expect(pv.broken).toBe(0);
    expect(pv.sources).toEqual(['claude']);
    expect(Object.fromEntries(pv.chats.map((c: any) => [c.id, c.messages]))).toEqual({ big: 2000, s30: 60, s200: 400 });
    const start = await ann.post('/ai/import', { token: pv.token, ids: ['claude:big', 'claude:s30', 'claude:s200'], folder: null, attachmentLabel: LABEL });
    let job: any;
    await waitFor(async () => {
      job = (await ann.get(`/ai/import/jobs/${start.body.job.id}`)).body.job;
      return job.status !== 'running';
    }, 20_000);
    expect(job).toMatchObject({ status: 'done', imported: 3, failed: 0, skipped: 0 });
    const rows = server.services.db.all<{ title: string; n: number }>(
      "SELECT c.title, COUNT(m.id) AS n FROM ai_chats c JOIN users u ON u.id = c.user_id JOIN ai_messages m ON m.chat_id = c.id WHERE u.username = 'ann' GROUP BY c.id ORDER BY n",
    );
    expect(rows.map((r) => r.n)).toEqual([60, 400, 2000]);
  }, 60_000);
});
