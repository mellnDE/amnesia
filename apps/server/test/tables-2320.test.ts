import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { cleanVaultTables, compactWidths, tableKey, treeDocName, TABLES_PER_NOTE } from '@vault/shared';
import { Client, connect, createUser, setupAdmin, startServer, waitFor, type TestServer } from './helpers.js';

/** 2.32 Paket A: column widths of Markdown tables in .vault/tables.json, the same for all members (N-1, N-2). */

let server: TestServer;
let admin: Client;
let alice: Client;
let bob: Client;
let ids: Record<string, string>;

const write = (c: Client, v: string, p: string, content: string) => c.put(`/vaults/${v}/content?path=${encodeURIComponent(p)}`, { content });
const TABLE = '| Dienst | Status |\n| --- | --- |\n| Pi | läuft |\n';
const KEY = tableKey(['Dienst', 'Status']);

beforeAll(async () => {
  server = await startServer();
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice', { capabilities: ['vault.create', 'vault.share'] });
  bob = await createUser(admin, server, 'bob');
  ids = Object.fromEntries((await admin.get('/admin/users')).body.users.map((u: any) => [u.username, u.id]));
});
afterAll(() => server.close());

describe('table keys and cleaning (shared)', () => {
  it('keys by the shown header, stable and short', () => {
    expect(tableKey(['Dienst', 'Status'])).toBe(tableKey([' Dienst ', 'Status\n']));
    expect(tableKey(['Dienst', 'Status'])).not.toBe(tableKey(['Status', 'Dienst']));
    expect(tableKey(['a'])).toMatch(/^h[0-9a-z]+:1$/);
  });
  it('compacts widths: rounded, bounded, trailing automatic columns dropped', () => {
    expect(compactWidths([120.4, null, null])).toEqual([120]);
    expect(compactWidths([5, 99999])).toEqual([40, 2400]);
    expect(compactWidths([null, null])).toBeNull();
    expect(compactWidths(null)).toBeNull();
  });
  it('drops broken entries of a hand-edited file', () => {
    expect(cleanVaultTables({ 'a.md': { [KEY]: [100, 'x', null], bad: [1] }, 'b.md': [], 'c.md': { [KEY]: [null] } })).toEqual({ 'a.md': { [KEY]: [100] } });
    expect(cleanVaultTables('kaputt')).toEqual({});
  });
});

describe('PUT /vaults/:id/tables', () => {
  it('stores per note and key, live in the tree document, follows renames and deletes', async () => {
    const v = (await alice.post('/vaults', { name: 'Tabellen' })).body.vault.id;
    await write(alice, v, 'Dienste.md', TABLE);
    await write(alice, v, 'Ordner/Andere.md', TABLE);
    const tree = await connect(server, alice.token!, treeDocName(v));
    const map = tree.doc.getMap<Record<string, (number | null)[]>>('tables');
    const r = await alice.put(`/vaults/${v}/tables`, { path: 'Dienste.md', key: KEY, widths: [180, null] });
    expect(r.status).toBe(200);
    expect(r.body.widths).toEqual([180]);
    await waitFor(() => JSON.stringify(map.get('Dienste.md')) === JSON.stringify({ [KEY]: [180] }), 5000, 'live widths');
    await alice.put(`/vaults/${v}/tables`, { path: 'Ordner/Andere.md', key: KEY, widths: [null, 300] });
    // Stored in the vault itself, readable over SMB.
    const file = path.join(server.dataDir, 'vaults', v, '.vault', 'tables.json');
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ 'Dienste.md': { [KEY]: [180] }, 'Ordner/Andere.md': { [KEY]: [null, 300] } });
    // Rename and folder move: the widths go along.
    await alice.patch(`/vaults/${v}/files`, { from: 'Dienste.md', to: 'Homelab.md' });
    await alice.patch(`/vaults/${v}/files`, { from: 'Ordner', to: 'Neu' });
    let t = (await alice.get(`/vaults/${v}/tables`)).body.tables;
    expect(t).toEqual({ 'Homelab.md': { [KEY]: [180] }, 'Neu/Andere.md': { [KEY]: [null, 300] } });
    await waitFor(() => !!map.get('Homelab.md') && !map.get('Dienste.md'), 5000, 'live rename');
    // Automatic again → entry gone; deleting the note removes its widths.
    await alice.put(`/vaults/${v}/tables`, { path: 'Homelab.md', key: KEY, widths: null });
    await alice.del(`/vaults/${v}/files?path=${encodeURIComponent('Neu/Andere.md')}`);
    t = (await alice.get(`/vaults/${v}/tables`)).body.tables;
    expect(t).toEqual({});
    tree.destroy();
  });

  it('only writers store; readers and strangers are refused; made-up notes and keys too', async () => {
    const v = (await alice.post('/vaults', { name: 'Rechte' })).body.vault.id;
    await write(alice, v, 'N.md', TABLE);
    await alice.put(`/vaults/${v}/members/${ids.bob}`, { role: 'viewer' });
    expect((await bob.put(`/vaults/${v}/tables`, { path: 'N.md', key: KEY, widths: [100] })).status).toBe(403);
    expect((await bob.get(`/vaults/${v}/tables`)).status).toBe(200);
    const stranger = await createUser(admin, server, 'mallory');
    expect([403, 404]).toContain((await stranger.put(`/vaults/${v}/tables`, { path: 'N.md', key: KEY, widths: [100] })).status);
    expect((await alice.put(`/vaults/${v}/tables`, { path: 'Gibt-es-nicht.md', key: KEY, widths: [100] })).status).toBe(400);
    expect((await alice.put(`/vaults/${v}/tables`, { path: '../x.md', key: KEY, widths: [100] })).status).toBe(400);
    expect((await alice.put(`/vaults/${v}/tables`, { path: 'N.md', key: 'beliebig', widths: [100] })).status).toBe(400);
    expect((await alice.put(`/vaults/${v}/tables`, { path: 'N.md', key: KEY, widths: [10] })).status).toBe(400);
    expect((await alice.put(`/vaults/${v}/tables`, { path: 'N.md', key: KEY, widths: [100], extra: 1 })).status).toBe(400);
  });

  it('bounds the tables per note', async () => {
    const v = (await alice.post('/vaults', { name: 'Grenzen' })).body.vault.id;
    await write(alice, v, 'Viel.md', TABLE);
    for (let i = 0; i < TABLES_PER_NOTE; i++) expect((await alice.put(`/vaults/${v}/tables`, { path: 'Viel.md', key: tableKey([`S${i}`]), widths: [100] })).status).toBe(200);
    expect((await alice.put(`/vaults/${v}/tables`, { path: 'Viel.md', key: tableKey(['zu viel']), widths: [100] })).status).toBe(400);
    // Changing an existing one still works.
    expect((await alice.put(`/vaults/${v}/tables`, { path: 'Viel.md', key: tableKey(['S0']), widths: [120] })).status).toBe(200);
  });

  it('a file edited outside is read again', async () => {
    const v = (await alice.post('/vaults', { name: 'Extern' })).body.vault.id;
    await write(alice, v, 'E.md', TABLE);
    await alice.get(`/vaults/${v}/tables`);
    const file = path.join(server.dataDir, 'vaults', v, '.vault', 'tables.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ 'E.md': { [KEY]: [222] } }));
    await waitFor(async () => JSON.stringify((await alice.get(`/vaults/${v}/tables`)).body.tables) === JSON.stringify({ 'E.md': { [KEY]: [222] } }), 8000, 'external edit');
  });
});
