/// <reference types="node" />
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { setLanguage, type TaskDTO, type TreeEntry } from '@vault/shared';
import { addDays, dueLabel, groupTasks, isOverdue, lockedProtections, noteLabel, statusLabel, taskToggleChange, withStatus } from '../src/workspace/tasks-view';
import { isViewPath, TASKS_VIEW, viewTitle } from '../src/workspace/view-tabs';

/** 2.19 (U-T): logic of the task overview – groups, dates, the change a click makes, the view tab in the store. */

const api = vi.hoisted(() => ({ touchRecent: vi.fn(), createEntry: vi.fn() }));
const toasts = vi.hoisted(() => [] as string[]);
vi.mock('../src/lib/connection', () => ({ api, IS_NATIVE: false }));
vi.mock('../src/lib/router', () => ({
  navigate: vi.fn(),
  routeHref: (r: { vaultId: string; path: string | null }) => `#/vault/${r.vaultId}${r.path ? '/' + encodeURIComponent(r.path) : ''}`,
}));
vi.mock('../src/lib/store', () => ({ toast: vi.fn((m: string) => toasts.push(m)), toastError: vi.fn(), useApp: { getState: () => ({ info: null, user: { id: 'u1' } }) } }));
vi.mock('../src/components/ui', () => ({ confirm: vi.fn(), prompt: vi.fn(), EmptyState: () => null }));
vi.mock('../src/lib/settings', () => ({ settingsNow: () => ({ files: { confirmDelete: true }, hotkeys: {}, editor: {} }) }));

beforeAll(() => setLanguage('de'));

const task = (o: Partial<TaskDTO>): TaskDTO => ({ path: 'A.md', line: 0, status: ' ', text: 'x', due: null, tags: [], ...o });
const TODAY = '2026-10-29';

describe('groups and due dates', () => {
  it('by note: one group per note in the server order, titled with folders', () => {
    const g = groupTasks([task({ path: 'Einkauf.md' }), task({ path: 'Einkauf.md', line: 1 }), task({ path: 'Tagebuch/2026-10-28.md' })], 'note', TODAY);
    expect(g.map((x) => [x.title, x.path, x.tasks.length])).toEqual([
      ['Einkauf', 'Einkauf.md', 2],
      ['Tagebuch / 2026-10-28', 'Tagebuch/2026-10-28.md', 1],
    ]);
    expect(noteLabel('A/B/C.md')).toBe('A / B / C');
  });

  it('by date: overdue first, then each day (today, tomorrow by name), the ones without a date last', () => {
    const tasks = [task({ due: '2026-10-20' }), task({ due: '2026-10-28' }), task({ due: TODAY }), task({ due: '2026-10-30' }), task({ due: '2026-11-05' }), task({ due: null })];
    const g = groupTasks(tasks, 'due', TODAY);
    expect(g.map((x) => [x.key, x.tasks.length])).toEqual([
      ['over', 2],
      ['d:2026-10-29', 1],
      ['d:2026-10-30', 1],
      ['d:2026-11-05', 1],
      ['none', 1],
    ]);
    expect(g.map((x) => x.title).slice(0, 3)).toEqual(['Überfällig', 'Heute', 'Morgen']);
    expect(g[0].overdue).toBe(true);
    expect(g[3].title).toMatch(/5\. November/);
    expect(g[4].title).toBe('Ohne Datum');
  });

  it('due labels and overdue (open tasks only)', () => {
    expect([TODAY, '2026-10-30', '2026-10-28'].map((d) => dueLabel(d, TODAY))).toEqual(['heute', 'morgen', 'gestern']);
    expect(dueLabel('2026-11-02', TODAY)).toMatch(/^2\. Nov/);
    expect(dueLabel('2027-01-02', TODAY)).toMatch(/2027/);
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(isOverdue(task({ due: '2026-10-28' }), TODAY)).toBe(true);
    expect(isOverdue(task({ due: '2026-10-28', status: 'x' }), TODAY)).toBe(false);
    expect(isOverdue(task({ due: TODAY }), TODAY)).toBe(false);
    setLanguage('en');
    expect(dueLabel(TODAY, TODAY)).toBe('today');
    expect(groupTasks([task({ due: '2026-10-01' })], 'due', TODAY)[0].title).toBe('Overdue');
    setLanguage('de');
  });

  it('status labels for in progress, cancelled and other characters', () => {
    expect([' ', 'x', '/', '-', '?'].map(statusLabel)).toEqual([null, null, 'In Arbeit', 'Abgebrochen', '[?]']);
  });
});

