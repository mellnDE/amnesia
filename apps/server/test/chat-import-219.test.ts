import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { chatTagMatches, messagePath, normalizeChatTag, normalizeChatTags, splitTagQuery } from '@vault/shared';
import { Database, MIGRATIONS } from '../src/db.js';
import { bufferSource, ChatImporter, exportItems, IMPORT_LIMITS, JsonArraySplitter, keptAncestors, normalizeChat, type ExportItem, type ImportedChat, type ImportLimits } from '../src/services/ai/chat-import.js';
import { Client, createUser, setupAdmin, startServer, waitFor, type TestServer } from './helpers.js';

/** 2.19 (K10): chats from a ChatGPT / Claude.ai export, and tags on chats. */

const LABEL = 'Anhang nicht importiert';

/* ---------------- sample exports ---------------- */

const node = (id: string, parent: string | null, children: string[], message: unknown) => ({ id, parent, children, message });
const msg = (role: string, parts: unknown[], extra: Record<string, unknown> = {}) => ({ id: `m-${Math.random()}`, author: { role }, content: { content_type: 'text', parts }, ...extra });

/** A ChatGPT conversation with an edited answer (two variants), the second one shown. */
function gptBranches(id = 'conv-branches') {
  return {
    title: 'Holzschutz',
    create_time: 1_700_000_000.5,
    update_time: 1_700_000_500,
    id,
    conversation_id: id,
    current_node: 'a2',
    default_model_slug: 'gpt-4o',
    mapping: {
      root: node('root', null, ['sys'], null),
      sys: node('sys', 'root', ['u1'], { author: { role: 'system' }, content: { content_type: 'text', parts: [''] }, metadata: { is_visually_hidden_from_conversation: true } }),
      u1: node('u1', 'sys', ['a1', 'a2'], msg('user', ['Wie schütze ich Holz?'], { create_time: 1_700_000_010 })),
      a1: node('a1', 'u1', [], msg('assistant', ['Mit Öl.'], { create_time: 1_700_000_020, recipient: 'all', metadata: { model_slug: 'gpt-4' } })),
      a2: node('a2', 'u1', ['u2'], msg('assistant', ['Mit Lasur.'], { create_time: 1_700_000_030, metadata: { model_slug: 'gpt-4o' } })),
      u2: node('u2', 'a2', ['a3'], msg('user', ['Und innen?'], { create_time: 1_700_000_040 })),
      a3: node('a3', 'u2', [], msg('assistant', ['Wachs.'], { create_time: 1_700_000_050, metadata: { model_slug: 'gpt-4o' } })),
    },
  };
}

/** Tools between question and answer (code, its result, thoughts), a picture, citation marks. */
function gptTools() {
  return {
    title: 'Rechnen',
    create_time: 1_710_000_000,
    update_time: 1_710_000_100,
    id: 'conv-tools',
    current_node: 'final',
    mapping: {
      q: node('q', null, ['think'], {
        author: { role: 'user' },
        create_time: 1_710_000_001,
        content: { content_type: 'multimodal_text', parts: [{ content_type: 'image_asset_pointer', asset_pointer: 'file-service://abc' }, 'Was ist 6*7?'] },
        metadata: { attachments: [{ name: 'foto](javascript:alert(1)).jpg', mime_type: 'image/jpeg' }] },
      }),
      think: node('think', 'q', ['intro'], { author: { role: 'assistant' }, create_time: 1_710_000_002, content: { content_type: 'thoughts', thoughts: [{ summary: 'Plan', content: 'Multiplizieren.' }] } }),
      intro: node('intro', 'think', ['call'], msg('assistant', ['Ich rechne nach.'], { create_time: 1_710_000_003 })),
      call: node('call', 'intro', ['out'], { author: { role: 'assistant' }, recipient: 'python', create_time: 1_710_000_004, content: { content_type: 'code', text: 'print(6*7)' } }),
      out: node('out', 'call', ['recap'], { author: { role: 'tool' }, create_time: 1_710_000_005, content: { content_type: 'execution_output', text: '42' } }),
      recap: node('recap', 'out', ['final'], { author: { role: 'assistant' }, content: { content_type: 'reasoning_recap', content: 'Thought for 2s' } }),
      final: node('final', 'recap', [], msg('assistant', ['Es ist 42.citeturn0search0 【4†source】'], { create_time: 1_710_000_006, metadata: { model_slug: 'o3' } })),
    },
  };
}

/** A Claude.ai export conversation (one line of messages, thinking, an attachment). */
function claudeChat(uuid = 'claude-1') {
  return {
    uuid,
    name: 'Regentonne',
    created_at: '2025-03-01T10:00:00.000000+00:00',
    updated_at: '2025-03-01T10:05:00.000000+00:00',
    chat_messages: [
      { uuid: 'c1', sender: 'human', text: 'Wie schließe ich eine Regentonne an?', content: [{ type: 'text', text: 'Wie schließe ich eine Regentonne an?' }], created_at: '2025-03-01T10:00:00Z', attachments: [{ file_name: 'plan.pdf', extracted_content: 'geheim' }], files: [] },
      { uuid: 'c2', sender: 'assistant', text: '', content: [{ type: 'thinking', thinking: 'Fallrohr-Filter.' }, { type: 'text', text: 'Mit einem Fallrohrfilter.' }], created_at: '2025-03-01T10:01:00Z' },
    ],
  };
}

const opts = { attachmentLabel: LABEL };
const norm = (raw: unknown) => normalizeChat(raw, 'h', opts)!;
const shown = (c: ImportedChat) =>
  messagePath(
    c.messages.map((m) => ({ ...m, id: m.key, parentId: m.parent })),
    c.leaf,
  ).map((m) => `${m.role}: ${m.content}`);

