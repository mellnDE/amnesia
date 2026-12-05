import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Client, createUser, setupAdmin, sleep, startServer, waitFor, type TestServer } from './helpers.js';

/*
 * 2.18.2, Q-24: the vault trash can be listed and put back – attachments and folders too, with their history; read
 * protections are respected (never back unprotected, hidden while locked).
 */

let server: TestServer;
let admin: Client;
let bob: Client;
let carol: Client;
let vaultId: string;

const disk = (...p: string[]) => path.join(server.dataDir, 'vaults', vaultId, ...p);
const tree = async (c: Client = admin): Promise<string[]> => (await c.get(`/vaults/${vaultId}/tree`)).body.entries.map((e: any) => e.path);
const trash = async (c: Client = admin): Promise<any[]> => (await c.get(`/vaults/${vaultId}/trash`)).body.items;
const del = (c: Client, p: string) => c.del(`/vaults/${vaultId}/files?path=${encodeURIComponent(p)}`);
const restore = (c: Client, name: string) => c.post(`/vaults/${vaultId}/trash/restore`, { name });
const note = (p: string, content: string) => admin.post(`/vaults/${vaultId}/files`, { path: p, type: 'file', content });

beforeAll(async () => {
  server = await startServer();
  await server.services.workspace.watcherReady();
  admin = await setupAdmin(server);
  bob = await createUser(admin, server, 'bob');
  carol = await createUser(admin, server, 'carol');
  const ids = Object.fromEntries((await admin.get('/admin/users')).body.users.map((u: any) => [u.username, u.id]));
  vaultId = (await admin.post('/vaults', { name: 'Papierkorb' })).body.vault.id;
  await admin.put(`/vaults/${vaultId}/members/${ids.bob}`, { role: 'editor' });
  await admin.put(`/vaults/${vaultId}/members/${ids.carol}`, { role: 'viewer' });
  await admin.get(`/vaults/${vaultId}/tree`);
});

afterAll(async () => {
  await server.close();
});

