/// <reference types="node" />
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { hasTranslation, setLanguage, type TreeEntry } from '@vault/shared';
import { FORBIDDEN_NAME_CHARS, normalizeVaultPath } from '@vault/shared';
import { displayName, editableName, entryKind, foldName, movePrefix, RenameFlow, refocusRow, renameFailedHint, renameKey, renameProblem, renameTarget, treeRowClick, treeRowRename } from '../src/workspace/tree-rename';
import { holdTreeRename, titleEditPending } from '../src/workspace/title-focus';

/** A-3 (2.18.2): double click in the file tree renames the entry right in its row. */

const SRC = path.resolve(new URL('.', import.meta.url).pathname, '../src/workspace');
const source = (file: string) => fs.readFileSync(path.join(SRC, file), 'utf8');

beforeAll(() => setLanguage('de'));

describe('clicks on a tree row', () => {
  it('a single click opens a file / toggles a folder at once', () => {
    expect(treeRowClick({ isFolder: false, detail: 1, touch: false })).toBe('open');
    expect(treeRowClick({ isFolder: true, detail: 1, touch: false })).toBe('toggle');
    // Keyboard "click" (detail 0) as well.
    expect(treeRowClick({ isFolder: true, detail: 0, touch: false })).toBe('toggle');
  });

  it('the second click of a double click does nothing: a folder toggles only once', () => {
    let open = false;
    // A double click delivers click(detail 1), click(detail 2), dblclick.
    for (const detail of [1, 2]) if (treeRowClick({ isFolder: true, detail, touch: false }) === 'toggle') open = !open;
    expect(open).toBe(true);
    expect(treeRowClick({ isFolder: false, detail: 2, touch: false })).toBeNull();
    expect(treeRowClick({ isFolder: false, detail: 3, touch: false })).toBeNull();
  });

  it('on touch every tap counts (a quick second tap closes the folder again)', () => {
    expect(treeRowClick({ isFolder: true, detail: 2, touch: true })).toBe('toggle');
    expect(treeRowClick({ isFolder: false, detail: 2, touch: true })).toBe('open');
  });

  it('a double click renames with write access only, not on locked entries, not on touch', () => {
    expect(treeRowRename({ canWrite: true, locked: false, touch: false })).toBe(true);
    expect(treeRowRename({ canWrite: false, locked: false, touch: false })).toBe(false);
    expect(treeRowRename({ canWrite: true, locked: true, touch: false })).toBe(false);
    expect(treeRowRename({ canWrite: true, locked: false, touch: true })).toBe(false);
  });
});

