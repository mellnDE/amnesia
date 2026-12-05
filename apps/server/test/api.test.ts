import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';
import { Client, createUser, leaveDefaultGroup, setupAdmin, startServer, type TestServer } from './helpers.js';

let server: TestServer;
let admin: Client;
let alice: Client;
let bob: Client;
let carol: Client;

beforeAll(async () => {
  server = await startServer();
});
afterAll(async () => {
  await server.close();
});

describe('setup & auth', () => {
  it('reports setup required on a fresh server', async () => {
    const r = await new Client(server.url).get('/info');
    expect(r.body).toMatchObject({ product: 'vault-server', apiVersion: 1, setupRequired: true });
  });

  it('creates the first admin through the setup wizard exactly once', async () => {
    admin = await setupAdmin(server);
    const me = await admin.get('/auth/me');
    expect(me.body.user).toMatchObject({ username: 'admin', isAdmin: true });
    const again = await new Client(server.url).post('/setup', { username: 'evil', password: 'evil-password' });
    expect(again.status).toBe(409);
    expect((await new Client(server.url).get('/info')).body.setupRequired).toBe(false);
  });

  it('rejects wrong credentials and unauthenticated access', async () => {
    const c = new Client(server.url);
    expect((await c.post('/auth/login', { username: 'admin', password: 'wrong-password' })).status).toBe(401);
    expect((await c.post('/auth/login', { username: 'nobody', password: 'x' })).status).toBe(401);
    expect((await c.get('/vaults')).status).toBe(401);
    c.token = 'garbage';
    expect((await c.get('/auth/me')).status).toBe(401);
  });

  it('sets an httpOnly SameSite cookie and enforces the CSRF header for cookie auth', async () => {
    const res = await fetch(server.url + '/api/v1/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'admin-password' }) });
    const cookie = res.headers.get('set-cookie')!;
    expect(cookie).toMatch(/vault_session=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
    const session = cookie.split(';')[0];
    const noHeader = await fetch(server.url + '/api/v1/vaults', { method: 'POST', headers: { Cookie: session, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'x' }) });
    expect(noHeader.status).toBe(403);
    const ok = await fetch(server.url + '/api/v1/auth/me', { headers: { Cookie: session } });
    expect(ok.status).toBe(200);
  });

  it('lets the admin create users with default capabilities', async () => {
    alice = await createUser(admin, server, 'alice');
    bob = await createUser(admin, server, 'bob');
    carol = await createUser(admin, server, 'carol', { capabilities: [] });
    const me = await alice.get('/auth/me');
    // Through „Standard“; on a fresh installation it also has „Ask AI verwenden“ (2.25).
    expect(me.body.user.capabilities.sort()).toEqual(['ai.use', 'vault.create', 'vault.delete', 'vault.share']);
    expect(me.body.user.isAdmin).toBe(false);
    expect((await alice.get('/admin/users')).status).toBe(403);
    expect((await admin.post('/admin/users', { username: 'alice', password: 'whatever-pw' })).status).toBe(409);
    expect((await admin.post('/admin/users', { username: 'x', password: 'short' })).status).toBe(400);
  });

  it('revokes sessions on password change and logout', async () => {
    const extra = new Client(server.url);
    await extra.login('bob', 'bob-password');
    const r = await bob.post('/auth/password', { currentPassword: 'bob-password', newPassword: 'bob-password-2' });
    expect(r.status).toBe(200);
    expect((await extra.get('/auth/me')).status).toBe(401);
    expect((await bob.get('/auth/me')).status).toBe(200);
    await bob.post('/auth/password', { currentPassword: 'bob-password-2', newPassword: 'bob-password' });
    const sessions = await bob.get('/auth/sessions');
    expect(sessions.body.sessions.some((s: any) => s.current)).toBe(true);
  });

  it('protects the last admin', async () => {
    const users = (await admin.get('/admin/users')).body.users;
    const adminId = users.find((u: any) => u.username === 'admin').id;
    expect((await admin.patch(`/admin/users/${adminId}`, { isAdmin: false })).status).toBe(400);
    expect((await admin.del(`/admin/users/${adminId}`)).status).toBe(400);
  });

  it('prevents user managers from escalating privileges', async () => {
    const users = (await admin.get('/admin/users')).body.users;
    const carolId = users.find((u: any) => u.username === 'carol').id;
    const dave = await createUser(admin, server, 'dave', { capabilities: ['user.manage'] });
    expect((await dave.get('/admin/users')).status).toBe(200);
    expect((await dave.patch(`/admin/users/${carolId}`, { isAdmin: true })).status).toBe(403);
    expect((await dave.patch(`/admin/users/${carolId}`, { capabilities: ['user.manage'] })).status).toBe(403);
    expect((await dave.post('/admin/users', { username: 'eve', password: 'eve-password', isAdmin: true })).status).toBe(403);
    expect((await dave.get('/admin/settings')).status).toBe(403);
  });
});

describe('vaults & permissions', () => {
  let vaultId: string;
  let ids: Record<string, string>;

  beforeAll(async () => {
    const users = (await admin.get('/admin/users')).body.users;
    ids = Object.fromEntries(users.map((u: any) => [u.username, u.id]));
  });

  it('creates vaults only with the vault.create capability', async () => {
    const r = await alice.post('/vaults', { name: 'Alice Notes' });
    expect(r.status).toBe(200);
    vaultId = r.body.vault.id;
    expect(r.body.vault.role).toBe('owner');
    expect(fs.existsSync(path.join(server.dataDir, 'vaults', vaultId))).toBe(true);
    expect((await carol.post('/vaults', { name: 'Nope' })).status).toBe(403);
    expect((await alice.post('/vaults', { name: '   ' })).status).toBe(400);
  });

  it('hides vaults from non-members (404, no existence leak)', async () => {
    expect((await bob.get(`/vaults/${vaultId}`)).status).toBe(404);
    expect((await bob.get(`/vaults/${vaultId}/tree`)).status).toBe(404);
    expect((await bob.get('/vaults')).body.vaults).toHaveLength(0);
  });

  it('shares a vault as viewer and enforces read-only over REST', async () => {
    const r = await alice.put(`/vaults/${vaultId}/members/${ids.bob}`, { role: 'viewer' });
    expect(r.status).toBe(200);
    expect(r.body.members.map((m: any) => [m.user.username, m.role])).toEqual([
      ['alice', 'owner'],
      ['bob', 'viewer'],
    ]);
    const list = (await bob.get('/vaults')).body.vaults;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: vaultId, role: 'viewer' });
    const detail = (await bob.get(`/vaults/${vaultId}`)).body;
    expect(detail.permissions).toMatchObject({ write: false, share: false, delete: false });

    await alice.post(`/vaults/${vaultId}/files`, { path: 'Welcome.md', type: 'file', content: '# Hallo' });
    expect((await bob.get(`/vaults/${vaultId}/content?path=Welcome.md`)).body.content).toBe('# Hallo');
    expect((await bob.post(`/vaults/${vaultId}/files`, { path: 'Hack.md', type: 'file' })).status).toBe(403);
    expect((await bob.put(`/vaults/${vaultId}/content?path=Welcome.md`, { content: 'x' })).status).toBe(403);
    expect((await bob.del(`/vaults/${vaultId}/files?path=Welcome.md`)).status).toBe(403);
    expect((await bob.put(`/vaults/${vaultId}/members/${ids.carol}`, { role: 'editor' })).status).toBe(403);
    expect((await bob.patch(`/vaults/${vaultId}`, { name: 'x' })).status).toBe(403);
    expect((await bob.del(`/vaults/${vaultId}`)).status).toBe(403);
  });

  it('upgrades a member to editor afterwards', async () => {
    await alice.put(`/vaults/${vaultId}/members/${ids.bob}`, { role: 'editor' });
    expect((await bob.post(`/vaults/${vaultId}/files`, { path: 'Bob.md', type: 'file', content: 'from bob' })).status).toBe(200);
    expect((await bob.put(`/vaults/${vaultId}/members/${ids.carol}`, { role: 'viewer' })).status).toBe(403);
  });

  it('requires the vault.share capability to share', async () => {
    // Only Alice's own rights (2.25: not those of the default group).
    await leaveDefaultGroup(admin, ids.alice);
    const r = await admin.patch(`/admin/users/${ids.alice}`, { capabilities: ['vault.create'] });
    expect(r.status).toBe(200);
    expect((await alice.put(`/vaults/${vaultId}/members/${ids.carol}`, { role: 'viewer' })).status).toBe(403);
    expect((await alice.del(`/vaults/${vaultId}`)).status).toBe(403);
    await admin.patch(`/admin/users/${ids.alice}`, { capabilities: ['vault.create', 'vault.share', 'vault.delete'] });
    expect((await alice.put(`/vaults/${vaultId}/members/${ids.carol}`, { role: 'viewer' })).status).toBe(200);
  });

  it('lets members leave and owners remove members', async () => {
    expect((await carol.del(`/vaults/${vaultId}/members/${ids.carol}`)).status).toBe(200);
    expect((await carol.get(`/vaults/${vaultId}`)).status).toBe(404);
    expect((await alice.del(`/vaults/${vaultId}/members/${ids.alice}`)).status).toBe(403);
  });

  it('lets the admin configure the rights of new users (2.25: the default group)', async () => {
    const r = await admin.put('/admin/settings', { serverName: 'Homelab' });
    expect(r.body.settings).toMatchObject({ serverName: 'Homelab' });
    const def = r.body.settings.defaultGroupId as string;
    expect(def).toBeTruthy();
    const before = (await admin.get(`/admin/groups/${def}/policy`)).body.policy.capabilities;
    expect((await admin.patch(`/admin/groups/${def}/policy`, { capabilities: ['vault.create'] })).status).toBe(200);
    const frank = await createUser(admin, server, 'frank');
    const me = (await frank.get('/auth/me')).body.user;
    expect(me.capabilities).toEqual(['vault.create']);
    expect(me.personalCapabilities).toEqual([]);
    expect((await new Client(server.url).get('/info')).body.serverName).toBe('Homelab');
    await admin.patch(`/admin/groups/${def}/policy`, { capabilities: before });
  });

  it('disabling a user blocks login and sessions', async () => {
    const george = await createUser(admin, server, 'george');
    const id = (await george.get('/auth/me')).body.user.id;
    await admin.patch(`/admin/users/${id}`, { disabled: true });
    expect((await george.get('/auth/me')).status).toBe(401);
    expect((await new Client(server.url).post('/auth/login', { username: 'george', password: 'george-password' })).status).toBe(401);
  });

  it('refuses to delete users that still own vaults; transfers ownership', async () => {
    expect((await admin.del(`/admin/users/${ids.alice}`)).status).toBe(409);
    const v = (await alice.post('/vaults', { name: 'Transfer me' })).body.vault;
    // Only direct members can become owner.
    expect((await alice.post(`/vaults/${v.id}/transfer`, { userId: ids.bob })).status).toBe(400);
    await alice.put(`/vaults/${v.id}/members/${ids.bob}`, { role: 'viewer' });
    expect((await alice.post(`/vaults/${v.id}/transfer`, { userId: ids.bob })).status).toBe(200);
    const bobView = (await bob.get(`/vaults/${v.id}`)).body.vault;
    expect(bobView.role).toBe('owner');
    expect((await alice.get(`/vaults/${v.id}`)).body.vault.role).toBe('editor');
  });

  it('admins cannot read foreign vaults but can delete them', async () => {
    const v = (await alice.post('/vaults', { name: 'Privat' })).body.vault;
    await alice.post(`/vaults/${v.id}/files`, { path: 'geheim.md', type: 'file', content: 'nur für alice' });
    expect((await admin.get(`/vaults/${v.id}`)).status).toBe(404);
    expect((await admin.get(`/vaults/${v.id}/content?path=geheim.md`)).status).toBe(404);
    expect((await admin.get(`/vaults/${v.id}/export?scope=vault&format=zip-md`)).status).toBe(404);
    expect((await admin.get('/vaults')).body.vaults.some((x: any) => x.id === v.id)).toBe(false);
    expect((await admin.get('/admin/vaults')).body.vaults.some((x: any) => x.id === v.id)).toBe(true);
    expect((await bob.del(`/vaults/${v.id}`)).status).toBe(404);
    expect((await admin.del(`/vaults/${v.id}`)).status).toBe(200);
    expect((await alice.get(`/vaults/${v.id}`)).status).toBe(404);
  });

  it('deletes a vault including its folder', async () => {
    const v = (await alice.post('/vaults', { name: 'Temp' })).body.vault;
    await alice.post(`/vaults/${v.id}/files`, { path: 'a.md', type: 'file', content: 'x' });
    expect((await alice.del(`/vaults/${v.id}`)).status).toBe(200);
    expect(fs.existsSync(path.join(server.dataDir, 'vaults', v.id))).toBe(false);
    expect((await alice.get(`/vaults/${v.id}`)).status).toBe(404);
  });
});

