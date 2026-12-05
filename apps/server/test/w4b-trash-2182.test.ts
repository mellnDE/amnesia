import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, setupAdmin, startServer, type TestServer } from './helpers.js';

/*
 * 2.18.2, Welle 4 (W4-B): the vault trash and password protection – write protections come back with the entry
 * (Q-112), read-protected parts of a folder are trashed apart (Q-113), a file where the parent folder was (Q-116).
 */

let server: TestServer;
let admin: Client;
let vaultId: string;

const disk = (...p: string[]) => path.join(server.dataDir, 'vaults', vaultId, ...p);
const tree = async (): Promise<any[]> => (await admin.get(`/vaults/${vaultId}/tree`)).body.entries;
const trash = async (): Promise<any[]> => (await admin.get(`/vaults/${vaultId}/trash`)).body.items;
const del = (p: string) => admin.del(`/vaults/${vaultId}/files?path=${encodeURIComponent(p)}`);
const restore = (name: string) => admin.post(`/vaults/${vaultId}/trash/restore`, { name });
const note = (p: string, content: string) => admin.post(`/vaults/${vaultId}/files`, { path: p, type: 'file', content });
const protect = async (p: string, password: string, lockRead = false) => {
  const r = await admin.post(`/vaults/${vaultId}/protections`, { path: p, password, lockRead });
  expect(r.status).toBe(200);
  await admin.post(`/vaults/${vaultId}/protections/${r.body.protection.id}/unlock`, { password });
  return r.body.protection.id as string;
};
const protections = async (): Promise<any[]> => (await admin.get(`/vaults/${vaultId}/protections`)).body.protections;
/** All rows, also those parked in the trash (not listed by the API). */
const rows = (): { id: string; path: string }[] => (server.services.protections as any).all(vaultId);
const writeLocked = (p: string) => server.services.protections.isLocked(vaultId, null, p, 'write');

beforeAll(async () => {
  server = await startServer();
  await server.services.workspace.watcherReady();
  admin = await setupAdmin(server);
  vaultId = (await admin.post('/vaults', { name: 'Papierkorb W4' })).body.vault.id;
  await admin.get(`/vaults/${vaultId}/tree`);
});

afterAll(async () => {
  await server.close();
});