describe('the rename field', () => {
  it('the extension is protected: the field shows notes and attachments without it, folders in full', () => {
    expect(editableName('Ordner/Plan.md', entryKind('Ordner/Plan.md', 'file'))).toBe('Plan');
    expect(editableName('Ordner/bild.png', entryKind('Ordner/bild.png', 'file'))).toBe('bild');
    expect(editableName('archiv.tar.gz', 'file')).toBe('archiv.tar');
    expect(editableName('LICENSE', 'file')).toBe('LICENSE');
    expect(editableName('Projekt.alt', entryKind('Projekt.alt', 'folder'))).toBe('Projekt.alt');
    // Outside the field (tab, view header) attachments keep showing their full name.
    expect(displayName('Ordner/bild.png', 'file')).toBe('bild.png');
    expect(displayName('Ordner/Plan.md', 'note')).toBe('Plan');
  });

  it('a rename keeps the extension: notes get .md back, attachments always their old extension', () => {
    expect(renameTarget('Ordner/Plan.md', 'Ziele', 'note')).toBe('Ordner/Ziele.md');
    expect(renameTarget('Ordner/Plan.md', 'Ziele.md', 'note')).toBe('Ordner/Ziele.md');
    expect(renameTarget('Ordner/bild.png', ' foto ', 'file')).toBe('Ordner/foto.png');
    expect(renameTarget('Ordner/bild.PNG', 'foto', 'file')).toBe('Ordner/foto.PNG');
    // Like Obsidian: a typed extension is part of the name, the old one stays.
    expect(renameTarget('Ordner/bild.png', 'foto.jpg', 'file')).toBe('Ordner/foto.jpg.png');
    // A typed or pasted matching extension (any case) is not added twice.
    expect(renameTarget('Ordner/bild.png', 'foto.png', 'file')).toBe('Ordner/foto.png');
    expect(renameTarget('Ordner/bild.png', 'foto.PNG', 'file')).toBe('Ordner/foto.PNG');
    expect(renameTarget('Ordner/bild.png', 'bild.png', 'file')).toBe('Ordner/bild.png');
    expect(renameTarget('Unbenannt.base', 'Aufgaben', 'file')).toBe('Aufgaben.base');
    expect(renameTarget('LICENSE', 'LIZENZ', 'file')).toBe('LIZENZ');
    expect(renameTarget('A/B', 'C.alt', 'folder')).toBe('A/C.alt');
  });

  it('Enter commits, Escape cancels, nothing while composing; in a note title Enter/Tab go on into the text', () => {
    expect(renameKey({ key: 'Enter' }, false)).toBe('commit');
    expect(renameKey({ key: 'Escape' }, false)).toBe('cancel');
    expect(renameKey({ key: 'a' }, false)).toBeNull();
    expect(renameKey({ key: 'Enter', isComposing: true }, false)).toBeNull();
    expect(renameKey({ key: 'Tab' }, false)).toBeNull();
    expect(renameKey({ key: 'Enter' }, true)).toBe('to-body');
    expect(renameKey({ key: 'Tab' }, true)).toBe('to-body');
    expect(renameKey({ key: 'Tab', shiftKey: true }, true)).toBeNull();
  });
});

describe('names that are refused before asking the server', () => {
  const existing = ['Ordner', 'Ordner/Plan.md', 'Ordner/Ziele.md', 'Ordner/bild.png', 'Ordner/Sub'];

  it('a taken name (also in another spelling) is refused and names the entry that is there; the same entry in a new spelling is fine', () => {
    expect(renameProblem('Ordner/Plan.md', 'Ziele', 'note', existing)).toBe('„Ziele“ gibt es in diesem Ordner schon.');
    // The existing entry's name, not the typed one; notes without .md.
    expect(renameProblem('Ordner/Plan.md', 'ziele', 'note', existing)).toBe('„Ziele“ gibt es in diesem Ordner schon.');
    expect(renameProblem('Ordner/Ziele.md', 'bild', 'note', [...existing, 'Ordner/Bild.md'])).toBe('„Bild“ gibt es in diesem Ordner schon.');
    expect(renameProblem('Ordner/Sub', 'BILD.PNG', 'folder', existing)).toBe('„bild.png“ gibt es in diesem Ordner schon.');
    expect(renameProblem('Ordner/Sub', 'Ziele.md', 'folder', existing)).toBe('„Ziele“ gibt es in diesem Ordner schon.');
    expect(renameProblem('Ordner/Plan.md', 'plan', 'note', existing)).toBeNull();
    expect(renameProblem('Ordner/Plan.md', 'Neu', 'note', existing)).toBeNull();
  });

  it('compares like the server: Unicode form and case do not matter (NFC + lower case)', () => {
    const nfd = 'Ma\u0308rz.md'; // "März" decomposed (macOS)
    expect(foldName(nfd)).toBe(foldName('MÄRZ.md'));
    expect(renameProblem('Plan.md', 'märz', 'note', ['Plan.md', nfd])).toBe('„Ma\u0308rz“ gibt es in diesem Ordner schon.');
  });

  it('invalid characters, a leading or trailing dot are refused; "/" never moves the entry elsewhere', () => {
    for (const bad of ['a/b', 'a\\b', 'a:b', 'a*b', 'a?b', 'a"b', 'a<b', 'a>b', 'a|b', 'a\u0007b']) {
      expect(renameProblem('Ordner/Plan.md', bad, 'note', existing)).toBe(`Der Name darf keines dieser Zeichen enthalten: ${['\\', '<', '>', ':', '"', '|', '?', '*', '/'].join('\u00a0')}.`);
    }
    expect(renameProblem('Ordner/Plan.md', '.versteckt', 'note', existing)).toBe('Der Name darf nicht mit einem Punkt beginnen.');
    expect(renameProblem('Ordner/Sub', 'Ende.', 'folder', existing)).toBe('Der Name darf nicht mit einem Punkt enden.');
  });

  it('client and server refuse the same characters (one shared list)', () => {
    for (const c of FORBIDDEN_NAME_CHARS) {
      // The server reads a backslash in a path as a separator (Windows); in one name it is refused like the rest.
      if (c !== '\\') expect(normalizeVaultPath(`a${c}b`)).toBeNull();
      expect(renameProblem('Plan.md', `a${c}b`, 'note', [])).not.toBeNull();
    }
    expect(normalizeVaultPath('a-b_ä (1)')).toBe('a-b_ä (1)');
  });

  it('empty or unchanged names are no problem (they just end the edit)', () => {
    expect(renameProblem('Ordner/Plan.md', '', 'note', existing)).toBeNull();
    expect(renameProblem('Ordner/Plan.md', ' Plan ', 'note', existing)).toBeNull();
  });

  it('the hints are translated', () => {
    const keys = ['Der Name darf keines dieser Zeichen enthalten: {chars}.', 'Der Name darf nicht mit einem Punkt beginnen.', 'Der Name darf nicht mit einem Punkt enden.', '„{name}“ gibt es in diesem Ordner schon.'];
    for (const k of keys) {
      expect(hasTranslation(k)).toBe(true);
      // One style for all hints: a full sentence with a full stop.
      expect(k.endsWith('.')).toBe(true);
    }
  });
});

