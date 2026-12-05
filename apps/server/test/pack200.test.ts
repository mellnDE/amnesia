import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { treeDocName } from '@vault/shared';
import { Database, MIGRATIONS } from '../src/db.js';
import { migrateLegacyData } from '../src/services/legacy-migration.js';
import { Client, connect, createUser, setupAdmin, startServer, waitFor, type TestServer } from './helpers.js';

let server: TestServer;
let admin: Client;
let alice: Client;
let bob: Client;
let vaultId: string;

const write = (c: Client, p: string, content: string) => c.put(`/vaults/${vaultId}/content?path=${encodeURIComponent(p)}`, { content });
const read = async (c: Client, p: string) => (await c.get(`/vaults/${vaultId}/content?path=${encodeURIComponent(p)}`)).body.content as string;
const vaultFile = (...p: string[]) => path.join(server.dataDir, 'vaults', vaultId, ...p);

beforeAll(async () => {
  server = await startServer();
  await server.services.workspace.watcherReady();
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice');
  bob = await createUser(admin, server, 'bob');
  vaultId = (await alice.post('/vaults', { name: 'Zwei' })).body.vault.id;
  const users = (await admin.get('/admin/users')).body.users;
  await alice.put(`/vaults/${vaultId}/members/${users.find((u: any) => u.username === 'bob').id}`, { role: 'editor' });
});
afterAll(() => server.close());

describe('extension system removed', () => {
  it('has no extension routes or capability any more', async () => {
    expect((await admin.get('/extensions')).status).toBe(404);
    expect((await alice.get(`/vaults/${vaultId}/extensions`)).status).toBe(404);
    expect((await admin.post('/admin/users', { username: 'x1', password: 'x1-password', capabilities: ['extension.manage'] })).status).toBe(400);
  });
});

describe('personal settings', () => {
  it('defaults, partial updates per user, validation', async () => {
    const d = (await alice.get('/auth/me/settings')).body.settings;
    expect(d.appearance).toMatchObject({ theme: 'system', accent: '', textSize: 16 });
    expect(d.overview.alwaysShowSearch).toBe(false);
    const r = await alice.patch('/auth/me/settings', { appearance: { accent: '#12A594', theme: 'dark' }, hotkeys: { 'note.new': 'Mod+Shift+N' } });
    expect(r.status).toBe(200);
    expect(r.body.settings.appearance).toMatchObject({ accent: '#12A594', theme: 'dark', textSize: 16 });
    await alice.patch('/auth/me/settings', { appearance: { textSize: 18 } });
    const s = (await alice.get('/auth/me/settings')).body.settings;
    expect(s.appearance).toMatchObject({ accent: '#12A594', theme: 'dark', textSize: 18 });
    expect(s.hotkeys).toEqual({ 'note.new': 'Mod+Shift+N' });
    expect((await bob.get('/auth/me/settings')).body.settings.appearance.accent).toBe('');
    for (const bad of [{ appearance: { accent: 'red' } }, { appearance: { textSize: 99 } }, { editor: { unknown: true } }, { nope: {} }, { appearance: { fontUi: 'x;}body{' } }]) {
      expect((await alice.patch('/auth/me/settings', bad)).status).toBe(400);
    }
    const huge = { css: { skins: [{ id: 'a', name: 'A', css: 'x'.repeat(70_000), enabled: true }] } };
    expect((await alice.patch('/auth/me/settings', huge)).status).toBe(400);
  });
});

