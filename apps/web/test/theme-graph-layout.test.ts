import { describe, expect, it } from 'vitest';
import type { VaultUniverse } from '@vault/shared';
import {
  THEME_GRAPH_MAX_ENTRIES,
  TREE_BIRTH_MS,
  TREE_GROW,
  TREE_SHRINK,
  easeInOut,
  boxesOverlap,
  cubicHead,
  growProgress,
  buildLayout,
  resolveGraphPalette,
  graphTransition,
  soilWaveY,
  trunkWidth,
  resolveNonOverlappingLabels,
  type LabelPlacementItem,
} from '../src/components/NatureGraphCanvas';

const universe = (n: number): VaultUniverse => ({
  serverName: 'Server',
  links: [],
  vaults: Array.from({ length: n }, (_, i) => ({
    id: `v${i}`,
    name: `Vault ${i}`,
    icon: null,
    truncated: false,
    entries: [
      { path: 'Projekte', type: 'folder' as const },
      ...Array.from({ length: (i % 4) * 6 }, (_, j) => ({ path: j % 2 ? `Projekte/Notiz ${j}.md` : `Tief/Unter/Notiz ${j}.md`, type: 'file' as const })),
      { path: 'Start.md', type: 'file' as const },
    ],
  })),
});

describe('Natur/Classic vault graph layout', () => {
  it('tree grows upwards from the root, with folders as forks', () => {
    for (const n of [0, 1, 3, 5, 14, 25]) {
      const { nodes, edges, tree } = buildLayout(universe(n), 'tree', 'Server');
      expect(tree).toBeDefined();
      const vaults = nodes.filter((x) => x.kind === 'vault');
      expect(vaults).toHaveLength(n);
      // Every branch leaves the trunk above the root and ends above it.
      for (const v of vaults) expect(v.y).toBeLessThan(0);
      // Implicit folders from the paths (Tief/Unter) are forks, notes hang from their folder.
      const deep = nodes.find((x) => x.path === 'Tief/Unter/Notiz 0.md');
      if (deep) expect(nodes[deep.parentIndex].path).toBe('Tief/Unter');
      expect(edges.every((e) => Number.isFinite(nodes[e.to].x) && Number.isFinite(nodes[e.to].y))).toBe(true);
      expect(new Set(nodes.map((x) => x.key)).size).toBe(nodes.length);
    }
  });

  it('Lebensbaum v3 keeps crown width > crown height and places small vaults on lower side branches only for >5 vaults', () => {
    const small = buildLayout(universe(5), 'tree', 'Server').tree!;
    expect(small.rxDome).toBeGreaterThan(small.ryDome);
    expect(small.vaults.every((v) => !v.isLower)).toBe(true);

    for (const n of [15, 25]) {
      const tree = buildLayout(universe(n), 'tree', 'Server').tree!;
      expect(tree.rxDome).toBeGreaterThan(tree.ryDome);
      const upper = tree.vaults.filter((v) => !v.isLower);
      const lower = tree.vaults.filter((v) => v.isLower);
      expect(upper.length).toBeGreaterThanOrEqual(Math.round(n * 0.65));
      expect(lower.length).toBeGreaterThanOrEqual(1);
      const minUpperNotes = Math.min(...upper.map((v) => v.noteCount));
      const maxLowerNotes = Math.max(...lower.map((v) => v.noteCount));
      expect(minUpperNotes).toBeGreaterThanOrEqual(maxLowerNotes);

      const minBlobX = Math.min(...tree.crownBlobs.map((b) => b.x - b.r));
      const maxBlobX = Math.max(...tree.crownBlobs.map((b) => b.x + b.r));
      const minBlobY = Math.min(...tree.crownBlobs.map((b) => b.y - b.r));
      const crownWidth = maxBlobX - minBlobX;
      const crownHeight = tree.trunk.y1 - minBlobY;
      expect(crownWidth).toBeGreaterThan(crownHeight);
    }
  });

  it('Lebensbaum v3 includes all root control points and server clearance inside bounds with continuous sap paths', () => {
    for (const n of [1, 5, 15]) {
      const tree = buildLayout(universe(n), 'tree', 'Server').tree!;
      const { bounds } = tree;
      expect(tree.roots.length).toBeGreaterThanOrEqual(5);
      for (const r of tree.roots) {
        for (const [x, y] of [
          [r.x0, r.y0],
          [r.c1x, r.c1y],
          [r.c2x, r.c2y],
          [r.x1, r.y1],
        ]) {
          expect(x).toBeGreaterThanOrEqual(bounds.minX);
          expect(x).toBeLessThanOrEqual(bounds.maxX);
          expect(y).toBeGreaterThanOrEqual(bounds.minY);
          expect(y).toBeLessThanOrEqual(bounds.maxY);
        }
      }
      expect(bounds.maxY).toBeGreaterThanOrEqual(50);
      expect(tree.sapPaths).toHaveLength(Math.max(5, n));
      expect(tree.sapPaths.every((s) => s.rootSegs.length >= 2)).toBe(true);
    }
  });

  it('2D label placement prevents pairwise label overlaps and respects hideBehind bar clearance for 15-30 vaults', () => {
    const W = 1200;
    const H = 720;
    const hideRect = { x0: 8, y0: 8, x1: W - 8, y1: 58 };
    for (const n of [15, 25, 30]) {
      const { tree } = buildLayout(universe(n), 'tree', 'Server');
      const b = tree!.bounds;
      const k = Math.min(1.65, (W - 196) / (b.maxX - b.minX), (H - 110) / (b.maxY - b.minY));
      const vx0 = W * 0.5 - ((b.minX + b.maxX) * 0.5) * k;
      const vy0 = 68 + (H - 110) * 0.5 - ((b.minY + b.maxY) * 0.5) * k;
      const items: LabelPlacementItem[] = tree!.vaults.map((v) => {
        const sx = vx0 + v.x * k;
        const sy = vy0 + v.y * k;
        const right = v.x >= tree!.crownCx - 1;
        return {
          id: v.id,
          text: v.name,
          x: sx,
          y: sy,
          r: 6,
          font: '600 12px sans-serif',
          color: '#000',
          hot: false,
          priority: 100 + v.noteCount,
          candidates: right
            ? [
                [10, 0, 'left'],
                [10, -13, 'left'],
                [10, 13, 'left'],
                [0, -14, 'center'],
                [0, 15, 'center'],
                [10, -24, 'left'],
                [10, 24, 'left'],
              ]
            : [
                [-10, 0, 'right'],
                [-10, -13, 'right'],
                [-10, 13, 'right'],
                [0, -14, 'center'],
                [0, 15, 'center'],
                [-10, -24, 'right'],
                [-10, 24, 'right'],
              ],
        };
      });
      const placed = resolveNonOverlappingLabels(items, (txt) => txt.length * 7.2, {
        width: W,
        height: H,
        topMargin: 60,
        bottomMargin: 36,
        hideRect,
      });
      expect(placed.length).toBeGreaterThan(0);
      for (let i = 0; i < placed.length; i++) {
        expect(boxesOverlap(placed[i].box, hideRect)).toBe(false);
        for (let j = i + 1; j < placed.length; j++) {
          expect(boxesOverlap(placed[i].box, placed[j].box)).toBe(false);
        }
      }
    }
  });

  it('honeycomb clusters never share a cell', () => {
    const { nodes } = buildLayout(universe(14), 'honeycomb', 'Server');
    const cells = nodes.map((x) => `${Math.round(x.x)},${Math.round(x.y)}`);
    expect(new Set(cells).size).toBe(cells.length);
  });

  it('classic scales ring radius past 14 vaults to avoid cluster collisions', () => {
    const { nodes } = buildLayout(universe(24), 'classic', 'Server');
    const vaults = nodes.filter((x) => x.kind === 'vault');
    expect(vaults).toHaveLength(24);
    const ringR = Math.hypot(vaults[0].x, vaults[0].y);
    expect(ringR).toBeGreaterThan(400);
  });

  it('caps vault entries per vault at THEME_GRAPH_MAX_ENTRIES across modes', () => {
    const big: VaultUniverse = {
      serverName: 'Server',
      links: [],
      vaults: [
        {
          id: 'big',
          name: 'Big',
          icon: null,
          truncated: false,
          entries: Array.from({ length: THEME_GRAPH_MAX_ENTRIES + 60 }, (_, i) => ({ path: `Ordner/Notiz ${i}.md`, type: 'file' as const })),
        },
      ],
    };
    for (const mode of ['tree', 'honeycomb', 'classic'] as const) {
      const { nodes } = buildLayout(big, mode, 'Server');
      expect(nodes.filter((n) => n.kind === 'file')).toHaveLength(THEME_GRAPH_MAX_ENTRIES);
    }
  });

  it('resolveGraphPalette uses updated fallbacks and colors custom accents visibly', () => {
    const defLight = resolveGraphPalette({ colorScheme: 'light' });
    expect(defLight.accent).toBe('#fcc419');
    expect(defLight.isDefaultNature).toBe(true);
    expect(defLight.sap).toBe('#f59f00');
    // R5-W01: note cells light honey yellow in Natur light (vault cells stay the stronger honey).
    expect(defLight.noteCell).toBe('#fff1c2');
    expect(defLight.noteCellStroke).toBe('#e6b84a');
    expect(defLight.hubCellAlpha).toBeGreaterThan(0.28);

    const defDark = resolveGraphPalette({ colorScheme: 'dark' });
    expect(defDark.accent).toBe('#4ade80');
    expect(defDark.isDefaultNature).toBe(true);
    expect(defDark.sap).toBe('#fbbf24');
    expect(defDark.noteCell).toBe('#4ade80');
    expect(defDark.noteCellAlpha).toBe(0.16);

    const customRedLight = resolveGraphPalette({ bg: '#fffaeb', accent: '#e11d48', accentStrong: '#be123c', colorScheme: 'light' });
    expect(customRedLight.isDefaultNature).toBe(false);
    expect(customRedLight.sap).toBe('#e11d48');
    expect(customRedLight.cross).toBe('#e11d48');
    expect(customRedLight.pollen).toBe('#e11d48');
    expect(customRedLight.nodeFill).toBe('#e11d48');
    expect(customRedLight.honeyHub).toBe('#e11d48');

    const customRedDark = resolveGraphPalette({ bg: '#131915', accent: 'rgb(225, 29, 72)', colorScheme: 'dark' });
    expect(customRedDark.dark).toBe(true);
    expect(customRedDark.isDefaultNature).toBe(false);
    expect(customRedDark.sap).toBe('rgb(225, 29, 72)');

    const honeyDark = resolveGraphPalette({ appTheme: 'honey', colorScheme: 'dark' });
    expect(honeyDark.isDefaultNature).toBe(true);
    expect(honeyDark.accent).toBe('#fcc419');
    expect(honeyDark.noteCell).toBe('#fcc419');

    const leafLight = resolveGraphPalette({ appTheme: 'leaf', colorScheme: 'light' });
    expect(leafLight.isDefaultNature).toBe(true);
    expect(leafLight.accent).toBe('#2f9e44');
    expect(leafLight.nodeFill).toBe('#15803d');
  });
});

