import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { fileDocName } from '@vault/shared';
import { Database } from '../src/db.js';
import { moveRecent, removeRecent } from '../src/services/recent.js';
import { cleanVaultName } from '../src/services/vault-import.js';
import { VaultFS } from '../src/services/vault-fs.js';
import { Client, connect, createUser, setupAdmin, sleep, startServer, waitFor, type Live, type TestServer } from './helpers.js';

/*
 * 2.18.1, Runde 2 (Q1): workspace and file system – X-3 external delete/rename, X-4 case-only rename, X-5 FTS rowid
 * mapping, X-14 corrupt settings row, X-15 import names, X-16 recent route, X-20 roles in listForUser, X-22 tree race.
 */

let server: TestServer;
let admin: Client;
let alice: Client;
let bob: Client;
let ids: Record<string, string>;
let vaultId: string;
const open: Live[] = [];

const disk = (p: string, v = vaultId) => path.join(server.dataDir, 'vaults', v, p);
const ws = () => server.services.workspace as any;
/** chokidar drops the unlink of a file whose add is still in awaitWriteFinish (150 ms): let our own write settle. */
const settle = () => sleep(500);
const fileRow = (p: string, v = vaultId) => server.services.db.get<{ id: string }>('SELECT id FROM files WHERE vault_id = ? AND path = ?', v, p)?.id ?? null;
async function live(c: Client, name: string) {
  const l = await connect(server, c.token!, name);
  open.push(l);
  return l;
}
async function treePaths(v = vaultId): Promise<string[]> {
  return (await admin.get(`/vaults/${v}/tree`)).body.entries.map((e: any) => e.path);
}

beforeAll(async () => {
  server = await startServer();
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice');
  bob = await createUser(admin, server, 'bob');
  ids = Object.fromEntries((await admin.get('/admin/users')).body.users.map((u: any) => [u.username, u.id]));
  vaultId = (await admin.post('/vaults', { name: 'Q1' })).body.vault.id;
  await admin.get(`/vaults/${vaultId}/tree`);
  await server.services.workspace.watcherReady();
  ws().opts.externalDeleteGraceMs = 100;
});

afterAll(async () => {
  for (const l of open) l.destroy();
  await server.close();
});

describe('X-3: external delete/rename does not resurrect the file', () => {
  it('a note deleted outside the server stays deleted although its document is open', async () => {
    const id = (await admin.post(`/vaults/${vaultId}/files`, { path: 'Weg.md', type: 'file', content: 'bald weg' })).body.entry.id;
    const l = await live(admin, fileDocName(vaultId, id));
    expect(l.text.toString()).toBe('bald weg');
    await settle();
    fs.rmSync(disk('Weg.md'));
    await waitFor(async () => !(await treePaths()).includes('Weg.md'), 8000, 'tree update');
    await waitFor(() => fileRow('Weg.md') === null, 5000, 'registry row dropped');
    await waitFor(() => l.closed, 5000, 'editor closed');
    // Store, flush and shutdown paths must not write it back.
    await ws().flush();
    await sleep(300);
    expect(fs.existsSync(disk('Weg.md'))).toBe(false);
    expect(server.services.db.get('SELECT 1 AS x FROM ydocs WHERE name = ?', fileDocName(vaultId, id))).toBeUndefined();
    // The last state is kept as history ("deleted files").
    const deleted = (await admin.get(`/vaults/${vaultId}/history/deleted`)).body;
    expect(JSON.stringify(deleted)).toContain('Weg.md');
  });

  it('safety net: a flush right after the delete (still in the grace period) does not recreate the file', async () => {
    ws().opts.externalDeleteGraceMs = 60_000;
    try {
      const id = (await admin.post(`/vaults/${vaultId}/files`, { path: 'Netz.md', type: 'file', content: 'netz' })).body.entry.id;
      await live(admin, fileDocName(vaultId, id));
      await settle();
      fs.rmSync(disk('Netz.md'));
      await waitFor(async () => !(await treePaths()).includes('Netz.md'), 8000, 'tree update');
      expect(fileRow('Netz.md')).not.toBeNull(); // still waiting
      await ws().flush();
      await sleep(200);
      expect(fs.existsSync(disk('Netz.md'))).toBe(false);
    } finally {
      ws().opts.externalDeleteGraceMs = 100;
    }
  });

  it('delete + recreate (editors that save that way) keeps the document and its editors', async () => {
    const id = (await admin.post(`/vaults/${vaultId}/files`, { path: 'Vim.md', type: 'file', content: 'v1' })).body.entry.id;
    const l = await live(admin, fileDocName(vaultId, id));
    await settle();
    fs.rmSync(disk('Vim.md'));
    fs.writeFileSync(disk('Vim.md'), 'v2 extern');
    await waitFor(() => l.text.toString() === 'v2 extern', 8000, 'external content merged');
    await sleep(400);
    expect(l.closed).toBe(false);
    expect(fileRow('Vim.md')).toBe(id);
    expect(fs.readFileSync(disk('Vim.md'), 'utf8')).toBe('v2 extern');
  });

  it('a rename outside the server (Obsidian desktop) ends with only the new file, also after shutdown', async () => {
    const own = await startServer();
    try {
      const a = await setupAdmin(own);
      const v = (await a.post('/vaults', { name: 'Umbenannt' })).body.vault.id;
      const id = (await a.post(`/vaults/${v}/files`, { path: 'Alt.md', type: 'file', content: 'Inhalt' })).body.entry.id;
      await own.services.workspace.watcherReady();
      (own.services.workspace as any).opts.externalDeleteGraceMs = 100;
      const l = await connect(own, a.token!, fileDocName(v, id));
      const root = path.join(own.dataDir, 'vaults', v);
      await settle();
      fs.renameSync(path.join(root, 'Alt.md'), path.join(root, 'Neu.md'));
      const paths = async () => (await a.get(`/vaults/${v}/tree`)).body.entries.map((e: any) => e.path);
      await waitFor(async () => {
        const p = await paths();
        return p.includes('Neu.md') && !p.includes('Alt.md');
      }, 8000, 'tree shows the rename');
      await waitFor(() => !own.services.db.get('SELECT 1 FROM files WHERE vault_id = ? AND path = ?', v, 'Alt.md'), 5000, 'old row dropped');
      expect((await a.get(`/vaults/${v}/search?q=Inhalt`)).body.hits.map((h: any) => h.path)).toEqual(['Neu.md']);
      l.destroy();
      await own.stop();
      expect(fs.readdirSync(root).filter((n) => !n.startsWith('.'))).toEqual(['Neu.md']);
      expect(fs.readFileSync(path.join(root, 'Neu.md'), 'utf8')).toBe('Inhalt');
    } finally {
      await own.close();
    }
  });

  it('an external folder delete drops the state of all notes inside', async () => {
    const id = (await admin.post(`/vaults/${vaultId}/files`, { path: 'Ordner X/In.md', type: 'file', content: 'drin' })).body.entry.id;
    await live(admin, fileDocName(vaultId, id));
    await settle();
    fs.rmSync(disk('Ordner X'), { recursive: true });
    await waitFor(() => fileRow('Ordner X/In.md') === null, 8000, 'registry row dropped');
    await ws().flush();
    await sleep(200);
    expect(fs.existsSync(disk('Ordner X'))).toBe(false);
  });
});

