/// <reference types="node" />
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TreeEntry } from '@vault/shared';

/** Paket W (2.18.2): the workspace store's tab history, browser history, closed tabs, recent files and sidebars. */

const api = vi.hoisted(() => ({ touchRecent: vi.fn(), createEntry: vi.fn() }));
vi.mock('../src/lib/connection', () => ({ api, IS_NATIVE: false }));
vi.mock('../src/lib/router', () => ({
  navigate: vi.fn(),
  routeHref: (r: { vaultId: string; path: string | null }) => `#/vault/${r.vaultId}${r.path ? '/' + encodeURIComponent(r.path) : ''}`,
}));
vi.mock('../src/lib/store', () => ({ toast: vi.fn(), toastError: vi.fn(), useApp: { getState: () => ({ info: null, user: { id: 'u1' } }) } }));
vi.mock('../src/components/ui', () => ({ confirm: vi.fn(), prompt: vi.fn() }));
vi.mock('../src/lib/settings', () => ({ settingsNow: () => ({ files: { confirmDelete: true }, hotkeys: {}, editor: {} }) }));

let storage: Map<string, string>;

/** A small browser history: entries with state and hash; back/forward move and play the app's hashchange. */
const browser = {
  entries: [{ state: null as unknown, hash: '#/vault/v1' }],
  index: 0,
  location: { hash: '#/vault/v1' },
  get state() {
    return this.entries[this.index].state;
  },
  pushState: vi.fn((state: unknown, _: string, hash: string) => {
    browser.entries = [...browser.entries.slice(0, browser.index + 1), { state, hash }];
    browser.index++;
    browser.location.hash = hash;
  }),
  replaceState: vi.fn((state: unknown, _: string, hash: string) => {
    browser.entries[browser.index] = { state, hash };
    browser.location.hash = hash;
  }),
  /** What the hashchange after back/forward does in the app (Workspace → store.followUrl). */
  onPop: null as null | (() => void),
  back: vi.fn(() => {
    browser.index--;
    browser.location.hash = browser.entries[browser.index].hash;
    browser.onPop?.();
  }),
  forward: vi.fn(() => {
    browser.index++;
    browser.location.hash = browser.entries[browser.index].hash;
    browser.onPop?.();
  }),
  reset() {
    this.entries = [{ state: null, hash: '#/vault/v1' }];
    this.index = 0;
    this.location.hash = '#/vault/v1';
    for (const f of [this.pushState, this.replaceState, this.back, this.forward]) f.mockClear();
  },
};
const pushState = browser.pushState;
/** Path in the address bar. */
const shown = () => decodeURIComponent(browser.location.hash.replace('#/vault/v1/', ''));

function setup(width = 1400) {
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v), removeItem: (k: string) => void storage.delete(k) });
  vi.stubGlobal('window', { matchMedia: () => ({ matches: width <= 820 }), innerWidth: width, dispatchEvent: vi.fn() });
  vi.stubGlobal('location', browser.location);
  vi.stubGlobal('history', browser);
  vi.stubGlobal('HashChangeEvent', class {
    constructor(readonly type: string) {}
  });
  vi.stubGlobal('document', { documentElement: { style: {}, classList: { contains: () => false } } });
}

async function makeStore(paths: [string, string][], width = 1400) {
  setup(width);
  const { createWorkspaceStore } = await import('../src/workspace/store');
  const store = createWorkspaceStore({ vault: { id: 'v1' } as any, perms: { write: true } as any, sync: { setActiveFile: vi.fn() } as any, assets: {} as any });
  store.getState().setTree(paths.map(([p, id]) => ({ path: p, type: 'file', id }) as TreeEntry));
  browser.onPop = () => {
    const p = shown();
    if (p && p !== browser.location.hash && store.getState().activePath() !== p) store.getState().followUrl(p);
  };
  return store;
}

const paths = (store: Awaited<ReturnType<typeof makeStore>>) => store.getState().tabs.map((t) => t.path);

beforeEach(() => {
  storage = new Map();
  api.touchRecent.mockReset().mockResolvedValue(undefined);
  browser.reset();
});

