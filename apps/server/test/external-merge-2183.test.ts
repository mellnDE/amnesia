import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fileDocName } from '@vault/shared';
import { Client, connect, setupAdmin, sleep, startServer, waitFor, type TestServer } from './helpers.js';

/*
 * 2.18.3, W5-S2 – Q-207: with a large note, two editors typing and an external change, the history got versions
 * "Externe Änderung" that held only typed text – our own writes taken for external ones. Cause: the external merge
 * of the watcher ran beside a store of the same document. The store had read the file (its own earlier write), the
 * merge then set an outdated base (the file before the store), and the next store took its own file for an external
 * change against that base. Simulated deterministically: the merge is held at its first version while a store runs.
 */

let server: TestServer;
let admin: Client;
const ws = () => server.services.workspace as any;

beforeAll(async () => {
  // No watcher: the external change is handed to the workspace at the moment the test chooses.
  server = await startServer({ watchFiles: false, storeDebounceMs: 100 });
  admin = await setupAdmin(server);
});
afterAll(async () => {
  await server.close();
});

describe('Q-207: own writes are not taken for external changes', () => {
  it('an external merge during a store does not make the store take its own file for an external change', async () => {
    const v = (await admin.post('/vaults', { name: 'Q207' })).body.vault.id;
    const lines = Array.from({ length: 30 }, (_, i) => `zeile ${i}`);
    const id = (await admin.post(`/vaults/${v}/files`, { path: 'N.md', type: 'file', content: lines.join('\n') + '\n' })).body.entry.id;
    const abs = path.join(server.dataDir, 'vaults', v, 'N.md');
    const name = fileDocName(v, id);
    const live = await connect(server, admin.token!, name);
    try {
      // First own write: typed text on disk (the later "stale" read of the store).
      live.text.insert(live.text.toString().indexOf('zeile 1\n') + 'zeile 1'.length, ' getippt1');
      await waitFor(() => fs.readFileSync(abs, 'utf8').includes('getippt1'), 5000, 'first store');
      await ws().persistChains.get(name);

      // The external change arrives; while its merge waits for the history (the version of the state before), the
      // editor types on and a store of the document runs – beside the merge, not after it.
      fs.writeFileSync(abs, fs.readFileSync(abs, 'utf8').replace('zeile 20', 'ZEILE 20 extern'));
      const snapshot = ws().snapshot.bind(ws());
      let armed = true;
      ws().snapshot = async (...args: any[]) => {
        if (armed && args[4] !== 'Externe Änderung') {
          armed = false;
          live.text.insert(live.text.toString().indexOf('zeile 5\n') + 'zeile 5'.length, ' getippt2');
          await sleep(800);
        }
        return snapshot(...args);
      };
      try {
        await ws().onExternalChange('change', abs);
      } finally {
        ws().snapshot = snapshot;
      }
      await ws().persistChains.get(name);
      live.text.insert(live.text.toString().indexOf('zeile 9\n') + 'zeile 9'.length, ' getippt3');
      await waitFor(() => {
        const d = fs.readFileSync(abs, 'utf8');
        return d.includes('getippt3') && live.text.toString() === d;
      }, 8000, 'everything on disk and in the editor');
      await sleep(500);
      await ws().persistChains.get(name);
      const final = fs.readFileSync(abs, 'utf8');
      for (const t of ['getippt1', 'getippt2', 'getippt3', 'ZEILE 20 extern']) expect(final.split(t).length - 1, t).toBe(1);
      const external = server.services.db.all<{ content: string }>("SELECT content FROM file_versions WHERE file_id = ? AND author = 'Externe Änderung'", id);
      // One external change – one version: the external text, without anything typed after it.
      expect(external.map((x) => [x.content.includes('ZEILE 20 extern'), x.content.includes('getippt2'), x.content.includes('getippt3')])).toEqual([[true, false, false]]);
    } finally {
      live.destroy();
    }
  });
});
