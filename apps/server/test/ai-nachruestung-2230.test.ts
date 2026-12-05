import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { libraryFits, type TreeEntry, type VaultDTO } from '@vault/shared';
import { type KnowledgeDeps } from '../src/services/ai/vault-knowledge.js';
import { FolderKnowledge } from '../src/services/ai/folder-knowledge.js';
import { Database } from '../src/db.js';
import { Client, setupAdmin, startServer, type TestServer } from './helpers.js';

/**
 * 2.23 (Nachrüstung): a folder's knowledge follows the admin switch of the vault tools (S-91 addendum); the optional
 * space per user of the library (uploads, files of tools, pictures).
 */

const deps = (on: { v: boolean }): KnowledgeDeps => {
  const files: Record<string, string> = { 'Fundament.md': 'Fundament Kosten 310 Euro', 'Ordner/A.md': 'Fundament im Ordner' };
  const tree: TreeEntry[] = [{ path: 'Ordner', type: 'folder' }, ...Object.keys(files).map((p) => ({ path: p, type: 'file' as const, size: files[p].length }))];
  return {
    enabled: () => on.v,
    vaults: () => [{ id: 'v1', name: 'Haus', archived: false, owner: { id: 'u' }, role: 'owner' } as VaultDTO],
    tree: async () => tree,
    search: (_v, q, limit) =>
      Object.keys(files)
        .filter((p) => files[p].toLowerCase().includes(q.toLowerCase().split(' ')[0]))
        .slice(0, limit)
        .map((p) => ({ path: p, title: p, snippet: '' })),
    read: async (_v, p) => files[p] ?? null,
    locked: () => () => false,
  };
};

describe('folder knowledge with the vault tools switched off', () => {
  const db = new Database(':memory:');
  db.run("INSERT INTO users (id, username, display_name, password_hash, created_at) VALUES ('u','u','U','x','t')");
  db.run("INSERT INTO ai_folders (id, user_id, name, sort, created_at) VALUES ('f','u','F',0,'t')");
  db.run("INSERT INTO ai_files (id, user_id, chat_id, name, mime, size, kind, text_content, created_at) VALUES ('file1','u',NULL,'wissen.md','text/plain',20,'text','Fundament aus der Datei','t')");
  db.run("INSERT INTO ai_folder_knowledge (id, folder_id, kind, vault_id, path, sort, created_at) VALUES ('a','f','note','v1','Fundament.md',0,'t'), ('b','f','folder','v1','Ordner',1,'t')");
  db.run("INSERT INTO ai_folder_knowledge (id, folder_id, kind, vault_id, sort, created_at) VALUES ('c','f','vault','v1',2,'t')");
  db.run("INSERT INTO ai_folder_knowledge (id, folder_id, kind, file_id, sort, created_at) VALUES ('d','f','file','file1',3,'t')");
  const on = { v: true };
  const fk = new FolderKnowledge(db, deps(on));
  const user = { id: 'u' } as never;

  it('sends notes, folders and vaults while the switch is on', async () => {
    on.v = true;
    const r = await fk.forQuestion(user, 'f', 'Fundament', 20_000);
    expect(r.material).toContain('pfad="Fundament.md"');
    expect(r.material).toContain('pfad="Ordner/A.md"');
    expect(r.material).toContain('Fundament aus der Datei');
    expect((await fk.list(user, 'f')).vaultOff).toBeUndefined();
  });

  it('sends only uploaded files when the admin switched the vault tools off; adding notes is refused', async () => {
    on.v = false;
    const r = await fk.forQuestion(user, 'f', 'Fundament', 20_000);
    expect(r.material).toContain('Fundament aus der Datei');
    expect(r.material).not.toContain('<notiz');
    expect(r.material).not.toContain('310 Euro');
    expect(r.info).toMatchObject({ used: 1 });
    const list = await fk.list(user, 'f');
    expect(list.vaultOff).toBe(true);
    // The entries stay (they come back with the switch), only the file counts.
    expect(list.items).toHaveLength(4);
    expect(list.chars).toBe('Fundament aus der Datei'.length);
    await expect(fk.add(user, 'f', { kind: 'note', vaultId: 'v1', path: 'Fundament.md' })).rejects.toThrow(/Admin/);
    await expect(fk.add(user, 'f', { kind: 'vault', vaultId: 'v1' })).rejects.toThrow(/Admin/);
    expect(await fk.vaultPicks(user, 'f')).toEqual([]);
  });

  it('with only notes in the knowledge nothing goes along', async () => {
    on.v = false;
    db.run("INSERT INTO ai_folders (id, user_id, name, sort, created_at) VALUES ('g','u','G',0,'t')");
    db.run("INSERT INTO ai_folder_knowledge (id, folder_id, kind, vault_id, path, sort, created_at) VALUES ('e','g','note','v1','Fundament.md',0,'t')");
    expect(await fk.forQuestion(user, 'g', 'Fundament', 20_000)).toEqual({ material: null, rule: null, info: null });
  });
});

