/// <reference types="node" />
import { beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { ProtectionDTO, TreeEntry } from '@vault/shared';

/** W4-S (2.18.2): lock state before the protections are loaded, offline copies of locked notes (S-66, Q-110, Q-111). */

const api = vi.hoisted(() => ({ touchRecent: vi.fn(), protections: vi.fn(), lockProtections: vi.fn(), unlockProtection: vi.fn() }));
const ui = vi.hoisted(() => ({ confirm: vi.fn(), prompt: vi.fn() }));
vi.mock('../src/lib/connection', () => ({ api, IS_NATIVE: false }));
vi.mock('../src/lib/router', () => ({ navigate: vi.fn(), routeHref: (r: { vaultId: string; path: string | null }) => `#/vault/${r.vaultId}${r.path ? '/' + r.path : ''}` }));
vi.mock('../src/lib/store', () => ({ toast: vi.fn(), toastError: vi.fn(), useApp: { getState: () => ({ info: null, user: { id: 'u1' } }) } }));
vi.mock('../src/components/ui', () => ui);
vi.mock('../src/lib/settings', () => ({ settingsNow: () => ({ files: { confirmDelete: true }, hotkeys: {}, editor: {} }) }));

const prot = (id: string, path: string, o: Partial<ProtectionDTO> = {}): ProtectionDTO => ({ id, path, isFolder: false, lockRead: true, unlocked: false, unlockedUntil: null, createdAt: '2026-10-01T00:00:00Z', ...o });

const tree: TreeEntry[] = [
  { path: 'Offen.md', type: 'file', id: 'f-open' },
  { path: 'Tresor.md', type: 'file', id: 'f-safe', protection: { id: 'p-safe', lockRead: true } },
  { path: 'Geheim', type: 'folder', protection: { id: 'p-dir', lockRead: true } },
  { path: 'Geheim/Plan.md', type: 'file', id: 'f-plan' },
  { path: 'Nur-lesen.md', type: 'file', id: 'f-ro', protection: { id: 'p-ro', lockRead: false } },
];

function makeSync() {
  const listeners: (() => void)[] = [];
  const refusedListeners: (() => void)[] = [];
  return {
    setActiveFile: vi.fn(),
    dropCopies: vi.fn(async () => {}),
    restoreCopies: vi.fn(),
    onRefused: vi.fn((fn: () => void) => void refusedListeners.push(fn)),
    refused: () => refusedListeners.forEach((l) => l()),
    retryRefused: vi.fn(),
    announceProtections: vi.fn(),
    onProtectionsChanged: vi.fn((fn: () => void) => void listeners.push(fn)),
    elsewhere: () => listeners.forEach((l) => l()),
  };
}

async function makeStore() {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v), removeItem: (k: string) => void storage.delete(k) });
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false }), innerWidth: 1400, dispatchEvent: vi.fn() });
  vi.stubGlobal('location', { hash: '#/vault/v1' });
  vi.stubGlobal('history', { state: null, pushState: vi.fn(), replaceState: vi.fn(), back: vi.fn(), forward: vi.fn() });
  vi.stubGlobal('HashChangeEvent', class {});
  vi.stubGlobal('document', { documentElement: { style: {}, classList: { contains: () => false } } });
  const { createWorkspaceStore } = await import('../src/workspace/store');
  const sync = makeSync();
  const store = createWorkspaceStore({ vault: { id: 'v1' } as any, perms: { write: true } as any, sync: sync as any, assets: {} as any });
  store.getState().setTree(tree);
  return { store, sync, s: () => store.getState() };
}

const dropped = (sync: ReturnType<typeof makeSync>) => sync.dropCopies.mock.calls.map((c) => [...(c as unknown as [Iterable<string>])[0]].sort());

beforeEach(() => {
  for (const f of Object.values(api)) f.mockReset();
  api.touchRecent.mockResolvedValue(undefined);
  ui.prompt.mockReset();
});

describe('lock state before the list of protections is there (S-66, Q-110)', () => {
  it('the tree markers count as locked: read-locked notes and notes in a read-locked folder are never shown', async () => {
    const { s } = await makeStore();
    expect(s().protectionsLoaded).toBe(false);
    expect(s().lockOf('Tresor.md').read).toBe(true);
    expect(s().lockOf('Geheim/Plan.md').read).toBe(true);
    expect(s().lockOf('Geheim/Plan.md').next?.id).toBe('p-dir');
    // An edit lock only: readable, not editable.
    expect(s().lockOf('Nur-lesen.md')).toMatchObject({ read: false, write: true });
    expect(s().lockOf('Offen.md')).toMatchObject({ read: false, write: false, applying: [] });
  });

  it('once loaded the list decides – unlocked notes open; a marker the list does not know stays locked', async () => {
    const { s } = await makeStore();
    api.protections.mockResolvedValue([prot('p-safe', 'Tresor.md', { unlocked: true, unlockedUntil: '2099-01-01T00:00:00Z' }), prot('p-ro', 'Nur-lesen.md', { lockRead: false })]);
    await s().loadProtections();
    expect(s().protectionsLoaded).toBe(true);
    expect(s().lockOf('Tresor.md')).toMatchObject({ read: false, write: false });
    // p-dir is not in the list (set meanwhile elsewhere): locked until the list knows it.
    expect(s().lockOf('Geheim/Plan.md').read).toBe(true);
  });

  it('the protections not reachable at start (offline): marked notes stay locked', async () => {
    const { s } = await makeStore();
    api.protections.mockRejectedValue(new Error('offline'));
    await s().loadProtections();
    expect(s().protectionsLoaded).toBe(false);
    expect(s().lockOf('Tresor.md').read).toBe(true);
  });
});

