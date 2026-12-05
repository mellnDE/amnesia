import { afterAll, beforeAll, expect, it } from 'vitest';
import { fileDocName } from '@vault/shared';
import { Client, connect, setupAdmin, startServer, waitFor, type TestServer } from './helpers.js';

let server: TestServer;
let admin: Client;
let vaultId: string;

beforeAll(async () => {
  server = await startServer();
  admin = await setupAdmin(server);
  vaultId = (await admin.post('/vaults', { name: 'Race' })).body.vault.id;
});
afterAll(() => server.close());

/*
 * Regression (found by stress-running pack5): a delayed watcher event of an older write read the old
 * file content while a newer change was being stored (lastWritten already pointed to the new hash), took
 * the old content for an external edit and merged it back – the newer change was lost.
 */
it('a stale watcher event does not undo a newer change', async () => {
  await admin.put(`/vaults/${vaultId}/content?path=a.md`, { content: 'alt' });
  const id = (await admin.get(`/vaults/${vaultId}/tree`)).body.entries.find((e: any) => e.path === 'a.md').id;
  const live = await connect(server, admin.token!, fileDocName(vaultId, id));
  await admin.put(`/vaults/${vaultId}/content?path=a.md`, { content: 'neu' });
  await waitFor(() => live.text.toString() === 'neu', 5000, 'live update');

  const ws = server.services.workspace as any;
  const fsx = server.services.fsx as any;
  const realRead = fsx.readText.bind(fsx);
  let stale = true;
  // The watcher's first read still sees the old content (the event belongs to the older write).
  fsx.readText = async (v: string, p: string) => (p === 'a.md' && stale ? ((stale = false), 'alt') : realRead(v, p));
  try {
    const [, abs] = fsx.resolve(vaultId, 'a.md');
    await ws.onExternalChange('change', abs);
  } finally {
    fsx.readText = realRead;
  }
  await new Promise((r) => setTimeout(r, 300));
  expect(live.text.toString()).toBe('neu');
  expect((await admin.get(`/vaults/${vaultId}/content?path=a.md`)).body.content).toBe('neu');
  live.destroy();
});

it('a real external edit is still merged', async () => {
  const id = (await admin.get(`/vaults/${vaultId}/tree`)).body.entries.find((e: any) => e.path === 'a.md').id;
  const live = await connect(server, admin.token!, fileDocName(vaultId, id));
  const fsx = server.services.fsx as any;
  const [, abs] = fsx.resolve(vaultId, 'a.md');
  (await import('node:fs')).writeFileSync(abs, 'extern');
  await (server.services.workspace as any).onExternalChange('change', abs);
  await waitFor(() => live.text.toString() === 'extern', 5000, 'external merge');
  live.destroy();
});