describe('Q-112: write protections come back from the trash', () => {
  it('"Rückgängig" after deleting a write-protected note: same protection, same unlock, marker in the tree', async () => {
    await note('Vorlagen/Brief.md', 'Sehr geehrte …');
    const id = await protect('Vorlagen/Brief.md', 'vorlage-1');
    const r = await del('Vorlagen/Brief.md');
    expect(r.body.trash).toBe('Brief.md');
    // Parked in the trash: no protection of the vault (list, lock checks), but not gone.
    expect((await protections()).some((p) => p.id === id)).toBe(false);
    expect(rows().find((p) => p.id === id)?.path).toBe('.trash/Brief.md');
    expect((await restore('Brief.md')).body.path).toBe('Vorlagen/Brief.md');
    const back = (await protections()).find((p) => p.id === id);
    expect(back).toMatchObject({ path: 'Vorlagen/Brief.md', isFolder: false, lockRead: false, unlocked: true });
    expect(writeLocked('Vorlagen/Brief.md')).toBe(true);
    expect((await tree()).find((e) => e.path === 'Vorlagen/Brief.md')?.protection).toEqual({ id, lockRead: false });
  });

  it('a folder restored under a new name keeps the protections inside it, relative to the entry', async () => {
    await note('Ablage/Sub/Vorlage.md', 'Vorlage');
    await note('Ablage/frei.md', 'frei');
    const sub = await protect('Ablage/Sub', 'ablage-1');
    const tpl = await protect('Ablage/Sub/Vorlage.md', 'ablage-2');
    expect((await del('Ablage')).body.trash).toBe('Ablage');
    expect(writeLocked('Ablage/Sub/Vorlage.md')).toBe(false);
    // Meanwhile the old name is taken again: it comes back as "Ablage 1".
    await admin.post(`/vaults/${vaultId}/files`, { path: 'Ablage', type: 'folder' });
    expect((await restore('Ablage')).body.path).toBe('Ablage 1');
    const list = await protections();
    expect(list.find((p) => p.id === sub)).toMatchObject({ path: 'Ablage 1/Sub', isFolder: true });
    expect(list.find((p) => p.id === tpl)).toMatchObject({ path: 'Ablage 1/Sub/Vorlage.md' });
    expect(writeLocked('Ablage 1/Sub/Vorlage.md')).toBe(true);
    expect(writeLocked('Ablage/Sub/Vorlage.md')).toBe(false);
    expect(writeLocked('Ablage 1/frei.md')).toBe(false);
  });

  it('parked rows of an entry removed outside the app are dropped; a later entry of that name never gets them', async () => {
    await note('Alt/Muster.md', 'alt');
    const old = await protect('Alt/Muster.md', 'muster-1');
    expect((await del('Alt/Muster.md')).body.trash).toBe('Muster.md');
    // Emptied by hand / Obsidian: the record no longer counts.
    fs.rmSync(disk('.trash', 'Muster.md'));
    await note('Neu/Muster.md', 'neu');
    const r = await del('Neu/Muster.md');
    expect(r.body.trash).toBe('Muster.md');
    expect(rows().some((p) => p.id === old)).toBe(false);
    expect((await restore('Muster.md')).body.path).toBe('Neu/Muster.md');
    expect(writeLocked('Neu/Muster.md')).toBe(false);
  });

  it('a record from before (no parked rows) still restores, unprotected as before', async () => {
    await note('Ohne/Notiz.md', 'x');
    expect((await del('Ohne/Notiz.md')).body.trash).toBe('Notiz.md');
    expect((await restore('Notiz.md')).body.path).toBe('Ohne/Notiz.md');
    expect(writeLocked('Ohne/Notiz.md')).toBe(false);
  });

  it('permanent delete: the write protection goes with the file', async () => {
    await admin.put(`/vaults/${vaultId}/settings`, { files: { deleteMode: 'permanent' } });
    try {
      await note('Weg/Fest.md', 'x');
      const id = await protect('Weg/Fest.md', 'fest-123');
      expect((await del('Weg/Fest.md')).body.trash).toBeNull();
      expect(rows().some((p) => p.id === id)).toBe(false);
    } finally {
      await admin.put(`/vaults/${vaultId}/settings`, { files: { deleteMode: 'trash' } });
    }
  });
});

describe('Q-113: a folder with a read-protected note inside', () => {
  it('goes into the trash without the protected note; the rest comes back, the protected note never', async () => {
    await note('Mappe/Brief.md', 'privat');
    await note('Mappe/Offen.md', 'offen');
    await protect('Mappe/Brief.md', 'brief-12', true);
    const r = await del('Mappe');
    expect(r.body.trash).toBe('Mappe');
    // Trashed apart (Obsidian sees it in .trash), without a record: never offered.
    expect(fs.existsSync(disk('.trash', 'Brief.md'))).toBe(true);
    expect(fs.existsSync(disk('.trash', 'Mappe', 'Brief.md'))).toBe(false);
    const items = await trash();
    expect(items.find((i) => i.name === 'Mappe')).toMatchObject({ files: 1, type: 'folder' });
    expect(items.some((i) => i.name === 'Brief.md')).toBe(false);
    expect((await restore('Brief.md')).status).toBe(404);
    expect((await restore('Mappe')).body.path).toBe('Mappe');
    const paths = (await tree()).map((e) => e.path);
    expect(paths).toContain('Mappe/Offen.md');
    expect(paths).not.toContain('Mappe/Brief.md');
  });

  it('a read-protected folder itself stays sealed as a whole', async () => {
    await note('Tresor2/Konto.md', 'Kontostand');
    await protect('Tresor2', 'tresor-2', true);
    expect((await del('Tresor2')).body.trash).toBeNull();
    expect((await trash()).some((i) => i.path === 'Tresor2')).toBe(false);
  });
});

