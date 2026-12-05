/// <reference types="node" />
import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { setLanguage } from '@vault/shared';
import { visibleRows, unlockKey } from '../src/workspace/tree-keys';
import { clickSelect, keySelect, moveManyProblem, NO_SELECTION, partialMessage, pruneSelection, targetsOf, topLevelPaths, treeComparator, TREE_SORTS, treeSortLabel, type TreeSelection } from '../src/workspace/tree-select';
import { closeTabsWhere, moveTabIn, normalizePinned, pickRandomNote, setPinnedIn, tabDropIndex, tabRange } from '../src/workspace/tab-order';
import { copiedText, rememberCopied, treePasteSource } from '../src/workspace/paste-files';
import { getCommands } from '../src/workspace/commands';
import type { WorkspaceStore } from '../src/workspace/store';
import { keptPress, type PressHandlers } from '../src/lib/kept-press';
import { afterEach, vi } from 'vitest';

/** Funktionsstufe 2.19, U-B: multiple selection and sort order in the file tree, tabs dragged and pinned, random note. */

const SRC = path.resolve(new URL('.', import.meta.url).pathname, '../src');
const source = (file: string) => fs.readFileSync(path.join(SRC, file), 'utf8');

beforeAll(() => setLanguage('de'));

const folder = (p: string, children: any[] = []) => ({ entry: { path: p, type: 'folder' as const }, children });
const file = (p: string) => ({ entry: { path: p, type: 'file' as const }, children: [] });
const TREE = [folder('A', [folder('A/B', [file('A/B/x.md')]), file('A/a.md')]), folder('Z', [file('Z/z.md')]), file('eins.md'), file('zwei.md')];
const ALL_OPEN = new Set(['A', 'A/B', 'Z']);
const rows = visibleRows(TREE, ALL_OPEN);
const paths = (s: TreeSelection) => [...s.paths].sort();