async function items(data: Uint8Array, limits: ImportLimits = IMPORT_LIMITS): Promise<ExportItem[]> {
  const out: ExportItem[] = [];
  for await (const it of exportItems(bufferSource(data), limits)) out.push(it);
  return out;
}
const json = (v: unknown) => strToU8(JSON.stringify(v));

/* ---------------- parser ---------------- */

describe('ChatGPT conversations', () => {
  it('keeps the variants of an edited answer and shows the current node', () => {
    const c = norm(gptBranches());
    expect(c).toMatchObject({ id: 'conv-branches', source: 'chatgpt', title: 'Holzschutz', model: 'gpt-4o', createdAt: new Date(1_700_000_000_500).toISOString(), updatedAt: new Date(1_700_000_500_000).toISOString() });
    expect(c.messages.map((m) => m.key)).toEqual(['u1', 'a1', 'a2', 'u2', 'a3']);
    // a1 and a2 are siblings below the question; the hidden system message is gone, u1 is the root.
    expect(c.messages.find((m) => m.key === 'u1')!.parent).toBeNull();
    expect(c.messages.filter((m) => m.parent === 'u1').map((m) => m.key)).toEqual(['a1', 'a2']);
    expect(c.messages.find((m) => m.key === 'a1')!.model).toBe('gpt-4');
    expect(c.leaf).toBe('a2');
    expect(shown(c)).toEqual(['user: Wie schütze ich Holz?', 'assistant: Mit Lasur.']);
  });

  it('without current_node the newest leaf is shown', () => {
    const raw = gptBranches();
    delete (raw as Partial<typeof raw>).current_node;
    expect(norm(raw).leaf).toBe('a3');
  });

  it('joins what is left around dropped tool calls, keeps thoughts as reasoning, notes attachments', () => {
    const c = norm(gptTools());
    expect(c.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    const [q, a] = c.messages;
    // The file name cannot make a link (Markdown characters taken out); the picture counts once (it is named).
    expect(q.content).toBe(`[${LABEL}: foto javascript:alert 1 .jpg]\n\nWas ist 6*7?`);
    expect(a.content).toBe('Ich rechne nach.\n\nEs ist 42.');
    expect(a.reasoning).toBe('Plan\n\nMultiplizieren.');
    expect(a.model).toBe('o3');
    expect(c.leaf).toBe(a.key);
    expect(c.attachments).toBe(1);
  });

  it('survives broken trees: loops, missing parents, __proto__ ids, odd values', () => {
    const raw = {
      id: 'broken-tree',
      // (a key "__proto__" as JSON.parse makes it: an own property)
      title: '',
      mapping: {
        proto: node('__proto__', 'x2', [], msg('user', ['Proto'])),
        x1: node('x1', 'x2', [], msg('user', ['Eins'], { create_time: 1_720_000_000 })),
        x2: node('x2', 'x1', [], msg('assistant', ['Zwei'], { create_time: 1_720_000_001 })),
        lost: node('lost', 'nowhere', [], msg('user', ['Allein'], { create_time: 'gestern' })),
        junk: 5,
        nomsg: node('nomsg', null, [], { author: { role: 'user' }, content: 'kaputt' }),
      },
    };
    const c = norm(JSON.parse(JSON.stringify(raw).replace('"proto":', '"__proto__":')));
    expect(c).not.toBeNull();
    // Every message is there exactly once and every parent exists.
    const keys = new Set(c.messages.map((m) => m.key));
    expect(keys.size).toBe(c.messages.length);
    for (const m of c.messages) if (m.parent) expect(keys.has(m.parent)).toBe(true);
    expect(c.messages.map((m) => m.content).sort()).toEqual(['Allein', 'Eins', 'Proto', 'Zwei']);
    // No title: the first question names the chat.
    expect(c.title.length).toBeGreaterThan(0);
  });

  it('refuses what is no conversation', () => {
    expect(normalizeChat(5, 'h', opts)).toBeNull();
    expect(normalizeChat({ title: 'x' }, 'h', opts)).toBeNull();
    expect(normalizeChat({ mapping: {} }, 'h', opts)).toBeNull();
    expect(normalizeChat({ mapping: { a: node('a', null, [], { author: { role: 'tool' }, content: { content_type: 'text', parts: ['x'] } }) } }, 'h', opts)).toBeNull();
    expect(normalizeChat({ mapping: [] }, 'h', opts)).toBeNull();
  });

  it('cuts long messages and refuses conversations with too many nodes', () => {
    const limits = { ...IMPORT_LIMITS, messageChars: 10, nodes: 3 };
    const c = normalizeChat({ id: 'x', mapping: { a: node('a', null, [], msg('user', ['x'.repeat(50)])) } }, 'h', { ...opts, limits })!;
    expect(c.messages[0].content).toBe('x'.repeat(10) + ' …');
    expect(normalizeChat(gptBranches(), 'h', { ...opts, limits })).toBeNull();
  });

  it('a conversation without id gets one from its content', () => {
    const raw = gptBranches();
    delete (raw as Partial<typeof raw>).id;
    delete (raw as Partial<typeof raw>).conversation_id;
    expect(normalizeChat(raw, 'abc', opts)!.id).toBe('sha256:abc');
  });
});

describe('Claude.ai conversations', () => {
  it('reads messages in order with thinking and attachments', () => {
    const c = norm(claudeChat());
    expect(c).toMatchObject({ id: 'claude-1', source: 'claude', title: 'Regentonne' });
    expect(shown(c)).toEqual([`user: [${LABEL}: plan.pdf]\n\nWie schließe ich eine Regentonne an?`, 'assistant: Mit einem Fallrohrfilter.']);
    expect(c.messages[1].reasoning).toBe('Fallrohr-Filter.');
    // The extracted text of the attachment is not taken.
    expect(JSON.stringify(c)).not.toContain('geheim');
  });

  it('builds variants from parent_message_uuid and shows current_leaf_message_uuid', () => {
    const raw = {
      uuid: 'claude-tree',
      name: 'Baum',
      current_leaf_message_uuid: 'b1',
      chat_messages: [
        { uuid: 'q', sender: 'human', text: 'Frage', parent_message_uuid: '00000000-0000-4000-8000-000000000000', created_at: '2025-01-01T00:00:00Z' },
        { uuid: 'b1', sender: 'assistant', text: 'Antwort A', parent_message_uuid: 'q', created_at: '2025-01-01T00:00:01Z' },
        { uuid: 'b2', sender: 'assistant', text: 'Antwort B', parent_message_uuid: 'q', created_at: '2025-01-01T00:00:02Z' },
      ],
    };
    const c = norm(raw);
    expect(c.messages.filter((m) => m.parent === 'q').map((m) => m.key)).toEqual(['b1', 'b2']);
    expect(c.leaf).toBe('b1');
  });
});

describe('reading the upload', () => {
  const two = [gptBranches(), claudeChat()];

  it('reads conversations.json directly, also with a byte order mark and as a single object', async () => {
    const plain = await items(json(two));
    expect(plain).toHaveLength(2);
    expect(plain.every((i) => 'raw' in i)).toBe(true);
    const bom = await items(new Uint8Array([0xef, 0xbb, 0xbf, ...json(two)]));
    expect(bom).toHaveLength(2);
    expect(await items(json(gptBranches()))).toHaveLength(1);
  });

  it('splits elements across chunk borders, strings with brackets and escapes included', async () => {
    const tricky = [{ id: 'a', mapping: { n: node('n', null, [], msg('user', ['] } { [ " \\" \\\\'])) } }, { id: 'b', mapping: {} }];
    const all = await items(json(tricky), { ...IMPORT_LIMITS, readBytes: 3 });
    expect(all.map((i) => ('raw' in i ? (i.raw as { id: string }).id : 'broken'))).toEqual(['a', 'b']);
    expect(((all[0] as { raw: any }).raw.mapping.n.message.content.parts[0] as string).startsWith('] } {')).toBe(true);
  });

  it('reads conversations.json from the ZIP of the export, deflated or stored, and nothing else', async () => {
    for (const level of [0, 6] as const) {
      const zip = zipSync({ 'conversations.json': json(two), 'user.json': strToU8('{"email":"x"}'), 'file-abc.png': new Uint8Array(1000) }, { level });
      expect(await items(zip)).toHaveLength(2);
    }
    // In one folder (export unpacked and zipped again) and in numbered parts.
    const nested = zipSync({ 'export/conversations-001.json': json([gptBranches('p1')]), 'export/conversations-002.json': json([gptBranches('p2')]) });
    expect((await items(nested)).map((i) => ((i as { raw: { id: string } }).raw.id))).toEqual(['p1', 'p2']);
  });

  it('ignores conversations.json outside the allowed places (zip slip, deep folders, __MACOSX)', async () => {
    const zip = zipSync({ '../conversations.json': json(two), 'a/b/conversations.json': json(two), '__MACOSX/conversations.json': json(two), 'notes.json': json(two) });
    await expect(items(zip)).rejects.toThrow('Im Archiv fehlt conversations.json');
  });

  it('stops a zip bomb by the bytes inflated, not by the header', async () => {
    const huge = new Uint8Array(6 * 1024 * 1024).fill(0x20);
    huge[0] = 0x5b;
    huge[huge.length - 1] = 0x5d;
    const zip = zipSync({ 'conversations.json': huge }, { level: 9 });
    expect(zip.length).toBeLessThan(64 * 1024);
    // The header says 6 MB; the limit is 1 MB. Lying about the size in the header changes nothing either.
    await expect(items(zip, { ...IMPORT_LIMITS, jsonBytes: 1024 * 1024 })).rejects.toThrow('zu groß');
    const lying = zip.slice();
    const view = new DataView(lying.buffer);
    for (let i = lying.length - 22; i >= 0; i--)
      if (view.getUint32(i, true) === 0x02014b50) {
        view.setUint32(i + 24, 10, true);
        break;
      }
    await expect(items(lying, { ...IMPORT_LIMITS, jsonBytes: 1024 * 1024 })).rejects.toThrow('zu groß');
    await expect(items(huge, { ...IMPORT_LIMITS, jsonBytes: 1024 * 1024 })).rejects.toThrow('zu groß');
  });

  it('marks broken and oversized entries, a cut-off end, and refuses other files', async () => {
    const text = `[${JSON.stringify(gptBranches('ok1'))}, {"id": "big", "x": "${'y'.repeat(5000)}"}, ${JSON.stringify(claudeChat('ok2'))}, {"id": "cut", "mapping": {`;
    const all = await items(strToU8(text), { ...IMPORT_LIMITS, chatBytes: 4000 });
    expect(all.map((i) => ('raw' in i ? (i.raw as { id?: string; uuid?: string }).id ?? (i.raw as { uuid: string }).uuid : 'broken'))).toEqual(['ok1', 'broken', 'ok2', 'broken']);
    await expect(items(strToU8('hello'))).rejects.toThrow('keine conversations.json');
    await expect(items(strToU8(''))).rejects.toThrow('keine conversations.json');
    await expect(items(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]))).rejects.toThrow('kein gültiges ZIP');
    await expect(items(new Uint8Array([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]))).rejects.toThrow('keine conversations.json');
    await expect(items(strToU8('[1] [2]'))).rejects.toThrow('keine gültige JSON');
  });

  it('gives the event loop turns while it reads a large export', async () => {
    const many = Array.from({ length: 3000 }, (_, i) => gptBranches(`c${i}`));
    const data = json(many);
    let turns = 0;
    let on = true;
    const tick = () => {
      turns++;
      if (on) setImmediate(tick);
    };
    setImmediate(tick);
    let n = 0;
    // A turn at least every few milliseconds: counted against the conversations read, not against the clock.
    for await (const it of exportItems(bufferSource(data))) if ('raw' in it) n++;
    on = false;
    expect(n).toBe(3000);
    expect(turns).toBeGreaterThan(1);
  });

  it('the splitter alone: nesting, top-level object, garbage after the end', () => {
    const s = new JsonArraySplitter(1000);
    s.feed(strToU8('[{"a":[1,{"b":"}"}]},{"c":2}'));
    s.feed(strToU8(']'));
    expect(s.out.map((b) => new TextDecoder().decode(b!))).toEqual(['{"a":[1,{"b":"}"}]}', '{"c":2}']);
    expect(s.done).toBe(true);
    expect(() => s.feed(strToU8(','))).toThrow();
  });
});

