import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/** 2.10: form and low performance mode of the galaxies, the vault graph (`/vaults/universe`) with links between vaults. */

let server: TestServer;
let admin: Client;
let alice: Client;

beforeAll(async () => {
  server = await startServer();
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice');
});
afterAll(() => server.close());

describe('galaxy form and low performance mode', () => {
  it('are set by the admin and shown to visitors', async () => {
    const s = (await admin.get('/admin/settings')).body.settings;
    expect(s).toMatchObject({ galaxyShape: 'spiral', galaxyLowPerf: false });
    expect((await admin.put('/admin/settings', { galaxyShape: 'blob' })).status).toBe(400);
    expect((await alice.put('/admin/settings', { galaxyShape: 'ring' })).status).toBe(403);
    expect((await admin.put('/admin/settings', { galaxyShape: 'barred', galaxyLowPerf: true })).body.settings).toMatchObject({ galaxyShape: 'barred', galaxyLowPerf: true });
    expect((await new Client(server.url).get('/info')).body).toMatchObject({ galaxyShape: 'barred', galaxyLowPerf: true });
    await admin.put('/admin/settings', { galaxyShape: 'spiral', galaxyLowPerf: false });
  });

  it('can be chosen per user', async () => {
    expect((await alice.patch('/auth/me/settings', { galaxy: { shape: 'ring', lowPerf: 'on' } })).status).toBe(200);
    expect((await alice.get('/auth/me/settings')).body.settings.galaxy).toEqual({ shape: 'ring', lowPerf: 'on', showCourses: false });
    expect((await alice.patch('/auth/me/settings', { galaxy: { shape: 'cube' } })).status).toBe(400);
  });
});

describe('vault graph', () => {
  it('holds the vaults with folders and notes, links between them, without archived and hidden vaults', async () => {
    const work = (await alice.post('/vaults', { name: 'Arbeit' })).body.vault;
    const home = (await alice.post('/vaults', { name: 'Privat' })).body.vault;
    const secret = (await alice.post('/vaults', { name: 'Geheim' })).body.vault;
    const old = (await alice.post('/vaults', { name: 'Alt' })).body.vault;
    await alice.put(`/vaults/${work.id}/content?path=Projekte/Plan.md`, { content: 'Siehe [[Privat:Rezepte/Kuchen]] und [[Privat:]] und [[Fremd:X]]\n' });
    await alice.put(`/vaults/${work.id}/content?path=Notiz.md`, { content: '[Link](obsidian://open?vault=Privat&file=Rezepte%2FKuchen)\n' });
    await alice.put(`/vaults/${work.id}/content?path=Bild.png`, { content: 'x' });
    await alice.put(`/vaults/${home.id}/content?path=Rezepte/Kuchen.md`, { content: '# Kuchen\n' });
    await alice.put(`/vaults/${secret.id}/content?path=A.md`, { content: '[[Arbeit:Notiz]]\n' });
    await alice.patch(`/vaults/${secret.id}`, { hideFromSearch: true });
    await alice.put(`/vaults/${old.id}/state`, { archived: true });

    const u = (await alice.get('/vaults/universe')).body;
    expect(u.serverName).toBe('Vault Server');
    expect(u.vaults.map((v: any) => v.name).sort()).toEqual(['Arbeit', 'Privat']);
    const w = u.vaults.find((v: any) => v.id === work.id);
    expect(w.entries).toEqual(
      expect.arrayContaining([
        { path: 'Projekte', type: 'folder' },
        { path: 'Projekte/Plan.md', type: 'file' },
        { path: 'Notiz.md', type: 'file' },
      ]),
    );
    expect(w.entries.some((e: any) => e.path === 'Bild.png')).toBe(false);
    const links = u.links.map((l: any) => `${l.fromPath}>${l.toVault === home.id ? 'Privat' : l.toVault}:${l.toPath}`).sort();
    expect(links).toEqual(['Notiz.md>Privat:Rezepte/Kuchen.md', 'Projekte/Plan.md>Privat:Rezepte/Kuchen.md', 'Projekte/Plan.md>Privat:null']);

    // Others see only their own vaults.
    const bob = await createUser(admin, server, 'bob');
    expect((await bob.get('/vaults/universe')).body.vaults).toEqual([]);
  });
});