describe('multiple selection (Alt/Opt+click, Shift+click, Shift+arrows)', () => {
  it('Alt/Opt+click toggles single rows and sets the anchor', () => {
    let s = clickSelect(NO_SELECTION, rows, 'A/a.md', 'toggle');
    s = clickSelect(s, rows, 'eins.md', 'toggle');
    expect(paths(s)).toEqual(['A/a.md', 'eins.md']);
    expect(s.anchor).toBe('eins.md');
    s = clickSelect(s, rows, 'A/a.md', 'toggle');
    expect(paths(s)).toEqual(['eins.md']);
    // A row that is not shown cannot be selected.
    expect(clickSelect(s, rows, 'gibt-es-nicht.md', 'toggle')).toBe(s);
  });

  it('Shift+click selects from the anchor (else the open file) to the row, in display order', () => {
    const start = clickSelect(NO_SELECTION, rows, 'A/B/x.md', 'toggle');
    expect(paths(clickSelect(start, rows, 'Z', 'range'))).toEqual(['A/B/x.md', 'A/a.md', 'Z']);
    // Without an anchor: from the open file's row.
    expect(paths(clickSelect(NO_SELECTION, rows, 'Z/z.md', 'range', 'A/a.md'))).toEqual(['A/a.md', 'Z', 'Z/z.md']);
    // Neither: just the row.
    expect(paths(clickSelect(NO_SELECTION, rows, 'Z', 'range'))).toEqual(['Z']);
    // Upwards as well; the anchor stays where the range started.
    const up = clickSelect(clickSelect(NO_SELECTION, rows, 'zwei.md', 'toggle'), rows, 'Z/z.md', 'range');
    expect(paths(up)).toEqual(['Z/z.md', 'eins.md', 'zwei.md']);
    expect(up.anchor).toBe('zwei.md');
  });

  it('the "locked – unlock" hint row is never selected, also not inside a range', () => {
    const locked = visibleRows(TREE, ALL_OPEN, (f) => f === 'Z');
    expect(locked.some((r) => r.key === unlockKey('Z'))).toBe(true);
    expect(paths(clickSelect(clickSelect(NO_SELECTION, locked, 'Z', 'toggle'), locked, 'eins.md', 'range'))).toEqual(['Z', 'Z/z.md', 'eins.md']);
    expect(clickSelect(NO_SELECTION, locked, unlockKey('Z'), 'toggle')).toBe(NO_SELECTION);
  });

  it('Shift+↓/↑ extend from where the selection started, skipping the hint row; plain arrows are left to the tree', () => {
    const r1 = keySelect({ key: 'ArrowDown', shiftKey: true }, NO_SELECTION, rows, 'A/a.md')!;
    expect(r1.focus).toBe('Z');
    expect(paths(r1.sel)).toEqual(['A/a.md', 'Z']);
    const r2 = keySelect({ key: 'ArrowDown', shiftKey: true }, r1.sel, rows, 'Z')!;
    expect(paths(r2.sel)).toEqual(['A/a.md', 'Z', 'Z/z.md']);
    const r3 = keySelect({ key: 'ArrowUp', shiftKey: true }, r2.sel, rows, 'Z/z.md')!;
    expect(paths(r3.sel)).toEqual(['A/a.md', 'Z']);
    expect(keySelect({ key: 'ArrowDown' }, NO_SELECTION, rows, 'A/a.md')).toBeNull();
    expect(keySelect({ key: 'ArrowDown', shiftKey: true, metaKey: true }, NO_SELECTION, rows, 'A/a.md')).toBeNull();
    expect(keySelect({ key: 'ArrowUp', shiftKey: true }, NO_SELECTION, rows, rows[0]!.key)).toBeNull();
    const locked = visibleRows(TREE, ALL_OPEN, (f) => f === 'Z');
    const over = keySelect({ key: 'ArrowDown', shiftKey: true }, NO_SELECTION, locked, 'Z')!;
    expect(over.focus).toBe('Z/z.md');
    expect(paths(over.sel)).toEqual(['Z', 'Z/z.md']);
  });

  it('rows no longer shown leave the selection (deleted, moved, folder closed)', () => {
    const s = { paths: new Set(['A/B/x.md', 'eins.md']), anchor: 'A/B/x.md' };
    const closed = visibleRows(TREE, new Set(['A']));
    const pruned = pruneSelection(s, closed);
    expect(paths(pruned)).toEqual(['eins.md']);
    expect(pruned.anchor).toBeNull();
    expect(pruneSelection(s, rows)).toBe(s);
  });

  it('actions take the whole selection only when the row is part of it; entries inside a selected folder go with it', () => {
    const s = { paths: new Set(['A', 'A/a.md', 'A/B/x.md', 'eins.md']), anchor: 'A' };
    expect(topLevelPaths(s.paths)).toEqual(['A', 'eins.md']);
    expect(targetsOf(s, 'eins.md')).toEqual(['A', 'eins.md']);
    expect(targetsOf(s, 'zwei.md')).toEqual(['zwei.md']);
    expect(targetsOf({ paths: new Set(['eins.md']), anchor: null }, 'eins.md')).toEqual(['eins.md']);
    // "A/B" is no prefix of "A/Bx".
    expect(topLevelPaths(['A/B', 'A/Bx.md'])).toEqual(['A/B', 'A/Bx.md']);
    expect(topLevelPaths(['A/B/C/d.md', 'A', 'X/Y'])).toEqual(['A', 'X/Y']);
  });

  it('a large selection stays cheap: parents are looked up, not compared pairwise (Prüfer U-B M3)', () => {
    // 50 000 selected notes in 500 folders, plus 100 of the folders themselves. Pairwise (before) these are 2.5·10⁹
    // comparisons (10 000 took 3.2 s); looked up by parent a few hundred thousand – the bound is generous on purpose.
    const many: string[] = [];
    for (let f = 0; f < 500; f++) for (let n = 0; n < 100; n++) many.push(`Ordner ${f}/Unter/Notiz ${n}.md`);
    for (let f = 0; f < 100; f++) many.push(`Ordner ${f}`);
    const t0 = performance.now();
    const top = topLevelPaths(many);
    expect(performance.now() - t0).toBeLessThan(3000);
    expect(top.length).toBe(100 + 400 * 100);
    expect(top[0]).toBe('Ordner 0');
  });
});