describe('locking deletes the offline copies of read-locked notes (S-66, Q-110)', () => {
  it('first load: all read-locked notes (copies left from before); edit locks and open notes stay', async () => {
    const { s, sync } = await makeStore();
    api.protections.mockResolvedValue([prot('p-safe', 'Tresor.md'), prot('p-dir', 'Geheim', { isFolder: true }), prot('p-ro', 'Nur-lesen.md', { lockRead: false })]);
    await s().loadProtections();
    expect(dropped(sync)).toEqual([['f-plan', 'f-safe']]);
    // The same state again: nothing new.
    await s().loadProtections();
    expect(sync.dropCopies).toHaveBeenCalledTimes(1);
  });

  it('locking again and an unlock expiring on the server drop the copies of the notes locked now', async () => {
    const { s, sync } = await makeStore();
    const open = [prot('p-safe', 'Tresor.md', { unlocked: true, unlockedUntil: '2099-01-01T00:00:00Z' }), prot('p-dir', 'Geheim', { isFolder: true, unlocked: true, unlockedUntil: '2099-01-01T00:00:00Z' })];
    api.protections.mockResolvedValue(open);
    await s().loadProtections();
    expect(sync.dropCopies).not.toHaveBeenCalled();
    api.lockProtections.mockResolvedValue([prot('p-safe', 'Tresor.md'), open[1]]);
    await s().lockAgain();
    expect(dropped(sync)).toEqual([['f-safe']]);
    expect(sync.announceProtections).toHaveBeenCalledTimes(1);
    // The folder's unlock ran out (the 60-second refresh).
    api.protections.mockResolvedValue([prot('p-safe', 'Tresor.md'), prot('p-dir', 'Geheim', { isFolder: true })]);
    await s().loadProtections();
    expect(dropped(sync)).toEqual([['f-safe'], ['f-plan']]);
  });

  it('offline, an unlock past its time is locked here as well and its copy goes', async () => {
    const { s, sync } = await makeStore();
    const until = new Date(Date.now() + 60_000).toISOString();
    api.protections.mockResolvedValueOnce([prot('p-safe', 'Tresor.md', { unlocked: true, unlockedUntil: until }), prot('p-dir', 'Geheim', { isFolder: true, unlocked: true, unlockedUntil: '2099-01-01T00:00:00Z' })]);
    await s().loadProtections();
    expect(s().lockOf('Tresor.md').read).toBe(false);
    api.protections.mockRejectedValue(new Error('offline'));
    vi.useFakeTimers({ now: Date.now() + 120_000 });
    try {
      await s().loadProtections();
    } finally {
      vi.useRealTimers();
    }
    expect(s().lockOf('Tresor.md').read).toBe(true);
    expect(s().lockOf('Geheim/Plan.md').read).toBe(false);
    expect(dropped(sync)).toEqual([['f-safe']]);
  });

  it('unlocking asks the server again for refused notes and tells the other tabs (Q-111)', async () => {
    const { s, sync } = await makeStore();
    api.protections.mockResolvedValue([prot('p-safe', 'Tresor.md')]);
    await s().loadProtections();
    ui.prompt.mockResolvedValueOnce('geheim');
    api.unlockProtection.mockResolvedValue([prot('p-safe', 'Tresor.md', { unlocked: true, unlockedUntil: '2099-01-01T00:00:00Z' })]);
    expect(await s().unlock('Tresor.md')).toBe(true);
    expect(sync.retryRefused).toHaveBeenCalledTimes(1);
    expect(sync.announceProtections).toHaveBeenCalledTimes(1);
    expect(s().lockOf('Tresor.md').read).toBe(false);
  });

  it('another tab locked: the protections are loaded again', async () => {
    const { s, sync } = await makeStore();
    api.protections.mockResolvedValue([prot('p-safe', 'Tresor.md', { unlocked: true })]);
    await s().loadProtections();
    api.protections.mockResolvedValue([prot('p-safe', 'Tresor.md')]);
    sync.elsewhere();
    await vi.waitFor(() => expect(s().lockOf('Tresor.md').read).toBe(true));
    expect(dropped(sync)).toContainEqual(['f-safe']);
  });
});

