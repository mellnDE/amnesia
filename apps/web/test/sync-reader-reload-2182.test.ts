/// <reference types="node" />
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { Client, createUser, setupAdmin, startServer, waitFor, sleep, type TestServer } from '../../server/test/helpers';

const conn = vi.hoisted(() => ({ api: { baseUrl: '', syncToken: '' } }));
vi.mock('../src/lib/connection', () => conn);
// The offline cache like y-indexeddb: kept per name, loaded *asynchronously* into the document (after the provider is
// there – the real one reads IndexedDB), applied with the persistence as origin.
const idb = vi.hoisted(() => ({ updates: new Map<string, Uint8Array[]>(), delay: 0, fail: false }));
vi.mock('y-indexeddb', async () => {
  const Yjs = await import('yjs');
  return {
    IndexeddbPersistence: class {
      whenSynced: Promise<unknown>;
      _db: Promise<unknown>;
      constructor(
        readonly name: string,
        doc: InstanceType<typeof Yjs.Doc>,
      ) {
        if (idb.fail) {
          // Like y-indexeddb when IndexedDB does not open: the open promise rejects, whenSynced never settles.
          this._db = Promise.reject(new Error('IndexedDB nicht verfügbar'));
          this._db.catch(() => {});
          this.whenSynced = new Promise(() => {});
          return;
        }
        this._db = Promise.resolve({});
        const stored = idb.updates.get(name) ?? [];
        idb.updates.set(name, stored);
        this.whenSynced = new Promise((r) =>
          setTimeout(() => {
            Yjs.transact(doc, () => stored.forEach((u) => Yjs.applyUpdate(doc, u)), this, false);
            doc.on('update', (u: Uint8Array, origin: unknown) => origin !== this && stored.push(u));
            r(this);
          }, idb.delay),
        );
      }
      async get() {
        return 1;
      }
      async set() {}
      async clearData() {
        idb.updates.delete(this.name);
      }
      async destroy() {}
    },
  };
});

import * as Y from 'yjs';
import { DocHandle, cacheName, unsyncedNotes, type VaultSync } from '../src/lib/sync';

/**
 * Q-155 (2.18.2): a reader reloads a note it had open before. The offline copy loads after the connection was made;
 * the provider sends that load as an update, and a read-only connection refuses every update – even one the server
 * has. The reader got "Änderungen ohne Schreibrecht wurden verworfen" without typing, and the note stood still.
 */