describe('appear animation and tree shape (R5-W04, R5-W08)', () => {
  const prev = (mode: string, list: [string, number, number][]) => ({ mode, nodes: new Map(list.map(([k, x, y]) => [k, [x, y] as [number, number]])) });
  const nodes = (list: [string, number, number][]) => list.map(([key, x, y]) => ({ key, x, y }));

  it('no animation for the first universe, a mode switch or an unchanged one', () => {
    expect(graphTransition(null, 'honeycomb', nodes([['a', 0, 0]]))).toBeNull();
    expect(graphTransition(prev('honeycomb', []), 'honeycomb', nodes([['a', 0, 0]]))).toBeNull();
    expect(graphTransition(prev('tree', [['a', 0, 0]]), 'honeycomb', nodes([['a', 5, 5]]))).toBeNull();
    expect(graphTransition(prev('honeycomb', [['a', 1, 2]]), 'honeycomb', nodes([['a', 1, 2]]))).toBeNull();
  });

  it('marks new nodes as born and remembers where the others were', () => {
    const tr = graphTransition(prev('classic', [['a', 0, 0], ['b', 10, 0]]), 'classic', nodes([['a', 0, 0], ['b', 20, 5], ['c', 3, 3]]));
    expect(tr).not.toBeNull();
    expect([...tr!.born]).toEqual([0, 0, 1]);
    expect(tr!.fromX[1]).toBe(10);
    expect(tr!.fromY[1]).toBe(0);
  });

  it('a removed node alone still counts as a change (the rest may glide)', () => {
    expect(graphTransition(prev('classic', [['a', 0, 0], ['b', 1, 1]]), 'classic', nodes([['a', 0, 0]]))).not.toBeNull();
  });

  it('the trunk flares into the root foot and widens slightly just below the fork', () => {
    const foot = trunkWidth(12, 5.5, 0);
    const mid = trunkWidth(12, 5.5, 0.6);
    const top = trunkWidth(12, 5.5, 1);
    expect(foot).toBeGreaterThan(24);
    expect(mid).toBeLessThan(foot);
    expect(top).toBeGreaterThan(11);
    expect(trunkWidth(12, 5.5, 0.9)).toBeLessThan(top + 0.5);
  });
});

