import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileDocName, treeDocName } from '@vault/shared';
import { Client, connect, createUser, setupAdmin, startServer, waitFor, type TestServer } from './helpers.js';

let server: TestServer;
let admin: Client;
let alice: Client;
let vaultId: string;

const write = (c: Client, v: string, p: string, content: string) => c.put(`/vaults/${v}/content?path=${encodeURIComponent(p)}`, { content });
const read = async (c: Client, v: string, p: string) => (await c.get(`/vaults/${v}/content?path=${encodeURIComponent(p)}`)).body.content as string;

beforeAll(async () => {
  server = await startServer();
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice', { capabilities: ['vault.create', 'vault.share'] });
  vaultId = (await alice.post('/vaults', { name: 'Bibliothek' })).body.vault.id;
  await write(alice, vaultId, 'Bücher/Dune.md', '---\nautor: Herbert # Kommentar\nseiten: 600\ndatum: 2025-05-01\ntags: [buch, scifi]\n---\nSiehe [[Faust]] und ![[cover.png]]');
  await write(alice, vaultId, 'Bücher/Faust.md', '---\nautor: Goethe\n---\nFaust');
});
afterAll(() => server.close());

describe('properties and base data', () => {
  it('indexes frontmatter, tags, links and embeds for bases', async () => {
    const r = await alice.get(`/vaults/${vaultId}/base-data`);
    expect(r.status).toBe(200);
    const dune = r.body.files.find((f: any) => f.path === 'Bücher/Dune.md');
    expect(dune.props).toMatchObject({ autor: 'Herbert', seiten: 600, datum: '2025-05-01' });
    expect(dune.tags).toEqual(expect.arrayContaining(['buch', 'scifi']));
    expect(dune.links).toContain('Bücher/Faust.md');
    expect(dune.embeds).toEqual(['cover.png']);
    expect(dune.mtime).toBeGreaterThan(0);
    expect(dune.ctime).toBeGreaterThan(0);
  });

  it('PATCH /properties edits the YAML through the live document and keeps comments', async () => {
    const live = await connect(server, alice.token!, fileDocName(vaultId, (await alice.get(`/vaults/${vaultId}/tree`)).body.entries.find((e: any) => e.path === 'Bücher/Dune.md').id));
    const r = await alice.patch(`/vaults/${vaultId}/properties`, { path: 'Bücher/Dune.md', set: { gelesen: true, '+tags': 'favorit' }, remove: ['seiten'] });
    expect(r.status).toBe(200);
    await waitFor(() => live.text.toString().includes('gelesen: true'), 5000, 'live update');
    const text = await read(alice, vaultId, 'Bücher/Dune.md');
    expect(text).toContain('autor: Herbert # Kommentar');
    expect(text).toContain('  - favorit');
    expect(text).not.toContain('seiten:');
    expect(text).toContain('Siehe [[Faust]]');
    live.destroy();
    // Removing a tag, creating frontmatter where none existed.
    await alice.patch(`/vaults/${vaultId}/properties`, { path: 'Bücher/Dune.md', set: { '-tags': 'scifi' } });
    expect(await read(alice, vaultId, 'Bücher/Dune.md')).not.toContain('scifi');
    await write(alice, vaultId, 'Leer.md', 'Nur Text');
    await alice.patch(`/vaults/${vaultId}/properties`, { path: 'Leer.md', set: { status: 'offen' } });
    expect(await read(alice, vaultId, 'Leer.md')).toBe('---\nstatus: offen\n---\nNur Text');
  });

  it('rejects property edits on non-notes, broken YAML and without write access', async () => {
    await write(alice, vaultId, 'Kaputt.md', '---\na: [unclosed\n---\nx');
    expect((await alice.patch(`/vaults/${vaultId}/properties`, { path: 'Kaputt.md', set: { b: 1 } })).status).toBe(400);
    expect((await alice.patch(`/vaults/${vaultId}/properties`, { path: 'x.base', set: { b: 1 } })).status).toBe(400);
    const bob = await createUser(admin, server, 'bob');
    const bobId = (await admin.get('/admin/users')).body.users.find((u: any) => u.username === 'bob').id;
    await alice.put(`/vaults/${vaultId}/members/${bobId}`, { role: 'viewer' });
    expect((await bob.get(`/vaults/${vaultId}/base-data`)).status).toBe(200);
    expect((await bob.patch(`/vaults/${vaultId}/properties`, { path: 'Leer.md', set: { b: 1 } })).status).toBe(403);
  });

  it('hides read-locked notes from base data', async () => {
    await alice.post(`/vaults/${vaultId}/protections`, { path: 'Bücher/Faust.md', password: 'geheim1', lockRead: true });
    const bobLike = await alice.get(`/vaults/${vaultId}/base-data`);
    const faust = bobLike.body.files.find((f: any) => f.path === 'Bücher/Faust.md');
    // The file exists (file facts) but none of its contents are revealed.
    expect(faust.props).toEqual({});
    expect(faust.tags).toBeUndefined();
  });

  it('stores property types in .obsidian/types.json (Obsidian format)', async () => {
    const r = await alice.put(`/vaults/${vaultId}/property-types`, { datum: 'date', seiten: 'number' });
    const all = { aliases: 'aliases', cssclasses: 'multitext', tags: 'tags', datum: 'date', seiten: 'number' };
    expect(r.body.types).toEqual(all);
    // Byte for byte like Obsidian 1.14.4 (built-in types first, 2 spaces, no final newline).
    const raw = fs.readFileSync(path.join(server.dataDir, 'vaults', vaultId, '.obsidian', 'types.json'), 'utf8');
    expect(raw).toBe(JSON.stringify({ types: all }, null, 2));
    expect(Object.keys(JSON.parse(raw).types)).toEqual(Object.keys(all));
    expect((await alice.put(`/vaults/${vaultId}/property-types`, { x: 'bogus' })).status).toBe(400);
  });

  it('.base files are text files edited through the CRDT', async () => {
    const r = await write(alice, vaultId, 'Bücher.base', 'views:\n  - type: table\n    name: Alle\n');
    expect(r.status).toBe(200);
    const entry = (await alice.get(`/vaults/${vaultId}/tree`)).body.entries.find((e: any) => e.path === 'Bücher.base');
    expect(entry.id).toBeTruthy();
  });
});

