import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import os from 'node:os';
import { fileDocName } from '@vault/shared';
import { Client, connect, setupAdmin, sleep, startServer, waitFor, type TestServer } from './helpers.js';

/*
 * 2.18.3, W5-S2 – Q-174: renaming a folder only in case ("Bilder" → "bilder") on a case-insensitive file system
 * (macOS, Windows, Docker Desktop) left ghosts in the tree: the watcher's events for the old spelling still reached the
 * folder and put "Bilder/…" back next to "bilder/…". Runs with both watcher backends. On a case-sensitive file system
 * the old spelling is simply gone, the expectations hold there as well.
 */

let server: TestServer;
let admin: Client;
const ws = () => server.services.workspace as any;

beforeAll(async () => {
  server = await startServer();
  admin = await setupAdmin(server);
});
afterAll(async () => {
  await server.close();
});

async function useBackend(backend: 'native' | 'chokidar') {
  await ws().watcher?.close();
  ws().watcher = null;
  ws().opts.watchBackend = backend;
  ws().startWatcher();
  await ws().watcherReady();
}

describe.each(['native', 'chokidar'] as const)('Q-174: case-only folder rename (%s watcher)', (backend) => {
  let v: string;
  const treePaths = async () => ((await admin.get(`/vaults/${v}/tree`)).body.entries as any[]).map((e) => e.path).sort();
  const disk = (p: string) => path.join(server.dataDir, 'vaults', v, p);
  /** Watcher events of our own writes (awaitWriteFinish 150 ms) are through. */
  const settle = () => sleep(900);

  beforeAll(async () => {
    v = (await admin.post('/vaults', { name: `Q174 ${backend}` })).body.vault.id;
    await admin.get(`/vaults/${v}/tree`);
    await useBackend(backend);
  });

  it('PATCH Bilder → bilder leaves no ghost of the old spelling, paths stay unique', async () => {
    await admin.post(`/vaults/${v}/files`, { path: 'Bilder/Notiz.md', type: 'file', content: 'Notiz' });
    await admin.post(`/vaults/${v}/files`, { path: 'Bilder/Sub/B.md', type: 'file', content: 'B' });
    await settle();
    expect((await admin.patch(`/vaults/${v}/files`, { from: 'Bilder', to: 'bilder' })).status).toBe(200);
    const want = ['bilder', 'bilder/Notiz.md', 'bilder/Sub', 'bilder/Sub/B.md'];
    expect(await treePaths()).toEqual(want);
    await settle();
    expect(await treePaths()).toEqual(want);
    const all = server.services.workspace.allPaths(v);
    expect(all.filter((p) => p.toLowerCase() === 'bilder/notiz.md')).toEqual(['bilder/Notiz.md']);
    expect(new Set(all.map((p) => p.toLowerCase())).size).toBe(all.length);
    // The content is there under the new spelling.
    expect((await admin.get(`/vaults/${v}/content?path=bilder/Notiz.md`)).body.content).toBe('Notiz');
  });

  it('deleting under the old spelling leaves no folder without content in the tree', async () => {
    await admin.post(`/vaults/${v}/files`, { path: 'Fotos/A.md', type: 'file', content: 'A' });
    await settle();
    expect((await admin.patch(`/vaults/${v}/files`, { from: 'Fotos', to: 'fotos' })).status).toBe(200);
    await settle();
    // "Fotos" is the folder on disk on case-insensitive file systems, a missing one (404) elsewhere.
    const r = await admin.del(`/vaults/${v}/files?path=Fotos`);
    expect([200, 404]).toContain(r.status);
    await settle();
    const tree = await treePaths();
    expect(tree.filter((p) => p.toLowerCase().startsWith('fotos')).every((p) => fs.existsSync(disk(p)))).toBe(true);
    if (r.status === 200) expect(tree.filter((p) => p.toLowerCase().startsWith('fotos'))).toEqual([]);
  });

  it('a case-only rename outside the server shows only the new spelling', async () => {
    await admin.post(`/vaults/${v}/files`, { path: 'Archiv/X.md', type: 'file', content: 'X' });
    await settle();
    fs.renameSync(disk('Archiv'), disk('archiv'));
    await waitFor(async () => (await treePaths()).includes('archiv/X.md'), 8000, 'new spelling in the tree');
    await settle();
    const tree = await treePaths();
    expect(tree.filter((p) => p.toLowerCase().startsWith('archiv'))).toEqual(['archiv', 'archiv/X.md']);
  });

  it('M-1: a folder replaced from outside shows its new contents; an open note of the old one is not written back', async () => {
    await admin.post(`/vaults/${v}/files`, { path: 'Ersetzt/alt.md', type: 'file', content: 'alt' });
    fs.mkdirSync(disk('Neu1'));
    fs.writeFileSync(disk('Neu1/neu.md'), 'neu');
    await waitFor(async () => (await treePaths()).includes('Neu1/neu.md'), 8000, 'Neu1 in the tree');
    await settle();
    const id = ((await admin.get(`/vaults/${v}/tree`)).body.entries as any[]).find((e) => e.path === 'Ersetzt/alt.md').id;
    const live = await connect(server, admin.token!, fileDocName(v, id));
    try {
      await sleep(300);
      // Finder "Replace": the old folder leaves the vault, the new one takes its name.
      const out = fs.mkdtempSync(path.join(os.tmpdir(), 'q174-m1-'));
      fs.renameSync(disk('Ersetzt'), path.join(out, 'Ersetzt'));
      fs.renameSync(disk('Neu1'), disk('Ersetzt'));
      await waitFor(async () => (await treePaths()).includes('Ersetzt/neu.md'), 15000, 'new contents in the tree');
      // The old note is dropped after the grace period of the external delete (registry row gone, document closed).
      // Edits arriving before that are written back by design (X-3), so the test waits for it instead of a fixed time.
      await waitFor(() => !server.services.db.get('SELECT 1 AS x FROM files WHERE id = ?', id), 15000, 'old note dropped');
      live.text.insert(live.text.length, ' getippt');
      await sleep(1000);
      await ws().flush();
      expect((await treePaths()).filter((p) => /^(Ersetzt|Neu1)(\/|$)/.test(p))).toEqual(['Ersetzt', 'Ersetzt/neu.md']);
      expect(fs.readdirSync(disk('Ersetzt'))).toEqual(['neu.md']);
      fs.rmSync(out, { recursive: true, force: true });
    } finally {
      live.destroy();
    }
  });

  it('K-1: renamed outside to a spelling the server folds differently (Strasse → Straße) leaves no ghost', async () => {
    fs.mkdirSync(disk('Strasse'));
    fs.writeFileSync(disk('Strasse/G.md'), 'g');
    await waitFor(async () => (await treePaths()).includes('Strasse/G.md'), 8000, 'Strasse in the tree');
    await settle();
    fs.renameSync(disk('Strasse'), disk('Straße'));
    await waitFor(async () => (await treePaths()).includes('Straße/G.md'), 8000, 'Straße in the tree');
    await settle();
    expect((await treePaths()).filter((p) => p.startsWith('Stra'))).toEqual(['Straße', 'Straße/G.md']);
  });
});
