/// <reference types="node" />
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { allTreeFolders, anyFolderOpen, visibleRows } from '../src/workspace/tree-keys';
import { expandTree, onTreeCommand, setTreeAnyOpen, collapseTree, type TreeCommand } from '../src/workspace/tree-reveal';
import { configRowState } from '../src/screens/ai/sidebar-list';
import { SCHEDULE_BADGE_START } from '../src/screens/ai/schedules/badge';

/** 2.24: file tree header ("Alle aufklappen" toggle, "+" menu) and the quiet Ask AI sidebar. */

const SRC = path.resolve(new URL('.', import.meta.url).pathname, '../src');
const source = (file: string) => fs.readFileSync(path.join(SRC, file), 'utf8');

const folder = (p: string, children: any[] = []) => ({ entry: { path: p, type: 'folder' as const }, children });
const file = (p: string) => ({ entry: { path: p, type: 'file' as const }, children: [] });
const TREE = [folder('A', [folder('A/B', [folder('A/B/C', [file('A/B/C/x.md')])]), file('A/a.md')]), folder('Z', [file('Z/z.png')]), file('root.md')];

describe('Alle aufklappen', () => {
  it('lists every folder, nested ones too, and no file', () => {
    expect(allTreeFolders(TREE)).toEqual(['A', 'A/B', 'A/B/C', 'Z']);
    expect(allTreeFolders([])).toEqual([]);
  });

  it('with all folders open every row shows', () => {
    const rows = visibleRows(TREE, new Set(allTreeFolders(TREE)));
    expect(rows.map((r) => r.path)).toEqual(['A', 'A/B', 'A/B/C', 'A/B/C/x.md', 'A/a.md', 'Z', 'Z/z.png', 'root.md']);
  });

  it('the toggle folds in while a folder shows open; an open subfolder inside a closed one does not count', () => {
    expect(anyFolderOpen(TREE, new Set())).toBe(false);
    expect(anyFolderOpen(TREE, new Set(['Z']))).toBe(true);
    expect(anyFolderOpen(TREE, new Set(['A/B']))).toBe(false);
    expect(anyFolderOpen([file('x.md')], new Set(['x.md']))).toBe(false);
  });

  it('expand is a tree command next to collapse; a request before the tree waits for it', () => {
    expandTree();
    const got: TreeCommand[] = [];
    const off = onTreeCommand((c) => got.push(c));
    collapseTree();
    off();
    expect(got).toEqual([{ kind: 'expand' }, { kind: 'collapse' }]);
    setTreeAnyOpen(true);
    setTreeAnyOpen(false);
  });

  it('the header toggles icon and title, the tree opens all folders and stores it; menu and palette have it too', () => {
    const tree = source('workspace/FileTree.tsx');
    expect(tree).toContain("anyOpen ? t('Alle einklappen') : t('Alle aufklappen')");
    expect(tree).toContain('anyOpen ? <ChevronsDownUp size={17} /> : <ChevronsUpDown size={17} />');
    expect(tree).toMatch(/c\.kind === 'expand'[\s\S]{0,300}allTreeFolders\(treeNow\.current\)[\s\S]{0,200}vault\.expanded\./);
    expect(tree).toContain("{ label: t('Alle aufklappen'), icon: <ChevronsUpDown size={15} />, onClick: expandTree }");
    const commands = source('workspace/commands.ts');
    expect(commands).toContain("{ id: 'tree.expand', name: t('Dateibaum: Alle aufklappen'), run: expandTree }");
  });

  it('folder, base and upload sit behind one "+", the new note keeps its button', () => {
    const tree = source('workspace/FileTree.tsx');
    const header = tree.slice(tree.indexOf('export function SidebarHeader'), tree.indexOf('export function FileTree'));
    expect(header).toContain("title={t('Neue Notiz')}");
    expect(header).not.toContain("title={t('Neuer Ordner')}");
    expect(header).toMatch(/aria-label=\{t\('Neu …'\)\}[\s\S]*label: t\('Neuer Ordner'\)[\s\S]*label: t\('Neue Base'\)[\s\S]*label: t\('Dateien hochladen …'\)/);
  });

  it('the header buttons take their own place (no negative margin over the name); touch and phones always show them', () => {
    const css = source('styles.css');
    expect(css).not.toMatch(/\.tree-collapse-all[^{]*\{[^}]*margin-left:\s*-/);
    expect(css).not.toMatch(/\.sidebar-header > \.tree-(collapse-all|sort) \{ display: none; \}/);
    expect(css).toContain('@media (hover: hover) and (pointer: fine) and (min-width: 821px) {\n  .sidebar-header:not(:hover):not(:focus-within) > :is(.tree-collapse-all, .tree-sort) { opacity: 0; pointer-events: none; }');
  });
});

describe('quiet Ask AI sidebar', () => {
  it('the schedule badge starts unknown, not "on" (no flash and vanish)', () => {
    expect(SCHEDULE_BADGE_START).toEqual({ count: 0, enabled: null });
  });

  it('rows depending on the settings: placeholder while loading or unknown, then shown or gone', () => {
    expect(configRowState(true, false)).toBe('placeholder');
    expect(configRowState(true, true, null)).toBe('placeholder');
    expect(configRowState(false, true)).toBe('row');
    expect(configRowState(false, false)).toBe('hidden');
    expect(configRowState(false, true, null)).toBe('placeholder');
    expect(configRowState(false, true, false)).toBe('hidden');
    expect(configRowState(false, false, null)).toBe('hidden');
    expect(configRowState(false, true, true)).toBe('row');
  });

  it('active state from the route, rail in the column order (archive before files, apps, tasks)', () => {
    const side = source('screens/ai/Sidebar.tsx');
    expect(side).not.toMatch(/location\.hash\.startsWith/);
    const rail = side.slice(side.indexOf('export function AiRail'));
    const at = (s: string) => rail.indexOf(s);
    expect(at("label={t('Archiv')}")).toBeGreaterThan(0);
    expect(at("label={t('Archiv')}")).toBeLessThan(at('<GalleryRow compact />'));
    expect(at('<GalleryRow compact />')).toBeLessThan(at('<AppsRow compact />'));
    expect(at('<AppsRow compact />')).toBeLessThan(at('<TasksRow compact />'));
  });
});
