/// <reference types="node" />
import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { setLanguage, type ProtectionDTO } from '@vault/shared';
import { ancestorsOf, dropFolderFor, filesInside, focusAfterDelete, moveProblem, tabKeyTarget, tabStop, topLevelKey, treeKeyAction, unlockKey, visibleRows, type TreeRow } from '../src/workspace/tree-keys';
import { DropTooLarge, MAX_DROP_DEPTH, placeDropped, readEntries, takeDropped, type EntryLike } from '../src/workspace/drop-files';
import { newNameProblem } from '../src/workspace/tree-rename';
import { deletedRows } from '../src/workspace/trash-list';
import { sendTreeCommand, onTreeCommand } from '../src/workspace/tree-reveal';

/** Paket B (2.18.2, Welle 2): file tree – drop targets, reveal, trash, keyboard, collapse, new names, locked folders. */

const SRC = path.resolve(new URL('.', import.meta.url).pathname, '../src');
const source = (file: string) => fs.readFileSync(path.join(SRC, file), 'utf8');

beforeAll(() => setLanguage('de'));

const folder = (p: string, children: any[] = []) => ({ entry: { path: p, type: 'folder' as const }, children });
const file = (p: string) => ({ entry: { path: p, type: 'file' as const }, children: [] });
const TREE = [folder('A', [folder('A/B', [file('A/B/x.md')]), file('A/a.md')]), folder('Z', [file('Z/z.png')]), file('root.md')];

describe('Q-17: dropping on a row', () => {
  it('a file row drops into the folder of the file (the vault root for top-level files), a folder row into itself', () => {
    expect(dropFolderFor('A/B/x.md', false)).toBe('A/B');
    expect(dropFolderFor('root.md', false)).toBe('');
    expect(dropFolderFor('A/B', true)).toBe('A/B');
  });

  it('the rows handle the drag over a file instead of letting it fall through to the vault root', () => {
    const tree = source('workspace/FileTree.tsx');
    // The old early return on file rows (without preventDefault) made the tree drop with '' (Q-17).
    expect(tree).not.toMatch(/if \(!isFolder\) return;\s*e\.preventDefault\(\);/);
    expect(tree).toContain('drop.set(dropFolderFor(entry.path, isFolder))');
    expect(tree).toContain('handleDrop(e, folder, store)');
  });

  it('a folder onto itself or a subfolder is refused with a hint; onto its own parent it is nothing to do', () => {
    expect(moveProblem('A', 'A')).toBe('self');
    expect(moveProblem('A', 'A/B')).toBe('self');
    expect(moveProblem('A/B', 'A')).toBe('same');
    expect(moveProblem('A/B/x.md', 'Z')).toBeNull();
    // "AB" is not inside "A".
    expect(moveProblem('A', 'AB')).toBeNull();
    expect(source('workspace/store.ts')).toContain("moveProblem(path, targetFolder) === 'self'");
  });

  const entry = (name: string, children?: EntryLike[]): EntryLike =>
    children
      ? {
          name,
          isFile: false,
          isDirectory: true,
          createReader: () => {
            // Two batches and then an empty one, like Chrome hands them out.
            const batches = [children.slice(0, 1), children.slice(1), []];
            return { readEntries: (ok) => ok(batches.shift() ?? []) };
          },
        }
      : { name, isFile: true, isDirectory: false, file: (ok) => ok(new File(['x'], name)) };

  it('Finder folders are read recursively (all batches), hidden entries are left out', async () => {
    const d = await readEntries([entry('Fotos', [entry('a.jpg'), entry('.DS_Store'), entry('2024', [entry('b.jpg'), entry('c.jpg')]), entry('.git', [entry('HEAD')])]), entry('lose.pdf')]);
    expect(d.folders).toEqual(['Fotos', 'Fotos/2024']);
    expect(d.files.map((f) => f.rel)).toEqual(['Fotos/a.jpg', 'Fotos/2024/b.jpg', 'Fotos/2024/c.jpg', 'lose.pdf']);
  });

  it('without a folder among them the plain file list is used (taken synchronously)', async () => {
    const f = new File(['x'], 'bild.png');
    const d = await takeDropped({ items: [{ kind: 'file', webkitGetAsEntry: () => entry('bild.png') }], files: [f] });
    expect(d).toEqual({ files: [{ file: f, rel: 'bild.png' }], folders: [] });
    // No entry API at all (older WebViews).
    expect((await takeDropped({ files: [f] })).files[0]!.file).toBe(f);
  });

  it('a dropped folder whose name is taken gets a free one and is never merged; files keep their place in it', () => {
    const one = new File(['1'], 'a.jpg');
    const two = new File(['2'], 'b.jpg');
    const three = new File(['3'], 'lose.pdf');
    const plan = placeDropped({ folders: ['Fotos', 'Fotos/2024'], files: [{ file: one, rel: 'Fotos/a.jpg' }, { file: two, rel: 'Fotos/2024/b.jpg' }, { file: three, rel: 'lose.pdf' }] }, 'Ziel', ['Ziel', 'Ziel/Fotos']);
    expect(plan.folders).toEqual(['Ziel/Fotos 1', 'Ziel/Fotos 1/2024']);
    expect(plan.files.map((f) => f.folder)).toEqual(['Ziel/Fotos 1', 'Ziel/Fotos 1/2024', 'Ziel']);
    expect(placeDropped({ folders: ['Neu'], files: [] }, '', ['Alt']).folders).toEqual(['Neu']);
  });
});

