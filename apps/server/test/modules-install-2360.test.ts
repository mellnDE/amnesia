import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';
import { confirmModule, moduleZip } from './modules-fixture.js';

/** 2.36 B2/B4: installing, updating, confirming, sharing and removing modules (admin only). */

let server: TestServer;
let admin: Client;
let alice: Client;

beforeAll(async () => {
  server = await startServer();
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice');
}, 60_000);
afterAll(() => server.close());

const ids = async (c: Client) => (await c.get('/modules')).body.modules.map((m: { id: string }) => m.id);
const audit = () => server.services.db.all<{ action: string; target: string }>("SELECT action, target FROM audit_log WHERE action LIKE 'module.%' ORDER BY rowid");

describe('install', () => {
  it('only admins install; others are refused before anything is unpacked', async () => {
    expect((await alice.req('POST', '/admin/modules', moduleZip({}))).status).toBe(403);
    expect((await new Client(server.url).req('POST', '/admin/modules', moduleZip({}))).status).toBe(401);
  });

  it('refuses what is no ZIP, a broken manifest, built-in ids, trusted, backend, unknown rights and a missing entry', async () => {
    const bad = async (zip: Buffer) => (await admin.req('POST', '/admin/modules', zip)).body.message as string;
    expect((await admin.req('POST', '/admin/modules', Buffer.from('7z\xbc\xaf\x27\x1c not a zip'))).status).toBe(400);
    expect(await bad(Buffer.from(zipSync({ 'readme.txt': strToU8('x') })))).toMatch(/module.json fehlt/);
    expect(await bad(Buffer.from(zipSync({ 'module.json': strToU8('{oops') })))).toMatch(/kein gültiges JSON/);
    expect(await bad(moduleZip({ id: 'ai' }))).toMatch(/eingebautes Modul/);
    expect(await bad(moduleZip({ trusted: true }))).toMatch(/ed25519-Signatur/);
    expect(await bad(moduleZip({ backend: 'server.js' }))).toMatch(/Backend-Datei .* fehlt/);
    expect(await bad(moduleZip({ permissions: ['net:example.org'] }))).toMatch(/erfordern ein Modul-Backend/);
    expect(await bad(moduleZip({ frontend: 'nope.html' }))).toMatch(/fehlt/);
    expect(await bad(moduleZip({ frontend: '../index.html' }))).toMatch(/HTML-Datei im Modul/);
    expect(await bad(moduleZip({ frontend: 'main.js' }))).toMatch(/HTML-Datei/);
    expect(await bad(moduleZip({ evil: 1 }))).toMatch(/Schema/);
    // B-12: a name that could fake the sender of a notice.
    expect(await bad(moduleZip({ name: 'Sicherheit“: Passwort abgelaufen – „' }))).toMatch(/Anführungszeichen/);
    expect(await bad(moduleZip({ name: 'Zeile\nZwei' }))).toMatch(/Steuerzeichen/);
    expect((await admin.get('/admin/modules')).body.modules).toEqual([]);
  });

  it('a new module is off, pending and visible to nobody; a wrapping folder is taken off', async () => {
    const r = await admin.req('POST', '/admin/modules', moduleZip({ permissions: ['vaults:read'] }, {}, 'dash-1.0.0'));
    expect(r.status).toBe(200);
    expect(r.body.update).toBeNull();
    // B-11: storage needs no confirmation and is never listed as added.
    expect(r.body.added).toEqual(['vaults:read']);
    expect(r.body.module).toMatchObject({ id: 'dash', version: '1.0.0', enabled: false, pending: true, access: 'none', granted: [], requested: ['vaults:read', 'storage'] });
    expect(fs.existsSync(path.join(server.dataDir, 'modules', 'dash'))).toBe(true);
    expect(fs.existsSync(path.join(server.dataDir, 'modules', '.tmp'))).toBe(true);
    expect(fs.readdirSync(path.join(server.dataDir, 'modules', '.tmp'))).toEqual([]);
    expect(await ids(alice)).not.toContain('dash');
    expect((await admin.get('/admin/modules')).body.modules.map((m: { id: string }) => m.id)).toEqual(['dash']);
    expect((await alice.get('/admin/modules')).status).toBe(403);
  });

  it('cannot be switched on before its rights are confirmed; then shared with all users', async () => {
    expect((await admin.patch('/admin/modules/dash', { enabled: true })).status).toBe(400);
    expect((await alice.patch('/admin/modules/dash', { confirm: true, revision: '0123456789abcdef' })).status).toBe(403);
    // B-05/V-04: the confirmation names the upload (revision) the admin saw; a version number is not enough.
    expect((await admin.patch('/admin/modules/dash', { confirm: true })).status).toBe(400);
    expect((await admin.patch('/admin/modules/dash', { confirm: true, version: '1.0.0' })).status).toBe(400);
    const stale = await admin.patch('/admin/modules/dash', { confirm: true, revision: '0123456789abcdef' });
    expect(stale.status).toBe(409);
    expect((await admin.get('/admin/modules')).body.modules[0].pending).toBe(true);
    const c = await confirmModule(admin, 'dash', { enabled: true, access: 'all' });
    expect(c.status).toBe(200);
    expect(c.body.module).toMatchObject({ enabled: true, pending: false, access: 'all', granted: ['vaults:read'] });
    expect(await ids(alice)).toContain('dash');
    const info = (await alice.get('/modules')).body.modules.find((m: { id: string }) => m.id === 'dash');
    expect(info).toMatchObject({ builtin: false, name: 'Dashboard' });
    expect(info.entry).toMatch(/^module-files\/dash\/[0-9a-f]{32}\/index\.html$/);
    expect(audit().map((a) => a.action)).toEqual(expect.arrayContaining(['module.install', 'module.grant', 'module.access', 'module.enable']));
  });

  it('by group: only members see it', async () => {
    const g = (await admin.post('/admin/groups', { name: 'Modul-Team' })).body.group.id as string;
    const aliceId = (await alice.get('/auth/me')).body.user.id as string;
    await admin.put(`/admin/groups/${g}/members/${aliceId}`);
    const bob = await createUser(admin, server, 'bob');
    expect((await admin.patch('/admin/modules/dash', { access: 'groups', groupIds: ['nope'] })).status).toBe(400);
    expect((await admin.patch('/admin/modules/dash', { access: 'groups', groupIds: [g] })).status).toBe(200);
    expect(await ids(alice)).toContain('dash');
    expect(await ids(bob)).not.toContain('dash');
    await admin.patch('/admin/modules/dash', { access: 'none' });
    expect(await ids(alice)).not.toContain('dash');
    await admin.patch('/admin/modules/dash', { access: 'all' });
  });

  it('an update with the same or fewer rights keeps it running; with more it is off until confirmed', async () => {
    const before = (await admin.get('/admin/modules')).body.modules[0];
    const same = await admin.req('POST', '/admin/modules', moduleZip({ version: '1.1.0', permissions: ['vaults:read'] }));
    expect(same.body).toMatchObject({ update: { from: '1.0.0', downgrade: false }, added: [], removed: [] });
    expect(same.body.module).toMatchObject({ version: '1.1.0', enabled: true, pending: false });
    expect(await ids(alice)).toContain('dash');
    const more = await admin.req('POST', '/admin/modules', moduleZip({ version: '1.2.0', permissions: ['vaults:read', 'notes:read'] }));
    expect(more.body).toMatchObject({ added: ['notes:read'], removed: [] });
    expect(more.body.module).toMatchObject({ enabled: false, pending: true, granted: ['vaults:read'] });
    expect(await ids(alice)).not.toContain('dash');
    await confirmModule(admin, 'dash', { enabled: true });
    const fewer = await admin.req('POST', '/admin/modules', moduleZip({ version: '0.9.0', permissions: [] }));
    // A downgrade is allowed; the dropped grants go, it keeps running.
    expect(fewer.body).toMatchObject({ update: { from: '1.2.0', downgrade: true }, added: [], removed: ['notes:read', 'vaults:read'] });
    expect(fewer.body.module).toMatchObject({ version: '0.9.0', enabled: true, pending: false, granted: [] });
    expect(fewer.body.module.access).toBe(before.access);
    expect(audit().filter((a) => a.action === 'module.update')).toHaveLength(3);
  });

  it('two installs of one id at once both finish, one after the other', async () => {
    const [a, b] = await Promise.all([
      admin.req('POST', '/admin/modules', moduleZip({ version: '2.0.0' })),
      admin.req('POST', '/admin/modules', moduleZip({ version: '2.0.1' })),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    const now = (await admin.get('/admin/modules')).body.modules[0];
    expect(['2.0.0', '2.0.1']).toContain(now.version);
  });

  it('uninstall removes files and stored data; a new module with the same id starts empty', async () => {
    const aliceId = (await alice.get('/auth/me')).body.user.id as string;
    server.services.modules.storageSet('dash', aliceId, 'k', { v: 1 });
    expect((await alice.del('/admin/modules/dash')).status).toBe(403);
    expect((await admin.del('/admin/modules/dash')).status).toBe(200);
    expect((await admin.del('/admin/modules/dash')).status).toBe(404);
    expect(fs.existsSync(path.join(server.dataDir, 'modules', 'dash'))).toBe(false);
    expect(server.services.db.get('SELECT 1 FROM module_storage WHERE module_id = ?', 'dash')).toBeUndefined();
    await admin.req('POST', '/admin/modules', moduleZip({}));
    expect(server.services.modules.storageGet('dash', aliceId, 'k')).toBeNull();
    expect(audit().some((a) => a.action === 'module.uninstall' && a.target === 'dash')).toBe(true);
  });

  it('cleanup at start removes temp folders, old versions and folders of unknown modules', async () => {
    const root = path.join(server.dataDir, 'modules');
    const token = server.services.db.get<{ file_token: string }>('SELECT file_token FROM modules WHERE id = ?', 'dash')!.file_token;
    fs.mkdirSync(path.join(root, '.tmp', 'left'), { recursive: true });
    fs.mkdirSync(path.join(root, 'dash', 'f'.repeat(32)), { recursive: true });
    fs.mkdirSync(path.join(root, 'gone', 'x'), { recursive: true });
    await server.services.modules.cleanup();
    expect(fs.existsSync(path.join(root, '.tmp'))).toBe(false);
    expect(fs.readdirSync(path.join(root, 'dash'))).toEqual([token]);
    expect(fs.existsSync(path.join(root, 'gone'))).toBe(false);
  });
});
