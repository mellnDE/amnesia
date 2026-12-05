/// <reference types="node" />
import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { VaultGraphDTO } from '@vault/shared';
import {
  buildGraph,
  colorOrder,
  connectionCount,
  GRAPH_DEFAULTS,
  graphMatcher,
  graphSettingsKey,
  graphSource,
  groupMatchers,
  legendChips,
  linkCounts,
  nodeColor,
  readGraphSettings,
  timeRange,
  type GraphItem,
  type GraphSettings,
} from '../src/workspace/graph-model';
import { BH_FROM, nextInDirection, repel, simulate, type SimNode } from '../src/workspace/graph-engine';
import { GRAPH_VIEW, isViewPath, TASKS_VIEW, viewTitle } from '../src/workspace/view-tabs';
import { onGraphRequest, openGraphView, takeGraphRequest } from '../src/workspace/graph-open';

/** 2.20: the graph view as a tab – settings, filter (search syntax), local graph, groups, legend, layout. */

const ROOT = path.resolve(new URL('.', import.meta.url).pathname, '..');
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');

const dto: VaultGraphDTO = {
  nodes: [
    { path: 'Start.md', title: 'Start', ctime: 100 },
    { path: 'Projekte/Gartenhaus.md', title: 'Gartenhaus', tags: ['projekt', 'Garten/Holz'], ctime: 200 },
    { path: 'Projekte/Werkbank.md', title: 'Werkbank', tags: ['projekt'], ctime: 300 },
    { path: 'Reisen/Lissabon.md', title: 'Lissabon', tags: ['reise'], ctime: 400 },
    { path: 'Reisen/Porto.md', title: 'Porto', tags: ['reise'], ctime: 500 },
    { path: 'Einsam.md', title: 'Einsam', ctime: 600 },
    { path: 'Tresor/Geheim.md', title: 'Geheim', ctime: 700, locked: true },
  ],
  edges: [
    ['Start.md', 'Projekte/Gartenhaus.md'],
    ['Projekte/Gartenhaus.md', 'Projekte/Werkbank.md'],
    ['Start.md', 'Reisen/Lissabon.md'],
    ['Reisen/Lissabon.md', 'Reisen/Porto.md'],
    ['Tresor/Geheim.md', 'Start.md'],
  ],
  files: [
    { path: 'Anhänge/plan.pdf', title: 'plan.pdf', ctime: 250 },
    { path: 'lose.png', title: 'lose.png' },
  ],
  fileEdges: [['Projekte/Gartenhaus.md', 'Anhänge/plan.pdf']],
  ghosts: [{ id: '\0ghost:madeira', title: 'Madeira', target: 'Madeira' }],
  ghostEdges: [['Reisen/Lissabon.md', '\0ghost:madeira']],
  truncated: false,
};
const src = graphSource(dto);
const S = (p: Partial<GraphSettings> = {}): GraphSettings => ({ ...readGraphSettings(null), ...p });
const ids = (b: { items: GraphItem[] }) => b.items.map((i) => i.id).sort();

describe('view tab', () => {
  it('":graph" is a view path with its own title, next to the tasks', () => {
    expect(isViewPath(GRAPH_VIEW)).toBe(true);
    expect(isViewPath(TASKS_VIEW)).toBe(true);
    expect(isViewPath(':gibt-es-nicht')).toBe(false);
    expect(viewTitle(GRAPH_VIEW)).toBe('Graph');
  });

  it('opening: the tab (the open one again), locally for the open note; a mounted view hears the request', () => {
    const openFile = vi.fn();
    let active = 'Notizen/Ziel.md';
    const store = { getState: () => ({ openFile, activePath: () => active }) } as any;
    openGraphView(store);
    expect(openFile).toHaveBeenLastCalledWith(':graph', { newTab: true });
    expect(takeGraphRequest()).toBeNull();
    openGraphView(store, { local: true });
    expect(takeGraphRequest()).toEqual({ mode: 'local', center: 'Notizen/Ziel.md' });
    expect(takeGraphRequest()).toBeNull();
    // From the graph tab itself (no note open there): local for the note shown so far.
    active = ':graph';
    const heard: unknown[] = [];
    const off = onGraphRequest((r) => heard.push(r));
    openGraphView(store, { local: true });
    off();
    expect(heard).toEqual([{ mode: 'local', center: null }]);
    expect(takeGraphRequest()).toBeNull();
  });
});

