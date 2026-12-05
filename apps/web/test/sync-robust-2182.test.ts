/// <reference types="node" />
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import net from 'node:net';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import * as Y from 'yjs';
import { Client, createUser, setupAdmin, startServer, waitFor, type TestServer } from '../../server/test/helpers';

const conn = vi.hoisted(() => ({ api: { baseUrl: '', syncUrl: '', syncToken: '' } }));
vi.mock('../src/lib/connection', () => conn);
// Stand-in for the offline cache (no IndexedDB in node): keeps the updates per database name (like IndexedDB across
// handles), records the names and the marks set in them.
const idb = vi.hoisted(() => ({ names: [] as string[], marks: new Map<string, unknown>(), updates: new Map<string, Uint8Array[]>() }));
vi.mock('y-indexeddb', async () => {
  const Yjs = await import('yjs');
  return { IndexeddbPersistence: class {
    whenSynced: Promise<unknown>;
    constructor(
      readonly name: string,
      doc: InstanceType<typeof Yjs.Doc>,
    ) {
      idb.names.push(name);
      const stored = idb.updates.get(name) ?? [];
      idb.updates.set(name, stored);
      for (const u of stored) Yjs.applyUpdate(doc, u, this);
      doc.on('update', (u: Uint8Array, origin: unknown) => {
        if (origin !== this) stored.push(u);
      });
      this.whenSynced = Promise.resolve(this);
    }
    async get(key: string) {
      return idb.marks.get(`${this.name}|${key}`);
    }
    async set(key: string, value: unknown) {
      idb.marks.set(`${this.name}|${key}`, value);
    }
    async clearData() {
      idb.updates.delete(this.name);
    }
    async destroy() {}
  } };
});

import { VaultSync, flushUnsynced, syncToken, unsyncedNotes } from '../src/lib/sync';