describe('reading mode default', () => {
  it('is a vault setting (settings permission)', async () => {
    const r = await alice.patch(`/vaults/${vaultId}`, { readModeDefault: true });
    expect(r.body.vault.readModeDefault).toBe(true);
    const bob = new Client(server.url);
    await bob.login('bob', 'bob-password');
    expect((await bob.patch(`/vaults/${vaultId}`, { readModeDefault: false })).status).toBe(403);
    expect((await bob.get(`/vaults/${vaultId}`)).body.vault.readModeDefault).toBe(true);
  });
});

describe('custom file order (.vault/order.json), shared by all members', () => {
  it('stores the order per folder and keeps it across renames, moves and deletes', async () => {
    const v = (await alice.post('/vaults', { name: 'Ordnung' })).body.vault.id;
    for (const n of ['A.md', 'B.md', 'C.md', 'Sub/X.md']) await write(alice, v, n, n);
    const tree = await connect(server, alice.token!, treeDocName(v));
    const order = tree.doc.getMap<string[]>('order');
    expect((await alice.put(`/vaults/${v}/order`, { folder: '', names: ['C.md', 'Sub', 'A.md', 'B.md'] })).status).toBe(200);
    await waitFor(() => JSON.stringify(order.get('')) === JSON.stringify(['C.md', 'Sub', 'A.md', 'B.md']), 5000, 'live order');
    // Rename keeps the slot.
    await alice.patch(`/vaults/${v}/files`, { from: 'A.md', to: 'Anfang.md' });
    expect((await alice.get(`/vaults/${v}/order`)).body.order['']).toEqual(['C.md', 'Sub', 'Anfang.md', 'B.md']);
    // Moving into another ordered folder appends there.
    await alice.put(`/vaults/${v}/order`, { folder: 'Sub', names: ['X.md'] });
    await alice.patch(`/vaults/${v}/files`, { from: 'B.md', to: 'Sub/B.md' });
    let o = (await alice.get(`/vaults/${v}/order`)).body.order;
    expect(o['']).toEqual(['C.md', 'Sub', 'Anfang.md']);
    expect(o.Sub).toEqual(['X.md', 'B.md']);
    // Folder rename moves its order key.
    await alice.patch(`/vaults/${v}/files`, { from: 'Sub', to: 'Neu' });
    o = (await alice.get(`/vaults/${v}/order`)).body.order;
    expect(o.Neu).toEqual(['X.md', 'B.md']);
    expect(o.Sub).toBeUndefined();
    expect(o['']).toEqual(['C.md', 'Neu', 'Anfang.md']);
    // Delete removes the name; an empty list resets.
    await alice.del(`/vaults/${v}/files?path=C.md`);
    expect((await alice.get(`/vaults/${v}/order`)).body.order['']).toEqual(['Neu', 'Anfang.md']);
    await alice.put(`/vaults/${v}/order`, { folder: '', names: [] });
    expect((await alice.get(`/vaults/${v}/order`)).body.order['']).toBeUndefined();
    expect((await alice.put(`/vaults/${v}/order`, { folder: '../x', names: [] })).status).toBe(400);
    // Stored in the vault itself.
    expect(JSON.parse(fs.readFileSync(path.join(server.dataDir, 'vaults', v, '.vault', 'order.json'), 'utf8'))).toEqual({ Neu: ['X.md', 'B.md'] });
    tree.destroy();
  });
});

