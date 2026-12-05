/// <reference types="node" />
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage, type TreeEntry } from '@vault/shared';

/** Funktionsstufe 2.19, U-B: the workspace store – pinned tabs, moving and deleting several entries. */

const api = vi.hoisted(() => ({ touchRecent: vi.fn(), createEntry: vi.fn(), moveEntry: vi.fn(), deleteEntry: vi.fn(), restoreTrash: vi.fn() }));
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
  loc.hash = '#/vault/v1';
  hist.state = null;
});

describe('pinned tabs in the store', () => {
  it('a file opened while a pinned tab is active goes into a new tab; the pinned tab keeps its file', async () => {
    const store = await makeStore([f('a.md'), f('b.md'), f('c.md')]);
    const s = () => store.getState();
    s().openFile('a.md');
    s().togglePin(0);
    s().openFile('b.md');
    expect(s().tabs.map((t) => t.path)).toEqual(['a.md', 'b.md']);
    expect(s().tabs[0]!.pinned).toBe(true);
    expect(s().active).toBe(1);
    // An unpinned tab is replaced as before.
    s().openFile('c.md');
    expect(s().tabs.map((t) => t.path)).toEqual(['a.md', 'c.md']);
  });

  it('pinned survives renames from the tree, is stored with the tabs and comes back (left) after a reload', async () => {
    let store = await makeStore([f('a.md', 'A'), f('b.md', 'B')]);
    store.getState().openFile('a.md');
    store.getState().openFile('b.md', { newTab: true });
    store.getState().togglePin(1);
    expect(store.getState().tabs.map((t) => t.path)).toEqual(['b.md', 'a.md']);
    store.getState().setTree([f('a.md', 'A'), f('neu.md', 'B')]);
    expect(store.getState().tabs[0]).toMatchObject({ path: 'neu.md', pinned: true });
    expect((await savedTabs()).tabs[0]).toMatchObject({ path: 'neu.md', pinned: true });
    // A stored list with a pinned tab further right (older client, hand edit): pinned ones go left.
    store = await makeStore([f('a.md', 'A'), f('neu.md', 'B')], { tabs: [{ path: 'a.md', id: 'A' }, { path: 'neu.md', id: 'B', pinned: true }], active: 0 });
    expect(store.getState().tabs.map((t) => t.path)).toEqual(['neu.md', 'a.md']);
    expect(store.getState().activePath()).toBe('a.md');
  });

  it('"Andere/Alle Tabs schließen" keep pinned tabs, and the closed ones can be restored (pinned flag included)', async () => {
    const store = await makeStore([f('a.md'), f('b.md'), f('c.md'), f('d.md')]);
    const s = () => store.getState();
    s().openFile('a.md');
    for (const p of ['b.md', 'c.md', 'd.md']) s().openFile(p, { newTab: true });
    s().togglePin(1); // b
    expect(s().tabs.map((t) => t.path)).toEqual(['b.md', 'a.md', 'c.md', 'd.md']);
    s().closeTabs('others', 2);
    expect(s().tabs.map((t) => t.path)).toEqual(['b.md', 'c.md']);
    expect(s().activePath()).toBe('c.md');
    s().closeTabs('all', 0);
    expect(s().tabs.map((t) => t.path)).toEqual(['b.md']);
    s().restoreTab();
    expect(s().tabs.map((t) => t.path)).toEqual(['b.md', 'c.md']);
    // Several closed at once come back in their old order (Prüfer U-B).
    s().openFile('a.md', { newTab: true });
    s().openFile('d.md', { newTab: true });
    expect(s().tabs.map((t) => t.path)).toEqual(['b.md', 'c.md', 'a.md', 'd.md']);
    s().closeTabs('all', 0);
    s().restoreTab();
    s().restoreTab();
    s().restoreTab();
    expect(s().tabs.map((t) => t.path)).toEqual(['b.md', 'c.md', 'a.md', 'd.md']);
    s().closeTabs('others', 2);
    expect(s().tabs.map((t) => t.path)).toEqual(['b.md', 'a.md']);
    s().restoreTab();
    s().restoreTab();
    expect(s().tabs.map((t) => t.path)).toEqual(['b.md', 'c.md', 'a.md', 'd.md']);
    // A pinned tab closed explicitly comes back pinned and on the left.
    s().closeTab(0);
    s().restoreTab();
    expect(s().tabs[0]).toMatchObject({ path: 'b.md', pinned: true });
  });

  it('moveTab reorders within the group and is stored', async () => {
    const store = await makeStore([f('a.md'), f('b.md'), f('c.md')]);
    const s = () => store.getState();
    s().openFile('a.md');
    s().openFile('b.md', { newTab: true });
    s().openFile('c.md', { newTab: true });
    s().moveTab(2, 0);
    expect(s().tabs.map((t) => t.path)).toEqual(['c.md', 'a.md', 'b.md']);
    expect(s().activePath()).toBe('c.md');
    expect((await savedTabs()).tabs.map((t: { path: string }) => t.path)).toEqual(['c.md', 'a.md', 'b.md']);
    s().togglePin(2); // b → pinned, first
    s().moveTab(0, 2);
    expect(s().tabs.map((t) => t.path)).toEqual(['b.md', 'c.md', 'a.md']);
  });
});

