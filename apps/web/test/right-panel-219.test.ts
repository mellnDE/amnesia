/// <reference types="node" />
import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { EN, setLanguage } from '@vault/shared';

/** 2.19 U-R: tabs in the right panel and unlinked mentions (2.20: the local graph moved into the graph view tab). */

vi.mock('../src/lib/connection', () => ({ api: { baseUrl: '', syncToken: '' }, IS_NATIVE: false, isRemoteMode: () => false }));

const store = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
};

const { useApp } = await import('../src/lib/store');
const { mergeNodes, nodeRadius } = await import('../src/workspace/graph-engine');
const { RIGHT_TABS, readRightTab, withoutLinked } = await import('../src/workspace/RightPanel');
const { writeUserItem } = await import('../src/lib/user-storage');

const ROOT = path.resolve(new URL('.', import.meta.url).pathname, '..');
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');

describe('right panel tabs', () => {
  it('details first, no local graph any more (2.20: in the graph view); translated labels', () => {
    setLanguage('de');
    const ids = RIGHT_TABS.map((t) => t.id as string);
    expect(ids[0]).toBe('details');
    expect(ids).not.toContain('graph');
    expect(new Set(ids).size).toBe(ids.length);
    // The translations of further tabs are checked by i18n.test (every t() key).
    for (const t of RIGHT_TABS.slice(0, 2)) expect(EN[t.label()], t.label()).toBeTruthy();
  });

  it('the open tab is kept per user; unknown values fall back to the details', () => {
    useApp.setState({ user: { id: 'u1' } as never });
    expect(readRightTab()).toBe('details');
    writeUserItem('vault.right.tab', 'similar');
    expect(readRightTab()).toBe('similar');
    expect(store.get('vault.right.tab@u1')).toBe('similar');
    // The local graph tab stored by 2.19: the details (the tab is gone).
    writeUserItem('vault.right.tab', 'graph');
    expect(readRightTab()).toBe('details');
    // Another user on the same browser: their own state.
    useApp.setState({ user: { id: 'u2' } as never });
    expect(readRightTab()).toBe('details');
    writeUserItem('vault.right.tab', 'gibt-es-nicht');
    expect(readRightTab()).toBe('details');
  });

  it('a tablist with roving focus and arrow keys; panels labelled by their tab', () => {
    const src = read('src/workspace/RightPanel.tsx');
    expect(src).toMatch(/role="tablist"/);
    expect(src).toMatch(/role="tab"/);
    expect(src).toMatch(/aria-selected=\{on\}/);
    expect(src).toMatch(/tabIndex=\{on \? 0 : -1\}/);
    expect(src).toMatch(/stepIndex\(RIGHT_TABS\.findIndex\(\(t\) => t\.id === tab\), e\.key, RIGHT_TABS\.length, 'horizontal'\)/);
    expect(src).not.toMatch(/right-tab-graph|LocalGraphPanel|vault\.right\.localGraph/);
    expect(src).toMatch(/role="tabpanel" id="right-tabpanel" aria-labelledby="right-tab-details"/);
    // Q-206 stays: one read of the note for headings and tags.
    expect(src.match(/extractMetadata\(/g)?.length).toBe(1);
  });

  it('unlinked mentions: folded by default, a toggle with aria-expanded, kept per user', () => {
    const src = read('src/workspace/RightPanel.tsx');
    expect(src).toMatch(/useState\(\(\) => readUserItem\(MENTIONS_KEY\) === '1'\)/);
    expect(src).toMatch(/className="sec-toggle" aria-expanded=\{open\}/);
    // The search runs only while open.
    expect(src).toMatch(/if \(!open\) return;\n\s+let alive = true;/);
  });
});

describe('withoutLinked (Prüfer U-R M-1)', () => {
  const place = (nth: number, text = 'Holz') => ({ snippet: text, nth, text });
  const data = {
    terms: ['Holz'],
    next: null,
    notes: [
      { path: 'A.md', title: 'A', count: 3, places: [place(0), place(1), place(2)] },
      { path: 'B.md', title: 'B', count: 1, places: [place(0)] },
      { path: 'C.md', title: 'C', count: 2, places: [place(0), place(1)] },
    ],
  };
  it('a linked place leaves its note, the later ones move up a number; a note linked as a whole leaves the list', () => {
    const r = withoutLinked(data, [{ source: 'A.md', places: [{ nth: 1 }] }], new Set(['A.md']));
    expect(r.notes[0]).toMatchObject({ path: 'A.md', count: 2 });
    expect(r.notes[0].places.map((p) => p.nth)).toEqual([0, 1]);
    expect(r.notes.map((n) => n.path)).toEqual(['A.md', 'B.md', 'C.md']);
    expect(withoutLinked(data, [{ source: 'B.md', places: [{ nth: 0 }] }, { source: 'C.md' }], new Set(['B.md', 'C.md'])).notes.map((n) => n.path)).toEqual(['A.md']);
    // Failed on the server: stays as it was.
    expect(withoutLinked(data, [{ source: 'C.md' }], new Set()).notes).toHaveLength(3);
  });
});

describe('graph view theme', () => {
  it('follows the light/dark switch and the system theme (matchMedia) with new colours', () => {
    const src = read('src/workspace/graph-engine.ts');
    expect(src).toMatch(/matchMedia\('\(prefers-color-scheme: dark\)'\)/);
    expect(src).toMatch(/dark\?\.addEventListener\('change', recolor\)/);
    expect(src).toMatch(/attributeFilter: \['class', 'data-theme', 'data-color-scheme', 'data-app-theme', 'style'\]/);
  });
});

describe('mergeNodes', () => {
  const rnd = () => 0.5;
  const built = (items: { id: string; title?: string; depth?: number }[], edges: [string, string][]) => ({
    items: items.map((i) => ({ id: i.id, title: i.title ?? i.id, kind: 'note' as const, path: i.id, folder: '', tags: [], ctime: 0 })),
    edges: edges.map(([a, b]) => ({ a, b, tag: false })),
    depthOf: new Map(items.map((i) => [i.id, i.depth ?? 1])),
    noCenter: false,
  });
  const byId = (nodes: { id: string }[]) => new Map(nodes.map((n) => [n.id, n as any]));
  it('nodes that stay keep their place; new ones start next to a neighbour; changed only for another set of nodes', () => {
    const a = mergeNodes(new Map(), built([{ id: 'A', depth: 0 }, { id: 'B' }], [['A', 'B']]), 0, rnd);
    expect(a.changed).toBe(true);
    const A = a.nodes.find((n) => n.id === 'A')!;
    expect([A.x, A.y]).toEqual([0, 0]);
    const B = a.nodes.find((n) => n.id === 'B')!;
    B.x = 100;
    B.y = 50;
    const b = mergeNodes(byId(a.nodes), built([{ id: 'A', depth: 0 }, { id: 'B', title: 'B neu' }, { id: 'C', depth: 2 }], [['A', 'B'], ['B', 'C']]), 0, rnd);
    expect(b.changed).toBe(true);
    const B2 = b.nodes.find((n) => n.id === 'B')!;
    expect(B2).toBe(B);
    expect([B2.x, B2.y, B2.title]).toEqual([100, 50, 'B neu']);
    const C = b.nodes.find((n) => n.id === 'C')!;
    expect(Math.hypot(C.x - 100, C.y - 50)).toBeLessThan(60);
    expect(b.edges.map(({ a, b }) => a.id + b.id)).toEqual(['AB', 'BC']);
    expect(B2.degree).toBe(2);
    // The same nodes again (an edit without new links): not set in motion.
    expect(mergeNodes(byId(b.nodes), built(b.nodes.map((n) => ({ id: n.id, depth: n.depth })), [['A', 'B']]), 0, rnd).changed).toBe(false);
    // Edges to nodes that are not there are left out.
    expect(mergeNodes(new Map(), built([{ id: 'A' }], [['A', 'X']]), 0, rnd).edges).toEqual([]);
  });

  it('another note in the middle: the picture moves so that it comes to the centre', () => {
    const a = mergeNodes(new Map(), built([{ id: 'A', depth: 0 }, { id: 'B' }], [['A', 'B']]), 0, rnd);
    const B = a.nodes.find((n) => n.id === 'B')!;
    B.x = 100;
    B.y = 40;
    const b = mergeNodes(byId(a.nodes), built([{ id: 'B', depth: 0 }, { id: 'A' }], [['A', 'B']]), 0, rnd);
    expect(b.nodes.map((n) => [n.id, n.x, n.y])).toEqual([
      ['B', 0, 0],
      ['A', -100, -40],
    ]);
  });

  it('the note of a local graph is the largest node', () => {
    const s = { nodeSize: 1, sizeByLinks: true };
    expect(nodeRadius({ degree: 4, depth: 0, kind: 'note' }, s, true)).toBeGreaterThan(nodeRadius({ degree: 4, depth: 1, kind: 'note' }, s, true));
    expect(nodeRadius({ degree: 9, depth: 1, kind: 'tag' }, s, true)).toBe(4);
    expect(nodeRadius({ degree: 9, depth: 1, kind: 'note' }, { nodeSize: 2, sizeByLinks: false }, false)).toBe(8);
  });
});

describe('styles', () => {
  it('own block in styles.css; no local graph or dialog graph styles left (2.20)', () => {
    const css = read('src/styles.css');
    const at = css.indexOf('/* ---- 2.19 U-R:');
    expect(at).toBeGreaterThan(0);
    const block = css.slice(at);
    expect(block).toMatch(/\.right-tabs \{/);
    expect(block).toMatch(/\.mention-place \{/);
    expect(css).not.toMatch(/\.local-graph|\.graph-canvas|\.right-graph-body/);
  });
});
