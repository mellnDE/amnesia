/// <reference types="node" />
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { setLanguage, type ProtectionDTO, type TreeEntry } from '@vault/shared';

/** W4-B (2.18.2, Welle 4): file tree and trash – spellings, locked entries, partial copies, roles, F2 (Q-113…Q-121, Q-134). */

const api = vi.hoisted(() => ({
  touchRecent: vi.fn(),
  createEntry: vi.fn(),
  upload: vi.fn(),
  moveEntry: vi.fn(),
  readText: vi.fn(),
  blob: vi.fn(),
  deleteEntry: vi.fn(),
  restoreTrash: vi.fn(),
  rawPath: (id: string, p: string) => `/vaults/${id}/raw?path=${p}`,
}));
const ui = vi.hoisted(() => ({ toast: vi.fn(), toastError: vi.fn(), confirm: vi.fn() }));
vi.mock('../src/lib/connection', () => ({ api, IS_NATIVE: false }));
vi.mock('../src/lib/router', () => ({ navigate: vi.fn(), routeHref: () => '#/vault/v1' }));
vi.mock('../src/lib/store', () => ({ toast: ui.toast, toastError: ui.toastError, dismissToast: vi.fn(), useApp: { getState: () => ({ info: null, user: { id: 'u1' } }) } }));
vi.mock('../src/components/ui', () => ({ confirm: ui.confirm, prompt: vi.fn() }));
vi.mock('../src/lib/settings', () => ({ settingsNow: () => ({ files: { confirmDelete: true }, hotkeys: {}, editor: {} }), useSettings: () => undefined }));

const SRC = path.resolve(new URL('.', import.meta.url).pathname, '../src');
const source = (file: string) => fs.readFileSync(path.join(SRC, file), 'utf8');

beforeAll(() => setLanguage('de'));

function stubBrowser() {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v), removeItem: (k: string) => void storage.delete(k) });
  vi.stubGlobal('window', { matchMedia: () => ({ matches: false }), innerWidth: 1400, dispatchEvent: vi.fn() });
  vi.stubGlobal('location', { hash: '#/vault/v1' });
  vi.stubGlobal('history', { state: null, pushState: vi.fn(), replaceState: vi.fn() });
  vi.stubGlobal('document', { documentElement: { style: {}, classList: { contains: () => false } } });
}

async function makeStore(entries: Partial<TreeEntry>[], protections: ProtectionDTO[] = []) {
  stubBrowser();
  const { createWorkspaceStore } = await import('../src/workspace/store');
  const store = createWorkspaceStore({ vault: { id: 'v1' } as any, perms: { write: true } as any, sync: { setActiveFile: vi.fn() } as any, assets: {} as any });
  store.getState().setTree(entries as TreeEntry[]);
  store.setState({ protections, protectionsLoaded: true } as any);
  return store;
}

const prot = (p: string, o: Partial<ProtectionDTO> = {}): ProtectionDTO => ({ id: p, path: p, isFolder: false, lockRead: false, unlocked: false, unlockedUntil: null, createdAt: '', ...o });
const toasts = () => ui.toast.mock.calls.map((c) => String(c[0]));

beforeEach(() => {
  for (const f of [api.createEntry, api.upload, api.moveEntry, api.readText, api.blob, api.deleteEntry, api.restoreTrash, ui.toast, ui.toastError, ui.confirm]) f.mockReset();
});

describe('Q-114: pasting in the tree when a name is taken in another spelling', () => {
  it('"Notiz.md" next to "notiz.md" becomes "Notiz 1.md" (folded like the server), folders "Name 1"', async () => {
    const { copySteps, freePath } = await import('../src/workspace/paste-files');
    const entries = new Map<string, { type: 'file' | 'folder' }>([
      ['A', { type: 'folder' }],
      ['A/Notiz.md', { type: 'file' }],
      ['B', { type: 'folder' }],
      ['B/notiz.md', { type: 'file' }],
      ['C', { type: 'folder' }],
      ['C/a', { type: 'folder' }],
    ]);
    expect(copySteps(entries, 'A/Notiz.md', 'B')).toEqual([{ from: 'A/Notiz.md', to: 'B/Notiz 1.md', type: 'file' }]);
    // A folder "A" into "C" where "a" exists.
    expect(copySteps(entries, 'A', 'C')[0]).toEqual({ from: null, to: 'C/A 1', type: 'folder' });
    expect(freePath(['x/Ü.md'], 'x/ü.md')).toBe('x/ü 1.md');
    expect(freePath(['x/Ü.md'.normalize('NFD')], 'x/Ü.md')).toBe('x/Ü 1.md');
    expect(freePath([], 'x/a.md')).toBe('x/a.md');
  });
});