describe('Q-24: vault trash', () => {
  it('an attachment goes into the trash, is listed with its old path and comes back there', async () => {
    await admin.put(`/vaults/${vaultId}/raw?path=${encodeURIComponent('Bilder/Foto.png')}`, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
    const r = await del(admin, 'Bilder/Foto.png');
    expect(r.status).toBe(200);
    expect(r.body.trash).toBe('Foto.png');
    expect(fs.existsSync(disk('.trash', 'Foto.png'))).toBe(true);
    const items = await trash();
    expect(items).toEqual([expect.objectContaining({ name: 'Foto.png', path: 'Bilder/Foto.png', type: 'file', files: 1, by: 'admin' })]);
    const back = await restore(admin, 'Foto.png');
    expect(back.status).toBe(200);
    expect(back.body.path).toBe('Bilder/Foto.png');
    expect(await tree()).toContain('Bilder/Foto.png');
    expect((await admin.req('GET', `/vaults/${vaultId}/raw?path=Bilder/Foto.png`, undefined, true)).body).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]));
    expect(await trash()).toEqual([]);
    expect(fs.existsSync(disk('.trash', 'Foto.png'))).toBe(false);
  });

  it('a folder comes back with everything in it; its notes get their history back', async () => {
    const id = (await note('Projekt/Plan.md', 'Erster Plan')).body.entry.id;
    await note('Projekt/Unter/Idee.md', 'Idee');
    await admin.put(`/vaults/${vaultId}/raw?path=${encodeURIComponent('Projekt/Skizze.png')}`, Buffer.from([1, 2, 3]));
    expect((await del(admin, 'Projekt')).body.trash).toBe('Projekt');
    expect(await tree()).not.toContain('Projekt/Plan.md');
    const [item] = await trash();
    expect(item).toMatchObject({ name: 'Projekt', path: 'Projekt', type: 'folder', files: 3 });
    // The note's last state is in the history of deleted files – the trash entry names it, so the dialog shows it once.
    const deleted = (await admin.get(`/vaults/${vaultId}/history/deleted`)).body.files as any[];
    const plan = deleted.find((f) => f.path === 'Projekt/Plan.md');
    expect(plan).toBeTruthy();
    expect(item.versionIds).toContain(plan.id);

    expect((await restore(admin, 'Projekt')).body.path).toBe('Projekt');
    const paths = await tree();
    for (const p of ['Projekt', 'Projekt/Plan.md', 'Projekt/Unter', 'Projekt/Unter/Idee.md', 'Projekt/Skizze.png']) expect(paths).toContain(p);
    expect((await admin.get(`/vaults/${vaultId}/content?path=Projekt/Plan.md`)).body.content).toBe('Erster Plan');
    // History: attached to the restored note, gone from "deleted files".
    const versions = (await admin.get(`/vaults/${vaultId}/history?path=Projekt/Plan.md`)).body.versions as any[];
    expect(versions.length).toBeGreaterThan(0);
    expect(((await admin.get(`/vaults/${vaultId}/history/deleted`)).body.files as any[]).some((f) => f.path === 'Projekt/Plan.md')).toBe(false);
    // Search finds it again (indexed), the registry row is new (the old id stays unused).
    await waitFor(async () => (await admin.get(`/vaults/${vaultId}/search?q=Erster`)).body.hits.length > 0, 3000, 'indexed');
    expect(server.services.db.get('SELECT 1 AS x FROM files WHERE id = ?', id)).toBeUndefined();
  });

  it('the restored note gets no extra version from the watcher (our own move)', async () => {
    await note('Ruhig.md', 'ruhig');
    await del(admin, 'Ruhig.md');
    await restore(admin, 'Ruhig.md');
    const before = (await admin.get(`/vaults/${vaultId}/history?path=Ruhig.md`)).body.versions.length;
    await sleep(800);
    expect((await admin.get(`/vaults/${vaultId}/history?path=Ruhig.md`)).body.versions.length).toBe(before);
  });

  it('a taken path gets a free name (" 1"), missing parent folders are created again', async () => {
    await note('Doppelt.md', 'alt');
    await del(admin, 'Doppelt.md');
    await note('Doppelt.md', 'neu');
    expect((await restore(admin, 'Doppelt.md')).body.path).toBe('Doppelt 1.md');
    expect((await admin.get(`/vaults/${vaultId}/content?path=${encodeURIComponent('Doppelt 1.md')}`)).body.content).toBe('alt');
    expect((await admin.get(`/vaults/${vaultId}/content?path=Doppelt.md`)).body.content).toBe('neu');

    await note('Weit/Weg/Tief.md', 'tief');
    await del(admin, 'Weit/Weg/Tief.md');
    await del(admin, 'Weit');
    const name = (await trash()).find((i) => i.path === 'Weit/Weg/Tief.md').name;
    expect((await restore(admin, name)).body.path).toBe('Weit/Weg/Tief.md');
    const paths = await tree();
    expect(paths).toContain('Weit');
    expect(paths).toContain('Weit/Weg');
  });

  it('two deletes of the same name are two entries ("Name 1" in the trash)', async () => {
    await note('A/Gleich.md', 'a');
    await note('B/Gleich.md', 'b');
    expect((await del(admin, 'A/Gleich.md')).body.trash).toBe('Gleich.md');
    expect((await del(admin, 'B/Gleich.md')).body.trash).toBe('Gleich 1.md');
    expect((await restore(admin, 'Gleich 1.md')).body.path).toBe('B/Gleich.md');
    expect((await admin.get(`/vaults/${vaultId}/content?path=B/Gleich.md`)).body.content).toBe('b');
    expect((await restore(admin, 'Gleich.md')).body.path).toBe('A/Gleich.md');
  });

  it('only entries deleted through the app are offered; names are checked', async () => {
    fs.writeFileSync(disk('.trash', 'Von Hand.md'), 'von Obsidian oder per Hand');
    expect((await trash()).some((i) => i.name === 'Von Hand.md')).toBe(false);
    expect((await restore(admin, 'Von Hand.md')).status).toBe(404);
    expect((await restore(admin, '../Ausbruch.md')).status).toBe(400);
    expect((await restore(admin, '.vault-trash.json')).status).toBe(400);
    // An entry removed from the trash outside the app is gone from the list.
    await note('Leer.md', 'x');
    await del(admin, 'Leer.md');
    fs.rmSync(disk('.trash', 'Leer.md'));
    expect((await trash()).some((i) => i.name === 'Leer.md')).toBe(false);
    expect((await restore(admin, 'Leer.md')).status).toBe(404);
  });

  it('needs write access: viewers neither list nor restore', async () => {
    await note('Leser.md', 'x');
    await del(admin, 'Leser.md');
    expect((await carol.get(`/vaults/${vaultId}/trash`)).status).toBe(403);
    expect((await restore(carol, 'Leser.md')).status).toBe(403);
    expect((await trash(bob)).some((i) => i.name === 'Leser.md')).toBe(true);
    expect((await restore(bob, 'Leser.md')).status).toBe(200);
  });

  it('permanent mode: nothing goes into the trash, no undo', async () => {
    await admin.put(`/vaults/${vaultId}/settings`, { files: { deleteMode: 'permanent' } });
    try {
      await note('Endgültig.md', 'x');
      const r = await del(admin, 'Endgültig.md');
      expect(r.status).toBe(200);
      expect(r.body.trash).toBeNull();
      expect((await trash()).some((i) => i.path === 'Endgültig.md')).toBe(false);
    } finally {
      await admin.put(`/vaults/${vaultId}/settings`, { files: { deleteMode: 'trash' } });
    }
  });
});