describe('settings', () => {
  it('defaults, broken JSON, wrong types and out-of-range numbers fall back or are clamped', () => {
    expect(readGraphSettings(null)).toEqual({ ...GRAPH_DEFAULTS, groups: [], openSecs: ['filter'] });
    expect(readGraphSettings('{kaputt')).toEqual(readGraphSettings(null));
    expect(readGraphSettings('[1,2]')).toEqual(readGraphSettings(null));
    const s = readGraphSettings(
      JSON.stringify({ mode: 'local', depth: 3, search: 'tag:#x', showTags: true, orphans: 'nein', repel: 99, linkDist: 1, nodeSize: Number.NaN, colorBy: 'regenbogen', openSecs: ['forces', 'kaputt', 'filter'], extra: 1 }),
    );
    expect(s).toMatchObject({ mode: 'local', depth: 3, search: 'tag:#x', showTags: true, orphans: true, repel: 20, linkDist: 30, nodeSize: 1, colorBy: 'folder', openSecs: ['filter', 'forces'] });
    expect((s as any).extra).toBeUndefined();
    expect(readGraphSettings(JSON.stringify({ depth: 7, mode: 'galaxie' }))).toMatchObject({ depth: 1, mode: 'global' });
  });

  it('groups keep a known colour and a short query, at most 20', () => {
    const groups = [{ q: 'path:A', c: 'blue' }, { q: 'x', c: 'neon' }, { q: 7, c: 'red' }, null, { q: 'y'.repeat(400), c: 'teal' }, ...Array.from({ length: 30 }, () => ({ q: 'z', c: 'green' }))];
    const s = readGraphSettings(JSON.stringify({ groups }));
    expect(s.groups[0]).toEqual({ q: 'path:A', c: 'blue' });
    expect(s.groups[1].q).toHaveLength(300);
    expect(s.groups).toHaveLength(20);
  });

  it('kept per user and vault; the view stores them in user storage, not the sheet state on phones', () => {
    expect(graphSettingsKey('v1')).toBe('vault.graph.v1');
    const view = read('src/workspace/GraphView.tsx');
    expect(view).toContain('writeUserItem(graphSettingsKey(vaultId), JSON.stringify(keep))');
    expect(view).toContain('readGraphSettings(readUserItem(graphSettingsKey(vaultId)))');
  });
});

describe('filter (search syntax)', () => {
  const it_ = (id: string) => src.items.get(id)!;
  const m = (q: string) => graphMatcher(q)!;
  it('empty query: everything', () => expect(graphMatcher('  ')).toBeNull());
  it('path:, file:, tag: (nested, with or without #), text, negation, quotes, case and diacritics', () => {
    expect(m('path:projekte')(it_('Projekte/Gartenhaus.md'))).toBe(true);
    expect(m('path:projekte')(it_('Start.md'))).toBe(false);
    expect(m('file:garten')(it_('Projekte/Gartenhaus.md'))).toBe(true);
    expect(m('file:projekte')(it_('Projekte/Gartenhaus.md'))).toBe(false);
    expect(m('tag:#projekt')(it_('Projekte/Werkbank.md'))).toBe(true);
    expect(m('tag:garten')(it_('Projekte/Gartenhaus.md'))).toBe(true);
    expect(m('tag:gar')(it_('Projekte/Gartenhaus.md'))).toBe(false);
    expect(m('LISSABON')(it_('Reisen/Lissabon.md'))).toBe(true);
    expect(m('reisen')(it_('Reisen/Porto.md'))).toBe(true);
    expect(m('path:reisen -porto')(it_('Reisen/Porto.md'))).toBe(false);
    expect(m('path:reisen -porto')(it_('Reisen/Lissabon.md'))).toBe(true);
    expect(m('-tag:reise')(it_('Reisen/Porto.md'))).toBe(false);
    expect(m('path:"Anhänge/"')(it_('Anhänge/plan.pdf'))).toBe(true);
    expect(m('path:anhange')(it_('Anhänge/plan.pdf'))).toBe(true);
    // Ghosts have no path: path: never matches them, their title does.
    expect(m('path:madeira')(it_('\0ghost:madeira'))).toBe(false);
    expect(m('madeira')(it_('\0ghost:madeira'))).toBe(true);
  });
});