describe('Q-19 / Q-27: reveal in the file tree, collapse all', () => {
  it('the folders above an entry, outermost first', () => {
    expect(ancestorsOf('A/B/x.md')).toEqual(['A', 'A/B']);
    expect(ancestorsOf('root.md')).toEqual([]);
  });

  it('a request made before the tree listens waits for it, later ones go straight through', () => {
    sendTreeCommand({ kind: 'reveal', path: 'A/B/x.md' });
    const got: unknown[] = [];
    const off = onTreeCommand((c) => got.push(c));
    sendTreeCommand({ kind: 'collapse' });
    off();
    expect(got).toEqual([{ kind: 'reveal', path: 'A/B/x.md' }, { kind: 'collapse' }]);
  });

  it('tab menu and palette reveal through the tree (parents open), the tree header and the palette collapse', () => {
    const tabs = source('workspace/TabBar.tsx');
    expect(tabs).toContain('revealInTree(store, t.path)');
    // Before: only scrolled to ".tree-item.active" – nothing when its folder was closed.
    expect(tabs).not.toContain(".tree-item.active')?.scrollIntoView");
    const cmds = source('workspace/commands.ts');
    expect(cmds).toContain("id: 'file.reveal'");
    expect(cmds).toContain("id: 'tree.collapse'");
    const tree = source('workspace/FileTree.tsx');
    // 2.24: the header's button toggles (folds in while a folder is open, else opens all).
    expect(tree).toContain('onClick={anyOpen ? collapseTree : expandTree}');
    expect(tree).toMatch(/for \(const folder of ancestorsOf\(c\.path\)\) if \(!expandedNow\.current\.has\(folder\)\) toggle\(folder, true\)/);
  });
});