describe('a reader reloading a note with an offline copy (Q-155)', () => {
  let server: TestServer;
  let owner: Client;
  let reader: Client;
  let vaultId: string;
  let readerId: string;
  const sockets: HocuspocusProviderWebsocket[] = [];

  beforeAll(async () => {
    const m = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) });
    server = await startServer();
    const admin = await setupAdmin(server);
    owner = await createUser(admin, server, 'owner');
    reader = await createUser(admin, server, 'reader');
    readerId = (await reader.get('/auth/me')).body.user.id;
    vaultId = (await owner.post('/vaults', { name: 'Leser' })).body.vault.id;
    await owner.put(`/vaults/${vaultId}/members/${readerId}`, { role: 'viewer' });
    conn.api.baseUrl = server.url;
    conn.api.syncToken = reader.token!;
  });
  afterAll(async () => {
    for (const s of sockets) s.destroy();
    await server.close();
  });

  const fakeSync = () => {
    const socket = new HocuspocusProviderWebsocket({ url: server.wsUrl });
    sockets.push(socket);
    return { socket, vaultId, user: { id: readerId, displayName: 'Leser', avatarVersion: 0 }, status: 'connected', saveErrorChanged() {}, refused() {} } as unknown as VaultSync;
  };

  it('is not taken for a change of the reader, and changes of others keep coming', async () => {
    const path = 'Offen/Reload.md';
    await owner.post(`/vaults/${vaultId}/files`, { path, type: 'file', content: 'start\n' });
    const id = ((await owner.get(`/vaults/${vaultId}/tree`)).body.entries as { path: string; id?: string }[]).find((e) => e.path === path)!.id!;
    // First visit: the offline copy is filled.
    const first = new DocHandle(fakeSync(), id);
    await waitFor(() => first.synced && first.readOnly, 5000, 'first sync');
    await sleep(100);
    first.destroy();
    // Reload: the copy loads while the connection is being made.
    const again = new DocHandle(fakeSync(), id);
    await waitFor(() => again.synced, 5000, 'sync after reload');
    await sleep(300);
    expect(again.error).toBeNull();
    expect(again.discarded).toBe(false);
    await owner.put(`/vaults/${vaultId}/content?path=${encodeURIComponent(path)}`, { content: 'runde 1\n' });
    await waitFor(() => again.text.toString() === 'runde 1\n', 5000, 'change of the owner arrives');
    expect(again.error).toBeNull();
    again.destroy();
  });

  it('a copy read only after the wait (slow IndexedDB) changes nothing either', async () => {
    const path = 'Offen/Langsam.md';
    await owner.post(`/vaults/${vaultId}/files`, { path, type: 'file', content: 'start\n' });
    const id = ((await owner.get(`/vaults/${vaultId}/tree`)).body.entries as { path: string; id?: string }[]).find((e) => e.path === path)!.id!;
    const first = new DocHandle(fakeSync(), id);
    await waitFor(() => first.synced, 5000, 'first sync');
    await sleep(100);
    first.destroy();
    idb.delay = 1_300;
    try {
      const again = new DocHandle(fakeSync(), id);
      await waitFor(() => again.synced, 5000, 'sync');
      await sleep(1_600); // the copy was read and sent as an update meanwhile
      expect(again.error).toBeNull();
      await owner.put(`/vaults/${vaultId}/content?path=${encodeURIComponent(path)}`, { content: 'runde 2\n' });
      await waitFor(() => again.text.toString() === 'runde 2\n', 5000, 'change arrives');
      again.destroy();
    } finally {
      idb.delay = 0;
    }
  });

  const formerWriter = async (path: string, delay: number) => {
    await owner.post(`/vaults/${vaultId}/files`, { path, type: 'file', content: 'start\n' });
    const id = ((await owner.get(`/vaults/${vaultId}/tree`)).body.entries as { path: string; id?: string }[]).find((e) => e.path === path)!.id!;
    await owner.put(`/vaults/${vaultId}/members/${readerId}`, { role: 'editor' });
    try {
      const w = new DocHandle(fakeSync(), id);
      await waitFor(() => w.synced && !w.readOnly, 5000, 'writer sync');
      await sleep(100);
      w.destroy();
      // Offline edits in the copy, on the list of unsynced notes (made while the server was not reachable).
      const name = cacheName(readerId, `${vaultId}/${id}`);
      const doc = new Y.Doc();
      for (const u of idb.updates.get(name)!) Y.applyUpdate(doc, u);
      const before = Y.encodeStateVector(doc);
      doc.getText('content').insert(0, 'OFFLINE ');
      idb.updates.get(name)!.push(Y.encodeStateAsUpdate(doc, before));
      localStorage.setItem(`vault.unsynced:${server.url}@${readerId}`, JSON.stringify([`${vaultId}/${id}`]));
      // Meanwhile only a reader; the copy loads after the server answered the handshake.
      await owner.put(`/vaults/${vaultId}/members/${readerId}`, { role: 'viewer' });
      idb.delay = delay;
      const r = new DocHandle(fakeSync(), id);
      await waitFor(() => r.discarded, 5000, 'offline edits dropped');
      r.destroy();
      idb.delay = 0;
      // Writer again: nothing of it reaches the server.
      await owner.put(`/vaults/${vaultId}/members/${readerId}`, { role: 'editor' });
      const back = new DocHandle(fakeSync(), id);
      await waitFor(() => back.synced && !back.readOnly, 5000, 'writer again');
      await sleep(500);
      expect((await owner.get(`/vaults/${vaultId}/content?path=${encodeURIComponent(path)}`)).body.content).toBe('start\n');
      back.destroy();
    } finally {
      idb.delay = 0;
      await owner.put(`/vaults/${vaultId}/members/${readerId}`, { role: 'viewer' });
    }
  };

  it('M-1: offline edits of a former writer are dropped even though the copy loads after the handshake', async () => {
    await formerWriter('Offen/Offline.md', 300);
  });

  it('K-2: … also when the copy is slower than the wait (sent as an update after the handshake)', async () => {
    await formerWriter('Offen/Offline-langsam.md', 1_300);
  });

  it('K-1: IndexedDB does not open: connected at once, and the list of unsynced notes is cleared once confirmed', async () => {
    const path = 'Offen/Ohne-Kopie.md';
    await owner.post(`/vaults/${vaultId}/files`, { path, type: 'file', content: 'start\n' });
    const id = ((await owner.get(`/vaults/${vaultId}/tree`)).body.entries as { path: string; id?: string }[]).find((e) => e.path === path)!.id!;
    await owner.put(`/vaults/${vaultId}/members/${readerId}`, { role: 'editor' });
    idb.fail = true;
    try {
      // Listed earlier (its copy is gone with the storage).
      localStorage.setItem(`vault.unsynced:${server.url}@${readerId}`, JSON.stringify([`${vaultId}/${id}`]));
      const started = Date.now();
      const w = new DocHandle(fakeSync(), id);
      await waitFor(() => w.synced, 5000, 'sync without a copy');
      expect(Date.now() - started).toBeLessThan(900);
      expect(w.cached).toBe(false);
      await waitFor(() => unsyncedNotes(readerId) === 0, 3000, 'list cleared');
      w.destroy();
      // A reader without a copy: no error either.
      await owner.put(`/vaults/${vaultId}/members/${readerId}`, { role: 'viewer' });
      const r = new DocHandle(fakeSync(), id);
      await waitFor(() => r.synced && r.readOnly, 5000, 'reader sync');
      await sleep(200);
      expect(r.error).toBeNull();
      r.destroy();
    } finally {
      idb.fail = false;
      await owner.put(`/vaults/${vaultId}/members/${readerId}`, { role: 'viewer' });
    }
  });

  it('a change the reader really made is still dropped (Q-12)', async () => {
    const path = 'Offen/Getippt.md';
    await owner.post(`/vaults/${vaultId}/files`, { path, type: 'file', content: 'start\n' });
    const id = ((await owner.get(`/vaults/${vaultId}/tree`)).body.entries as { path: string; id?: string }[]).find((e) => e.path === path)!.id!;
    const h = new DocHandle(fakeSync(), id);
    // Typed before the server said "read-only".
    h.text.insert(0, 'x');
    await waitFor(() => h.discarded, 5000, 'discarded');
    expect(h.error).not.toBeNull();
    h.destroy();
  });
});