describe('what the graph shows', () => {
  it('global: notes and ghosts; attachments and tags on request; existing files only; orphans', () => {
    const g = buildGraph(src, S(), null);
    expect(ids(g)).toEqual(['\0ghost:madeira', 'Einsam.md', 'Projekte/Gartenhaus.md', 'Projekte/Werkbank.md', 'Reisen/Lissabon.md', 'Reisen/Porto.md', 'Start.md', 'Tresor/Geheim.md']);
    expect(g.depthOf).toBeNull();
    expect(ids(buildGraph(src, S({ showAttach: true }), null))).toContain('Anhänge/plan.pdf');
    expect(ids(buildGraph(src, S({ existingOnly: true }), null))).not.toContain('\0ghost:madeira');
    expect(ids(buildGraph(src, S({ orphans: false }), null))).not.toContain('Einsam.md');
    const tags = buildGraph(src, S({ showTags: true }), null);
    // One node per tag ignoring case; locked notes bring none.
    expect(tags.items.filter((i) => i.kind === 'tag').map((i) => i.title).sort()).toEqual(['#Garten/Holz', '#projekt', '#reise']);
    expect(tags.edges.filter((e) => e.tag)).toHaveLength(5);
    // Tags do not count as connections.
    expect(connectionCount(tags.edges.map((e) => [e.a, e.b]))).toBe(connectionCount(buildGraph(src, S(), null).edges.map((e) => [e.a, e.b])));
  });

  it('local: depth 1–3 around the note, incoming/outgoing, links between neighbours; no note: noCenter', () => {
    const l1 = buildGraph(src, S({ mode: 'local', depth: 1 }), 'Start.md');
    expect(ids(l1)).toEqual(['Projekte/Gartenhaus.md', 'Reisen/Lissabon.md', 'Start.md', 'Tresor/Geheim.md']);
    expect(l1.depthOf!.get('Start.md')).toBe(0);
    const l2 = buildGraph(src, S({ mode: 'local', depth: 2 }), 'Start.md');
    expect(ids(l2)).toEqual(['\0ghost:madeira', 'Projekte/Gartenhaus.md', 'Projekte/Werkbank.md', 'Reisen/Lissabon.md', 'Reisen/Porto.md', 'Start.md', 'Tresor/Geheim.md']);
    expect(l2.depthOf!.get('Reisen/Porto.md')).toBe(2);
    expect(ids(buildGraph(src, S({ mode: 'local', depth: 1, incoming: false }), 'Start.md'))).not.toContain('Tresor/Geheim.md');
    expect(ids(buildGraph(src, S({ mode: 'local', depth: 1, outgoing: false }), 'Start.md'))).toEqual(['Start.md', 'Tresor/Geheim.md']);
    // Without links between neighbours: only links across depths.
    const noNb = buildGraph(src, S({ mode: 'local', depth: 2, neighborLinks: false }), 'Projekte/Werkbank.md');
    expect(noNb.edges.every((e) => noNb.depthOf!.get(e.a) !== noNb.depthOf!.get(e.b))).toBe(true);
    expect(buildGraph(src, S({ mode: 'local' }), null)).toMatchObject({ noCenter: true, items: [] });
    expect(buildGraph(src, S({ mode: 'local' }), 'Gibt es nicht.md').noCenter).toBe(true);
  });

  it('the filter keeps the centre note; tags without a note left go; timelapse by creation time', () => {
    const f = buildGraph(src, S({ mode: 'local', depth: 2, search: 'path:reisen' }), 'Start.md');
    expect(ids(f)).toEqual(['Reisen/Lissabon.md', 'Reisen/Porto.md', 'Start.md']);
    const t = buildGraph(src, S({ showTags: true, search: 'path:reisen' }), null);
    expect(t.items.filter((i) => i.kind === 'tag').map((i) => i.title)).toEqual(['#reise']);
    expect(ids(buildGraph(src, S(), null, 250))).toEqual(['Projekte/Gartenhaus.md', 'Start.md']);
    // Ghosts appear with the first note linking them, attachments without a time likewise.
    expect(src.items.get('\0ghost:madeira')!.ctime).toBe(400);
    expect(timeRange(src)).toEqual({ from: 100, to: 700 });
  });

  it('server data: unknown endpoints are dropped; hover card counts', () => {
    const s2 = graphSource({ ...dto, edges: [...dto.edges, ['Start.md', 'Weg.md']] });
    expect(s2.links.some(([, b]) => b === 'Weg.md')).toBe(false);
    expect(linkCounts(src, 'Start.md')).toEqual({ out: 2, in: 1 });
    expect(src.items.get('Tresor/Geheim.md')).toMatchObject({ locked: true, tags: [] });
    expect(src.items.get('Projekte/Gartenhaus.md')!.folder).toBe('Projekte');
    expect(src.items.get('Start.md')!.folder).toBe('');
  });
});

