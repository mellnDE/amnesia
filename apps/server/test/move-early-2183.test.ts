import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { setupAdmin, startServer, waitFor, type Client, type TestServer } from './helpers.js';

/*
 * 2.18.3, Q-201: renaming a note before the vault's tree and index were loaded (or while its first build still
 * indexed the notes in batches) left the links to it in other notes unchanged – the move read the links of the
 * notes indexed so far. A move now waits until the index is complete.
 */

let server: TestServer;
afterEach(() => server?.close());

async function setup(files: Record<string, string>): Promise<{ admin: Client; vaultId: string; disk: (p: string) => string }> {
  server = await startServer({ watchFiles: false });
  const admin = await setupAdmin(server);
  const vaultId = (await admin.post('/vaults', { name: 'Früh' })).body.vault.id;
  const disk = (p: string) => path.join(server.dataDir, 'vaults', vaultId, p);
  for (const [p, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(disk(p)), { recursive: true });
    fs.writeFileSync(disk(p), c);
  }
  return { admin, vaultId, disk };
}

describe('Q-201: links follow a rename right after a restart', () => {
  it('rename before the tree was ever loaded', { timeout: 60_000 }, async () => {
    const { admin, vaultId, disk } = await setup({ 'Ziel.md': 'Ziel', 'Q.md': 'body [[Ziel]]' });
    const r = await admin.patch(`/vaults/${vaultId}/files`, { from: 'Ziel.md', to: 'Neu.md' });
    expect(r.status).toBe(200);
    expect(fs.readFileSync(disk('Q.md'), 'utf8')).toBe('body [[Neu]]');
  });

  it('rename while the first build still indexes the notes', { timeout: 120_000 }, async () => {
    const files: Record<string, string> = { 'Ziel.md': 'Ziel' };
    for (let i = 0; i < 1500; i++) files[`Q/Q ${i}.md`] = `Notiz ${i} verweist auf [[Ziel]].\n`;
    const { admin, vaultId, disk } = await setup(files);
    const ix = server.services.indexer;
    const index = ix.index.bind(ix);
    let indexed = 0;
    ix.index = (...a: Parameters<typeof index>) => (indexed++, index(...a));
    const tree = admin.get(`/vaults/${vaultId}/tree`);
    // The first batch is in the index, the rest not yet.
    await waitFor(() => indexed > 0, 60_000, 'first batch');
    expect(indexed).toBeLessThan(1500);
    const r = await admin.patch(`/vaults/${vaultId}/files`, { from: 'Ziel.md', to: 'Neu.md' });
    expect(r.status).toBe(200);
    await tree;
    ix.index = index;
    const stale = Object.keys(files).filter((p) => p !== 'Ziel.md' && !fs.readFileSync(disk(p), 'utf8').includes('[[Neu]]'));
    expect(stale).toEqual([]);
  });
});