describe('the change a click makes', () => {
  const text = '# Liste\n- [ ] Eins\n  - [/] Zwei\n> - [x] Drei\n';
  it('ticks open and in-progress tasks, opens done ones again', () => {
    expect(taskToggleChange(text, task({ line: 1, text: 'Eins' }))).toEqual({ offset: 11, insert: 'x' });
    expect(taskToggleChange(text, task({ line: 2, text: 'Zwei', status: '/' }))).toEqual({ offset: 24, insert: 'x' });
    expect(taskToggleChange(text, task({ line: 3, text: 'Drei', status: 'x' }))).toEqual({ offset: 37, insert: ' ' });
  });
  it('finds a task that moved; nothing when it is gone or already in the wanted state', () => {
    expect(taskToggleChange('neu\n' + text, task({ line: 1, text: 'Eins' }))?.offset).toBe(15);
    expect(taskToggleChange(text, task({ line: 1, text: 'Anders' }))).toBeNull();
    // Ticked elsewhere meanwhile: the click wanted "done" – it is done already.
    expect(taskToggleChange(text.replace('[ ] Eins', '[x] Eins'), task({ line: 1, text: 'Eins' }))).toBeNull();
  });
  it('the list shows the new state at once', () => {
    const list = [task({ line: 0 }), task({ line: 1 })];
    expect(withStatus(list, { path: 'A.md', line: 1 }, 'x').map((x) => x.status)).toEqual([' ', 'x']);
  });
  it('read-locked protections are listed for the unlock line', () => {
    expect(lockedProtections([{ path: 'Tresor' }, { path: 'Offen.md' }], (p) => p === 'Tresor')).toEqual([{ path: 'Tresor' }]);
  });
});

/* ---------------- the view tab in the workspace store ---------------- */

let storage: Map<string, string>;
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
  back: vi.fn(() => {
    browser.index--;
    browser.location.hash = browser.entries[browser.index].hash;
  }),
  forward: vi.fn(() => {
    browser.index++;
    browser.location.hash = browser.entries[browser.index].hash;
  }),
};

async function makeStore(sync: Record<string, unknown> = {}) {
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v), removeItem: (k: string) => void storage.delete(k) });
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false }), innerWidth: 1400, dispatchEvent: vi.fn() });
  vi.stubGlobal('location', browser.location);
  vi.stubGlobal('history', browser);
  vi.stubGlobal('HashChangeEvent', class {
    constructor(readonly type: string) {}
  });
  vi.stubGlobal('document', { documentElement: { style: {}, classList: { contains: () => false } } });
  const { createWorkspaceStore } = await import('../src/workspace/store');
  const setActiveFile = vi.fn();
  const store = createWorkspaceStore({ vault: { id: 'v1' } as any, perms: { write: true } as any, sync: { setActiveFile, ...sync } as any, assets: {} as any });
  store.getState().setTree([{ path: 'A.md', type: 'file', id: 'fa' } as TreeEntry, { path: 'B.md', type: 'file', id: 'fb' } as TreeEntry]);
  return { store, setActiveFile };
}

beforeEach(() => {
  storage = new Map();
  api.touchRecent.mockReset().mockResolvedValue(undefined);
  browser.entries = [{ state: null, hash: '#/vault/v1' }];
  browser.index = 0;
  browser.location.hash = '#/vault/v1';
  toasts.length = 0;
});