describe('back and forward in a tab (Q-26)', () => {
  it('opening another note remembers the one before; Zurück/Vor step through the tab', async () => {
    const store = await makeStore([['A.md', 'a'], ['B.md', 'b'], ['C.md', 'c']]);
    const s = () => store.getState();
    s().openFile('A.md');
    s().openFile('B.md');
    s().openFile('C.md');
    expect(paths(store)).toEqual(['C.md']);
    expect(s().canGo('back')).toBe(true);
    expect(s().canGo('forward')).toBe(false);
    s().goBack();
    expect(s().activePath()).toBe('B.md');
    s().goBack();
    expect(s().activePath()).toBe('A.md');
    expect(s().canGo('back')).toBe(false);
    s().goForward();
    expect(s().activePath()).toBe('B.md');
    // A new note after going back drops what was ahead.
    s().openFile('C.md');
    expect(s().canGo('forward')).toBe(false);
  });

  it('another note is a new browser history entry (push), so browser back stays in the vault', async () => {
    const store = await makeStore([['A.md', 'a'], ['B.md', 'b']]);
    store.getState().openFile('A.md');
    store.getState().openFile('B.md');
    expect(pushState.mock.calls.map((c) => c[2])).toEqual(['#/vault/v1/A.md', '#/vault/v1/B.md']);
    // The same note again or a deep link that is already in the address: no new entry.
    store.getState().openFile('B.md');
    store.getState().openFile('A.md', { url: 'replace' });
    expect(pushState).toHaveBeenCalledTimes(2);
    expect(shown()).toBe('A.md');
    expect(browser.entries).toHaveLength(3);
  });

  it('browser back to the previous note is the tab’s back step (no new entry, forward kept)', async () => {
    const store = await makeStore([['A.md', 'a'], ['B.md', 'b'], ['X.md', 'x']]);
    const s = () => store.getState();
    s().openFile('A.md');
    s().openFile('B.md');
    pushState.mockClear();
    s().followUrl('A.md');
    expect(s().activePath()).toBe('A.md');
    expect(s().canGo('forward')).toBe(true);
    expect(pushState).not.toHaveBeenCalled();
    s().followUrl('B.md');
    expect(s().activePath()).toBe('B.md');
    // Some other address (pasted link): opened like a link, without pushing another entry.
    s().followUrl('X.md');
    expect(s().activePath()).toBe('X.md');
    expect(pushState).not.toHaveBeenCalled();
  });

  it('renames move the history along, deleted files leave it', async () => {
    const store = await makeStore([['A.md', 'a'], ['B.md', 'b'], ['C.md', 'c']]);
    const s = () => store.getState();
    s().openFile('A.md');
    s().openFile('B.md');
    s().openFile('C.md');
    s().setTree([
      { path: 'Neu/A.md', type: 'file', id: 'a' },
      { path: 'C.md', type: 'file', id: 'c' },
    ] as TreeEntry[]);
    expect(s().tabs[0].back?.map((e) => e.path)).toEqual(['Neu/A.md']);
    s().goBack();
    expect(s().activePath()).toBe('Neu/A.md');
  });

  it('the same note in two tabs: a tree update keeps the active tab where it is', async () => {
    const store = await makeStore([['A.md', 'a'], ['B.md', 'b']]);
    const s = () => store.getState();
    // Tab 2 came to B from A, which is open in tab 1 as well.
    store.setState({ tabs: [{ path: 'A.md', id: 'a' }, { path: 'B.md', id: 'b', back: [{ path: 'A.md', id: 'a' }] }], active: 1 });
    s().goBack();
    expect(paths(store)).toEqual(['A.md', 'A.md']);
    s().setTree([
      { path: 'A.md', type: 'file', id: 'a' },
      { path: 'B.md', type: 'file', id: 'b' },
    ] as TreeEntry[]);
    expect(s().active).toBe(1);
  });
});