describe('moving several entries', () => {
  const tree = () => [d('A'), f('A/a.md'), d('B'), f('B/b.md'), f('eins.md'), d('Ziel'), f('Ziel/Notiz.md')];
  it('one request per entry through the usual route (links, protections per file); inside a selected folder nothing extra', async () => {
    const store = await makeStore(tree());
    api.moveEntry.mockResolvedValue({});
    const moved = await store.getState().moveMany(['A', 'A/a.md', 'eins.md', 'Ziel/Notiz.md'], 'Ziel');
    expect(api.moveEntry.mock.calls).toEqual([
      ['v1', 'A', 'Ziel/A'],
      ['v1', 'eins.md', 'Ziel/eins.md'],
    ]);
    expect(moved).toEqual(['A', 'eins.md']);
    expect(ui.toast).not.toHaveBeenCalled();
  });

  it('a conflict refuses before the first step; a server error midway is reported with what worked', async () => {
    const store = await makeStore([...tree(), f('Ziel/eins.md')]);
    await store.getState().moveMany(['A', 'eins.md'], 'Ziel');
    expect(api.moveEntry).not.toHaveBeenCalled();
    expect(ui.toast).toHaveBeenCalledWith('Im Zielordner gibt es bereits einen Eintrag mit dem Namen „eins.md“.', 'error');
    ui.toast.mockReset();
    api.moveEntry.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('Gesperrt'));
    const moved = await store.getState().moveMany(['A', 'B'], 'Ziel');
    expect(moved).toEqual(['A']);
    expect(ui.toast).toHaveBeenCalledWith('1 von 2 Elementen verschoben. „B“: Gesperrt', 'error', 12_000);
  });

  it('read-protected content stays within its protection (S-61) – for the whole selection, before any step', async () => {
    const store = await makeStore(tree());
    store.getState().setProtections([{ id: 'p', path: 'B', isFolder: true, lockRead: true, unlocked: true } as any]);
    await store.getState().moveMany(['A', 'B/b.md'], 'Ziel');
    expect(api.moveEntry).not.toHaveBeenCalled();
    expect(ui.toast.mock.calls[0]![0]).toMatch(/^b\.md: Lesegeschützte Inhalte lassen sich nur innerhalb ihres Schutzes verschieben/);
  });
});

describe('deleting several entries', () => {
  const tree = () => [d('A'), f('A/a.md'), f('A/b.md'), f('eins.md'), f('zwei.md')];
  it('one confirmation, one request per entry, one "Rückgängig" that restores all of them', async () => {
    const store = await makeStore(tree());
    ui.confirm.mockResolvedValue(true);
    api.deleteEntry.mockImplementation(async (_v: string, p: string) => ({ ok: true, trash: `trash-${p}` }));
    api.restoreTrash.mockResolvedValue({ ok: true });
    expect(await store.getState().removeMany(['A', 'A/a.md', 'eins.md'])).toBe(true);
    expect(ui.confirm).toHaveBeenCalledTimes(1);
    expect(ui.confirm.mock.calls[0]![0]).toMatchObject({ title: '2 Elemente löschen?', message: '2 Elemente (3 Dateien) werden in den Papierkorb (.trash) des Vaults verschoben.' });
    expect(api.deleteEntry.mock.calls.map((c) => c[1])).toEqual(['A', 'eins.md']);
    const [msg, kind, , action] = ui.toast.mock.calls.at(-1)!;
    expect([msg, kind, action.label]).toEqual(['2 Elemente gelöscht', 'success', 'Rückgängig']);
    action.run();
    await vi.waitFor(() => expect(api.restoreTrash).toHaveBeenCalledTimes(2));
    expect(api.restoreTrash.mock.calls.map((c) => c[1])).toEqual(['trash-eins.md', 'trash-A']);
  });

  it('cancelled: nothing; locked: a hint before asking; partly failed: what worked, the first error, undo for the rest', async () => {
    const store = await makeStore(tree());
    ui.confirm.mockResolvedValue(false);
    expect(await store.getState().removeMany(['eins.md', 'zwei.md'])).toBe(false);
    expect(api.deleteEntry).not.toHaveBeenCalled();
    store.getState().setProtections([{ id: 'p', path: 'zwei.md', isFolder: false, lockRead: false } as any]);
    ui.confirm.mockClear();
    expect(await store.getState().removeMany(['eins.md', 'zwei.md'])).toBe(false);
    expect(ui.confirm).not.toHaveBeenCalled();
    expect(ui.toast).toHaveBeenCalledWith('„zwei.md“ ist gesperrt – zum Löschen bitte zuerst entsperren.', 'error');
    store.getState().setProtections([]);
    ui.confirm.mockResolvedValue(true);
    api.deleteEntry.mockResolvedValueOnce({ ok: true, trash: 't1' }).mockRejectedValueOnce(new Error('Nicht gefunden'));
    expect(await store.getState().removeMany(['eins.md', 'zwei.md'])).toBe(true);
    const [msg, kind, , action] = ui.toast.mock.calls.at(-1)!;
    expect([msg, kind]).toEqual(['1 von 2 Elementen gelöscht. „zwei.md“: Nicht gefunden', 'error']);
    expect(action.label).toBe('Rückgängig');
  });

  it('the confirmation names read-protected content that cannot come back', async () => {
    const { deleteManyMessage } = await import('../src/workspace/store');
    expect(deleteManyMessage(['A', 'eins.md'], 3, false, [{ path: 'a/geheim.md', lockRead: true } as any])).toMatch(/Lesegeschützte Inhalte darin lassen sich danach nicht wiederherstellen/);
    expect(deleteManyMessage(['A', 'eins.md'], 1, true, [])).toBe('2 Elemente (1 Datei) werden endgültig gelöscht. Notizen bleiben im Versionsverlauf unter „Gelöschte Dateien“.');
  });
});
