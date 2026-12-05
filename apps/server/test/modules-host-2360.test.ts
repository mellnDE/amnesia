import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MODULE_LIMITS } from '@vault/shared';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';
import { confirmModule, moduleZip } from './modules-fixture.js';

/** 2.36 B4: the host API – a module sees what its grants allow and never more than the user. */

let server: TestServer;
let admin: Client;
let alice: Client;
let bob: Client;
let vault: string;

const call = (c: Client, method: string, args: unknown = {}, id = 'dash') => c.post(`/modules/${id}/host/${method}`, args);

beforeAll(async () => {
  server = await startServer();
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice');
  bob = await createUser(admin, server, 'bob');
  await admin.req('POST', '/admin/modules', moduleZip({ permissions: ['vaults:read', 'notes:read', 'notes:recent', 'learn:read', 'notify'] }));
  await confirmModule(admin, 'dash', { enabled: true, access: 'all' });
  // A second module without any granted right but its own store.
  await admin.req('POST', '/admin/modules', moduleZip({ id: 'bare', name: 'Bare' }));
  await confirmModule(admin, 'bare', { enabled: true, access: 'all' });
  vault = (await alice.post('/vaults', { name: 'Alices Vault' })).body.vault.id;
  await alice.post(`/vaults/${vault}/files`, { path: 'Hallo.md', type: 'file', content: '# Hallo\nWelt' });
  await alice.post(`/vaults/${vault}/files`, { path: 'Geheim.md', type: 'file', content: 'geheim' });
  await alice.post(`/vaults/${vault}/files`, { path: 'bild.txt', type: 'file', content: 'kein md' });
}, 60_000);
afterAll(() => server.close());