describe('vault settings in .vault/', () => {
  it('members read, only the owner writes; stored as a file with unknown keys kept', async () => {
    const d = (await bob.get(`/vaults/${vaultId}/settings`)).body.settings;
    expect(d.toc).toMatchObject({ linkStyle: 'wikilink', minLevel: 2, autoUpdate: false });
    expect(d.structure.sort).toBe('alphabetical');
    expect((await bob.put(`/vaults/${vaultId}/settings`, { toc: { listStyle: 'numbered' } })).status).toBe(403);
    expect((await alice.put(`/vaults/${vaultId}/settings`, { toc: { minLevel: 9 } })).status).toBe(400);
    const r = await alice.put(`/vaults/${vaultId}/settings`, { toc: { listStyle: 'numbered', autoUpdate: true }, structure: { sort: 'custom' } });
    expect(r.body.settings.toc).toMatchObject({ listStyle: 'numbered', autoUpdate: true, linkStyle: 'wikilink' });
    const file = JSON.parse(fs.readFileSync(vaultFile('.vault', 'settings.json'), 'utf8'));
    expect(file).toEqual({ toc: { listStyle: 'numbered', autoUpdate: true }, structure: { sort: 'custom' } });
    // Hand edits (SMB): unknown keys survive, broken values fall back to defaults.
    fs.writeFileSync(vaultFile('.vault', 'settings.json'), JSON.stringify({ ...file, eigenes: 1, toc: { ...file.toc, maxLevel: 'viele' } }));
    server.services.workspace.config.invalidate(vaultId);
    expect((await alice.get(`/vaults/${vaultId}/settings`)).body.settings.toc).toMatchObject({ maxLevel: 6, listStyle: 'numbered' });
    await alice.put(`/vaults/${vaultId}/settings`, { toc: { maxLevel: 3 } });
    expect(JSON.parse(fs.readFileSync(vaultFile('.vault', 'settings.json'), 'utf8')).eigenes).toBe(1);
    // .vault never shows up in the tree.
    expect((await alice.get(`/vaults/${vaultId}/tree`)).body.entries.some((e: any) => e.path.startsWith('.vault'))).toBe(false);
  });

  it('pushes changes live, also external edits of the file', async () => {
    const tree = await connect(server, bob.token!, treeDocName(vaultId));
    const config = tree.doc.getMap<any>('config');
    await waitFor(() => config.get('settings')?.toc?.maxLevel === 3, 5000, 'initial settings');
    await alice.put(`/vaults/${vaultId}/settings`, { toc: { title: 'Inhalt' } });
    await waitFor(() => config.get('settings')?.toc?.title === 'Inhalt', 5000, 'live settings');
    const raw = JSON.parse(fs.readFileSync(vaultFile('.vault', 'settings.json'), 'utf8'));
    fs.writeFileSync(vaultFile('.vault', 'settings.json'), JSON.stringify({ ...raw, toc: { ...raw.toc, title: 'Per SMB' } }));
    await waitFor(() => config.get('settings')?.toc?.title === 'Per SMB', 8000, 'external edit');
    tree.destroy();
  });

  it('CSS snippets: owner manages, active ones go sanitized to members', async () => {
    const tree = await connect(server, bob.token!, treeDocName(vaultId));
    const config = tree.doc.getMap<any>('config');
    expect((await bob.put(`/vaults/${vaultId}/snippets/Farben`, { css: 'body{}' })).status).toBe(403);
    expect((await alice.put(`/vaults/${vaultId}/snippets/..%2Fx`, { css: 'body{}' })).status).toBe(400);
    await alice.put(`/vaults/${vaultId}/snippets/Farben`, { css: "@import 'https://evil.example/x.css';\nbody { background: url(https://evil.example/t.png); color: red; }" });
    expect(fs.existsSync(vaultFile('.vault', 'snippets', 'Farben.css'))).toBe(true);
    let list = (await bob.get(`/vaults/${vaultId}/snippets`)).body.snippets;
    expect(list).toEqual([expect.objectContaining({ name: 'Farben', enabled: false })]);
    await alice.put(`/vaults/${vaultId}/settings`, { snippets: ['Farben'] });
    await waitFor(() => (config.get('snippets') ?? []).length === 1, 5000, 'active snippet');
    const css = config.get('snippets')[0].css as string;
    expect(css).toContain('color: red');
    expect(css).not.toContain('evil.example');
    await alice.del(`/vaults/${vaultId}/snippets/Farben`);
    await waitFor(() => (config.get('snippets') ?? []).length === 0, 5000, 'snippet removed');
    list = (await bob.get(`/vaults/${vaultId}/snippets`)).body.snippets;
    expect(list).toEqual([]);
    expect((await alice.get(`/vaults/${vaultId}/settings`)).body.settings.snippets).toEqual([]);
    tree.destroy();
  });
});

