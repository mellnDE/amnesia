/// <reference types="node" />
import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { TreeEntry } from '@vault/shared';

/** 2.19.1: right panel – backlinks follow links from other notes (B-5), mentions header (B-2). 2.20: the local graph moved into the graph view. */

vi.mock('../src/lib/connection', () => ({ api: { baseUrl: '', syncToken: '' }, IS_NATIVE: false, isRemoteMode: () => false }));
(globalThis as any).localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} };

const { linkSourcesSignature, linksRefreshDelay, LINKS_MAX_WAIT_MS, LINKS_REFRESH_MS } = await import('../src/workspace/RightPanel');
const { connectionCount } = await import('../src/workspace/GraphView');

const ROOT = path.resolve(new URL('.', import.meta.url).pathname, '..');
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');

const file = (p: string, mtime = 1, size = 10, o: Partial<TreeEntry> = {}): TreeEntry => ({ path: p, type: 'file', id: p, mtime, size, ...o });

describe('B-5: what reloads the local graph and the backlinks', () => {
  const tree = [file('Ziel.md'), file('Start.md'), file('Ordner', 0, 0, { type: 'folder' }), file('Bild.png', 3, 400)];
  const sig = (entries: TreeEntry[]) => linkSourcesSignature(entries, 'Ziel.md');

  it('another note saved (a link to the open one added), created, renamed or deleted: the fingerprint changes', () => {
    const base = sig(tree);
    expect(sig([file('Ziel.md'), file('Start.md', 2, 20), tree[2], tree[3]])).not.toBe(base);
    expect(sig([...tree, file('Neu.md')])).not.toBe(base);
    expect(sig([file('Ziel.md'), file('Anfang.md'), tree[2], tree[3]])).not.toBe(base);
    expect(sig([file('Ziel.md'), tree[2], tree[3]])).not.toBe(base);
    expect(sig([file('Ziel.md'), file('Start.md', 1, 10, { protection: { id: 'p', lockRead: true } }), tree[2], tree[3]])).not.toBe(base);
  });

  it('the open note saving (typing in it), a new tree with the same entries, another order: unchanged', () => {
    const base = sig(tree);
    expect(sig([file('Ziel.md', 99, 999), ...tree.slice(1)])).toBe(base);
    expect(sig(tree.map((e) => ({ ...e })))).toBe(base);
    expect(sig([...tree].reverse())).toBe(base);
  });

  it('a rename to a name of the same length, a map like the store’s: also seen', () => {
    const base = sig(tree);
    expect(sig([file('Ziel.md'), file('Stop.md'), tree[2], tree[3]])).not.toBe(base);
    const map = new Map(tree.map((e) => [e.path, e] as const));
    expect(linkSourcesSignature(map, 'Ziel.md')).toBe(base);
    expect(linkSourcesSignature(map, 'Start.md')).not.toBe(base);
  });

  it('R1 round 2: a folder renamed to a name of the same length, only inner characters changed – also seen', () => {
    const inner = [file('Ziel.md'), file('Projekte/Alt/X.md'), file('Projekte/Alt/Y.md')];
    const moved = [file('Ziel.md'), file('Projekte/Neu/X.md'), file('Projekte/Neu/Y.md')];
    expect(linkSourcesSignature(moved, 'Ziel.md')).not.toBe(linkSourcesSignature(inner, 'Ziel.md'));
  });

  it('K1: cheap and once per tree – 50 000 files, the details and the graph asking for several notes', () => {
    /** The store's map, counting how often the files are gone through. */
    class CountingMap extends Map<string, TreeEntry> {
      passes = 0;
      values() {
        this.passes++;
        return super.values();
      }
      [Symbol.iterator]() {
        this.passes++;
        return super[Symbol.iterator]();
      }
    }
    const big = new CountingMap();
    for (let i = 0; i < 50_000; i++) big.set(`Ordner ${i % 300}/Notiz mit langem Namen ${i}.md`, file(`Ordner ${i % 300}/Notiz mit langem Namen ${i}.md`, 1_790_000_000_000 + i, 1000 + i));
    const t = performance.now();
    const first = linkSourcesSignature(big, 'Ordner 1/Notiz mit langem Namen 1.md');
    for (let i = 0; i < 20; i++) linkSourcesSignature(big, `Ordner ${i % 300}/Notiz mit langem Namen ${i}.md`);
    // One pass for the tree, the open note taken out by itself (before: a pass – and a hash over every path character
    // – per call, i.e. per panel and note).
    expect(big.passes).toBe(1);
    expect(performance.now() - t).toBeLessThan(1000);
    expect(linkSourcesSignature(big, 'Ordner 1/Notiz mit langem Namen 1.md')).toBe(first);
  });

  it('K2: a pause of LINKS_REFRESH_MS, but changes elsewhere wait LINKS_MAX_WAIT_MS at most', () => {
    expect(linksRefreshDelay(null, 10_000)).toBe(LINKS_REFRESH_MS);
    expect(linksRefreshDelay(10_000, 10_000)).toBe(LINKS_REFRESH_MS);
    expect(linksRefreshDelay(10_000, 10_000 + LINKS_MAX_WAIT_MS - 500)).toBe(500);
    expect(linksRefreshDelay(10_000, 10_000 + LINKS_MAX_WAIT_MS + 3000)).toBe(0);
  });

  it('the panel uses it for the backlinks; the graph view loads again after tree or content changes (debounced)', () => {
    const src = read('src/workspace/RightPanel.tsx');
    expect(src).not.toContain('function LocalGraphPanel');
    expect(src).toContain('}, [vaultId, path, contentVersion, tab, sources]);');
    const graph = read('src/workspace/GraphView.tsx');
    expect(graph).toMatch(/const id = setTimeout\(load, loaded\.current \? RELOAD_MS : 0\);/);
    expect(graph).toContain('}, [vaultId, entries, contentVersion]);');
    expect(src).toContain('useMemo(() => linkSourcesSignature(entries, path), [entries, path])');
  });
});

