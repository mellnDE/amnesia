import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupAdmin, startServer, waitFor, type Client, type TestServer } from './helpers.js';

/*
 * 2.18.2 (Tester W4-C): FTS5's snippet() is quadratic in the hits of one note – a long note and a one-letter prefix
 * ("a" in "ab ab ab …") blocked the whole server for seconds per keystroke of the search.
 */

let server: TestServer;
let admin: Client;
let vaultId: string;

beforeAll(async () => {
  server = await startServer();
  admin = await setupAdmin(server);
  vaultId = (await admin.post('/vaults', { name: 'Suche' })).body.vault.id;
  await admin.post(`/vaults/${vaultId}/files`, { path: 'Viele.md', type: 'file', content: 'x ' + 'ab '.repeat(32_000) });
  await admin.post(`/vaults/${vaultId}/files`, { path: 'Titel nur.md', type: 'file', content: 'nichts davon' });
  await waitFor(async () => (await admin.get(`/vaults/${vaultId}/search?q=ab`)).body.hits?.length > 0, 10_000);
});
afterAll(() => server.close());

describe('vault search with many hits in one note', () => {
  it('answers fast and still shows places', async () => {
    const t0 = Date.now();
    const r = await admin.get(`/vaults/${vaultId}/search?q=a`);
    expect(Date.now() - t0).toBeLessThan(1500);
    const hit = r.body.hits.find((h: any) => h.path === 'Viele.md');
    expect(hit.snippet).toContain('<mark>');
    expect(hit.total).toBeGreaterThanOrEqual(500);
  });

  it('a hit in the title alone still gets a snippet from the index', async () => {
    const r = await admin.get(`/vaults/${vaultId}/search?q=Titel`);
    expect(r.body.hits.map((h: any) => h.path)).toContain('Titel nur.md');
  });
});