describe('follow-ups of the review W4-S′ (S-66)', () => {
  const unlocked = (id: string, p: string, o: Partial<ProtectionDTO> = {}) => prot(id, p, { unlocked: true, unlockedUntil: '2099-01-01T00:00:00Z', ...o });

  it('K-1: a list from changing the password or removing a protection goes through the store and to other tabs', async () => {
    const { s, sync } = await makeStore();
    api.protections.mockResolvedValue([unlocked('p-safe', 'Tresor.md')]);
    await s().loadProtections();
    // New password: the server ended all unlocks.
    s().setProtections([prot('p-safe', 'Tresor.md')]);
    // (f-plan went at the first load: its folder's marker is not in the list.)
    expect(dropped(sync).at(-1)).toEqual(['f-safe']);
    expect(sync.announceProtections).toHaveBeenCalledTimes(1);
    expect(s().lockOf('Tresor.md').read).toBe(true);
    const src = fs.readFileSync(path.resolve(__dirname, '../src/workspace/Protection.tsx'), 'utf8');
    expect(src).not.toContain('setState({ protections');
    expect(src.match(/getState\(\)\.setProtections\(await api\.(updateProtection|removeProtection)\(/g)).toHaveLength(2);
  });

  it('K-2: an answer to a load started before unlocking does not lock the note again', async () => {
    const { s, sync } = await makeStore();
    api.protections.mockResolvedValueOnce([prot('p-safe', 'Tresor.md')]);
    await s().loadProtections();
    let answer!: (v: ProtectionDTO[]) => void;
    api.protections.mockReturnValueOnce(new Promise((r) => (answer = r)));
    const stale = s().loadProtections();
    ui.prompt.mockResolvedValueOnce('geheim');
    api.unlockProtection.mockResolvedValue([unlocked('p-safe', 'Tresor.md')]);
    await s().unlock('Tresor.md');
    answer([prot('p-safe', 'Tresor.md')]);
    await stale;
    expect(s().lockOf('Tresor.md').read).toBe(false);
    expect(sync.dropCopies).toHaveBeenCalledTimes(1); // only the first load
  });

  it('N-1: of two loads at once the later one wins, also when the earlier answer arrives first', async () => {
    const { s } = await makeStore();
    api.protections.mockResolvedValueOnce([unlocked('p-safe', 'Tresor.md')]);
    await s().loadProtections();
    let a!: (v: ProtectionDTO[]) => void;
    let b!: (v: ProtectionDTO[]) => void;
    api.protections.mockReturnValueOnce(new Promise((r) => (a = r))).mockReturnValueOnce(new Promise((r) => (b = r)));
    const timer = s().loadProtections(); // the minute's refresh
    const afterRefusal = s().loadProtections(); // the server refused the note: the unlock ran out
    a([unlocked('p-safe', 'Tresor.md')]);
    await timer;
    b([prot('p-safe', 'Tresor.md')]);
    await afterRefusal;
    expect(s().lockOf('Tresor.md').read).toBe(true);
  });

  it('K-3: unlocking gives held copies their offline copy back – before the views follow', async () => {
    const { s, sync } = await makeStore();
    api.protections.mockResolvedValue([prot('p-safe', 'Tresor.md')]);
    await s().loadProtections();
    let lockedAtRestore: boolean | null = null;
    sync.restoreCopies.mockImplementation(() => void (lockedAtRestore = s().lockOf('Tresor.md').read));
    ui.prompt.mockResolvedValueOnce('geheim');
    api.unlockProtection.mockResolvedValue([unlocked('p-safe', 'Tresor.md')]);
    await s().unlock('Tresor.md');
    expect(sync.restoreCopies).toHaveBeenCalledWith(['f-safe']);
    expect(lockedAtRestore).toBe(true);
  });

  it('K-4: the first load failing (offline) is told apart from loading', async () => {
    const { s } = await makeStore();
    expect(s().protectionsFailed).toBe(false);
    api.protections.mockRejectedValue(new Error('offline'));
    await s().loadProtections();
    expect(s().protectionsFailed).toBe(true);
    api.protections.mockResolvedValue([]);
    await s().loadProtections();
    expect(s().protectionsFailed).toBe(false);
    const view = fs.readFileSync(path.resolve(__dirname, '../src/workspace/ViewArea.tsx'), 'utf8');
    expect(view).toContain('const protectionsPending = useWorkspace((s) => !s.protectionsLoaded && !s.protectionsFailed);');
    expect(view).toMatch(/if \(lock\.read && protectionsPending\) return <div className="welcome">\{t\('Datei wird geladen …'\)\}<\/div>;/);
  });

  it('K-5: a note refused by the server reloads the protections at once', async () => {
    const { s, sync } = await makeStore();
    api.protections.mockResolvedValue([unlocked('p-safe', 'Tresor.md')]);
    await s().loadProtections();
    // The unlock ran out on the server: the open note is refused.
    api.protections.mockResolvedValue([prot('p-safe', 'Tresor.md')]);
    sync.refused();
    await vi.waitFor(() => expect(s().lockOf('Tresor.md').read).toBe(true));
    expect(dropped(sync).at(-1)).toEqual(['f-safe']);
  });
});