describe('Q-134: pasted images never get lost to a taken name', () => {
  it('a 409 (pasted in the same second, a tree not up to date) retries with " 1"; "GROSS.png" next to "gross.png" gets " 1" right away', async () => {
    const store = await makeStore([{ path: 'Bilder', type: 'folder' }, { path: 'Bilder/gross.png', type: 'file' }]);
    api.upload.mockRejectedValueOnce(Object.assign(new Error('Datei existiert bereits'), { status: 409 })).mockResolvedValue({});
    const a = new File([new Uint8Array([1])], 'Foto.png', { type: 'image/png' });
    const b = new File([new Uint8Array([2])], 'GROSS.png', { type: 'image/png' });
    const done = await store.getState().upload([a, b], 'Bilder');
    expect(done).toEqual(['Bilder/Foto 1.png', 'Bilder/GROSS 1.png']);
    expect(api.upload.mock.calls.map((c) => c[1])).toEqual(['Bilder/Foto.png', 'Bilder/Foto 1.png', 'Bilder/GROSS 1.png']);
    expect(ui.toastError).not.toHaveBeenCalled();
  });

  it('other errors are shown and not retried', async () => {
    const store = await makeStore([]);
    api.upload.mockRejectedValue(Object.assign(new Error('kaputt'), { status: 500 }));
    expect(await store.getState().upload([new File([new Uint8Array([1])], 'x.png', { type: 'image/png' })], '')).toEqual([]);
    expect(api.upload).toHaveBeenCalledTimes(1);
    expect(ui.toastError).toHaveBeenCalledTimes(1);
  });
});

describe('Q-115: locked entries in the tree say so', () => {
  it('Mod+C on a locked entry: a hint, and the entry copied before is forgotten (Mod+V does not paste it)', async () => {
    const { copyRefusal, rememberCopied, treePasteSource } = await import('../src/workspace/paste-files');
    rememberCopied('Alt.md', false);
    expect(copyRefusal({ exists: true, lockedRead: true })).toBe('Gesperrt – bitte zuerst entsperren.');
    expect(treePasteSource(null, () => true)).toBeNull();
    rememberCopied('Alt.md', false);
    expect(copyRefusal({ exists: true, lockedRead: false })).toBeNull();
    expect(treePasteSource(null, () => true)).toEqual({ path: 'Alt.md' });
    expect(copyRefusal({ exists: false, lockedRead: false })).toBe('');
  });

  it('F2 / double click on a locked entry: a hint; without write access nothing', async () => {
    const { renameRefusal } = await import('../src/workspace/tree-rename');
    expect(renameRefusal({ canWrite: true, locked: true })).toBe('Gesperrt – bitte zuerst entsperren.');
    expect(renameRefusal({ canWrite: true, locked: false })).toBeNull();
    expect(renameRefusal({ canWrite: false, locked: true })).toBeNull();
  });

  it('the tree uses the hints (copy, paste into a locked folder, F2, double click)', () => {
    const tree = source('workspace/FileTree.tsx');
    expect(tree).toContain('copyRefusal({ exists: st.entries.has(path), lockedRead: st.lockOf(path).read })');
    expect(tree).toContain("if (folder && st.lockOf(folder).write) return toast(lockedFolderHint(), 'error'), true;");
    expect(tree).toContain('const refused = renameRefusal({ canWrite: st.perms.write, locked: st.lockOf(path).write });');
    expect(tree).toContain('const refused = !touch.current && renameRefusal({ canWrite: perms.write, locked: lock.write });');
  });
});

describe('Q-117: a folder copy that stops half-way', () => {
  it('says what was copied instead of leaving a silent partial copy', async () => {
    const store = await makeStore([
      { path: 'Quelle', type: 'folder' },
      { path: 'Quelle/a.md', type: 'file', size: 1 },
      { path: 'Quelle/b.md', type: 'file', size: 1 },
      { path: 'Ziel', type: 'folder' },
    ]);
    api.readText.mockResolvedValue('x');
    api.createEntry.mockResolvedValueOnce({}).mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('Netzwerkfehler'));
    expect(await store.getState().pasteIntoFolder('Ziel', { path: 'Quelle' })).toEqual([]);
    expect(ui.toastError).toHaveBeenCalledTimes(1);
    expect(toasts()).toContain('Nur teilweise kopiert: „Ziel/Quelle“ enthält 1 von 2 Dateien.');
  });

  it('a failing first step (the folder itself) leaves nothing behind and says nothing more', async () => {
    const store = await makeStore([{ path: 'Q', type: 'folder' }, { path: 'Q/a.md', type: 'file', size: 1 }]);
    api.createEntry.mockRejectedValue(new Error('nein'));
    await store.getState().pasteIntoFolder('', { path: 'Q' });
    expect(toasts().some((t) => t.startsWith('Nur teilweise'))).toBe(false);
  });
});

