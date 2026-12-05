/// <reference types="node" />
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import * as Y from 'yjs';
import { t } from '@vault/shared';

/** W4-S (2.18.2): copies of notes locked for reading, refused documents after unlocking, word count (S-66, Q-110, Q-111, Q-119). */

vi.mock('../src/lib/connection', () => ({ api: { baseUrl: 'https://nas', syncUrl: 'wss://nas/sync', syncToken: 'cookie' } }));
vi.mock('../src/lib/store', () => ({ toast: vi.fn() }));

// The offline cache: a database per name; `open` counts the open copies.
const idb = vi.hoisted(() => ({ open: new Map<string, number>(), names: [] as string[] }));
vi.mock('y-indexeddb', () => ({
  IndexeddbPersistence: class {
    whenSynced = Promise.resolve(this);
    constructor(readonly name: string) {
      idb.open.set(name, (idb.open.get(name) ?? 0) + 1);
      idb.names.push(name);
    }
    async get() {
      return undefined;
    }
    async set() {}
    async clearData() {
      await this.destroy();
    }
    async destroy() {
      idb.open.set(this.name, (idb.open.get(this.name) ?? 1) - 1);
    }
  },
}));

// Hocuspocus without a server: the test plays the server's answers through the provider's callbacks.
const hp = vi.hoisted(() => ({ providers: [] as any[] }));
vi.mock('@hocuspocus/provider', () => {
  class HocuspocusProviderWebsocket {
    status = 'connected';
    constructor(readonly opts: unknown) {}
    destroy() {}
  }
  class HocuspocusProvider {
    document: unknown;
    destroyed = false;
    sendToken = vi.fn(async () => {});
    startSync = vi.fn();
    awareness = { getLocalState: () => null, setLocalState() {}, getStates: () => new Map(), on() {} };
    constructor(readonly cfg: any) {
      this.document = cfg.document;
      hp.providers.push(this);
    }
    hasUnsyncedChanges = false;
    handlers = new Map<string, ((e: unknown) => void)[]>();
    attach() {}
    on(ev: string, fn: (e: unknown) => void) {
      this.handlers.set(ev, [...(this.handlers.get(ev) ?? []), fn]);
    }
    emit(ev: string, e: unknown) {
      for (const fn of this.handlers.get(ev) ?? []) fn(e);
    }
    setAwarenessField() {}
    destroy() {
      this.destroyed = true;
    }
  }
  return { HocuspocusProvider, HocuspocusProviderWebsocket, WebSocketStatus: { Connected: 'connected', Connecting: 'connecting', Disconnected: 'disconnected' } };
});

import { VaultSync, cacheName } from '../src/lib/sync';
import { followText } from '../src/workspace/follow-text';

const user = { id: 'u1', displayName: 'U', avatarVersion: 0 } as any;
const docProvider = (fileId: string) => hp.providers.filter((p) => p.cfg.name === `v1/${fileId}`).at(-1);
const deleted: string[] = [];
let storage: Map<string, string>;

beforeAll(() => {
  storage = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
    removeItem: (k: string) => void storage.delete(k),
    key: (i: number) => [...storage.keys()][i] ?? null,
    get length() {
      return storage.size;
    },
  });
  vi.stubGlobal('indexedDB', {
    databases: async () => [...idb.open.keys()].filter((n) => !deleted.includes(n)).map((name) => ({ name })),
    deleteDatabase(name: string) {
      deleted.push(name);
      const r: any = {};
      queueMicrotask(() => r.onsuccess?.());
      return r;
    },
  });
});
afterEach(() => {
  deleted.length = 0;
  storage.clear();
});

