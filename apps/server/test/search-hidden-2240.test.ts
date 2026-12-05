import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Client, setupAdmin, startServer, waitFor, type TestServer } from './helpers.js';

/**
 * Q1-09 (Prüfung Runde 2, Performance): with a read-locked note in a vault, its search ranked every matching note of the
 * whole server (all rowids into JS) and filtered afterwards. Now the vault's own ranking with room for the locked
 * notes – the same visible results (S-29: better ranked locked notes take no places of visible ones).
 */
describe('search in a vault with read-locked notes (Q1-09)', () => {
  let srv: TestServer;
  let admin: Client;
  let small = '';
  let big = '';

  beforeAll(async () => {
    srv = await startServer();
    admin = await setupAdmin(srv);
    big = (await admin.post('/vaults', { name: 'Gross' })).body.vault.id;
    small = (await admin.post('/vaults', { name: 'Klein' })).body.vault.id;
    // Elsewhere on the server: many notes that match as well.
    for (let i = 0; i < 150; i++) await admin.post(`/vaults/${big}/files`, { path: `G${i}.md`, type: 'file', content: `apfel apfel apfel ${i}` });
    // In the small vault: 60 locked notes that rank better than the 10 visible ones (more hits, shorter).
    await admin.post(`/vaults/${small}/files`, { path: 'Tresor/.keep.md', type: 'file', content: 'x' });
    for (let i = 0; i < 60; i++) await admin.post(`/vaults/${small}/files`, { path: `Tresor/T${i}.md`, type: 'file', content: `apfel apfel apfel apfel ${i}` });
    for (let i = 0; i < 10; i++) await admin.post(`/vaults/${small}/files`, { path: `Offen${i}.md`, type: 'file', content: `Ein langer Text über den Garten, die Beete und einen apfel ${i} am Rand.` });
    expect((await admin.post(`/vaults/${small}/protections`, { path: 'Tresor', password: 'pw-12345', lockRead: true })).status).toBe(200);
    await waitFor(async () => ((await admin.get(`/vaults/${small}/search?q=garten`)).body.hits?.length ?? 0) === 10, 10_000, 'index');
  }, 60_000);
  afterAll(() => srv?.close());

  it('finds every visible note, never a locked one, and no note of another vault', async () => {
    const hits = (await admin.get(`/vaults/${small}/search?q=apfel`)).body.hits as { path: string }[];
    expect(hits.map((h) => h.path).sort()).toEqual(Array.from({ length: 10 }, (_, i) => `Offen${i}.md`).sort());
    // A prefix of one letter as well.
    const a = (await admin.get(`/vaults/${small}/search?q=a`)).body.hits as { path: string }[];
    expect(a.length).toBe(10);
    expect(a.every((h) => h.path.startsWith('Offen'))).toBe(true);
  });

  it('ranks within the vault only (no query over every vault of the server)', async () => {
    const db = srv.services.db;
    const all = vi.spyOn(db, 'all');
    await admin.get(`/vaults/${small}/search?q=apfel`);
    const sqls = all.mock.calls.map((c) => String(c[0]));
    all.mockRestore();
    expect(sqls.some((q) => /FROM note_fts WHERE note_fts MATCH/.test(q))).toBe(false);
    expect(sqls.some((q) => /FROM note_fts WHERE vault_id = \? AND note_fts MATCH/.test(q))).toBe(true);
  });

  it('path operators still go the scoped way and keep locked notes out', async () => {
    const hits = (await admin.get(`/vaults/${small}/search?q=${encodeURIComponent('path:Tresor apfel')}`)).body.hits as { path: string }[];
    expect(hits).toEqual([]);
    const open = (await admin.get(`/vaults/${small}/search?q=${encodeURIComponent('path:Offen apfel')}`)).body.hits as { path: string }[];
    expect(open.length).toBe(10);
  });
});