describe('moving and deleting several entries', () => {
  const existing = ['A', 'A/a.md', 'Ziel', 'Ziel/Notiz.md', 'B', 'B/a.md', 'eins.md'];
  it('refuses as a whole before the first step: into itself, a taken name (any case), the same name twice, a protection', () => {
    expect(moveManyProblem(['A', 'eins.md'], 'A', existing, () => null)).toMatch(/nicht in sich selbst/);
    expect(moveManyProblem(['A', 'eins.md'], 'A/sub', existing, () => null)).toMatch(/nicht in sich selbst/);
    expect(moveManyProblem(['eins.md', 'x/NOTIZ.md'], 'Ziel', existing, () => null)).toBe('Im Zielordner gibt es bereits einen Eintrag mit dem Namen „NOTIZ.md“.');
    expect(moveManyProblem(['A/a.md', 'B/a.md'], 'Ziel', existing, () => null)).toMatch(/„a\.md“/);
    expect(moveManyProblem(['A/a.md', 'eins.md'], 'Ziel', existing, (p) => (p === 'eins.md' ? 'Gesperrt – bitte zuerst entsperren.' : null))).toBe('eins.md: Gesperrt – bitte zuerst entsperren.');
    expect(moveManyProblem(['A/a.md', 'eins.md'], 'Ziel', existing, () => null)).toBeNull();
    // Already there: no conflict with itself.
    expect(moveManyProblem(['Ziel/Notiz.md', 'eins.md'], 'Ziel', existing, () => null)).toBeNull();
  });

  it('a partial failure says how many worked and names the first error', () => {
    expect(partialMessage('move', 2, 3, [{ path: 'A/x.md', message: 'Gesperrt' }])).toBe('2 von 3 Elementen verschoben. „x.md“: Gesperrt');
    expect(partialMessage('delete', 0, 3, [
      { path: 'a.md', message: 'Fehler' },
      { path: 'b.md', message: 'Fehler' },
      { path: 'c.md', message: 'Fehler' },
    ])).toBe('0 von 3 Elementen gelöscht. „a.md“: Fehler (und 2 weitere Fehler)');
  });
});

describe('personal sort order of the tree', () => {
  const n = (p: string, type: 'file' | 'folder', mtime?: number, ctime?: number) => ({ entry: { path: p, type, mtime, ctime }, name: p });
  const list = [n('b.md', 'file', 300, 100), n('Ordner2', 'folder'), n('a10.md', 'file', 100, 300), n('a2.md', 'file', 200, 200), n('Ordner1', 'folder')];
  const sorted = (s: Parameters<typeof treeComparator>[0]) => [...list].sort(treeComparator(s)!).map((x) => x.name);
  it('folders first like Obsidian; names with numbers in natural order; times newest/oldest first', () => {
    expect(sorted('name-asc')).toEqual(['Ordner1', 'Ordner2', 'a2.md', 'a10.md', 'b.md']);
    expect(sorted('name-desc')).toEqual(['Ordner2', 'Ordner1', 'b.md', 'a10.md', 'a2.md']);
    expect(sorted('mtime-desc')).toEqual(['Ordner1', 'Ordner2', 'b.md', 'a2.md', 'a10.md']);
    expect(sorted('mtime-asc')).toEqual(['Ordner1', 'Ordner2', 'a10.md', 'a2.md', 'b.md']);
    expect(sorted('ctime-desc')).toEqual(['Ordner1', 'Ordner2', 'a10.md', 'a2.md', 'b.md']);
    expect(sorted('ctime-asc')).toEqual(['Ordner1', 'Ordner2', 'b.md', 'a2.md', 'a10.md']);
    expect(treeComparator('vault')).toBeNull();
  });
  it('the menu: the vault\'s order as the default (saying which one applies) and six personal orders', () => {
    expect(TREE_SORTS.map((s) => treeSortLabel(s))).toEqual(['Dateiname (A–Z)', 'Dateiname (Z–A)', 'Bearbeitet (neu zuerst)', 'Bearbeitet (alt zuerst)', 'Erstellt (neu zuerst)', 'Erstellt (alt zuerst)']);
    expect(treeSortLabel('vault', false)).toBe('Wie im Vault (Dateiname A–Z)');
    expect(treeSortLabel('vault', true)).toBe('Wie im Vault (eigene Reihenfolge)');
    const tree = source('workspace/FileTree.tsx');
    // Checked is what is stored – never "Dateiname (A–Z)" while the vault's order applies (Prüfer U-B).
    expect(tree).toContain("checked: now === s, onClick: () => setTreeSort(vaultId, s)");
    expect(tree).toContain("return [item('vault'), 'separator',");
  });
  it('is stored per user and vault and read leniently; a personal order turns the drag reordering off', () => {
    // 2.21: the sorted tree moved to tree-build.ts (shared with the index view).
    const tree = source('workspace/tree-build.ts');
    expect(source('workspace/FileTree.tsx')).toContain('const { tree, organize } = useVaultTree();');
    expect(tree).toContain("const organize = structure.sort === 'custom' && !compare;");
    expect(tree).toContain('buildTree(entries, organize ? order : null, { foldersFirst, unsorted, compare })');
    const sel = source('workspace/tree-select.ts');
    expect(sel).toContain('readUserItem(`vault.treeSort.${vaultId}`)');
    expect(sel).toContain("return isSort(v) ? v : 'vault';");
  });
});

