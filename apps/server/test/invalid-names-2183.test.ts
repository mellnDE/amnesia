import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupAdmin, startServer, waitFor, type Client, type TestServer } from './helpers.js';

/*
 * 2.18.3, Q-205: a file made outside the server with a name the app does not allow ("A: Termin.md", via sync or the
 * Finder) made the first tree build fail (400 "Ungültiger Pfad") – after every restart, and the search over all
 * vaults failed for every vault. Such names are left out of the tree now (logged), and a note that cannot be read
 * or indexed no longer stops the others.
 */

let server: TestServer;
let admin: Client;
let a: string;
let b: string;
const write = (vaultId: string, p: string, c: string) => {
  const f = path.join(server.dataDir, 'vaults', vaultId, p);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, c);
};
const paths = async (vaultId: string) => (await admin.get(`/vaults/${vaultId}/tree`)).body.entries?.map((e: any) => e.path).sort();

beforeAll(async () => {
  server = await startServer({ watchFiles: false });
  admin = await setupAdmin(server);
  a = (await admin.post('/vaults', { name: 'Kaputt' })).body.vault.id;
  b = (await admin.post('/vaults', { name: 'Heil' })).body.vault.id;
  write(a, 'A: Termin.md', 'Garten im ungültigen Namen');
  write(a, 'Ordner./Drin.md', 'Garten im Ordner mit Punkt');
  write(a, 'Gut.md', 'Garten gut');
  write(b, 'Beet.md', 'Garten im anderen Vault');
}, 60_000);
afterAll(() => server.close());

describe('Q-205: names the app does not allow', () => {
  it('the search over all vaults works and finds the valid notes', async () => {
    // First access after the start: the global search builds every tree.
    const r = await admin.get(`/vaults/search?q=Garten`);
    expect(r.status).toBe(200);
    const hits = r.body.results.flatMap((x: any) => x.hits.map((h: any) => h.path)).sort();
    expect(hits).toEqual(['Beet.md', 'Gut.md']);
  });

  it('the tree loads without them', async () => {
    const r = await admin.get(`/vaults/${a}/tree`);
    expect(r.status).toBe(200);
    expect(await paths(a)).toEqual(['Gut.md']);
  });

  it('a note that cannot be read stops neither the tree nor the other notes', async () => {
    const c = (await admin.post('/vaults', { name: 'Lesefehler' })).body.vault.id;
    write(c, 'Eins.md', 'Kirsche eins');
    write(c, 'Zwei.md', 'Kirsche zwei');
    const fsx = server.services.fsx;
    const readText = fsx.readText.bind(fsx);
    fsx.readText = async (v: string, p: string) => {
      if (p === 'Eins.md') throw new Error('EIO');
      return readText(v, p);
    };
    try {
      expect(await paths(c)).toEqual(['Eins.md', 'Zwei.md']);
    } finally {
      fsx.readText = readText;
    }
    const s = await admin.get(`/vaults/${c}/search?q=Kirsche`);
    expect(s.body.hits.map((h: any) => h.path)).toEqual(['Zwei.md']);
  });
  it('one note the index cannot take does not drop the rest of its batch (M-1)', async () => {
    const c = (await admin.post('/vaults', { name: 'Stapel' })).body.vault.id;
    for (let i = 0; i < 5; i++) write(c, `N${i}.md`, `Pflaume ${i}`);
    write(c, 'Z-kaputt.md', 'Pflaume kaputt');
    const ix = server.services.indexer;
    const index = ix.index.bind(ix);
    ix.index = (v, p, ...rest) => {
      if (p === 'Z-kaputt.md') {
        // Its rows written, then a failure inside the transaction (rolled back like a real one).
        return server.services.db.transaction(() => {
          index(v, p, ...rest);
          throw new Error('boom');
        });
      }
      return index(v, p, ...rest);
    };
    try {
      expect((await admin.get(`/vaults/${c}/tree`)).status).toBe(200);
    } finally {
      ix.index = index;
    }
    const s = await admin.get(`/vaults/${c}/search?q=Pflaume`);
    expect(s.body.hits.map((h: any) => h.path).sort()).toEqual(['N0.md', 'N1.md', 'N2.md', 'N3.md', 'N4.md']);
    expect([...ix.stamps(c).keys()].sort()).toEqual(['N0.md', 'N1.md', 'N2.md', 'N3.md', 'N4.md']);
  });

  it('a folder with a name left out counts as holding hidden entries (moves between vaults keep it, M-2)', async () => {
    const c = (await admin.post('/vaults', { name: 'Verschieben' })).body.vault.id;
    write(c, 'Projekt/Gut.md', 'x');
    write(c, 'Projekt/A: Termin.md', 'unsichtbar');
    write(c, 'Sauber/Gut.md', 'x');
    expect(await paths(c)).toEqual(['Projekt', 'Projekt/Gut.md', 'Sauber', 'Sauber/Gut.md']);
    expect(await server.services.fsx.holdsIgnored(c, 'Projekt')).toBe(true);
    expect(await server.services.fsx.holdsIgnored(c, 'Sauber')).toBe(false);
  });
});

describe('Q-205: watcher events for names left out (K-3)', () => {
  let w: TestServer;
  afterAll(() => w?.close());
  it('are ignored quietly; valid names still arrive', { timeout: 60_000 }, async () => {
    const logs: string[] = [];
    w = await startServer();
    await w.services.workspace.watcherReady();
    (w.services.workspace as any).log = (msg: string) => logs.push(msg);
    const wa = await setupAdmin(w);
    const v = (await wa.post('/vaults', { name: 'Wächter' })).body.vault.id;
    await wa.get(`/vaults/${v}/tree`);
    const dir = path.join(w.dataDir, 'vaults', v);
    fs.writeFileSync(path.join(dir, 'A: Neu.md'), 'x');
    fs.writeFileSync(path.join(dir, 'Gültig.md'), 'y');
    const names = async () => (await wa.get(`/vaults/${v}/tree`)).body.entries.map((e: any) => e.path).sort();
    await waitFor(async () => (await names()).includes('Gültig.md'), 30_000, 'valid name');
    await new Promise((r) => setTimeout(r, 500));
    expect(await names()).toEqual(['Gültig.md']);
    expect(logs.filter((m) => /watcher error/.test(m))).toEqual([]);
  });
});