describe('vault overview: groups, state, search', () => {
  it('groups, layout, sort and per-user state', async () => {
    const g = (await alice.post('/vault-groups', { name: 'Uni', layout: 'list' })).body.group;
    expect(g).toMatchObject({ name: 'Uni', layout: 'list', sort: 'manual', collapsed: false });
    await alice.put(`/vaults/${vaultId}/state`, { groupId: g.id, position: 3 });
    const v = (await alice.get('/vaults')).body.vaults.find((x: any) => x.id === vaultId);
    expect(v).toMatchObject({ groupId: g.id, position: 3, archived: false });
    expect(v.lastOpenedAt).toBeNull();
    await alice.get(`/vaults/${vaultId}`);
    expect((await alice.get('/vaults')).body.vaults.find((x: any) => x.id === vaultId).lastOpenedAt).toBeTruthy();
    await alice.patch(`/vault-groups/${g.id}`, { sort: 'name-desc', collapsed: true });
    await alice.put('/overview', { own: { layout: 'compact' } });
    const o = (await alice.get('/overview')).body.overview;
    expect(o.groups[0]).toMatchObject({ sort: 'name-desc', collapsed: true });
    expect(o.own).toMatchObject({ layout: 'compact', sort: 'name-asc' });
    // Other users never see or change alice's groups.
    const bob = new Client(server.url);
    await bob.login('bob', 'bob-password');
    expect((await bob.get('/overview')).body.overview.groups).toEqual([]);
    expect((await bob.patch(`/vault-groups/${g.id}`, { name: 'x' })).status).toBe(404);
    expect((await bob.put(`/vaults/${vaultId}/state`, { groupId: g.id })).status).toBe(404);
    // Deleting the group keeps the vault (back to the default section).
    await alice.del(`/vault-groups/${g.id}`);
    expect((await alice.get('/vaults')).body.vaults.find((x: any) => x.id === vaultId).groupId).toBeNull();
  });

  it('searches names and contents across all accessible vaults', async () => {
    const other = (await admin.post('/vaults', { name: 'Fremd' })).body.vault.id;
    await write(admin, other, 'Geheim.md', 'Zebra im fremden Vault');
    await write(alice, vaultId, 'Zoo.md', 'Ein Zebra lebt hier');
    const r = await alice.get('/vaults/search?q=Zebra');
    expect(r.body.results.map((x: any) => x.vault.name)).toEqual(['Bibliothek']);
    expect(r.body.results[0].hits[0]).toMatchObject({ path: 'Zoo.md' });
    expect(r.body.results[0].hits[0].snippet).toContain('<mark>Zebra</mark>');
    expect((await alice.get('/vaults/search?q=Biblio')).body.results[0]).toMatchObject({ nameMatch: true });
    expect((await alice.get('/vaults/search?q=Z')).body.results).toEqual([]);
  });
});