describe('colour groups and legend', () => {
  const order = colorOrder(src);
  it('folders and first tags by number of notes, then name', () => {
    expect(order.folders).toEqual(['Projekte', 'Reisen', 'Tresor']);
    expect(order.tags).toEqual(['projekt', 'reise']);
  });

  it('by folder, tag, custom groups (first match wins), none; kinds keep their look', () => {
    const it_ = (id: string) => src.items.get(id)!;
    const none = groupMatchers([]);
    expect(nodeColor(it_('Projekte/Werkbank.md'), { colorBy: 'folder' }, order, none)).toBe('purple');
    expect(nodeColor(it_('Reisen/Porto.md'), { colorBy: 'folder' }, order, none)).toBe('blue');
    expect(nodeColor(it_('Start.md'), { colorBy: 'folder' }, order, none)).toBe('muted');
    expect(nodeColor(it_('Reisen/Porto.md'), { colorBy: 'tags' }, order, none)).toBe('blue');
    const groups = groupMatchers([{ q: '', c: 'red' }, { q: 'tag:#reise', c: 'orange' }, { q: 'path:reisen', c: 'green' }]);
    expect(nodeColor(it_('Reisen/Porto.md'), { colorBy: 'custom' }, order, groups)).toBe('orange');
    expect(nodeColor(it_('Start.md'), { colorBy: 'custom' }, order, groups)).toBe('muted');
    expect(nodeColor(it_('Reisen/Porto.md'), { colorBy: 'none' }, order, none)).toBe('muted');
    expect(nodeColor(it_('\0ghost:madeira'), { colorBy: 'folder' }, order, none)).toBe('ghost');
    expect(nodeColor(it_('Anhänge/plan.pdf'), { colorBy: 'folder' }, order, none)).toBe('attach');
  });

  it('legend chips set a filter query; kinds shown as chips without a query', () => {
    const b = buildGraph(src, S({ showAttach: true, showTags: true }), null);
    const chips = legendChips(b, S(), order);
    expect(chips.slice(0, 3).map((c) => [c.label, c.q])).toEqual([
      ['Projekte', 'path:Projekte/'],
      ['Reisen', 'path:Reisen/'],
      ['Tresor', 'path:Tresor/'],
    ]);
    expect(chips.slice(3).map((c) => [c.label, c.q, c.shape])).toEqual([
      ['ghost', null, 'ring'],
      ['attach', null, 'square'],
      ['tag', null, 'diamond'],
    ]);
    // A chip's query matches the notes it stands for.
    expect(buildGraph(src, S({ search: chips[1].q! }), null).items.map((i) => i.id).sort()).toEqual(['Reisen/Lissabon.md', 'Reisen/Porto.md']);
    expect(legendChips(b, S({ colorBy: 'tags' }), order).map((c) => c.q)).toContain('tag:#reise');
    expect(legendChips(b, S({ colorBy: 'custom', groups: [{ q: ' path:X ', c: 'red' }, { q: '', c: 'blue' }] }), order)[0]).toMatchObject({ label: 'path:X', q: 'path:X', color: 'red' });
  });
});

