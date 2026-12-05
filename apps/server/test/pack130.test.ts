import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

let server: TestServer;
let admin: Client;
let alice: Client;
let bob: Client;
let manager: Client;

beforeAll(async () => {
  server = await startServer();
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice');
  bob = await createUser(admin, server, 'bob');
  manager = await createUser(admin, server, 'manager', { capabilities: ['user.manage'] });
});
afterAll(() => server.close());

describe('hide vault from search', () => {
  it('only the owner sets it, and it removes the vault (and its contents) from the overview search', async () => {
    const vault = (await alice.post('/vaults', { name: 'Geheimprojekt' })).body.vault;
    expect(vault.hideFromSearch).toBe(false);
    await alice.put(`/vaults/${vault.id}/content?path=Plan.md`, { content: 'Zauberwort Kolibri\n' });
    await alice.put(`/vaults/${vault.id}/members/${(await bob.get('/auth/me')).body.user.id}`, { role: 'editor' });
    const search = async (c: Client, q: string) => (await c.get(`/vaults/search?q=${q}`)).body.results.map((r: any) => r.vault.name);
    await expect.poll(() => search(alice, 'Kolibri')).toContain('Geheimprojekt');

    expect((await bob.patch(`/vaults/${vault.id}`, { hideFromSearch: true })).status).toBe(403);
    const r = await alice.patch(`/vaults/${vault.id}`, { hideFromSearch: true });
    expect(r.status).toBe(200);
    expect(r.body.vault.hideFromSearch).toBe(true);
    for (const c of [alice, bob]) {
      expect(await search(c, 'Kolibri')).toEqual([]);
      expect(await search(c, 'Geheim')).toEqual([]);
      // Still listed in the overview.
      expect((await c.get('/vaults')).body.vaults.find((v: any) => v.id === vault.id).hideFromSearch).toBe(true);
    }
    await alice.patch(`/vaults/${vault.id}`, { hideFromSearch: false });
    expect(await search(bob, 'Kolibri')).toContain('Geheimprojekt');
  });
});

describe('invites', () => {
  const anon = () => new Client(server.url);

  it('are disabled by default and switched on in the server settings', async () => {
    const created = (await admin.post('/admin/invites', {})).body.invite;
    expect((await anon().get(`/invites/${created.token}`)).status).toBe(404);
    expect((await anon().get('/info')).body.invitesEnabled).toBe(false);
    expect((await manager.put('/admin/settings', { invitesEnabled: true })).status).toBe(403);
    expect((await admin.put('/admin/settings', { invitesEnabled: true })).body.settings.invitesEnabled).toBe(true);
    expect((await anon().get('/info')).body.invitesEnabled).toBe(true);
    expect((await anon().get(`/invites/${created.token}`)).body.invite).toMatchObject({ valid: true, vaults: [] });
    expect((await anon().get('/invites/falsch')).body.invite.valid).toBe(false);
  });

  it('registers accounts with vault access, limited by uses', async () => {
    const vault = (await admin.post('/vaults', { name: 'Team-Wiki' })).body.vault;
    expect((await alice.get('/admin/invites')).status).toBe(403);
    // Admins may only hand out their own vaults (they do not read foreign ones).
    const foreign = (await alice.post('/vaults', { name: 'Alices Vault' })).body.vault;
    expect((await admin.post('/admin/invites', { vaults: [{ vaultId: foreign.id, role: 'viewer' }] })).status).toBe(403);
    // User managers may create invites, but no vault access.
    expect((await manager.post('/admin/invites', { vaults: [{ vaultId: vault.id, role: 'editor' }] })).status).toBe(403);
    expect((await manager.post('/admin/invites', { label: 'ohne Vault' })).status).toBe(200);

    const invite = (await admin.post('/admin/invites', { label: 'Team', maxUses: 1, vaults: [{ vaultId: vault.id, role: 'editor' }] })).body.invite;
    expect(invite).toMatchObject({ label: 'Team', maxUses: 1, uses: 0, status: 'active', vaults: [{ vaultId: vault.id, name: 'Team-Wiki', role: 'editor' }] });
    expect((await anon().get(`/invites/${invite.token}`)).body.invite.vaults).toEqual(['Team-Wiki']);

    expect((await anon().post(`/invites/${invite.token}/accept`, { username: 'x', password: 'kurz' })).status).toBe(400);
    // Taken user name: the use is released again.
    expect((await anon().post(`/invites/${invite.token}/accept`, { username: 'alice', password: 'langes-passwort' })).status).toBe(409);
    const carla = anon();
    const r = await carla.post(`/invites/${invite.token}/accept`, { username: 'carla', displayName: 'Carla', password: 'carla-password' });
    expect(r.status).toBe(200);
    carla.token = r.body.token;
    expect(r.body.user).toMatchObject({ username: 'carla', displayName: 'Carla', isAdmin: false });
    const vaults = (await carla.get('/vaults')).body.vaults;
    expect(vaults.find((v: any) => v.id === vault.id).role).toBe('editor');

    // Used up.
    expect((await anon().post(`/invites/${invite.token}/accept`, { username: 'dora', password: 'dora-password' })).status).toBe(404);
    expect((await anon().get(`/invites/${invite.token}`)).body.invite.valid).toBe(false);
    const listed = (await admin.get('/admin/invites')).body.invites.find((i: any) => i.id === invite.id);
    expect(listed).toMatchObject({ uses: 1, status: 'used-up' });
    expect(listed.usedBy.map((u: any) => u.user.username)).toEqual(['carla']);
  });

  it('concurrent registrations never exceed the limit', async () => {
    const invite = (await admin.post('/admin/invites', { maxUses: 2 })).body.invite;
    const results = await Promise.all(['eva', 'fred', 'gina', 'hans'].map((u) => anon().post(`/invites/${invite.token}/accept`, { username: u, password: `${u}-password` })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(2);
  });

  it('expire and can be deleted', async () => {
    expect((await admin.post('/admin/invites', { expiresAt: new Date(Date.now() - 1000).toISOString() })).status).toBe(400);
    const invite = (await admin.post('/admin/invites', { expiresAt: new Date(Date.now() + 60_000).toISOString() })).body.invite;
    server.services.db.run('UPDATE invites SET expires_at = ? WHERE id = ?', new Date(Date.now() - 1000).toISOString(), invite.id);
    expect((await admin.get('/admin/invites')).body.invites.find((i: any) => i.id === invite.id).status).toBe('expired');
    expect((await anon().post(`/invites/${invite.token}/accept`, { username: 'ida', password: 'ida-password' })).status).toBe(404);

    const other = (await admin.post('/admin/invites', {})).body.invite;
    expect((await admin.del(`/admin/invites/${other.id}`)).status).toBe(200);
    expect((await anon().get(`/invites/${other.token}`)).body.invite.valid).toBe(false);
    expect((await admin.del(`/admin/invites/${other.id}`)).status).toBe(404);
  });
});