describe('commit and cancel of the field', () => {
  it('Enter renames once; the blur that follows does nothing', async () => {
    const rename = vi.fn(async (n: string) => `${n}.md`);
    const flow = new RenameFlow(rename);
    flow.start();
    expect(await flow.commit('Neu', 'enter')).toEqual({ state: 'closed', to: 'Neu.md' });
    expect(await flow.commit('Neu', 'blur')).toEqual({ state: 'skipped' });
    expect(rename).toHaveBeenCalledTimes(1);
  });

  it('leaving the field (blur) renames', async () => {
    const rename = vi.fn(async (n: string) => `${n}.md`);
    const flow = new RenameFlow(rename);
    flow.start();
    expect((await flow.commit('Weg', 'blur')).state).toBe('closed');
    expect(rename).toHaveBeenCalledWith('Weg');
  });

  it('Escape cancels without renaming, also when the field blurs afterwards', async () => {
    const rename = vi.fn(async () => 'x');
    const flow = new RenameFlow(rename);
    flow.start();
    flow.cancel();
    expect(await flow.commit('Neu', 'blur')).toEqual({ state: 'skipped' });
    expect(rename).not.toHaveBeenCalled();
  });

  it('a failed rename after Enter keeps the field open (with the focus) and can be committed again', async () => {
    const rename = vi.fn<(n: string) => Promise<string | null>>().mockResolvedValueOnce(null).mockResolvedValueOnce('Frei.md');
    const flow = new RenameFlow(rename);
    flow.start();
    expect(await flow.commit('Belegt', 'enter', () => true)).toEqual({ state: 'open' });
    expect(await flow.commit('Frei', 'enter', () => true)).toEqual({ state: 'closed', to: 'Frei.md' });
  });

  it('a failed rename after leaving the field brings the old name back and closes it (no orphaned field)', async () => {
    const rename = vi.fn(async () => null);
    const flow = new RenameFlow(rename);
    flow.start();
    expect(await flow.commit('Belegt', 'blur')).toEqual({ state: 'reverted' });
    expect(await flow.commit('Belegt', 'blur')).toEqual({ state: 'skipped' });
  });

  it('an Enter whose field lost the focus while the server answered counts as leaving it', async () => {
    const flow = new RenameFlow(async () => null);
    flow.start();
    expect(await flow.commit('Belegt', 'enter', () => false)).toEqual({ state: 'reverted' });
  });

  it('a second commit while the first still runs is skipped (Enter + blur)', async () => {
    let finish!: (v: string) => void;
    const rename = vi.fn(() => new Promise<string | null>((r) => (finish = r)));
    const flow = new RenameFlow(rename);
    flow.start();
    const first = flow.commit('A', 'enter');
    expect(await flow.commit('A', 'blur')).toEqual({ state: 'skipped' });
    finish('A.md');
    expect(await first).toEqual({ state: 'closed', to: 'A.md' });
    expect(rename).toHaveBeenCalledTimes(1);
  });
});

