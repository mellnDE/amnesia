/// <reference types="node" />
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage, type TreeEntry } from '@vault/shared';

/** 2.25.1: a tab follows a rename done here even when its file had no id yet (pack2150 in the full run). */

const api = vi.hoisted(() => ({ touchRecent: vi.fn(), createEntry: vi.fn(), moveEntry: vi.fn(), deleteEntry: vi.fn(), restoreTrash: vi.fn(), trash: vi.fn() }));
const ui = vi.hoisted(() => ({ toast: vi.fn(), toastError: vi.fn(), confirm: vi.fn() }));
vi.mock('../src/lib/connection', () => ({ api, IS_NATIVE: false }));
vi.mock('../src/lib/router', () => ({
  navigate: vi.fn(),
  routeHref: (r: { vaultId: string; path: string | null }) => `#/vault/${r.vaultId}${r.path ? '/' + encodeURIComponent(r.path) : ''}`,
}));
vi.mock('../src/lib/store', () => ({ toast: ui.toast, toastError: ui.toastError, dismissToast: vi.fn(), useApp: { getState: () => ({ info: null, user: { id: 'u1' } }) } }));
vi.mock('../src/components/ui', () => ({ confirm: ui.confirm, prompt: vi.fn() }));
vi.mock('../src/lib/settings', () => ({ settingsNow: () => ({ files: { confirmDelete: false }, hotkeys: {}, editor: {} }) }));

let storage: Map<string, string>;
const loc = { hash: '#/vault/v1' };
const hist = {
  state: null as unknown,
  pushState: vi.fn((s: unknown, _: string, h: string) => ((hist.state = s), (loc.hash = h))),
  replaceState: vi.fn((s: unknown, _: string, h: string) => ((hist.state = s), (loc.hash = h))),
  back: vi.fn(),
  forward: vi.fn(),
};

async function makeStore(entries: TreeEntry[], saved?: unknown) {
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v), removeItem: (k: string) => void storage.delete(k) });
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false }), innerWidth: 1400, dispatchEvent: vi.fn() });
  vi.stubGlobal('location', loc);
  vi.stubGlobal('history', hist);
  vi.stubGlobal('HashChangeEvent', class {
    constructor(readonly type: string) {}
  });
  vi.stubGlobal('document', { documentElement: { style: {}, classList: { contains: () => false } } });
  if (saved) {
    const { writeUserItem } = await import('../src/lib/user-storage');
    writeUserItem('vault.tabs.v1', JSON.stringify(saved));
  }
  const { createWorkspaceStore } = await import('../src/workspace/store');
  const store = createWorkspaceStore({ vault: { id: 'v1' } as any, perms: { write: true } as any, sync: { setActiveFile: vi.fn(), rescueText: () => null } as any, assets: {} as any });
  store.getState().setTree(entries);
  return store;
}

const f = (path: string, id?: string): TreeEntry => ({ path, type: 'file', id: id ?? path });
const d = (path: string): TreeEntry => ({ path, type: 'folder' });
const savedTabs = async () => {
  const { readUserItem } = await import('../src/lib/user-storage');
  return JSON.parse(readUserItem('vault.tabs.v1') ?? 'null');
};

beforeEach(() => {
  storage = new Map();
  setLanguage('de');
  for (const m of [...Object.values(api), ...Object.values(ui)]) m.mockReset();
  api.touchRecent.mockResolvedValue({});
  api.trash.mockResolvedValue([]);
  loc.hash = '#/vault/v1';
  hist.state = null;
});

describe('renamed here, the tree has only the new name', () => {
  it('a file without an id keeps its tab under the new name; no "deleted elsewhere" notice', async () => {
    const store = await makeStore([f('Reise.md'), { path: 'Unbenannt.md', type: 'file' }]);
    const s = () => store.getState();
    s().openFile('Unbenannt.md');
    api.moveEntry.mockResolvedValue({});
    expect(await s().renameTo('Unbenannt.md', 'Packliste')).toBe('Packliste.md');
    s().setTree([f('Reise.md'), f('Packliste.md', 'P1')]);
    expect(s().tabs.map((t) => t.path)).toEqual(['Packliste.md']);
    expect(s().tabs[0]!.id).toBe('P1');
    // "Deleted elsewhere" would look into the trash for "Wiederherstellen".
    expect(api.trash).not.toHaveBeenCalled();
  });

  it('a file inside a folder moved here follows the folder', async () => {
    const store = await makeStore([d('A'), { path: 'A/x.md', type: 'file' }, d('B')]);
    const s = () => store.getState();
    s().openFile('A/x.md');
    api.moveEntry.mockResolvedValue({});
    await s().move('A', 'B');
    s().setTree([d('B'), d('B/A'), f('B/A/x.md', 'X')]);
    expect(s().tabs.map((t) => t.path)).toEqual(['B/A/x.md']);
  });

  it('a failed rename forgets it: a later delete elsewhere still closes the tab', async () => {
    const store = await makeStore([{ path: 'a.md', type: 'file' }, f('b.md')]);
    const s = () => store.getState();
    s().openFile('a.md');
    api.moveEntry.mockRejectedValue(new Error('nein'));
    expect(await s().renameTo('a.md', 'c')).toBeNull();
    s().setTree([f('b.md'), f('c.md', 'C')]);
    expect(s().tabs.map((t) => t.path)).toEqual([]);
    expect(api.trash).toHaveBeenCalled();
  });
});

describe('the vault left meanwhile', () => {
  it('a late tree update does not pull the address back into the vault', async () => {
    const store = await makeStore([f('a.md', 'A'), f('b.md', 'B')]);
    const s = () => store.getState();
    s().openFile('a.md');
    expect(loc.hash).toBe('#/vault/v1/a.md');
    // The user went home; the tree of the vault (a rename elsewhere) comes only now.
    loc.hash = '#/';
    hist.pushState.mockClear();
    hist.replaceState.mockClear();
    s().setTree([f('a2.md', 'A'), f('b.md', 'B')]);
    expect(s().tabs.map((t) => t.path)).toEqual(['a2.md']);
    expect(loc.hash).toBe('#/');
    expect(hist.pushState).not.toHaveBeenCalled();
    expect(hist.replaceState).not.toHaveBeenCalled();
    expect(hist.back).not.toHaveBeenCalled();
  });
});