/* ---------------- tags ---------------- */

describe('chat tags (shared)', () => {
  it('normalizes like Obsidian tags', () => {
    expect(normalizeChatTag('#Garten')).toBe('garten');
    expect(normalizeChatTag('Code Review')).toBe('code-review');
    expect(normalizeChatTag('garten//beete/')).toBe('garten/beete');
    expect(normalizeChatTag('123')).toBeNull();
    expect(normalizeChatTag('a,b')).toBeNull();
    expect(normalizeChatTag('x'.repeat(51))).toBeNull();
    expect(normalizeChatTag('Ärger')).toBe('ärger');
    expect(normalizeChatTags(['b', '#B', 'a', '!', ...Array.from({ length: 30 }, (_, i) => `t${i}`)])).toHaveLength(20);
    expect(chatTagMatches('garten/beete', 'garten')).toBe(true);
    expect(chatTagMatches('gartenzaun', 'garten')).toBe(false);
  });

  it('splits tag: terms from the search text', () => {
    expect(splitTagQuery('tag:Garten holz  tag:code')).toEqual({ tags: ['garten', 'code'], text: 'holz' });
    expect(splitTagQuery('  zwei  Leerzeichen ')).toEqual({ tags: [], text: 'zwei  Leerzeichen' });
    expect(splitTagQuery('montag:früh')).toEqual({ tags: [], text: 'montag:früh' });
  });
});