describe('tabs: order and pinning', () => {
  const T = (path: string, pinned = false) => ({ path, ...(pinned ? { pinned: true } : {}) });
  it('pinned tabs come first, the active tab stays the same tab', () => {
    const tabs = [T('a'), T('b', true), T('c'), T('d', true)];
    const r = normalizePinned(tabs, 2);
    expect(r.tabs.map((t) => t.path)).toEqual(['b', 'd', 'a', 'c']);
    expect(r.tabs[r.active]!.path).toBe('c');
    const ok = [T('b', true), T('a')];
    expect(normalizePinned(ok, 1).tabs).toBe(ok);
  });

  it('a tab moves within its group only', () => {
    const tabs = [T('p1', true), T('p2', true), T('a'), T('b'), T('c')];
    expect(tabRange(tabs, 0)).toEqual([0, 1]);
    expect(tabRange(tabs, 3)).toEqual([2, 4]);
    let r = moveTabIn(tabs, 3, 3, 4);
    expect(r.tabs.map((t) => t.path)).toEqual(['p1', 'p2', 'a', 'c', 'b']);
    expect(r.tabs[r.active]!.path).toBe('b');
    r = moveTabIn(tabs, 0, 4, 0);
    expect(r.tabs.map((t) => t.path)).toEqual(['p1', 'p2', 'c', 'a', 'b']);
    expect(r.tabs[r.active]!.path).toBe('p1');
    r = moveTabIn(tabs, 2, 0, 9);
    expect(r.tabs.map((t) => t.path)).toEqual(['p2', 'p1', 'a', 'b', 'c']);
    expect(moveTabIn(tabs, 0, 2, 2).tabs).toBe(tabs);
  });

  it('pinning moves a tab to the end of the pinned ones, unpinning to the start of the others', () => {
    const tabs = [T('p1', true), T('a'), T('b')];
    let r = setPinnedIn(tabs, 2, 2, true);
    expect(r.tabs.map((t) => `${t.path}${t.pinned ? '*' : ''}`)).toEqual(['p1*', 'b*', 'a']);
    expect(r.tabs[r.active]!.path).toBe('b');
    r = setPinnedIn(r.tabs, r.active, 0, false);
    expect(r.tabs.map((t) => `${t.path}${t.pinned ? '*' : ''}`)).toEqual(['b*', 'p1', 'a']);
    expect('pinned' in r.tabs[1]!).toBe(false);
  });

  it('closing several tabs keeps pinned ones; the active tab stays or the nearest one left of it takes over', () => {
    const tabs = [T('p', true), T('a'), T('b'), T('c')];
    const all = closeTabsWhere(tabs, 2, () => true);
    expect(all.tabs.map((t) => t.path)).toEqual(['p']);
    expect(all.active).toBe(0);
    expect(all.closed.map((c) => [c.tab.path, c.index])).toEqual([['a', 1], ['b', 2], ['c', 3]]);
    const right = closeTabsWhere(tabs, 1, (_, i) => i > 1);
    expect(right.tabs.map((t) => t.path)).toEqual(['p', 'a']);
    expect(right.active).toBe(1);
    const left = closeTabsWhere(tabs, 3, (_, i) => i === 3);
    expect(left.tabs[left.active]!.path).toBe('b');
    const none = closeTabsWhere([T('p', true)], 0, () => true);
    expect(none.closed).toEqual([]);
  });

  it('where a dragged tab lands: the other tabs whose middle is left of the pointer', () => {
    const mids = [50, 150, 250, 350];
    expect(tabDropIndex(mids, 0, 10)).toBe(0);
    expect(tabDropIndex(mids, 0, 160)).toBe(1);
    expect(tabDropIndex(mids, 0, 999)).toBe(3);
    expect(tabDropIndex(mids, 3, 100)).toBe(1);
    expect(tabDropIndex(mids, 2, 260)).toBe(2);
  });

  it('the tab bar: pinned tabs narrow with an icon, no middle-click close, a drag that does not also click', () => {
    const bar = source('workspace/TabBar.tsx');
    expect(bar).toContain("onAuxClick={(e) => e.button === 1 && !t.pinned && closeTab(i)}");
    expect(bar).toContain("e.key === 'Delete' && !t.pinned");
    expect(bar).toContain('<span className="sr-only">{name}</span>');
    // 2.24: dragging by the shared building block (lib/reorder.ts): the click that ends a drag is swallowed there, touch
    // stops the scrolling with a non-passive listener; the long press handlers survive the renders of a drag, and no
    // menu opens while a tab is dragged.
    const reorder = source('lib/reorder.ts');
    expect(reorder).toContain("window.addEventListener('click', eat, true)");
    expect(reorder).toContain("window.addEventListener('touchmove', touchMove, { passive: false })");
    expect(bar).toContain('group: (i) => !!store.getState().tabs[i]?.pinned');
    expect(bar).toContain('{...tabLongPress(i)}');
    expect(bar).toContain('if (reorder.isDragging()) return void e.preventDefault?.();');
    const css = source('styles.css');
    expect(css).toContain('.tab.pinned { min-width: 0; max-width: none;');
  });
});