describe('files, index, history, export', () => {
  let v: string;
  const P = (p: string) => encodeURIComponent(p);

  beforeAll(async () => {
    v = (await alice.post('/vaults', { name: 'Wissen' })).body.vault.id;
  });

  it('creates files and folders as plain files on disk', async () => {
    expect((await alice.post(`/vaults/${v}/files`, { path: 'Projekte', type: 'folder' })).status).toBe(200);
    await alice.post(`/vaults/${v}/files`, { path: 'Projekte/Alpha.md', type: 'file', content: '# Alpha\nSiehe [[Beta]] und #projekt\n![[bild.png]]' });
    await alice.post(`/vaults/${v}/files`, { path: 'Beta.md', type: 'file', content: 'Beta verlinkt [[Alpha]] #projekt/unter\n> [!tip] Tipp\n> Inhalt' });
    const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
    expect((await alice.put(`/vaults/${v}/raw?path=${P('Anhänge/bild.png')}`, png)).status).toBe(200);
    const onDisk = fs.readFileSync(path.join(server.dataDir, 'vaults', v, 'Projekte', 'Alpha.md'), 'utf8');
    expect(onDisk).toContain('# Alpha');
    const tree = (await alice.get(`/vaults/${v}/tree`)).body.entries;
    expect(tree.map((e: any) => e.path)).toEqual(['Anhänge', 'Anhänge/bild.png', 'Beta.md', 'Projekte', 'Projekte/Alpha.md']);
    expect(tree.find((e: any) => e.path === 'Beta.md').id).toBeTruthy();
    expect(tree.find((e: any) => e.path === 'Anhänge/bild.png').id).toBeUndefined();
  });

  it('rejects path traversal and duplicates', async () => {
    expect((await alice.post(`/vaults/${v}/files`, { path: '../evil.md', type: 'file' })).status).toBe(400);
    expect((await alice.post(`/vaults/${v}/files`, { path: '.obsidian/x.json', type: 'file' })).status).toBe(400);
    expect((await alice.get(`/vaults/${v}/raw?path=${P('../../vault-server.db')}`)).status).toBe(400);
    expect((await alice.post(`/vaults/${v}/files`, { path: 'Beta.md', type: 'file' })).status).toBe(409);
  });

  it('serves raw files with a locked-down CSP', async () => {
    const r = await alice.req('GET', `/vaults/${v}/raw?path=${P('Anhänge/bild.png')}`, undefined, true);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('image/png');
    expect(r.headers.get('content-security-policy')).toContain('sandbox');
  });

  it('indexes backlinks, tags and full text', async () => {
    const links = (await alice.get(`/vaults/${v}/links?path=${P('Projekte/Alpha.md')}`)).body;
    expect(links.backlinks.map((b: any) => b.path)).toEqual(['Beta.md']);
    expect(links.outgoing.map((o: any) => o.path).sort()).toEqual(['Anhänge/bild.png', 'Beta.md']);
    const tags = (await alice.get(`/vaults/${v}/tags`)).body.tags;
    expect(tags).toEqual([
      { tag: 'projekt', count: 1 },
      { tag: 'projekt/unter', count: 1 },
    ]);
    const tagHits = (await alice.get(`/vaults/${v}/search?q=${P('tag:projekt')}`)).body.hits;
    expect(tagHits.map((h: any) => h.path).sort()).toEqual(['Beta.md', 'Projekte/Alpha.md']);
    const hits = (await alice.get(`/vaults/${v}/search?q=verlinkt`)).body.hits;
    expect(hits[0].path).toBe('Beta.md');
    expect(hits[0].snippet).toContain('<mark>verlinkt</mark>');
    const graph = (await alice.get(`/vaults/${v}/graph`)).body;
    expect(graph.edges).toContainEqual(['Beta.md', 'Projekte/Alpha.md']);
  });

  it('renames and moves files keeping their identity', async () => {
    const before = (await alice.get(`/vaults/${v}/tree`)).body.entries.find((e: any) => e.path === 'Beta.md');
    expect((await alice.patch(`/vaults/${v}/files`, { from: 'Beta.md', to: 'Projekte/Beta.md' })).status).toBe(200);
    const after = (await alice.get(`/vaults/${v}/tree`)).body.entries.find((e: any) => e.path === 'Projekte/Beta.md');
    expect(after.id).toBe(before.id);
    expect(fs.existsSync(path.join(server.dataDir, 'vaults', v, 'Beta.md'))).toBe(false);
    // Links still resolve by name after the move.
    const links = (await alice.get(`/vaults/${v}/links?path=${P('Projekte/Alpha.md')}`)).body;
    expect(links.backlinks.map((b: any) => b.path)).toEqual(['Projekte/Beta.md']);
    // Folder move
    expect((await alice.patch(`/vaults/${v}/files`, { from: 'Projekte', to: 'Archiv/Projekte' })).status).toBe(200);
    const paths = (await alice.get(`/vaults/${v}/tree`)).body.entries.map((e: any) => e.path);
    expect(paths).toContain('Archiv/Projekte/Alpha.md');
    expect(paths).not.toContain('Projekte');
    expect((await alice.patch(`/vaults/${v}/files`, { from: 'Archiv', to: 'Archiv/Sub' })).status).toBe(400);
  });

  it('soft-deletes into .trash', async () => {
    await alice.post(`/vaults/${v}/files`, { path: 'Weg.md', type: 'file', content: 'bye' });
    expect((await alice.del(`/vaults/${v}/files?path=Weg.md`)).status).toBe(200);
    expect(fs.readFileSync(path.join(server.dataDir, 'vaults', v, '.trash', 'Weg.md'), 'utf8')).toBe('bye');
    const paths = (await alice.get(`/vaults/${v}/tree`)).body.entries.map((e: any) => e.path);
    expect(paths).not.toContain('Weg.md');
    expect(paths.some((p: string) => p.includes('.trash'))).toBe(false);
  });

  it('updates content through the API and keeps a version history', async () => {
    const p = 'Archiv/Projekte/Alpha.md';
    expect((await alice.put(`/vaults/${v}/content?path=${P(p)}`, { content: 'Version 1' })).status).toBe(200);
    expect(fs.readFileSync(path.join(server.dataDir, 'vaults', v, p), 'utf8')).toBe('Version 1');
    await alice.put(`/vaults/${v}/content?path=${P(p)}`, { content: 'Version 2' });
    const versions = (await alice.get(`/vaults/${v}/history?path=${P(p)}`)).body.versions;
    expect(versions.length).toBeGreaterThanOrEqual(1);
    const first = versions[versions.length - 1];
    const content = (await alice.get(`/vaults/${v}/history/${first.id}`)).body.content;
    expect(content).toBe('Version 1');
    expect((await alice.post(`/vaults/${v}/history/${first.id}/restore`)).status).toBe(200);
    expect((await alice.get(`/vaults/${v}/content?path=${P(p)}`)).body.content).toBe('Version 1');
    const after = (await alice.get(`/vaults/${v}/history?path=${P(p)}`)).body.versions;
    expect(after[0].size).toBe('Version 2'.length);
  });

  it('exports a page as HTML and markdown', async () => {
    await alice.put(`/vaults/${v}/content?path=${P('Archiv/Projekte/Alpha.md')}`, { content: '# Alpha\n**fett** [[Beta]] ![[bild.png]]' });
    const html = await alice.req('GET', `/vaults/${v}/export?scope=page&format=html&path=${P('Archiv/Projekte/Alpha.md')}`, undefined, true);
    expect(html.status).toBe(200);
    expect(html.headers.get('content-disposition')).toContain('Alpha.html');
    const text = html.body.toString();
    expect(text).toContain('<strong>fett</strong>');
    expect(text).toContain('data:image/png;base64,');
    const md = await alice.req('GET', `/vaults/${v}/export?scope=page&format=md&path=${P('Archiv/Projekte/Alpha.md')}`, undefined, true);
    expect(md.body.toString()).toContain('**fett**');
  });

  it('exports the vault as a static HTML site and as markdown zip', async () => {
    const r = await alice.req('GET', `/vaults/${v}/export?scope=vault&format=zip-html`, undefined, true);
    expect(r.status).toBe(200);
    const files = unzipSync(new Uint8Array(r.body));
    expect(Object.keys(files).sort()).toEqual(['Anhänge/bild.png', 'Archiv/Projekte/Alpha.html', 'Archiv/Projekte/Beta.html', 'index.html']);
    const alpha = strFromU8(files['Archiv/Projekte/Alpha.html']);
    expect(alpha).toContain('href="Beta.html"');
    expect(alpha).toContain('src="../../Anh%C3%A4nge/bild.png"');
    const zipMd = unzipSync(new Uint8Array((await alice.req('GET', `/vaults/${v}/export?scope=folder&path=Archiv&format=zip-md`, undefined, true)).body));
    expect(Object.keys(zipMd).sort()).toEqual(['Archiv/Projekte/Alpha.md', 'Archiv/Projekte/Beta.md']);
  });

  it('exports PDF when Chromium is available', async () => {
    const r = await alice.req('GET', `/vaults/${v}/export?scope=vault&format=pdf`, undefined, true);
    if (r.status === 501) return; // no Chromium on this machine
    expect(r.status).toBe(200);
    expect(r.body.subarray(0, 5).toString()).toBe('%PDF-');
  }, 60_000);

  it('issues single-use download tickets for the system browser (native apps)', async () => {
    const target = `/api/v1/vaults/${v}/export?scope=vault&format=zip-md`;
    const t = await alice.post('/downloads', { path: target });
    expect(t.status).toBe(200);
    const res = await fetch(server.url + t.body.url);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/zip');
    // Second use fails.
    expect((await fetch(server.url + t.body.url)).status).toBe(401);
    // Tickets are bound to the exact path.
    const t2 = await alice.post('/downloads', { path: target });
    expect((await fetch(server.url + t2.body.url.replace('zip-md', 'zip-html'))).status).toBe(401);
    // Only download endpoints.
    expect((await alice.post('/downloads', { path: '/api/v1/admin/users' })).status).toBe(400);
  });

  it('denies export to non-members', async () => {
    expect((await carol.get(`/vaults/${v}/export?scope=vault&format=zip-md`)).status).toBe(404);
  });
});

describe('audit', () => {
  it('records security relevant actions', async () => {
    const entries = (await admin.get('/admin/audit')).body.entries;
    const actions = new Set(entries.map((e: any) => e.action));
    for (const a of ['setup', 'login', 'user.create', 'vault.create', 'vault.member.set', 'vault.delete']) expect(actions).toContain(a);
  });
});