describe('vault statistics', () => {
  it('counts notes, words and attachments, skips locked notes', async () => {
    const v = (await alice.post('/vaults', { name: 'Statistik' })).body.vault.id;
    const put = (p: string, content: string) => alice.put(`/vaults/${v}/content?path=${encodeURIComponent(p)}`, { content });
    await put('Eins.md', '---\ntitel: a b\n---\nDrei kleine Wörter\n\n```\ncode zwei\n```\n');
    await put('Geheim.md', 'vier fünf sechs sieben');
    await alice.put(`/vaults/${v}/raw?path=bild.png`, Buffer.from('png'));
    const pid = (await alice.post(`/vaults/${v}/protections`, { path: 'Geheim.md', password: 'geheim-1', lockRead: true })).body.protection.id;
    const stats = async (q = '') => (await alice.get(`/vaults/${v}/stats${q}`)).body.stats;
    await waitFor(async () => (await stats()).notes === 1, 5000, 'stats');
    expect(await stats()).toEqual({ notes: 1, words: 3, chars: 16, attachments: 1, locked: 1 });
    expect((await stats('?code=1')).words).toBe(5);
    expect((await stats('?code=1&frontmatter=1')).words).toBe(8);
    await alice.post(`/vaults/${v}/protections/${pid}/unlock`, { password: 'geheim-1' });
    expect(await stats()).toMatchObject({ notes: 2, words: 7, locked: 0 });
  });

  it('R2-U09: a note over the edit limit is left out of the counts and named', async () => {
    const v = (await alice.post('/vaults', { name: 'Statistik gross' })).body.vault.id;
    await alice.put(`/vaults/${v}/content?path=Klein.md`, { content: 'eins zwei' });
    // Over 10 MB: the API refuses it, so it comes in from outside (like a synced file).
    fs.writeFileSync(path.join(server.dataDir, 'vaults', v, 'Riesig.md'), 'x '.repeat(5_500_000));
    const stats = async () => (await alice.get(`/vaults/${v}/stats`)).body.stats;
    await waitFor(async () => (await stats()).tooLarge === 1, 10000, 'too large counted');
    expect(await stats()).toEqual({ notes: 1, words: 2, chars: 8, attachments: 0, locked: 0, tooLarge: 1 });
  });
});

describe('links are updated on rename and move', () => {
  it('rewrites wikilinks and Markdown links in other notes (setting on by default)', async () => {
    await write(alice, 'Projekte/Plan.md', '# Plan\n');
    await write(alice, 'Start.md', 'Siehe [[Plan#Ziele|den Plan]] und [Plan](Projekte/Plan.md).\n');
    await alice.patch(`/vaults/${vaultId}/files`, { from: 'Projekte/Plan.md', to: 'Archiv/Roadmap.md' });
    await waitFor(async () => (await read(alice, 'Start.md')).includes('Roadmap'), 5000, 'links updated');
    expect(await read(alice, 'Start.md')).toBe('Siehe [[Roadmap#Ziele|den Plan]] und [Plan](Archiv/Roadmap.md).\n');
    // Turned off: links stay.
    await alice.put(`/vaults/${vaultId}/settings`, { files: { updateLinks: false } });
    await alice.patch(`/vaults/${vaultId}/files`, { from: 'Archiv/Roadmap.md', to: 'Archiv/Alt.md' });
    expect(await read(alice, 'Start.md')).toContain('[[Roadmap#Ziele|den Plan]]');
    await alice.put(`/vaults/${vaultId}/settings`, { files: { updateLinks: true } });
  });
});

describe('version history', () => {
  it('uses the vault interval, records external edits, restores deleted files', async () => {
    await alice.put(`/vaults/${vaultId}/settings`, { history: { intervalMinutes: 1, maxVersions: 3 } });
    await write(alice, 'Verlauf.md', 'null\n');
    await write(alice, 'Verlauf.md', 'eins\n');
    const versions = async () => (await alice.get(`/vaults/${vaultId}/history?path=Verlauf.md`)).body.versions as any[];
    await waitFor(async () => (await versions()).length === 1, 5000, 'first version');
    // External edit (SMB) becomes a version right away.
    fs.writeFileSync(vaultFile('Verlauf.md'), 'zwei\n');
    await waitFor(async () => (await versions()).some((v) => v.author === 'Externe Änderung'), 8000, 'external version');
    expect((await versions())[0].size).toBe(5);
    // Deleted files stay restorable.
    await alice.del(`/vaults/${vaultId}/files?path=Verlauf.md`);
    const deleted = (await alice.get(`/vaults/${vaultId}/history/deleted`)).body.files as any[];
    const entry = deleted.find((f) => f.path === 'Verlauf.md');
    expect(entry).toBeTruthy();
    const all = (await alice.get(`/vaults/${vaultId}/history/${entry.id}/versions`)).body.versions;
    expect(all.length).toBeGreaterThanOrEqual(2);
    const r = await alice.post(`/vaults/${vaultId}/history/${entry.id}/restore`);
    expect(r.body.path).toBe('Verlauf.md');
    expect(await read(alice, 'Verlauf.md')).toBe('zwei\n');
    expect((await versions()).length).toBeGreaterThanOrEqual(2);
  });

  it('removes the history of read-protected notes when they are deleted', async () => {
    await write(alice, 'Tresor.md', 'leer\n');
    await write(alice, 'Tresor.md', 'geheim\n');
    await waitFor(async () => (await alice.get(`/vaults/${vaultId}/history?path=Tresor.md`)).body.versions?.length === 1, 5000, 'version');
    const pid = (await alice.post(`/vaults/${vaultId}/protections`, { path: 'Tresor.md', password: 'tresor-1', lockRead: true })).body.protection.id;
    await alice.post(`/vaults/${vaultId}/protections/${pid}/unlock`, { password: 'tresor-1' });
    await alice.del(`/vaults/${vaultId}/files?path=Tresor.md`);
    expect(((await bob.get(`/vaults/${vaultId}/history/deleted`)).body.files as any[]).some((f) => f.path === 'Tresor.md')).toBe(false);
  });

  it('deletes permanently when the vault is set to', async () => {
    await alice.put(`/vaults/${vaultId}/settings`, { files: { deleteMode: 'permanent' } });
    await write(alice, 'Weg.md', 'x\n');
    await alice.del(`/vaults/${vaultId}/files?path=Weg.md`);
    expect(fs.existsSync(vaultFile('.trash', 'Weg.md'))).toBe(false);
    expect(fs.existsSync(vaultFile('Weg.md'))).toBe(false);
    await alice.put(`/vaults/${vaultId}/settings`, { files: { deleteMode: 'trash' } });
  });
});