describe('X-4: case-only rename', () => {
  /** Case sensitivity of the file system the test data lives on (macOS APFS default: insensitive). */
  function caseSensitive(): boolean {
    const dir = fs.mkdtempSync(path.join(server.dataDir, 'case-'));
    fs.writeFileSync(path.join(dir, 'probe'), '');
    const sensitive = !fs.existsSync(path.join(dir, 'PROBE'));
    fs.rmSync(dir, { recursive: true, force: true });
    return sensitive;
  }

  it('renaming a note to another spelling of its own name works', async () => {
    await admin.post(`/vaults/${vaultId}/files`, { path: 'klein.md', type: 'file', content: 'klein' });
    expect((await admin.patch(`/vaults/${vaultId}/files`, { from: 'klein.md', to: 'Klein.md' })).status).toBe(200);
    const p = await treePaths();
    expect(p).toContain('Klein.md');
    expect(p).not.toContain('klein.md');
    expect((await admin.get(`/vaults/${vaultId}/content?path=Klein.md`)).body.content).toBe('klein');
  });

  it('VaultFS.move refuses a case-only rename onto a different entry (any file system)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-case-'));
    try {
      const fsx = new VaultFS(dir);
      await fsx.createVaultDir('v');
      fs.writeFileSync(path.join(fsx.root('v'), 'x.md'), 'klein');
      fs.writeFileSync(path.join(fsx.root('v'), 'Y.md'), 'anders');
      // Simulates Linux, where "X.md" can be another file: the target exists and is not the source.
      const exists = (fsx as any).exists.bind(fsx);
      (fsx as any).exists = async (abs: string) => abs.endsWith(`${path.sep}X.md`) || exists(abs);
      (fsx as any).sameEntry = async () => false;
      await expect(fsx.move('v', 'x.md', 'X.md')).rejects.toMatchObject({ status: 409 });
      expect(fs.readFileSync(path.join(fsx.root('v'), 'x.md'), 'utf8')).toBe('klein');
      // Different names stay refused as before.
      await expect(fsx.move('v', 'x.md', 'Y.md')).rejects.toMatchObject({ status: 409 });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not overwrite a different file on a case-sensitive file system', async (ctx) => {
    if (!caseSensitive()) ctx.skip();
    await admin.post(`/vaults/${vaultId}/files`, { path: 'doppelt.md', type: 'file', content: 'klein geschrieben' });
    await admin.post(`/vaults/${vaultId}/files`, { path: 'Doppelt.md', type: 'file', content: 'groß geschrieben' });
    expect((await admin.patch(`/vaults/${vaultId}/files`, { from: 'doppelt.md', to: 'Doppelt.md' })).status).toBe(409);
    expect(fs.readFileSync(disk('doppelt.md'), 'utf8')).toBe('klein geschrieben');
    expect(fs.readFileSync(disk('Doppelt.md'), 'utf8')).toBe('groß geschrieben');
    expect(fileRow('doppelt.md')).not.toBeNull();
    expect(fileRow('Doppelt.md')).not.toBeNull();
  });
});

