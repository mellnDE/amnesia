import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { Client, createUser, setupAdmin, startServer, waitFor, sleep, type TestServer } from '../../server/test/helpers';

const conn = vi.hoisted(() => ({ api: { baseUrl: '', syncToken: '' } }));
vi.mock('../src/lib/connection', () => conn);
// Stand-in for the offline cache (no IndexedDB in node): records whether it was deleted.
const idb = vi.hoisted(() => ({ cleared: 0 }));
vi.mock('y-indexeddb', () => ({
  IndexeddbPersistence: class {
    async clearData() {
      idb.cleared++;
    }
    async destroy() {}
  },
}));

import { DocHandle, isRefusedSync, unsyncedNotes, type VaultSync } from '../src/lib/sync';

/**
 * Q-12 (2.18.2): a change made while the note is read-only (write protection, reader) is refused by the server.
 * It must not stay in the client document (and its offline cache) and reach the server once the note is unlocked.
 */
describe('refused local changes of a read-only note (Q-12)', () => {
  let server: TestServer;
  let owner: Client;
  let vaultId: string;
  let protectionId: string;
  const sockets: HocuspocusProviderWebsocket[] = [];

  beforeAll(async () => {
    const m = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) });
    server = await startServer();
    const admin = await setupAdmin(server);
    owner = await createUser(admin, server, 'owner');
    vaultId = (await owner.post('/vaults', { name: 'Schreibschutz' })).body.vault.id;
    conn.api.baseUrl = server.url;
    conn.api.syncToken = owner.token!;
  });
  afterAll(async () => {
    for (const s of sockets) s.destroy();
    await server.close();
  });

  const fakeSync = () => {
    const socket = new HocuspocusProviderWebsocket({ url: server.wsUrl });
    sockets.push(socket);
    return { socket, vaultId, user: { id: 'u', displayName: 'Owner', avatarVersion: 0 } } as unknown as VaultSync;
  };
  /** A new write-protected note; returns its file id. */
  const note = async (path: string) => {
    await owner.post(`/vaults/${vaultId}/files`, { path, type: 'file', content: '- [ ] Aufgabe' });
    const r = await owner.post(`/vaults/${vaultId}/protections`, { path, password: 'pw-123456', lockRead: false });
    protectionId = r.body.protection.id;
    return ((await owner.get(`/vaults/${vaultId}/tree`)).body.entries as { path: string; id?: string }[]).find((e) => e.path === path)!.id!;
  };
  const content = async (path: string) => (await owner.get(`/vaults/${vaultId}/content?path=${encodeURIComponent(path)}`)).body.content as string;
  const unprotect = async () => {
    await owner.post(`/vaults/${vaultId}/protections/${protectionId}/unlock`, { password: 'pw-123456' });
  };

  it('recognizes the refusal message of the server', () => {
    // [name "d"] [type 8 = sync status] [0 = not applied]
    expect(isRefusedSync(new Uint8Array([1, 100, 8, 0]))).toBe(true);
    expect(isRefusedSync(new Uint8Array([1, 100, 8, 1]))).toBe(false);
    expect(isRefusedSync(new Uint8Array([1, 100, 0, 0]))).toBe(false);
    expect(isRefusedSync(new Uint8Array([]))).toBe(false);
  });

  it('a change while read-only is dropped and not written after unlocking', async () => {
    const h = new DocHandle(fakeSync(), await note('Liste.md'));
    await waitFor(() => h.synced && h.readOnly, 5000, 'read-only sync');
    // E.g. a task box ticked in live preview, a tag set in the side panel: the Y.Text changes locally.
    h.text.delete(3, 1);
    h.text.insert(3, 'x');
    await waitFor(() => h.error !== null, 3000, 'discarded');
    expect(h.readOnly).toBe(true);
    expect(idb.cleared).toBe(1);
    await unprotect();
    await sleep(800);
    expect(await content('Liste.md')).toBe('- [ ] Aufgabe');
    h.destroy();
  });

  it('a change made before the read-only scope was known (or from the offline cache) is dropped after the refusal', async () => {
    const h = new DocHandle(fakeSync(), await note('Zwei.md'));
    // Before authentication readOnly is still false: the server refuses the update.
    h.text.insert(0, 'LOKAL ');
    await waitFor(() => h.error !== null, 5000, 'refused');
    expect(idb.cleared).toBe(2);
    await unprotect();
    await sleep(800);
    expect(await content('Zwei.md')).toBe('- [ ] Aufgabe');
    h.destroy();
  });

  it('lists notes with unconfirmed local changes until the server confirms them (logout asks)', async () => {
    await owner.post(`/vaults/${vaultId}/files`, { path: 'Liste2.md', type: 'file', content: 'a' });
    const id = ((await owner.get(`/vaults/${vaultId}/tree`)).body.entries as { path: string; id?: string }[]).find((e) => e.path === 'Liste2.md')!.id!;
    const h = new DocHandle(fakeSync(), id);
    // Made before the connection is up (like offline): listed at once.
    h.text.insert(0, 'z');
    expect(unsyncedNotes('u')).toBe(1);
    await waitFor(() => unsyncedNotes('u') === 0, 5000, 'confirmed');
    // Merged with the server text (order of concurrent inserts is up to the CRDT).
    expect([...(await content('Liste2.md'))].sort().join('')).toBe('az');
    h.destroy();
  });

  it('a discarded copy is discarded in the other tabs too', async () => {
    const id = await note('Drei.md');
    const h = new DocHandle(fakeSync(), id);
    await waitFor(() => h.synced && h.readOnly, 5000, 'read-only sync');
    const other = new BroadcastChannel('vault-sync');
    const told: unknown[] = [];
    other.onmessage = (e) => told.push(e.data);
    // Another tab refused a change of this note.
    other.postMessage({ discard: `${vaultId}/${id}` });
    await waitFor(() => h.discarded, 3000, 'discarded by another tab');
    expect(told).toEqual([]);
    // And this tab tells the others.
    const h2 = new DocHandle(fakeSync(), await note('Vier.md'));
    await waitFor(() => h2.synced && h2.readOnly, 5000, 'read-only sync');
    h2.text.insert(0, 'x');
    await waitFor(() => told.length === 1, 3000, 'told');
    expect(told[0]).toMatchObject({ discard: expect.stringContaining(vaultId) });
    other.close();
    h.destroy();
    h2.destroy();
  });

  it('changes of a writable note are saved as before (no false refusal)', async () => {
    await owner.post(`/vaults/${vaultId}/files`, { path: 'Frei.md', type: 'file', content: 'a' });
    const id = ((await owner.get(`/vaults/${vaultId}/tree`)).body.entries as { path: string; id?: string }[]).find((e) => e.path === 'Frei.md')!.id!;
    const h = new DocHandle(fakeSync(), id);
    await waitFor(() => h.synced && h.text.length === 1, 5000, 'sync');
    h.text.insert(1, 'b');
    await waitFor(async () => (await content('Frei.md')) === 'ab', 5000, 'saved');
    expect(h.error).toBeNull();
    expect(h.discarded).toBe(false);
    h.destroy();
  });
});