describe('locked for reading: offline copies and held copies go (S-66, Q-110)', () => {
  it('deletes the copies, drops a released copy at once and an open one when its view closes', async () => {
    const sync = new VaultSync('v1', user);
    const held = sync.acquire('f-held');
    sync.release('f-held'); // kept 30 s for switching back
    const open = sync.acquire('f-open');
    // Content from the server (a local edit would be unsynced: its copy stays, see below).
    docProvider('f-open').cfg.onSynced();
    open.doc.transact(() => open.text.insert(0, 'TRESORINHALT'), docProvider('f-open'));
    expect(sync.liveText('f-open')).toBe('TRESORINHALT');
    await sync.dropCopies(['f-held', 'f-open', 'f-never']);
    // Side panel (headings, tags) and rescue get nothing of it any more.
    expect(sync.liveText('f-open')).toBeNull();
    expect(sync.rescueText('f-open')).toBeNull();
    expect(deleted).toContain(cacheName('u1', 'v1/f-held'));
    expect(deleted).toContain(cacheName('u1', 'v1/f-open'));
    // Never opened in this tab, no copy in the browser: nothing to delete.
    expect(deleted).not.toContain(cacheName('u1', 'v1/f-never'));
    // The held copy is gone: no open database left, the next acquire is a fresh one.
    expect(idb.open.get(cacheName('u1', 'v1/f-held'))).toBe(0);
    expect(sync.acquire('f-held')).not.toBe(held);
    // The open one stops writing to the offline copy and goes when released, not after 30 s.
    expect(open.forgotten).toBe(true);
    expect(idb.open.get(cacheName('u1', 'v1/f-open'))).toBe(0);
    sync.release('f-open');
    expect(sync.acquire('f-open')).not.toBe(open);
    sync.destroy();
  });

  it('keeps the copy of a note with unsynced edits (sent once unlocked again, like at the end of a session)', async () => {
    storage.set('vault.unsynced:https://nas@u1', JSON.stringify(['v1/f-edit']));
    const sync = new VaultSync('v1', user);
    sync.acquire('f-edit');
    sync.release('f-edit');
    await sync.dropCopies(['f-edit']);
    expect(deleted).toEqual([]);
    sync.destroy();
  });

  it('another tab announces a lock: this tab hears it', async () => {
    const sync = new VaultSync('v1', user);
    const heard = vi.fn();
    sync.onProtectionsChanged(heard);
    const other = new BroadcastChannel('vault-sync');
    other.postMessage({ protections: 'v1' });
    other.postMessage({ protections: 'v2' });
    await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(1));
    other.close();
    sync.destroy();
  });
});

describe('a note refused while locked (Q-111)', () => {
  it('shows a translated text, never the protocol code', () => {
    const sync = new VaultSync('v1', user);
    const h = sync.acquire('f-a');
    docProvider('f-a').cfg.onAuthenticationFailed({ reason: 'permission-denied' });
    expect(h.error).toBe(t('Keine Berechtigung'));
    expect(h.error).not.toContain('permission-denied');
    sync.destroy();
  });

  it('released and opened again after unlocking: a fresh copy that authenticates anew', () => {
    const sync = new VaultSync('v1', user);
    const h = sync.acquire('f-b');
    docProvider('f-b').cfg.onAuthenticationFailed({ reason: 'permission-denied' });
    sync.release('f-b');
    const again = sync.acquire('f-b');
    expect(again).not.toBe(h);
    expect(again.error).toBeNull();
    sync.destroy();
  });

  it('still open while unlocking: asked for again', () => {
    const sync = new VaultSync('v1', user);
    const h = sync.acquire('f-c');
    const p = docProvider('f-c');
    p.cfg.onAuthenticationFailed({ reason: 'permission-denied' });
    sync.retryRefused();
    expect(h.error).toBeNull();
    expect(p.sendToken).toHaveBeenCalled();
    sync.destroy();
  });
});