describe('X-5: search index by rowid', () => {
  const search = async (q: string, v = vaultId) => (await admin.get(`/vaults/${v}/search?q=${encodeURIComponent(q)}`)).body.hits.map((h: any) => h.path).sort();
  const counts = (v: string) => ({
    fts: server.services.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM note_fts WHERE vault_id = ?', v)!.n,
    props: server.services.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM note_props WHERE vault_id = ?', v)!.n,
  });

  it('updates, moves and deletes keep the search results right without filtering note_fts by path', async () => {
    const v = (await admin.post('/vaults', { name: 'Suche' })).body.vault.id;
    const db = server.services.db as any;
    const realRun = db.run.bind(db);
    const scans: string[] = [];
    db.run = (sql: string, ...p: any[]) => {
      if (/DELETE FROM note_fts WHERE vault_id = \? AND path/.test(sql)) scans.push(sql);
      return realRun(sql, ...p);
    };
    try {
      await admin.post(`/vaults/${v}/files`, { path: 'A.md', type: 'file', content: 'Alpha Zebra' });
      await admin.post(`/vaults/${v}/files`, { path: 'Ordner/B.md', type: 'file', content: 'Beta Zebra' });
      await admin.post(`/vaults/${v}/files`, { path: 'Ordner/Sub/C.md', type: 'file', content: 'Gamma' });
      expect(await search('Zebra', v)).toEqual(expect.arrayContaining(['A.md', 'Ordner/B.md']));

      await admin.put(`/vaults/${v}/content?path=A.md`, { content: 'Alpha Okapi' });
      expect(await search('Okapi', v)).toEqual(['A.md']);
      expect(await search('Zebra', v)).not.toContain('A.md');

      expect((await admin.patch(`/vaults/${v}/files`, { from: 'Ordner', to: 'Neu' })).status).toBe(200);
      expect(await search('Beta', v)).toEqual(['Neu/B.md']);
      expect(await search('Gamma', v)).toEqual(['Neu/Sub/C.md']);

      expect((await admin.del(`/vaults/${v}/files?path=Neu`)).status).toBe(200);
      expect(await search('Beta', v)).toEqual([]);
      expect(await search('Gamma', v)).toEqual([]);
      expect(await search('Okapi', v)).toEqual(['A.md']);
    } finally {
      db.run = realRun;
    }
    expect(scans).toEqual([]);
    const c = counts(v);
    expect(c.fts).toBe(c.props);
    expect(server.services.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM note_fts_ids WHERE vault_id = ?', v)!.n).toBe(c.props);
  });

  it('migration 26 maps existing rows, drops orphans and duplicates', async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vault-mig26-')), 'db.sqlite');
    let db = new Database(file);
    const props = (p: string) => db.run("INSERT INTO note_props (vault_id, path, props) VALUES ('v', ?, '{}')", p);
    const fts = (p: string, body: string) => db.run("INSERT INTO note_fts (vault_id, path, title, body) VALUES ('v', ?, ?, ?)", p, p, body);
    db.raw.exec('DROP TABLE note_fts_ids');
    props('a.md');
    props('b.md');
    fts('a.md', 'eins');
    fts('b.md', 'zwei alt');
    fts('b.md', 'zwei neu');
    fts('weg.md', 'verwaist');
    db.raw.exec('PRAGMA user_version = 25');
    db.raw.close();
    db = new Database(file);
    const rows = db.all<{ path: string; body: string }>('SELECT i.path, f.body FROM note_fts_ids i JOIN note_fts f ON f.rowid = i.fts_rowid ORDER BY i.path');
    expect(rows).toEqual([
      { path: 'a.md', body: 'eins' },
      { path: 'b.md', body: 'zwei neu' },
    ]);
    expect(db.get<{ n: number }>('SELECT COUNT(*) AS n FROM note_fts')!.n).toBe(2);
    // Running it again (tests reset user_version) changes nothing.
    db.raw.exec('PRAGMA user_version = 25');
    db.raw.close();
    db = new Database(file);
    expect(db.all('SELECT i.path, f.body FROM note_fts_ids i JOIN note_fts f ON f.rowid = i.fts_rowid ORDER BY i.path')).toEqual(rows);
    db.raw.close();
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
  });
});