describe('review findings (H1, M1a, M1b)', () => {
  const textMsg = (role: string, text: string, extra: Record<string, unknown> = {}) => ({ author: { role }, content: { content_type: 'text', parts: [text] }, ...extra });

  it('H1: a parent with many children of the same role is not copied into each of them', () => {
    const mapping: Record<string, unknown> = { p: node('p', null, [], textMsg('user', 'A'.repeat(10_000))) };
    for (let i = 0; i < 300; i++) mapping[`k${i}`] = node(`k${i}`, 'p', [], textMsg('user', 'k'));
    const c = norm({ id: 'star', mapping });
    const total = c.messages.reduce((n, m) => n + m.content.length + m.reasoning.length, 0);
    // Without the fix: 300 × 10 000 characters.
    expect(total).toBeLessThan(11_000);
    expect(c.messages).toHaveLength(301);
    // A line of the same role (dropped tool calls between) is still joined into one message.
    expect(norm(gptTools()).messages.map((m) => m.role)).toEqual(['user', 'assistant']);
  });

  it('H1: model names are cut to 200 characters, also for the chat and its variants', () => {
    const mapping: Record<string, unknown> = {
      u: node('u', null, ['p'], textMsg('user', 'q')),
      p: node('p', 'u', [], textMsg('assistant', 'a', { metadata: { model_slug: 'M'.repeat(100_000) } })),
    };
    for (let i = 0; i < 100; i++) mapping[`k${i}`] = node(`k${i}`, 'p', [], textMsg('assistant', 'b'));
    const c = norm({ id: 'm', default_model_slug: 'D'.repeat(5000), mapping });
    expect(Math.max(...c.messages.map((m) => m.model?.length ?? 0))).toBeLessThanOrEqual(200);
    expect(c.messages.reduce((n, m) => n + (m.model?.length ?? 0), 0)).toBeLessThanOrEqual(200);
    expect(c.model!.length).toBeLessThanOrEqual(200);
    const claude = norm({ ...claudeChat('cm'), model: 'C'.repeat(1000) });
    expect(claude.model!.length).toBe(200);
  });

  it('H1: a chat whose kept text exceeds the budget counts as broken', () => {
    const mapping: Record<string, unknown> = {};
    for (let i = 0; i < 6; i++) mapping[`n${i}`] = node(`n${i}`, i ? `n${i - 1}` : null, [], textMsg(i % 2 ? 'assistant' : 'user', 'x'.repeat(1000)));
    expect(normalizeChat({ id: 'b', mapping }, 'h', { ...opts, limits: { ...IMPORT_LIMITS, chatBytes: 5000 } })).toBeNull();
    expect(normalizeChat({ id: 'b', mapping }, 'h', { ...opts, limits: { ...IMPORT_LIMITS, chatBytes: 8000 } })).not.toBeNull();
  });

  it('M1a: a long chain of dropped nodes above many kept ones takes linear time', () => {
    const mapping: Record<string, unknown> = {};
    const n = 10_000;
    for (let i = 0; i < n; i++) mapping[`c${i}`] = node(`c${i}`, i ? `c${i - 1}` : null, [], null);
    for (let i = 0; i < 9_999; i++) mapping[`l${i}`] = node(`l${i}`, `c${n - 1}`, [], textMsg(i % 2 ? 'assistant' : 'user', 'x'));
    const t0 = performance.now();
    const c = norm({ id: 'chain', mapping });
    // Quadratic: about 10⁸ steps (seconds); linear: a few milliseconds. The bound is generous for a busy machine.
    expect(performance.now() - t0).toBeLessThan(1500);
    expect(c.messages).toHaveLength(9_999);
    expect(c.messages.every((m) => m.parent === null)).toBe(true);
  });

  it('M1a: keptAncestors answers like walking up, with each node visited once', () => {
    const parentOf = new Map<string, string | null>([['a', null], ['b', 'a'], ['c', 'b'], ['d', 'c'], ['e', 'b']]);
    let gets = 0;
    const counted = new Map(parentOf);
    counted.get = (k: string) => (gets++, parentOf.get(k));
    const above = keptAncestors(new Map([['a', 1], ['d', 1], ['e', 1]]), counted);
    expect(['a', 'b', 'c', 'd', 'e'].map((k) => above(k, false))).toEqual([null, 'a', 'a', 'a', 'a']);
    expect(above('d', true)).toBe('d');
    expect(above('c', true)).toBe('a');
    expect(gets).toBeLessThanOrEqual(5);
  });

  it('M1b: an element nested deeper than 64 levels is broken without being parsed', async () => {
    const deep = (d: number) => '['.repeat(d) + ']'.repeat(d);
    const all = await items(strToU8(`[${deep(100)}, ${JSON.stringify(claudeChat('ok'))}, ${deep(30)}]`));
    expect(all.map((i) => ('broken' in i ? 'broken' : 'raw'))).toEqual(['broken', 'raw', 'raw']);
    // Across chunk borders too.
    const cut = await items(strToU8(`[${deep(100)}]`), { ...IMPORT_LIMITS, readBytes: 7 });
    expect(cut.map((i) => ('broken' in i ? 'broken' : 'raw'))).toEqual(['broken']);
    // 32 MB since 2.25 (W1-11): unused values are dropped before they count.
    expect(IMPORT_LIMITS.chatBytes).toBeLessThanOrEqual(32 * 1024 * 1024);
  });

  it('M3: placeholders of empty attachments neither multiply the text nor exceed the JSON', async () => {
    const withFiles = (id: string, messages: number, perMessage: number) => {
      const mapping: Record<string, unknown> = {};
      for (let i = 0; i < messages; i++)
        mapping[`n${i}`] = node(`n${i}`, i ? `n${i - 1}` : null, [], { author: { role: i % 2 ? 'assistant' : 'user' }, content: { content_type: 'text', parts: ['x'] }, metadata: { attachments: Array.from({ length: perMessage }, () => ({})) } });
      return { id, mapping };
    };
    const read = async (raw: unknown, label: string) => {
      const [item] = await items(json([raw]));
      if (!('raw' in item)) throw new Error('broken');
      const c = normalizeChat(item.raw, item.hash, { attachmentLabel: label, bytes: item.bytes });
      return { c, bytes: item.bytes, chars: c ? c.messages.reduce((n, m) => n + m.content.length + m.reasoning.length, 0) : 0 };
    };
    // Many per message: summed up after 20 lines ("[… ×N]"), the chat fits its JSON.
    const many = await read(withFiles('many', 40, 300), LABEL);
    expect(many.c).not.toBeNull();
    expect(many.chars).toBeLessThanOrEqual(many.bytes);
    expect(many.c!.messages[0].content.split('\n').filter((l) => l.startsWith('[')).length).toBe(20);
    expect(many.c!.messages[0].content).toContain(`[${LABEL} ×281]`);
    expect(many.c!.attachments).toBe(40 * 300);
    // Few per message with a long label: more text than JSON – the chat counts as broken instead of being stored.
    const long = await read(withFiles('long', 400, 20), 'L'.repeat(80));
    expect(long.c === null || long.chars <= long.bytes + 4096).toBe(true);
    expect(long.c).toBeNull();
  });

  it('M4: every message costs its row in the budget; a preview stops at the message limit', async () => {
    // Case F of the review: minimal Claude messages ({sender, text: "a"}) – a few bytes of JSON each.
    const rows = (i: number, n: number) => ({ uuid: `f${i}`, chat_messages: Array.from({ length: n }, (_, k) => ({ sender: k % 2 ? 'assistant' : 'human', text: 'a' })) });
    const [item] = await items(json([rows(0, 20_000)]));
    if (!('raw' in item)) throw new Error('broken');
    expect(normalizeChat(item.raw, item.hash, { ...opts, bytes: item.bytes })).toBeNull();
    // Ordinary chats keep fitting: real messages are larger than the row cost.
    const [real] = await items(json([claudeChat('real')]));
    expect(normalizeChat((real as { raw: unknown }).raw, 'h', { ...opts, bytes: (real as { bytes: number }).bytes })).not.toBeNull();
    // The preview lists chats only up to the message limit and reports the rest as `more`.
    const os = await import('node:os');
    const fs = await import('node:fs');
    const dir = fs.mkdtempSync(`${os.tmpdir()}/kii-m4-`);
    try {
      const importer = new ChatImporter({ db: new Database(':memory:'), dir, retentionDays: () => 0, createFolder: () => { throw new Error('no'); }, limits: { ...IMPORT_LIMITS, messages: 5 } });
      const pv = await importer.preview({ id: 'u1' } as never, 'x.json', Buffer.from(json([claudeChat('a'), claudeChat('b'), claudeChat('c'), claudeChat('d')])));
      expect(pv.chats.map((c) => c.id).sort()).toEqual(['a', 'b']);
      expect(pv.more).toBe(true);
      importer.discard('u1');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    expect(IMPORT_LIMITS.messages).toBe(500_000);
  });

  it('only short names in the ZIP are read as conversations.json', async () => {
    const long = zipSync({ [`${'x'.repeat(60)}/conversations.json`]: json([claudeChat('z')]) });
    await expect(items(long)).rejects.toThrow('Im Archiv fehlt conversations.json');
    expect(await items(zipSync({ [`${'x'.repeat(40)}/conversations.json`]: json([claudeChat('z')]) }))).toHaveLength(1);
  });
});

describe('migration', () => {
  it('creates the tables and runs again without harm', () => {
    const db = new Database(':memory:');
    const tables = db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type IN ('table', 'index')").map((r) => r.name);
    expect(tables).toEqual(expect.arrayContaining(['ai_chat_tags', 'ai_chat_imports', 'ai_chat_tags_tag', 'ai_chat_imports_source']));
    const mine = MIGRATIONS.find((m) => m.includes('CREATE TABLE IF NOT EXISTS ai_chat_tags'))!;
    expect(() => db.raw.exec(mine)).not.toThrow();
  });
});

/* ---------------- routes ---------------- */

describe('import and tags over the API', () => {
  let server: TestServer;
  let admin: Client;
  let alice: Client;
  let bob: Client;
  let nobody: Client;

  beforeAll(async () => {
    server = await startServer();
    admin = await setupAdmin(server);
    alice = await createUser(admin, server, 'alice', { capabilities: ['ai.use'] });
    bob = await createUser(admin, server, 'bob', { capabilities: ['ai.use'] });
    nobody = await createUser(admin, server, 'nobody', { capabilities: [] });
    await admin.put('/admin/ai/settings', { enabled: true });
  });
  afterAll(() => server.close());

  const exportZip = () => zipSync({ 'conversations.json': json([gptBranches(), gptTools(), claudeChat(), 42, { nonsense: true }]), 'file-1.png': new Uint8Array(10) });
  const preview = (c: Client, data: Uint8Array, name = 'chatgpt-export.zip') => c.req('POST', `/ai/import/preview?name=${encodeURIComponent(name)}`, Buffer.from(data));
  async function finished(c: Client, id: string) {
    let job: any;
    await waitFor(async () => {
      job = (await c.get(`/ai/import/jobs/${id}`)).body.job;
      return job.status !== 'running';
    }, 10_000);
    return job;
  }

  it('previews, imports into a new folder with tags, and skips duplicates the second time', async () => {
    const p = await preview(alice, exportZip());
    expect(p.status).toBe(200);
    const pv = p.body.preview;
    // 42 is no object (skipped by the reader), { nonsense } is broken.
    expect(pv).toMatchObject({ fileName: 'chatgpt-export.zip', broken: 1, more: false, retentionDays: 0 });
    expect(pv.sources.sort()).toEqual(['chatgpt', 'claude']);
    expect(pv.chats.map((c: any) => c.id).sort()).toEqual(['claude-1', 'conv-branches', 'conv-tools']);
    expect(pv.chats.find((c: any) => c.id === 'conv-branches')).toMatchObject({ messages: 5, duplicate: false, expired: false, model: 'gpt-4o' });
    // Nothing is stored before the import starts.
    expect((await alice.get('/ai/chats')).body.chats).toHaveLength(0);

    // Bob cannot use Alice's upload.
    expect((await bob.post('/ai/import', { token: pv.token, ids: ['chatgpt:conv-branches'], folder: null })).status).toBe(404);
    const start = await alice.post('/ai/import', { token: pv.token, ids: ['chatgpt:conv-branches', 'claude:claude-1'], folder: { name: 'Importiert aus ChatGPT' }, tag: true, attachmentLabel: 'Attachment not imported' });
    expect(start.status).toBe(200);
    expect((await bob.get(`/ai/import/jobs/${start.body.job.id}`)).status).toBe(404);
    const job = await finished(alice, start.body.job.id);
    expect(job).toMatchObject({ status: 'done', total: 2, done: 2, imported: 2, skipped: 0, failed: 0 });
    // The token is used up.
    expect((await alice.post('/ai/import', { token: pv.token, ids: ['chatgpt:conv-tools'], folder: null })).status).toBe(404);

    const list = await alice.get('/ai/chats');
    const folder = list.body.folders.find((f: any) => f.name === 'Importiert aus ChatGPT');
    expect(folder).toBeTruthy();
    const gpt = list.body.chats.find((c: any) => c.title === 'Holzschutz');
    expect(gpt).toMatchObject({ folderId: folder.id, tags: ['chatgpt'], updatedAt: new Date(1_700_000_500_000).toISOString() });
    expect(list.body.chats.find((c: any) => c.title === 'Regentonne').tags).toEqual(['claude']);
    const chat = (await alice.get(`/ai/chats/${gpt.id}`)).body.chat;
    expect(chat.messages).toHaveLength(5);
    expect(messagePath(chat.messages, chat.currentLeafId).map((m: any) => m.content)).toEqual(['Wie schütze ich Holz?', 'Mit Lasur.']);
    expect(chat.messages.find((m: any) => m.content === 'Mit Öl.')).toMatchObject({ role: 'assistant', modelName: 'gpt-4', modelId: null, status: 'done' });
    const claude = (await alice.get(`/ai/chats/${list.body.chats.find((c: any) => c.title === 'Regentonne').id}`)).body.chat;
    expect(claude.messages[0].content).toContain('[Attachment not imported: plan.pdf]');
    expect(claude.messages[1].reasoning).toBe('Fallrohr-Filter.');

    // Again: the imported ones are duplicates, the folder of the same name is used again.
    const again = (await preview(alice, exportZip())).body.preview;
    expect(again.chats.filter((c: any) => c.duplicate).map((c: any) => c.id).sort()).toEqual(['claude-1', 'conv-branches']);
    const job2 = await finished(alice, (await alice.post('/ai/import', { token: again.token, ids: ['chatgpt:conv-branches', 'chatgpt:conv-tools'], folder: { name: 'importiert aus chatgpt' } })).body.job.id);
    expect(job2).toMatchObject({ imported: 1, skipped: 1, folderId: folder.id });
    expect((await alice.get('/ai/chats')).body.folders.filter((f: any) => f.name.toLowerCase() === 'importiert aus chatgpt')).toHaveLength(1);
    // A deleted import may come again.
    await alice.del(`/ai/chats/${gpt.id}`);
    expect((await preview(alice, exportZip())).body.preview.chats.find((c: any) => c.id === 'conv-branches').duplicate).toBe(false);
    await alice.del('/ai/import/preview');
  });

  it('checks rights, the folder, the file and leaves no upload behind', async () => {
    expect((await preview(nobody, exportZip())).status).toBe(403);
    expect((await nobody.get('/ai/import/jobs/x')).status).toBe(403);
    const pv = (await preview(bob, json([claudeChat('b1')]), 'conversations.json')).body.preview;
    expect((await bob.post('/ai/import', { token: pv.token, ids: ['claude:b1'], folder: { id: 'not-mine' } })).status).toBe(404);
    expect((await bob.post('/ai/import', { token: pv.token, ids: [], folder: null })).status).toBe(400);
    expect((await preview(bob, strToU8('no json'))).status).toBe(400);
    expect((await preview(bob, zipSync({ 'readme.txt': strToU8('x') }))).body.message).toContain('conversations.json');
    expect((await preview(bob, strToU8('[1, 2]'))).status).toBe(400);
    expect((await bob.req('POST', '/ai/import/preview', { x: 1 })).status).toBe(400);
    // Ask AI switched off: no import.
    await admin.put('/admin/ai/settings', { enabled: false });
    expect((await preview(bob, json([claudeChat('b2')]))).status).toBe(403);
    await admin.put('/admin/ai/settings', { enabled: true });
    // Only the waiting upload of a user is on disk.
    const fs = await import('node:fs');
    const dir = `${server.dataDir}/tmp/ai-import`;
    await bob.del('/ai/import/preview');
    await waitFor(() => !fs.existsSync(dir) || fs.readdirSync(dir).length === 0, 2000, `uploads removed: ${fs.existsSync(dir) && fs.readdirSync(dir)}`);
  });

  it('chats older than the retention period are marked and not imported', async () => {
    const carol = await createUser(admin, server, 'carol', { capabilities: ['ai.use'] });
    await admin.put('/admin/ai/settings', { retentionDays: 30 });
    try {
      const fresh = { ...claudeChat('fresh'), updated_at: new Date().toISOString(), created_at: new Date().toISOString() };
      const pv = (await preview(carol, json([claudeChat('old'), fresh]))).body.preview;
      expect(pv.retentionDays).toBe(30);
      expect(Object.fromEntries(pv.chats.map((c: any) => [c.id, c.expired]))).toEqual({ old: true, fresh: false });
      const job = await finished(carol, (await carol.post('/ai/import', { token: pv.token, ids: ['claude:old', 'claude:fresh'], folder: null })).body.job.id);
      expect(job).toMatchObject({ imported: 1, skipped: 1 });
    } finally {
      await admin.put('/admin/ai/settings', { retentionDays: 0 });
    }
  });

  it('M2: two previews of the same user at once leave one upload behind, not two', async () => {
    const erin = await createUser(admin, server, 'erin', { capabilities: ['ai.use'] });
    const fs = await import('node:fs');
    const dir = `${server.dataDir}/tmp/ai-import`;
    const before = fs.existsSync(dir) ? fs.readdirSync(dir).length : 0;
    const big = json(Array.from({ length: 400 }, (_, i) => claudeChat(`e${i}`)));
    const answers = await Promise.all([preview(erin, big), preview(erin, big), preview(erin, big)]);
    const ok = answers.filter((a) => a.status === 200);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    expect(answers.every((a) => a.status === 200 || a.status === 429)).toBe(true);
    // Only the last finished preview's file waits (the others are gone).
    await waitFor(() => fs.readdirSync(dir).length === before + 1, 2000, 'one upload of erin');
    // The newest token works.
    const last = ok.at(-1)!.body.preview;
    await erin.del('/ai/import/preview');
    await waitFor(() => fs.readdirSync(dir).length === before, 2000, 'upload removed');
    expect(last.chats).toHaveLength(400);
  });

  it('the same id in a ChatGPT and a Claude export are two chats', async () => {
    const fay = await createUser(admin, server, 'fay', { capabilities: ['ai.use'] });
    const pv = (await preview(fay, json([gptBranches('same'), claudeChat('same')]))).body.preview;
    expect(pv.chats.map((c: any) => `${c.source}:${c.id}`).sort()).toEqual(['chatgpt:same', 'claude:same']);
    const job = await finished(fay, (await fay.post('/ai/import', { token: pv.token, ids: ['chatgpt:same', 'claude:same'], folder: null })).body.job.id);
    expect(job).toMatchObject({ imported: 2, skipped: 0, failed: 0 });
    // Only the chosen source.
    const pv2 = (await preview(fay, json([gptBranches('other'), claudeChat('other')]))).body.preview;
    const job2 = await finished(fay, (await fay.post('/ai/import', { token: pv2.token, ids: ['claude:other'], folder: null })).body.job.id);
    expect(job2).toMatchObject({ imported: 1 });
    expect((await fay.get('/ai/chats')).body.chats.filter((c: any) => c.title === 'Holzschutz')).toHaveLength(1);
  });

  it('M3: what an import stores is never more text than the uploaded JSON', async () => {
    const gil = await createUser(admin, server, 'gil', { capabilities: ['ai.use'] });
    const mapping: Record<string, unknown> = {};
    for (let i = 0; i < 60; i++)
      mapping[`n${i}`] = node(`n${i}`, i ? `n${i - 1}` : null, [], { author: { role: i % 2 ? 'assistant' : 'user' }, content: { content_type: 'text', parts: ['x'] }, metadata: { attachments: Array.from({ length: 200 }, () => ({})) } });
    const data = json([{ id: 'amp', mapping }]);
    const pv = (await preview(gil, data)).body.preview;
    await finished(gil, (await gil.post('/ai/import', { token: pv.token, ids: ['chatgpt:amp'], folder: null, attachmentLabel: 'L'.repeat(80) })).body.job.id);
    const stored = server.services.db.get<{ n: number }>("SELECT COALESCE(SUM(length(m.content) + length(m.reasoning)), 0) AS n FROM ai_messages m JOIN ai_chats c ON c.id = m.chat_id JOIN users u ON u.id = c.user_id WHERE u.username = 'gil'")!.n;
    expect(stored).toBeLessThanOrEqual(data.length);
  });

  it('a failing preview does not lock the user out', async () => {
    const hal = await createUser(admin, server, 'hal', { capabilities: ['ai.use'] });
    const fs = await import('node:fs');
    const dir = `${server.dataDir}/tmp/ai-import`;
    fs.rmSync(dir, { recursive: true, force: true });
    // A file where the folder should be: creating the folder fails.
    fs.writeFileSync(dir, 'x');
    try {
      expect((await preview(hal, json([claudeChat('h1')]))).status).toBe(500);
    } finally {
      fs.rmSync(dir, { force: true });
    }
    expect((await preview(hal, json([claudeChat('h1')]))).status).toBe(200);
    await hal.del('/ai/import/preview');
  });

  it('M4 (case F): an export of thousands of tiny messages does not fill the database', async () => {
    const ivy = await createUser(admin, server, 'ivy', { capabilities: ['ai.use'] });
    const rows = (i: number) => ({ uuid: `f${i}`, chat_messages: Array.from({ length: 5000 }, (_, k) => ({ sender: k % 2 ? 'assistant' : 'human', text: 'a' })) });
    const zip = zipSync({ 'conversations.json': json(Array.from({ length: 3 }, (_, i) => rows(i))) });
    const pv = (await preview(ivy, zip)).body.preview;
    // Without the row cost: three chats with 15 000 rows to import from a few KB of ZIP.
    expect(pv.chats).toEqual([]);
    expect(pv.broken).toBe(3);
  });

  it('limits previews per user', async () => {
    const dave = await createUser(admin, server, 'dave', { capabilities: ['ai.use'] });
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) codes.push((await preview(dave, json([claudeChat(`d${i}`)]))).status);
    expect(codes.slice(0, 10).every((c) => c === 200)).toBe(true);
    expect(codes[10]).toBe(429);
  });

  it('tags: normalized, listed, searched with tag:, exported as properties, copied with the chat', async () => {
    const a = (await alice.post('/ai/chats', { title: 'Fundament' })).body.chat;
    const b = (await alice.post('/ai/chats', { title: 'Beete planen' })).body.chat;
    const before = (await alice.get(`/ai/chats/${a.id}`)).body.chat.updatedAt;
    const patched = await alice.patch(`/ai/chats/${a.id}`, { tags: ['#Garten', 'garten', 'Code Review', '123', 'true'] });
    expect(patched.body.chat.tags).toEqual(['code-review', 'garten', 'true']);
    // Tags do not move the chat in the list (like renaming).
    expect(patched.body.chat.updatedAt).toBe(before);
    await alice.patch(`/ai/chats/${b.id}`, { tags: ['garten/beete'] });
    expect((await bob.patch(`/ai/chats/${a.id}`, { tags: ['x'] })).status).toBe(404);
    expect((await alice.patch(`/ai/chats/${a.id}`, { tags: Array(51).fill('x') })).status).toBe(400);
    const listed = (await alice.get('/ai/chats')).body.chats;
    expect(listed.find((c: any) => c.id === a.id).tags).toEqual(['code-review', 'garten', 'true']);

    const hits = async (q: string) => (await alice.get(`/ai/search?limit=50&q=${encodeURIComponent(q)}`)).body.hits.map((h: any) => h.title).sort();
    expect(await hits('tag:garten')).toEqual(['Beete planen', 'Fundament']);
    expect(await hits('tag:garten/beete')).toEqual(['Beete planen']);
    expect(await hits('tag:garten fund')).toEqual(['Fundament']);
    expect(await hits('tag:gar')).toEqual([]);
    expect(await hits('tag:garten tag:code-review')).toEqual(['Fundament']);
    // Bob sees nothing of Alice's tags.
    expect((await bob.get('/ai/search?q=tag:garten')).body.hits).toEqual([]);

    const md = (await alice.get(`/ai/chats/${a.id}/export`)).body as string;
    expect(md.startsWith('---\ntags:\n  - code-review\n  - garten\n  - "true"\n---\n\n# Fundament')).toBe(true);
    const plain = (await alice.post('/ai/chats', { title: 'Ohne' })).body.chat;
    expect(((await alice.get(`/ai/chats/${plain.id}/export`)).body as string).startsWith('# Ohne')).toBe(true);
    const copy = (await alice.post(`/ai/chats/${a.id}/clone`)).body.chat;
    expect(copy.tags).toEqual(['code-review', 'garten', 'true']);
    await alice.patch(`/ai/chats/${a.id}`, { tags: [] });
    expect((await alice.get(`/ai/chats/${a.id}`)).body.chat.tags).toEqual([]);
    // Deleting a chat takes its tags along.
    await alice.del(`/ai/chats/${copy.id}`);
    expect(server.services.db.get('SELECT COUNT(*) AS n FROM ai_chat_tags WHERE chat_id = ?', copy.id)?.n).toBe(0);
  });
});