describe('commands: random note, pinned tabs', () => {
  const store = (over: Record<string, unknown>) => {
    const calls: string[] = [];
    const state = {
      activePath: () => 'a.md',
      perms: { write: true },
      vault: { id: 'v' },
      lockOf: () => ({ applying: [], write: false, read: false, next: null }),
      closedTabs: [],
      canGo: () => false,
      isReadMode: () => false,
      files: ['a.md', 'b.md', 'Bild.png'],
      tabs: [{ path: 'a.md' }],
      active: 0,
      openFile: (p: string) => calls.push(`open ${p}`),
      closeTab: (i: number) => calls.push(`close ${i}`),
      togglePin: (i: number) => calls.push(`pin ${i}`),
      moveTab: (a: number, b: number) => calls.push(`move ${a} ${b}`),
      ...over,
    };
    return { s: { getState: () => state } as unknown as WorkspaceStore, calls };
  };
  const cmd = (s: WorkspaceStore, id: string) => getCommands(s).find((c) => c.id === id);

  it('"Zufällige Notiz öffnen" opens another Markdown note, never an attachment', () => {
    const { s, calls } = store({});
    cmd(s, 'note.random')!.run();
    expect(calls).toEqual(['open b.md']);
    expect(cmd(store({ files: ['Bild.png'] }).s, 'note.random')).toBeUndefined();
    expect(pickRandomNote(['a.md', 'b.md', 'c.md'], 'a.md', () => 0.99)).toBe('c.md');
    expect(pickRandomNote(['a.md'], 'a.md')).toBe('a.md');
    expect(pickRandomNote(['x.png'], null)).toBeNull();
  });

  it('a pinned tab does not close with "Aktuellen Tab schließen"; pin and move commands like Obsidian', () => {
    const pinned = store({ tabs: [{ path: 'a.md', pinned: true }, { path: 'b.md' }] });
    cmd(pinned.s, 'tab.close')!.run();
    expect(pinned.calls).toEqual([]);
    expect(cmd(pinned.s, 'tab.pin')!.name).toBe('Tab lösen');
    // Alone among the pinned tabs: nowhere to move.
    expect(cmd(pinned.s, 'tab.moveRight')).toBeUndefined();
    const plain = store({ tabs: [{ path: 'x.md' }, { path: 'a.md' }], active: 1 });
    cmd(plain.s, 'tab.close')!.run();
    cmd(plain.s, 'tab.moveLeft')!.run();
    cmd(plain.s, 'tab.pin')!.run();
    expect(plain.calls).toEqual(['close 1', 'move 1 0', 'pin 1']);
    expect(cmd(plain.s, 'tab.moveRight')).toBeUndefined();
  });
});

describe('copy and paste of several entries', () => {
  const clip = (text: string) => ({ types: ['text/plain'], files: [], items: [], getData: (t: string) => (t === 'text/plain' ? text : '') }) as any;
  it('pastes all copied entries while the clipboard still holds their paths; gone ones are left out', () => {
    rememberCopied(['A/a.md', 'eins.md']);
    expect(treePasteSource(clip(copiedText(['A/a.md', 'eins.md'])), () => true)).toEqual({ paths: ['A/a.md', 'eins.md'] });
    expect(treePasteSource(clip('anderer Text'), () => true)).toBeNull();
    expect(treePasteSource(clip(''), (p) => p !== 'eins.md')).toEqual({ paths: ['A/a.md'] });
    expect(treePasteSource(clip(''), () => false)).toBeNull();
    // One entry as before.
    rememberCopied('eins.md');
    expect(treePasteSource(clip('eins.md'), () => true)).toEqual({ path: 'eins.md' });
    rememberCopied(null);
  });
});