describe('X-14: a corrupt settings row', () => {
  it('does not break the other server settings', async () => {
    const db = server.services.db;
    await admin.put('/admin/settings', { serverName: 'Mein Server' });
    const before = db.get<{ value: string }>("SELECT value FROM settings WHERE key = 'ai'")?.value ?? null;
    db.run("INSERT INTO settings (key, value) VALUES ('ai', '{kaputt') ON CONFLICT(key) DO UPDATE SET value = excluded.value");
    try {
      expect(server.services.users.getSettings().serverName).toBe('Mein Server');
      const r = await admin.get('/admin/settings');
      expect(r.status).toBe(200);
      expect(r.body.settings?.serverName ?? r.body.serverName).toBe('Mein Server');
    } finally {
      if (before === null) db.run("DELETE FROM settings WHERE key = 'ai'");
      else db.run("UPDATE settings SET value = ? WHERE key = 'ai'", before);
    }
  });
});

describe('X-15: vault names from imports', () => {
  it('cleans control and direction characters and falls back when nothing valid remains', () => {
    expect(cleanVaultName('  ‮Geheim‬\u0007 ')).toBe('Geheim');
    expect(cleanVaultName('Mein⁦ Vault⁩')).toBe('Mein Vault');
    expect(cleanVaultName('‮\u0000 \t')).toBeNull();
    expect(cleanVaultName('')).toBeNull();
    expect(cleanVaultName(null)).toBeNull();
    expect(cleanVaultName('x'.repeat(150))).toHaveLength(100);
    expect(cleanVaultName('Café')).toBe('Café');
  });

  it('an imported root folder with direction characters gets a clean name', async () => {
    const data = Buffer.from(zipSync({ '‮txT.exe‬/Start.md': strToU8('# Start') }));
    const r = await alice.req('POST', '/vaults/import?fileName=export.zip', data);
    expect(r.status).toBe(200);
    expect(r.body.vault.name).toBe('txT.exe');
  });
});

describe('X-16: recently opened notes', () => {
  it('checks access before validating, and stores the normalized path', async () => {
    // A stranger learns nothing from validation errors.
    expect((await bob.post(`/vaults/${vaultId}/recent`, {})).status).toBe(404);
    expect((await bob.post(`/vaults/does-not-exist/recent`, {})).status).toBe(404);
    await admin.post(`/vaults/${vaultId}/files`, { path: 'Zuletzt/Notiz.md', type: 'file', content: 'x' });
    expect((await admin.post(`/vaults/${vaultId}/recent`, { path: 'Zuletzt//./Notiz.md' })).status).toBe(200);
    expect((await admin.post(`/vaults/${vaultId}/recent`, { path: '../Notiz.md' })).status).toBe(400);
    const files = (await admin.get('/auth/me/recent')).body.files.map((f: any) => f.path);
    expect(files).toContain('Zuletzt/Notiz.md');
  });

  it('protections apply to every spelling of the path', async () => {
    await admin.post(`/vaults/${vaultId}/files`, { path: 'Tresor/Plan.md', type: 'file', content: 'geheim' });
    expect((await admin.post(`/vaults/${vaultId}/protections`, { path: 'Tresor', password: 'pw-123456', lockRead: true })).status).toBe(200);
    expect((await admin.post(`/vaults/${vaultId}/recent`, { path: 'Tresor//Plan.md' })).status).not.toBe(200);
    expect((await admin.post(`/vaults/${vaultId}/recent`, { path: './Tresor/Plan.md' })).status).not.toBe(200);
  });
});

describe('X-20: roles in the vault list', () => {
  it('owner, direct and group roles come from one query and match roleOf', async () => {
    const own = (await alice.post('/vaults', { name: 'Alices' })).body.vault.id;
    const direct = (await admin.post('/vaults', { name: 'Direkt' })).body.vault.id;
    const group = (await admin.post('/vaults', { name: 'Gruppe' })).body.vault.id;
    const both = (await admin.post('/vaults', { name: 'Beides' })).body.vault.id;
    await admin.put(`/vaults/${direct}/members/${ids.alice}`, { role: 'viewer' });
    await admin.put(`/vaults/${both}/members/${ids.alice}`, { role: 'viewer' });
    const gid = (await admin.post('/admin/groups', { name: 'Team Q1' })).body.group.id;
    await admin.put(`/admin/groups/${gid}/members/${ids.alice}`);
    expect((await admin.put(`/admin/groups/${gid}/vaults/${group}`, { role: 'viewer' })).status).toBe(200);
    expect((await admin.put(`/admin/groups/${gid}/vaults/${both}`, { role: 'editor' })).status).toBe(200);
    const list = (await alice.get('/vaults')).body.vaults as any[];
    const role = (id: string) => list.find((x) => x.id === id)?.role;
    expect(role(own)).toBe('owner');
    expect(role(direct)).toBe('viewer');
    expect(role(group)).toBe('viewer');
    expect(role(both)).toBe('editor');
    expect(role(vaultId)).toBeUndefined();
    for (const x of list) expect(x.role).toBe(server.services.vaults.roleOf(ids.alice, x.id));
    expect(list.find((x) => x.id === both).memberCount).toBeGreaterThanOrEqual(2);
  });
});