describe('view tab', () => {
  it('is a reserved path no file can have, with a title', () => {
    expect(isViewPath(TASKS_VIEW)).toBe(true);
    expect(isViewPath(':unbekannt')).toBe(false);
    expect(isViewPath('tasks.md')).toBe(false);
    expect(viewTitle(TASKS_VIEW)).toBe('Aufgaben');
  });

  it('opens as a tab with its own address, survives tree updates, keeps its place in the history, not in presence or recents', async () => {
    const { store, setActiveFile } = await makeStore();
    const s = () => store.getState();
    s().openFile('A.md');
    s().openFile(TASKS_VIEW, { newTab: true });
    expect(s().tabs.map((t) => t.path)).toEqual(['A.md', TASKS_VIEW]);
    expect(browser.location.hash).toBe('#/vault/v1/%3Atasks');
    expect(setActiveFile).toHaveBeenLastCalledWith(null);
    // A second "open" goes to the tab that is there.
    s().setActive(0);
    s().openFile(TASKS_VIEW, { newTab: true });
    expect([s().tabs.length, s().active]).toEqual([2, 1]);
    // The tree changes (a file deleted elsewhere): the view tab stays.
    s().setTree([{ path: 'A.md', type: 'file', id: 'fa' } as TreeEntry]);
    expect(s().tabs.map((t) => t.path)).toEqual(['A.md', TASKS_VIEW]);
    // A note opened in the view's tab: back leads to the view again (its history entry survives the tree).
    s().setTree([{ path: 'A.md', type: 'file', id: 'fa' } as TreeEntry, { path: 'C.md', type: 'file', id: 'fc' } as TreeEntry]);
    s().openFile('C.md');
    expect(s().tabs.map((t) => t.path)).toEqual(['A.md', 'C.md']);
    s().setTree([{ path: 'A.md', type: 'file', id: 'fa' } as TreeEntry, { path: 'C.md', type: 'file', id: 'fc' } as TreeEntry, { path: 'D.md', type: 'file', id: 'fd' } as TreeEntry]);
    expect(s().canGo('back')).toBe(true);
    s().goBack({ url: 'replace' });
    expect(s().activePath()).toBe(TASKS_VIEW);
    expect(s().recentFiles()).not.toContain(TASKS_VIEW);
    expect(s().urlTarget(TASKS_VIEW)).toBe(TASKS_VIEW);
    expect(s().urlTarget(':alt')).toBeNull();
  });

  it('closes and comes back with "Geschlossenen Tab wiederherstellen"; restored after a reload', async () => {
    const { store } = await makeStore();
    const s = () => store.getState();
    s().openFile('A.md');
    s().openFile(TASKS_VIEW, { newTab: true });
    s().closeTab(1);
    expect(s().tabs.map((t) => t.path)).toEqual(['A.md']);
    s().restoreTab();
    expect(s().tabs.map((t) => t.path)).toEqual(['A.md', TASKS_VIEW]);
    const again = await makeStore();
    expect(again.store.getState().tabs.map((t) => t.path)).toEqual(['A.md', TASKS_VIEW]);
  });
});

describe('ticking through the realtime document', () => {
  /** A handle like DocHandle: a Y.Doc, synced, with the editor's undo manager when the note is open. */
  function handle(text: string, opts: { readOnly?: boolean; editorOpen?: boolean } = {}) {
    const doc = new Y.Doc();
    const ytext = doc.getText('content');
    ytext.insert(0, text);
    const h: any = { doc, text: ytext, synced: true, error: null, readOnly: !!opts.readOnly, unavailable: false, subscribe: () => () => {} };
    if (opts.editorOpen) h.undoManager = new Y.UndoManager(ytext);
    return h;
  }

  async function storeWith(h: any, opts: { write?: boolean; locked?: boolean } = {}) {
    const acquire = vi.fn(() => h);
    const release = vi.fn();
    const { store } = await makeStore({ acquire, release });
    store.setState({ perms: { write: opts.write ?? true } as any });
    if (opts.locked) store.setState({ lockOf: () => ({ applying: [], write: true, read: false, next: null }) } as any);
    return { store, acquire, release };
  }

  it('one transaction, one undo step in an open editor; the handle is released', async () => {
    const { toggleTaskInNote } = await import('../src/workspace/TasksView');
    const h = handle('- [ ] Eins\n- [ ] Zwei', { editorOpen: true });
    // Typing just before: the toggle must not merge with it into one undo step.
    h.text.insert(h.text.length, ' getippt');
    let transactions = 0;
    h.doc.on('afterTransaction', () => transactions++);
    const { store, acquire, release } = await storeWith(h);
    expect(await toggleTaskInNote(store, task({ path: 'A.md', line: 0, text: 'Eins' }))).toBe('x');
    expect(h.text.toString()).toBe('- [x] Eins\n- [ ] Zwei getippt');
    expect(transactions).toBe(1);
    expect([acquire.mock.calls.length, release.mock.calls.length]).toEqual([1, 1]);
    h.undoManager.undo();
    expect(h.text.toString()).toBe('- [ ] Eins\n- [ ] Zwei getippt');
  });

  it('nothing written read-only, write-locked, without write access or when the task changed', async () => {
    const { toggleTaskInNote } = await import('../src/workspace/TasksView');
    for (const [h, opts] of [
      [handle('- [ ] Eins', { readOnly: true }), {}],
      [handle('- [ ] Eins'), { locked: true }],
      [handle('- [ ] Eins'), { write: false }],
      [handle('- [ ] Anders'), {}],
    ] as const) {
      const { store } = await storeWith(h, opts);
      expect(await toggleTaskInNote(store, task({ path: 'A.md', line: 0, text: 'Eins' }))).toBeNull();
      expect(h.text.toString()).not.toContain('[x]');
    }
    expect(toasts).toHaveLength(4);
  });
});