describe('wiring in the file tree (source)', () => {
  const tree = source('workspace/FileTree.tsx');
  it('the tree is multiselectable; selected rows say so, otherwise the open file is the selected row', () => {
    expect(tree).toContain('aria-multiselectable="true"');
    expect(tree).toContain('aria-selected={select.sel.paths.size ? selected : activePath === entry.path}');
  });
  it('dragging a selected row takes the selection along; drops move all of them', () => {
    expect(tree).toContain("e.dataTransfer.setData('application/x-vault-paths', JSON.stringify(targets))");
    expect(tree).toContain('if (many.length > 1) return void store.getState().moveMany(many, folder);');
  });
  it('the browser\'s own contextmenu from a finger (Android) is the touch menu too (Prüfer U-B M2)', () => {
    expect(tree).toContain("menu(e, touch.current || (e.nativeEvent as PointerEvent).pointerType === 'touch')");
  });
  it('the count names what the actions act on; the live region is there before the first selection', () => {
    expect(tree).toContain("<span className=\"tree-selection-count\">{t('{n} ausgewählt', { n: paths.length })}</span>");
    expect(tree).toMatch(/<div className="sr-only" aria-live="polite">\s*\{sel\.paths\.size \? t\('\{n\} ausgewählt', \{ n: selTop\.length \}\) : ''\}/);
  });
  it('several entries put into the custom order keep the order the tree shows them in', () => {
    expect(tree).toContain('.sort((a, b) => (shown.get(a) ?? 0) - (shown.get(b) ?? 0));');
  });
  it('touch: a long press opens the row menu like before (Q-204), "Auswählen" on top starts the selection mode', () => {
    expect(tree).toContain('select.press(entry.path, (pos) => menu(pos, true))');
    expect(tree).toContain("if (viaTouch && !select.selecting) items.push({ label: t('Auswählen'), icon: <SquareCheckBig size={15} />, onClick: () => select.startTouch(entry.path) }, 'separator');");
    // In the selection mode a tap toggles; the click of the lifted finger right after the start does not.
    expect(tree).toContain('if (Date.now() - selectingSince.current < 600) return true;');
  });
});

describe('long-press handlers survive renders (Prüfer U-B: tree rows and tabs)', () => {
  afterEach(() => vi.useRealTimers());
  const touch = (x = 10, y = 10) => ({ touches: [{ clientX: x, clientY: y }], preventDefault: vi.fn() }) as any;

  it('the same handlers per key; a move after a render cancels the timer started before it', () => {
    vi.useFakeTimers();
    const cache = new Map<string, PressHandlers>();
    const opened: string[] = [];
    const run = { current: (key: string) => void opened.push(`alt ${key}`) };
    // Render 1: the finger goes down on the row.
    const first = keptPress(cache, 'Notiz.md', run);
    first.onTouchStart(touch(10, 10));
    // Render 2 during the press (presence, selection, drag mark): new menu function, same handlers.
    run.current = (key) => void opened.push(`neu ${key}`);
    const second = keptPress(cache, 'Notiz.md', run);
    expect(second).toBe(first);
    // The finger starts scrolling: the menu's timer is cancelled – before, the new closure did not know it.
    second.onTouchMove(touch(10, 40));
    vi.advanceTimersByTime(800);
    expect(opened).toEqual([]);
    // A long press opens the menu as the latest render built it.
    second.onTouchStart(touch());
    vi.advanceTimersByTime(600);
    expect(opened).toEqual(['neu Notiz.md']);
    expect(keptPress(cache, 'Andere.md', run)).not.toBe(first);
  });

  it('the tree rows and the tabs use them', () => {
    expect(source('workspace/FileTree.tsx')).toContain('return keptPress(pressCache.current, path, pressRun);');
    expect(source('workspace/TabBar.tsx')).toContain('const tabLongPress = (i: number) => keptPress(pressHandlers.current, i, pressRun);');
  });
});