describe('space per user of the library', () => {
  let srv: TestServer;
  let admin: Client;
  const MB = 1024 * 1024;

  beforeAll(async () => {
    srv = await startServer({ ai: { secretKey: null, mockProvider: true } });
    admin = await setupAdmin(srv);
    await admin.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600 });
  });
  afterAll(async () => srv?.close());

  const upload = (name: string, bytes: number, path = '/ai/library/files') => admin.req('POST', `${path}?name=${name}`, Buffer.alloc(bytes, 'a'));
  const user = async () => (await admin.get('/auth/me')).body.user;

  it('knows whether a file fits', () => {
    expect(libraryFits(10, 5, 0)).toBe(true);
    expect(libraryFits(MB - 5, 5, 1)).toBe(true);
    expect(libraryFits(MB - 5, 6, 1)).toBe(false);
  });

  it('is off by default; with a limit, usage names it and uploads past it are refused with a clear message', async () => {
    expect((await admin.get('/admin/ai')).body.settings.files.libraryMaxMb).toBe(0);
    expect((await upload('a.txt', 600 * 1024)).status).toBe(200);
    expect((await admin.get('/ai/library/usage')).body.usage.limit).toBeUndefined();
    expect((await admin.put('/admin/ai/settings', { files: { libraryMaxMb: 1 } })).status).toBe(200);
    // Other file settings stay.
    expect((await admin.get('/admin/ai')).body.settings.files).toMatchObject({ enabled: true, maxSizeMb: 10, libraryMaxMb: 1 });
    const usage = (await admin.get('/ai/library/usage')).body.usage;
    expect(usage).toMatchObject({ count: 1, limit: MB });
    expect(usage.bytes).toBeGreaterThanOrEqual(600 * 1024);
    const r = await upload('b.txt', 500 * 1024);
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(/Speicherplatz.*voll.*von 1 MB/);
    // The composer's upload too (it joins the library when sent).
    expect((await upload('c.txt', 500 * 1024, '/ai/files')).status).toBe(400);
    // What still fits goes in.
    expect((await upload('d.txt', 100 * 1024)).status).toBe(200);
    expect((await admin.put('/admin/ai/settings', { files: { libraryMaxMb: -1 } })).status).toBe(400);
  });

  it('files of tools past the limit are not attached; the model is told instead of a failure', async () => {
    await admin.put('/admin/ai/settings', { files: { libraryMaxMb: 1 } });
    const chatId = (await admin.post('/ai/chats', {})).body.chat.id as string;
    const db = srv.services.db;
    const at = new Date().toISOString();
    db.run("INSERT INTO ai_messages (id, chat_id, role, content, created_at) VALUES ('ans1', ?, 'assistant', '', ?)", chatId, at);
    const store = (srv.services.ai as unknown as { fileStore: { saveToolFiles: (...a: unknown[]) => Promise<{ name: string }[]> } }).fileStore;
    const png = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#00f' } }).png().toBuffer();
    const skipped: string[] = [];
    const made = await store.saveToolFiles(await user(), chatId, 'ans1', [
      { name: 'klein.png', data: png, path: 'klein.png' },
      { name: 'gross.bin', data: Buffer.alloc(600 * 1024, 1), path: 'gross.bin' },
    ], { skipped });
    expect(made.map((m) => m.name)).toEqual(['klein.webp']);
    expect(skipped).toEqual(['gross.bin']);
    // In a temporary chat nothing goes into the library: no limit.
    const temp = (await admin.post('/ai/chats', { temporary: true })).body.chat.id as string;
    db.run("INSERT INTO ai_messages (id, chat_id, role, content, created_at) VALUES ('ans2', ?, 'assistant', '', ?)", temp, at);
    const tmpSkipped: string[] = [];
    expect((await store.saveToolFiles(await user(), temp, 'ans2', [{ name: 'gross.bin', data: Buffer.alloc(600 * 1024, 1) }], { skipped: tmpSkipped })).length).toBe(1);
    expect(tmpSkipped).toEqual([]);
  });

  it('pictures are refused before they are made when the library is full', async () => {
    await admin.put('/admin/ai/settings', { files: { libraryMaxMb: 1 } });
    const ai = srv.services.ai as unknown as { images: { deps: { libraryFull?: (u: unknown) => string | null } } };
    // A large text kept in the database fills the library.
    const me = await user();
    srv.services.db.run("INSERT INTO ai_files (id, user_id, chat_id, name, mime, size, kind, text_content, created_at) VALUES ('big', ?, NULL, 'gross.txt', 'text/plain', ?, 'text', 'x', 't')", me.id, 2 * MB);
    srv.services.db.run("INSERT INTO ai_library (file_id, origin, created_at) VALUES ('big', 'upload', 't')");
    expect(ai.images.deps.libraryFull!(await user())).toMatch(/voll/);
    await admin.put('/admin/ai/settings', { files: { libraryMaxMb: 0 } });
    expect(ai.images.deps.libraryFull!(await user())).toBeNull();
  });
});
