import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { answerBlocks, createSseParser, foldAnswerBlocks, visibleAnswerText, type AiChatSearchHit, type AiMessageDTO, type AiStreamEvent } from '@vault/shared';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/** 2.18.2, package X: export with the visible answer and its sources (Q-44), sidebar search (Q-47), list order (Q-54). */

describe('visible text of an answer (Q-44)', () => {
  it('leaves out text before tool calls that folded into the steps; plain answers keep their content', () => {
    const content = 'Ich rufe vault_list auf.\n\nHier sind deine Vaults.';
    const m = {
      content,
      reasoning: '',
      reasoningMs: null,
      extra: { steps: [{ kind: 'text' as const, from: 0, to: 24 }, { kind: 'tool' as const, id: 'c1', name: 'vault_list', state: 'done' as const }, { kind: 'text' as const, from: 24, to: content.length }] },
    };
    expect(visibleAnswerText(m as never)).toBe('Hier sind deine Vaults.');
    // The blocks a view already has give the same text.
    expect(visibleAnswerText(m as never, foldAnswerBlocks(answerBlocks(m as never)))).toBe('Hier sind deine Vaults.');
    expect(visibleAnswerText({ content: 'Nur Text', reasoning: 'hm', reasoningMs: 5, extra: {} })).toBe('Nur Text');
  });
});

let server: TestServer;
let admin: Client;
let alice: Client;
let bob: Client;

async function ask(c: Client, chatId: string, body: Record<string, unknown>): Promise<AiMessageDTO> {
  const res = await fetch(`${server.url}/api/v1/ai/chats/${chatId}/messages`, { method: 'POST', headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ parentId: null, ...body }) });
  if (res.headers.get('content-type')?.includes('json')) throw new Error(await res.text());
  const events: AiStreamEvent[] = [];
  const p = createSseParser((_e, d) => events.push(JSON.parse(d)));
  p.push(await res.text());
  p.end();
  return (events.find((e) => e.type === 'done') as Extract<AiStreamEvent, { type: 'done' }>).message;
}
const newChat = async (c: Client = alice, title?: string) => (await c.post('/ai/chats', title ? { title } : {})).body.chat.id as string;
const exportOf = async (id: string) => (await alice.get(`/ai/chats/${id}/export?you=Du&assistant=KI`)).body as string;
const summary = async (id: string) => ((await alice.get('/ai/chats')).body.chats as { id: string; updatedAt: string }[]).find((c) => c.id === id) ?? ((await alice.get('/ai/chats?archived=1')).body.chats as { id: string; updatedAt: string }[]).find((c) => c.id === id);
const OLD = '2025-01-02T03:04:05.000Z';
const age = (id: string) => server.services.db.run('UPDATE ai_chats SET updated_at = ? WHERE id = ?', OLD, id);