describe('upgrade from 1.x', () => {
  it('moves the custom order and extension settings to .vault and drops the extension tables', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-upgrade-'));
    try {
      const file = path.join(dir, 'vault-server.db');
      const old = new DatabaseSync(file);
      for (const m of MIGRATIONS.slice(0, 7)) old.exec(m);
      old.exec('PRAGMA user_version = 7');
      const ts = new Date().toISOString();
      old.prepare("INSERT INTO users (id, username, display_name, password_hash, is_admin, capabilities, created_at) VALUES ('u1', 'eva', 'Eva', 'x', 0, ?, ?)").run(JSON.stringify(['vault.create', 'extension.manage']), ts);
      old.prepare("INSERT INTO vaults (id, name, description, owner_id, created_at, updated_at) VALUES ('v1', 'Alt', '', 'u1', ?, ?)").run(ts, ts);
      old.prepare("INSERT INTO extensions (id, manifest, code, hash, source, installed_at) VALUES ('organize-md', '{}', '', '', 'builtin', ?), ('toc-generator', '{}', '', '', 'directory', ?), ('word-stats', '{}', '', '', 'directory', ?)").run(ts, ts, ts);
      old.exec("INSERT INTO vault_extensions (vault_id, extension_id) VALUES ('v1', 'organize-md'), ('v1', 'toc-generator'), ('v1', 'word-stats')");
      old.exec(`INSERT INTO vault_extension_settings (vault_id, extension_id, settings) VALUES ('v1', 'organize-md', '{"foldersFirst":true}'), ('v1', 'toc-generator', '{"listStyle":"numbered","autoUpdate":true}'), ('v1', 'word-stats', '{"status":"chars","wordsPerMinute":250}')`);
      old.exec(`INSERT INTO file_order (vault_id, folder, names) VALUES ('v1', '', '["B.md","A.md"]')`);
      old.exec(`INSERT INTO user_prefs (user_id, key, value) VALUES ('u1', 'overview.alwaysShowSearch', 'true')`);
      old.close();
      fs.mkdirSync(path.join(dir, 'vaults', 'v1'), { recursive: true });

      const db = new Database(file, (version, d) => migrateLegacyData(version, d, path.join(dir, 'vaults')));
      const v = path.join(dir, 'vaults', 'v1', '.vault');
      expect(JSON.parse(fs.readFileSync(path.join(v, 'order.json'), 'utf8'))).toEqual({ '': ['B.md', 'A.md'] });
      expect(JSON.parse(fs.readFileSync(path.join(v, 'settings.json'), 'utf8'))).toEqual({
        structure: { sort: 'custom', foldersFirst: true, unsorted: 'end' },
        toc: { listStyle: 'numbered', autoUpdate: true },
      });
      for (const t of ['extensions', 'vault_extensions', 'vault_extension_settings', 'file_order', 'note_index']) {
        expect(db.get("SELECT 1 FROM sqlite_master WHERE name = ?", t)).toBeUndefined();
      }
      expect(JSON.parse(db.get<{ capabilities: string }>("SELECT capabilities FROM users WHERE id = 'u1'")!.capabilities)).toEqual(['vault.create']);
      const settings = JSON.parse(db.get<{ value: string }>("SELECT value FROM user_prefs WHERE user_id = 'u1' AND key = 'settings'")!.value);
      expect(settings).toMatchObject({ overview: { alwaysShowSearch: true }, wordStats: { statusBar: 'chars', wordsPerMinute: 250, vaultPanel: true } });
      db.raw.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