describe('Q-24: trash and password protection', () => {
  it('an entry whose read protection went with it is never offered (it would come back unprotected)', async () => {
    await note('Geheim/Konto.md', 'Kontostand');
    const pid = (await admin.post(`/vaults/${vaultId}/protections`, { path: 'Geheim', password: 'geheim-1', lockRead: true })).body.protection.id;
    await admin.post(`/vaults/${vaultId}/protections/${pid}/unlock`, { password: 'geheim-1' });
    const r = await del(admin, 'Geheim');
    expect(r.status).toBe(200);
    expect(r.body.trash).toBeNull();
    expect((await trash()).some((i) => i.path === 'Geheim')).toBe(false);
    expect((await restore(admin, 'Geheim')).status).toBe(404);
    expect(await tree()).not.toContain('Geheim/Konto.md');

    // A folder that contains a read-protected note: the note is trashed apart and never offered, the rest comes back (Q-113).
    await note('Mappe/Brief.md', 'privat');
    await note('Mappe/Offen.md', 'offen');
    const nid = (await admin.post(`/vaults/${vaultId}/protections`, { path: 'Mappe/Brief.md', password: 'brief-12', lockRead: true })).body.protection.id;
    await admin.post(`/vaults/${vaultId}/protections/${nid}/unlock`, { password: 'brief-12' });
    expect((await del(admin, 'Mappe')).body.trash).toBe('Mappe');
    expect((await trash()).find((i) => i.path === 'Mappe')?.files).toBe(1);
    expect((await trash()).some((i) => i.path === 'Mappe/Brief.md')).toBe(false);
  });

  it('below a protected folder: offered only while unlocked, and it comes back protected', async () => {
    await note('Tresor/Alt.md', 'alter Inhalt');
    await note('Tresor/Bleibt.md', 'bleibt');
    const pid = (await admin.post(`/vaults/${vaultId}/protections`, { path: 'Tresor', password: 'tresor-1', lockRead: true })).body.protection.id;
    await admin.post(`/vaults/${vaultId}/protections/${pid}/unlock`, { password: 'tresor-1' });
    const r = await del(admin, 'Tresor/Alt.md');
    expect(r.body.trash).toBe('Alt.md');
    expect((await trash()).some((i) => i.name === 'Alt.md')).toBe(true);
    // Bob has not unlocked: hidden, and restoring looks like a missing entry.
    expect((await trash(bob)).some((i) => i.name === 'Alt.md')).toBe(false);
    expect((await restore(bob, 'Alt.md')).status).toBe(404);
    // Locked again: hidden for the owner as well.
    await admin.post(`/vaults/${vaultId}/protections/lock`, {});
    expect((await trash()).some((i) => i.name === 'Alt.md')).toBe(false);
    await admin.post(`/vaults/${vaultId}/protections/${pid}/unlock`, { password: 'tresor-1' });
    expect((await restore(admin, 'Alt.md')).body.path).toBe('Tresor/Alt.md');
    // Back under the protection: bob cannot read it.
    expect((await bob.get(`/vaults/${vaultId}/content?path=Tresor/Alt.md`)).status).toBe(423);
  });

  it('once the folder protection above is gone, the entry stays hidden (it was deleted under the protection)', async () => {
    await note('Kiste/Inhalt.md', 'vertraulich');
    const pid = (await admin.post(`/vaults/${vaultId}/protections`, { path: 'Kiste', password: 'kiste-12', lockRead: true })).body.protection.id;
    await admin.post(`/vaults/${vaultId}/protections/${pid}/unlock`, { password: 'kiste-12' });
    expect((await del(admin, 'Kiste/Inhalt.md')).body.trash).toBe('Inhalt.md');
    await admin.req('DELETE', `/vaults/${vaultId}/protections/${pid}`, { password: 'kiste-12' });
    expect((await admin.get(`/vaults/${vaultId}/protections`)).body.protections.some((p: any) => p.id === pid)).toBe(false);
    expect((await trash()).some((i) => i.name === 'Inhalt.md')).toBe(false);
    expect((await restore(admin, 'Inhalt.md')).status).toBe(404);
  });
});