beforeAll(async () => {
  server = await startServer({ ai: { secretKey: null, mockProvider: true } });
  const mock = `${server.url}/api/v1/_test`;
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice', { capabilities: ['ai.use'] });
  bob = await createUser(admin, server, 'bob', { capabilities: ['ai.use'] });
  const conn = (await admin.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${mock}/llm` })).body.connection;
  const models = (await admin.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
  for (const m of models) await admin.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  await admin.put('/admin/ai/settings', { rateLimitPerMinute: 600, webSearch: { enabled: true, url: `${mock}/searxng`, fetchPages: false } });
});
afterAll(() => server?.close());

describe('export and "save as note" write what the answer shows (Q-44)', () => {
  it('leaves out the text before the search and lists the sources under the answer', async () => {
    const id = await newChat();
    const msg = await ask(alice, id, { content: 'werkzeug zwischentext', webSearch: true });
    // The stored text still holds the line before the search (shown folded into the steps).
    expect(msg.content.startsWith('Ich schaue kurz nach.')).toBe(true);
    const md = await exportOf(id);
    expect(md).not.toContain('Ich schaue kurz nach.');
    expect(md).toContain('Antwort mit Werkzeug: werkzeug zwischentext [1][2]');
    expect(md).toContain('- \\[1\\] Erste Quelle – https://example.com/eins');
    expect(md).toContain('- \\[2\\] Zweite Quelle – https://example.org/zwei');
    // The sources follow the answer, before the next message.
    expect(md.indexOf('Erste Quelle')).toBeGreaterThan(md.indexOf('Antwort mit Werkzeug'));
  });

  it('leaves out "Ich rufe vault_list auf." of a tool answer', async () => {
    // The vault tools work with the rights of the user: the admin with a vault of his own.
    const reasoner = ((await admin.get('/ai/config')).body.models as { id: string; name: string }[]).find((m) => m.name.includes('mock-reasoner'))!.id;
    await admin.post('/vaults', { name: 'Notizen' });
    const id = (await admin.post('/ai/chats', { modelId: reasoner })).body.chat.id as string;
    const msg = await ask(admin, id, { content: 'ruf vault_list {"vault":"Notizen"} zwischentext' });
    expect(msg.content).toContain('Ich rufe vault_list auf.');
    const md = (await admin.get(`/ai/chats/${id}/export`)).body as string;
    expect(md).not.toContain('Ich rufe vault_list auf.');
    expect(md).toContain('Werkzeug-Antwort:');
  });

  it('an edited answer keeps its steps (tools, searches) without the folded text', async () => {
    const id = await newChat();
    const msg = await ask(alice, id, { content: 'werkzeug zwischentext', webSearch: true });
    const edited = (await alice.patch(`/ai/messages/${msg.id}`, { content: 'Neue Antwort [1]' })).body.message as AiMessageDTO;
    expect(edited.content).toBe('Neue Antwort [1]');
    expect(edited.extra.edited).toBe(true);
    const blocks = foldAnswerBlocks(answerBlocks(edited));
    expect(blocks.map((b) => b.kind)).toEqual(['thoughts', 'text']);
    expect(blocks[0].kind === 'thoughts' && blocks[0].items.map((i) => i.kind)).toEqual(['search', 'thought']);
    expect(visibleAnswerText(edited)).toBe('Neue Antwort [1]');
    expect(await exportOf(id)).toContain('Neue Antwort [1]');
  });
});

describe('sidebar search: snippet, message, archive (Q-47)', () => {
  let open = '';
  let gone = '';
  let titled = '';
  beforeAll(async () => {
    open = await newChat(alice, 'Gleich');
    await ask(alice, open, { content: 'Wie backe ich einen Zwetschgenkuchen?' });
    gone = await newChat(alice, 'Gleich');
    await ask(alice, gone, { content: 'Zwetschgenkuchen aus dem Archiv' });
    expect((await alice.patch(`/ai/chats/${gone}`, { archived: true })).status).toBe(200);
    titled = await newChat(alice, 'Zwetschgenkuchen im Titel');
    await ask(bob, await newChat(bob), { content: 'Zwetschgenkuchen von Bob' });
  });

  it('finds the message with a snippet; archived chats only in the archive', async () => {
    const hits = (await alice.get('/ai/search?q=zwetschgenkuchen&limit=30')).body.hits as AiChatSearchHit[];
    expect(hits.map((h) => h.id).sort()).toEqual([open, titled].sort());
    const hit = hits.find((h) => h.id === open)!;
    expect(hit.snippet).toContain('<mark>Zwetschgenkuchen</mark>');
    // The first message that holds the word (the question), for the jump to it.
    const chat = (await alice.get(`/ai/chats/${open}`)).body.chat as { messages: AiMessageDTO[] };
    expect(hit.messageId).toBe(chat.messages.find((m) => m.role === 'user')!.id);
    expect(hit.archived).toBe(false);
    // Found by its title only: no message to jump to.
    expect(hits.find((h) => h.id === titled)!.messageId).toBeNull();
    const archived = (await alice.get('/ai/search?q=zwetschgenkuchen&archived=1')).body.hits as AiChatSearchHit[];
    expect(archived.map((h) => [h.id, h.archived])).toEqual([[gone, true]]);
    expect(archived[0].snippet).toContain('<mark>Zwetschgenkuchen</mark> aus dem Archiv');
  });

  it('keeps the limit within bounds and the Spotlight default', async () => {
    for (let i = 0; i < 10; i++) await newChat(alice, `Pflaume ${i}`);
    expect(((await alice.get('/ai/search?q=pflaume')).body.hits as unknown[]).length).toBe(8);
    expect(((await alice.get('/ai/search?q=pflaume&limit=30')).body.hits as unknown[]).length).toBe(10);
    expect(((await alice.get('/ai/search?q=pflaume&limit=999')).body.hits as unknown[]).length).toBe(10);
    expect((await alice.get('/ai/search?q=pflaume&limit=abc')).status).toBe(200);
  });
});

describe('only new messages move a chat in the list (Q-54)', () => {
  it('renaming, moving, archiving, restoring, the model and the settings keep the time', async () => {
    const id = await newChat();
    await ask(alice, id, { content: 'Hallo' });
    const folder = (await alice.post('/ai/folders', { name: 'Ablage' })).body.folder.id as string;
    const model = ((await alice.get('/ai/config')).body.models as { id: string }[])[0].id;
    age(id);
    for (const patch of [{ title: 'Neu' }, { folderId: folder }, { folderId: null }, { archived: true }, { archived: false }, { modelId: model }, { systemPrompt: 'Kurz.' }, { params: { temperature: 0.3 } }, { pinned: true }, { pinned: false }]) {
      expect((await alice.patch(`/ai/chats/${id}`, patch)).status).toBe(200);
      expect((await summary(id))!.updatedAt, JSON.stringify(patch)).toBe(OLD);
    }
  });

  it('a new question, another answer and editing an answer count', async () => {
    const id = await newChat();
    const first = await ask(alice, id, { content: 'Hallo' });
    age(id);
    await alice.patch(`/ai/messages/${first.id}`, { content: 'Korrigiert' });
    expect((await summary(id))!.updatedAt).not.toBe(OLD);
    age(id);
    await ask(alice, id, { parentId: first.id, content: 'Noch was' });
    expect((await summary(id))!.updatedAt).not.toBe(OLD);
  });
});

describe('review of package X', () => {
  let seq = 0;
  /** A message written straight into the database (exact trees, steps and sources). */
  const put = (chatId: string, parentId: string | null, role: 'user' | 'assistant', content: string, extra: Record<string, unknown> = {}) => {
    const id = `msg-x-${++seq}`;
    server.services.db.run(
      `INSERT INTO ai_messages (id, chat_id, parent_id, role, content, model_id, model_name, attachments_json, status, error, tokens_in, tokens_out, duration_ms, extra_json, created_at)
       VALUES (?, ?, ?, ?, ?, NULL, NULL, '[]', 'done', NULL, NULL, NULL, NULL, ?, ?)`,
      id, chatId, parentId, role, content, JSON.stringify(extra), new Date(Date.UTC(2026, 9, 1, 0, 0, seq)).toISOString(),
    );
    return id;
  };
  /** An answer with a line before a tool call, folded into its steps once the final text follows. */
  const folded = (before: string, after: string) => ({
    content: `${before}\n\n${after}`,
    extra: { steps: [{ kind: 'text', from: 0, to: before.length }, { kind: 'tool', id: 'c1', source: 'vault', sourceName: 'Vault', tool: 'vault_list', args: '{}', state: 'done' }, { kind: 'text', from: before.length, to: before.length + 2 + after.length }] },
  });
  const leaf = (chatId: string, id: string) => server.services.db.run('UPDATE ai_chats SET current_leaf_id = ? WHERE id = ?', id, chatId);
  const search = async (q: string) => (await alice.get(`/ai/search?q=${encodeURIComponent(q)}&limit=50`)).body.hits as AiChatSearchHit[];

  it('a hit points to the matching message on the visible path, the snippet comes from the shown text', async () => {
    const id = await newChat(alice, 'Bäume');
    const q1 = put(id, null, 'user', 'Frage Holunder alt');
    put(id, q1, 'assistant', 'Alte Antwort');
    const q2 = put(id, null, 'user', 'Frage Holunder neu');
    const a = folded('Ich prüfe Holunder kurz.', 'Der Holunder blüht im Juni.');
    const a2 = put(id, q2, 'assistant', a.content, a.extra);
    leaf(id, a2);
    // The older question also matches, but lies beside the visible path.
    expect((await search('holunder')).find((h) => h.id === id)!.messageId).toBe(q2);
    const bluht = (await search('blüht')).find((h) => h.id === id)!;
    expect(bluht.messageId).toBe(a2);
    expect(bluht.snippet).toContain('<mark>blüht</mark>');
    expect(bluht.snippet).not.toContain('prüfe');
    // Only in the folded line: still the answer (nothing better), the snippet from the stored text.
    expect((await search('prüfe holunder')).find((h) => h.id === id)!.messageId).toBe(a2);

    const y = await newChat(alice, 'Linden');
    const yq = put(y, null, 'user', 'Was blüht spät?');
    const b = folded('Ich schaue Linde nach.', 'Die Linde blüht spät.');
    leaf(y, put(y, yq, 'assistant', b.content, b.extra));
    const linde = (await search('linde')).find((h) => h.id === y)!;
    expect(linde.snippet.startsWith('Die <mark>Linde</mark>')).toBe(true);
    expect(linde.snippet).not.toContain('schaue');
  });

  it('escapes Markdown in the titles of sources', async () => {
    const id = await newChat(alice, 'Quellen');
    const q = put(id, null, 'user', 'Frage');
    const sources = [{ n: 1, title: 'Fish *&* [Chips] #1 <b> | `x` _y_ !z \\ ok', url: 'https://example.com/a', snippet: '', fetched: false }];
    leaf(id, put(id, q, 'assistant', 'Siehe [1].', { sources }));
    expect(await exportOf(id)).toContain('- \\[1\\] Fish \\*&\\* \\[Chips\\] \\#1 \\<b\\> \\| \\`x\\` \\_y\\_ \\!z \\\\ ok – https://example.com/a');
  });
});