describe('focus after the field closed', () => {
  it('Enter and Escape give the focus back to the row, unless it went elsewhere; leaving the field keeps the new focus', () => {
    expect(refocusRow('enter', 'none')).toBe(true);
    expect(refocusRow('escape', 'none')).toBe(true);
    // The user focused another row meanwhile: it keeps the focus.
    expect(refocusRow('enter', 'tree')).toBe(false);
    expect(refocusRow('escape', 'tree')).toBe(false);
    expect(refocusRow('enter', 'elsewhere')).toBe(false);
    expect(refocusRow('blur', 'none')).toBe(false);
  });
});

describe('a renamed folder stays open (Q-6)', () => {
  it('the folder and its open subfolders move to the new path, others stay', () => {
    const open = ['Archiv', 'Archiv/2025', 'Archiv/2025/Q1', 'Archivalien', 'Projekte'];
    expect([...movePrefix(open, 'Archiv', 'Archiv-neu')].sort()).toEqual(['Archiv-neu', 'Archiv-neu/2025', 'Archiv-neu/2025/Q1', 'Archivalien', 'Projekte']);
    expect([...movePrefix(['A/B', 'A/B/C', 'A'], 'A/B', 'A/X')].sort()).toEqual(['A', 'A/X', 'A/X/C']);
  });
});

describe('the field tells screen readers why the name was refused (Q-9)', () => {
  it('the hint names the problem; a server error gets a general one', () => {
    expect(renameFailedHint('Plan.md', 'Ziele', 'note', ['Plan.md', 'Ziele.md'])).toBe('„Ziele“ gibt es in diesem Ordner schon.');
    expect(renameFailedHint('Plan.md', 'Frei', 'note', ['Plan.md'])).toBe('Der Name konnte nicht übernommen werden.');
    expect(hasTranslation('Der Name konnte nicht übernommen werden.')).toBe(true);
  });
});

describe('the editor of a note opened by the double click keeps its hands off the focus', () => {
  it('while the tree renames the entry, the title counts as being edited', () => {
    expect(titleEditPending('Plan.md')).toBe(false);
    holdTreeRename('Plan.md', true);
    expect(titleEditPending('Plan.md')).toBe(true);
    holdTreeRename('Plan.md', false);
    expect(titleEditPending('Plan.md')).toBe(false);
  });
});

// The workspace store with its server access stubbed: renameTo refuses bad names with a hint (null = keep the field open).
const api = vi.hoisted(() => ({ moveEntry: vi.fn() }));
const toast = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/connection', () => ({ api }));
vi.mock('../src/lib/router', () => ({ navigate: vi.fn() }));
vi.mock('../src/lib/store', () => ({ toast, toastError: vi.fn(), dismissToast: vi.fn(), useApp: { getState: () => ({ info: null }) } }));
vi.mock('../src/components/ui', () => ({ confirm: vi.fn(), prompt: vi.fn() }));
vi.mock('../src/lib/settings', () => ({ settingsNow: () => ({ files: { confirmDelete: true } }) }));