describe('follow-ups of the review W4-S′ (S-66)', () => {
  it('K-3: a copy still held (an upload) gets its offline copy back after unlocking and stays the one copy', async () => {
    const sync = new VaultSync('v1', user);
    const held = sync.acquire('f-up');
    const p = docProvider('f-up');
    p.cfg.onSynced();
    await sync.dropCopies(['f-up']);
    // Locked: the server closes and refuses it.
    p.cfg.onAuthenticationFailed({ reason: 'permission-denied' });
    expect(held.forgotten).toBe(true);
    expect(idb.open.get(cacheName('u1', 'v1/f-up'))).toBe(0);
    sync.restoreCopies(['f-up']);
    expect(held.forgotten).toBe(false);
    expect(held.error).toBeNull();
    expect(p.sendToken).toHaveBeenCalled();
    expect(idb.open.get(cacheName('u1', 'v1/f-up'))).toBe(1);
    // The editor opened after unlocking gets the same copy; both releases count on it.
    expect(sync.acquire('f-up')).toBe(held);
    sync.release('f-up');
    sync.release('f-up');
    expect(held.refs).toBe(0);
    sync.destroy();
  });

  it('N-2: freed again while the deletion looks up the databases: the copy of the free note stays', async () => {
    const sync = new VaultSync('v1', user);
    sync.acquire('f-n2');
    const store = globalThis.indexedDB as unknown as { databases: () => Promise<{ name: string }[]> };
    const list = store.databases;
    let answer!: () => void;
    store.databases = () => new Promise((r) => (answer = () => r([{ name: cacheName('u1', 'v1/f-n2') }])));
    try {
      const dropping = sync.dropCopies(['f-n2']);
      sync.restoreCopies(['f-n2']);
      answer();
      await dropping;
    } finally {
      store.databases = list;
    }
    expect(deleted).not.toContain(cacheName('u1', 'v1/f-n2'));
    // Locked again later: deleted as before.
    await sync.dropCopies(['f-n2']);
    expect(deleted).toContain(cacheName('u1', 'v1/f-n2'));
    sync.destroy();
  });

  it('K-5: the server refusing an open note is reported to the workspace', () => {
    const sync = new VaultSync('v1', user);
    const refused = vi.fn();
    sync.onRefused(refused);
    sync.acquire('f-r');
    docProvider('f-r').cfg.onAuthenticationFailed({ reason: 'permission-denied' });
    expect(refused).toHaveBeenCalledTimes(1);
    sync.destroy();
  });
});

describe('the server refuses an update (Q-155)', () => {
  // Answer "not applied" for the document: [name] [8 = sync status] [0].
  const refusal = (name: string) => new Uint8Array([name.length, ...new TextEncoder().encode(name), 8, 0]);

  it('without own changes (the offline copy loaded late, a reader): nothing is dropped, the note stays live', () => {
    const sync = new VaultSync('v1', user);
    const h = sync.acquire('f-q155');
    docProvider('f-q155').emit('message', { event: { data: refusal('v1/f-q155') } });
    expect(h.discarded).toBe(false);
    expect(h.error).toBeNull();
    sync.destroy();
  });

  it('with own changes (typed, or offline edits on the list): dropped as before (Q-12)', () => {
    storage.set('vault.unsynced:https://nas@u1', JSON.stringify(['v1/f-q12']));
    const sync = new VaultSync('v1', user);
    const h = sync.acquire('f-q12');
    docProvider('f-q12').emit('message', { event: { data: refusal('v1/f-q12') } });
    expect(h.discarded).toBe(true);
    sync.destroy();
  });
});

describe('reading view word count (Q-119)', () => {
  it('follows the text after the sync, not only at mount', async () => {
    const doc = new Y.Doc();
    const text = doc.getText('content');
    const subs = new Set<() => void>();
    const seen: string[] = [];
    const stop = followText({ text, subscribe: (fn) => (subs.add(fn), () => subs.delete(fn)) }, (s) => seen.push(s), 10);
    expect(seen).toEqual(['']);
    // The server's content arrives (sync), then a change elsewhere.
    text.insert(0, 'eins zwei drei');
    subs.forEach((f) => f());
    expect(seen.at(-1)).toBe('eins zwei drei');
    text.insert(text.length, ' vier');
    await vi.waitFor(() => expect(seen.at(-1)).toBe('eins zwei drei vier'));
    stop();
    text.insert(0, 'x');
    await new Promise((r) => setTimeout(r, 30));
    expect(seen.at(-1)).toBe('eins zwei drei vier');
  });

  it('the reading view publishes the count with every text it follows', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../src/workspace/ViewArea.tsx'), 'utf8');
    const reading = src.slice(src.indexOf('function ReadingView('), src.indexOf('// Names of the user', src.indexOf('function ReadingView(')));
    expect(reading).toMatch(/followText\(handle, \(s\) => \{\s*setText\(s\);\s*publishDocInfo\(s\);/);
  });
});