describe('reopen a closed tab (Q-27)', () => {
  it('brings the tab back at its place, with its history', async () => {
    const store = await makeStore([['A.md', 'a'], ['B.md', 'b'], ['C.md', 'c']]);
    const s = () => store.getState();
    s().openFile('A.md');
    s().openFile('B.md');
    s().openFile('C.md', { newTab: true });
    s().closeTab(0);
    expect(paths(store)).toEqual(['C.md']);
    s().restoreTab();
    expect(paths(store)).toEqual(['B.md', 'C.md']);
    expect(s().activePath()).toBe('B.md');
    expect(s().canGo('back')).toBe(true);
    expect(s().closedTabs).toEqual([]);
  });

  it('skips tabs whose file is gone and follows renames', async () => {
    const store = await makeStore([['A.md', 'a'], ['B.md', 'b'], ['C.md', 'c']]);
    const s = () => store.getState();
    s().openFile('A.md');
    s().openFile('B.md', { newTab: true });
    s().openFile('C.md', { newTab: true });
    s().closeTab(0);
    s().closeTab(0);
    s().setTree([
      { path: 'Archiv/A.md', type: 'file', id: 'a' },
      { path: 'C.md', type: 'file', id: 'c' },
    ] as TreeEntry[]);
    s().restoreTab(); // B is gone → A (renamed) comes back
    expect(paths(store)).toEqual(['Archiv/A.md', 'C.md']);
    s().restoreTab();
    expect(paths(store)).toEqual(['Archiv/A.md', 'C.md']);
  });
});

describe('recent files (Q-23) and sidebars (Q-30)', () => {
  it('opened files are remembered for the quick switcher, newest first', async () => {
    const store = await makeStore([['A.md', 'a'], ['B.md', 'b']]);
    store.getState().openFile('A.md');
    store.getState().openFile('B.md');
    store.getState().openFile('A.md');
    expect(store.getState().recentFiles()).toEqual(['A.md', 'B.md']);
    expect(JSON.parse(storage.get('vault.recent.v1@u1')!)).toEqual([{ path: 'A.md', id: 'a' }, { path: 'B.md', id: 'b' }]);
    // Renamed by another user: the entry follows its id; deleted: gone.
    store.getState().setTree([{ path: 'Neu/A.md', type: 'file', id: 'a' }] as TreeEntry[]);
    expect(store.getState().recentFiles()).toEqual(['Neu/A.md']);
  });

  it('the sidebars open as the user left them', async () => {
    let store = await makeStore([['A.md', 'a']]);
    expect([store.getState().leftOpen, store.getState().rightOpen]).toEqual([true, true]);
    store.getState().setLeft(false);
    store.getState().setRight(false);
    store = await makeStore([['A.md', 'a']]);
    expect([store.getState().leftOpen, store.getState().rightOpen]).toEqual([false, false]);
    // On a phone they start closed and are not remembered (overlays).
    store = await makeStore([['A.md', 'a']], 400);
    expect([store.getState().leftOpen, store.getState().rightOpen]).toEqual([false, false]);
    store.getState().setLeft(true);
    store = await makeStore([['A.md', 'a']]);
    expect(store.getState().leftOpen).toBe(false);
  });
});