/** A TCP proxy in front of the server: "offline" drops all connections; the target can change (server restart). */
function proxy(target: () => number) {
  const open = new Set<net.Socket>();
  const state = { offline: false };
  const server = net.createServer((client) => {
    if (state.offline) return void client.destroy();
    const up = net.connect(target(), '127.0.0.1');
    open.add(client);
    open.add(up);
    client.pipe(up).pipe(client);
    const end = () => {
      client.destroy();
      up.destroy();
      open.delete(client);
      open.delete(up);
    };
    client.on('error', end).on('close', end);
    up.on('error', end).on('close', end);
  });
  return {
    state,
    listen: () => new Promise<number>((r) => server.listen(0, '127.0.0.1', () => r((server.address() as net.AddressInfo).port))),
    cut() {
      state.offline = true;
      for (const s of open) s.destroy();
      open.clear();
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

const portOf = (s: TestServer) => Number(new URL(s.url).port);

/**
 * Q-68, Q-66, Q-71 d, Q-65 (2.18.2) against a real server behind a proxy: offline, changes elsewhere, server restart.
 */
describe('realtime sync across reconnects and restarts', () => {
  let server: TestServer;
  let owner: Client;
  let other: Client;
  let vaultId: string;
  let p: ReturnType<typeof proxy>;
  const tree = async () => (await owner.get(`/vaults/${vaultId}/tree`)).body.entries as { path: string; id?: string }[];

  beforeAll(async () => {
    const m = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      removeItem: (k: string) => void m.delete(k),
      key: (i: number) => [...m.keys()][i] ?? null,
      get length() {
        return m.size;
      },
    });
    server = await startServer();
    const admin = await setupAdmin(server);
    owner = await createUser(admin, server, 'owner');
    other = await createUser(admin, server, 'other');
    vaultId = (await owner.post('/vaults', { name: 'Neustart' })).body.vault.id;
    for (const [path, content] of [
      ['Weg.md', 'w'],
      ['Alt.md', 'a'],
      ['Bleibt.md', 'b'],
    ])
      await owner.post(`/vaults/${vaultId}/files`, { path, type: 'file', content });
    p = proxy(() => portOf(server));
    const port = await p.listen();
    conn.api.baseUrl = `http://127.0.0.1:${port}`;
    conn.api.syncUrl = `ws://127.0.0.1:${port}/sync`;
    conn.api.syncToken = owner.token!;
  });
  afterAll(async () => {
    await p.close();
    await server.close();
  });

  it('after a restart the tree has no ghosts of entries deleted or renamed meanwhile (Q-68); uncached notes are read-only offline (Q-71 d)', async () => {
    const sync = new VaultSync(vaultId, { id: 'anna', displayName: 'Anna', avatarVersion: 0 } as never);
    await waitFor(() => sync.treeSynced && sync.entries.has('Weg.md'), 5000, 'tree');
    const bleibt = (await tree()).find((e) => e.path === 'Bleibt.md')!.id!;

    // Offline; meanwhile (another device) one note is deleted, one renamed – then the server restarts.
    p.cut();
    await waitFor(() => sync.status !== 'connected', 5000, 'offline');
    await owner.del(`/vaults/${vaultId}/files?path=Weg.md`);
    await owner.patch(`/vaults/${vaultId}/files`, { from: 'Alt.md', to: 'Neu.md' });
    const dataDir = server.dataDir;
    await server.stop();
    server = await startServer({ dataDir });
    for (const c of [owner, other]) (c as unknown as { base: string }).base = server.url;

    // A note never opened here, opened offline: not available instead of empty and editable (Q-71 d).
    const h = sync.acquire(bleibt);
    await waitFor(() => h.cached !== null, 2000, 'cache read');
    expect(h.cached).toBe(false);
    expect(h.unavailable).toBe(true);
    expect(h.loaded).toBe(false);
    // While offline the tree stays as it was (no empty tree in between).
    expect(sync.entries.has('Bleibt.md')).toBe(true);

    p.state.offline = false;
    await waitFor(() => sync.status === 'connected' && sync.entries.has('Neu.md'), 25_000, 'reconnected with the new tree');
    expect([...sync.entries.keys()].sort()).toEqual(['Bleibt.md', 'Neu.md']);
    await waitFor(() => h.synced, 5000, 'note synced');
    expect(h.unavailable).toBe(false);
    expect(h.text.toString()).toBe('b');
    // Offline copies are per user (Q-66); a synced copy is marked as loaded (next time available offline).
    const name = idb.names.find((n) => n.endsWith(`${vaultId}/${bleibt}`))!;
    expect(name).toBe(`vault:${conn.api.baseUrl}|anna|${vaultId}/${bleibt}`);
    await waitFor(() => idb.marks.get(`${name}|vault.loaded`) === 1, 2000, 'marked');
    sync.release(bleibt);
    sync.destroy();
  }, 40_000);

  it('presence still works with an own address per tree provider, also after a renewed tree', async () => {
    const a = new VaultSync(vaultId, { id: 'anna', displayName: 'Anna', avatarVersion: 0 } as never);
    const b = new VaultSync(vaultId, { id: 'bert', displayName: 'Bert', avatarVersion: 0 } as never);
    await waitFor(() => a.treeSynced && b.treeSynced, 10_000, 'trees');
    // (The server sets the identity from the session – both are the owner here; the file tells them apart.)
    a.setActiveFile('Bleibt.md');
    await waitFor(() => b.presence().some((u) => u.file === 'Bleibt.md'), 5000, 'presence');
    // A drops out and comes back: renewed provider, presence again (with the file still set).
    p.cut();
    await waitFor(() => a.status !== 'connected' && b.status !== 'connected', 5000, 'offline');
    p.state.offline = false;
    await waitFor(() => a.status === 'connected' && b.status === 'connected', 25_000, 'back');
    await waitFor(() => b.presence().some((u) => u.file === 'Bleibt.md'), 5000, 'presence again');
    await waitFor(() => b.presence().length === 2, 5000, 'old state gone');
    expect(b.presence().filter((u) => u.file === 'Bleibt.md')).toHaveLength(1);
    a.destroy();
    b.destroy();
  }, 40_000);

  it('with the session cookie the window names its user: another account signed in meanwhile is refused (Q-66)', async () => {
    expect(syncToken('anna')).toBe(owner.token);
    const ownerId = (await owner.get('/auth/me')).body.user.id as string;
    // The other account may open the vault too: only the user check refuses.
    const put = await owner.put(`/vaults/${vaultId}/members/${(await other.get('/auth/me')).body.user.id}`, { role: 'editor' });
    expect(put.status).toBe(200);
    /** A realtime connection that sends `cookie` as the session cookie (like the browser) and `token`. */
    const open = (cookie: string, token: string) =>
      new Promise<string | null>((resolve) => {
        class CookieSocket extends WebSocket {
          constructor(url: string | URL) {
            super(url, { headers: { cookie: `vault_session=${cookie}` } } as never);
          }
        }
        const socket = new HocuspocusProviderWebsocket({ url: server.wsUrl, WebSocketPolyfill: CookieSocket });
        const provider = new HocuspocusProvider({
          websocketProvider: socket,
          name: `${vaultId}/__tree`,
          document: new Y.Doc(),
          token,
          onSynced: () => done(null),
          onAuthenticationFailed: ({ reason }) => done(reason),
        });
        const done = (r: string | null) => {
          provider.destroy();
          socket.destroy();
          resolve(r);
        };
        provider.attach();
      });
    // The cookie of the owner, the window expects the owner: fine. The cookie of another account: refused.
    expect(await open(owner.token!, `cookie:${ownerId}`)).toBeNull();
    expect(await open(other.token!, `cookie:${ownerId}`)).not.toBeNull();
    // Plain "cookie" as before (other clients).
    expect(await open(owner.token!, 'cookie')).toBeNull();
    expect(await open(other.token!, 'cookie')).toBeNull();
  });

  it('signed in again, offline edits go out without opening the note (Q-66)', async () => {
    const user = { id: 'anna', displayName: 'Anna', avatarVersion: 0 } as never;
    await owner.post(`/vaults/${vaultId}/files`, { path: 'Flush.md', type: 'file', content: 'x' });
    const id = (await tree()).find((e) => e.path === 'Flush.md')!.id!;
    const sync = new VaultSync(vaultId, user);
    const h = sync.acquire(id);
    await waitFor(() => h.synced, 10_000, 'synced');
    p.cut();
    await waitFor(() => sync.status !== 'connected', 5000, 'offline');
    h.text.insert(0, 'OFFLINE ');
    expect(unsyncedNotes('anna')).toBe(1);
    // The session ends (the workspace goes away) before the edit reached the server.
    sync.destroy();
    p.state.offline = false;
    expect(await flushUnsynced(user, 25_000)).toBe(0);
    expect((await owner.get(`/vaults/${vaultId}/content?path=Flush.md`)).body.content).toBe('OFFLINE x');
  }, 40_000);

  it('a save error of the server is shown until the next good store (Q-65)', async () => {
    const sync = new VaultSync(vaultId, { id: 'anna', displayName: 'Anna', avatarVersion: 0 } as never);
    await waitFor(() => sync.treeSynced && sync.entries.has('Bleibt.md'), 10_000, 'tree');
    const id = (await tree()).find((e) => e.path === 'Bleibt.md')!.id!;
    const h = sync.acquire(id);
    await waitFor(() => h.synced, 5000, 'synced');
    const ws = server.services.workspace as unknown as { storeResult(name: string, e: unknown): void };
    ws.storeResult(`${vaultId}/${id}`, new Error('ENAMETOOLONG'));
    await waitFor(() => h.saveError !== null, 3000, 'save error');
    expect(h.saveError).toContain('Speichern fehlgeschlagen');
    expect(sync.saveError()).toBe(h.saveError);
    ws.storeResult(`${vaultId}/${id}`, null);
    await waitFor(() => h.saveError === null, 3000, 'save ok');
    expect(sync.saveError()).toBeNull();
    // A note the server refuses (here: gone) is not editable either, even while connected.
    const gone = sync.acquire('nichtda');
    await waitFor(() => gone.error !== null, 5000, 'refused');
    expect(gone.unavailable).toBe(true);
    sync.release('nichtda');
    sync.release(id);
    sync.destroy();
  });
});