describe('Prüfung B: the record belongs to exactly its entry; one trash operation at a time', () => {
  it('B-1: an entry of the same name put into the trash later (e.g. a protected note by Obsidian) is not offered under the old record', async () => {
    await note('Public/a.md', 'public');
    expect((await del(admin, 'Public/a.md')).body.trash).toBe('a.md');
    // Removed outside the app, then Obsidian moves a read-protected note of the same name into the trash.
    fs.rmSync(disk('.trash', 'a.md'));
    await note('Geheim2/a.md', 'GEHEIM');
    await admin.post(`/vaults/${vaultId}/protections`, { path: 'Geheim2', password: 'geheim-1', lockRead: true });
    expect((await bob.get(`/vaults/${vaultId}/content?path=Geheim2/a.md`)).status).toBe(423);
    fs.renameSync(disk('Geheim2', 'a.md'), disk('.trash', 'a.md'));
    await sleep(800);
    expect((await trash(bob)).some((i) => i.name === 'a.md')).toBe(false);
    expect((await restore(bob, 'a.md')).status).toBe(404);
    expect(fs.existsSync(disk('Public', 'a.md'))).toBe(false);
    expect(fs.readFileSync(disk('.trash', 'a.md'), 'utf8')).toBe('GEHEIM');
  });

  it('B-1: an entry changed in the trash (file replaced, folder content changed) is no longer offered', async () => {
    await note('Ersetzt.md', 'alt');
    await del(admin, 'Ersetzt.md');
    fs.rmSync(disk('.trash', 'Ersetzt.md'));
    fs.writeFileSync(disk('.trash', 'Ersetzt.md'), 'neu und länger');
    expect((await trash()).some((i) => i.name === 'Ersetzt.md')).toBe(false);

    await note('Mappe2/x.md', 'x');
    await del(admin, 'Mappe2');
    expect((await trash()).some((i) => i.name === 'Mappe2')).toBe(true);
    fs.writeFileSync(disk('.trash', 'Mappe2', 'fremd.md'), 'untergeschoben');
    expect((await trash()).some((i) => i.name === 'Mappe2')).toBe(false);
    expect((await restore(admin, 'Mappe2')).status).toBe(404);
  });

  it('B-2: two deletes of the same name at once get two trash entries, nothing is overwritten', async () => {
    await note('X/b.md', 'x-content');
    await note('Y/b.md', 'y-content');
    const rs = await Promise.all([del(admin, 'X/b.md'), del(admin, 'Y/b.md')]);
    expect(rs.map((r) => r.status)).toEqual([200, 200]);
    expect(new Set(rs.map((r) => r.body.trash))).toEqual(new Set(['b.md', 'b 1.md']));
    const items = (await trash()).filter((i) => i.name === 'b.md' || i.name === 'b 1.md');
    expect(items.map((i) => i.path).sort()).toEqual(['X/b.md', 'Y/b.md']);
    for (const r of rs) await restore(admin, r.body.trash);
    expect((await admin.get(`/vaults/${vaultId}/content?path=X/b.md`)).body.content).toBe('x-content');
    expect((await admin.get(`/vaults/${vaultId}/content?path=Y/b.md`)).body.content).toBe('y-content');
  });

  it('B-3: restoring the same entry twice at once: one succeeds, the other is 404 (not 500)', async () => {
    await note('Z/c.md', 'c');
    await del(admin, 'Z/c.md');
    const rs = await Promise.all([restore(admin, 'c.md'), restore(admin, 'c.md')]);
    expect(rs.map((r) => r.status).sort()).toEqual([200, 404]);
    expect(await tree()).not.toContain('Z/c 1.md');
  });

  it('B-4: a malformed record in the manifest is skipped, the list still works', async () => {
    await note('M/d.md', 'd');
    await del(admin, 'M/d.md');
    const f = disk('.trash', '.vault-trash.json');
    const m = JSON.parse(fs.readFileSync(f, 'utf8'));
    const good = m.items.find((i: any) => i.name === 'd.md');
    m.items = m.items.filter((i: any) => i.name !== 'd.md');
    m.items.push({ name: 'd.md', path: 'M/d.md', type: 'file', guards: [], sealed: false }, { ...good, fileIds: { '': 5 } }, { ...good, deletedAt: 1 }, null, 'x');
    fs.writeFileSync(f, JSON.stringify(m));
    const r = await admin.get(`/vaults/${vaultId}/trash`);
    expect(r.status).toBe(200);
    expect(r.body.items.some((i: any) => i.name === 'd.md')).toBe(false);
  });
});