describe('host API', () => {
  it('needs a session and a module the user sees; unknown methods are 404', async () => {
    expect((await call(new Client(server.url), 'vaults.list')).status).toBe(401);
    expect((await call(alice, 'vaults.list', {}, 'nope')).status).toBe(404);
    // Its own code, so the app asks for its list again only then (C-04).
    expect((await call(alice, 'vaults.list', {}, 'nope')).body.error).toBe('module_gone');
    expect((await call(alice, 'vaults.list', {}, 'ai')).status).toBe(404);
    expect((await call(alice, 'evil')).status).toBe(404);
    expect((await call(alice, '__proto__')).status).toBe(404);
    expect((await call(alice, 'constructor')).status).toBe(404);
  });

  it('a right the module was not granted is refused (403)', async () => {
    const r = await call(alice, 'vaults.list', {}, 'bare');
    expect(r.status).toBe(403);
    expect(r.body.error).toBe('module_permission');
    expect((await call(alice, 'notes.read', { vaultId: vault, path: 'Hallo.md' }, 'bare')).status).toBe(403);
  });

  it('arguments are checked per method (strict schema)', async () => {
    expect((await call(alice, 'vaults.list', { extra: 1 })).status).toBe(400);
    expect((await call(alice, 'notes.recent', { limit: 500 })).status).toBe(400);
    expect((await call(alice, 'notes.read', { vaultId: vault })).status).toBe(400);
    expect((await call(alice, 'notify', { title: 'Mehr auf https://evil.example' })).status).toBe(400);
    expect((await call(alice, 'notify', { title: 'x', body: 'siehe evil.com' })).status).toBe(400);
    expect((await call(alice, 'storage.set', { key: 'k'.repeat(MODULE_LIMITS.keyLength + 1), value: 1 })).status).toBe(400);
  });

  it('vaults.list: the user’s own vaults only, a few fields', async () => {
    const a = (await call(alice, 'vaults.list')).body.result;
    expect(a).toEqual([{ id: vault, name: 'Alices Vault', icon: null, course: false }]);
    expect((await call(bob, 'vaults.list')).body.result).toEqual([]);
  });

  it('notes.read: only notes the user may read; protected ones never; Markdown only', async () => {
    const r = await call(alice, 'notes.read', { vaultId: vault, path: 'Hallo.md' });
    expect(r.status).toBe(200);
    expect(r.body.result).toEqual({ vaultId: vault, path: 'Hallo.md', text: '# Hallo\nWelt' });
    // Bob is no member: the vault does not exist for him.
    expect((await call(bob, 'notes.read', { vaultId: vault, path: 'Hallo.md' })).status).toBe(404);
    expect((await call(alice, 'notes.read', { vaultId: vault, path: '../x.md' })).status).toBeGreaterThanOrEqual(400);
    expect((await call(alice, 'notes.read', { vaultId: vault, path: 'bild.txt' })).status).toBe(400);
    expect((await call(alice, 'notes.read', { vaultId: vault, path: 'Fehlt.md' })).status).toBe(404);
    // B-01: hidden parts of a vault (trash, settings) are no notes – not even when the file is there.
    expect((await alice.post(`/vaults/${vault}/files`, { path: 'Weg.md', type: 'file', content: 'gelöscht' })).status).toBe(200);
    expect((await alice.del(`/vaults/${vault}/files?path=Weg.md`)).status).toBe(200);
    // The file really is in the trash on disk (it can be read with the plain file reader).
    expect(await server.services.fsx.readText(vault, '.trash/Weg.md')).toBe('gelöscht');
    for (const p of ['.trash/Weg.md', '.obsidian/x.md', '.vault/x.md', 'a/.hidden/x.md']) expect((await call(alice, 'notes.read', { vaultId: vault, path: p })).status, p).toBe(404);
    expect((await alice.post(`/vaults/${vault}/protections`, { path: 'Geheim.md', password: 'geheim-1234', lockRead: true })).status).toBe(200);
    expect((await call(alice, 'notes.read', { vaultId: vault, path: 'Geheim.md' })).status).toBe(403);
  });

  it('notes.recent: what the user opened, no content', async () => {
    await alice.post(`/vaults/${vault}/recent`, { path: 'Hallo.md' });
    const r = (await call(alice, 'notes.recent', { limit: 5 })).body.result;
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ vaultId: vault, vaultName: 'Alices Vault', path: 'Hallo.md' });
    expect(Object.keys(r[0]).sort()).toEqual(['editedAt', 'openedAt', 'path', 'vaultId', 'vaultName']);
    expect((await call(bob, 'notes.recent')).body.result).toEqual([]);
  });

  it('learn.stats: numbers only', async () => {
    const r = (await call(alice, 'learn.stats')).body.result;
    expect(Object.keys(r).sort()).toEqual(['due', 'items', 'level', 'streak', 'today', 'xp']);
    for (const v of Object.values(r)) expect(typeof v).toBe('number');
  });

  it('notify: a notice of kind "module", marked with the module’s name, to the user only', async () => {
    const r = await call(alice, 'notify', { title: 'Fertig', body: 'Alles gut' });
    expect(r.body.result).toEqual({ sent: true });
    const list = (await alice.get('/notifications')).body.notifications;
    expect(list[0]).toMatchObject({ kind: 'module', title: 'Modul „{module}“: {title}', body: '{body}', params: { module: 'Dashboard', title: 'Fertig', body: 'Alles gut' }, link: '#/m/dash' });
    expect((await bob.get('/notifications')).body.notifications.some((n: { kind: string }) => n.kind === 'module')).toBe(false);
  });

  it('storage: per module and user, limits for value and store', async () => {
    expect((await call(alice, 'storage.set', { key: 'a', value: { n: 1 } })).status).toBe(200);
    expect((await call(alice, 'storage.get', { key: 'a' })).body.result).toEqual({ value: { n: 1 } });
    // Another user, another module: nothing there.
    expect((await call(bob, 'storage.get', { key: 'a' })).body.result).toEqual({ value: null });
    expect((await call(alice, 'storage.get', { key: 'a' }, 'bare')).body.result).toEqual({ value: null });
    expect((await call(alice, 'storage.list')).body.result).toEqual({ keys: ['a'] });
    // A value over 256 KB.
    expect((await call(alice, 'storage.set', { key: 'big', value: 'x'.repeat(MODULE_LIMITS.valueBytes) })).status).toBe(413);
    // Four values of ~250 KB fit (1 MB), the fifth does not; overwriting a key counts its new size only.
    const v = 'y'.repeat(250 * 1024);
    for (const k of ['b1', 'b2', 'b3', 'b4']) expect((await call(alice, 'storage.set', { key: k, value: v })).status).toBe(200);
    expect((await call(alice, 'storage.set', { key: 'b5', value: v })).status).toBe(413);
    expect((await call(alice, 'storage.set', { key: 'b4', value: v })).status).toBe(200);
    expect((await call(alice, 'storage.remove', { key: 'b4' })).status).toBe(200);
    expect((await call(alice, 'storage.set', { key: 'b5', value: v })).status).toBe(200);
  });

  it('storage: at most storageKeys keys per module and user (B-06)', async () => {
    const carol = await createUser(admin, server, 'carol');
    const carolId = (await carol.get('/auth/me')).body.user.id as string;
    for (let i = 0; i < MODULE_LIMITS.storageKeys; i++) server.services.modules.storageSet('dash', carolId, `k${i}`, 1);
    expect((await call(carol, 'storage.set', { key: 'one-more', value: 1 })).status).toBe(413);
    // Overwriting an existing key still works; the list is capped.
    expect((await call(carol, 'storage.set', { key: 'k1', value: 2 })).status).toBe(200);
    expect((await call(carol, 'storage.list')).body.result.keys).toHaveLength(MODULE_LIMITS.storageKeys);
  });

  it('notify: at most notifyPerDay per module, user and day (B-03)', async () => {
    const dave = await createUser(admin, server, 'dave');
    const daveId = (await dave.get('/auth/me')).body.user.id as string;
    for (let i = 0; i < MODULE_LIMITS.notifyPerDay; i++) server.services.notify.notify(daveId, 'module', { title: 'Modul „{module}“: {title}', params: { module: 'Dashboard', title: `${i}` }, link: '#/m/dash' });
    const r = await call(dave, 'notify', { title: 'zu viel' });
    expect(r.status).toBe(429);
    // Another module of the same user is not affected.
    expect((await call(dave, 'notify', { title: 'ok' }, 'bare')).status).toBe(403);
  });

  it('storage under concurrency never goes over the limit', async () => {
    const v = 'z'.repeat(200 * 1024);
    const rs = await Promise.all(Array.from({ length: 8 }, (_, i) => call(bob, 'storage.set', { key: `p${i}`, value: v })));
    expect(rs.filter((r) => r.status === 200).length).toBe(5);
    const bobId = (await bob.get('/auth/me')).body.user.id;
    const used = server.services.db.get<{ n: number }>('SELECT SUM(length(CAST(key AS BLOB)) + length(CAST(value AS BLOB))) AS n FROM module_storage WHERE module_id = ? AND user_id = ?', 'dash', bobId)!.n;
    expect(used).toBeLessThanOrEqual(MODULE_LIMITS.storagePerUser);
  });

  it('a module switched off or taken from the user answers 404 at once', async () => {
    await admin.patch('/admin/modules/dash', { enabled: false });
    expect((await call(alice, 'vaults.list')).status).toBe(404);
    await admin.patch('/admin/modules/dash', { enabled: true, access: 'none' });
    expect((await call(alice, 'vaults.list')).status).toBe(404);
    await admin.patch('/admin/modules/dash', { access: 'all' });
    expect((await call(alice, 'vaults.list')).status).toBe(200);
  });

  it('cookie sessions need the CSRF header (like every state change)', async () => {
    const login = await fetch(`${server.url}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'alice', password: 'alice-password' }) });
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
    const send = (extra: Record<string, string>) => fetch(`${server.url}/api/v1/modules/dash/host/vaults.list`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie, ...extra }, body: '{}' });
    expect((await send({})).status).toBe(403);
    expect((await send({ 'X-Requested-With': 'vault' })).status).toBe(200);
  });

  it('notify has its own tight rate limit', async () => {
    let limited = false;
    for (let i = 0; i < 12 && !limited; i++) limited = (await call(bob, 'notify', { title: `n${i}` })).status === 429;
    expect(limited).toBe(true);
    // Other methods still work.
    expect((await call(bob, 'vaults.list')).status).toBe(200);
  });
});
