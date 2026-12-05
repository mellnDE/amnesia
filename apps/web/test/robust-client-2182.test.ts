/// <reference types="node" />
import { beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { ApiError } from '@vault/api-client';
import type { TrashItemDTO } from '@vault/api-client';

vi.mock('../src/lib/connection', () => ({ api: { baseUrl: 'http://server', syncToken: '' } }));
vi.mock('y-indexeddb', () => ({ IndexeddbPersistence: class {} }));

import { cacheName, cacheOwner, dropForeignCaches, sessionEnded, unsyncedNotes } from '../src/lib/sync';
import { accessLost, lostReason, watchAccess } from '../src/lib/access-check';
import { announceUser, onUserAnnounced, reactToUser } from '../src/lib/auth-channel';
import { linkWarning } from '../src/workspace/tree-rename';
import { goneElsewhere, markDeletedHere, tellGone, trashEntryFor, type GoneDeps } from '../src/workspace/gone-notice';

const SRC = path.resolve(new URL('.', import.meta.url).pathname, '../src');
const source = (file: string) => fs.readFileSync(path.join(SRC, file), 'utf8');

/** Map-backed localStorage with key()/length (node has none). */
function fakeStorage() {
  const m = new Map<string, string>();
  return {
    m,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size;
    },
  };
}

/** Fake IndexedDB: a list of database names; deleteDatabase removes them. */
function fakeIdb(names: string[]) {
  const dbs = new Set(names);
  vi.stubGlobal('indexedDB', {
    databases: async () => [...dbs].map((name) => ({ name })),
    deleteDatabase: (name: string) => {
      dbs.delete(name);
      const r: { onsuccess?: () => void } = {};
      setTimeout(() => r.onsuccess?.(), 0);
      return r;
    },
  });
  return dbs;
}

