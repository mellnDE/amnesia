import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';
import { searchVaultFilter } from '../src/routes/overview.js';

/** 2.34 (Runde 4): the search of a space only looks in its vaults – the filter narrows, never widens. */

let server: TestServer;
let admin: Client;
let alice: Client;
let own: string;
let other: string;
let foreign: string;

const put = (c: Client, id: string, path: string, content: string) => c.put(`/vaults/${id}/content?path=${encodeURIComponent(path)}`, { content });

beforeAll(async () => {
  server = await startServer();
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice', { capabilities: ['vault.create'] });
  own = (await alice.post('/vaults', { name: 'Eigen' })).body.vault.id;
  other = (await alice.post('/vaults', { name: 'Anderer' })).body.vault.id;
  foreign = (await admin.post('/vaults', { name: 'Fremd' })).body.vault.id;
  await put(alice, own, 'A.md', 'Kompost im eigenen Vault');
  await put(alice, other, 'B.md', 'Kompost im anderen Vault');
  await put(admin, foreign, 'C.md', 'Kompost im fremden Vault');
}, 60_000);
afterAll(() => server.close());

const names = (r: { body: { results: { vault: { name: string } }[] } }) => r.body.results.map((x) => x.vault.name).sort();

describe('GET /vaults/search?vaults=', () => {
  it('without the filter: every readable vault', async () => {
    expect(names(await alice.get('/vaults/search?q=Kompost'))).toEqual(['Anderer', 'Eigen']);
  });

  it('with the filter: only those, a foreign id stays invisible', async () => {
    expect(names(await alice.get(`/vaults/search?q=Kompost&vaults=${own}`))).toEqual(['Eigen']);
    // A vault of someone else is not reached by naming it.
    expect(names(await alice.get(`/vaults/search?q=Kompost&vaults=${own},${foreign}`))).toEqual(['Eigen']);
    const r = await alice.get(`/vaults/search?q=Kompost&vaults=${foreign}`);
    expect(r.status).toBe(200);
    expect(r.body.results).toEqual([]);
  });

  it('repeated parameter, garbage and an empty list do not fail', async () => {
    expect(names(await alice.get(`/vaults/search?q=Kompost&vaults=${own}&vaults=${other}`))).toEqual(['Anderer', 'Eigen']);
    expect((await alice.get(`/vaults/search?q=Kompost&vaults=${encodeURIComponent('../x,<script>')}`)).body.results).toEqual([]);
    expect((await alice.get('/vaults/search?q=Kompost&vaults=')).body.results).toEqual([]);
  });

  it('the parser keeps at most 100 well-formed ids', () => {
    expect(searchVaultFilter(undefined)).toBeNull();
    expect([...searchVaultFilter(['a,b', 'c', 7])!]).toEqual(['a', 'b', 'c']);
    expect(searchVaultFilter(Array.from({ length: 150 }, (_, i) => `v${i}`).join(','))!.size).toBe(100);
  });
});