describe('Q-120: dragging into a locked folder', () => {
  it('checks before asking the server, with the matching hint', async () => {
    const { moveLockProblem } = await import('../src/workspace/tree-keys');
    const locked = new Set(['Tresor', 'Tresor/x.md', 'Gesperrt.md']);
    const lockOf = (p: string) => ({ write: locked.has(p) });
    expect(moveLockProblem(lockOf, [], 'a.md', 'Tresor')).toBe('Der Zielordner ist gesperrt – bitte zuerst entsperren.');
    expect(moveLockProblem(lockOf, [], 'Gesperrt.md', 'Ordner')).toBe('Gesperrt – bitte zuerst entsperren.');
    expect(moveLockProblem(lockOf, [{ path: 'Mappe/geheim.md', unlocked: false }], 'mappe', 'Ordner')).toBe('Enthält gesperrte Inhalte – bitte zuerst entsperren.');
    expect(moveLockProblem(lockOf, [{ path: 'Mappe/geheim.md', unlocked: true }], 'Mappe', 'Ordner')).toBeNull();
    expect(moveLockProblem(lockOf, [], 'a.md', '')).toBeNull();
  });

  it('the store does not send the move', async () => {
    const store = await makeStore([{ path: 'Tresor', type: 'folder' }, { path: 'a.md', type: 'file' }], [prot('Tresor', { isFolder: true })]);
    await store.getState().move('a.md', 'Tresor');
    expect(api.moveEntry).not.toHaveBeenCalled();
    expect(toasts()).toContain('Der Zielordner ist gesperrt – bitte zuerst entsperren.');
  });
});

describe('Q-113: the delete confirmation for read-protected content', () => {
  it('names what cannot come back: the entry itself, or only the protected parts inside a folder', async () => {
    const { deleteMessage } = await import('../src/workspace/store');
    setLanguage('de');
    const read = (p: string, isFolder = false) => prot(p, { lockRead: true, isFolder, unlocked: true });
    expect(deleteMessage('Mappe', 2, false, [read('mappe/Brief.md')])).toContain('Lesegeschützte Inhalte darin lassen sich danach nicht wiederherstellen, alles andere schon.');
    expect(deleteMessage('Tresor', 2, false, [read('Tresor', true)])).toContain('Der Ordner ist lesegeschützt und lässt sich danach nicht wiederherstellen.');
    expect(deleteMessage('Brief.md', null, false, [read('Brief.md')])).toContain('Die Notiz ist lesegeschützt und lässt sich danach nicht wiederherstellen.');
    // Write protections come back with the entry (Q-112): no warning.
    expect(deleteMessage('Mappe', 2, false, [prot('Mappe/Vorlage.md')])).toBe('„Mappe“ und die 2 Dateien darin werden in den Papierkorb (.trash) des Vaults verschoben.');
  });
});

