import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { treeDocName } from '@vault/shared';
import { Client, connect, createUser, leaveDefaultGroup, setupAdmin, startServer, waitFor, type TestServer } from './helpers.js';

let server: TestServer;
let admin: Client;
let alice: Client;
let bob: Client;
let ids: Record<string, string>;

const png = (w = 64, h = 64, background = '#8b5cf6') => sharp({ create: { width: w, height: h, channels: 3, background } }).png().toBuffer();

beforeAll(async () => {
  server = await startServer();
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice');
  bob = await createUser(admin, server, 'bob');
  ids = Object.fromEntries((await admin.get('/admin/users')).body.users.map((u: any) => [u.username, u.id]));
});
afterAll(async () => {
  await server.close();
});

describe('server branding', () => {
  it('server name toggles default to on and are exposed publicly', async () => {
    const info = (await new Client(server.url).get('/info')).body;
    expect(info).toMatchObject({ showNameOnLogin: true, showNameInHeader: true, iconVersion: 0 });
    expect((await admin.put('/admin/settings', { serverName: '  ' })).status).toBe(400);
    expect((await admin.put('/admin/settings', { showNameOnLogin: false })).body.settings).toMatchObject({ showNameOnLogin: false, showNameInHeader: true });
    expect((await new Client(server.url).get('/info')).body.showNameOnLogin).toBe(false);
    expect((await alice.put('/admin/settings', { showNameInHeader: false })).status).toBe(403);
  });

  it('only admins upload the icon; it is re-encoded, keeps its aspect ratio and is bounded', async () => {
    expect((await alice.req('PUT', '/admin/settings/icon', await png())).status).toBe(403);
    const evil = Buffer.concat([await png(1200, 300), Buffer.from('<html><script>alert(1)</script></html>')]);
    const r = await admin.req('PUT', '/admin/settings/icon', evil);
    expect(r.status).toBe(200);
    const v1 = r.body.iconVersion;
    expect(v1).toBeGreaterThan(0);
    expect((await new Client(server.url).get('/info')).body.iconVersion).toBe(v1);

    // Public (login page), hardened like profile pictures.
    const img = await new Client(server.url).req('GET', `/branding/icon?v=${v1}`, undefined, true);
    expect(img.status).toBe(200);
    expect(img.headers.get('content-type')).toBe('image/webp');
    expect(img.headers.get('x-content-type-options')).toBe('nosniff');
    expect(img.headers.get('content-security-policy')).toContain('sandbox');
    expect(img.body.includes(Buffer.from('<script>'))).toBe(false);
    expect(await sharp(img.body).metadata()).toMatchObject({ format: 'webp', width: 1200, height: 300 });

    // Tall images are scaled down to the maximum height, keeping the ratio.
    const v2 = (await admin.req('PUT', '/admin/settings/icon', await png(400, 1600))).body.iconVersion;
    expect(v2).toBeGreaterThan(v1);
    const tall = await sharp((await new Client(server.url).req('GET', '/branding/icon', undefined, true)).body).metadata();
    expect([tall.width, tall.height]).toEqual([128, 512]);
  });

  it('rejects SVG icons; removing bumps the version (no stale cache)', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>');
    expect((await admin.req('PUT', '/admin/settings/icon', svg)).status).toBe(400);
    const before = (await new Client(server.url).get('/info')).body.iconVersion;
    expect((await admin.req('DELETE', '/admin/settings/icon')).body.iconVersion).toBe(0);
    expect((await new Client(server.url).get('/info')).body.iconVersion).toBe(0);
    expect((await new Client(server.url).get('/branding/icon')).status).toBe(404);
    const again = (await admin.req('PUT', '/admin/settings/icon', await png(64, 64, '#00ff00'))).body.iconVersion;
    expect(again).toBeGreaterThan(before);
  });
});

describe('profile pictures', () => {
  it('a new picture after removing never reuses an old version (browser cache)', async () => {
    const seen = new Set<number>();
    const v1 = (await alice.req('PUT', '/auth/me/avatar', await png(64, 64, '#ff0000'))).body.user.avatarVersion;
    seen.add(v1);
    expect((await alice.req('DELETE', '/auth/me/avatar')).body.user.avatarVersion).toBe(0);
    const v2 = (await alice.req('PUT', '/auth/me/avatar', await png(64, 64, '#0000ff'))).body.user.avatarVersion;
    expect(v2).toBeGreaterThan(0);
    expect(seen.has(v2)).toBe(false);
    const v3 = (await alice.req('PUT', '/auth/me/avatar', await png(64, 64, '#00ff00'))).body.user.avatarVersion;
    expect(v3).toBeGreaterThan(v2);
    // The directory reports 0 for users without a picture.
    const dir = (await bob.get('/users')).body.users;
    expect(dir.find((u: any) => u.id === ids.bob).avatarVersion).toBe(0);
    expect(dir.find((u: any) => u.id === ids.alice).avatarVersion).toBe(v3);
  });

  it('user managers set and remove pictures of others, but not of administrators', async () => {
    const r = await admin.req('PUT', `/admin/users/${ids.bob}/avatar`, await png());
    expect(r.status).toBe(200);
    expect(r.body.user.avatarVersion).toBeGreaterThan(0);
    expect((await bob.req('GET', `/users/${ids.bob}/avatar`, undefined, true)).headers.get('content-type')).toBe('image/webp');
    expect((await admin.req('DELETE', `/admin/users/${ids.bob}/avatar`)).body.user.avatarVersion).toBe(0);
    expect((await alice.req('PUT', `/admin/users/${ids.bob}/avatar`, await png())).status).toBe(403);

    await admin.patch(`/admin/users/${ids.alice}`, { capabilities: ['vault.create', 'vault.share', 'user.manage'] });
    expect((await alice.req('PUT', `/admin/users/${ids.bob}/avatar`, await png())).status).toBe(200);
    const adminId = (await admin.get('/auth/me')).body.user.id;
    expect((await alice.req('PUT', `/admin/users/${adminId}/avatar`, await png())).status).toBe(403);
    expect((await alice.req('DELETE', `/admin/users/${adminId}/avatar`)).status).toBe(403);
    expect((await admin.req('PUT', '/admin/users/nope/avatar', await png())).status).toBe(404);
  });
});

