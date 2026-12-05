import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, setupAdmin, startServer, waitFor, type TestServer } from './helpers.js';

/*
 * 2.18.3, Q-198: notes indexed when they are created, moved or changed outside the server (watcher) carry the
 * stamp of their file too – the first tree build after a restart does not index them again.
 */

let server: TestServer;
let admin: Client;
let vaultId: string;
const disk = (...p: string[]) => path.join(server.dataDir, 'vaults', vaultId, ...p);
const search = async (q: string) => (await admin.get(`/vaults/${vaultId}/search?q=${encodeURIComponent(q)}`)).body.hits.map((h: any) => h.path).sort();

beforeAll(async () => {
  server = await startServer();
  await server.services.workspace.watcherReady();
  admin = await setupAdmin(server);
  vaultId = (await admin.post('/vaults', { name: 'Stempel' })).body.vault.id;
  await admin.get(`/vaults/${vaultId}/tree`);
}, 120_000);
afterAll(() => server.close());

describe('Q-198: stamps from creating, moving and the watcher', () => {
  it('none of them is indexed again after a restart', { timeout: 120_000 }, async () => {
    expect((await admin.post(`/vaults/${vaultId}/files`, { path: 'Neu.md', type: 'file', content: 'Holunder' })).status).toBe(200);
    expect((await admin.post(`/vaults/${vaultId}/files`, { path: 'Ordner/a.md', type: 'file', content: 'Schlehe' })).status).toBe(200);
    expect((await admin.patch(`/vaults/${vaultId}/files`, { from: 'Ordner', to: 'Ziel' })).status).toBe(200);
    fs.writeFileSync(disk('Extern.md'), 'Vogelbeere');
    await waitFor(async () => (await search('Vogelbeere')).length === 1, 60_000, 'watcher');
    expect(await search('Schlehe')).toEqual(['Ziel/a.md']);
    // A stamp for each – unless its mtime lies on a whole second just before indexing (a coarse clock could hide a
    // change within that second): then it is indexed again after the restart, by design.
    const files = ['Extern.md', 'Neu.md', 'Ziel/a.md'];
    const stamps = server.services.indexer.stamps(vaultId);
    const unstamped = files.filter((f) => !stamps.has(f));
    for (const f of unstamped) expect(Math.round(fs.statSync(disk(f)).mtimeMs) % 1000, f).toBe(0);
    expect([...stamps.keys()].sort()).toEqual(files.filter((f) => stamps.has(f)));

    // Restart without the watcher: only the tree build indexes.
    const dataDir = server.dataDir;
    await server.stop();
    server = await startServer({ dataDir, watchFiles: false });
    admin = new Client(server.url);
    await admin.login('admin', 'admin-password');
    const indexed: string[] = [];
    const ix = server.services.indexer;
    const index = ix.index.bind(ix);
    ix.index = (v, p, c, f) => (indexed.push(p), index(v, p, c, f));
    try {
      await admin.get(`/vaults/${vaultId}/tree`);
    } finally {
      ix.index = index;
    }
    expect(indexed.sort()).toEqual(unstamped);
    expect(await search('Vogelbeere')).toEqual(['Extern.md']);
  });
});