describe('Q-25: keyboard in the file tree and the tab bar', () => {
  const open = new Set(['A', 'A/B']);
  const rows = visibleRows(TREE, open);
  const key = (k: string, at: string | null, mods: Record<string, boolean> = {}) => treeKeyAction({ key: k, ...mods }, rows, at, false);

  it('rows in display order with their level; closed folders hide their children', () => {
    expect(rows.map((r) => `${r.level}:${r.key}`)).toEqual(['1:A', '2:A/B', '3:A/B/x.md', '2:A/a.md', '1:Z', '1:root.md']);
    expect(rows.find((r) => r.key === 'Z')).toMatchObject({ kind: 'folder', open: false });
  });

  it('↑/↓, Pos1/Ende move the focus', () => {
    expect(key('ArrowDown', 'A')).toEqual({ kind: 'focus', key: 'A/B' });
    expect(key('ArrowUp', 'A/a.md')).toEqual({ kind: 'focus', key: 'A/B/x.md' });
    expect(key('ArrowUp', 'A')).toBeNull();
    expect(key('ArrowDown', 'root.md')).toBeNull();
    expect(key('Home', 'Z')).toEqual({ kind: 'focus', key: 'A' });
    expect(key('End', 'A')).toEqual({ kind: 'focus', key: 'root.md' });
  });

  it('→ opens a closed folder, then goes to its first child; ← closes an open folder, else goes to the parent', () => {
    expect(key('ArrowRight', 'Z')).toEqual({ kind: 'expand', path: 'Z' });
    expect(key('ArrowRight', 'A')).toEqual({ kind: 'focus', key: 'A/B' });
    expect(key('ArrowRight', 'root.md')).toBeNull();
    expect(key('ArrowLeft', 'A/B')).toEqual({ kind: 'collapse', path: 'A/B' });
    expect(key('ArrowLeft', 'A/B/x.md')).toEqual({ kind: 'focus', key: 'A/B' });
    expect(key('ArrowLeft', 'A/a.md')).toEqual({ kind: 'focus', key: 'A' });
    expect(key('ArrowLeft', 'root.md')).toBeNull();
  });

  it('Enter/Space open a file (Mod+Enter in a new tab) or toggle a folder; Entf and Cmd+⌫ (Mac) delete', () => {
    expect(key('Enter', 'A/a.md')).toEqual({ kind: 'open', path: 'A/a.md', newTab: false });
    expect(key('Enter', 'A/a.md', { ctrlKey: true })).toEqual({ kind: 'open', path: 'A/a.md', newTab: true });
    expect(key(' ', 'A/a.md')).toEqual({ kind: 'open', path: 'A/a.md', newTab: false });
    expect(key('Enter', 'Z')).toEqual({ kind: 'toggle', path: 'Z' });
    expect(key(' ', 'A')).toEqual({ kind: 'toggle', path: 'A' });
    expect(key('Delete', 'A/a.md')).toEqual({ kind: 'delete', path: 'A/a.md' });
    expect(treeKeyAction({ key: 'Backspace', metaKey: true }, rows, 'Z', true)).toEqual({ kind: 'delete', path: 'Z' });
    expect(key('Backspace', 'Z')).toBeNull();
    // Shortcuts with modifiers stay with their handlers (Mod+C/V, F2 …).
    expect(key('ArrowDown', 'A', { shiftKey: true })).toBeNull();
    expect(key('c', 'A', { ctrlKey: true })).toBeNull();
    expect(key('F2', 'A')).toBeNull();
  });

  it('one tab stop: the focused row while visible, else the open file, else the first row', () => {
    expect(tabStop(rows, 'A/a.md', 'root.md')).toBe('A/a.md');
    expect(tabStop(rows, 'Z/z.png', 'root.md')).toBe('root.md');
    expect(tabStop(rows, null, 'Z/z.png')).toBe('A');
    expect(tabStop([], null, null)).toBeNull();
  });

  it('the tree has a label, levels and a roving tab stop; the keys extend the F2/Mod+C/V handler', () => {
    const tree = source('workspace/FileTree.tsx');
    expect(tree).toContain("aria-label={t('Dateien')}");
    expect(tree).toContain('aria-level={depth + 1}');
    expect(tree).toContain('tabIndex={stop === entry.path ? 0 : -1}');
    expect(tree).not.toMatch(/\btabIndex=\{-1\}/);
    expect(tree).toContain("if (e.key === 'F2'");
    expect(tree).toContain('const action = treeKeyAction(e, rows, rowKey ?? stop, isMac());');
  });

  it('tabs: ←/→ wrap around, Pos1/Ende; one tab stop on the active tab, close buttons out of the tab order', () => {
    expect(tabKeyTarget('ArrowRight', 0, 3)).toBe(1);
    expect(tabKeyTarget('ArrowRight', 2, 3)).toBe(0);
    expect(tabKeyTarget('ArrowLeft', 0, 3)).toBe(2);
    expect(tabKeyTarget('Home', 2, 3)).toBe(0);
    expect(tabKeyTarget('End', 0, 3)).toBe(2);
    expect(tabKeyTarget('a', 0, 3)).toBeNull();
    const tabs = source('workspace/TabBar.tsx');
    expect(tabs).toContain('tabIndex={i === active ? 0 : -1}');
    expect(tabs).toContain('const to = tabKeyTarget(e.key, i, tabs.length);');
  });
});

describe('Q-29: a read-locked folder says so', () => {
  it('an open folder whose own read protection is locked shows the hint row first (reachable by keyboard, Enter unlocks)', () => {
    const rows = visibleRows(TREE, new Set(['A', 'Z']), (f) => f === 'Z');
    expect(rows.map((r) => r.key)).toEqual(['A', 'A/B', 'A/a.md', 'Z', unlockKey('Z'), 'Z/z.png', 'root.md']);
    const hint = rows.find((r) => r.kind === 'unlock') as TreeRow;
    expect(hint.level).toBe(2);
    expect(treeKeyAction({ key: 'Enter' }, rows, hint.key)).toEqual({ kind: 'unlock', path: 'Z' });
    expect(treeKeyAction({ key: 'Delete' }, rows, hint.key)).toBeNull();
    expect(treeKeyAction({ key: 'ArrowLeft' }, rows, hint.key)).toEqual({ kind: 'focus', key: 'Z' });
    // Closed: no hint row.
    expect(visibleRows(TREE, new Set(), (f) => f === 'Z').some((r) => r.kind === 'unlock')).toBe(false);
    expect(source('workspace/FileTree.tsx')).toContain("t('Gesperrt – entsperren')");
  });
});