describe('group management permission', () => {
  it('only full admins can grant it (it allows joining groups and thereby their vaults)', async () => {
    // alice has user.manage (previous test) but is not an admin.
    expect((await alice.patch(`/admin/users/${ids.bob}`, { capabilities: ['group.manage'] })).status).toBe(403);
    expect((await alice.post('/admin/users', { username: 'eve', password: 'eve-password-1', capabilities: ['group.manage'] })).status).toBe(403);
    expect((await admin.patch(`/admin/users/${ids.bob}`, { capabilities: ['vault.create', 'group.manage'] })).status).toBe(200);
  });

  it('group managers create groups and redeem codes; others cannot', async () => {
    // Only Bob's own rights (2.25: not those of the default group).
    await leaveDefaultGroup(admin, ids.bob);
    expect((await alice.get('/admin/groups')).status).toBe(403);
    const g = await bob.post('/admin/groups', { name: 'Projekt' });
    expect(g.status).toBe(200);
    const gid = g.body.group.id;
    expect((await bob.put(`/admin/groups/${gid}/members/${ids.alice}`)).status).toBe(200);

    const v = (await alice.post('/vaults', { name: 'Alices Vault' })).body.vault.id;
    const code = (await alice.post(`/vaults/${v}/share-codes`, { role: 'viewer', validHours: 1 })).body.code.code;
    const redeemed = await bob.post(`/admin/groups/${gid}/redeem`, { code });
    expect(redeemed.status).toBe(200);
    expect(redeemed.body.group.vaults.map((x: any) => x.id)).toContain(v);
    // Group managers can only lower a link within the role the owner granted.
    expect((await bob.patch(`/admin/groups/${gid}/vaults/${v}`, { role: 'editor' })).status).toBe(400);
    // Own vaults are added directly, foreign ones only via code.
    const own = (await bob.post('/vaults', { name: 'Bobs Vault' })).body.vault.id;
    // Linking is sharing (A1-05): without vault.share it is refused.
    expect((await bob.put(`/admin/groups/${gid}/vaults/${own}`, { role: 'editor' })).status).toBe(403);
    await admin.patch(`/admin/users/${ids.bob}`, { capabilities: ['vault.create', 'vault.share', 'group.manage'] });
    expect((await bob.put(`/admin/groups/${gid}/vaults/${own}`, { role: 'editor' })).status).toBe(200);
    const foreign = (await admin.post('/vaults', { name: 'Admins Vault' })).body.vault.id;
    expect((await bob.put(`/admin/groups/${gid}/vaults/${foreign}`, { role: 'editor' })).status).toBe(403);

    // The capability is checked live: revoking it blocks further management.
    await admin.patch(`/admin/users/${ids.bob}`, { capabilities: ['vault.create'] });
    expect((await bob.post('/admin/groups', { name: 'Noch eine' })).status).toBe(403);
  });
});

describe('moving files', () => {
  it('clients see a rename as one tree update (open tabs follow the file)', async () => {
    const v = (await admin.post('/vaults', { name: 'Umbenennen' })).body.vault.id;
    const id = (await admin.post(`/vaults/${v}/files`, { path: 'Alt.md', type: 'file', content: 'x' })).body.entry.id;
    const tree = await connect(server, admin.token!, treeDocName(v));
    const entries = tree.doc.getMap<any>('entries');
    await waitFor(() => entries.has('Alt.md'), 5000, 'tree loaded');
    const snapshots: string[][] = [];
    entries.observe(() => snapshots.push([...entries.keys()]));
    expect((await admin.patch(`/vaults/${v}/files`, { from: 'Alt.md', to: 'Neu.md' })).status).toBe(200);
    await waitFor(() => entries.has('Neu.md'), 5000, 'renamed');
    // Never a state where the file is missing entirely.
    for (const keys of snapshots) expect(keys.includes('Alt.md') || keys.includes('Neu.md')).toBe(true);
    expect(entries.get('Neu.md').id).toBe(id);
    tree.destroy();
  });
});