describe('X-22: tree build racing a vault delete', () => {
  it('a deleted vault does not get its tree (or index rows) back', async () => {
    const v = (await admin.post('/vaults', { name: 'Kurzlebig' })).body.vault.id;
    await admin.post(`/vaults/${v}/files`, { path: 'Notiz.md', type: 'file', content: 'Wort' });
    const w = ws();
    const fsx = server.services.fsx as any;
    w.trees.delete(v);
    server.services.db.run('DELETE FROM note_props WHERE vault_id = ?', v);
    const realList = fsx.list.bind(fsx);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    fsx.list = async (id: string) => {
      const out = await realList(id);
      if (id === v) await gate;
      return out;
    };
    try {
      const building = w.tree(v);
      await sleep(20);
      await w.deleteVault(v);
      server.services.vaults.delete(v);
      release();
      await building;
    } finally {
      fsx.list = realList;
    }
    expect(w.trees.has(v)).toBe(false);
    expect(server.services.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM note_props WHERE vault_id = ?', v)!.n).toBe(0);
  });
});

describe('Q1′ review: external deletes keep unsaved changes and the index', () => {
  it('changes not stored yet when the file vanishes bring it back with them (the editor stays open)', async () => {
    // Store debounce far beyond the grace period (production: 2 s against 500 ms).
    const own = await startServer({ storeDebounceMs: 60_000 });
    try {
      const a = await setupAdmin(own);
      const v = (await a.post('/vaults', { name: 'Ungespeichert' })).body.vault.id;
      const id = (await a.post(`/vaults/${v}/files`, { path: 'Offen.md', type: 'file', content: 'alt' })).body.entry.id;
      await own.services.workspace.watcherReady();
      (own.services.workspace as any).opts.externalDeleteGraceMs = 100;
      const l = await connect(own, a.token!, fileDocName(v, id));
      const file = path.join(own.dataDir, 'vaults', v, 'Offen.md');
      await settle();
      l.text.insert(l.text.length, ' neu');
      const serverText = () => (own.services.workspace as any).hocuspocus.documents.get(fileDocName(v, id))?.getText('content').toString();
      await waitFor(() => serverText() === 'alt neu', 5000, 'edit reached the server');
      fs.rmSync(file);
      await waitFor(() => fs.existsSync(file) && fs.readFileSync(file, 'utf8') === 'alt neu', 8000, 'file back with the edit');
      await sleep(300);
      expect(l.closed).toBe(false);
      expect(own.services.db.get<{ id: string }>('SELECT id FROM files WHERE vault_id = ? AND path = ?', v, 'Offen.md')?.id).toBe(id);
      l.destroy();
    } finally {
      await own.close();
    }
  });

  it('a file re-created with the content of our last write is indexed again', async () => {
    ws().opts.externalDeleteGraceMs = 60_000;
    try {
      await admin.post(`/vaults/${vaultId}/files`, { path: 'Gleich.md', type: 'file', content: 'Kolibri' });
      await settle();
      fs.rmSync(disk('Gleich.md'));
      await waitFor(async () => !(await treePaths()).includes('Gleich.md'), 8000, 'tree update');
      fs.writeFileSync(disk('Gleich.md'), 'Kolibri');
      await waitFor(async () => (await treePaths()).includes('Gleich.md'), 8000, 'back in the tree');
      const hits = async () => (await admin.get(`/vaults/${vaultId}/search?q=Kolibri`)).body.hits.map((h: any) => h.path);
      await waitFor(async () => (await hits()).includes('Gleich.md'), 5000, 'indexed again');
    } finally {
      ws().opts.externalDeleteGraceMs = 100;
    }
  });
});

describe('Q1′ review: path prefixes are case-sensitive everywhere', () => {
  it('recently opened notes follow only the exact folder, also after an emoji', () => {
    const db = server.services.db;
    const paths = () => db.all<{ path: string }>('SELECT path FROM recent_files WHERE user_id = ? AND vault_id = ?', ids.alice, vaultId).map((r) => r.path).sort();
    db.run('DELETE FROM recent_files WHERE user_id = ? AND vault_id = ?', ids.alice, vaultId);
    for (const p of ['notes/a.md', 'Notes/b.md', 'notes_x/c.md', 'notesX.md', 'notes.md', '📁 Ideen/d.md']) {
      db.run('INSERT INTO recent_files (user_id, vault_id, path, opened_at) VALUES (?, ?, ?, ?)', ids.alice, vaultId, p, new Date().toISOString());
    }
    moveRecent(db, vaultId, 'notes', 'Archiv');
    moveRecent(db, vaultId, '📁 Ideen', 'Ideen');
    expect(paths()).toEqual(['Archiv/a.md', 'Ideen/d.md', 'Notes/b.md', 'notes.md', 'notesX.md', 'notes_x/c.md'].sort());
    removeRecent(db, vaultId, 'notes'); // nothing left under this spelling
    removeRecent(db, vaultId, 'Notes');
    expect(paths()).toEqual(['Archiv/a.md', 'Ideen/d.md', 'notes.md', 'notesX.md', 'notes_x/c.md'].sort());
    db.run('DELETE FROM recent_files WHERE user_id = ? AND vault_id = ?', ids.alice, vaultId);
  });

  it('protections of a folder that differs only in case are neither moved nor removed', () => {
    const db = server.services.db;
    const prot = server.services.protections;
    const paths = () => db.all<{ path: string }>("SELECT path FROM protections WHERE vault_id = ? AND id LIKE 'q1r-%'", vaultId).map((r) => r.path).sort();
    for (const p of ['Geheim/Plan.md', 'geheim/Notiz.md']) {
      db.run("INSERT INTO protections (id, vault_id, path, is_folder, password_hash, lock_read, created_at) VALUES (?, ?, ?, 0, 'x', 1, ?)", `q1r-${p}`, vaultId, p, new Date().toISOString());
    }
    try {
      prot.movePrefix(vaultId, 'geheim', 'Offen');
      expect(paths()).toEqual(['Geheim/Plan.md', 'Offen/Notiz.md']);
      prot.removePrefix(vaultId, 'Offen');
      expect(paths()).toEqual(['Geheim/Plan.md']);
    } finally {
      db.run("DELETE FROM protections WHERE vault_id = ? AND id LIKE 'q1r-%'", vaultId);
    }
  });
});

describe('N-23 / S-59: history of protected notes deleted outside the server', () => {
  const versionsOf = async (p: string) => (await admin.get(`/vaults/${vaultId}/history?path=${encodeURIComponent(p)}`)).body.versions as any[];
  const deletedPaths = async () => ((await admin.get(`/vaults/${vaultId}/history/deleted`)).body.files as any[]).map((f) => f.path);

  it('an old version id with the earlier, unprotected path does not open the note', async () => {
    await admin.post(`/vaults/${vaultId}/files`, { path: 'Offen23.md', type: 'file', content: 'erste Fassung' });
    expect((await admin.put(`/vaults/${vaultId}/content?path=Offen23.md`, { content: 'geheime Fassung' })).status).toBe(200);
    await waitFor(async () => (await versionsOf('Offen23.md')).length >= 1, 8000, 'version');
    const old = (await versionsOf('Offen23.md'))[0];
    expect(old.path).toBe('Offen23.md');
    // Moved into a folder that gets protected later (no version is recorded under the new path).
    await admin.post(`/vaults/${vaultId}/files`, { path: 'Safe23', type: 'folder' });
    expect((await admin.patch(`/vaults/${vaultId}/files`, { from: 'Offen23.md', to: 'Safe23/Offen23.md' })).status).toBe(200);
    expect((await admin.post(`/vaults/${vaultId}/protections`, { path: 'Safe23', password: 'pw-123456', lockRead: true })).status).toBe(200);
    expect((await admin.get(`/vaults/${vaultId}/history/${old.id}`)).status).toBe(423);
    await settle();
    fs.rmSync(disk('Safe23/Offen23.md'));
    await waitFor(() => fileRow('Safe23/Offen23.md') === null, 8000, 'registry row dropped');
    // The version id must not lead to the content (its own path "Offen23.md" is not protected).
    const r = await admin.get(`/vaults/${vaultId}/history/${old.id}`);
    expect([404, 423]).toContain(r.status);
    expect(JSON.stringify(r.body)).not.toContain('Fassung');
    expect([404, 423]).toContain((await admin.get(`/vaults/${vaultId}/history/${old.id}/versions`)).status);
    expect([404, 423]).toContain((await admin.post(`/vaults/${vaultId}/history/${old.id}/restore`)).status);
    expect(fs.existsSync(disk('Offen23.md'))).toBe(false);
    expect(await deletedPaths()).not.toContain('Offen23.md');
    // Read-protected notes take their history with them, as when deleted in the app.
    expect(server.services.db.get('SELECT 1 AS x FROM file_versions WHERE id = ?', old.id)).toBeUndefined();
  });

  it('a deleted file is bound to every path its versions were recorded under', async () => {
    const db = server.services.db;
    await admin.post(`/vaults/${vaultId}/files`, { path: 'Kammer23', type: 'folder' });
    const pid = (await admin.post(`/vaults/${vaultId}/protections`, { path: 'Kammer23', password: 'pw-123456', lockRead: true })).body.protection.id;
    const add = (fileId: string, p: string, content: string) =>
      Number(db.run("INSERT INTO file_versions (vault_id, file_id, path, content, author, created_at) VALUES (?, ?, ?, ?, 'x', ?)", vaultId, fileId, p, content, new Date().toISOString()).lastInsertRowid);
    // Older version outside, newest inside the protected folder – and the other way round (moved out, then deleted).
    const a1 = add('s59-a', 'Draussen-a.md', 'alt a');
    const a2 = add('s59-a', 'Kammer23/Drin-a.md', 'neu a');
    const b1 = add('s59-b', 'Kammer23/Drin-b.md', 'alt b');
    const b2 = add('s59-b', 'Draussen-b.md', 'neu b');
    try {
      for (const id of [a1, a2, b1, b2]) {
        expect((await admin.get(`/vaults/${vaultId}/history/${id}`)).status).toBe(423);
        expect((await admin.get(`/vaults/${vaultId}/history/${id}/versions`)).status).toBe(423);
        expect((await admin.post(`/vaults/${vaultId}/history/${id}/restore`)).status).toBe(423);
      }
      const hidden = await deletedPaths();
      expect(hidden).not.toContain('Kammer23/Drin-a.md');
      expect(hidden).not.toContain('Draussen-b.md');
      // Unlocked: readable and listed again.
      expect((await admin.post(`/vaults/${vaultId}/protections/${pid}/unlock`, { password: 'pw-123456' })).status).toBe(200);
      expect((await admin.get(`/vaults/${vaultId}/history/${a1}`)).body.content).toBe('alt a');
      expect((await admin.get(`/vaults/${vaultId}/history/${b2}`)).body.content).toBe('neu b');
      const shown = await deletedPaths();
      expect(shown).toContain('Kammer23/Drin-a.md');
      expect(shown).toContain('Draussen-b.md');
    } finally {
      db.run("DELETE FROM file_versions WHERE file_id IN ('s59-a', 's59-b')");
      await admin.post(`/vaults/${vaultId}/protections/lock`, {});
    }
  });
});

describe('N-24: paths in another spelling than on disk', () => {
  function caseSensitive(): boolean {
    const dir = fs.mkdtempSync(path.join(server.dataDir, 'case-'));
    fs.writeFileSync(path.join(dir, 'probe'), '');
    const sensitive = !fs.existsSync(path.join(dir, 'PROBE'));
    fs.rmSync(dir, { recursive: true, force: true });
    return sensitive;
  }
  const protPaths = async () => ((await admin.get(`/vaults/${vaultId}/protections`)).body.protections as any[]).map((p) => p.path);

  it('VaultFS.onDisk returns the spelling on disk (unchanged on case-sensitive file systems)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-ondisk-'));
    try {
      const fsx = new VaultFS(dir);
      await fsx.createVaultDir('v');
      fs.mkdirSync(path.join(fsx.root('v'), 'Notes', 'Sub'), { recursive: true });
      fs.writeFileSync(path.join(fsx.root('v'), 'Notes', 'Sub', 'A.md'), 'a');
      expect(await fsx.onDisk('v', 'Notes/Sub/A.md')).toBe('Notes/Sub/A.md');
      expect(await fsx.onDisk('v', 'Notes/Sub/neu.md')).toBe('Notes/Sub/neu.md');
      const sensitive = !fs.existsSync(path.join(fsx.root('v'), 'notes'));
      expect(await fsx.onDisk('v', 'notes/sub/a.md')).toBe(sensitive ? 'notes/sub/a.md' : 'Notes/Sub/A.md');
      expect(await fsx.onDisk('v', 'notes/sub/neu.md')).toBe(sensitive ? 'notes/sub/neu.md' : 'Notes/Sub/neu.md');
      // keepLast: the new name of a (case-only) rename stays as given.
      expect(await fsx.onDisk('v', 'notes/sub/a.md', true)).toBe(sensitive ? 'notes/sub/a.md' : 'Notes/Sub/a.md');
      await expect(fsx.onDisk('v', '../x.md')).rejects.toMatchObject({ status: 400 });
      // Folders behind a symlink are not listed (review S′): the rest stays as given.
      const outside = path.join(dir, 'outside');
      fs.mkdirSync(path.join(outside, 'Sub'), { recursive: true });
      fs.symlinkSync(outside, path.join(fsx.root('v'), 'Link'));
      expect(await fsx.onDisk('v', 'link/sub/x.md')).toBe(sensitive ? 'link/sub/x.md' : 'Link/sub/x.md');
      // Cached probe: case-sensitive file systems skip the listings for ASCII paths, with the same result.
      expect(await (fsx as any).caseSensitive('v')).toBe(sensitive);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('move, delete, protect, write and create in another spelling act on the entry on disk', async (ctx) => {
    if (caseSensitive()) ctx.skip();
    await admin.post(`/vaults/${vaultId}/files`, { path: 'Mappe24/Kind.md', type: 'file', content: 'kind' });
    // Protection in the wrong spelling is stored with the spelling on disk.
    const prot = (await admin.post(`/vaults/${vaultId}/protections`, { path: 'mappe24/kind.md', password: 'pw-123456', lockRead: true })).body.protection;
    expect(prot.path).toBe('Mappe24/Kind.md');
    expect((await admin.post(`/vaults/${vaultId}/protections/${prot.id}/unlock`, { password: 'pw-123456' })).status).toBe(200);
    try {
      const id = fileRow('Mappe24/Kind.md');
      expect(id).not.toBeNull();
      // Move in the wrong spelling: registry row and protection of the child move along.
      expect((await admin.patch(`/vaults/${vaultId}/files`, { from: 'mappe24', to: 'Umzug24' })).status).toBe(200);
      expect(fileRow('Umzug24/Kind.md')).toBe(id);
      expect(fileRow('Mappe24/Kind.md')).toBeNull();
      expect(await protPaths()).toContain('Umzug24/Kind.md');
      expect(await protPaths()).not.toContain('Mappe24/Kind.md');
      const tree = await treePaths();
      expect(tree).toContain('Umzug24/Kind.md');
      expect(tree.some((p) => p.toLowerCase().startsWith('mappe24'))).toBe(false);
      // Delete in the wrong spelling: rows and protection go too.
      expect((await admin.del(`/vaults/${vaultId}/files?path=umzug24`)).status).toBe(200);
      expect(fileRow('Umzug24/Kind.md')).toBeNull();
      expect(await protPaths()).not.toContain('Umzug24/Kind.md');
    } finally {
      await admin.post(`/vaults/${vaultId}/protections/lock`, {});
    }
    // Writing and creating in the wrong spelling: no second registry row, new files land in the folder on disk.
    await admin.post(`/vaults/${vaultId}/files`, { path: 'Text24/B.md', type: 'file', content: 'b' });
    const bid = fileRow('Text24/B.md');
    expect((await admin.put(`/vaults/${vaultId}/content?path=text24/b.md`, { content: 'b neu' })).status).toBe(200);
    expect(fileRow('text24/b.md')).toBeNull();
    expect(fileRow('Text24/B.md')).toBe(bid);
    expect(fs.readFileSync(disk('Text24/B.md'), 'utf8')).toBe('b neu');
    expect((await admin.post(`/vaults/${vaultId}/files`, { path: 'text24/c.md', type: 'file', content: 'c' })).body.entry.path).toBe('Text24/c.md');
    const tree = await treePaths();
    expect(tree).toContain('Text24/c.md');
    expect(tree).not.toContain('text24/c.md');
  });

  it('a protection in another spelling (case-only rename outside, or from before 2.18.1) moves and goes with its folder', async (ctx) => {
    if (caseSensitive()) ctx.skip();
    const db = server.services.db;
    await admin.post(`/vaults/${vaultId}/files`, { path: 'Tresor24/Geheim.md', type: 'file', content: 'streng geheim' });
    const prot = (await admin.post(`/vaults/${vaultId}/protections`, { path: 'Tresor24', password: 'pw-123456', lockRead: true })).body.protection;
    // As after renaming "tresor24" to "Tresor24" in the Finder: the row keeps the old spelling, the check still applies.
    db.run('UPDATE protections SET path = ? WHERE id = ?', 'tresor24', prot.id);
    expect((await admin.get(`/vaults/${vaultId}/content?path=Tresor24/Geheim.md`)).status).toBe(423);
    expect((await admin.post(`/vaults/${vaultId}/protections/${prot.id}/unlock`, { password: 'pw-123456' })).status).toBe(200);
    expect((await admin.patch(`/vaults/${vaultId}/files`, { from: 'Tresor24', to: 'Umzug24b' })).status).toBe(200);
    await admin.post(`/vaults/${vaultId}/protections/lock`, {});
    expect(await protPaths()).toContain('Umzug24b');
    expect(await protPaths()).not.toContain('tresor24');
    const r = await admin.get(`/vaults/${vaultId}/content?path=Umzug24b/Geheim.md`);
    expect(r.status).toBe(423);
    expect(JSON.stringify(r.body)).not.toContain('streng geheim');
    // Deleting takes it along as well.
    db.run('UPDATE protections SET path = ? WHERE id = ?', 'umzug24B', prot.id);
    expect((await admin.post(`/vaults/${vaultId}/protections/${prot.id}/unlock`, { password: 'pw-123456' })).status).toBe(200);
    expect((await admin.del(`/vaults/${vaultId}/files?path=Umzug24b`)).status).toBe(200);
    await admin.post(`/vaults/${vaultId}/protections/lock`, {});
    expect(db.get('SELECT 1 AS x FROM protections WHERE id = ?', prot.id)).toBeUndefined();
  });

  it('restoring a deleted note attaches its versions to the path in the spelling on disk', async (ctx) => {
    if (caseSensitive()) ctx.skip();
    const db = server.services.db;
    await admin.post(`/vaults/${vaultId}/files`, { path: 'Ordner24r', type: 'folder' });
    const vid = Number(
      db.run("INSERT INTO file_versions (vault_id, file_id, path, content, author, created_at) VALUES (?, 's24-r', 'ordner24r/Alt.md', 'alter Inhalt', 'x', ?)", vaultId, new Date().toISOString()).lastInsertRowid,
    );
    const r = await admin.post(`/vaults/${vaultId}/history/${vid}/restore`);
    expect(r.status).toBe(200);
    expect(r.body.path).toBe('Ordner24r/Alt.md');
    expect(fileRow('ordner24r/Alt.md')).toBeNull();
    const versions = (await admin.get(`/vaults/${vaultId}/history?path=Ordner24r/Alt.md`)).body.versions as any[];
    expect(versions.map((v) => v.id)).toContain(vid);
  });
});
