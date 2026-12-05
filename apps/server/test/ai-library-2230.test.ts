import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { libraryType, type AiAttachment, type AiLibraryPage, type UserDTO } from '@vault/shared';
import { Database, MIGRATIONS } from '../src/db.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/**
 * 2.23 (Paket D): the file library "Dateien" – files outlive their chat (not in temporary chats), the sweep and the
 * retention leave them, they are used in other chats (also as inputs of code runs), deleting removes them from every
 * message, other users get nothing; list with counts, filters and order; files shown by show_files join, hidden ones not.
 */

describe('migration ai_file_library: existing files', () => {
  it('marks uploads, pictures, files of answers and of folders’ knowledge, and fills in their chats', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lib-mig-'));
    const file = path.join(dir, 'db.sqlite');
    const at = MIGRATIONS.findIndex((m) => m.includes('CREATE TABLE IF NOT EXISTS ai_file_uses'));
    expect(at).toBeGreaterThan(0);
    const raw = new DatabaseSync(file);
    raw.exec('PRAGMA foreign_keys = ON');
    for (const m of MIGRATIONS.slice(0, at)) raw.exec(m);
    raw.exec(`PRAGMA user_version = ${at}`);
    const t = '2026-01-01T00:00:00.000Z';
    raw.exec(`
      INSERT INTO users (id, username, display_name, password_hash, created_at) VALUES ('u1', 'u1', 'U', 'x', '${t}');
      INSERT INTO ai_chats (id, user_id, title, created_at, updated_at) VALUES ('c1', 'u1', 'Eins', '${t}', '${t}'), ('c2', 'u1', 'Zwei', '${t}', '${t}');
      INSERT INTO ai_chats (id, user_id, title, temporary, created_at, updated_at) VALUES ('ct', 'u1', 'Temp', 1, '${t}', '${t}');
      INSERT INTO ai_folders (id, user_id, name, created_at) VALUES ('fo', 'u1', 'Projekt', '${t}');
      INSERT INTO ai_files (id, user_id, chat_id, name, mime, size, kind, created_at) VALUES
        ('up', 'u1', 'c1', 'a.txt', 'text/plain', 1, 'text', '${t}'),
        ('tool', 'u1', 'c1', 'chart.png', 'image/webp', 1, 'image', '${t}'),
        ('pic', 'u1', NULL, 'bild.png', 'image/png', 1, 'image', '${t}'),
        ('kn', 'u1', NULL, 'wissen.md', 'text/plain', 1, 'text', '${t}'),
        ('unsent', 'u1', NULL, 'b.txt', 'text/plain', 1, 'text', '${t}'),
        ('mask', 'u1', 'c1', 'maske.png', 'image/png', 1, 'file', '${t}'),
        ('tmp', 'u1', 'ct', 't.txt', 'text/plain', 1, 'text', '${t}');
      INSERT INTO ai_images (file_id, user_id, prompt, created_at) VALUES ('pic', 'u1', 'Berg', '${t}');
      INSERT INTO ai_folder_knowledge (id, folder_id, kind, file_id, created_at) VALUES ('k1', 'fo', 'file', 'kn', '${t}');
      INSERT INTO ai_messages (id, chat_id, role, content, attachments_json, created_at) VALUES
        ('m1', 'c1', 'user', 'x', '[{"id":"up","name":"a.txt","mime":"text/plain","size":1,"kind":"text"}]', '${t}'),
        ('m2', 'c1', 'assistant', 'y', '[{"id":"tool","name":"chart.png","mime":"image/webp","size":1,"kind":"image"}]', '${t}'),
        ('m3', 'c2', 'user', 'z', '[{"id":"up","name":"a.txt","mime":"text/plain","size":1,"kind":"text"}]', '${t}'),
        ('m4', 'ct', 'user', 'z', '[{"id":"tmp","name":"t.txt","mime":"text/plain","size":1,"kind":"text"}]', '${t}'),
        ('m5', 'c1', 'user', 'kaputt', 'nicht json', '${t}');
    `);
    raw.close();
    const db = new Database(file);
    const rows = Object.fromEntries(db.all<{ file_id: string; origin: string }>('SELECT file_id, origin FROM ai_library').map((r) => [r.file_id, r.origin]));
    // Not in the library: the upload never sent, the mask, the file of the temporary chat.
    expect(rows).toEqual({ up: 'upload', tool: 'ai', pic: 'ai', kn: 'upload' });
    expect(db.all<{ file_id: string; chat_id: string }>('SELECT file_id, chat_id FROM ai_file_uses ORDER BY file_id, chat_id').map((r) => `${r.file_id}@${r.chat_id}`)).toEqual(['tool@c1', 'up@c1', 'up@c2']);
    // Safe to run again (tests and restarts replay migrations).
    db.raw.exec(MIGRATIONS[at]);
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM ai_library')!.n).toBe(4);
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('libraryType', () => {
  it('sorts files into the chips', () => {
    expect(libraryType('a.png', 'image/webp', 'image')).toBe('image');
    expect(libraryType('Bericht.docx')).toBe('document');
    expect(libraryType('Vertrag.pdf', 'application/pdf', 'text')).toBe('document');
    expect(libraryType('alt.doc')).toBe('document');
    expect(libraryType('Umsatz.xlsx')).toBe('table');
    expect(libraryType('alt.xls')).toBe('table');
    expect(libraryType('daten.csv')).toBe('table');
    expect(libraryType('Folien.pptx')).toBe('presentation');
    expect(libraryType('alt.ppt')).toBe('presentation');
    expect(libraryType('analyse.py')).toBe('code');
    expect(libraryType('notiz.txt')).toBe('code');
    expect(libraryType('Seite – example.com', 'text/html', 'text')).toBe('code');
    expect(libraryType('archiv.zip')).toBe('other');
    expect(libraryType('blob.bin')).toBe('other');
  });
});

describe('library in a running server', () => {
  let srv: TestServer;
  let owner: Client;
  let bob: Client;
  let user: UserDTO;

  beforeAll(async () => {
    srv = await startServer({ ai: { secretKey: null, mockProvider: true } });
    owner = await setupAdmin(srv);
    const conn = (await owner.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${srv.url}/api/v1/_test/llm` })).body.connection;
    const models = (await owner.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
    for (const m of models) await owner.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
    await owner.put('/admin/ai/settings', { rateLimitPerMinute: 600 });
    bob = await createUser(owner, srv, 'bob', { capabilities: ['ai.use'] });
    user = (await owner.get('/auth/me')).body.user;
  });
  afterAll(async () => {
    await srv?.close();
  });

  const db = () => srv.services.db;
  const ai = () => srv.services.ai as unknown as { fileStore: any; cleanup: () => void };
  const chat = async (c = owner, body: Record<string, unknown> = {}) => (await c.post('/ai/chats', body)).body.chat.id as string;
  const upload = async (name: string, data: string | Buffer, c = owner) => (await c.req('POST', `/ai/files?name=${encodeURIComponent(name)}`, Buffer.isBuffer(data) ? data : Buffer.from(data))).body.file as AiAttachment;
  /** Sends a question with attachments and reads the answer to its end. */
  const send = async (chatId: string, attachments: string[], c = owner) => {
    const res = await fetch(`${srv.url}/api/v1/ai/chats/${chatId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ parentId: null, content: 'Hallo', attachments }),
    });
    await res.text();
    return res.status;
  };
  const row = (id: string) => db().get<{ chat_id: string | null; library: number; name: string }>('SELECT chat_id, id IN (SELECT file_id FROM ai_library) AS library, name FROM ai_files WHERE id = ?', id);
  const uses = (id: string) => db().all<{ chat_id: string }>('SELECT chat_id FROM ai_file_uses WHERE file_id = ? ORDER BY created_at', id).map((r) => r.chat_id);
  const lib = async (q = '', c = owner) => (await c.get(`/ai/library${q}`)).body as AiLibraryPage;

  it('an upload joins the library when sent; it stays when its chat is deleted and is used in another chat', async () => {
    const a = await chat();
    const b = await chat();
    const f = await upload('bericht.txt', 'INHALT-1');
    expect(row(f.id)).toMatchObject({ chat_id: null, library: 0 });
    expect(await send(a, [f.id])).toBe(200);
    expect(row(f.id)).toMatchObject({ chat_id: a, library: 1 });
    // Reused in a second chat: allowed, the file does not move, a use is noted.
    expect(await send(b, [f.id])).toBe(200);
    expect(row(f.id)?.chat_id).toBe(a);
    expect(uses(f.id).sort()).toEqual([a, b].sort());
    // The second chat's code runs get it as input.
    const inputs = ai().fileStore.chatInputs(user, b) as { name: string; data: Buffer }[];
    expect(inputs.map((i) => [i.name, i.data.toString()])).toEqual([['bericht.txt', 'INHALT-1']]);
    const files = (await owner.get(`/ai/chats/${b}/files`)).body.files;
    expect(files.uploaded.map((x: AiAttachment) => x.id)).toEqual([f.id]);
    // Deleting the first chat keeps the file (without chat), still used in the second.
    expect((await owner.del(`/ai/chats/${a}`)).status).toBe(200);
    expect(row(f.id)).toMatchObject({ chat_id: null, library: 1 });
    const entry = (await lib()).files.find((x) => x.id === f.id)!;
    expect(entry).toMatchObject({ source: 'uploaded', type: 'code', chatCount: 1 });
    expect(entry.chats.map((c) => c.id)).toEqual([b]);
    // Removing it in the chat only ends the use; the library keeps it.
    expect((await owner.del(`/ai/chats/${b}/files/${f.id}`)).status).toBe(200);
    expect(row(f.id)?.library).toBe(1);
    expect(uses(f.id)).toEqual([]);
    expect((await owner.req('GET', `/ai/files/${f.id}`, undefined, true)).body.toString()).toBe('INHALT-1');
  });

  it('a temporary chat leaves nothing behind', async () => {
    const tmp = await chat(owner, { temporary: true });
    const f = await upload('temp.txt', 'weg');
    expect(await send(tmp, [f.id])).toBe(200);
    expect(row(f.id)).toMatchObject({ chat_id: tmp, library: 0 });
    await owner.del(`/ai/chats/${tmp}`);
    expect(row(f.id)).toBeUndefined();
  });

  it('the sweep and the retention leave library files; unsent uploads go', async () => {
    const keep = await upload('bleibt.txt', 'x');
    const c = await chat();
    await send(c, [keep.id]);
    const unsent = await upload('ungesendet.txt', 'y');
    // Retention of one day: the chat is old, it goes – the file stays.
    await owner.put('/admin/ai/settings', { retentionDays: 1 });
    const old = '2020-01-01T00:00:00.000Z';
    db().run('UPDATE ai_chats SET updated_at = ? WHERE id = ?', old, c);
    db().run('UPDATE ai_files SET created_at = ? WHERE id IN (?, ?)', old, keep.id, unsent.id);
    ai().cleanup();
    await owner.put('/admin/ai/settings', { retentionDays: 0 });
    expect(db().get('SELECT 1 FROM ai_chats WHERE id = ?', c)).toBeUndefined();
    expect(row(keep.id)).toMatchObject({ chat_id: null, library: 1 });
    expect(row(unsent.id)).toBeUndefined();
    // A second sweep still keeps it.
    ai().cleanup();
    expect(row(keep.id)).toBeDefined();
  });

  it('deleting removes a file from every message, the disk and the list; the messages say so', async () => {
    const a = await chat();
    const b = await chat();
    const f = await upload('loeschen.txt', 'L');
    await send(a, [f.id]);
    await send(b, [f.id]);
    const preview = path.join(srv.dataDir, 'ai-files', `${f.id}.preview.json`);
    fs.writeFileSync(preview, '{}');
    const u = (await owner.post('/ai/library/uses', { ids: [f.id] })).body;
    expect(u.chatCount).toBe(2);
    const r = await owner.req('DELETE', '/ai/library', { ids: [f.id, 'unbekannt'] });
    expect(r.body.deleted).toEqual([f.id]);
    expect(row(f.id)).toBeUndefined();
    expect(fs.existsSync(preview)).toBe(false);
    expect(fs.existsSync(path.join(srv.dataDir, 'ai-files', `${f.id}.orig`))).toBe(false);
    for (const c of [a, b]) {
      const msgs = (await owner.get(`/ai/chats/${c}`)).body.chat.messages as { role: string; attachments: AiAttachment[]; extra: { filesDeleted?: string[] } }[];
      const q = msgs.find((m) => m.role === 'user')!;
      expect(q.attachments).toEqual([]);
      expect(q.extra.filesDeleted).toEqual(['loeschen.txt']);
    }
    expect((await lib()).files.some((x) => x.id === f.id)).toBe(false);
  });

  it('another user gets nothing: no list entry, no rename, no delete, no sending, no zip', async () => {
    const f = await upload('privat.txt', 'GEHEIM');
    await send(await chat(), [f.id]);
    expect((await lib('', bob)).files.some((x) => x.id === f.id)).toBe(false);
    expect((await bob.patch(`/ai/library/${f.id}`, { name: 'x.txt' })).status).toBe(404);
    expect((await bob.req('DELETE', '/ai/library', { ids: [f.id] })).body.deleted).toEqual([]);
    expect(row(f.id)).toBeDefined();
    expect(await send(await chat(bob), [f.id], bob)).toBe(404);
    expect((await bob.get(`/ai/library/zip?ids=${f.id}`)).status).toBe(404);
    expect((await bob.post('/ai/library/uses', { ids: [f.id] })).body).toMatchObject({ chatCount: 0, chats: [] });
    expect((await bob.get(`/ai/files/${f.id}`)).status).toBe(404);
  });

  it('renames a file (also in its messages), keeping the extension', async () => {
    const f = await upload('alt.txt', 'R');
    const c = await chat();
    await send(c, [f.id]);
    const r = await owner.patch(`/ai/library/${f.id}`, { name: 'neu' });
    expect(r.status).toBe(200);
    expect(r.body.file.name).toBe('neu.txt');
    expect(row(f.id)?.name).toBe('neu.txt');
    const q = (await owner.get(`/ai/chats/${c}`)).body.chat.messages.find((m: { role: string }) => m.role === 'user');
    expect(q.attachments[0].name).toBe('neu.txt');
    expect((await owner.patch(`/ai/library/${f.id}`, { name: '' })).status).toBe(400);
  });

  it('lists with counts per type, filters by type, source and words, sorts, pages', async () => {
    const other = await createUser(owner, srv, 'carla', { capabilities: ['ai.use'] });
    const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#f00' } }).png().toBuffer();
    const up = async (name: string, data: string | Buffer) => (await other.req('POST', `/ai/library/files?name=${encodeURIComponent(name)}`, Buffer.isBuffer(data) ? data : Buffer.from(data))).body.file;
    await up('notiz.md', '# Notiz');
    await up('daten.csv', 'a,b\n1,2\n3,4\n5,6');
    await up('skript.py', 'print(1)');
    await up('bild.png', png);
    const all = await lib('', other);
    expect(all.counts).toEqual({ all: 4, image: 1, document: 1, table: 1, presentation: 0, code: 1, other: 0 });
    expect(all.files.map((f) => f.name)).toEqual(['bild.png', 'skript.py', 'daten.csv', 'notiz.md']);
    expect((await lib('?sort=old', other)).files.map((f) => f.name)).toEqual(['notiz.md', 'daten.csv', 'skript.py', 'bild.png']);
    expect((await lib('?sort=name', other)).files.map((f) => f.name)).toEqual(['bild.png', 'daten.csv', 'notiz.md', 'skript.py']);
    const bySize = (await lib('?sort=size', other)).files.map((f) => f.size);
    expect([...bySize].sort((x, y) => y - x)).toEqual(bySize);
    expect((await lib('?type=table', other)).files.map((f) => f.name)).toEqual(['daten.csv']);
    const words = await lib('?q=SKRI', other);
    expect(words.files.map((f) => f.name)).toEqual(['skript.py']);
    expect(words.counts.all).toBe(1);
    expect((await lib('?source=ai', other)).files).toEqual([]);
    expect((await lib('?source=uploaded', other)).counts.all).toBe(4);
    const p1 = await lib('?limit=3', other);
    expect(p1.files).toHaveLength(3);
    expect(p1.next).toBe('3');
    expect((await lib(`?limit=3&cursor=${p1.next}`, other)).files.map((f) => f.name)).toEqual(['notiz.md']);
    expect((await other.get('/ai/library?type=nix')).status).toBe(400);
    const usage = (await other.get('/ai/library/usage')).body.usage;
    expect(usage.count).toBe(4);
    expect(usage.bytes).toBeGreaterThan(0);
    // Several files as one ZIP.
    const z = await other.req('GET', `/ai/library/zip?ids=${all.files.map((f) => f.id).join(',')}`, undefined, true);
    expect(z.status).toBe(200);
    expect(z.headers.get('content-type')).toContain('application/zip');
    expect((z.body as Buffer).subarray(0, 2).toString()).toBe('PK');
    expect((await other.get(`/ai/library/zip?ids=${Array.from({ length: 201 }, (_, i) => `x${i}`).join(',')}`)).status).toBe(400);
  });

  it('files shown under an answer join the library; hidden or replaced ones do not', async () => {
    const c = await chat();
    await send(c, []);
    const answer = db().get<{ id: string }>("SELECT id FROM ai_messages WHERE chat_id = ? AND role = 'assistant'", c)!.id;
    const store = ai().fileStore;
    const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#00f' } }).png().toBuffer();
    const made = (await store.saveToolFiles(user, c, answer, [
      { name: 'chart.png', data: png, path: 'chart.png' },
      { name: 'pruef.png', data: png, path: 'pruef.png' },
    ])) as AiAttachment[];
    expect(made.map((m) => row(m.id)?.library)).toEqual([1, 1]);
    // A new version of chart.png replaces the first; show_files keeps only it.
    const again = (await store.saveToolFiles(user, c, answer, [{ name: 'chart.png', data: png, path: 'chart.png' }])) as AiAttachment[];
    await store.showFiles(user, c, answer, [{ path: 'chart.png', data: png }]);
    const shown = (await lib('?source=ai')).files.filter((f) => uses(f.id).includes(c));
    expect(shown.map((f) => f.id)).toEqual([again[0].id]);
    expect(shown[0]).toMatchObject({ source: 'ai', type: 'image', chats: [{ id: c }] });
    expect(made.map((m) => row(m.id))).toEqual([undefined, undefined]);
  });

  it('a copied chat uses the library files instead of copying them', async () => {
    const c = await chat();
    const f = await upload('kopie.txt', 'K');
    await send(c, [f.id]);
    const copy = (await owner.post(`/ai/chats/${c}/clone`)).body.chat.id as string;
    const q = (await owner.get(`/ai/chats/${copy}`)).body.chat.messages.find((m: { role: string }) => m.role === 'user');
    expect(q.attachments.map((a: AiAttachment) => a.id)).toEqual([f.id]);
    expect(uses(f.id).sort()).toEqual([c, copy].sort());
    expect(db().get<{ n: number }>("SELECT COUNT(*) AS n FROM ai_files WHERE name = 'kopie.txt'")!.n).toBe(1);
  });

  it('uploads into the library without a chat, saves any file into a vault, and pictures without prompt answer null', async () => {
    const f = (await owner.req('POST', '/ai/library/files?name=liste.csv', Buffer.from('x,y\n1,2'))).body.file;
    expect(f).toMatchObject({ name: 'liste.csv', type: 'table', source: 'uploaded', chatCount: 0 });
    expect(row(f.id)).toMatchObject({ chat_id: null, library: 1 });
    const vault = (await owner.post('/vaults', { name: 'Ablage' })).body.vault;
    const saved = await owner.post(`/ai/files/${f.id}/save`, { vaultId: vault.id, name: 'tabelle' });
    expect(saved.status).toBe(200);
    expect(saved.body.path).toBe('tabelle.csv');
    const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#0f0' } }).png().toBuffer();
    const pic = await upload('foto.png', png);
    const info = await owner.get(`/ai/images/${pic.id}`);
    expect(info.status).toBe(200);
    expect(info.body.image).toBeNull();
    expect((await bob.get(`/ai/images/${pic.id}`)).status).toBe(404);
  });
});