describe('Q-28: names of new folders (and notes from the quick switcher) are checked before asking the server', () => {
  const existing = ['Notizen', 'Notizen/Plan.md', 'Bild.png'];
  it('forbidden characters, dots at the start or end, taken names (any case) – with the reason', () => {
    expect(newNameProblem('', 'a:b', 'folder', existing)).toContain('Zeichen');
    for (const c of ['?', '*', '|', '"', '<', '>', '/', '\\']) expect(newNameProblem('', `x${c}y`, 'folder', existing)).not.toBeNull();
    expect(newNameProblem('', '.versteckt', 'folder', existing)).toContain('Punkt beginnen');
    expect(newNameProblem('', 'Ende.', 'folder', existing)).toContain('Punkt enden');
    expect(newNameProblem('', 'notizen', 'folder', existing)).toBe('„notizen“ gibt es in diesem Ordner schon.'.replace('notizen', 'Notizen'));
    expect(newNameProblem('Notizen', 'plan', 'note', existing)).toBe('„Plan“ gibt es in diesem Ordner schon.');
    expect(newNameProblem('', '   ', 'folder', existing)).toBe('Bitte einen Namen eingeben.');
    expect(newNameProblem('', 'Neu', 'folder', existing)).toBeNull();
    expect(newNameProblem('Notizen', 'Neu', 'note', existing)).toBeNull();
  });

  it('"Neuer Ordner" keeps its dialog open with the hint', () => {
    expect(source('workspace/store.ts')).toContain("validate: (n) => newNameProblem(parent, n, 'folder', get().entries.keys())");
    const ui = source('components/ui.tsx');
    expect(ui).toContain('const msg = current.validate?.(result) ?? null;');
    expect(ui).toContain('aria-invalid={problem ? true : undefined}');
  });
});