describe('store.renameTo', () => {
  async function makeStore(paths: [string, 'file' | 'folder'][]) {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false }), innerWidth: 1400 });
    const { createWorkspaceStore } = await import('../src/workspace/store');
    const store = createWorkspaceStore({ vault: { id: 'v1' } as any, perms: { write: true } as any, sync: {} as any, assets: {} as any });
    const entries = new Map<string, TreeEntry>(paths.map(([p, type]) => [p, { path: p, type } as TreeEntry]));
    store.setState({ entries });
    return store;
  }

  beforeEach(() => {
    api.moveEntry.mockReset().mockResolvedValue(undefined);
    toast.mockReset();
  });

  it('a taken name: hint, no server call, null', async () => {
    const store = await makeStore([['Plan.md', 'file'], ['Ziele.md', 'file']]);
    expect(await store.getState().renameTo('Plan.md', 'Ziele')).toBeNull();
    expect(toast).toHaveBeenCalledWith('„Ziele“ gibt es in diesem Ordner schon.', 'error');
    expect(api.moveEntry).not.toHaveBeenCalled();
  });

  it('a "/" does not move the note into another folder', async () => {
    const store = await makeStore([['Plan.md', 'file'], ['Archiv', 'folder']]);
    expect(await store.getState().renameTo('Plan.md', 'Archiv/Plan')).toBeNull();
    expect(api.moveEntry).not.toHaveBeenCalled();
  });

  it('a free name moves the entry (notes keep .md, attachments their extension, folders their name) – the server updates links per vault setting', async () => {
    const store = await makeStore([['A/Plan.md', 'file'], ['A', 'folder'], ['A/bild.png', 'file']]);
    expect(await store.getState().renameTo('A/Plan.md', 'Ziele')).toBe('A/Ziele.md');
    expect(api.moveEntry).toHaveBeenLastCalledWith('v1', 'A/Plan.md', 'A/Ziele.md');
    expect(await store.getState().renameTo('A/bild.png', 'foto')).toBe('A/foto.png');
    expect(api.moveEntry).toHaveBeenLastCalledWith('v1', 'A/bild.png', 'A/foto.png');
    // A pasted full name: no second extension; the identical full name does nothing.
    expect(await store.getState().renameTo('A/foto.png', 'neu.png')).toBe('A/neu.png');
    expect(api.moveEntry).toHaveBeenLastCalledWith('v1', 'A/foto.png', 'A/neu.png');
    api.moveEntry.mockClear();
    expect(await store.getState().renameTo('A/bild.png', 'bild.png')).toBe('A/bild.png');
    expect(api.moveEntry).not.toHaveBeenCalled();
    // The name shown in the field (without extension) is "unchanged".
    expect(await store.getState().renameTo('A/bild.png', 'bild')).toBe('A/bild.png');
    expect(await store.getState().renameTo('A', 'B.alt')).toBe('B.alt');
    expect(api.moveEntry).toHaveBeenLastCalledWith('v1', 'A', 'B.alt');
  });

  it('unchanged or empty: nothing happens, the field closes', async () => {
    const store = await makeStore([['Plan.md', 'file']]);
    expect(await store.getState().renameTo('Plan.md', ' Plan ')).toBe('Plan.md');
    expect(await store.getState().renameTo('Plan.md', '')).toBe('Plan.md');
    expect(await store.getState().renameTo('Plan.md', 'Plan.md')).toBe('Plan.md');
    expect(api.moveEntry).not.toHaveBeenCalled();
  });
});