describe('label placement with many notes (R5-R01)', () => {
  it('places thousands of labels without overlap in well under a frame budget per call', () => {
    const items = Array.from({ length: 3000 }, (_, i) => ({
      id: `n${i}`,
      text: `Notiz ${i}`,
      x: (i * 37) % 1400,
      y: (i * 53) % 900,
      r: 4,
      font: '10.5px sans-serif',
      color: '#000',
      hot: false,
      priority: i % 7,
      candidates: [
        [8, 0, 'left'],
        [-8, 0, 'right'],
        [0, 12, 'center'],
      ] as [number, number, CanvasTextAlign][],
    }));
    const dots = items.map((it) => ({ id: it.id, x: it.x, y: it.y, r: 4 }));
    const t0 = performance.now();
    const placed = resolveNonOverlappingLabels(items, (text) => text.length * 6, { width: 1400, height: 900, topMargin: 12, bottomMargin: 12, nodeDots: dots });
    const ms = performance.now() - t0;
    expect(placed.length).toBeGreaterThan(50);
    for (let i = 0; i < placed.length; i++) for (let j = i + 1; j < placed.length; j++) expect(boxesOverlap(placed[i].box, placed[j].box)).toBe(false);
    expect(ms).toBeLessThan(250);
  });
});


describe('the tree grows (R6-W11) and labels stay off the login card (R6-A01)', () => {
  it('a branch grows along its own curve: the head at t ends on the curve point at t', () => {
    const c = [0, 0, 30, -40, 70, -60, 100, -50] as const;
    const at = (t: number) => {
      const m = 1 - t;
      return [m ** 3 * c[0] + 3 * m * m * t * c[2] + 3 * m * t * t * c[4] + t ** 3 * c[6], m ** 3 * c[1] + 3 * m * m * t * c[3] + 3 * m * t * t * c[5] + t ** 3 * c[7]];
    };
    for (const t of [0.25, 0.5, 0.8]) {
      const h = cubicHead(...c, t);
      expect(h[0]).toBe(0);
      expect(h[6]).toBeCloseTo(at(t)[0], 6);
      expect(h[7]).toBeCloseTo(at(t)[1], 6);
    }
    expect(cubicHead(...c, 1).slice(6)).toEqual([100, -50]);
  });

  it('first the vault branch, then folders, twigs and leaves – all within the transition', () => {
    expect(growProgress(0, 0, 100)).toBe(0);
    // 2.34: calm in and out (smootherstep) – slow start, half way at the middle, slow end.
    expect(growProgress(10, 0, 100)).toBeLessThan(0.02);
    expect(growProgress(50, 0, 100)).toBeCloseTo(0.5, 6);
    expect(growProgress(90, 0, 100)).toBeGreaterThan(0.98);
    expect(growProgress(100, 0, 100)).toBe(1);
    expect(easeInOut(0.25)).toBeLessThan(easeInOut(0.5));
    expect(TREE_GROW.folder[0]).toBeGreaterThan(TREE_GROW.vault[0]);
    expect(TREE_GROW.twig[0]).toBeGreaterThan(TREE_GROW.folder[0]);
    expect(TREE_GROW.pop.file).toBeGreaterThanOrEqual(TREE_GROW.twig[0]);
    expect(TREE_GROW.pop.file + TREE_GROW.leafJitter + TREE_BIRTH_MS).toBeLessThanOrEqual(TREE_GROW.total);
    // Not hectic: the tree takes its time.
    expect(TREE_GROW.total).toBeGreaterThanOrEqual(3000);
  });

  it('no label overlaps the avoid box, even a hot one', () => {
    const items: LabelPlacementItem[] = [
      { id: 'a', text: 'Mitte', x: 400, y: 300, r: 4, priority: 10, hot: true, font: '12px sans-serif', color: '#000', candidates: [[0, 14, 'center']] },
      { id: 'b', text: 'Rand', x: 100, y: 300, r: 4, priority: 5, hot: false, font: '12px sans-serif', color: '#000', candidates: [[0, 14, 'center']] },
    ];
    const card = { x0: 300, y0: 200, x1: 500, y1: 400 };
    const placed = resolveNonOverlappingLabels(items, () => 40, { width: 800, height: 600, topMargin: 12, bottomMargin: 12, avoidRect: card });
    expect(placed.map((p) => p.id)).toEqual(['b']);
  });
});