describe('offline copies per user (Q-66)', () => {
  let store: ReturnType<typeof fakeStorage>;
  beforeEach(() => {
    store = fakeStorage();
    vi.stubGlobal('localStorage', store);
  });

  it('the database name carries the user; names before 2.18.2 have none', () => {
    expect(cacheName('anna', 'v1/f1')).toBe('vault:http://server|anna|v1/f1');
    expect(cacheOwner('vault:http://server|anna|v1/f1')).toEqual({ user: 'anna', doc: 'v1/f1' });
    expect(cacheOwner('vault:http://server:v1/f1')).toEqual({ user: null, doc: 'v1/f1' });
    expect(cacheOwner('vault:http://other|anna|v1/f1')).toBeUndefined();
    expect(cacheOwner('fremd')).toBeUndefined();
    // Another port of the same host is another server – in both forms.
    expect(cacheOwner('vault:http://server:8443|anna|v1/f1')).toBeUndefined();
    expect(cacheOwner('vault:http://server:8443:v1/f1')).toBeUndefined();
  });

  it('signing in deletes the copies of other users and those without a user – never uploaded under the new name', async () => {
    const dbs = fakeIdb(['vault:http://server|anna|v1/a', 'vault:http://server|bert|v1/b', 'vault:http://server:v1/old', 'vault:http://server:v1/a', 'vault:http://other|bert|v1/x']);
    store.setItem('vault.unsynced:http://server@bert', JSON.stringify(['v1/b']));
    // Lists of another server (desktop app profile) stay.
    store.setItem('vault.unsynced:http://other@bert', JSON.stringify(['v1/x']));
    // Anna's own list: "v1/a" has a copy of hers, "v1/old" only one from before 2.18.2 (dropped – a hint).
    store.setItem('vault.unsynced:http://server@anna', JSON.stringify(['v1/a', 'v1/old']));
    expect(await dropForeignCaches('anna')).toBe(1);
    expect([...dbs].sort()).toEqual(['vault:http://other|bert|v1/x', 'vault:http://server|anna|v1/a']);
    expect(store.getItem('vault.unsynced:http://server@bert')).toBeNull();
    expect(store.getItem('vault.unsynced:http://other@bert')).not.toBeNull();
    expect(JSON.parse(store.getItem('vault.unsynced:http://server@anna')!)).toEqual(['v1/a']);
  });

  it('an ended session (401) keeps only the copies with unsynced edits, for the same user', async () => {
    const dbs = fakeIdb(['vault:http://server|anna|v1/a', 'vault:http://server|anna|v1/b', 'vault:http://server|bert|v1/c', 'vault:http://server:v1/d']);
    store.setItem('vault.unsynced:http://server@anna', JSON.stringify(['v1/b']));
    expect(await sessionEnded('anna')).toBe(1);
    expect([...dbs].sort()).toEqual(['vault:http://server|anna|v1/b', 'vault:http://server|bert|v1/c']);
    // Still listed: logging in again as Anna sends them, another user's sign-in deletes them.
    expect(unsyncedNotes('anna')).toBe(1);
    expect(await dropForeignCaches('anna')).toBe(0);
    expect([...dbs]).toEqual(['vault:http://server|anna|v1/b']);
  });

  it('the app tells about it on 401 and cleans up on sign-in', () => {
    const app = source('App.tsx');
    expect(app).toMatch(/const endSession = [\s\S]*sessionEnded\(ended\.id\)[\s\S]*onUnauthorized\(\(\) => endSession\('unauthorized'\)\)/);
    // The hint warns that another account's sign-in discards them (review RC #8).
    expect(app).toContain('eine Anmeldung mit einem anderen Konto verwirft sie.');
    expect(app).toMatch(/setUser\(me\);[\s\S]*dropForeignCaches\(me\.id\)/);
    expect(source('lib/sync.ts')).toMatch(/new IndexeddbPersistence\(cacheName\(sync\.user\.id,/);
  });
});

describe('access re-check after the server closed the documents (Q-67)', () => {
  const fakeSync = () => {
    const access = new Set<() => void>();
    const subs = new Set<() => void>();
    return {
      status: 'connected' as 'connected' | 'connecting' | 'offline',
      onAccessChanged: (fn: () => void) => (access.add(fn), () => access.delete(fn)),
      subscribe: (fn: () => void) => (subs.add(fn), () => subs.delete(fn)),
      closed() {
        for (const f of access) f();
      },
      set(status: 'connected' | 'connecting' | 'offline') {
        this.status = status;
        for (const f of subs) f();
      },
    };
  };
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it('only 403/404 mean the access is gone', () => {
    expect(accessLost(new ApiError(403, 'forbidden', 'x'))).toBe(true);
    expect(accessLost(new ApiError(404, 'not_found', 'x'))).toBe(true);
    expect(accessLost(new ApiError(0, 'offline', 'x'))).toBe(false);
    expect(accessLost(new ApiError(502, 'error', 'x'))).toBe(false);
    expect(accessLost(new TypeError('Failed to fetch'))).toBe(false);
    // The archive was locked (or its unlock ran out): the unlock again, not the start page (review RC #1).
    expect(lostReason(new ApiError(423, 'archive_locked', 'Archiv ist gesperrt'))).toBe('archive');
    expect(lostReason(new ApiError(403, 'forbidden', 'x'))).toBe('gone');
  });

  it('a server restart keeps the vault open and checks again after the reconnect; no notice without a change', async () => {
    const sync = fakeSync();
    const perms = { write: true };
    const load = vi.fn<() => Promise<{ permissions: { write: boolean } }>>().mockRejectedValueOnce(new ApiError(0, 'offline', 'Server nicht erreichbar'));
    const onLoaded = vi.fn();
    const onLost = vi.fn();
    const stop = watchAccess(sync, { load, current: () => perms, onLoaded, onLost });
    sync.closed();
    sync.set('offline');
    await flush();
    expect(onLost).not.toHaveBeenCalled();
    load.mockResolvedValue({ permissions: { write: true } });
    sync.set('connected');
    await flush();
    expect(load).toHaveBeenCalledTimes(2);
    expect(onLoaded).toHaveBeenCalledWith({ permissions: { write: true } }, false);
    // A real change: the notice.
    load.mockResolvedValue({ permissions: { write: false } });
    sync.closed();
    await flush();
    expect(onLoaded).toHaveBeenLastCalledWith({ permissions: { write: false } }, true);
    // Removed from the vault.
    load.mockRejectedValue(new ApiError(403, 'forbidden', 'Kein Zugriff'));
    sync.closed();
    await flush();
    expect(onLost).toHaveBeenCalledTimes(1);
    expect(onLost).toHaveBeenLastCalledWith('gone');
    load.mockRejectedValue(new ApiError(423, 'archive_locked', 'Archiv ist gesperrt'));
    sync.closed();
    await flush();
    expect(onLost).toHaveBeenLastCalledWith('archive');
    stop();
  });

  it('the workspace leaves the vault through watchAccess only; a locked archive loads it anew (unlock screen)', () => {
    const ws = source('workspace/Workspace.tsx');
    expect(ws).toContain('return watchAccess(store.getState().sync, {');
    expect(ws).toMatch(/if \(why === 'archive'\) \{\s*setStore\(null\);\s*setAttempt\(\(n\) => n \+ 1\);/);
    // Loading again runs into archive_locked and shows ArchiveUnlock.
    expect(ws).toMatch(/e\.code === 'archive_locked'[\s\S]*setArchiveLock/);
    expect(ws).not.toMatch(/\.catch\(\(\) => \{\s*toast\(t\('Du hast keinen Zugriff mehr/);
  });
});

describe('another account in another window (Q-66, review RC #2)', () => {
  it('a window ends its session when someone else (or nobody) is signed in now; a signed-out window starts', () => {
    expect(reactToUser('anna', 'anna')).toBe('none');
    expect(reactToUser('anna', 'bert')).toBe('end');
    expect(reactToUser('anna', null)).toBe('end');
    expect(reactToUser(null, 'bert')).toBe('boot');
    expect(reactToUser(null, null)).toBe('none');
  });

  it('announcements reach the other windows of the same server', async () => {
    const got: (string | null)[] = [];
    const off = onUserAnnounced((id) => got.push(id));
    // Another window: its own channel object.
    const other = new BroadcastChannel('vault-auth');
    other.postMessage({ server: 'http://server', user: 'bert' });
    other.postMessage({ server: 'http://other', user: 'carl' });
    await new Promise((r) => setTimeout(r, 30));
    expect(got).toEqual(['bert']);
    const seen: unknown[] = [];
    other.onmessage = (e) => seen.push(e.data);
    announceUser(null);
    await new Promise((r) => setTimeout(r, 30));
    expect(seen).toEqual([{ server: 'http://server', user: null }]);
    other.close();
    off();
  });

  it('the app announces sign-ins, follows the other windows and checks the account on focus; sign-out tells them', () => {
    const app = source('App.tsx');
    expect(app).toMatch(/setUser\(me\);\s*\/\/[^\n]*\n\s*announceUser\(me\.id\);/);
    expect(app).toMatch(/onUserAnnounced\(\(id\) => \{[\s\S]*reactToUser/);
    expect(app).toMatch(/addEventListener\('focus', onFocus\)/);
    expect(app).toMatch(/me\.id !== u\.id[^\n]*endSession\('switched'\)/);
    // Signed in again: the offline edits go out.
    expect(app).toMatch(/if \(unsyncedNotes\(me\.id\)\) void flushUnsynced\(me\);/);
    expect(source('lib/sign-out.ts')).toContain('announceUser(null);');
    // With the cookie the realtime token names the user (the server refuses another account).
    expect(source('lib/sync.ts')).toMatch(/return t === 'cookie' \? `cookie:\$\{userId\}` : t;/);
  });
});

describe('names that break links (Q-69)', () => {
  it('warns about # ^ [ ] like Obsidian, but does not refuse', () => {
    for (const n of ['Ziel#1', 'a^b', '[Entwurf]', 'x]']) expect(linkWarning(n)).toContain('# ^ [ ]');
    for (const n of ['Ziel 1', 'Käse', 'a.b', '']) expect(linkWarning(n)).toBeNull();
  });

  it('renaming and creating show the warning after the server took the name', () => {
    const st = source('workspace/store.ts');
    expect(st).toMatch(/await api\.moveEntry\(get\(\)\.vault\.id, path, to\);\s*\/\/[^\n]*\n\s*const warn = linkWarning\(name\);/);
    expect((st.match(/linkWarning\(name\)/g) ?? []).length).toBeGreaterThanOrEqual(3);
  });
});

describe('an open note deleted elsewhere (Q-71 e)', () => {
  const item = (o: Partial<TrashItemDTO>): TrashItemDTO => ({ name: 'n', path: 'x.md', type: 'file', deletedAt: '2026-10-21T10:00:00Z', by: null, files: 1, versionIds: [], ...o });
  const deps = (o: Partial<GoneDeps> = {}) => {
    const toasts: { message: string; action?: { label: string; run: () => void } }[] = [];
    const d: GoneDeps = {
      canWrite: true,
      text: () => 'Text hier',
      trash: async () => [],
      restore: vi.fn(async () => ({})),
      copy: vi.fn(async () => {}),
      toast: (message, _k, _t, action) => void toasts.push({ message, action }),
      toastError: () => {},
      ...o,
    };
    return { d, toasts };
  };

  it('finds the tabs whose files are gone – not renamed ones, not those deleted here', () => {
    const before = [{ path: 'A.md', id: '1' }, { path: 'B.md', id: '2' }, { path: 'C.md', id: '3' }, { path: 'A.md', id: '1' }];
    expect(goneElsewhere(before, [{ path: 'B2.md', id: '2' }])).toEqual([{ path: 'A.md', id: '1' }, { path: 'C.md', id: '3' }]);
    const unmark = markDeletedHere('C.md');
    expect(goneElsewhere(before, [{ path: 'B2.md', id: '2' }])).toEqual([{ path: 'A.md', id: '1' }]);
    unmark();
    markDeletedHere('Ordner');
    expect(goneElsewhere([{ path: 'Ordner/D.md' }], [])).toEqual([]);
  });

  it('offers "Wiederherstellen" from the trash (the note or its folder), else the text to copy', async () => {
    expect(trashEntryFor([item({ path: 'Ordner', type: 'folder', name: 'f' }), item({ path: 'y.md' })], 'Ordner/x.md')?.name).toBe('f');
    expect(trashEntryFor([item({ path: 'Ord', type: 'folder' })], 'Ordner/x.md')).toBeNull();

    const a = deps({ trash: async () => [item({ path: 'Notiz.md', name: 't1' })] });
    await tellGone([{ path: 'Notiz.md', id: '1' }], a.d);
    expect(a.toasts[0].message).toBe('„Notiz“ wurde gelöscht');
    expect(a.toasts[0].action?.label).toBe('Wiederherstellen');
    a.toasts[0].action!.run();
    expect(a.d.restore).toHaveBeenCalledWith('t1');

    const b = deps();
    await tellGone([{ path: 'Notiz.md', id: '1' }], b.d);
    expect(b.toasts[0].action?.label).toBe('Text kopieren');
    b.toasts[0].action!.run();
    expect(b.d.copy).toHaveBeenCalledWith('Text hier');

    // Readers cannot restore; several at once: one summary.
    const c = deps({ canWrite: false, text: () => null, trash: async () => [item({ path: 'Notiz.md' })] });
    await tellGone([{ path: 'Notiz.md' }], c.d);
    expect(c.toasts[0].action).toBeUndefined();
    await tellGone([{ path: 'A.md' }, { path: 'B.md' }], c.d);
    expect(c.toasts[1].message).toContain('2 geöffnete Dateien');
  });

  it('the store tells on tree updates and marks its own deletes', () => {
    const st = source('workspace/store.ts');
    // 2.25.1: without the tabs that followed a rename done here (rename-tab-2251.test.ts).
    expect(st).toMatch(/const gone = treeSeen \? goneElsewhere\(get\(\)\.tabs, tabs\)\.filter\(\(g\) => !tabs\.some\(\(t\) => t\.path === movedTo\(g\.path\)\)\) : \[\];/);
    // The text to rescue: taken before the new tree, never of a read-locked note, only from an error-free copy (review RC #7).
    expect(st).toMatch(/const rescue = new Map\(gone\.map\(\(g\) => \[g\.path, g\.id && !get\(\)\.lockOf\(g\.path\)\.read \? get\(\)\.sync\.rescueText\(g\.id\) : null\]\)\);\s*set\(\{ entries/);
    expect(source('lib/sync.ts')).toMatch(/rescueText\(fileId: string\)[\s\S]*h && h\.synced && !h\.error && !h\.discarded/);
    expect(st).toMatch(/const unmark = markDeletedHere\(path\);\s*try \{\s*const r = await api\.deleteEntry/);
  });
});