describe('review of Paket W', () => {
  it('Zurück/Vor walk the browser history when its neighbour is that file (no new entries)', async () => {
    const store = await makeStore([['A.md', 'a'], ['B.md', 'b'], ['C.md', 'c']]);
    const s = () => store.getState();
    s().openFile('A.md');
    s().openFile('B.md');
    s().openFile('C.md');
    const length = browser.entries.length;
    s().goBack();
    expect(browser.back).toHaveBeenCalledTimes(1);
    expect(s().activePath()).toBe('B.md');
    s().goBack();
    expect(s().activePath()).toBe('A.md');
    s().goForward();
    expect(browser.forward).toHaveBeenCalledTimes(1);
    expect(s().activePath()).toBe('B.md');
    expect(browser.entries).toHaveLength(length);
    expect(shown()).toBe('B.md');
  });

  it('after a tab switch the step still lands on the right file', async () => {
    const store = await makeStore([['A.md', 'a'], ['B.md', 'b'], ['X.md', 'x']]);
    const s = () => store.getState();
    s().openFile('A.md');
    s().openFile('B.md');
    s().openFile('X.md', { newTab: true });
    s().setActive(0);
    expect(shown()).toBe('B.md');
    s().goBack();
    expect(s().activePath()).toBe('A.md');
    expect(shown()).toBe('A.md');
  });

  it('a tab switch replaces the browser entry (like Obsidian)', async () => {
    const store = await makeStore([['A.md', 'a'], ['B.md', 'b']]);
    store.getState().openFile('A.md');
    store.getState().openFile('B.md', { newTab: true });
    pushState.mockClear();
    store.getState().setActive(0);
    expect(pushState).not.toHaveBeenCalled();
    expect(shown()).toBe('A.md');
  });

  it('openFile stays in the active tab when it shows the file (same file in two tabs)', async () => {
    const store = await makeStore([['A.md', 'a']]);
    store.setState({ tabs: [{ path: 'A.md', id: 'a' }, { path: 'A.md', id: 'a' }], active: 1 });
    store.getState().openFile('A.md');
    expect(store.getState().active).toBe(1);
  });

  it('browser back to a file whose tab was just closed brings that tab back', async () => {
    const store = await makeStore([['A.md', 'a'], ['B.md', 'b'], ['C.md', 'c']]);
    const s = () => store.getState();
    s().openFile('A.md');
    s().openFile('B.md', { newTab: true });
    s().closeTab(1);
    expect(paths(store)).toEqual(['A.md']);
    s().followUrl('B.md');
    expect(paths(store)).toEqual(['A.md', 'B.md']);
    expect(s().activePath()).toBe('B.md');
    expect(s().closedTabs).toEqual([]);
    // Not closed: opened in the active tab as before.
    s().followUrl('C.md');
    expect(paths(store)).toEqual(['A.md', 'C.md']);
  });

  it('a tab switch or close back to the previous entry leaves no empty step [#A, #A]; the file left stays forward', async () => {
    const store = await makeStore([['A.md', 'a'], ['B.md', 'b']]);
    const s = () => store.getState();
    s().openFile('A.md');
    s().openFile('B.md', { newTab: true });
    expect(browser.entries.map((e) => e.hash)).toEqual(['#/vault/v1', '#/vault/v1/A.md', '#/vault/v1/B.md']);
    s().setActive(0);
    expect(browser.back).toHaveBeenCalledTimes(1);
    expect(browser.entries.map((e) => e.hash)).toEqual(['#/vault/v1', '#/vault/v1/A.md', '#/vault/v1/B.md']);
    expect(shown()).toBe('A.md');
    // And back to the second tab: forward, still no duplicate.
    s().setActive(1);
    expect(browser.forward).toHaveBeenCalledTimes(1);
    expect(shown()).toBe('B.md');
    s().closeTab(1);
    expect(shown()).toBe('A.md');
    expect(new Set(browser.entries.map((e) => e.hash)).size).toBe(browser.entries.length);
  });

  it('Q-59: back to a note renamed meanwhile walks the browser history and corrects the old address', async () => {
    const store = await makeStore([['Alpha.md', 'a'], ['Beta.md', 'b']]);
    const s = () => store.getState();
    s().openFile('Alpha.md');
    s().openFile('Beta.md');
    // Renamed elsewhere (same id).
    s().setTree([
      { path: 'Alpha neu.md', type: 'file', id: 'a' },
      { path: 'Beta.md', type: 'file', id: 'b' },
    ] as TreeEntry[]);
    const length = browser.entries.length;
    pushState.mockClear();
    s().goBack();
    expect(browser.back).toHaveBeenCalledTimes(1);
    expect(pushState).not.toHaveBeenCalled();
    expect(browser.entries).toHaveLength(length);
    expect(s().activePath()).toBe('Alpha neu.md');
    // The dead address #/…/Alpha.md was corrected in place.
    expect(shown()).toBe('Alpha neu.md');
    expect(browser.entries.map((e) => e.hash)).not.toContain('#/vault/v1/Alpha.md');
    // Forward and back again stay in line.
    s().goForward();
    expect(s().activePath()).toBe('Beta.md');
    browser.back();
    expect(s().activePath()).toBe('Alpha neu.md');
    expect(shown()).toBe('Alpha neu.md');
  });

  it('Q-59: an address of a deleted note is ignored, the view stays', async () => {
    const store = await makeStore([['Alpha.md', 'a'], ['Beta.md', 'b']]);
    const s = () => store.getState();
    s().openFile('Alpha.md');
    s().openFile('Beta.md');
    s().setTree([{ path: 'Beta.md', type: 'file', id: 'b' }] as TreeEntry[]);
    expect(s().urlTarget('Alpha.md')).toBeNull();
    s().followUrl('Alpha.md');
    expect(s().activePath()).toBe('Beta.md');
    // Browser back onto the dead address: nothing opens in its place.
    browser.back();
    expect(shown()).toBe('Alpha.md');
    expect(s().activePath()).toBe('Beta.md');
  });

  it('Q-96: a note opened through its address and renamed later: back shows it under its new name', async () => {
    const store = await makeStore([['Gamma.md', 'g'], ['Delta.md', 'd']]);
    const s = () => store.getState();
    // The browser opens #/vault/v1/Gamma.md itself (link, bookmark): an entry without our state.
    browser.pushState(null, '', '#/vault/v1/Gamma.md');
    s().followUrl('Gamma.md');
    expect((browser.state as any)?.vaultNav?.id).toBe('g');
    s().openFile('Delta.md');
    s().setTree([
      { path: 'Gamma neu.md', type: 'file', id: 'g' },
      { path: 'Delta.md', type: 'file', id: 'd' },
    ] as TreeEntry[]);
    s().goBack();
    expect(browser.back).toHaveBeenCalledTimes(1);
    expect(s().activePath()).toBe('Gamma neu.md');
    expect(shown()).toBe('Gamma neu.md');
  });

  it('Q-96: an entry that never learnt its id is still found through the renames seen in the tab history', async () => {
    const store = await makeStore([['Gamma.md', 'g'], ['Delta.md', 'd']]);
    const s = () => store.getState();
    s().openFile('Gamma.md');
    s().openFile('Delta.md');
    // The Gamma entry lost its state (made by another part of the app).
    browser.entries[browser.index - 1].state = null;
    s().setTree([
      { path: 'Gamma neu.md', type: 'file', id: 'g' },
      { path: 'Delta.md', type: 'file', id: 'd' },
    ] as TreeEntry[]);
    browser.back();
    expect(s().activePath()).toBe('Gamma neu.md');
    expect(shown()).toBe('Gamma neu.md');
  });

  it('Q-96 review: an old address never opens another file that took a freed name (A → B, B deleted, new B)', async () => {
    const store = await makeStore([['A.md', 'a'], ['X.md', 'x']]);
    const s = () => store.getState();
    s().openFile('A.md');
    s().openFile('X.md');
    browser.entries[browser.index - 1].state = null; // the #A entry knows no id
    s().setTree([{ path: 'B.md', type: 'file', id: 'a' }, { path: 'X.md', type: 'file', id: 'x' }] as TreeEntry[]);
    // B (= old A) is deleted, a foreign note is created as B.
    s().setTree([{ path: 'B.md', type: 'file', id: 'fremd' }, { path: 'X.md', type: 'file', id: 'x' }] as TreeEntry[]);
    browser.back();
    expect(shown()).toBe('A.md');
    expect(s().activePath()).toBe('X.md');
    // Renamed twice (A → B → C): found by its id, no chain needed.
    const again = await makeStore([['A.md', 'a'], ['X.md', 'x']]);
    const g = () => again.getState();
    g().openFile('A.md');
    g().openFile('X.md');
    browser.entries[browser.index - 1].state = null;
    g().setTree([{ path: 'B.md', type: 'file', id: 'a' }, { path: 'X.md', type: 'file', id: 'x' }] as TreeEntry[]);
    g().setTree([{ path: 'C.md', type: 'file', id: 'a' }, { path: 'X.md', type: 'file', id: 'x' }] as TreeEntry[]);
    browser.back();
    expect(g().activePath()).toBe('C.md');
  });
});
