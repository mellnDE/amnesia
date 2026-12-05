import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AiAttachment, AiChatDTO, AiChatForks, AiChatSummary } from '@vault/shared';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/**
 * 2.25 (C1): forks. "Forken" copies the visible path of a chat, "Ab hier forken" the path up to a message; the fork
 * belongs to the caller, remembers its original (`ai_chat_forks`) and shows up in the fork bar. Files: own library
 * files are linked, someone else's are copied into the caller's library (limit applies), others byte by byte.
 */

describe('forks (C1)', () => {
  let srv: TestServer;
  let owner: Client;
  let bob: Client;

  beforeAll(async () => {
    srv = await startServer({ ai: { secretKey: null, mockProvider: true } });
    owner = await setupAdmin(srv);
    const conn = (await owner.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${srv.url}/api/v1/_test/llm` })).body.connection;
    const models = (await owner.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
    for (const m of models) await owner.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
    await owner.put('/admin/ai/settings', { rateLimitPerMinute: 600 });
    bob = await createUser(owner, srv, 'bob', { displayName: 'Bob Berg', capabilities: ['ai.use'] });
  });
  afterAll(async () => {
    await srv?.close();
  });

  const db = () => srv.services.db;
  const store = () => (srv.services.ai as unknown as { chatStore: { chatAccess: (u: { id: string }, c: string) => string | null; forkChat: (i: object) => AiChatDTO } }).chatStore;
  const me = async (c: Client) => (await c.get('/auth/me')).body.user.id as string;
  const chat = async (c = owner, body: Record<string, unknown> = {}) => (await c.post('/ai/chats', body)).body.chat.id as string;
  let clock = 0;
  /** Inserts messages (id, parent, role, content) with rising times; the last one becomes the current leaf unless `leaf`. */
  const add = (chatId: string, rows: [string, string | null, 'user' | 'assistant', string, string?][], leaf?: string) => {
    for (const [id, parent, role, content, attachments] of rows) {
      const at = new Date(Date.UTC(2026, 10, 7, 8, 0, 0) + clock++ * 1000).toISOString();
      db().run(
        "INSERT INTO ai_messages (id, chat_id, parent_id, role, content, attachments_json, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'done', ?)",
        id,
        chatId,
        parent,
        role,
        content,
        attachments ?? '[]',
        at,
      );
    }
    db().run('UPDATE ai_chats SET current_leaf_id = ? WHERE id = ?', leaf ?? rows[rows.length - 1][0], chatId);
  };
  const fork = async (id: string, messageId?: string, c = owner) => c.post(`/ai/chats/${id}/fork`, messageId ? { messageId } : {});
  /** A tree: q1 → a1 → (q2 → a2 | q2b → a2b); the visible path ends at a2. */
  const tree = (chatId: string, p: string) => {
    add(chatId, [
      [`${p}q1`, null, 'user', 'Wie entlüfte ich die Heizung?'],
      [`${p}a1`, `${p}q1`, 'assistant', 'Ventil eine Vierteldrehung öffnen.'],
      [`${p}q2b`, `${p}a1`, 'user', 'Andere Frage (Zweig B)'],
      [`${p}a2b`, `${p}q2b`, 'assistant', 'Antwort B'],
      [`${p}q2`, `${p}a1`, 'user', 'Und wenn er oben kalt bleibt?'],
      [`${p}a2`, `${p}q2`, 'assistant', 'Nochmal entlüften.'],
    ]);
  };

  it('forks the whole visible chat: only its path, title "· Fork 1", link, folder and tags; no goal, queue or feedback', async () => {
    const folder = (await owner.post('/ai/folders', { name: 'Haus' })).body.folder.id as string;
    const src = await chat(owner, { title: 'Heizung entlüften', folderId: folder });
    tree(src, 'w');
    await owner.patch(`/ai/chats/${src}`, { tags: ['haus/heizung'] });
    const uid = await me(owner);
    db().run("INSERT INTO ai_feedback (id, message_id, user_id, rating, created_at, updated_at) VALUES ('fb1', 'wa1', ?, 1, 't', 't')", uid);
    db().run("INSERT INTO ai_chat_goals (chat_id, user_id, goal, created_at, updated_at) VALUES (?, ?, 'Ziel', 't', 't')", src, uid);
    db().run("INSERT INTO ai_chat_queue (id, chat_id, user_id, content, created_at) VALUES ('qq1', ?, ?, 'Später', 't')", src, uid);

    const r = await fork(src);
    expect(r.status).toBe(200);
    const f = r.body.chat as AiChatDTO;
    expect(f.title).toBe('Heizung entlüften · Fork 1');
    expect(f.folderId).toBe(folder);
    expect(f.tags).toEqual(['haus/heizung']);
    expect(f.messages.map((m) => m.content)).toEqual(['Wie entlüfte ich die Heizung?', 'Ventil eine Vierteldrehung öffnen.', 'Und wenn er oben kalt bleibt?', 'Nochmal entlüften.']);
    // A linear copy with new ids; the current leaf is the copy of a2.
    // New ids are random (16 characters, may start with 'w' too); the originals are short ('wq1', 'wa1' …).
    expect(f.messages.every((m) => m.id.length === 16)).toBe(true);
    expect(f.messages.map((m) => m.parentId)).toEqual([null, f.messages[0].id, f.messages[1].id, f.messages[2].id]);
    expect(f.currentLeafId).toBe(f.messages[3].id);
    expect(f.messages.some((m) => m.feedback)).toBe(false);
    expect(f.forkOf).toMatchObject({ chatId: src, messageId: 'wa2', atMessageId: f.messages[3].id, whole: true, copied: 4, title: 'Heizung entlüften' });
    expect(f.forkCount).toBe(0);
    expect(db().get('SELECT 1 FROM ai_chat_goals WHERE chat_id = ?', f.id)).toBeUndefined();
    expect(db().get('SELECT 1 FROM ai_chat_queue WHERE chat_id = ?', f.id)).toBeUndefined();
    expect(db().get('SELECT 1 FROM ai_chat_presets WHERE chat_id = ?', f.id)).toBeUndefined();
    // The original knows it has a fork; the list carries both fields.
    expect((await owner.get(`/ai/chats/${src}`)).body.chat).toMatchObject({ forkCount: 1 });
    const list = (await owner.get('/ai/chats')).body.chats as AiChatSummary[];
    expect(list.find((c) => c.id === src)).toMatchObject({ forkCount: 1 });
    expect(list.find((c) => c.id === f.id)?.forkOf).toMatchObject({ chatId: src, whole: true, title: 'Heizung entlüften' });
    expect(list.find((c) => c.id === f.id)?.forkOf?.deleted).toBeUndefined();
    // Duplicating stays as it was: all variants, no fork link.
    const dup = (await owner.post(`/ai/chats/${src}/clone`)).body.chat as AiChatDTO;
    expect(dup.messages).toHaveLength(6);
    expect(dup.forkOf).toBeUndefined();
    expect((await owner.get(`/ai/chats/${src}`)).body.chat.forkCount).toBe(1);
  });

  it('forks from a message in another branch of the tree ("Ab hier forken")', async () => {
    const src = await chat(owner, { title: 'Baum' });
    tree(src, 'b');
    const f = (await fork(src, 'bq2b')).body.chat as AiChatDTO;
    expect(f.messages.map((m) => m.content)).toEqual(['Wie entlüfte ich die Heizung?', 'Ventil eine Vierteldrehung öffnen.', 'Andere Frage (Zweig B)']);
    expect(f.forkOf).toMatchObject({ chatId: src, messageId: 'bq2b', atMessageId: f.messages[2].id, whole: false, copied: 3 });
    // Up to the visible end counts as the whole chat.
    const g = (await fork(src, 'ba2')).body.chat as AiChatDTO;
    expect(g.forkOf).toMatchObject({ whole: true, copied: 4 });
    // A fork of a fork points to its direct source.
    const h = (await fork(f.id, f.messages[0].id)).body.chat as AiChatDTO;
    expect(h.title).toBe('Baum · Fork 1.1');
    expect(h.forkOf).toMatchObject({ chatId: f.id, copied: 1 });
    // An empty chat forks into an empty fork.
    const empty = await chat(owner, { title: 'Leer' });
    const e = (await fork(empty)).body.chat as AiChatDTO;
    expect(e.messages).toEqual([]);
    expect(e.forkOf).toMatchObject({ chatId: empty, messageId: null, atMessageId: null, copied: 0, whole: true });
  });

  it('files: own library files are linked, other files of the path copied, files of other branches left out', async () => {
    const src = await chat(owner, { title: 'Dateien' });
    const up = (await owner.req('POST', '/ai/files?name=plan.txt', Buffer.from('PLAN'))).body.file as AiAttachment;
    const res = await fetch(`${srv.url}/api/v1/ai/chats/${src}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${owner.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ parentId: null, content: 'Lies den Plan', attachments: [up.id] }),
    });
    await res.text();
    expect(db().get('SELECT 1 FROM ai_library WHERE file_id = ?', up.id)).toBeTruthy();
    const uid = await me(owner);
    // A file of the chat outside the library (bytes in the row), on the path, and one only in another branch.
    db().run("INSERT INTO ai_files (id, user_id, chat_id, name, mime, size, kind, text_content, created_at) VALUES ('plain1', ?, ?, 'notiz.txt', 'text/plain', 4, 'text', 'TEXT', 't')", uid, src);
    db().run("INSERT INTO ai_files (id, user_id, chat_id, name, mime, size, kind, text_content, created_at) VALUES ('plain2', ?, ?, 'zweig.txt', 'text/plain', 4, 'text', 'ZWEI', 't')", uid, src);
    const leaf = (await owner.get(`/ai/chats/${src}`)).body.chat.currentLeafId as string;
    const att = (id: string, name: string) => JSON.stringify([{ id, name, mime: 'text/plain', size: 4, kind: 'text' }]);
    add(src, [['fq2', leaf, 'user', 'Und die Notiz?', att('plain1', 'notiz.txt')], ['fq2b', leaf, 'user', 'Zweig', att('plain2', 'zweig.txt')]], 'fq2');

    const f = (await fork(src)).body.chat as AiChatDTO;
    const atts = f.messages.flatMap((m) => m.attachments);
    expect(atts.map((a) => a.name).sort()).toEqual(['notiz.txt', 'plan.txt']);
    // The library file is the same one, now used in the fork too.
    expect(atts.find((a) => a.name === 'plan.txt')!.id).toBe(up.id);
    expect(db().get('SELECT 1 FROM ai_file_uses WHERE file_id = ? AND chat_id = ?', up.id, f.id)).toBeTruthy();
    // The other file is a copy belonging to the fork.
    const copy = atts.find((a) => a.name === 'notiz.txt')!;
    expect(copy.id).not.toBe('plain1');
    expect(db().get('SELECT chat_id, text_content FROM ai_files WHERE id = ?', copy.id)).toMatchObject({ chat_id: f.id, text_content: 'TEXT' });
    expect(db().get<{ n: number }>("SELECT COUNT(*) AS n FROM ai_files WHERE name = 'zweig.txt'")!.n).toBe(1);
    expect(db().get<{ n: number }>("SELECT COUNT(*) AS n FROM ai_files WHERE name = 'plan.txt'")!.n).toBe(1);
  });

  it('someone else’s chat (Paket B hook): library files into the caller’s library within the limit, no tags, folder or instructions', async () => {
    const src = await chat(owner, { title: 'Geteilt' });
    await owner.patch(`/ai/chats/${src}`, { tags: ['privat'], systemPrompt: 'Geheime Anweisung' });
    const up = (await owner.req('POST', '/ai/files?name=gross.txt', Buffer.from('GROSS'))).body.file as AiAttachment;
    const ownerId = await me(owner);
    const bobId = await me(bob);
    db().run('INSERT INTO ai_library (file_id, origin, created_at) VALUES (?, ?, ?)', up.id, 'upload', 't');
    db().run('UPDATE ai_files SET chat_id = ?, size = ? WHERE id = ?', src, 2 * 1024 * 1024, up.id);
    add(src, [
      ['xq1', null, 'user', 'Frage mit Datei', JSON.stringify([{ ...up, size: 2 * 1024 * 1024 }])],
      ['xa1', 'xq1', 'assistant', 'Antwort'],
    ]);
    db().run(`UPDATE ai_messages SET extra_json = '{"context":{"vaultId":"v","path":"Geheim.md"}}' WHERE id = 'xa1'`);
    // Today only the owner reads a chat: 404 for bob.
    expect((await fork(src, undefined, bob)).status).toBe(404);
    // Paket B makes shared chats readable through `chatAccess`; simulate that.
    const s = store();
    const before = s.chatAccess;
    s.chatAccess = (u, c) => (c === src && u.id === bobId ? 'viewer' : before.call(s, u, c));
    try {
      await owner.put('/admin/ai/settings', { files: { libraryMaxMb: 1 } });
      const full = await fork(src, undefined, bob);
      expect(full.status).toBe(400);
      expect(full.body.message).toMatch(/Speicherplatz/);
      expect(db().get<{ n: number }>("SELECT COUNT(*) AS n FROM ai_chats WHERE title = 'Geteilt · Fork 1'")!.n).toBe(0);
      await owner.put('/admin/ai/settings', { files: { libraryMaxMb: 0 } });
      const r = await fork(src, undefined, bob);
      expect(r.status).toBe(200);
      const f = r.body.chat as AiChatDTO;
      expect(f).toMatchObject({ title: 'Geteilt · Fork 1', folderId: null, tags: [], systemPrompt: '' });
      expect(f.forkOf).toMatchObject({ chatId: src, title: 'Geteilt' });
      const a = f.messages[0].attachments[0];
      expect(a.id).not.toBe(up.id);
      expect(db().get('SELECT user_id, chat_id FROM ai_files WHERE id = ?', a.id)).toMatchObject({ user_id: bobId, chat_id: f.id });
      expect(db().get('SELECT origin FROM ai_library WHERE file_id = ?', a.id)).toMatchObject({ origin: 'upload' });
      expect(db().get('SELECT 1 FROM ai_file_uses WHERE file_id = ? AND chat_id = ?', a.id, f.id)).toBeTruthy();
      // Note contexts of someone else's chat stay behind until Paket B's cleaned view.
      expect(f.messages[1].extra).toEqual({});
      // The owner's file is untouched.
      expect(db().get('SELECT user_id FROM ai_files WHERE id = ?', up.id)).toMatchObject({ user_id: ownerId });

      // Fork bar: the owner sees bob's fork with name and date only.
      const mine = (await fork(src)).body.chat as AiChatDTO;
      const bar = (await owner.get(`/ai/chats/${src}/forks`)).body as AiChatForks;
      expect(bar.original).toMatchObject({ id: src, title: 'Geteilt', current: true, mine: true });
      expect(bar.forks).toHaveLength(2);
      const bobs = bar.forks.find((x) => !x.mine)!;
      expect(bobs).toEqual({ id: null, owner: { id: bobId, name: 'Bob Berg' }, createdAt: expect.any(String), current: false, mine: false, whole: true, copied: 2, path: '1' });
      expect(bar.forks.find((x) => x.mine)).toMatchObject({ id: mine.id, title: 'Geteilt · Fork 2', path: '2' });
      // From the fork the bar is the same family, the fork marked current.
      const fromFork = (await owner.get(`/ai/chats/${mine.id}/forks`)).body as AiChatForks;
      expect(fromFork.original).toMatchObject({ id: src, current: false });
      expect(fromFork.forks.find((x) => x.current)?.id).toBe(mine.id);
    } finally {
      s.chatAccess = before;
    }
    // Access gone (share removed): bob's fork stays his; the original only with id and owner, no title, no other forks.
    const bobFork = ((await bob.get('/ai/chats')).body.chats as AiChatSummary[]).find((c) => c.title === 'Geteilt · Fork 1')!;
    expect(bobFork.forkOf).toMatchObject({ chatId: src });
    expect(bobFork.forkOf?.title).toBeUndefined();
    const bar = (await bob.get(`/ai/chats/${bobFork.id}/forks`)).body as AiChatForks;
    expect(bar.original).toMatchObject({ id: src, owner: { id: ownerId } });
    expect(bar.original?.title).toBeUndefined();
    expect(bar.forks.map((x) => x.id)).toEqual([bobFork.id]);
  });

  it('R3-CV01: files of a temporary chat count against the limit when forked or duplicated (Gegenprüfung Welle 1)', async () => {
    const bobId = await me(bob);
    const src = await chat(bob, { title: 'Flüchtig', temporary: true });
    expect(db().get('SELECT temporary FROM ai_chats WHERE id = ?', src)).toMatchObject({ temporary: 1 });
    // A file of the temporary chat outside the library (uploads there skip the limit, F1-12): 2 MB.
    db().run("INSERT INTO ai_files (id, user_id, chat_id, name, mime, size, kind, text_content, created_at) VALUES ('tmp1', ?, ?, 'gross.txt', 'text/plain', ?, 'text', 'X', 't')", bobId, src, 2 * 1024 * 1024);
    add(src, [
      ['tq1', null, 'user', 'Mit Datei', JSON.stringify([{ id: 'tmp1', name: 'gross.txt', mime: 'text/plain', size: 2 * 1024 * 1024, kind: 'text' }])],
      ['ta1', 'tq1', 'assistant', 'Antwort'],
    ]);
    const libBefore = db().get<{ n: number }>('SELECT COUNT(*) AS n FROM ai_library l JOIN ai_files f ON f.id = l.file_id WHERE f.user_id = ?', bobId)!.n;
    await owner.put('/admin/ai/settings', { files: { libraryMaxMb: 1 } });
    try {
      for (const r of [await fork(src, undefined, bob), await bob.post(`/ai/chats/${src}/clone`)]) {
        expect(r.status).toBe(400);
        expect(r.body.message).toMatch(/Speicherplatz/);
      }
      expect(db().get<{ n: number }>('SELECT COUNT(*) AS n FROM ai_library l JOIN ai_files f ON f.id = l.file_id WHERE f.user_id = ?', bobId)!.n).toBe(libBefore);
      await owner.put('/admin/ai/settings', { files: { libraryMaxMb: 0 } });
      expect((await fork(src, undefined, bob)).status).toBe(200);
      expect((await bob.post(`/ai/chats/${src}/clone`)).status).toBe(200);
    } finally {
      await owner.put('/admin/ai/settings', { files: { libraryMaxMb: 0 } });
    }
  });

  it('someone else’s chat: 404 for fork and fork bar', async () => {
    const src = await chat(owner, { title: 'Privat' });
    tree(src, 'p');
    expect((await fork(src, undefined, bob)).status).toBe(404);
    expect((await fork(src, 'pq1', bob)).status).toBe(404);
    expect((await bob.get(`/ai/chats/${src}/forks`)).status).toBe(404);
    expect((await fork('gibt-es-nicht')).status).toBe(404);
  });

  it('deleting the original keeps the fork: "Original gelöscht"', async () => {
    const src = await chat(owner, { title: 'Weg' });
    tree(src, 'd');
    const f = (await fork(src)).body.chat as AiChatDTO;
    const g = (await fork(src, 'dq1')).body.chat as AiChatDTO;
    expect((await owner.del(`/ai/chats/${src}`)).status).toBe(200);
    const after = (await owner.get(`/ai/chats/${f.id}`)).body.chat as AiChatDTO;
    expect(after.messages).toHaveLength(4);
    expect(after.forkOf).toMatchObject({ chatId: null, deleted: true, copied: 4 });
    expect(after.forkOf?.title).toBeUndefined();
    const bar = (await owner.get(`/ai/chats/${f.id}/forks`)).body as AiChatForks;
    expect(bar.original).toBeUndefined();
    expect(bar.forks.map((x) => x.id)).toEqual([f.id]);
    // Deleting a fork lowers the count of its original.
    const src2 = await chat(owner, { title: 'Zwei' });
    tree(src2, 'e');
    const h = (await fork(src2)).body.chat as AiChatDTO;
    await fork(src2);
    expect((await owner.get(`/ai/chats/${src2}`)).body.chat.forkCount).toBe(2);
    await owner.del(`/ai/chats/${h.id}`);
    expect((await owner.get(`/ai/chats/${src2}`)).body.chat.forkCount).toBe(1);
    expect(g.id).toBeTruthy();
  });

  it('a chat without forks has an empty bar', async () => {
    const c = await chat(owner, { title: 'Allein' });
    expect((await owner.get(`/ai/chats/${c}/forks`)).body).toEqual({ forks: [] });
    expect((await owner.post(`/ai/chats/${c}/fork`, { messageId: 'x', extra: 1 })).status).toBe(400);
  });

  it('performance: forking a chat with 2 000 messages takes under a second', async () => {
    const src = await chat(owner, { title: 'Lang' });
    const rows: [string, string | null, 'user' | 'assistant', string][] = [];
    for (let i = 0; i < 2000; i++) rows.push([`l${i}`, i ? `l${i - 1}` : null, i % 2 ? 'assistant' : 'user', `Nachricht ${i} ${'x'.repeat(400)}`]);
    db().transaction(() => add(src, rows));
    const t0 = performance.now();
    const r = await fork(src);
    const ms = performance.now() - t0;
    expect(r.status).toBe(200);
    expect(r.body.chat.messages).toHaveLength(2000);
    console.log(`[forks] fork of 2000 messages: ${ms.toFixed(0)} ms`);
    expect(ms).toBeLessThan(1000);
    const half = performance.now();
    const p = await fork(src, 'l999');
    expect(p.body.chat.messages).toHaveLength(1000);
    expect(performance.now() - half).toBeLessThan(1000);
    // The list stays one statement (fork columns joined in): 2 000 more chats, every second one a fork.
    const uid = await me(owner);
    db().transaction(() => {
      for (let i = 0; i < 2000; i++) {
        db().run("INSERT INTO ai_chats (id, user_id, title, created_at, updated_at) VALUES (?, ?, ?, '2026-01-01', '2026-01-01')", `pl${i}`, uid, `Liste ${i}`);
        if (i % 2) db().run("INSERT INTO ai_chat_forks (chat_id, source_chat_id, source_message_id, source_user_id, created_at) VALUES (?, ?, NULL, ?, 't')", `pl${i}`, `pl${i - 1}`, uid);
      }
    });
    const t1 = performance.now();
    const list = (await owner.get('/ai/chats?limit=5000')).body.chats as AiChatSummary[];
    const ms1 = performance.now() - t1;
    expect(list.length).toBeGreaterThan(2000);
    expect(list.find((c) => c.id === src)?.forkCount).toBe(2);
    expect(list.find((c) => c.id === 'pl0')?.forkCount).toBe(1);
    expect(list.find((c) => c.id === 'pl1')?.forkOf).toMatchObject({ chatId: 'pl0', title: 'Liste 0' });
    console.log(`[forks] chat list with ${list.length} chats: ${ms1.toFixed(0)} ms`);
    expect(ms1).toBeLessThan(1000);
  });
});
