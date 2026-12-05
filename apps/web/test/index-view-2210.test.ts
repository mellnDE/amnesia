/// <reference types="node" />
import { beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { setLanguage, type TreeEntry } from '@vault/shared';
import { allFolders, headingNumbers, indexRows, indexTree, matchAt, type IndexHeading, type IndexRowOptions } from '../src/workspace/index-tree';
import { buildTree } from '../src/workspace/tree-build';
import { treeComparator } from '../src/workspace/tree-select';
import { INDEX_VIEW, isViewPath, viewTitle } from '../src/workspace/view-tabs';

/** 2.21: index view – the vault as a table of contents in the file tree's order (variant "A · Gliederung"). */

const SRC = path.resolve(new URL('.', import.meta.url).pathname, '../src');
const source = (file: string) => fs.readFileSync(path.join(SRC, file), 'utf8');

beforeAll(() => setLanguage('de'));

const entries = (...paths: string[]) => new Map<string, TreeEntry>(paths.map((p) => [p.replace(/\/$/, ''), { path: p.replace(/\/$/, ''), type: p.endsWith('/') ? 'folder' : 'file' }]));

const VAULT = entries('Projekte/', 'Projekte/Vault/', 'Projekte/Vault/Roadmap.md', 'Projekte/Vault/Ideen.md', 'Projekte/Übersicht.md', 'Projekte/Plan.base', 'Bilder/', 'Bilder/a.png', 'Rezepte/', 'Rezepte/Brot.md', 'Willkommen.md', 'foto.jpg');

const opts = (o: Partial<IndexRowOptions> = {}): IndexRowOptions => ({ expanded: new Set(), openNotes: new Set(), showHeadings: true, query: '', headings: () => undefined, ...o });
const names = (rows: { name: string }[]) => rows.map((r) => r.name);

describe('index tree', () => {
  it('lists folders, notes and bases in the tree order; folders without documents and other files are left out', () => {
    const idx = indexTree(buildTree(VAULT, null));
    expect(idx.roots.map((n) => n.name)).toEqual(['Projekte', 'Rezepte', 'Willkommen']);
    expect(idx.roots[0]!.children.map((n) => [n.name, n.kind, n.number])).toEqual([
      ['Vault', 'folder', '1.1'],
      ['Plan.base', 'base', '1.2'],
      ['Übersicht', 'note', '1.3'],
    ]);
    expect(idx.roots[0]!.notes).toBe(3);
    expect(idx.notes).toBe(5);
    expect(idx.folders).toBe(3);
    expect(allFolders(idx.roots)).toEqual(['Projekte', 'Projekte/Vault', 'Rezepte']);
  });

  it('follows the custom order and the personal sort order like the file tree', () => {
    const custom = indexTree(buildTree(VAULT, { '': ['Willkommen.md', 'Rezepte'] }, { foldersFirst: false, unsorted: 'end' }));
    expect(custom.roots.map((n) => n.name)).toEqual(['Willkommen', 'Rezepte', 'Projekte']);
    const desc = indexTree(buildTree(VAULT, null, { foldersFirst: false, unsorted: 'end', compare: treeComparator('name-desc') }));
    expect(desc.roots.map((n) => n.name)).toEqual(['Rezepte', 'Projekte', 'Willkommen']);
  });

  it('renders only open folders, with numbers that stay while filtering', () => {
    const { roots } = indexTree(buildTree(VAULT, null));
    expect(names(indexRows(roots, opts()))).toEqual(['Projekte', 'Rezepte', 'Willkommen']);
    const rows = indexRows(roots, opts({ expanded: new Set(['Projekte']) }));
    expect(rows.map((r) => [r.name, r.level, r.number, r.open])).toEqual([
      ['Projekte', 1, '1', true],
      ['Vault', 2, '1.1', false],
      ['Plan.base', 2, '1.2', false],
      ['Übersicht', 2, '1.3', false],
      ['Rezepte', 1, '2', false],
      ['Willkommen', 1, '3', false],
    ]);
    expect(rows[0]!.notes).toBe(3);
    // Filter: the way to the match opens; case and diacritics are ignored; the match is marked.
    const hits = indexRows(roots, opts({ query: 'IDEE' }));
    expect(hits.map((r) => [r.name, r.number])).toEqual([
      ['Projekte', '1'],
      ['Vault', '1.1'],
      ['Ideen', '1.1.1'],
    ]);
    expect(hits[2]!.hit).toEqual([0, 4]);
    expect(names(indexRows(roots, opts({ query: 'ubersicht' })))).toEqual(['Projekte', 'Übersicht']);
    expect(indexRows(roots, opts({ query: 'nichts' }))).toEqual([]);
  });

  it('a folder found by its name keeps its own open state', () => {
    const { roots } = indexTree(buildTree(VAULT, null));
    expect(names(indexRows(roots, opts({ query: 'rezep' })))).toEqual(['Rezepte']);
    expect(names(indexRows(roots, opts({ query: 'rezep', expanded: new Set(['Rezepte']) })))).toEqual(['Rezepte', 'Brot']);
  });

  it('shows loaded headings of unfolded notes, numbered by level; the filter finds loaded headings only', () => {
    const { roots } = indexTree(buildTree(VAULT, null));
    const heads: Record<string, IndexHeading[]> = { 'Willkommen.md': [{ level: 2, text: 'Start' }, { level: 3, text: 'Konto' }, { level: 3, text: 'Sync' }, { level: 2, text: 'Hilfe' }], 'Rezepte/Brot.md': [] };
    const o = opts({ openNotes: new Set(['Willkommen.md', 'Rezepte/Brot.md']), expanded: new Set(['Rezepte']), headings: (p) => heads[p] });
    const rows = indexRows(roots, o);
    expect(rows.map((r) => [r.kind, r.name, r.level, r.number])).toEqual([
      ['folder', 'Projekte', 1, '1'],
      ['folder', 'Rezepte', 1, '2'],
      ['note', 'Brot', 2, '2.1'],
      ['empty', '', 3, ''],
      ['note', 'Willkommen', 1, '3'],
      ['heading', 'Start', 2, '3.1'],
      ['heading', 'Konto', 3, '3.1.1'],
      ['heading', 'Sync', 3, '3.1.2'],
      ['heading', 'Hilfe', 2, '3.2'],
    ]);
    expect(rows.find((r) => r.name === 'Sync')!.heading).toBe('Sync');
    // Headings off: notes are no longer expandable.
    expect(indexRows(roots, { ...o, showHeadings: false }).some((r) => r.kind === 'heading' || r.expandable && r.kind === 'note')).toBe(false);
    // Locked notes show no headings.
    expect(indexRows(roots, { ...o, locked: (p) => p === 'Willkommen.md' }).some((r) => r.kind === 'heading')).toBe(false);
    // Filter on a loaded heading: only the matching headings, the note opened for them.
    const hit = indexRows(roots, { ...o, openNotes: new Set(), query: 'kont' });
    expect(hit.map((r) => [r.name, r.number])).toEqual([
      ['Willkommen', '3'],
      ['Konto', '3.1.1'],
    ]);
    // Headings not loaded do not count.
    expect(indexRows(roots, opts({ query: 'kont' }))).toEqual([]);
  });

  it('numbers headings by their levels', () => {
    expect(headingNumbers([{ level: 1, text: 'a' }, { level: 3, text: 'b' }, { level: 2, text: 'c' }, { level: 2, text: 'd' }, { level: 1, text: 'e' }])).toEqual(['1', '1.1', '1.2', '1.3', '2']);
    expect(matchAt('Größe', 'gro')).toEqual([0, 3]);
    expect(matchAt('abc', '')).toBeNull();
  });

  it('is a view tab with its ribbon button, tab icon and command', () => {
    expect(isViewPath(INDEX_VIEW)).toBe(true);
    expect(viewTitle(INDEX_VIEW)).toBe('Index');
    const ribbon = source('workspace/Ribbon.tsx');
    // Directly below the graph button.
    expect(ribbon.indexOf('openFile(INDEX_VIEW')).toBeGreaterThan(ribbon.indexOf('openGraphView(store)'));
    expect(ribbon.indexOf('openFile(INDEX_VIEW')).toBeLessThan(ribbon.indexOf('openFile(TASKS_VIEW'));
    expect(source('workspace/TabBar.tsx')).toContain('INDEX_VIEW ? <ListTree');
    expect(source('workspace/ViewArea.tsx')).toContain("import('./IndexView')");
    expect(source('workspace/commands.ts')).toContain("id: 'index.open'");
    // The file tree and the index share the order.
    expect(source('workspace/FileTree.tsx')).toContain('useVaultTree()');
    expect(source('workspace/IndexView.tsx')).toContain('useVaultTree()');
  });
});