describe('layout', () => {
  const nodes = (n: number, seed = 1): SimNode[] => {
    let s = seed;
    const rnd = () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646;
    return Array.from({ length: n }, (_, i) => ({ id: String(i), title: String(i), kind: 'note' as const, path: null, folder: null, tags: [], ctime: 0, x: rnd() * 600 - 300, y: rnd() * 600 - 300, vx: 0, vy: 0, degree: 0, depth: 1, born: 0 }));
  };
  it('Barnes-Hut from BH_FROM nodes: close to the exact pairwise push', () => {
    const exact = nodes(BH_FROM + 100);
    const approx = exact.map((n) => ({ ...n }));
    // Pairwise for the reference (split into small groups is not the same: compute directly).
    for (let i = 0; i < exact.length; i++)
      for (let j = i + 1; j < exact.length; j++) {
        const a = exact[i];
        const b = exact[j];
        let dx = a.x - b.x;
        let dy = a.y - b.y;
        const d2 = dx * dx + dy * dy || 0.01;
        if (d2 > 300_000) continue;
        const d = Math.sqrt(d2);
        const f = 1400 / d2;
        dx /= d;
        dy /= d;
        a.vx += dx * f;
        a.vy += dy * f;
        b.vx -= dx * f;
        b.vy -= dy * f;
      }
    repel(approx, 1400, 1);
    let err = 0;
    let mag = 0;
    for (let i = 0; i < exact.length; i++) {
      err += Math.hypot(exact[i].vx - approx[i].vx, exact[i].vy - approx[i].vy);
      mag += Math.hypot(exact[i].vx, exact[i].vy);
    }
    expect(err / mag).toBeLessThan(0.15);
  });

  it('5000 nodes: one step stays fast', () => {
    const ns = nodes(5000, 7);
    const edges = ns.slice(1).map((n, i) => ({ a: ns[i], b: n, tag: false }));
    const t0 = performance.now();
    simulate(ns, edges, GRAPH_DEFAULTS, 1);
    expect(performance.now() - t0).toBeLessThan(400);
    expect(ns.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y))).toBe(true);
  });

  it('arrow keys pick the next node in that direction', () => {
    const at = (id: string, x: number, y: number) => ({ ...nodes(1)[0], id, x, y });
    const c = at('c', 0, 0);
    const list = [c, at('r', 100, 10), at('far', 300, 0), at('u', 5, -80), at('d', -10, 60)];
    expect(nextInDirection(list, c, 'ArrowRight')!.id).toBe('r');
    expect(nextInDirection(list, c, 'ArrowUp')!.id).toBe('u');
    expect(nextInDirection(list, c, 'ArrowDown')!.id).toBe('d');
    expect(nextInDirection(list, c, 'ArrowLeft')!.id).toBe('d');
    expect(nextInDirection([c], c, 'ArrowLeft')).toBeNull();
  });
});

describe('wiring', () => {
  it('ribbon, phone toolbar, commands and bookmarks open the tab; no dialog, no header button, no right-panel graph', () => {
    const ribbon = read('src/workspace/Ribbon.tsx');
    expect(ribbon.match(/openGraphView\(store\)/g)).toHaveLength(2);
    expect(ribbon).not.toContain("setModal('graph')");
    expect(read('src/workspace/commands.ts')).toMatch(/id: 'graph\.local', name: t\('Lokalen Graph öffnen'\), run: \(\) => openGraphView\(store, \{ local: true \}\)/);
    expect(read('src/workspace/bookmarks.ts')).toContain('openGraphView(store);');
    expect(read('src/workspace/Modals.tsx')).not.toMatch(/GraphView|case 'graph'/);
    expect(read('src/workspace/store.ts')).not.toMatch(/\| 'graph' \|/);
    expect(read('src/workspace/RightPanel.tsx')).not.toMatch(/Network|LocalGraph|GraphView/);
    // The view tab renders the graph, loaded on demand (not in the start bundle).
    expect(read('src/workspace/ViewArea.tsx')).toMatch(/tab\.path === GRAPH_VIEW \? \(\s*<Suspense fallback=\{null\}>\s*<GraphView \/>/);
    expect(read('src/workspace/ViewArea.tsx')).toContain("lazy(() => import('./GraphView')");
    // The vault graph ("Galaxie") stays as it was.
    expect(read('src/workspace/commands.ts')).toContain("{ id: 'graph.global', name: t('Vault-Graph öffnen'), hotkey: DEFAULT_HOTKEYS['graph.global'], global: true, run: openVaultGraph }");
  });

  it('accessible: canvas as application with a label, live announcement, accordion with aria-expanded, keys help', () => {
    const view = read('src/workspace/GraphView.tsx');
    expect(view).toMatch(/role="application"/);
    expect(view).toMatch(/<div className="sr-only" aria-live="polite">/);
    expect(view).toMatch(/aria-expanded=\{open\} aria-controls=\{`gp-\$\{id\}`\}/);
    expect(view).toMatch(/role="dialog" aria-label=\{t\('Tasten im Graphen'\)\}/);
    const engine = read('src/workspace/graph-engine.ts');
    // Paused while the page is hidden; labels and nodes only inside the view.
    expect(engine).toContain("on(document, 'visibilitychange', () => (document.hidden ? this.stop() : this.kick()));");
    expect(engine).toContain('if (!inView(n)) continue;');
  });
});