describe('wiring in the file tree (source)', () => {
  const tree = source('FileTree.tsx');
  const inline = source('InlineRename.tsx');

  it('a double click on a row starts the rename in the row, guarded by write access/lock/touch', () => {
    expect(tree).toMatch(/onDoubleClick=\{\(e\) => \{\s*if \(renaming\) return;/);
    // Locked: a hint (Q-115), then the guard as before.
    expect(tree).toContain('if (!treeRowRename({ canWrite: perms.write, locked: lock.write, touch: touch.current })) return;');
    expect(tree).toMatch(/<InlineRename path=\{entry\.path\} className="name" editing /);
  });

  it('the click uses e.detail so a double click toggles a folder once', () => {
    expect(tree).toMatch(/treeRowClick\(\{ isFolder, detail: e\.detail, touch: touch\.current \}\)/);
  });

  it('context menu and F2 use the same inline way (no prompt dialog)', () => {
    expect(tree).toMatch(/label: t\('Umbenennen'\)[^\n]*onClick: \(\) => rename\.start\(entry\.path\)/);
    expect(tree).not.toMatch(/ws\.rename\(entry\.path\)/);
    expect(tree).toMatch(/e\.key === 'F2'/);
  });

  it('the row cannot be dragged while its name is edited; the extension label stays visible', () => {
    expect(tree).toMatch(/draggable=\{perms\.write && !renaming\}/);
    expect(tree).toMatch(/\{!isFolder && !isMarkdown\(entry\.path\) && <span className="ext">/);
  });

  it('the field knows whether Enter or leaving it committed; a failure after leaving reverts and closes', () => {
    expect(inline).toMatch(/onBlur=\{\(\) => void commit\('blur'\)\}/);
    expect(inline).toMatch(/action === 'commit'\) void commit\('enter'\)/);
    expect(inline).toMatch(/if \(r\.state === 'open' \|\| r\.state === 'skipped'\) return null;\s*setError\(null\);\s*\/\/[^\n]*\n\s*if \(r\.state === 'reverted'\) setValue\(title\);\s*\/\/[^\n]*\n\s*else dismissRenameHint\(\);\s*setEditing\(false\);/);
  });

  it('losing write access while editing ends the parent\'s editing state too', () => {
    expect(inline).toMatch(/if \(controlled && !editable\) onEditingChange\?\.\(false\);/);
  });

  it('after Enter/Escape the tree row gets the focus back', () => {
    expect(tree).toMatch(/onClose=\{rename\.end\}/);
    expect(tree).toMatch(/refocusRow\(closed\.how, 'none'\)/);
    expect(tree).toMatch(/row\.focus\(\{ preventScroll: true \}\)/);
  });

  it('Q-6: the renamed row gets the focus also when the tree showed the new path before the answer; folders stay open', () => {
    expect(tree).toMatch(/requestAnimationFrame\(tryFocusRow\)/);
    expect(tree).toMatch(/const next = movePrefix\(prev, closed\.from, closed\.to\);/);
    expect(inline).toMatch(/onClose\?\.\(\{ how, from: path, to \}\)/);
  });

  it('Q-9: a refused name marks the field invalid with a description, typing clears it', () => {
    expect(inline).toMatch(/aria-invalid=\{error \? true : undefined\}/);
    expect(inline).toMatch(/aria-describedby=\{error \? errorId : undefined\}/);
    expect(inline).toMatch(/<span id=\{errorId\} className="sr-only">/);
    expect(inline).toMatch(/setValue\(e\.target\.value\);\s*setError\(null\);/);
    expect(inline).toMatch(/if \(r\.state === 'open'\) setError\(renameFailedHint\(/);
    // A new edit starts without the hint of one ended from outside.
    expect(inline).toMatch(/flow\.current!\.start\(\);\s*\/\/[^\n]*\n\s*setError\(null\);/);
  });

  it('the prompt dialog (command palette) also shows the name without extension', () => {
    expect(source('store.ts')).toMatch(/const current = editableName\(path, entryKind\(path, get\(\)\.entries\.get\(path\)\?\.type\)\);/);
  });

  it('iOS does not zoom into the field on phones', () => {
    const css = fs.readFileSync(path.join(SRC, '../styles.css'), 'utf8');
    expect(css).toMatch(/@media \(max-width: 820px\) \{ \.tree-item \.inline-rename-input \{ font-size: 16px; \} \}/);
  });
});