describe('archive with lock', () => {
  let archived: string;
  beforeAll(async () => {
    archived = (await alice.post('/vaults', { name: 'Tagebuch' })).body.vault.id;
    await write(alice, archived, 'Eintrag.md', 'Liebes Tagebuch, Walross');
  });

  it('archived vaults leave the overview and the search', async () => {
    await alice.put(`/vaults/${archived}/state`, { archived: true });
    expect((await alice.get('/vaults')).body.vaults.some((v: any) => v.id === archived)).toBe(false);
    expect((await alice.get('/vaults?archive=1')).body.vaults.map((v: any) => v.id)).toEqual([archived]);
    expect((await alice.get('/vaults/search?q=Walross')).body.results).toEqual([]);
    expect((await alice.get('/vaults/search?q=Walross&archive=1')).body.results[0].vault.id).toBe(archived);
    // Without a lock the vault itself stays reachable.
    expect((await alice.get(`/vaults/${archived}`)).status).toBe(200);
  });

  it('PIN lock: changing it needs the password; locked archive blocks REST, search and realtime', async () => {
    expect((await alice.put('/auth/me/archive-lock', { mode: 'pin', pin: '123456', currentPassword: 'falsch' })).status).toBe(400);
    expect((await alice.put('/auth/me/archive-lock', { mode: 'pin', pin: '1234', currentPassword: 'alice-password' })).status).toBe(400);
    const set = await alice.put('/auth/me/archive-lock', { mode: 'pin', pin: '123456', currentPassword: 'alice-password' });
    expect(set.status).toBe(200);
    expect(set.body.user.archiveLock).toBe('pin');
    expect(set.body.overview).toMatchObject({ archiveLock: 'pin', archiveUnlocked: false });

    expect((await alice.get(`/vaults/${archived}`)).status).toBe(423);
    expect((await alice.get(`/vaults/${archived}/tree`)).body.error).toBe('archive_locked');
    expect((await alice.get('/vaults?archive=1')).status).toBe(423);
    expect((await alice.get('/vaults/search?q=Walross&archive=1')).status).toBe(423);
    const live = await connect(server, alice.token!, treeDocName(archived));
    expect(live.authFailed).toBeTruthy();
    live.destroy();
    // Other vaults are unaffected.
    expect((await alice.get(`/vaults/${vaultId}`)).status).toBe(200);

    expect((await alice.post('/archive/unlock', { secret: '000000' })).status).toBe(400);
    const ok = await alice.post('/archive/unlock', { secret: '123456' });
    expect(ok.body.overview.archiveUnlocked).toBe(true);
    expect((await alice.get(`/vaults/${archived}`)).status).toBe(200);
    const live2 = await connect(server, alice.token!, treeDocName(archived));
    expect(live2.authFailed).toBeNull();
    live2.destroy();

    // Another login session of the same user is still locked.
    const second = new Client(server.url);
    await second.login('alice', 'alice-password');
    expect((await second.get(`/vaults/${archived}`)).status).toBe(423);

    await alice.post('/archive/lock', {});
    expect((await alice.get(`/vaults/${archived}`)).status).toBe(423);
  });

  it('password mode and brute-force throttling', async () => {
    await alice.put('/auth/me/archive-lock', { mode: 'password', currentPassword: 'alice-password' });
    expect((await alice.post('/archive/unlock', { secret: 'alice-password' })).status).toBe(200);
    await alice.post('/archive/lock', {});
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await alice.post('/archive/unlock', { secret: 'falsch' })).status);
    expect(statuses.slice(0, 5)).toEqual([400, 400, 400, 400, 400]);
    expect(statuses[5]).toBe(429);
    // Even the right password is refused while throttled.
    expect((await alice.post('/archive/unlock', { secret: 'alice-password' })).status).toBe(429);
    const audit = (await admin.get('/admin/audit?limit=50')).body.entries;
    expect(audit.some((e: any) => e.action === 'archive.unlock.failed')).toBe(true);
  });
});