describe('Wissensbaum v4 & Multi-Vault Scaling (R7-W03, R7-G01..G10)', () => {
  it('R7-G01: buttress roots integrate smoothly with trunk foot, taper to 0.4 tips, and earth waves stay world-pinned', () => {
    for (const n of [1, 5, 15, 25]) {
      const tree = buildLayout(universe(n), 'tree', 'Server').tree!;
      expect(tree.trunk.y0).toBeGreaterThanOrEqual(2);
      expect(tree.trunk.y0).toBeLessThanOrEqual(6);
      const primary = tree.roots.filter((r) => r.depth === 0);
      expect(primary.length).toBeLessThanOrEqual(15);
      for (const r of primary) {
        expect(r.y0).toBeLessThanOrEqual(tree.trunk.y0);
        expect(Math.abs(r.x0)).toBeLessThanOrEqual(tree.baseHalf * 1.15);
        expect(r.w0).toBeGreaterThanOrEqual(tree.baseHalf * 0.72);
      }
      expect(primary.some((r) => r.y0 < tree.trunk.y0)).toBe(true);
      const deepTips = tree.roots.filter((r) => r.depth >= 3);
      if (deepTips.length) expect(deepTips.every((r) => r.w1 === 0.4)).toBe(true);
    }
    expect(Math.abs(soilWaveY(0, 5) - 5)).toBeLessThanOrEqual(6.1);
    expect(soilWaveY(1234.5, 34, 1.15)).not.toBeNaN();
  });

  it('R7-G02 / R7-G03: decorative tufts inherit branch nodeIndex, keys stay stable, and shrink runs leaf -> twig -> branch', () => {
    const emptyVaultUniverse: VaultUniverse = {
      serverName: 'Server',
      links: [],
      vaults: [{ id: 'empty', name: 'Leer', icon: null, truncated: false, entries: [] }],
    };
    const tree = buildLayout(emptyVaultUniverse, 'tree', 'Server').tree!;
    const vBranch = tree.branches.find((b) => b.kind === 'vault')!;
    expect(vBranch.nodeIndex).toBeGreaterThanOrEqual(0);
    expect(tree.twigs.length).toBeGreaterThan(0);
    expect(tree.twigs.every((tw) => tw.nodeIndex === vBranch.nodeIndex && tw.branchKey === vBranch.key)).toBe(true);
    expect(tree.leaves.every((lf) => lf.nodeIndex === vBranch.nodeIndex)).toBe(true);

    expect(TREE_GROW.morph).toBe(900);
    expect(TREE_GROW.folderStep).toBeGreaterThan(0);
    expect(TREE_SHRINK.leaf[0]).toBeLessThan(TREE_SHRINK.twig[0]);
    expect(TREE_SHRINK.twig[0]).toBeLessThan(TREE_SHRINK.branch[0]);
    expect(TREE_SHRINK.branch[0] + 3 * TREE_SHRINK.branchStep + TREE_SHRINK.branch[1]).toBeLessThanOrEqual(TREE_SHRINK.total);
    // A branch withdraws only once the next deeper level has gone (overlap at most half a step).
    expect(TREE_SHRINK.branch[1]).toBeLessThanOrEqual(TREE_SHRINK.branchStep * 2);
    expect(cubicHead(10, 20, 30, 40, 50, 60, 70, 80, 0).slice(6)).toEqual([10, 20]);
  });

  it('R7-G10: large 45-vault honeycombs never collide and large trees cap root groups while expanding rxDome', () => {
    const { nodes: honeyNodes } = buildLayout(universe(45), 'honeycomb', 'Server');
    const cells = honeyNodes.map((x) => `${Math.round(x.x)},${Math.round(x.y)}`);
    expect(new Set(cells).size).toBe(cells.length);

    const t15 = buildLayout(universe(15), 'tree', 'Server').tree!;
    const t35 = buildLayout(universe(35), 'tree', 'Server').tree!;
    expect(t35.rxDome).toBeGreaterThan(t15.rxDome);
    expect(t35.rxDome).toBeGreaterThan(t35.ryDome);
    expect(t35.roots.filter((r) => r.depth === 0).length).toBeLessThanOrEqual(15);
  });
});