describe('Q-118: readers are offered only what they may do', () => {
  it('no "Kopieren" in the tree, no restoring deleted files, no sharing in the palette', () => {
    const tree = source('workspace/FileTree.tsx');
    expect(tree).toMatch(/if \(perms\.write\) items\.push\(\{ label: t\('Kopieren'\)/);
    expect(tree).toContain('if (!path || !perms.write) return;');
    const cmds = source('workspace/commands.ts');
    expect(cmds).toMatch(/w && \{ id: 'history\.deleted'/);
    expect(cmds).toMatch(/\(s\.perms\.share \|\| s\.perms\.settings\) && \{ id: 'vault\.members'/);
  });
});

describe('Q-121: F2 renames the current file (Obsidian)', () => {
  it('is the default of "Aktuelle Datei umbenennen" and collides with no other default', async () => {
    const { DEFAULT_HOTKEYS, normalizeSpec } = await import('../src/lib/hotkeys');
    expect(DEFAULT_HOTKEYS['file.rename']).toBe('F2');
    const same = Object.entries(DEFAULT_HOTKEYS).filter(([id, spec]) => id !== 'file.rename' && normalizeSpec(spec) === 'F2');
    expect(same).toEqual([]);
    const cmds = source('workspace/commands.ts');
    const catalog = source('lib/command-catalog.ts');
    expect(catalog).toContain("{ id: 'file.rename', name: t('Aktuelle Datei umbenennen'), hotkey: DEFAULT_HOTKEYS['file.rename'] }");
    expect(cmds).toContain("hotkey: DEFAULT_HOTKEYS['file.rename'], run: () => renameCurrent(s, path)");
    // On a tree row the tree renames that entry and prevents the default: the global shortcut stays out.
    expect(cmds).toContain("if (e.defaultPrevented && c.id === 'file.rename') return;");
  });
});

describe('Prüfer W4-B′ (client)', () => {
  it('K-2: delete and "Rückgängig" say that read-protected parts stay gone', async () => {
    const store = await makeStore([{ path: 'Mappe', type: 'folder' }, { path: 'Mappe/Offen.md', type: 'file' }]);
    ui.confirm.mockResolvedValue(true);
    api.deleteEntry.mockResolvedValue({ ok: true, trash: 'Mappe', sealedParts: 1 });
    api.restoreTrash.mockResolvedValue({ ok: true, path: 'Mappe' });
    expect(await store.getState().remove('Mappe')).toBe(true);
    const [text, , , action] = ui.toast.mock.calls.at(-1)!;
    expect(text).toBe('„Mappe“ gelöscht – der lesegeschützte Teil darin lässt sich nicht wiederherstellen.');
    action.run();
    await new Promise((r) => setTimeout(r, 0));
    expect(toasts().at(-1)).toBe('„Mappe“ wiederhergestellt – ohne den lesegeschützten Teil.');
  });

  it('K-2: without parts the texts stay as before', async () => {
    const store = await makeStore([{ path: 'A', type: 'folder' }]);
    ui.confirm.mockResolvedValue(true);
    api.deleteEntry.mockResolvedValue({ ok: true, trash: 'A', sealedParts: 0 });
    await store.getState().remove('A');
    expect(toasts().at(-1)).toBe('„A“ gelöscht');
  });

  it('K-3: the organize mode refuses like "Verschieben" (read protection, locks)', async () => {
    const { moveRefusal } = await import('../src/workspace/tree-keys');
    const none = () => ({ write: false });
    const tresor = { path: 'Tresor', isFolder: true, lockRead: true, unlocked: true };
    expect(moveRefusal(none, [tresor], 'Tresor/a.md', 'Offen')).toBe('Lesegeschützte Inhalte lassen sich nur innerhalb ihres Schutzes verschieben');
    expect(moveRefusal((p) => ({ write: p === 'Zu' }), [], 'a.md', 'Zu')).toBe('Der Zielordner ist gesperrt – bitte zuerst entsperren.');
    expect(moveRefusal(none, [tresor], 'Tresor/a.md', 'Tresor/Unter')).toBeNull();
    const tree = source('workspace/FileTree.tsx');
    const reorder = tree.slice(tree.indexOf('async function reorder('), tree.indexOf('await api.moveEntry(st.vault.id, path, joinPath(folder, name));'));
    expect(reorder).toContain('const refused = moveRefusal((p) => st.lockOf(p), st.protections, path, folder);');
  });

  it('K-4: F2 renames from the editor and the page, not from other text fields or with a dialog open', async () => {
    const { renameKeyAllowed } = await import('../src/lib/hotkeys');
    const el = (inside: string[]) => ({ closest: (sel: string) => (sel.split(',').some((s) => inside.includes(s.trim())) ? {} : null) }) as unknown as EventTarget;
    expect(renameKeyAllowed(el([]), false)).toBe(true);
    expect(renameKeyAllowed(null, false)).toBe(true);
    expect(renameKeyAllowed(el(['[contenteditable="true"]', '.cm-content']), false)).toBe(true);
    expect(renameKeyAllowed(el(['input']), false)).toBe(false);
    expect(renameKeyAllowed(el(['textarea']), false)).toBe(false);
    expect(renameKeyAllowed(el(['[contenteditable="true"]']), false)).toBe(false);
    expect(renameKeyAllowed(el([]), true)).toBe(false);
    expect(source('workspace/commands.ts')).toContain("if (c.id === 'file.rename' && !renameKeyAllowed(e.target, !!document.querySelector('.modal-backdrop'))) return;");
  });
});