describe('B-8: the stamp survives copies, chmod and Finder files (Unraid mover, backups)', () => {
  /** Like the Unraid mover / a backup restore: a copy with the times kept – new inode, new ctime. */
  const mover = (p: string) => {
    const st = fs.statSync(p);
    fs.copyFileSync(p, p + '.mv');
    fs.rmSync(p);
    fs.renameSync(p + '.mv', p);
    fs.utimesSync(p, st.atime, st.mtime);
  };

  it('a copy with a new inode, a chmod, a .DS_Store and touched folder times keep the entry on offer', async () => {
    await note('Mv/datei.md', 'umgezogen');
    await del(admin, 'Mv/datei.md');
    await note('Ch/rechte.md', 'chmod');
    await del(admin, 'Ch/rechte.md');
    await note('Fi/Sub/x.md', 'x');
    await del(admin, 'Fi');
    const before = fs.statSync(disk('.trash', 'datei.md')).ino;
    mover(disk('.trash', 'datei.md'));
    expect(fs.statSync(disk('.trash', 'datei.md')).ino).not.toBe(before);
    fs.chmodSync(disk('.trash', 'rechte.md'), 0o600);
    fs.writeFileSync(disk('.trash', 'Fi', '.DS_Store'), 'finder');
    fs.writeFileSync(disk('.trash', 'Fi', 'Sub', '._x.md'), 'apple double');
    fs.utimesSync(disk('.trash', 'Fi'), new Date(), new Date());
    const names = (await trash()).map((i) => i.name);
    for (const n of ['datei.md', 'rechte.md', 'Fi']) expect(names).toContain(n);
    expect((await restore(admin, 'datei.md')).body.path).toBe('Mv/datei.md');
    expect((await admin.get(`/vaults/${vaultId}/content?path=Mv/datei.md`)).body.content).toBe('umgezogen');
    expect((await restore(admin, 'Fi')).status).toBe(200);
  });

  it('a copied entry with other content is still refused (B-1)', async () => {
    await note('Kopie/e.md', 'eins');
    await del(admin, 'Kopie/e.md');
    const p = disk('.trash', 'e.md');
    const st = fs.statSync(p);
    fs.rmSync(p);
    fs.writeFileSync(p, 'zwei'); // same size, other content
    fs.utimesSync(p, st.atime, st.mtime);
    expect((await trash()).some((i) => i.name === 'e.md')).toBe(false);
    expect((await restore(admin, 'e.md')).status).toBe(404);
  });

  it('untouched entries are recognised without reading their files (fast path); version-2 records stay valid that way', async () => {
    await note('Schnell/Unter/s.md', 'schnell');
    await del(admin, 'Schnell');
    const { TrashBin } = await import('../src/services/trash.js');
    const spy = vi.spyOn(TrashBin.prototype as any, 'visibleFiles');
    try {
      expect((await trash()).some((i) => i.name === 'Schnell')).toBe(true);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
    // A record of version 2 (no content hashes): valid while inode, device and ctime match, else gone.
    const f = disk('.trash', '.vault-trash.json');
    const m = JSON.parse(fs.readFileSync(f, 'utf8'));
    const rec = m.items.find((i: any) => i.name === 'Schnell');
    const { content: _drop, ...soft } = rec.stamp;
    rec.stamp = { ...soft, size: 0, mtimeMs: 1, files: ['Unter/s.md'] };
    fs.writeFileSync(f, JSON.stringify(m));
    expect((await trash()).some((i) => i.name === 'Schnell')).toBe(true);
    fs.utimesSync(disk('.trash', 'Schnell'), new Date(), new Date());
    fs.chmodSync(disk('.trash', 'Schnell'), 0o755);
    expect((await trash()).some((i) => i.name === 'Schnell')).toBe(false);
  });
});