describe('B-2: header of the unlinked mentions on one line', () => {
  it('only the title in the header (one line, left-aligned, ellipsis as a fallback); "Alle verlinken" in a row of its own', () => {
    const src = read('src/workspace/RightPanel.tsx');
    const section = src.slice(src.indexOf('<div className="panel-section unlinked-mentions">'));
    const header = section.slice(0, section.indexOf('</h4>'));
    expect(header).toMatch(/<span className="sec-label" title=\{label\}>/);
    expect(header).not.toContain('mentions-all');
    expect(section).toMatch(/\{open && writablePlaces >= 2 && \(\s*<div className="mentions-actions">\s*<button type="button" className="btn small mentions-all"/);
    const css = read('src/styles.css');
    expect(css).toMatch(/\.unlinked-mentions h4 \.sec-label \{[^}]*text-overflow: ellipsis;[^}]*white-space: nowrap;/);
    expect(css).toMatch(/\.unlinked-mentions h4 button\.sec-toggle \{[^}]*min-width: 0;[^}]*text-align: left;/);
    expect(css).toMatch(/\.mentions-actions \{[^}]*justify-content: flex-end;/);
  });
});

describe('B-12: connections counted as drawn', () => {
  it('Start→Ziel and Ziel→Start are one line; tags and self-links are not connections', () => {
    expect(connectionCount([['Start.md', 'Ziel.md'], ['Ziel.md', 'Start.md']])).toBe(1);
    expect(connectionCount([['Start.md', 'Ziel.md'], ['Start.md', 'Ziel.md'], ['Ziel.md', 'Eins.md'], ['Ziel.md', '\0tag:projekt'], ['Ziel.md', 'Ziel.md']])).toBe(2);
    expect(connectionCount([])).toBe(0);
  });

  it('the graph view shows that count', () => {
    const src = read('src/workspace/GraphView.tsx');
    expect(src).toMatch(/const connections = built \? connectionCount\(built\.edges\.map\(\(e\) => \[e\.a, e\.b\] as const\)\) : 0;/);
  });
});

describe('B-20: the text beside the tabs', () => {
  const css = read('src/styles.css');
  const header = /\.right-header > \.vault-name\.file-title \{([^}]*)\}/.exec(css)?.[1] ?? '';
  const panel = read('src/workspace/RightPanel.tsx');

  it('is right-aligned in a block that cuts with an ellipsis, only in the right panel', () => {
    expect(header).toMatch(/display: block/);
    expect(header).toMatch(/text-align: right/);
    expect(header).toMatch(/overflow: hidden/);
    expect(css).toMatch(/\.right-header > \.file-title > \.inline-rename-input \{ text-align: right; \}/);
    // Elsewhere the title stays as it was.
    expect(css).not.toMatch(/(^|\n)\.file-title \{[^}]*text-align: right/);
    expect(css).not.toMatch(/\.sidebar-header \.vault-name\.file-title \{[^}]*text-align: right/);
  });

  it('every tab shows its text in the element that carries the ellipsis', () => {
    expect(panel).toMatch(/<span className="file-title-text">\{tr\('Details'\)\}<\/span>/);
    expect(panel).toMatch(/file-title"><span className="file-title-text">\{RIGHT_TABS/);
    expect(panel).not.toContain('right-tab-name');
  });
});