describe('Q-24: deleting – count, undo, deleted files', () => {
  it('the folder confirmation counts the files inside (all levels)', () => {
    const entries = [
      { path: 'A', type: 'folder' as const },
      { path: 'A/B', type: 'folder' as const },
      { path: 'A/B/x.md', type: 'file' as const },
      { path: 'A/a.md', type: 'file' as const },
      { path: 'AB/c.md', type: 'file' as const },
    ];
    expect(filesInside(entries, 'A')).toBe(2);
    expect(filesInside(entries, 'A/B')).toBe(1);
  });

  it('confirmation texts (with the count; protected content cannot come back from the trash)', async () => {
    const { deleteMessage } = await import('../src/workspace/store');
    // Loading the store reads the interface language of the environment.
    setLanguage('de');
    expect(deleteMessage('A', 2, false, [])).toBe('„A“ und die 2 Dateien darin werden in den Papierkorb (.trash) des Vaults verschoben.');
    expect(deleteMessage('A', 1, true, [])).toContain('und die Datei darin werden endgültig gelöscht');
    expect(deleteMessage('a.md', null, false, [])).toBe('„a.md“ wird in den Papierkorb (.trash) des Vaults verschoben.');
    const prot = { id: 'p', path: 'A/B', isFolder: true, lockRead: true, unlocked: true, unlockedUntil: null, createdAt: '' } as ProtectionDTO;
    // Q-113: only the protected part stays in the trash for good, the rest of the folder comes back.
    expect(deleteMessage('A', 2, false, [prot])).toContain('Lesegeschützte Inhalte darin lassen sich danach nicht wiederherstellen, alles andere schon.');
    expect(deleteMessage('A', 2, true, [prot])).not.toContain('Lesegeschützte');
  });

  it('after a delete into the trash a notice offers "Rückgängig" (not after a permanent delete)', () => {
    const store = source('workspace/store.ts');
    expect(store).toMatch(/if \(!trash\) \{\s*toast\(tr\('„\{name\}“ gelöscht', \{ name \}\), 'success'\);\s*return true;/);
    expect(store).toContain("{ label: tr('Rückgängig'), run: () => void restore() }");
    expect(store).toContain('api.restoreTrash(get().vault.id, trash!)');
    expect(source('components/ui.tsx')).toContain('x.action!.run();');
  });

  it('"Gelöschte Dateien" lists the trash (attachments, folders) and notes known only from their history – each once', () => {
    const trash = [
      { name: 'Projekt', path: 'Projekt', type: 'folder' as const, deletedAt: '2026-10-21T10:00:00.000Z', by: 'admin', files: 3, versionIds: [7] },
      { name: 'Foto.png', path: 'Bilder/Foto.png', type: 'file' as const, deletedAt: '2026-10-21T09:00:00.000Z', by: null, files: 1, versionIds: [] },
    ];
    const history = [
      { id: 7, path: 'Projekt/Plan.md', createdAt: '2026-10-21T10:00:00.000Z', size: 1, author: null, versions: 2 },
      { id: 9, path: 'Alt.md', createdAt: '2026-10-21T11:00:00.000Z', size: 1, author: null, versions: 1 },
    ];
    expect(deletedRows(trash, history).map((r) => r.key)).toEqual(['h:9', 't:Projekt', 't:Foto.png']);
    expect(source('workspace/Modals.tsx')).toContain('api.trash(vaultId)');
  });
});

describe('Prüfung B (B-5 … B-7)', () => {
  const dir = (name: string, children: EntryLike[]): EntryLike => ({
    name,
    isFile: false,
    isDirectory: true,
    createReader: () => {
      const batches = [children, []];
      return { readEntries: (ok) => ok(batches.shift() ?? []) };
    },
  });
  const leaf = (name: string): EntryLike => ({ name, isFile: true, isDirectory: false, file: (ok) => ok(new File(['x'], name)) });

  it('B-5: a folder drop stops with a hint when nested too deeply or too big', async () => {
    let deep: EntryLike = leaf('x.md');
    for (let i = 0; i < MAX_DROP_DEPTH + 1; i++) deep = dir(`d${i}`, [deep]);
    await expect(readEntries([deep])).rejects.toBeInstanceOf(DropTooLarge);
    const many = dir('Viele', Array.from({ length: 5001 }, (_, i) => leaf(`f${i}.txt`)));
    await expect(readEntries([many])).rejects.toThrow('höchstens 5000');
    const ok = dir('Gut', Array.from({ length: 10 }, (_, i) => leaf(`f${i}.txt`)));
    expect((await readEntries([ok])).files).toHaveLength(10);
  });

  it('B-5: a taken folder name is found in any case and Unicode form, like the server', () => {
    expect(placeDropped({ folders: ['fotos'], files: [] }, '', ['Fotos']).folders).toEqual(['fotos 1']);
    expect(placeDropped({ folders: ['Mu\u0308sik'], files: [] }, '', ['MÜSIK', 'Müsik 1']).folders).toEqual(['Mu\u0308sik 2']);
    // A dot in a folder name is no extension.
    expect(placeDropped({ folders: ['v1.2'], files: [] }, '', ['v1.2']).folders).toEqual(['v1.2 1']);
  });

  it('B-6: after a delete the next row outside the entry gets the focus, else the previous, else none', () => {
    const rows = visibleRows(TREE, new Set(['A', 'A/B']));
    expect(focusAfterDelete(rows, 'A/B')).toBe('A/a.md');
    expect(focusAfterDelete(rows, 'A')).toBe('Z');
    expect(focusAfterDelete(rows, 'root.md')).toBe('Z');
    expect(focusAfterDelete(visibleRows([file('x.md')], new Set()), 'x.md')).toBeNull();
    expect(topLevelKey('A/B/x.md')).toBe('A');
    expect(topLevelKey(unlockKey('A/B'))).toBe('A');
    const tree = source('workspace/FileTree.tsx');
    expect(tree).toContain("t('Gesperrt – zum Löschen bitte zuerst entsperren.')");
    expect(tree).toContain('requestAnimationFrame(() => focusRow(topLevelKey(key)))');
    expect(tree).toContain("'.sidebar.left .sidebar-body button, .sidebar.left .vault-name'");
    expect(source('workspace/TabBar.tsx')).toContain("?? addButton.current)?.focus()");
  });

  it('B-7: a notice with a button stays 15 s', async () => {
    const { useApp } = await import('../src/lib/store');
    useApp.getState().toast('x', 'success', undefined, { label: 'Rückgängig', run: () => {} });
    const id = useApp.getState().toasts.at(-1)!.id;
    expect(source('lib/store.ts')).toContain('timeout ??= action ? 15_000 : 4000;');
    useApp.getState().dismiss(id);
  });
});