describe('Q-116: the old parent folder is a file now', () => {
  it('restoring answers 409 with a hint (not 500), and the entry stays in the trash', async () => {
    await note('Kopie/Notiz2.md', 'Text');
    expect((await del('Kopie/Notiz2.md')).body.trash).toBe('Notiz2.md');
    await del('Kopie');
    await admin.put(`/vaults/${vaultId}/raw?path=Kopie`, Buffer.from('binary'));
    const r = await restore('Notiz2.md');
    expect(r.status).toBe(409);
    expect(r.body.message ?? r.body.error).toMatch(/Datei statt des Ordners/);
    expect((await trash()).some((i) => i.name === 'Notiz2.md')).toBe(true);
  });
});

describe('Prüfer W4-B′', () => {
  it('M-1: on case-sensitive disks both twins of a folded read protection are trashed apart; one left over seals the record', async () => {
    const ws = server.services.workspace as any;
    await note('Zwilling/Brief.md', 'privat');
    await note('Zwilling/Offen.md', 'offen');
    // A row in another spelling (as on Linux, where "brief.md" is another file next to "Brief.md").
    const userId = (await admin.get('/auth/me')).body.user?.id ?? null;
    await server.services.protections.create(vaultId, 'Zwilling/brief.md', false, 'zwilling-1', true, userId);
    const fsx = server.services.fsx as any;
    const list = fsx.list.bind(fsx);
    // The twin a case-sensitive file system would list.
    fsx.list = async (v: string) => [...(await list(v)), { path: 'Zwilling/brief.md', type: 'file' }];
    try {
      expect((await ws.sealedParts(vaultId, 'Zwilling')).sort()).toEqual(['Zwilling/Brief.md', 'Zwilling/brief.md']);
      // Fail-closed: a twin left in the rest seals the whole record.
      expect((await ws.trashInfo(vaultId, 'Zwilling', null, ['Zwilling/Brief.md'])).sealed).toBe(true);
      const both = await ws.trashInfo(vaultId, 'Zwilling', null, ['Zwilling/Brief.md', 'Zwilling/brief.md']);
      expect(both).toMatchObject({ sealed: false, files: 1, apart: 2 });
    } finally {
      fsx.list = list;
    }
  });

  it('K-1: no protection on hidden paths; parked rows cannot be unlocked, changed or removed', async () => {
    expect((await admin.post(`/vaults/${vaultId}/protections`, { path: '.trash/X.md', password: 'xxxx-123', lockRead: true })).status).toBe(400);
    await note('Park/Vorlage.md', 'v');
    const id = await protect('Park/Vorlage.md', 'park-123');
    expect((await del('Park/Vorlage.md')).body.trash).toBe('Vorlage.md');
    expect((await admin.post(`/vaults/${vaultId}/protections/${id}/unlock`, { password: 'park-123' })).status).toBe(404);
    expect((await admin.patch(`/vaults/${vaultId}/protections/${id}`, { password: 'park-123', lockRead: true })).status).toBe(404);
    expect((await admin.req('DELETE', `/vaults/${vaultId}/protections/${id}`, { password: 'park-123' })).status).toBe(404);
    expect((await restore('Vorlage.md')).body.path).toBe('Park/Vorlage.md');
    expect((await protections()).find((p) => p.id === id)).toMatchObject({ lockRead: false });
  });

  it('K-2: the delete answer says how many read-protected parts were trashed apart', async () => {
    await note('Mappe3/Brief.md', 'privat');
    await note('Mappe3/Offen.md', 'offen');
    await protect('Mappe3/Brief.md', 'brief-33', true);
    expect((await del('Mappe3')).body).toMatchObject({ trash: 'Mappe3', sealedParts: 1 });
    await note('Mappe4/Offen.md', 'offen');
    expect((await del('Mappe4')).body).toMatchObject({ trash: 'Mappe4', sealedParts: 0 });
  });

  it('K-5: restoring waits for the vault queue (delete, move, create) like the other tree operations', async () => {
    await note('Warte/Notiz.md', 'x');
    expect((await del('Warte/Notiz.md')).body.trash).toBe('Notiz.md');
    const ws = server.services.workspace as any;
    let release!: () => void;
    const held = ws.serial(vaultId, () => new Promise<void>((r) => (release = r)));
    let done = false;
    const pending = restore('Notiz.md').then((r) => ((done = true), r));
    await new Promise((r) => setTimeout(r, 150));
    expect(done).toBe(false);
    release();
    await held;
    expect((await pending).body.path).toBe('Warte/Notiz.md');
  });
});
