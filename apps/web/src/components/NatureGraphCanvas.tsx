import { useEffect, useMemo, useRef } from 'react';
import { basename, noteTitle, type VaultUniverse } from '@vault/shared';
import { motionMs } from '../lib/presence';

export type ThemeGraphMode = 'honeycomb' | 'tree' | 'classic' | 'bubbles';

const GRAPH_MODE_OF: Record<string, ThemeGraphMode> = { honey: 'honeycomb', leaf: 'tree', classic: 'classic', aero: 'bubbles', channels: 'classic' };

/** The graph of a theme: Honey's honeycomb, Leaf's tree, Classic's plain graph, Aero's bubbles, or null for Space's galaxy (custom: its adapter). */
export function themeGraphModeFor(appTheme: string, customAdapter: string = 'galaxy'): ThemeGraphMode | null {
  return GRAPH_MODE_OF[appTheme === 'custom' ? customAdapter : appTheme] ?? null;
}

/** 2.35 Aero: radius of a vault bubble in world units, growing with the square root of its entries. */
export function bubbleRadius(entries: number): number {
  return Math.min(46, 13 + Math.sqrt(Math.max(0, entries)) * 2.6);
}

/** Outer radius of a vault's note cloud (its notes float at vr + 14 + √(i+1)·9, capped like the graph). */
export function bubbleCloud(entries: number): number {
  const shown = Math.min(Math.max(0, entries), THEME_GRAPH_MAX_ENTRIES);
  return bubbleRadius(entries) + 14 + Math.sqrt(shown) * 9 + 7;
}

/** Client-side entry cap per vault across Natur & Classic graph views (signalled via `gekürzt` in VaultGalaxy). */
export const THEME_GRAPH_MAX_ENTRIES = 120;
/** How much closer the login's zoom view looks (the Space galaxy's zoom view is 1.6×). */
export const ZOOM_VIEW = 1.6;

export interface ThemeGraphNode {
  key: string;
  label: string;
  kind: 'server' | 'vault' | 'folder' | 'file';
  vaultId?: string;
  path?: string;
  x: number;
  y: number;
  r: number;
  depth: number;
  group: number;
  parentIndex: number;
  angle: number;
  seed: number;
  /** Tree: branch origin on trunk/limb, subtree weight and wind sway amplitude. */
  bx?: number;
  by?: number;
  weight?: number;
  swayAmp?: number;
}

export interface ThemeGraphEdge {
  from: number;
  to: number;
  crossVault: boolean;
}

export interface CubicCurve {
  x0: number;
  y0: number;
  c1x: number;
  c1y: number;
  c2x: number;
  c2y: number;
  x1: number;
  y1: number;
}

export interface TreeLimbRef {
  curve: CubicCurve;
  endU: number;
  limbGroup: number;
}

export interface TreeBranch extends CubicCurve {
  key: string;
  kind: 'leitast' | 'vault' | 'folder';
  depth: number;
  parentKey: string;
  parentAttachU: number;
  group: number;
  swayType: 'leitast' | 'limbToVault' | 'trunkToVault' | 'folder';
  trunkAttachU: number;
  limbInfo: TreeLimbRef | null;
  swayStartAmp: number;
  swayEndAmp: number;
  w0: number;
  w1: number;
  seed: number;
  nodeIndex: number;
}

export interface TreeTwig {
  key: string;
  branchKey: string;
  x0: number;
  y0: number;
  cx: number;
  cy: number;
  x1: number;
  y1: number;
  group: number;
  branchIndex: number;
  branchU: number;
  swayEndAmp: number;
  zoomOnly: boolean;
  nodeIndex: number;
}

export interface TreeLeaf {
  key: string;
  twigKey: string;
  x: number;
  y: number;
  ang: number;
  seed: number;
  group: number;
  swayAmp: number;
  hi: boolean;
  zoomOnly: boolean;
  nodeIndex: number;
}

export interface CrownBlob {
  ownerKey: string;
  x: number;
  y: number;
  r: number;
  layer: number;
  group: number;
  big?: boolean;
  sun?: boolean;
}

export interface TreeRoot extends CubicCurve {
  w0: number;
  w1: number;
  depth: number;
  group: number;
}

export interface TreeVaultMeta {
  id: string;
  name: string;
  noteCount: number;
  group: number;
  isLower: boolean;
  trunkAttachU: number;
  limbInfo: TreeLimbRef | null;
  branch: CubicCurve;
  x: number;
  y: number;
  ang: number;
  w0: number;
  w1: number;
  seed: number;
  nodeIndex: number;
}

export interface SapPath {
  vault: TreeVaultMeta;
  rootSegs: TreeRoot[];
  phaseOffset: number;
}

export interface TreeGeometry {
  key: string;
  trunk: CubicCurve;
  baseHalf: number;
  forkHalf: number;
  trunkH: number;
  crownCx: number;
  crownCy: number;
  rxDome: number;
  ryDome: number;
  vaults: TreeVaultMeta[];
  branches: TreeBranch[];
  twigs: TreeTwig[];
  leaves: TreeLeaf[];
  crownBlobs: CrownBlob[];
  roots: TreeRoot[];
  sapPaths: SapPath[];
  bounds: { minX: number; maxX: number; minY: number; maxY: number };
}

export interface ThemeGraphLayout {
  nodes: ThemeGraphNode[];
  edges: ThemeGraphEdge[];
  tree?: TreeGeometry;
}

export interface RectBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface LabelPlacementItem {
  id: string;
  text: string;
  x: number;
  y: number;
  r: number;
  font: string;
  color: string;
  hot: boolean;
  priority: number;
  candidates: readonly [number, number, CanvasTextAlign][];
}

export interface PlacedLabel {
  id: string;
  text: string;
  x: number;
  y: number;
  align: CanvasTextAlign;
  font: string;
  color: string;
  box: RectBox;
  hot: boolean;
}

export interface GraphPalette {
  dark: boolean;
  isDefaultNature: boolean;
  bg: string;
  border: string;
  text: string;
  muted: string;
  accent: string;
  accentStrong: string;
  leaf: string;
  leafLight: string;
  /** Honeycomb note cells (R5-W01: light honey yellow in Natur light, leaf green in the dark). */
  noteCell: string;
  noteCellAlpha: number;
  noteCellStroke: string;
  noteCellStrokeAlpha: number;
  /** Fill opacity of the vault (hub) cells – stronger in light mode so they stay apart from the yellow notes. */
  hubCellAlpha: number;
  crownDeep: string;
  crownMid: string;
  crownHi: string;
  crownSun: string;
  honey: string;
  honeyHub: string;
  sap: string;
  cross: string;
  pollen: string;
  nodeFill: string;
  nodeRing: string;
  bark: string;
  barkHi: string;
  barkShadow: string;
  root: string;
  soilTop: string;
  soilMid: string;
  soilDeep: string;
  font: string;
}

const HEX_DIRS: [number, number][] = [
  [1, 0],
  [1, -1],
  [0, -1],
  [-1, 0],
  [-1, 1],
  [0, 1],
];

const THEME_ATTRS = ['data-theme', 'data-color-scheme', 'data-app-theme', 'style', 'class', 'data-perf'];
const IDLE_MS = 32;

// Pre-allocated contour buffers for taperCubic so per-frame branch drawing allocates nothing.
const MAX_TAPER_SEGS = 24;
const BUF_LX = new Float32Array(MAX_TAPER_SEGS + 1);
const BUF_LY = new Float32Array(MAX_TAPER_SEGS + 1);
const BUF_RX = new Float32Array(MAX_TAPER_SEGS + 1);
const BUF_RY = new Float32Array(MAX_TAPER_SEGS + 1);

type RGB255 = [number, number, number];
let probeCtx: CanvasRenderingContext2D | null = null;
const colorCache = new Map<string, RGB255>();

/** Parses #hex / rgb() / any CSS color (via cached 1x1 probe in browser) to [r, g, b] in 0..255. */
export function parseColorRgb(color: string): RGB255 {
  const key = color.trim();
  const cached = colorCache.get(key);
  if (cached) return cached;

  let out: RGB255 | null = null;
  const hex6 = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})(?:[0-9a-f]{2})?$/i.exec(key);
  if (hex6) {
    out = [parseInt(hex6[1], 16), parseInt(hex6[2], 16), parseInt(hex6[3], 16)];
  } else {
    const hex3 = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(key);
    if (hex3) {
      out = [parseInt(hex3[1] + hex3[1], 16), parseInt(hex3[2] + hex3[2], 16), parseInt(hex3[3] + hex3[3], 16)];
    } else {
      const rgb = /^rgba?\(\s*(\d+(?:\.\d+)?)\s*[, ]\s*(\d+(?:\.\d+)?)\s*[, ]\s*(\d+(?:\.\d+)?)/i.exec(key);
      if (rgb) out = [Math.round(Number(rgb[1])), Math.round(Number(rgb[2])), Math.round(Number(rgb[3]))];
    }
  }

  if (!out && typeof document !== 'undefined') {
    if (!probeCtx) {
      const c = document.createElement('canvas');
      c.width = 1;
      c.height = 1;
      probeCtx = c.getContext('2d');
    }
    if (probeCtx) {
      probeCtx.fillStyle = '#000000';
      probeCtx.fillStyle = key;
      const norm = String(probeCtx.fillStyle);
      const m6 = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(norm);
      if (m6) out = [parseInt(m6[1], 16), parseInt(m6[2], 16), parseInt(m6[3], 16)];
      else {
        const mr = /(\d+),\s*(\d+),\s*(\d+)/.exec(norm);
        if (mr) out = [Number(mr[1]), Number(mr[2]), Number(mr[3])];
      }
    }
  }

  const resolved: RGB255 = out ?? [128, 128, 128];
  if (colorCache.size > 256) colorCache.clear();
  colorCache.set(key, resolved);
  return resolved;
}

function withAlpha(color: string, a: number): string {
  const [r, g, b] = parseColorRgb(color);
  return `rgba(${r},${g},${b},${a})`;
}

function mixRgb(a: RGB255, b: RGB255, t: number): string {
  const r = Math.round(a[0] + (b[0] - a[0]) * t);
  const g = Math.round(a[1] + (b[1] - a[1]) * t);
  const bl = Math.round(a[2] + (b[2] - a[2]) * t);
  return `rgb(${r},${g},${bl})`;
}

function sameRgb(a: RGB255, b: RGB255): boolean {
  return Math.abs(a[0] - b[0]) <= 2 && Math.abs(a[1] - b[1]) <= 2 && Math.abs(a[2] - b[2]) <= 2;
}

/** Resolves graph palette from CSS tokens; preserves green/honey defaults while coloring custom accents visibly. */
export function resolveGraphPalette(tokens: {
  bg?: string;
  border?: string;
  text?: string;
  muted?: string;
  accent?: string;
  accentStrong?: string;
  font?: string;
  colorScheme?: string;
  appTheme?: string;
}): GraphPalette {
  const rawBg = tokens.bg?.trim();
  let dark = tokens.colorScheme !== 'light';
  if (rawBg) {
    const [r, g, b] = parseColorRgb(rawBg);
    const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    dark = lum < 0.5;
  }

  const isHoneyTheme = tokens.appTheme === 'honey';
  const isLeafTheme = tokens.appTheme === 'leaf';
  const bg = rawBg || (isHoneyTheme ? (dark ? '#18140d' : '#fff9e6') : isLeafTheme ? (dark ? '#0f1612' : '#f6faf5') : dark ? '#131915' : '#fffaeb');
  const border = tokens.border?.trim() || (isHoneyTheme ? (dark ? '#3f3321' : '#efd79a') : isLeafTheme ? (dark ? '#2f4033' : '#cfe2cc') : dark ? '#2f4033' : '#efd79a');
  const text = tokens.text?.trim() || (isHoneyTheme ? (dark ? '#f5ebd6' : '#2b2111') : isLeafTheme ? (dark ? '#e5efe6' : '#162419') : dark ? '#e5efe6' : '#2b2111');
  const muted = tokens.muted?.trim() || (isHoneyTheme ? (dark ? '#c2b293' : '#6b5631') : isLeafTheme ? (dark ? '#9eb0a1' : '#475e4c') : dark ? '#9eb0a1' : '#6b5631');
  const accent = tokens.accent?.trim() || (isHoneyTheme ? '#fcc419' : isLeafTheme ? (dark ? '#4ade80' : '#2f9e44') : dark ? '#4ade80' : '#fcc419');
  const accentStrong = tokens.accentStrong?.trim() || (isHoneyTheme ? (dark ? '#f5b301' : '#fcc419') : isLeafTheme ? (dark ? '#166534' : '#1a7f3c') : dark ? '#166534' : '#fcc419');
  const accentRgb = parseColorRgb(accent);
  const isGreenAccent =
    (dark && sameRgb(accentRgb, [74, 222, 128])) ||
    (!dark && (sameRgb(accentRgb, [47, 158, 68]) || sameRgb(accentRgb, [21, 114, 54]) || sameRgb(accentRgb, [21, 128, 61]) || sameRgb(accentRgb, [31, 122, 62]) || sameRgb(accentRgb, [22, 101, 52])));
  const isHoneyAccent = sameRgb(accentRgb, [252, 196, 25]) || (dark && sameRgb(accentRgb, [251, 191, 36]));
  const isDefaultNature = tokens.appTheme !== 'custom' && (isGreenAccent || isHoneyAccent);

  const honey = isDefaultNature ? (dark ? '#fbbf24' : '#f59f00') : accent;
  /** Foliage from a custom accent (2.34): darker / lighter shades of it instead of the fixed greens. */
  const tint = (toward: [number, number, number], t: number) => mixRgb(accentRgb, toward, t);
  const W: [number, number, number] = [255, 255, 255];
  const B: [number, number, number] = [0, 0, 0];
  const nodeRing = isDefaultNature
    ? isGreenAccent && !dark
      ? '#14532d'
      : dark
        ? '#fbbf24'
        : '#8a5a00'
    : mixRgb(accentRgb, dark ? [255, 255, 255] : [0, 0, 0], 0.45);

  return {
    dark,
    isDefaultNature,
    bg,
    border,
    text,
    muted,
    accent,
    accentStrong,
    leaf: isDefaultNature ? (dark ? '#4ade80' : '#5c940d') : dark ? accent : tint(B, 0.18),
    leafLight: isDefaultNature ? (dark ? '#86efac' : '#82b52c') : tint(W, dark ? 0.35 : 0.2),
    noteCell: isDefaultNature ? (isHoneyAccent ? (dark ? '#fcc419' : '#fff1c2') : dark ? '#4ade80' : '#dcfce7') : accent,
    noteCellAlpha: dark ? 0.16 : 1,
    noteCellStroke: isDefaultNature ? (isHoneyAccent ? (dark ? '#fbbf24' : '#e6b84a') : dark ? '#4ade80' : '#1a7f3c') : accent,
    noteCellStrokeAlpha: dark ? 0.55 : 0.9,
    hubCellAlpha: dark ? 0.28 : 0.55,
    crownDeep: isDefaultNature ? (dark ? '#166534' : '#74a825') : tint(B, dark ? 0.5 : 0.25),
    crownMid: isDefaultNature ? (dark ? '#22c55e' : '#94c23d') : tint(B, dark ? 0.2 : 0.05),
    crownHi: isDefaultNature ? (dark ? '#4ade80' : '#b4d85c') : tint(W, dark ? 0.05 : 0.2),
    crownSun: isDefaultNature ? (dark ? '#86efac' : '#d8ee84') : tint(W, dark ? 0.35 : 0.45),
    honey,
    honeyHub: isDefaultNature ? honey : accent,
    sap: isDefaultNature ? honey : accent,
    cross: isDefaultNature ? honey : accent,
    pollen: isDefaultNature ? honey : accent,
    nodeFill: isDefaultNature ? (isHoneyAccent ? '#fcc419' : dark ? '#22c55e' : '#15803d') : accent,
    nodeRing,
    bark: dark ? '#9e7c58' : '#7a4f24',
    barkHi: dark ? '#c4a179' : '#a4703a',
    barkShadow: dark ? '#6d5236' : '#5a3816',
    // R7-G01: unified warm bark color across trunk and all root depths so depth 0 -> depth 1 never snaps.
    root: dark ? '#9e7c58' : '#7a4f24',
    soilTop: dark ? '#3e2d1c' : '#d7b269',
    soilMid: dark ? '#241a10' : '#e5cb8e',
    soilDeep: dark ? '#16100a' : '#f1dfb0',
    font: tokens.font?.trim() || 'system-ui, sans-serif',
  };
}

function readPalette(): GraphPalette {
  const cs = getComputedStyle(document.documentElement);
  const get = (k: string) => cs.getPropertyValue(k).trim();
  return resolveGraphPalette({
    bg: get('--bg'),
    border: get('--border'),
    text: get('--text'),
    muted: get('--text-muted'),
    accent: get('--accent'),
    accentStrong: get('--accent-strong'),
    font: get('--font-ui'),
    colorScheme: document.documentElement.dataset.colorScheme,
    appTheme: document.documentElement.dataset.appTheme,
  });
}

/** Deterministic PRNG so branches, roots and leaves never jitter between frames. */
function rand(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

function hashSeed(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return ((h >>> 0) % 10000) / 10000;
}

function cubicX(x0: number, c1x: number, c2x: number, x1: number, t: number): number {
  const u = 1 - t;
  return u * u * u * x0 + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * x1;
}

function cubicAt(c: CubicCurve, t: number): [number, number] {
  return [cubicX(c.x0, c.c1x, c.c2x, c.x1, t), cubicX(c.y0, c.c1y, c.c2y, c.y1, t)];
}

function cubicTanAt(c: CubicCurve, t: number): [number, number] {
  const u = 1 - t;
  const a = 3 * u * u;
  const b = 6 * u * t;
  const d = 3 * t * t;
  return [a * (c.c1x - c.x0) + b * (c.c2x - c.c1x) + d * (c.x1 - c.c2x), a * (c.c1y - c.y0) + b * (c.c2y - c.c1y) + d * (c.y1 - c.c2y)];
}

/**
 * Full trunk width at t (0 = foot, 1 = fork), shared by the geometry and the drawing so roots and branches see the same
 * trunk (R5-W08): a strong flare into the root foot ("Wurzelanlauf"), a slim body and a slight widening just below the
 * fork so the limbs grow out of a rounded crotch instead of a pinched knot.
 */
export function trunkWidth(baseHalf: number, forkHalf: number, t: number): number {
  const baseW = 2 * baseHalf;
  const forkW = 2 * forkHalf;
  const u = 1 - t;
  return forkW + (baseW - forkW) * Math.pow(u, 1.6) + baseW * 0.3 * Math.pow(u, 4) + forkW * 0.22 * Math.pow(t, 6);
}

/**
 * Fills the wedge between neighbouring limbs that leave the trunk top with a soft U (R5-W08): from each limb's inner
 * edge a little way up, down through a point just above their starts. Limbs are ordered left to right by direction.
 */
function drawForkCrotch(ctx: CanvasRenderingContext2D, limbs: (CubicCurve & { w: number; full?: CubicCurve; g?: number })[], color: string) {
  const targetOf = (c: CubicCurve & { full?: CubicCurve }) => c.full ?? c;
  const dir = (c: CubicCurve & { full?: CubicCurve }) => {
    const f = targetOf(c);
    const [tx, ty] = cubicTanAt(f, 0.2);
    return Math.atan2(ty, tx);
  };
  const sorted = [...limbs].sort((a, b) => dir(a) - dir(b));
  const edge = (c: CubicCurve & { w: number; full?: CubicCurve; g?: number }, towards: number) => {
    const f = targetOf(c);
    const u = Math.min(0.2, Math.max(0.04, (c.g ?? 1) * 0.45));
    const [px, py] = cubicAt(f, u);
    const [tx, ty] = cubicTanAt(f, 0.2);
    const len = Math.hypot(tx, ty) || 1;
    const half = c.w * 0.5 * 0.8;
    const nx = (-ty / len) * half;
    const ny = (tx / len) * half;
    // The side whose x lies towards the neighbour.
    return nx * towards > 0 ? [px + nx, py + ny] : [px - nx, py - ny];
  };
  ctx.fillStyle = color;
  ctx.globalAlpha = 1;
  for (let i = 0; i + 1 < sorted.length; i++) {
    const a = sorted[i];
    const b = sorted[i + 1];
    const [ax, ay] = edge(a, 1);
    const [bx, by] = edge(b, -1);
    const mx = (a.x0 + b.x0) * 0.5;
    const my = Math.max(a.y0, b.y0);
    const cy = (ay + by) * 0.5 * 0.35 + my * 0.65;
    ctx.beginPath();
    ctx.moveTo(a.x0, a.y0);
    ctx.lineTo(ax, ay);
    ctx.quadraticCurveTo(mx, cy, bx, by);
    ctx.lineTo(b.x0, b.y0);
    ctx.closePath();
    ctx.fill();
  }
}

const easeOut3 = (p: number) => 1 - Math.pow(1 - p, 3);
/** Smootherstep: starts and ends at rest – the tree grows and withdraws calmly instead of shooting out (2.34). */
export const easeInOut = (p: number) => (p <= 0 ? 0 : p >= 1 ? 1 : p * p * p * (p * (p * 6 - 15) + 10));
/** A calm sprout in the tree: eases up to a slight 1.05 and settles (no bouncy pop). */
const sproutScale = (p: number) => (p >= 1 ? 1 : p < 0.7 ? easeInOut(p / 0.7) * 1.05 : 1.05 - 0.05 * easeInOut((p - 0.7) / 0.3));
/** Pop of a new node (like the Space galaxy): 0 → 1.25 → 1 over p ∈ [0, 1]. */
const popScale = (p: number) => (p >= 1 ? 1 : p < 0.55 ? easeOut3(p / 0.55) * 1.25 : 1.25 - 0.25 * easeOut3((p - 0.55) / 0.45));
/** R5-W04: how long new nodes pop, existing nodes glide, and tree branches morph cleanly. */
const BIRTH_MS = 650;
const GLIDE_MS = 420;
const MORPH_MS = 450;
/** How long a node sprouts in the growing tree. */
export const TREE_BIRTH_MS = 900;
const TRANS_MS = 720;
/**
 * R6-W11 / R7-G02: in the tree a new vault does not pop – its branch grows out of the trunk or limb, then its
 * folders' branches by depth, then twigs from exact branchU, and leaves sprout at the twig tip (staggered).
 */
export const TREE_GROW = {
  /** Existing branches glide to their new place first. */
  morph: 900,
  leitast: [0, 700],
  vault: [0, 1100],
  /** [earliest start, duration] of a folder branch; deeper folders follow by `folderStep`. */
  folder: [700, 750],
  folderStep: 260,
  twig: [1500, 600],
  crown: 900,
  /** Node pop delays by kind; a leaf (note) adds up to `leafJitter` of its own. */
  pop: { vault: 900, folder: 1600, file: 1700, server: 0 },
  leafJitter: 600,
  total: 3600,
} as const;
/** R7-G03 / R7-W03: removed leaves wilt/shrink first, twigs retract into branches, then folders -> vault branches retract into parent. */
export const TREE_SHRINK = {
  leaf: [0, 650],
  twig: [300, 600],
  /** [start, duration] of the deepest removed branches; each shallower level follows `branchStep` later, so a
   *  branch only withdraws once its children have gone (nothing hangs in the air). */
  branch: [750, 560],
  branchStep: 300,
  /** Upper bound (750 + 3 × 300 + 560; deeper trees share the same span). */
  total: 2210,
} as const;
/** Progress 0…1 of a growing part that starts at `start` and takes `dur` (eased), at `el` ms. */
export const growProgress = (el: number, start: number, dur: number) => (el <= start ? 0 : el >= start + dur ? 1 : easeInOut((el - start) / dur));
/** The head [0, t] of a cubic Bézier (de Casteljau), for a branch that has grown to `t`. */
export function cubicHead(x0: number, y0: number, c1x: number, c1y: number, c2x: number, c2y: number, x1: number, y1: number, t: number): [number, number, number, number, number, number, number, number] {
  const l = (a: number, b: number) => a + (b - a) * t;
  const ax = l(x0, c1x), ay = l(y0, c1y);
  const bx = l(c1x, c2x), by = l(c1y, c2y);
  const cx = l(c2x, x1), cy = l(c2y, y1);
  const dx = l(ax, bx), dy = l(ay, by);
  const ex = l(bx, cx), ey = l(by, cy);
  return [x0, y0, ax, ay, dx, dy, l(dx, ex), l(dy, ey)];
}

/**
 * What changed between two shown universes (R5-W04): which nodes are new and where the others were. No transition
 * for the first universe, a mode switch, or when nothing moved – then null.
 */
export function graphTransition(
  prev: { mode: string; nodes: Map<string, [number, number]> } | null,
  mode: string,
  nodes: readonly { key: string; x: number; y: number }[],
): { born: Uint8Array; fromX: Float32Array; fromY: Float32Array } | null {
  if (!prev || prev.mode !== mode || prev.nodes.size === 0 || nodes.length === 0) return null;
  const born = new Uint8Array(nodes.length);
  const fromX = new Float32Array(nodes.length);
  const fromY = new Float32Array(nodes.length);
  let changed = false;
  for (let i = 0; i < nodes.length; i++) {
    const was = prev.nodes.get(nodes[i].key);
    if (!was) {
      born[i] = 1;
      changed = true;
      fromX[i] = nodes[i].x;
      fromY[i] = nodes[i].y;
    } else {
      fromX[i] = was[0];
      fromY[i] = was[1];
      if (Math.abs(was[0] - nodes[i].x) > 0.01 || Math.abs(was[1] - nodes[i].y) > 0.01) changed = true;
    }
  }
  if (!changed && prev.nodes.size === nodes.length) return null;
  return { born, fromX, fromY };
}

function makeCubicBranch(x0: number, y0: number, x1: number, y1: number, startAng: number, endAng: number, sWave: number, handleScale = 0.38): CubicCurve {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy) || 1;
  const px = -dy / len;
  const py = dx / len;
  const h = len * handleScale;
  return {
    x0,
    y0,
    c1x: x0 + Math.cos(startAng) * h + px * (sWave * 0.22),
    c1y: y0 + Math.sin(startAng) * h + py * (sWave * 0.22),
    c2x: x1 - Math.cos(endAng) * h - px * (sWave * 0.45),
    c2y: y1 - Math.sin(endAng) * h - py * (sWave * 0.45),
    x1,
    y1,
  };
}

function swayCubic(c: CubicCurve, sw0: number, sw1: number): CubicCurve {
  const ds = sw1 - sw0;
  return {
    x0: c.x0 + sw0,
    y0: c.y0,
    c1x: c.c1x + sw0 + ds / 3,
    c1y: c.c1y,
    c2x: c.c2x + sw0 + (ds * 2) / 3,
    c2y: c.c2y,
    x1: c.x1 + sw1,
    y1: c.y1,
  };
}

const trunkBendWeight = (u: number) => (1.35 * (1 - u) * u + u * u) * u;

/**
 * Seamless tapered cubic Bézier with smooth midpoint-quadratic contour edges and round start/end caps.
 * Uses pre-allocated typed arrays to keep per-frame heap allocations at zero.
 */
function taperCubic(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  c1x: number,
  c1y: number,
  c2x: number,
  c2y: number,
  x1: number,
  y1: number,
  w0: number,
  w1: number,
  color: string,
  segCount = 19,
  widthFn: ((t: number) => number) | null = null,
  skipStartCap = false,
) {
  const N = Math.min(MAX_TAPER_SEGS, Math.max(4, segCount));
  let startAng = 0;
  let endAng = 0;
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    const u = 1 - t;
    const u2 = u * u;
    const t2 = t * t;
    const px = u2 * u * x0 + 3 * u2 * t * c1x + 3 * u * t2 * c2x + t2 * t * x1;
    const py = u2 * u * y0 + 3 * u2 * t * c1y + 3 * u * t2 * c2y + t2 * t * y1;
    const a = 3 * u2;
    const b = 6 * u * t;
    const d = 3 * t2;
    const dx = a * (c1x - x0) + b * (c2x - c1x) + d * (x1 - c2x);
    const dy = a * (c1y - y0) + b * (c2y - c1y) + d * (y1 - c2y);
    const len = Math.hypot(dx, dy) || 1;
    if (i === 0) startAng = Math.atan2(dy, dx);
    if (i === N) endAng = Math.atan2(dy, dx);
    const w = widthFn ? widthFn(t) : w0 + (w1 - w0) * Math.pow(t, 0.88);
    const half = w * 0.5;
    const nx = -dy / len;
    const ny = dx / len;
    BUF_LX[i] = px + nx * half;
    BUF_LY[i] = py + ny * half;
    BUF_RX[i] = px - nx * half;
    BUF_RY[i] = py - ny * half;
  }

  const wStart = widthFn ? widthFn(0) : w0;
  const wEnd = widthFn ? widthFn(1) : w1;

  // R7-G01: integral semicircular end/start caps inside a single fill path (no translucent joint beads).
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(BUF_LX[0], BUF_LY[0]);
  for (let i = 1; i < N; i++) {
    ctx.quadraticCurveTo(BUF_LX[i], BUF_LY[i], (BUF_LX[i] + BUF_LX[i + 1]) * 0.5, (BUF_LY[i] + BUF_LY[i + 1]) * 0.5);
  }
  ctx.lineTo(BUF_LX[N], BUF_LY[N]);
  if (wEnd > 0.6) {
    ctx.arc(x1, y1, wEnd * 0.5, endAng + Math.PI / 2, endAng - Math.PI / 2, true);
  } else {
    ctx.lineTo(BUF_RX[N], BUF_RY[N]);
  }
  for (let i = N - 1; i > 0; i--) {
    ctx.quadraticCurveTo(BUF_RX[i], BUF_RY[i], (BUF_RX[i] + BUF_RX[i - 1]) * 0.5, (BUF_RY[i] + BUF_RY[i - 1]) * 0.5);
  }
  ctx.lineTo(BUF_RX[0], BUF_RY[0]);
  if (!skipStartCap && wStart > 0.6) {
    ctx.arc(x0, y0, wStart * 0.5, startAng - Math.PI / 2, startAng + Math.PI / 2, true);
  }
  ctx.closePath();
  ctx.fill();
}

function strokeBarkHighlight(ctx: CanvasRenderingContext2D, c: CubicCurve, off0: number, off1: number, tFrom = 0, tTo = 1) {
  const seg = tFrom === 0 && tTo === 1 ? c : (() => {
    const h = cubicHead(c.x0, c.y0, c.c1x, c.c1y, c.c2x, c.c2y, c.x1, c.y1, tTo);
    const full: CubicCurve = { x0: h[0], y0: h[1], c1x: h[2], c1y: h[3], c2x: h[4], c2y: h[5], x1: h[6], y1: h[7] };
    if (tFrom <= 0) return full;
    const u = tFrom / Math.max(0.01, tTo);
    const [sx, sy] = cubicAt(full, u);
    const [tx, ty] = cubicTanAt(full, u);
    return makeCubicBranch(sx, sy, full.x1, full.y1, Math.atan2(ty, tx), Math.atan2(full.y1 - full.c2y, full.x1 - full.c2x), 0, 0.36);
  })();
  const n0 = cubicTanAt(seg, 0);
  const n1 = cubicTanAt(seg, 0.35);
  const n2 = cubicTanAt(seg, 0.72);
  const n3 = cubicTanAt(seg, 1);
  const perp = (tVec: [number, number], d: number): [number, number] => {
    const l = Math.hypot(tVec[0], tVec[1]) || 1;
    return [(-tVec[1] / l) * d, (tVec[0] / l) * d];
  };
  const [p0x, p0y] = perp(n0, off0);
  const [p1x, p1y] = perp(n1, off0 + (off1 - off0) * 0.35);
  const [p2x, p2y] = perp(n2, off0 + (off1 - off0) * 0.72);
  const [p3x, p3y] = perp(n3, off1);
  ctx.beginPath();
  ctx.moveTo(seg.x0 + p0x, seg.y0 + p0y);
  ctx.bezierCurveTo(seg.c1x + p1x, seg.c1y + p1y, seg.c2x + p2x, seg.c2y + p2y, seg.x1 + p3x, seg.y1 + p3y);
  ctx.stroke();
}

/** Traces one continuous highlight/sap path along a multi-segment root chain without joint caps (R7-W03). */
function strokeBarkChain(ctx: CanvasRenderingContext2D, chain: TreeRoot[], offsetFactor: number) {
  if (!chain.length) return;
  const perp = (tVec: [number, number], d: number): [number, number] => {
    const l = Math.hypot(tVec[0], tVec[1]) || 1;
    return [(-tVec[1] / l) * d, (tVec[0] / l) * d];
  };
  ctx.beginPath();
  chain.forEach((c, idx) => {
    const off0 = c.w0 * offsetFactor;
    const off1 = c.w1 * offsetFactor;
    const [p0x, p0y] = perp(cubicTanAt(c, 0), off0);
    const [p1x, p1y] = perp(cubicTanAt(c, 0.35), off0 + (off1 - off0) * 0.35);
    const [p2x, p2y] = perp(cubicTanAt(c, 0.72), off0 + (off1 - off0) * 0.72);
    const [p3x, p3y] = perp(cubicTanAt(c, 1), off1);
    if (idx === 0) ctx.moveTo(c.x0 + p0x, c.y0 + p0y);
    ctx.bezierCurveTo(c.c1x + p1x, c.c1y + p1y, c.c2x + p2x, c.c2y + p2y, c.x1 + p3x, c.y1 + p3y);
  });
  ctx.stroke();
}

export function boxesOverlap(a: RectBox, b: RectBox): boolean {
  return !(a.x1 < b.x0 || a.x0 > b.x1 || a.y1 < b.y0 || a.y0 > b.y1);
}

/**
 * Resolves 2D label collisions across all graph modes (tree, honeycomb, classic), keeping labels clear of
 * `hideRect` (`.vault-galaxy-bar`) and outside `bottomMargin` (`.vault-galaxy-hint`).
 */
export function resolveNonOverlappingLabels(
  items: LabelPlacementItem[],
  measureWidth: (text: string, font: string) => number,
  opts: {
    width: number;
    height: number;
    topMargin: number;
    bottomMargin: number;
    hideRect?: RectBox | null;
    /** A second box no label may overlap (the login card, R6-A01); unlike hideRect it does not move the margins. */
    avoidRect?: RectBox | null;
    extraAvoidRects?: readonly RectBox[];
    nodeDots?: { id: string; x: number; y: number; r: number }[];
  },
): PlacedLabel[] {
  const placed: PlacedLabel[] = [];
  // R5-R01: a 64 px grid instead of testing every placed box and every node per candidate (thousands of notes
  // made this O(labels × placed × candidates) each frame).
  const CELL = 64;
  const cellKey = (cx: number, cy: number) => (cx + 4096) * 8192 + (cy + 4096);
  const grid = new Map<number, RectBox[]>();
  // Cell indices stay inside cellKey's ±4096 range and a box spans at most 64 cells per axis, so a NaN/Infinity or
  // absurdly large box can neither loop forever nor collide keys.
  const cell = (v: number) => Math.max(-4095, Math.min(4095, Math.floor(v / CELL)));
  const each = (b: RectBox, fn: (k: number) => boolean | void) => {
    if (!Number.isFinite(b.x0) || !Number.isFinite(b.x1) || !Number.isFinite(b.y0) || !Number.isFinite(b.y1)) return false;
    const cx0 = cell(b.x0);
    const cx1 = Math.min(cell(b.x1), cx0 + 63);
    const cy0 = cell(b.y0);
    const cy1 = Math.min(cell(b.y1), cy0 + 63);
    for (let cx = cx0; cx <= cx1; cx++) for (let cy = cy0; cy <= cy1; cy++) if (fn(cellKey(cx, cy))) return true;
    return false;
  };
  const addBox = (g: Map<number, RectBox[]>, b: RectBox) =>
    void each(b, (k) => {
      const list = g.get(k);
      if (list) list.push(b);
      else g.set(k, [b]);
    });
  const overlapsPlaced = (b: RectBox) => each(b, (k) => !!grid.get(k)?.some((p) => boxesOverlap(b, p)));
  const dotGrid = new Map<number, RectBox[]>();
  const dotIds = new WeakMap<RectBox, string>();
  for (const nd of opts.nodeDots ?? []) {
    const box = { x0: nd.x - nd.r - 2, y0: nd.y - nd.r - 2, x1: nd.x + nd.r + 2, y1: nd.y + nd.r + 2 };
    dotIds.set(box, nd.id);
    addBox(dotGrid, box);
  }
  const sorted = [...items].sort((a, b) => (a.hot !== b.hot ? (a.hot ? -1 : 1) : b.priority - a.priority));
  const { width, height, topMargin, bottomMargin, hideRect, avoidRect, extraAvoidRects } = opts;

  const makeBox = (tx: number, ty: number, tw: number, align: CanvasTextAlign): RectBox =>
    align === 'center'
      ? { x0: tx - tw * 0.5 - 4, y0: ty - 9, x1: tx + tw * 0.5 + 4, y1: ty + 9 }
      : align === 'left'
        ? { x0: tx - 3, y0: ty - 9, x1: tx + tw + 5, y1: ty + 9 }
        : { x0: tx - tw - 5, y0: ty - 9, x1: tx + 3, y1: ty + 9 };

  const hitsNode = (box: RectBox, selfId: string) => each(box, (k) => !!dotGrid.get(k)?.some((d) => dotIds.get(d) !== selfId && boxesOverlap(box, d)));

  const tryPlace = (item: LabelPlacementItem, tw: number, avoidNodes: boolean): PlacedLabel | null => {
    for (const [dx, dy, align] of item.candidates) {
      const tx = item.x + dx;
      const ty = item.y + dy;
      const box = makeBox(tx, ty, tw, align);
      if (!Number.isFinite(box.x0 + box.x1 + box.y0 + box.y1)) continue; // a NaN/Infinity position never places
      if (hideRect && boxesOverlap(box, hideRect)) continue;
      if (avoidRect && boxesOverlap(box, avoidRect)) continue;
      if (extraAvoidRects && extraAvoidRects.some((r) => boxesOverlap(box, r))) continue;
      if (!item.hot && (box.y0 < topMargin || box.y1 > height - bottomMargin || box.x0 < 6 || box.x1 > width - 6)) continue;
      if (!item.hot && overlapsPlaced(box)) continue;
      if (!item.hot && avoidNodes && hitsNode(box, item.id)) continue;

      addBox(grid, box);
      return { id: item.id, text: item.text, x: tx, y: ty, align, font: item.font, color: item.color, box, hot: item.hot };
    }
    return null;
  };

  for (const item of sorted) {
    const tw = measureWidth(item.text, item.font);
    const out = tryPlace(item, tw, true) ?? tryPlace(item, tw, false);
    if (out) placed.push(out);
  }
  return placed;
}

function drawHaloLabels(ctx: CanvasRenderingContext2D, labels: PlacedLabel[], haloColor: string, lineWidth = 4) {
  ctx.lineJoin = 'round';
  ctx.lineWidth = lineWidth;
  ctx.strokeStyle = haloColor;
  ctx.textBaseline = 'middle';
  let curFont = '';
  for (const l of labels) {
    if (l.font !== curFont) ctx.font = curFont = l.font;
    ctx.textAlign = l.align;
    ctx.strokeText(l.text, l.x, l.y);
    ctx.fillStyle = l.color;
    ctx.fillText(l.text, l.x, l.y);
  }
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
}

function truncateLabel(label: string, max: number): string {
  return label.length > max ? `${label.slice(0, Math.max(1, max - 1))}…` : label;
}

/** Deterministic axial hex spiral coordinates around (0, 0). */
function hexSpiral(count: number): [number, number][] {
  const out: [number, number][] = [[0, 0]];
  let ring = 1;
  while (out.length < count) {
    let q = -ring;
    let r = ring;
    for (let dir = 0; dir < 6 && out.length < count; dir++) {
      const [dq, dr] = HEX_DIRS[dir];
      for (let step = 0; step < ring && out.length < count; step++) {
        out.push([q, r]);
        q += dq;
        r += dr;
      }
    }
    ring++;
  }
  return out;
}

interface FolderTwig {
  path: string;
  folders: Map<string, FolderTwig>;
  files: string[];
  weight: number;
}

/** Converts flat vault entries into a nested folder hierarchy (synthesizing missing parent folders). */
function folderTwigs(entries: { type: string; path: string }[]): FolderTwig {
  const root: FolderTwig = { path: '', folders: new Map(), files: [], weight: 1 };
  const seenFiles = new Set<string>();
  const folder = (path: string): FolderTwig => {
    let at = root;
    let sofar = '';
    for (const part of path.split('/').filter(Boolean)) {
      sofar = sofar ? `${sofar}/${part}` : part;
      let next = at.folders.get(part);
      if (!next) at.folders.set(part, (next = { path: sofar, folders: new Map(), files: [], weight: 1 }));
      at = next;
    }
    return at;
  };
  for (const e of entries) {
    if (e.type === 'folder') folder(e.path);
    else if (!seenFiles.has(e.path)) {
      seenFiles.add(e.path);
      folder(e.path.split('/').slice(0, -1).join('/')).files.push(e.path);
    }
  }
  const weigh = (t: FolderTwig): number => (t.weight = 1 + t.files.length + [...t.folders.values()].reduce((n, c) => n + weigh(c), 0));
  weigh(root);
  return root;
}

/**
 * Builds Lebensbaum v3 tree geometry (broadleaf oak/linden silhouette):
 * - S-curved trunk with strictly monotonic concave root flare
 * - 2-3 wide scaffold limbs (Leitäste) supporting a broad upper crown dome (width > height)
 * - Smaller vaults on delicate upward-sweeping side branches below the crown (when > 5 vaults)
 * - Recursive folder cubic curves, compound feathered leaves, cubic root network & continuous sap paths
 */
function buildTreeGeometry(
  u: VaultUniverse,
  nodes: ThemeGraphNode[],
  edges: ThemeGraphEdge[],
  vaultNodeIndex: Map<string, number>,
  fileIndex: Map<string, Map<string, number>>,
): TreeGeometry {
  const nV = u.vaults.length;
  const isLarge = nV > 8;
  const up = -Math.PI / 2;

  const forkH = nV === 0 ? 74 : isLarge ? 126 + Math.min(24, nV * 0.6) : 82 + nV * 2.5;
  const baseHalf = nV === 0 ? 9 : Math.min(20, 8.5 + Math.sqrt(nV) * 2.3);
  const forkHalf = Math.max(5.5, baseHalf * 0.44);
  const forkW = 2 * forkHalf;

  const trunk: CubicCurve = {
    x0: 0,
    y0: 2,
    c1x: -baseHalf * 0.42,
    c1y: 2 - forkH * 0.34,
    c2x: baseHalf * 0.46,
    c2y: 2 - forkH * 0.68,
    x1: isLarge ? 2.2 : 1.5,
    y1: 5 - forkH,
  };
  const trunkTopTan = cubicTanAt(trunk, 1);
  const trunkEndAng = Math.atan2(trunkTopTan[1], trunkTopTan[0]);
  const trunkWidthAt = (t: number) => trunkWidth(baseHalf, forkHalf, t);

  const sorted = u.vaults
    .map((v, origIdx) => {
      const noteCount = v.entries.filter((e) => e.type === 'file').length || v.entries.length;
      const twig = folderTwigs(v.entries.slice(0, THEME_GRAPH_MAX_ENTRIES));
      return { v, origIdx, noteCount, twig, seed: hashSeed(v.id) };
    })
    .sort((a, b) => b.noteCount - a.noteCount);

  const lowerCount = nV <= 5 ? 0 : Math.min(5, Math.max(1, Math.round(nV * 0.28)));
  const upperSorted = sorted.slice(0, nV - lowerCount);
  const lowerSorted = sorted.slice(nV - lowerCount);

  const vaults: TreeVaultMeta[] = [];
  const branches: TreeBranch[] = [];
  const twigs: TreeTwig[] = [];
  const leaves: TreeLeaf[] = [];
  const crownBlobs: CrownBlob[] = [];
  const roots: TreeRoot[] = [];
  const sapPaths: SapPath[] = [];

  const attachFilesToBranch = (
    curve: CubicCurve,
    branchIndex: number,
    branchKey: string,
    files: string[],
    parentNodeIdx: number,
    vaultId: string,
    group: number,
    branchAng: number,
    swayEndAmp: number,
    opts: { isLower: boolean; minU: number; seedStr: string },
  ) => {
    const total = files.length;
    if (total === 0) return;
    const leafCap = opts.isLower
      ? Math.min(6, Math.max(3, Math.round(total / 6) + 2))
      : isLarge
        ? Math.min(10, Math.max(4, Math.round(total / 5)))
        : Math.min(9, Math.max(4, total));
    const primaryCount = Math.min(total, leafCap);
    const primaryIndices = new Set<number>();
    for (let k = 0; k < primaryCount; k++) {
      primaryIndices.add(Math.min(total - 1, Math.floor((k * total) / primaryCount)));
    }

    const fMap = fileIndex.get(vaultId)!;
    const baseSeed = hashSeed(opts.seedStr);

    let pSlot = 0;
    files.forEach((path, fi) => {
      const isPrimary = primaryIndices.has(fi);
      const uPos = isPrimary
        ? opts.minU + (pSlot / Math.max(1, primaryCount - 1)) * (1 - opts.minU)
        : opts.minU * 0.85 + ((fi * 0.6180339887) % 1) * (1 - opts.minU * 0.85);
      const idxOrder = isPrimary ? pSlot++ : fi;
      const [sx, sy] = cubicAt(curve, Math.min(1, uPos));
      const sideL = idxOrder % 2 === 0 ? -1 : 1;
      const isTip = isPrimary && idxOrder >= primaryCount - 2;
      const la = isTip
        ? branchAng + (idxOrder === primaryCount - 1 ? 0.26 : -0.26)
        : branchAng + sideL * (0.58 + ((idxOrder * 37) % 10) * 0.032 + (isPrimary ? 0 : 0.14 * (1 + (fi % 3))));
      const reachL = (isTip ? 9.5 + baseSeed * 4.5 : 8 + (idxOrder % 3) * 3.2 + (isPrimary ? 0 : 4 + (fi % 4) * 3)) * (opts.isLower ? 0.85 : 1);
      const lx = sx + Math.cos(la) * reachL;
      const ly = sy + Math.sin(la) * reachL;
      const tMidAng = branchAng * 0.45 + la * 0.55 + sideL * 0.14;
      const tcx = sx + Math.cos(tMidAng) * reachL * 0.56;
      const tcy = sy + Math.sin(tMidAng) * reachL * 0.56;
      const tipAng = Math.atan2(ly - tcy, lx - tcx);

      const leafSwAmp = swayEndAmp + 1.0;

      const nodeIdx = nodes.length;
      fMap.set(path, nodeIdx);
      nodes.push({
        key: `v:${vaultId}:${path}`,
        label: noteTitle(path),
        kind: 'file',
        vaultId,
        path,
        x: lx,
        y: ly,
        r: 4.5,
        depth: nodes[parentNodeIdx].depth + 1,
        group,
        parentIndex: parentNodeIdx,
        angle: tipAng,
        seed: hashSeed(`${vaultId}:${path}`),
        swayAmp: leafSwAmp,
      });
      edges.push({ from: parentNodeIdx, to: nodeIdx, crossVault: false });

      const twigKey = `tw:${vaultId}:${path}`;
      twigs.push({
        key: twigKey,
        branchKey,
        x0: sx,
        y0: sy,
        cx: tcx,
        cy: tcy,
        x1: lx,
        y1: ly,
        group,
        branchIndex,
        branchU: Math.min(1, uPos),
        swayEndAmp: leafSwAmp,
        zoomOnly: !isPrimary,
        nodeIndex: nodeIdx,
      });
      leaves.push({
        key: `lf:${vaultId}:${path}`,
        twigKey,
        x: lx,
        y: ly,
        ang: tipAng,
        seed: hashSeed(`${vaultId}:${path}`),
        group,
        swayAmp: leafSwAmp,
        hi: idxOrder % 3 === 0 || Math.sin(tipAng) < -0.5,
        zoomOnly: !isPrimary,
        nodeIndex: nodeIdx,
      });
    });
  };

  const addDecorativeTuft = (
    x: number,
    y: number,
    ang: number,
    group: number,
    branchIndex: number,
    branchKey: string,
    parentNodeIdx: number,
    swayAmp: number,
    seedBase: string,
    count = 3,
  ) => {
    for (let li = 0; li < count; li++) {
      const a = ang + (li - (count - 1) / 2) * 0.55;
      const reach = 9 + (li % 2) * 3;
      const lx = x + Math.cos(a) * reach;
      const ly = y + Math.sin(a) * reach;
      const tcx = x + Math.cos(a) * reach * 0.55;
      const tcy = y + Math.sin(a) * reach * 0.55;
      const twigKey = `tw:deco:${seedBase}:${li}`;
      twigs.push({
        key: twigKey,
        branchKey,
        x0: x,
        y0: y,
        cx: tcx,
        cy: tcy,
        x1: lx,
        y1: ly,
        group,
        branchIndex,
        branchU: 1,
        swayEndAmp: swayAmp + 1.0,
        zoomOnly: false,
        // R7-G02: inherit parentBranch nodeIndex so tufts on growing branches unfold in step.
        nodeIndex: parentNodeIdx,
      });
      leaves.push({
        key: `lf:deco:${seedBase}:${li}`,
        twigKey,
        x: lx,
        y: ly,
        ang: a,
        seed: hashSeed(`${seedBase}:deco:${li}`),
        group,
        swayAmp: swayAmp + 1.0,
        hi: li === 1,
        zoomOnly: false,
        nodeIndex: parentNodeIdx,
      });
    }
  };

  const growFolderSubtree = (
    dir: FolderTwig,
    parentNodeIdx: number,
    parentBranchIdx: number,
    parentBranchKey: string,
    parentX: number,
    parentY: number,
    parentAng: number,
    parentEndW: number,
    parentCurve: CubicCurve,
    parentSwEnd: number,
    vaultMeta: TreeVaultMeta,
    depth: number,
    opts: { lenScale: number; blobScale: number; isLower: boolean },
  ) => {
    // Files directly at this folder / vault level attach along the branch leading into it
    if (dir.files.length > 0) {
      attachFilesToBranch(parentCurve, parentBranchIdx, parentBranchKey, dir.files, parentNodeIdx, vaultMeta.id, vaultMeta.group, parentAng, parentSwEnd, {
        isLower: opts.isLower,
        minU: depth === 0 ? 0.55 : 0.40,
        seedStr: `${vaultMeta.id}:${dir.path || 'root'}`,
      });
    }

    const childFolders = [...dir.folders.values()].sort((a, b) => b.weight - a.weight);
    const fTotal = childFolders.length;
    if (fTotal === 0) {
      if (dir.files.length === 0) addDecorativeTuft(parentX, parentY, parentAng, vaultMeta.group, parentBranchIdx, parentBranchKey, parentNodeIdx, parentSwEnd, `${vaultMeta.id}:${dir.path}`);
      return;
    }

    const fSpread = depth === 0
      ? opts.isLower
        ? Math.min(1.45, 0.52 + fTotal * 0.28)
        : Math.min(1.95, 0.58 + fTotal * 0.32)
      : Math.min(1.35, 0.48 + fTotal * 0.28);
    const depthDecay = Math.pow(0.68, Math.min(depth, 4));

    childFolders.forEach((sub, fi) => {
      const fSeed = hashSeed(`${vaultMeta.id}:${sub.path}`);
      const faRaw = parentAng + (fi - (fTotal - 1) / 2) * (fSpread / Math.max(1, fTotal - 1)) + (fSeed - 0.5) * 0.20;
      const fa = faRaw + (up - faRaw) * (opts.isLower ? 0.14 : 0.20);
      const fl = Math.max(14, (25 + Math.min(30, Math.sqrt(sub.weight) * 4.8)) * opts.lenScale * depthDecay);
      const fx = parentX + Math.cos(fa) * fl;
      const fy = parentY + Math.sin(fa) * fl;
      const sWave = (fSeed - 0.5) * fl * 0.34;
      const fCurve = makeCubicBranch(parentX, parentY, fx, fy, parentAng, fa, sWave, 0.42);
      const fw0 = Math.min(parentEndW * 0.88, (1.8 + Math.sqrt(sub.weight) * 0.30) * Math.pow(0.78, Math.min(depth, 4)));
      const fw1 = Math.max(0.95, fw0 * 0.46);
      const childSwEnd = parentSwEnd + (depth === 0 ? 1.5 : 0.8);

      const fIdx = nodes.length;
      const fKey = `v:${vaultMeta.id}:${sub.path}`;
      nodes.push({
        key: fKey,
        label: basename(sub.path),
        kind: 'folder',
        vaultId: vaultMeta.id,
        path: sub.path,
        x: fx,
        y: fy,
        r: Math.max(2.2, 3.2 * Math.pow(0.85, depth)),
        depth: 2 + depth,
        group: vaultMeta.group,
        parentIndex: parentNodeIdx,
        angle: fa,
        seed: fSeed,
        weight: sub.weight,
        swayAmp: childSwEnd,
      });
      edges.push({ from: parentNodeIdx, to: fIdx, crossVault: false });
      const bIdx = branches.length;
      const bKey = `b:${fKey}`;
      branches.push({
        key: bKey,
        kind: 'folder',
        depth: depth + 1,
        parentKey: parentBranchKey,
        parentAttachU: 1,
        group: vaultMeta.group,
        swayType: 'folder',
        trunkAttachU: 1,
        limbInfo: null,
        swayStartAmp: parentSwEnd,
        swayEndAmp: childSwEnd,
        ...fCurve,
        w0: fw0,
        w1: fw1,
        seed: fSeed,
        nodeIndex: fIdx,
      });

      const bScale = opts.blobScale * Math.pow(0.76, Math.min(depth, 3));
      crownBlobs.push({
        ownerKey: fKey,
        x: fx,
        y: fy - 3 * bScale,
        r: (isLarge ? 25 : 32) * bScale + fSeed * 8,
        layer: 1,
        group: vaultMeta.group,
      });
      crownBlobs.push({
        ownerKey: fKey,
        x: fx + (fSeed - 0.5) * 16 * bScale,
        y: fy - (11 + fSeed * 8) * bScale,
        r: (isLarge ? 19 : 24) * bScale + fSeed * 7,
        layer: 2,
        sun: true,
        group: vaultMeta.group,
      });

      growFolderSubtree(sub, fIdx, bIdx, bKey, fx, fy, fa, fw1, fCurve, childSwEnd, vaultMeta, depth + 1, opts);
    });
  };

  // 1. Upper Crown Dome (-162 deg .. -18 deg, broad oak/linden silhouette with crownWidth > crownHeight)
  const M = upperSorted.length;
  const crownCx = trunk.x1;
  const crownCy = trunk.y1 - (isLarge ? 14 : 8);
  const rxDome = isLarge ? 188 + Math.min(200, M * 2.8 + Math.sqrt(M) * 14) : 106 + M * 4.6;
  const ryDome = isLarge ? 138 + Math.min(120, M * 1.9 + Math.sqrt(M) * 8) : 88 + M * 3.8;

  if (M > 0) {
    const minAng = ((M <= 5 ? -156 : -162) * Math.PI) / 180;
    const maxAng = ((M <= 5 ? -24 : -18) * Math.PI) / 180;

    // Balanced center-out slot order so largest vaults anchor strong shoulders & heart
    const midSlot = Math.floor((M - 1) / 2);
    const slotOrder = [midSlot];
    for (let d = 1; slotOrder.length < M; d++) {
      if (midSlot - d >= 0) slotOrder.push(midSlot - d);
      if (midSlot + d < M) slotOrder.push(midSlot + d);
    }

    const assignedUpper = upperSorted
      .map((item, rank) => {
        const s = slotOrder[rank];
        const tSlot = M > 1 ? s / (M - 1) : 0.5;
        const baseAng = minAng + tSlot * (maxAng - minAng);
        const ang = baseAng + (item.seed - 0.5) * (M > 6 ? 0.08 : 0.13);
        const tier = M > 6 ? (s % 2 === 0 ? 1.03 : 0.76) : s % 2 === 0 ? 1.0 : 0.88;
        const rMult = tier + (item.seed - 0.5) * 0.08 + Math.min(0.08, Math.sqrt(item.noteCount) * 0.008);
        const vx = crownCx + Math.cos(ang) * rxDome * rMult;
        const vy = crownCy + Math.sin(ang) * ryDome * rMult;
        return { ...item, slot: s, ang, vx, vy };
      })
      .sort((a, b) => a.ang - b.ang);

    const numLimbs = M >= 5 ? 3 : M >= 2 ? 2 : 1;
    const limbGroups: (typeof assignedUpper)[] = [];
    if (numLimbs === 1) {
      limbGroups.push(assignedUpper);
    } else if (numLimbs === 2) {
      const split = Math.ceil(M / 2);
      limbGroups.push(assignedUpper.slice(0, split), assignedUpper.slice(split));
    } else {
      const sideCount = Math.round(M / 3);
      const centerCount = M - sideCount * 2;
      limbGroups.push(
        assignedUpper.slice(0, sideCount),
        assignedUpper.slice(sideCount, sideCount + centerCount),
        assignedUpper.slice(sideCount + centerCount),
      );
    }

    const addUpperVault = (
      item: (typeof assignedUpper)[number],
      bCurve: CubicCurve,
      w0: number,
      w1: number,
      limbInfo: TreeLimbRef | null,
      swayType: 'trunkToVault' | 'limbToVault',
    ) => {
      const vIdx = nodes.length;
      vaultNodeIndex.set(item.v.id, vIdx);
      fileIndex.set(item.v.id, new Map());
      nodes.push({
        key: `v:${item.v.id}`,
        label: item.v.name,
        kind: 'vault',
        vaultId: item.v.id,
        x: item.vx,
        y: item.vy,
        r: 6,
        depth: 1,
        group: item.origIdx + 1,
        parentIndex: 0,
        angle: item.ang,
        seed: item.seed,
        bx: bCurve.x0,
        by: bCurve.y0,
        weight: item.twig.weight,
        swayAmp: 4.5,
      });
      edges.push({ from: 0, to: vIdx, crossVault: false });

      const vaultMeta: TreeVaultMeta = {
        id: item.v.id,
        name: item.v.name,
        noteCount: item.noteCount,
        group: item.origIdx + 1,
        isLower: false,
        trunkAttachU: 1,
        limbInfo,
        branch: bCurve,
        x: item.vx,
        y: item.vy,
        ang: item.ang,
        w0,
        w1,
        seed: item.seed,
        nodeIndex: vIdx,
      };
      vaults.push(vaultMeta);
      const bIdx = branches.length;
      const bKey = `b:v:${item.v.id}`;
      const parentKey = limbInfo ? `b:limb:${limbInfo.limbGroup}` : 'trunk';
      branches.push({
        key: bKey,
        kind: 'vault',
        depth: 0,
        parentKey,
        parentAttachU: limbInfo ? limbInfo.endU : 1,
        group: vaultMeta.group,
        swayType,
        trunkAttachU: 1,
        limbInfo,
        swayStartAmp: 1.5,
        swayEndAmp: 4.5,
        ...bCurve,
        w0,
        w1,
        seed: item.seed,
        nodeIndex: vIdx,
      });
      crownBlobs.push({
        ownerKey: `v:${item.v.id}`,
        x: item.vx,
        y: item.vy - 8,
        r: (isLarge ? 44 : 55) + item.seed * 10,
        layer: 0,
        group: vaultMeta.group,
      });
      growFolderSubtree(item.twig, vIdx, bIdx, bKey, item.vx, item.vy, item.ang, w1, bCurve, 4.5, vaultMeta, 0, {
        lenScale: isLarge ? 0.84 : 1.0,
        blobScale: isLarge ? 0.86 : 1.0,
        isLower: false,
      });
    };

    // R5-W08: limbs start side by side across the top of the trunk (not all in one point = the old knot).
    const forkSlot = (gi: number) => (limbGroups.length > 1 ? gi / (limbGroups.length - 1) - 0.5 : 0);
    limbGroups.forEach((grp, gi) => {
      if (!grp.length) return;
      const limbGroupId = 100 + gi;
      const slot = forkSlot(gi);
      const fx = trunk.x1 + slot * forkHalf * 1.15;
      const fy = trunk.y1 + 2 + Math.abs(slot) * 4;
      const totalGroupNotes = grp.reduce((s, it) => s + it.noteCount, 0);

      if (grp.length === 1) {
        const it = grp[0];
        const sWave = (it.seed - 0.5) * 18;
        const bCurve = makeCubicBranch(fx, fy, it.vx, it.vy, trunkEndAng + (gi - 1) * 0.14, it.ang, sWave, 0.40);
        const w0 = Math.min(forkW * 0.84, 3.8 + Math.sqrt(it.noteCount) * 0.55);
        const w1 = Math.max(2.3, w0 * 0.44);
        addUpperVault(it, bCurve, w0, w1, null, 'trunkToVault');
        return;
      }

      const avgX = grp.reduce((s, it) => s + it.vx, 0) / grp.length;
      const avgY = grp.reduce((s, it) => s + it.vy, 0) / grp.length;
      const jx = fx + (avgX - fx) * 0.42 + (grp[0].seed - 0.5) * 8;
      const jy = fy + (avgY - fy) * 0.44;
      const spreadBias = numLimbs === 2 ? (gi === 0 ? -0.26 : 0.26) : (gi - 1) * 0.28 + 0.04;
      const limbStartAng = trunkEndAng + spreadBias;
      const limbEndAng = Math.atan2(jy - fy, jx - fx);
      const limbWave = (gi - (numLimbs - 1) / 2) * 10 + (grp[0].seed - 0.5) * 10;
      const limbCurve = makeCubicBranch(fx, fy, jx, jy, limbStartAng, limbEndAng, limbWave, 0.40);
      const limbW0 = Math.min(forkW * 0.90, 4.4 + Math.sqrt(totalGroupNotes) * 0.44);
      const limbW1 = Math.max(3.4, limbW0 * 0.58);

      branches.push({
        key: `b:limb:${limbGroupId}`,
        kind: 'leitast',
        depth: 0,
        parentKey: 'trunk',
        parentAttachU: 1,
        group: limbGroupId,
        swayType: 'leitast',
        trunkAttachU: 1,
        limbInfo: null,
        swayStartAmp: 1.5,
        swayEndAmp: 3.0,
        ...limbCurve,
        w0: limbW0,
        w1: limbW1,
        seed: grp[0].seed,
        nodeIndex: -1,
      });
      crownBlobs.push({ ownerKey: `limb:${limbGroupId}`, x: jx, y: jy - 10, r: isLarge ? 56 : 62, layer: 0, group: limbGroupId });

      grp.forEach((it, vi) => {
        const earlyOuter = grp.length >= 3 && ((gi === 0 && vi === 0) || (gi === numLimbs - 1 && vi === grp.length - 1));
        const attachU = earlyOuter ? 0.66 : 1.0;
        const [ax, ay] = earlyOuter ? cubicAt(limbCurve, attachU) : [jx, jy];
        const aTanVec = earlyOuter ? cubicTanAt(limbCurve, attachU) : [Math.cos(limbEndAng), Math.sin(limbEndAng)];
        const startAng = Math.atan2(aTanVec[1], aTanVec[0]);
        const localLimbW = limbW0 + (limbW1 - limbW0) * attachU;
        const w0 = Math.min(localLimbW * 0.88, 2.6 + Math.sqrt(it.noteCount) * 0.48);
        const w1 = Math.max(2.1, w0 * 0.45);
        const sWave = (it.seed - 0.5) * 16;
        const bCurve = makeCubicBranch(ax, ay, it.vx, it.vy, startAng, it.ang, sWave, 0.38);
        addUpperVault(it, bCurve, w0, w1, { curve: limbCurve, endU: attachU, limbGroup: limbGroupId }, 'limbToVault');
      });
    });

    // Broad overlapping dome backdrop clouds (width > height, zero conifer peak)
    for (const fr of [-0.62, -0.31, 0, 0.31, 0.62]) {
      const lift = Math.sqrt(Math.max(0.05, 1 - fr * fr * 0.82));
      crownBlobs.unshift({
        ownerKey: 'server',
        x: crownCx + fr * rxDome,
        y: crownCy - ryDome * (0.28 + 0.40 * lift),
        r: rxDome * (0.40 + 0.08 * lift),
        layer: 0,
        big: true,
        group: -1,
      });
    }
    for (const fr of [-0.40, 0, 0.40]) {
      const lift = Math.sqrt(Math.max(0.1, 1 - fr * fr));
      crownBlobs.push({
        ownerKey: 'server',
        x: crownCx + fr * rxDome * 0.86,
        y: crownCy - ryDome * (0.62 + 0.28 * lift),
        r: rxDome * 0.30,
        layer: 2,
        sun: true,
        group: -1,
      });
    }
  } else {
    // Empty server: young sapling crown over "Vault Server"
    crownBlobs.push({ ownerKey: 'server', x: crownCx, y: crownCy - 16, r: 44, layer: 0, big: true, group: -1 });
    crownBlobs.push({ ownerKey: 'server', x: crownCx - 16, y: crownCy - 20, r: 28, layer: 1, group: -1 });
    crownBlobs.push({ ownerKey: 'server', x: crownCx + 16, y: crownCy - 22, r: 26, layer: 2, sun: true, group: -1 });
  }

  // 2. Lower Side Branches (smallest vaults below main crown, gracefully sweeping upward)
  lowerSorted.forEach((item, li) => {
    const side = li % 2 === 0 ? -1 : 1;
    const pairIdx = Math.floor(li / 2);
    const pairCount = Math.max(1, Math.ceil(lowerSorted.length / 2));
    const baseU = pairCount > 1 ? 0.28 + (pairIdx / (pairCount - 1)) * 0.29 : 0.44;
    const attachU = Math.min(0.64, Math.max(0.25, baseU + (side < 0 ? 0.05 : -0.02) + (item.seed - 0.5) * 0.03));

    const [ax, ay] = cubicAt(trunk, attachU);
    const tTan = cubicTanAt(trunk, attachU);
    const tAng = Math.atan2(tTan[1], tTan[0]);

    const endAng = side < 0 ? -Math.PI + 0.46 + pairIdx * 0.14 + (item.seed - 0.5) * 0.07 : -0.46 - pairIdx * 0.14 + (item.seed - 0.5) * 0.07;
    const reach = 86 - pairIdx * 17 + (item.seed - 0.5) * 8;
    const vx = ax + Math.cos(endAng) * reach;
    const vy = ay + Math.sin(endAng) * reach;
    const startAng = tAng + side * 0.36;
    const sWave = side * (8 + item.seed * 5);
    const bCurve = makeCubicBranch(ax, ay, vx, vy, startAng, endAng, sWave, 0.40);

    const localTrunkW = trunkWidthAt(attachU);
    const w0 = Math.min(localTrunkW * 0.44, 2.2 + Math.sqrt(item.noteCount) * 0.40);
    const w1 = Math.max(1.8, w0 * 0.44);

    const vIdx = nodes.length;
    vaultNodeIndex.set(item.v.id, vIdx);
    fileIndex.set(item.v.id, new Map());
    nodes.push({
      key: `v:${item.v.id}`,
      label: item.v.name,
      kind: 'vault',
      vaultId: item.v.id,
      x: vx,
      y: vy,
      r: 6,
      depth: 1,
      group: item.origIdx + 1,
      parentIndex: 0,
      angle: endAng,
      seed: item.seed,
      bx: ax,
      by: ay,
      weight: item.twig.weight,
      swayAmp: 4.5,
    });
    edges.push({ from: 0, to: vIdx, crossVault: false });

    const vaultMeta: TreeVaultMeta = {
      id: item.v.id,
      name: item.v.name,
      noteCount: item.noteCount,
      group: item.origIdx + 1,
      isLower: true,
      trunkAttachU: attachU,
      limbInfo: null,
      branch: bCurve,
      x: vx,
      y: vy,
      ang: endAng,
      w0,
      w1,
      seed: item.seed,
      nodeIndex: vIdx,
    };
    vaults.push(vaultMeta);
    const bIdx = branches.length;
    const bKey = `b:v:${item.v.id}`;
    branches.push({
      key: bKey,
      kind: 'vault',
      depth: 0,
      parentKey: 'trunk',
      parentAttachU: attachU,
      group: vaultMeta.group,
      swayType: 'trunkToVault',
      trunkAttachU: attachU,
      limbInfo: null,
      swayStartAmp: 1.5 * trunkBendWeight(attachU),
      swayEndAmp: 4.5,
      ...bCurve,
      w0,
      w1,
      seed: item.seed,
      nodeIndex: vIdx,
    });
    crownBlobs.push({
      ownerKey: `v:${item.v.id}`,
      x: vx + side * 4,
      y: vy - 4,
      r: 30 + item.seed * 6,
      layer: 0,
      group: vaultMeta.group,
    });
    growFolderSubtree(item.twig, vIdx, bIdx, bKey, vx, vy, endAng, w1, bCurve, 4.5, vaultMeta, 0, {
      lenScale: 0.56,
      blobScale: 0.62,
      isLower: true,
    });
  });

  // 3. Roots (R7-W03, R7-G01): Buttress roots peel tangentially out of the flared trunk contour (no flat shelf/corner),
  // 3-level tapered tips (w1 -> 0.4). Capped at 15 primary roots for large multi-vault servers (R7-G10).
  const rCount = Math.min(15, Math.max(5, nV) | 1);
  const rootSpread = isLarge ? 2.68 : 2.48;
  for (let i = 0; i < rCount; i++) {
    const vObj = vaults.length ? vaults[i % vaults.length] : null;
    const seed = vObj ? vObj.seed : 0.5;
    const group = vObj ? vObj.group : 0;
    const R = rand(Math.round((seed + 0.13) * 100000) + i * 97);
    const tNorm = rCount > 1 ? i / (rCount - 1) - 0.5 : 0;
    const baseAng = Math.PI / 2 + tNorm * rootSpread + (R() - 0.5) * 0.14;
    const aN = Math.abs(tNorm) * 2;
    // Outer buttresses start up along the trunk's lower flare (`y = -10..2`) flush with `trunkWidthAt(t)` so
    // their outer edges sweep directly from the trunk sides into the earth without exposed trapezoid wings.
    const startY = 2 - aN * 12;
    const trunkT = Math.max(0, Math.min(0.28, (trunk.y0 - startY) / forkH));
    const [trunkCX] = cubicAt(trunk, trunkT);
    const localHalf = trunkWidthAt(trunkT) * 0.5;
    const w0 = baseHalf * (1.32 - aN * 0.28);
    const startX = trunkCX + Math.sign(tNorm) * aN * Math.max(0, localHalf - w0 * 0.40);
    const primaryChain: TreeRoot[][] = [];

    const growRoot = (x: number, y: number, startAng: number, ang: number, len: number, w: number, depth: number, chain: TreeRoot[]) => {
      const ex = x + Math.cos(ang) * len;
      const ey = y + Math.sin(ang) * len;
      const sWave = (R() - 0.5) * len * (depth === 0 ? 0.20 : 0.42);
      const rCurve = makeCubicBranch(x, y, ex, ey, startAng, ang, sWave, depth === 0 ? 0.44 : 0.38);
      const isTerminal = depth >= 3 || len < 13;
      const w1 = isTerminal ? 0.4 : depth === 0 ? Math.max(2.8, w * 0.44) : w * 0.46;
      const seg: TreeRoot = { ...rCurve, w0: w, w1, depth, group };
      roots.push(seg);
      const nextChain = [...chain, seg];
      if (isTerminal) {
        if (depth >= 2) primaryChain.push(nextChain);
        return;
      }
      const kids = depth < 2 && R() < 0.45 ? 3 : 2;
      for (let k = 0; k < kids; k++) {
        const na = ang + (k - (kids - 1) / 2) * (0.48 + R() * 0.24) + (R() - 0.5) * 0.18;
        const clamped = Math.max(Math.PI * 0.08, Math.min(Math.PI * 0.92, na));
        growRoot(ex, ey, ang, clamped, len * (0.58 + R() * 0.18), seg.w1, depth + 1, nextChain);
      }
    };

    const len0 = (56 + R() * 24) * (isLarge ? 1.08 : 0.98) * (1 + aN * 0.38);
    const startAng = Math.PI / 2 + tNorm * 0.82;
    growRoot(startX, startY, startAng, baseAng, len0, w0, 0, []);

    if (vObj && primaryChain.length) {
      sapPaths.push({
        vault: vObj,
        rootSegs: primaryChain[Math.floor(primaryChain.length / 2)],
        phaseOffset: (i * 0.23 + seed) % 1,
      });
    }
  }

  // 4. Full world bounds (crown + vaults + leaves + all root control points + server label clearance)
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const expand = (x: number, y: number, pad = 0) => {
    minX = Math.min(minX, x - pad);
    maxX = Math.max(maxX, x + pad);
    minY = Math.min(minY, y - pad);
    maxY = Math.max(maxY, y + pad);
  };
  for (const b of crownBlobs) expand(b.x, b.y, b.r * 0.80);
  for (const v of vaults) expand(v.x, v.y, 24);
  for (const l of leaves) expand(l.x, l.y, 10);
  for (const r of roots) {
    expand(r.x0, r.y0, r.w0);
    expand(r.c1x, r.c1y, r.w0);
    expand(r.c2x, r.c2y, r.w0);
    expand(r.x1, r.y1, r.w1 + 6);
  }
  expand(0, 38, 12);

  return {
    key: `${u.serverName}|${vaults.map((v) => v.id).join(',')}|${branches.length}|${roots.length}`,
    trunk,
    baseHalf,
    forkHalf,
    trunkH: forkH,
    crownCx,
    crownCy,
    rxDome,
    ryDome,
    vaults,
    branches,
    twigs,
    leaves,
    crownBlobs,
    roots,
    sapPaths,
    bounds: { minX, maxX, minY, maxY },
  };
}

export function buildLayout(u: VaultUniverse, mode: ThemeGraphMode, serverName: string): ThemeGraphLayout {
  const nodes: ThemeGraphNode[] = [];
  const edges: ThemeGraphEdge[] = [];
  const vaultNodeIndex = new Map<string, number>();
  const fileIndex = new Map<string, Map<string, number>>();

  nodes.push({
    key: 'server',
    label: serverName,
    kind: 'server',
    x: 0,
    y: 0,
    r: mode === 'honeycomb' ? 24 : 11,
    depth: 0,
    group: 0,
    parentIndex: -1,
    angle: -Math.PI / 2,
    seed: 0.5,
  });

  const nVaults = u.vaults.length;
  let tree: TreeGeometry | undefined;

  if (mode === 'honeycomb') {
    const R = 28;
    const toXY = (q: number, r: number): [number, number] => [R * Math.sqrt(3) * (q + r / 2), R * 1.5 * r];
    const occupied = new Set<string>(['0,0']);
    const ringGap = 3;

    u.vaults.forEach((v, vi) => {
      const shown = v.entries.slice(0, THEME_GRAPH_MAX_ENTRIES);
      const clusterRadius = Math.max(1, Math.ceil(Math.sqrt((shown.length + 1) / 3)));
      const angle = (vi / Math.max(1, nVaults)) * Math.PI * 2 - Math.PI / 6;
      const disk = hexSpiral(1 + 3 * (clusterRadius + 1) * (clusterRadius + 2));
      let cq = 0;
      let cr = 0;
      let placedOk = false;
      for (let d = ringGap; d < 20000; d++) {
        for (let step = 0; step < 12; step++) {
          const tryA = angle + (step === 0 ? 0 : (step % 2 ? 1 : -1) * Math.ceil(step / 2) * 0.18);
          cq = Math.round(((Math.sqrt(3) / 3) * Math.cos(tryA) - Math.sin(tryA) / 3) * d * 1.15);
          cr = Math.round((2 / 3) * Math.sin(tryA) * d * 1.15);
          if (disk.every(([dq, dr]) => !occupied.has(`${cq + dq},${cr + dr}`))) {
            placedOk = true;
            break;
          }
        }
        if (placedOk) break;
      }
      const placed: [number, number][] = [];
      for (const [dq, dr] of disk) {
        if (placed.length > shown.length) break;
        occupied.add(`${cq + dq},${cr + dr}`);
        placed.push([cq + dq, cr + dr]);
      }
      const [vx, vy] = toXY(placed[0][0], placed[0][1]);
      const vIdx = nodes.length;
      vaultNodeIndex.set(v.id, vIdx);
      nodes.push({
        key: `v:${v.id}`,
        label: v.name,
        kind: 'vault',
        vaultId: v.id,
        x: vx,
        y: vy,
        r: R * 0.88,
        depth: 1,
        group: vi + 1,
        parentIndex: 0,
        angle,
        seed: hashSeed(v.id),
      });
      edges.push({ from: 0, to: vIdx, crossVault: false });

      const fMap = new Map<string, number>();
      fileIndex.set(v.id, fMap);
      shown.forEach((e, ei) => {
        const cell = placed[ei + 1];
        if (!cell) return;
        const [ex, ey] = toXY(cell[0], cell[1]);
        const idx = nodes.length;
        if (e.type === 'file') fMap.set(e.path, idx);
        nodes.push({
          key: `v:${v.id}:${e.path}`,
          label: e.type === 'folder' ? basename(e.path) : noteTitle(e.path),
          kind: e.type === 'folder' ? 'folder' : 'file',
          vaultId: v.id,
          path: e.path,
          x: ex,
          y: ey,
          r: R * 0.82,
          depth: 2,
          group: vi + 1,
          parentIndex: vIdx,
          angle,
          seed: hashSeed(`${v.id}:${e.path}`),
        });
      });
    });
  } else if (mode === 'tree') {
    tree = buildTreeGeometry(u, nodes, edges, vaultNodeIndex, fileIndex);
  } else {
    // Classic radial cluster graph; scales ringR smoothly past 14 vaults so clusters do not collide.
    // Aero's bubbles use the same frame: the vault bubble grows with its entries, the entries float around it.
    const bubbles = mode === 'bubbles';
    let ringR = Math.max(125, nVaults <= 8 ? 95 + nVaults * 18 : 140 + nVaults * 17);
    if (bubbles) {
      // Neighbouring note clouds must not overlap (P4-08): the chord between two vaults ≥ two cloud radii + a gap.
      const maxCloud = Math.max(0, ...u.vaults.map((v) => bubbleCloud(v.entries.length)));
      const needed = nVaults > 1 ? (maxCloud * 2 + 24) / (2 * Math.sin(Math.PI / nVaults)) : 0;
      ringR = Math.max(ringR * 1.25, needed);
    }
    u.vaults.forEach((v, vi) => {
      const a = (vi / Math.max(1, nVaults)) * Math.PI * 2 - Math.PI / 2;
      const vx = Math.cos(a) * ringR;
      const vy = Math.sin(a) * ringR;
      const vIdx = nodes.length;
      vaultNodeIndex.set(v.id, vIdx);
      nodes.push({
        key: `v:${v.id}`,
        label: v.name,
        kind: 'vault',
        vaultId: v.id,
        x: vx,
        y: vy,
        r: bubbles ? bubbleRadius(v.entries.length) : 7.5,
        depth: 1,
        group: vi + 1,
        parentIndex: 0,
        angle: a,
        seed: hashSeed(v.id),
      });
      edges.push({ from: 0, to: vIdx, crossVault: false });

      const fMap = new Map<string, number>();
      fileIndex.set(v.id, fMap);
      const shown = v.entries.slice(0, THEME_GRAPH_MAX_ENTRIES);
      const vr = bubbles ? bubbleRadius(v.entries.length) : 0;
      shown.forEach((e, ei) => {
        const ea = bubbles ? a + ei * 2.39996 : a + (ei / Math.max(1, shown.length) - 0.5) * 1.9;
        const dist = bubbles ? vr + 14 + Math.sqrt(ei + 1) * 9 : 46 + (ei % 4) * 18;
        const ex = vx + Math.cos(ea) * dist;
        const ey = vy + Math.sin(ea) * dist;
        const idx = nodes.length;
        if (e.type === 'file') fMap.set(e.path, idx);
        nodes.push({
          key: `v:${v.id}:${e.path}`,
          label: e.type === 'folder' ? basename(e.path) : noteTitle(e.path),
          kind: e.type === 'folder' ? 'folder' : 'file',
          vaultId: v.id,
          path: e.path,
          x: ex,
          y: ey,
          r: bubbles ? (e.type === 'folder' ? 6 : 4.2) : e.type === 'folder' ? 4.5 : 3.2,
          depth: 2,
          group: vi + 1,
          parentIndex: vIdx,
          angle: ea,
          seed: hashSeed(`${v.id}:${e.path}`),
        });
        edges.push({ from: vIdx, to: idx, crossVault: false });
      });
    });
  }

  const seenCross = new Set<string>();
  for (const l of u.links) {
    const a = fileIndex.get(l.fromVault)?.get(l.fromPath) ?? vaultNodeIndex.get(l.fromVault);
    const b = (l.toPath ? fileIndex.get(l.toVault)?.get(l.toPath) : undefined) ?? vaultNodeIndex.get(l.toVault);
    if (a === undefined || b === undefined || a === b) continue;
    const k = a < b ? `${a}:${b}` : `${b}:${a}`;
    if (seenCross.has(k)) continue;
    seenCross.add(k);
    edges.push({ from: a, to: b, crossVault: true });
  }

  return { nodes, edges, tree };
}

/** Samples continuous world position for a sap droplet from root tip -> rootstock -> S-trunk -> (Leitast) -> S-branch -> vault. */
function sampleContinuousSap(
  sap: SapPath,
  p: number,
  trunkCurve: CubicCurve,
  trunkTopSw: number,
  swayFn: (group: number, amp: number) => number,
  out: [number, number],
) {
  const { vault, rootSegs } = sap;
  const attachSw = trunkTopSw * trunkBendWeight(vault.trunkAttachU);

  if (p < 0.34) {
    const uAll = p / 0.34;
    const count = rootSegs.length;
    const pos = Math.min(count - 1e-6, Math.max(0, (1 - uAll) * count));
    const idx = Math.floor(pos);
    const seg = rootSegs[idx];
    const [wx, wy] = cubicAt(seg, pos - idx);
    out[0] = wx;
    out[1] = wy;
    return;
  }

  if (p < 0.56) {
    const u = ((p - 0.34) / 0.22) * vault.trunkAttachU;
    const [tx, ty] = cubicAt(trunkCurve, u);
    const blend = Math.max(0, 1 - ((p - 0.34) / 0.22) * 5);
    const sw = trunkTopSw * trunkBendWeight(u);
    out[0] = tx + sw + (rootSegs[0].x0 - tx) * blend;
    out[1] = ty + (rootSegs[0].y0 - ty) * blend;
    return;
  }

  if (vault.limbInfo && p < 0.76) {
    const { curve, endU, limbGroup } = vault.limbInfo;
    const u = ((p - 0.56) / 0.20) * endU;
    const limbTipSw = trunkTopSw + swayFn(limbGroup, 3.0);
    const sc = swayCubic(curve, trunkTopSw, limbTipSw);
    const [wx, wy] = cubicAt(sc, u);
    out[0] = wx;
    out[1] = wy;
    return;
  }

  const startPhase = vault.limbInfo ? 0.76 : 0.56;
  const u = (p - startPhase) / (1 - startPhase);
  const startSw = vault.limbInfo ? trunkTopSw + swayFn(vault.limbInfo.limbGroup, 3.0) * vault.limbInfo.endU : attachSw;
  const tipSw = swayFn(vault.group, 4.5);
  const sc = swayCubic(vault.branch, startSw, tipSw);
  const [wx, wy] = cubicAt(sc, u);
  out[0] = wx;
  out[1] = wy;
}

interface CrownCache {
  key: string;
  minX: number;
  minY: number;
  worldW: number;
  worldH: number;
  back: HTMLCanvasElement;
  front: HTMLCanvasElement;
  /** The bitmap scale asked for (after the 2560 px cap). */
  want: number;
}

function releaseOffscreen(canvas: HTMLCanvasElement | null | undefined) {
  if (canvas) {
    canvas.width = 0;
    canvas.height = 0;
  }
}

function buildCrownCache(tree: TreeGeometry, pal: GraphPalette, key: string, want = 1.8, skipOwners?: Set<string>): CrownCache {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const b of tree.crownBlobs) {
    minX = Math.min(minX, b.x - b.r);
    maxX = Math.max(maxX, b.x + b.r);
    minY = Math.min(minY, b.y - b.r);
    maxY = Math.max(maxY, b.y + b.r);
  }
  const pad = 18;
  minX -= pad;
  minY -= pad;
  maxX += pad;
  maxY += pad;
  const worldW = Math.max(1, maxX - minX);
  const worldH = Math.max(1, maxY - minY);
  // R5-R05: as sharp as the zoom needs (k × DPR bucket), but no bitmap side over 2560 px.
  const scale = Math.min(want, 2560 / Math.max(worldW, worldH));
  const cw = Math.max(64, Math.ceil(worldW * scale));
  const ch = Math.max(64, Math.ceil(worldH * scale));

  const makeLayer = (filter: (b: CrownBlob) => boolean) => {
    const c = document.createElement('canvas');
    c.width = cw;
    c.height = ch;
    const g = c.getContext('2d')!;
    g.scale(scale, scale);
    g.translate(-minX, -minY);
    for (const b of tree.crownBlobs) {
      if (skipOwners?.has(b.ownerKey)) continue;
      if (!filter(b)) continue;
      const a = b.big
        ? pal.dark
          ? 0.14
          : 0.18
        : b.sun
          ? pal.dark
            ? 0.17
            : 0.24
          : b.layer === 1
            ? pal.dark
              ? 0.20
              : 0.27
            : pal.dark
              ? 0.18
              : 0.24;
      const colIn = b.big ? pal.crownDeep : b.sun ? pal.crownSun : b.layer === 1 ? pal.crownMid : pal.crownDeep;
      const colMid = b.big ? pal.crownMid : b.sun ? pal.crownHi : pal.crownDeep;
      const gr = g.createRadialGradient(b.x, b.y - (b.sun ? b.r * 0.12 : 0), 0, b.x, b.y, b.r);
      gr.addColorStop(0, withAlpha(colIn, a));
      gr.addColorStop(0.58, withAlpha(colMid, a * 0.68));
      gr.addColorStop(1, withAlpha(colMid, 0));
      g.fillStyle = gr;
      g.beginPath();
      g.arc(b.x, b.y, b.r, 0, Math.PI * 2);
      g.fill();
    }
    return c;
  };

  return {
    key,
    minX,
    minY,
    worldW,
    worldH,
    back: makeLayer((b) => b.layer === 0),
    front: makeLayer((b) => b.layer > 0),
    want: scale,
  };
}

interface RootCache {
  key: string;
  minX: number;
  minY: number;
  worldW: number;
  worldH: number;
  deep: HTMLCanvasElement;
  main: HTMLCanvasElement;
  want: number;
}

/** R7-W03 / R7-G01: Offscreen cache for the full 3-level root system, bark grooves, and golden sap veins. */
function buildRootCache(tree: TreeGeometry, pal: GraphPalette, key: string, want = 1.8): RootCache {
  let minX = -tree.baseHalf * 1.8;
  let maxX = tree.baseHalf * 1.8;
  let minY = -12;
  let maxY = 24;
  for (const r of tree.roots) {
    minX = Math.min(minX, r.x0 - r.w0, r.c1x - r.w0, r.c2x - r.w0, r.x1 - r.w1);
    maxX = Math.max(maxX, r.x0 + r.w0, r.c1x + r.w0, r.c2x + r.w0, r.x1 + r.w1);
    minY = Math.min(minY, r.y0 - r.w0, r.c1y - r.w0, r.c2y - r.w0, r.y1 - r.w1);
    maxY = Math.max(maxY, r.y0 + r.w0, r.c1y + r.w0, r.c2y + r.w0, r.y1 + r.w1);
  }
  const pad = 22;
  minX -= pad;
  minY -= pad;
  maxX += pad;
  maxY += pad;
  const worldW = Math.max(1, maxX - minX);
  const worldH = Math.max(1, maxY - minY);
  const scale = Math.min(want, 2560 / Math.max(worldW, worldH));
  const cw = Math.max(64, Math.ceil(worldW * scale));
  const ch = Math.max(64, Math.ceil(worldH * scale));

  const renderLayer = (mainOnly: boolean) => {
    const c = document.createElement('canvas');
    c.width = cw;
    c.height = ch;
    const g = c.getContext('2d')!;
    g.scale(scale, scale);
    g.translate(-minX, -minY);

    // Build continuous main root chains (depth 0 -> 1 -> 2) so bark grooves & sap veins flow unbroken across joints (R7-W03).
    const chains: TreeRoot[][] = [];
    const inChain = new Set<TreeRoot>();
    const childrenOf = (p: TreeRoot) =>
      tree.roots.filter((c) => c.depth === p.depth + 1 && Math.hypot(c.x0 - p.x1, c.y0 - p.y1) < 0.05);
    for (const r0 of tree.roots) {
      if (r0.depth !== 0) continue;
      const chain: TreeRoot[] = [r0];
      inChain.add(r0);
      let cur: TreeRoot = r0;
      for (let hop = 0; hop < 3; hop++) {
        const kids = childrenOf(cur);
        if (!kids.length) break;
        const next = kids[Math.floor(kids.length / 2)];
        chain.push(next);
        inChain.add(next);
        cur = next;
      }
      chains.push(chain);
    }

    if (!mainOnly) {
      for (let d = 3; d >= 1; d--) {
        for (const r of tree.roots) {
          if (r.depth !== d) continue;
          g.globalAlpha = d === 1 ? 1 : d === 2 ? 0.84 : 0.56;
          taperCubic(g, r.x0, r.y0, r.c1x, r.c1y, r.c2x, r.c2y, r.x1, r.y1, r.w0, r.w1, pal.root, 14, undefined, false);
          if (d === 1 && r.w0 >= 2.2 && !inChain.has(r)) {
            g.lineCap = 'butt';
            g.strokeStyle = pal.barkShadow;
            g.globalAlpha = 0.22;
            g.lineWidth = Math.max(0.65, r.w0 * 0.18);
            strokeBarkHighlight(g, r, r.w0 * 0.24, r.w1 * 0.2, 0.14, 0.94);
            g.strokeStyle = pal.sap;
            g.globalAlpha = 0.2;
            g.lineWidth = Math.max(0.5, r.w0 * 0.09);
            strokeBarkHighlight(g, r, -r.w0 * 0.06, -r.w1 * 0.05, 0.16, 0.92);
          }
        }
      }
      // Draw continuous chains of depth >= 1 smoothly through joints.
      for (const ch of chains) {
        const deepSegs = ch.slice(1);
        if (!deepSegs.length) continue;
        g.lineCap = 'butt';
        g.lineJoin = 'round';
        g.strokeStyle = pal.barkShadow;
        g.globalAlpha = 0.22;
        g.lineWidth = Math.max(0.7, deepSegs[0].w0 * 0.18);
        strokeBarkChain(g, deepSegs, 0.24);
        g.strokeStyle = pal.barkHi;
        g.globalAlpha = 0.28;
        g.lineWidth = Math.max(0.6, 0.85);
        strokeBarkChain(g, deepSegs, -0.22);
        g.strokeStyle = pal.sap;
        g.globalAlpha = 0.26;
        g.lineWidth = Math.max(0.55, 0.72);
        strokeBarkChain(g, deepSegs, -0.05);
      }
      g.globalAlpha = 1;
      return c;
    }

    for (const r of tree.roots) {
      if (r.depth !== 0) continue;
      g.globalAlpha = 1;
      taperCubic(g, r.x0, r.y0, r.c1x, r.c1y, r.c2x, r.c2y, r.x1, r.y1, r.w0, r.w1, pal.bark, 16, undefined, true);
    }
    // Single unbroken highlight & sap grooves across depth 0 buttresses -> joints without round joint beads.
    g.lineCap = 'butt';
    g.lineJoin = 'round';
    for (const ch of chains) {
      const r = ch[0];
      g.strokeStyle = pal.barkShadow;
      g.globalAlpha = 0.24;
      g.lineWidth = Math.max(0.9, r.w0 * 0.18);
      strokeBarkHighlight(g, r, r.w0 * 0.26, r.w1 * 0.22);
      g.strokeStyle = pal.barkHi;
      g.globalAlpha = 0.4;
      g.lineWidth = Math.max(0.8, 1.15);
      strokeBarkHighlight(g, r, -r.w0 * 0.24, -r.w1 * 0.2);
      strokeBarkHighlight(g, r, r.w0 * 0.08, r.w1 * 0.06);
      g.strokeStyle = pal.sap;
      g.globalAlpha = 0.32;
      g.lineWidth = Math.max(0.65, 0.88);
      strokeBarkHighlight(g, r, -r.w0 * 0.05, -r.w1 * 0.05);
    }
    g.globalAlpha = 1;
    return c;
  };

  return {
    key,
    minX,
    minY,
    worldW,
    worldH,
    deep: renderLayer(false),
    main: renderLayer(true),
    want: scale,
  };
}

/** Smooth undulating soil strata profile in world coordinates (pinned to world space across pan/zoom; R7-G01). */
export const soilWaveY = (wx: number, baseY: number, amp = 1) =>
  baseY + (Math.sin(wx * 0.015) * 3.8 + Math.cos(wx * 0.0075 + 0.9) * 2.2) * amp;

function buildGlowSprite(color: string): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const g = c.getContext('2d')!;
  const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, withAlpha(color, 1));
  gr.addColorStop(0.45, withAlpha(color, 0.42));
  gr.addColorStop(1, withAlpha(color, 0));
  g.fillStyle = gr;
  g.fillRect(0, 0, 64, 64);
  return c;
}

/** Adds a hexagon to the current path (batched into one fill/stroke call). */
function hexPath(ctx: CanvasPath, x: number, y: number, rad: number) {
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 3) * i - Math.PI / 6;
    const px = x + rad * Math.cos(a);
    const py = y + rad * Math.sin(a);
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

/**
 * Lightweight 2D-Canvas Vault Graph adapter for Natur (Honeycomb / Lebensbaum v3) and Classic themes.
 * Zero external dependencies; respects reduced motion, `lowPerf` / `data-perf`, `document.hidden`, and pause button.
 */
/** 2.35 Aero: the colours of the glass bubbles, computed once per frame (P4-07). */
function glassColors(pal: GraphPalette) {
  return {
    hot: withAlpha(pal.accent, 0.34),
    hub: withAlpha(pal.accent, pal.dark ? 0.2 : 0.16),
    leaf: withAlpha(pal.accent, pal.dark ? 0.3 : 0.26),
    rim: pal.dark ? withAlpha(pal.accent, 0.6) : 'rgba(255,255,255,0.95)',
    rimHot: pal.dark ? withAlpha(pal.accent, 0.95) : pal.accentStrong,
  };
}

/**
 * 2.35 Aero: a glass bubble (tinted body, bright rim, highlight). Big bubbles get a soft radial highlight, small
 * notes a plain dot (no gradient per note and frame); flat in the low performance mode.
 */
function drawGlassBubble(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, c: ReturnType<typeof glassColors>, hub: boolean, hot: boolean, flat: boolean) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = hot ? c.hot : hub ? c.hub : c.leaf;
  ctx.fill();
  ctx.lineWidth = hub ? 1.6 : 1;
  ctx.strokeStyle = hot ? c.rimHot : c.rim;
  ctx.stroke();
  if (flat || r < 3.5) return;
  const hx = x - r * 0.38;
  const hy = y - r * 0.42;
  if (r < 9) {
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    ctx.beginPath();
    ctx.arc(hx, hy, r * 0.28, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  const g = ctx.createRadialGradient(hx, hy, 0, hx, hy, r * 0.55);
  g.addColorStop(0, 'rgba(255,255,255,0.9)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}

export function ThemeGraphCanvas({
  data,
  mode,
  serverName,
  lowPerf = false,
  spinning = true,
  hideBehind = ':scope > .vault-galaxy-bar',
  avoidBehind,
  zoomed = false,
  onActivate,
  backdrop = false,
}: {
  data: VaultUniverse;
  mode: ThemeGraphMode;
  serverName: string;
  lowPerf?: boolean;
  spinning?: boolean;
  hideBehind?: string;
  /** Selector (relative to the canvas' parent) of a box labels keep clear of without changing the fit (login card). */
  avoidBehind?: string;
  /** The login's zoom view (R6-W09): the fitted view, then closer by ZOOM_VIEW around its middle. */
  zoomed?: boolean;
  onActivate: (node: ThemeGraphNode) => void;
  /** Behind the login card (R5-W07): no pointer input, the card's controls stay reachable. */
  backdrop?: boolean;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const activateRef = useRef(onActivate);
  activateRef.current = onActivate;
  const spinningRef = useRef(spinning);
  spinningRef.current = spinning;
  const zoomedRef = useRef(zoomed);
  zoomedRef.current = zoomed;
  const syncLoopRef = useRef<(() => void) | null>(null);
  const goToRef = useRef<((isZoomed: boolean) => void) | null>(null);
  const layout = useMemo(() => buildLayout(data, mode, serverName), [data, mode, serverName]);
  const viewRef = useRef({ x: 0, y: 0, k: 1, minK: 0.2, atBase: true, fitted: '' });
  /** Previous universe and full layout for smooth morphing, hierarchical growing & shrinking (R5-W04 / R7-G02 / R7-G03). */
  const shownRef = useRef<{ mode: string; nodes: Map<string, [number, number]>; layout?: ThemeGraphLayout } | null>(null);
  /** Persistent GPU/2D caches across effect rebuilds (R7-G05); old canvases are freed via width=height=0 on replace/unmount. */
  const cachesRef = useRef<{
    crown: CrownCache | null;
    root: RootCache | null;
    glowKey: string;
    glow: HTMLCanvasElement | null;
    width: Map<string, number>;
    soilKey: string;
    soilGrads: CanvasGradient[];
    labels: { key: string; placed: PlacedLabel[] } | null;
  }>({
    crown: null,
    root: null,
    glowKey: '',
    glow: null,
    width: new Map<string, number>(),
    soilKey: '',
    soilGrads: [],
    labels: null,
  });

  useEffect(() => {
    syncLoopRef.current?.();
  }, [spinning]);

  useEffect(() => {
    goToRef.current?.(zoomed);
  }, [zoomed]);

  useEffect(() => {
    return () => {
      const c = cachesRef.current;
      releaseOffscreen(c.crown?.back);
      releaseOffscreen(c.crown?.front);
      releaseOffscreen(c.root?.deep);
      releaseOffscreen(c.root?.main);
      releaseOffscreen(c.glow);
      c.crown = null;
      c.root = null;
      c.glow = null;
      c.width.clear();
      c.soilGrads = [];
      c.labels = null;
    };
  }, []);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    let w = canvas.clientWidth || 800;
    let h = canvas.clientHeight || 600;
    const view = viewRef.current;
    const caches = cachesRef.current;
    canvas.style.cursor = 'grab';

    let hover: ThemeGraphNode | null = null;
    let drag: { id: number; sx: number; sy: number; vx: number; vy: number; moved: boolean } | null = null;
    const pointers = new Map<number, { x: number; y: number }>();
    let pinch: { d: number; k: number } | null = null;
    let wasPinch = false;
    let pendingClick: ReturnType<typeof setTimeout> | 0 = 0;
    let raf = 0;
    let lastDraw = 0;
    let busyUntil = 0;
    let camAnim: { fromX: number; fromY: number; fromK: number; toX: number; toY: number; toK: number; t0: number; dur?: number; calm?: boolean } | null = null;

    let pal = readPalette();
    let insets: { hideRect: RectBox | null; avoidRect: RectBox | null; extraAvoidRects: RectBox[]; topPad: number; botPad: number; hasHint: boolean } | null = null;
    let insetsAt = 0;

    const fitKey = `${mode}:${backdrop ? 'back' : 'app'}:${layout.nodes.length}`;
    const isPerf = () => lowPerf || document.documentElement.dataset.perf === '1';
    const shouldAnimate = () => mode !== 'classic' && !isPerf() && spinningRef.current && motionMs(1) > 0;
    const poke = () => {
      busyUntil = performance.now() + 400;
    };

    const curDpr = () => (isPerf() ? 1 : Math.min(2, window.devicePixelRatio || 1));
    let appliedDpr = 0;
    const resize = () => {
      w = canvas.clientWidth || 800;
      h = canvas.clientHeight || 600;
      const dpr = curDpr();
      appliedDpr = dpr;
      insetsAt = 0;
      caches.labels = null;
      const cw = Math.round(w * dpr);
      const ch = Math.round(h * dpr);
      // Setting width/height reallocates and clears the canvas even when unchanged.
      if (canvas.width !== cw) canvas.width = cw;
      if (canvas.height !== ch) canvas.height = ch;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const toScreenX = (wx: number) => w * 0.5 + view.x + wx * view.k;
    const toScreenY = (wy: number) => h * 0.5 + view.y + wy * view.k;
    const toWorldX = (sx: number) => (sx - w * 0.5 - view.x) / view.k;
    const toWorldY = (sy: number) => (sy - h * 0.5 - view.y) / view.k;

    const pos = new Float32Array(layout.nodes.length * 2);
    for (let i = 0; i < layout.nodes.length; i++) {
      pos[i * 2] = layout.nodes[i].x;
      pos[i * 2 + 1] = layout.nodes[i].y;
    }

    const nodeCount = layout.nodes.length;
    const curX = new Float32Array(nodeCount);
    const curY = new Float32Array(nodeCount);
    const curS = new Float32Array(nodeCount).fill(1);
    for (let i = 0; i < nodeCount; i++) {
      curX[i] = layout.nodes[i].x;
      curY[i] = layout.nodes[i].y;
    }
    const prevShown = shownRef.current;
    const diff = motionMs(1) > 0 && !isPerf() ? graphTransition(prevShown, mode, layout.nodes) : null;

    // R7-G02 / R7-G03: Build exact morphing, hierarchical growing, and reverse shrinking state for tree mode.
    interface TreeTrans {
      oldTree: TreeGeometry;
      oldNodePos: Map<string, [number, number]>;
      branchFrom: (TreeBranch | null)[];
      branchWin: [number, number][];
      branchCur: CubicCurve[];
      branchG: Float32Array;
      twigFrom: (TreeTwig | null)[];
      bornOwners: Set<string>;
      firstCrownAt: number;
      hasGrow: boolean;
      oldBranchByKey: Map<string, TreeBranch>;
      shrinkBranches: { b: TreeBranch; subStart: number; subDur: number; ancestorKey: string; ancestorU: number }[];
      shrinkVaults: { v: TreeVaultMeta; branchKey: string; subStart: number; subDur: number; ancestorKey: string; ancestorU: number }[];
      shrinkTwigs: { tw: TreeTwig; subStart: number; subDur: number; ancestorKey: string; ancestorU: number }[];
      shrinkLeaves: { lf: TreeLeaf; baseX: number; baseY: number }[];
      shrinkCross: { ax: number; ay: number; bx: number; by: number }[];
      shrinkBlobs: CrownBlob[];
      hasShrink: boolean;
      /** [start, duration] in which surviving branches glide to their new place (grow: first; shrink: with the branches). */
      morphWin: [number, number];
      /** When the whole transition is over. */
      end: number;
    }
    let treeTrans: TreeTrans | null = null;
    if (mode === 'tree' && layout.tree && prevShown?.mode === 'tree' && prevShown.layout?.tree && motionMs(1) > 0 && !isPerf()) {
      const oldTree = prevShown.layout.tree;
      const oldNodes = prevShown.layout.nodes;
      const newTree = layout.tree;
      if (oldTree.key !== newTree.key || diff !== null) {
        const oldBranchByKey = new Map(oldTree.branches.map((b) => [b.key, b]));
        const newBranchByKey = new Map(newTree.branches.map((b) => [b.key, b]));
        const oldTwigByKey = new Map(oldTree.twigs.map((tw) => [tw.key, tw]));
        const newTwigKeys = new Set(newTree.twigs.map((tw) => tw.key));
        const newLeafKeys = new Set(newTree.leaves.map((lf) => lf.key));
        const oldOwners = new Set(oldTree.crownBlobs.map((b) => b.ownerKey));
        const newOwners = new Set(newTree.crownBlobs.map((b) => b.ownerKey));

        const branchFrom = newTree.branches.map((b) => oldBranchByKey.get(b.key) ?? null);
        const branchWinByKey = new Map<string, [number, number]>();
        const branchWin: [number, number][] = [];
        let firstCrownAt = Infinity;
        let hasGrow = false;
        for (let i = 0; i < newTree.branches.length; i++) {
          const b = newTree.branches[i];
          let win: [number, number] = [0, 0];
          if (!branchFrom[i]) {
            hasGrow = true;
            if (b.kind === 'leitast') {
              win = [TREE_GROW.leitast[0], TREE_GROW.leitast[1]];
            } else if (b.kind === 'vault') {
              const pw = branchWinByKey.get(b.parentKey);
              const start = pw && pw[1] > 0 ? Math.round((pw[0] + pw[1]) * b.parentAttachU * 0.72) : 0;
              win = [start, TREE_GROW.vault[1]];
            } else {
              const pw = branchWinByKey.get(b.parentKey);
              const parentEnd = pw && pw[1] > 0 ? pw[0] + pw[1] : 0;
              const start = Math.min(TREE_GROW.total - 1700, Math.max(TREE_GROW.folder[0], Math.round(parentEnd * 0.72)) + Math.max(0, b.depth - 1) * TREE_GROW.folderStep);
              win = [start, TREE_GROW.folder[1]];
            }
            firstCrownAt = Math.min(firstCrownAt, win[0] + win[1] * 0.65);
          }
          branchWinByKey.set(b.key, win);
          branchWin.push(win);
        }

        const bornOwners = new Set(newTree.crownBlobs.filter((b) => !oldOwners.has(b.ownerKey)).map((b) => b.ownerKey));
        if (bornOwners.size && !Number.isFinite(firstCrownAt)) firstCrownAt = TREE_GROW.twig[0] * 0.75;

        const findSurvivingAncestor = (key: string, u: number): [string, number] => {
          let curKey = key;
          let curU = u;
          for (let hop = 0; hop < 12; hop++) {
            if (curKey === 'trunk' || newBranchByKey.has(curKey)) return [curKey, curU];
            const ob = oldBranchByKey.get(curKey);
            if (!ob) break;
            curU = ob.parentAttachU;
            curKey = ob.parentKey;
          }
          return ['trunk', 1];
        };

        const removedBranches = oldTree.branches.filter((b) => !newBranchByKey.has(b.key));
        const deepest = removedBranches.reduce((m, b) => Math.max(m, b.depth), 0);
        // Every level its own step (deeper first); very deep trees share the same ~1 s so it never drags on.
        const step = deepest > 3 ? (3 * TREE_SHRINK.branchStep) / deepest : TREE_SHRINK.branchStep;
        const shrinkBranches = removedBranches.map((b) => {
          const [ancestorKey, ancestorU] = findSurvivingAncestor(b.parentKey, b.parentAttachU);
          const order = deepest - Math.max(0, Math.min(deepest, b.depth));
          return { b, subStart: TREE_SHRINK.branch[0] + order * step, subDur: TREE_SHRINK.branch[1], ancestorKey, ancestorU };
        });
        const shrinkBranchTimingByKey = new Map(shrinkBranches.map((sb) => [sb.b.key, sb]));
        const newVaultIds = new Set(newTree.vaults.map((v) => v.id));
        const shrinkVaults = oldTree.vaults
          .filter((v) => !newVaultIds.has(v.id))
          .map((v) => {
            const branchKey = `b:v:${v.id}`;
            const sb = shrinkBranchTimingByKey.get(branchKey);
            return {
              v,
              branchKey,
              subStart: sb?.subStart ?? TREE_SHRINK.branch[0],
              subDur: sb?.subDur ?? TREE_SHRINK.branch[1],
              ancestorKey: sb?.ancestorKey ?? 'trunk',
              ancestorU: sb?.ancestorU ?? v.trunkAttachU,
            };
          });
        const shrinkTwigs = oldTree.twigs
          .filter((tw) => !newTwigKeys.has(tw.key))
          .map((tw) => {
            const [ancestorKey, ancestorU] = findSurvivingAncestor(tw.branchKey, tw.branchU);
            return { tw, subStart: TREE_SHRINK.twig[0], subDur: TREE_SHRINK.twig[1], ancestorKey, ancestorU };
          });
        const shrinkLeaves = oldTree.leaves
          .filter((lf) => !newLeafKeys.has(lf.key))
          .map((lf) => ({ lf, baseX: lf.x, baseY: lf.y }));

        const newCrossKeys = new Set(
          layout.edges.filter((e) => e.crossVault).map((e) => `${layout.nodes[e.from].key}->${layout.nodes[e.to].key}`),
        );
        const shrinkCross = prevShown.layout.edges
          .filter((e) => e.crossVault && !newCrossKeys.has(`${oldNodes[e.from]?.key}->${oldNodes[e.to]?.key}`))
          .map((e) => ({
            ax: oldNodes[e.from]?.x ?? 0,
            ay: oldNodes[e.from]?.y ?? 0,
            bx: oldNodes[e.to]?.x ?? 0,
            by: oldNodes[e.to]?.y ?? 0,
          }));
        const shrinkBlobs = oldTree.crownBlobs.filter((ob) => !newOwners.has(ob.ownerKey));
        const hasShrink = shrinkBranches.length > 0 || shrinkVaults.length > 0 || shrinkTwigs.length > 0 || shrinkLeaves.length > 0 || shrinkCross.length > 0 || shrinkBlobs.length > 0;
        const shrinkEnd = Math.max(TREE_SHRINK.leaf[0] + TREE_SHRINK.leaf[1], ...shrinkBranches.map((sb) => sb.subStart + sb.subDur));
        const morphWin: [number, number] = hasGrow ? [0, TREE_GROW.morph] : hasShrink ? [shrinkBranches.length ? TREE_SHRINK.branch[0] : 0, shrinkBranches.length ? shrinkEnd - TREE_SHRINK.branch[0] : TREE_GROW.morph] : [0, TREE_GROW.morph];
        const end = hasGrow ? TREE_GROW.total : hasShrink ? Math.max(shrinkEnd, morphWin[0] + morphWin[1]) : TREE_GROW.morph;
        if (hasGrow || hasShrink || oldTree.key !== newTree.key) {
          treeTrans = {
            oldTree,
            oldNodePos: new Map(oldNodes.map((n) => [n.key, [n.x, n.y]])),
            branchFrom,
            branchWin,
            branchCur: newTree.branches.map((b) => ({ x0: b.x0, y0: b.y0, c1x: b.c1x, c1y: b.c1y, c2x: b.c2x, c2y: b.c2y, x1: b.x1, y1: b.y1 })),
            branchG: new Float32Array(newTree.branches.length).fill(1),
            twigFrom: newTree.twigs.map((tw) => oldTwigByKey.get(tw.key) ?? null),
            bornOwners,
            firstCrownAt: Number.isFinite(firstCrownAt) ? firstCrownAt : TREE_GROW.twig[0],
            hasGrow,
            oldBranchByKey,
            shrinkBranches,
            shrinkVaults,
            shrinkTwigs,
            shrinkLeaves,
            shrinkCross,
            shrinkBlobs,
            hasShrink,
            morphWin,
            end,
          };
        }
      }
    }

    const totalTreeDur = treeTrans ? treeTrans.end : MORPH_MS;
    let trans: ({ born: Uint8Array; fromX: Float32Array; fromY: Float32Array; t0: number; tree?: TreeTrans | null } | null) =
      diff || treeTrans
        ? {
            born: diff?.born ?? new Uint8Array(nodeCount),
            fromX: diff?.fromX ?? curX.slice(),
            fromY: diff?.fromY ?? curY.slice(),
            t0: performance.now(),
            tree: treeTrans,
          }
        : null;
    shownRef.current = {
      mode,
      nodes: new Map(layout.nodes.map((n) => [n.key, [n.x, n.y] as [number, number]])),
      layout,
    };

    const treeGrows = mode === 'tree' && !!trans?.tree?.hasGrow;
    const branchIndexByKey = mode === 'tree' && layout.tree ? new Map(layout.tree.branches.map((b, i) => [b.key, i])) : null;
    const twigIndexByKey = mode === 'tree' && layout.tree ? new Map(layout.tree.twigs.map((tw, i) => [tw.key, i])) : null;

    const updateTrans = (now: number) => {
      if (!trans) return;
      const el = now - trans.t0;
      const glide = easeOut3(Math.min(1, el / GLIDE_MS));
      const pop = popScale(Math.min(1, el / BIRTH_MS));
      const limit = mode === 'tree' ? totalTreeDur : TRANS_MS;
      const done = el >= limit;
      for (let i = 0; i < nodeCount; i++) {
        const n = layout.nodes[i];
        if (done) {
          curX[i] = n.x;
          curY[i] = n.y;
          curS[i] = 1;
        } else if (trans.born[i] && mode === 'tree') {
          let delay: number = TREE_GROW.pop[n.kind] + (n.kind === 'file' ? (n.seed % 1) * TREE_GROW.leafJitter : 0);
          if (trans.tree && branchIndexByKey) {
            const bIdx = branchIndexByKey.get(`b:${n.key}`);
            if (bIdx !== undefined) {
              const [bs, bd] = trans.tree.branchWin[bIdx];
              if (bd > 0) delay = Math.max(0, bs + bd * 0.78);
            } else if (n.kind === 'file' && twigIndexByKey) {
              const twIdx = twigIndexByKey.get(`tw:${n.vaultId}:${n.path}`);
              if (twIdx !== undefined) {
                const tw = layout.tree!.twigs[twIdx];
                const [bs, bd] = trans.tree.branchWin[tw.branchIndex];
                if (bd > 0) delay = Math.max(TREE_GROW.twig[0], bs + bd * tw.branchU + 260) + (n.seed % 1) * 400;
              }
            }
          }
          // Deep folders grow late: every sprout still ends before the transition does (no jump at `done`).
          delay = Math.min(delay, TREE_GROW.total - TREE_BIRTH_MS);
          curS[i] = el <= delay ? 0 : sproutScale(Math.min(1, (el - delay) / TREE_BIRTH_MS));
        } else if (trans.born[i]) {
          curS[i] = pop;
        } else if (mode !== 'tree') {
          curX[i] = trans.fromX[i] + (n.x - trans.fromX[i]) * glide;
          curY[i] = trans.fromY[i] + (n.y - trans.fromY[i]) * glide;
        }
      }
      if (done) {
        if (trans.tree?.bornOwners.size && caches.crown) {
          releaseOffscreen(caches.crown.back);
          releaseOffscreen(caches.crown.front);
          caches.crown = null;
        }
        trans = null;
        caches.labels = null;
      }
    };

    /** The expanding ring of a new node (drawn while it pops). */
    const birthRing = (sx: number, sy: number, rad: number, now: number, hex: boolean, color = pal.honeyHub) => {
      if (!trans) return;
      const p = Math.min(1, (now - trans.t0) / BIRTH_MS);
      if (p <= 0 || p >= 1) return;
      ctx.strokeStyle = color;
      ctx.globalAlpha = (1 - p) * 0.7;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      if (hex) hexPath(ctx, sx, sy, rad + 4 + easeOut3(p) * 20);
      else ctx.arc(sx, sy, rad + 4 + easeOut3(p) * 20, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1;
    };
    const branchSw = new Float32Array((layout.tree?.branches.length ?? 0) * 2);
    /** Screen curves of the limbs leaving the trunk top this frame, for the rounded crotch between them (R5-W08). */
    const forkLimbs: (CubicCurve & { w: number; full?: CubicCurve; g?: number })[] = [];

    // R5-R06: the bar/hint rects are read at most every 500 ms (and after every resize), not three times a frame.
    const measureChromeInsets = () => {
      const now = performance.now();
      if (insets && now - insetsAt < 500) return insets;
      insets = readChromeInsets();
      insetsAt = now;
      return insets;
    };
    const readChromeInsets = () => {
      const parent = canvas.parentElement;
      const cRect = canvas.getBoundingClientRect();
      const bar = parent?.querySelector(hideBehind)?.getBoundingClientRect();
      const hint = parent?.querySelector(':scope > .vault-galaxy-hint')?.getBoundingClientRect();
      const toggle = parent?.querySelector(':scope > .galaxy-view-toggle')?.getBoundingClientRect();
      const hasRect = cRect.width > 0 && cRect.height > 0;
      const hideRect: RectBox | null =
        hasRect && bar && bar.width > 0 && bar.height > 0
          ? {
              x0: bar.left - cRect.left - 4,
              y0: bar.top - cRect.top - 4,
              x1: bar.right - cRect.left + 4,
              y1: bar.bottom - cRect.top + 6,
            }
          : null;
      const extraAvoidRects: RectBox[] = [];
      if (hasRect && toggle && toggle.width > 0 && toggle.height > 0) {
        extraAvoidRects.push({
          x0: toggle.left - cRect.left - 6,
          y0: toggle.top - cRect.top - 6,
          x1: toggle.right - cRect.left + 6,
          y1: toggle.bottom - cRect.top + 6,
        });
      }
      const compact = w < 640;
      const hasHint = !!(hasRect && hint && hint.height > 0);
      const topPad = hideRect ? Math.max(compact ? 44 : 54, hideRect.y1 + (compact ? 6 : 8)) : compact ? 48 : 68;
      const botPad = hasHint ? Math.max(compact ? 24 : 36, cRect.bottom - hint!.top + (compact ? 6 : 10)) : compact ? 24 : 42;
      const av = avoidBehind && hasRect ? parent?.querySelector(avoidBehind)?.getBoundingClientRect() : null;
      const avoidRect: RectBox | null =
        av && av.width > 0 && av.height > 0
          ? { x0: av.left - cRect.left - 6, y0: av.top - cRect.top - 6, x1: av.right - cRect.left + 6, y1: av.bottom - cRect.top + 6 }
          : null;
      return { hideRect, avoidRect, extraAvoidRects, topPad, botPad, hasHint };
    };

    const calcTargetView = (isZoomed: boolean) => {
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      if (mode === 'tree' && layout.tree) {
        ({ minX: x0, minY: y0, maxX: x1, maxY: y1 } = layout.tree.bounds);
      } else {
        for (const n of layout.nodes) {
          x0 = Math.min(x0, n.x - n.r);
          y0 = Math.min(y0, n.y - n.r);
          x1 = Math.max(x1, n.x + n.r);
          y1 = Math.max(y1, n.y + n.r);
        }
        if (mode === 'classic') y1 = Math.max(y1, 42);
      }
      const { topPad, botPad, avoidRect } = measureChromeInsets();
      const sidePad = w < 640 ? Math.min(44, Math.max(18, w * 0.06)) : Math.min(98, Math.max(40, w * 0.1));
      const availW = Math.max(120, w - sidePad * 2);
      const availH = Math.max(120, h - topPad - botPad);
      const maxK = mode === 'tree' ? 1.65 : 1.6;
      const kW = availW / Math.max(1, x1 - x0);
      const kH = availH / Math.max(1, y1 - y0);
      // Behind the login on a narrow screen keep the graph compact enough to sit nicely around the card (R7-G07).
      const fitK = backdrop && w < 640 ? Math.min(maxK, Math.max(kW, Math.min(kH, kW * 1.65))) : Math.min(maxK, kW, kH);
      const minK = Math.min(0.2, fitK * 0.5);
      const targetK = Math.max(minK, fitK) * (isZoomed ? ZOOM_VIEW : 1);

      if (backdrop && isZoomed) {
        // R7-G06: place zoomed focus into the open space above/beside `.card`, never buried straight behind `.card`.
        const fx = mode === 'tree' && layout.tree ? layout.tree.crownCx : 0;
        const fy = mode === 'tree' && layout.tree ? layout.tree.crownCy * 0.72 : 0;
        const openX = h > w ? w * 0.54 : avoidRect ? Math.min(w * 0.80, (avoidRect.x1 + w) * 0.5) : w * 0.74;
        const openY = h > w ? (avoidRect ? Math.max(72, avoidRect.y0 * 0.56) : h * 0.22) : h * 0.36;
        return { x: openX - w * 0.5 - fx * targetK, y: openY - h * 0.5 - fy * targetK, k: targetK, minK };
      }

      return {
        x: -((x0 + x1) * 0.5) * targetK,
        y: topPad + availH * 0.5 - h * 0.5 - ((y0 + y1) * 0.5) * targetK,
        k: targetK,
        minK,
      };
    };

    const applyTargetView = (isZoomed: boolean) => {
      const target = calcTargetView(isZoomed);
      view.x = target.x;
      view.y = target.y;
      view.k = target.k;
      view.minK = target.minK;
      view.fitted = fitKey;
    };

    const goTo = (isZoomed: boolean) => {
      const target = calcTargetView(isZoomed);
      view.minK = target.minK;
      view.atBase = true;
      caches.labels = null;
      if (motionMs(1) <= 0 || isPerf()) {
        camAnim = null;
        view.x = target.x;
        view.y = target.y;
        view.k = target.k;
        draw(performance.now());
      } else {
        camAnim = { fromX: view.x, fromY: view.y, fromK: view.k, toX: target.x, toY: target.y, toK: target.k, t0: performance.now() };
        poke();
        syncLoop();
      }
    };
    goToRef.current = goTo;

    const fit = () => {
      view.atBase = true;
      goTo(zoomedRef.current);
    };

    const pick = (sx: number, sy: number): ThemeGraphNode | null => {
      let best: ThemeGraphNode | null = null;
      let bestD = Infinity;
      let bestHub: ThemeGraphNode | null = null;
      let bestHubD = Infinity;
      const nodes = layout.nodes;
      for (let i = 0; i < nodes.length; i++) {
        const n = nodes[i];
        const x = mode === 'tree' ? toScreenX(pos[i * 2]) : toScreenX(n.x);
        const y = mode === 'tree' ? toScreenY(pos[i * 2 + 1]) : toScreenY(n.y);
        const isVault = n.kind === 'vault';
        const hitR = isVault && mode === 'tree' ? Math.max(14, 9 * view.k) : Math.max(12, n.r * view.k);
        const d = Math.hypot(x - sx, y - sy);
        if (d <= hitR) {
          if (isVault && d < bestHubD) {
            bestHubD = d;
            bestHub = n;
          }
          if (d < bestD) {
            bestD = d;
            best = n;
          }
        }
      }
      // At overview zoom in tree mode, never let crowded foliage steal a click aimed at a vault node.
      if (mode === 'tree' && bestHub && view.k < 1.8) return bestHub;
      return best;
    };

    const zoomAt = (sx: number, sy: number, nextK: number) => {
      view.atBase = false;
      camAnim = null;
      caches.labels = null;
      const wx = toWorldX(sx);
      const wy = toWorldY(sy);
      view.k = Math.min(6, Math.max(view.minK, nextK));
      view.x = sx - w * 0.5 - wx * view.k;
      view.y = sy - h * 0.5 - wy * view.k;
    };

    const measureWidth = (text: string, font: string) => {
      const key = `${font}\0${text}`;
      const hit = caches.width.get(key);
      if (hit !== undefined) return hit;
      ctx.font = font;
      const mw = ctx.measureText(text).width;
      // Large enough for thousands of visible labels: a small cap was cleared and refilled every frame (R5-R01).
      if (caches.width.size > 8000) caches.width.clear();
      caches.width.set(key, mw);
      return mw;
    };

    const sapPt: [number, number] = [0, 0];

    const draw = (nowMs: number) => {
      if (curDpr() !== appliedDpr) resize(); // R5-R04: moved to a monitor with another pixel ratio
      if (camAnim) {
        const p = Math.max(0, Math.min(1, (nowMs - camAnim.t0) / (camAnim.dur ?? 450)));
        const e = camAnim.calm ? easeInOut(p) : easeOut3(p);
        view.x = camAnim.fromX + (camAnim.toX - camAnim.fromX) * e;
        view.y = camAnim.fromY + (camAnim.toY - camAnim.fromY) * e;
        view.k = camAnim.fromK + (camAnim.toK - camAnim.fromK) * e;
        if (p >= 1) camAnim = null;
        caches.labels = null;
      }
      updateTrans(nowMs);
      const anim = shouldAnimate();
      const perf = isPerf();
      const t = anim ? nowMs * 0.001 : 0;
      const k = view.k;
      const nodes = layout.nodes;
      const { hideRect, avoidRect, extraAvoidRects, topPad, botPad, hasHint } = measureChromeInsets();
      const topLabelLimit = hideRect ? Math.max(12, topPad - 6) : 12;
      const botLabelLimit = hasHint ? Math.max(12, botPad - 6) : 12;

      if (mode === 'bubbles') {
        // Aero sky: a little more accent towards the top, the page colour below (one gradient per frame, no blur).
        const sky = ctx.createLinearGradient(0, 0, 0, h);
        sky.addColorStop(0, mixRgb(parseColorRgb(pal.accent), parseColorRgb(pal.bg), pal.dark ? 0.78 : 0.62));
        sky.addColorStop(1, pal.bg);
        ctx.fillStyle = sky;
      } else ctx.fillStyle = pal.bg;
      ctx.fillRect(0, 0, w, h);

      if (mode === 'honeycomb') {
        const hexR = 28 * k;
        if (hexR >= 8) {
          const wx0 = toWorldX(-hexR);
          const wy0 = toWorldY(-hexR);
          const wx1 = toWorldX(w + hexR);
          const wy1 = toWorldY(h + hexR);
          const rMin = Math.floor(wy0 / 42) - 1;
          const rMax = Math.ceil(wy1 / 42) + 1;
          const estCols = Math.ceil((wx1 - wx0) / 48.5) + 4;
          // R5-R07: past 2500 cells only every n-th row and column (it used to vanish completely).
          const stride = Math.max(1, Math.ceil(Math.sqrt(((rMax - rMin + 1) * estCols) / 2500)));
          {
            ctx.strokeStyle = pal.border;
            ctx.globalAlpha = pal.dark ? 0.24 : 0.32;
            ctx.lineWidth = 1;
            ctx.beginPath();
            for (let r = Math.floor(rMin / stride) * stride; r <= rMax; r += stride) {
              const qMin = Math.floor(wx0 / (28 * Math.sqrt(3)) - r * 0.5) - 1;
              const qMax = Math.ceil(wx1 / (28 * Math.sqrt(3)) - r * 0.5) + 1;
              for (let q = Math.floor(qMin / stride) * stride; q <= qMax; q += stride) {
                const sx = toScreenX(28 * Math.sqrt(3) * (q + r * 0.5));
                const sy = toScreenY(28 * 1.5 * r);
                if (sx < -hexR || sx > w + hexR || sy < -hexR || sy > h + hexR) continue;
                hexPath(ctx, sx, sy, hexR * 0.94);
              }
            }
            ctx.stroke();
            ctx.globalAlpha = 1;
          }
        }

        // Batched pollen paths (normal vs cross-vault) with viewport culling
        const regEdges = new Path2D();
        const crossEdges = new Path2D();
        const pollenDots: number[] = [];
        for (let i = 0; i < layout.edges.length; i++) {
          const e = layout.edges[i];
          if (curS[e.to] < 0.05 || curS[e.from] < 0.05) continue;
          const ax = toScreenX(curX[e.from]);
          const ay = toScreenY(curY[e.from]);
          const bx = toScreenX(curX[e.to]);
          const by = toScreenY(curY[e.to]);
          const mx = (ax + bx) * 0.5 - (by - ay) * 0.18;
          const my = (ay + by) * 0.5 + (bx - ax) * 0.18;
          if (Math.max(ax, mx, bx) < -20 || Math.min(ax, mx, bx) > w + 20 || Math.max(ay, my, by) < -20 || Math.min(ay, my, by) > h + 20) continue;
          const p = e.crossVault ? crossEdges : regEdges;
          p.moveTo(ax, ay);
          p.quadraticCurveTo(mx, my, bx, by);
          if (anim && (e.crossVault || i % 3 === 0)) {
            const u = (t * 0.24 + i * 0.19) % 1;
            const px = (1 - u) * (1 - u) * ax + 2 * (1 - u) * u * mx + u * u * bx;
            const py = (1 - u) * (1 - u) * ay + 2 * (1 - u) * u * my + u * u * by;
            if (px >= -10 && px <= w + 10 && py >= -10 && py <= h + 10) pollenDots.push(px, py);
          }
        }
        ctx.strokeStyle = pal.border;
        ctx.globalAlpha = 0.35;
        ctx.lineWidth = 1;
        ctx.stroke(regEdges);
        ctx.strokeStyle = pal.cross;
        ctx.globalAlpha = 0.62;
        ctx.lineWidth = 1.6;
        ctx.stroke(crossEdges);
        if (pollenDots.length) {
          const pr = Math.max(2, 3.2 * Math.min(1.5, k));
          ctx.fillStyle = pal.pollen;
          ctx.globalAlpha = 0.95;
          ctx.beginPath();
          for (let i = 0; i < pollenDots.length; i += 2) {
            ctx.moveTo(pollenDots[i] + pr, pollenDots[i + 1]);
            ctx.arc(pollenDots[i], pollenDots[i + 1], pr, 0, Math.PI * 2);
          }
          ctx.fill();
        }
        ctx.globalAlpha = 1;

        // Batched hex cells + label collection
        const hubCells = new Path2D();
        const leafCells = new Path2D();
        const labelItems: LabelPlacementItem[] = [];
        const nodeDots: { id: string; x: number; y: number; r: number }[] = [];
        let hotNode: { node: ThemeGraphNode; sx: number; sy: number; rad: number } | null = null;
        const rings: number[] = [];

        for (let ni = 0; ni < nodes.length; ni++) {
          const n = nodes[ni];
          const sx = toScreenX(curX[ni]);
          const sy = toScreenY(curY[ni]);
          const rad = n.r * k * curS[ni];
          if (rad < 0.4 || sx < -rad || sx > w + rad || sy < -rad || sy > h + rad) continue;
          if (trans?.born[ni]) rings.push(sx, sy, rad);
          const isHot = hover?.key === n.key;
          const isHub = n.kind === 'server' || n.kind === 'vault';
          if (isHot) {
            hotNode = { node: n, sx, sy, rad };
          } else {
            hexPath(isHub ? hubCells : leafCells, sx, sy, rad);
          }
          if (isHub) nodeDots.push({ id: n.key, x: sx, y: sy, r: rad * 0.65 });

          if (isHub || isHot || k >= 1.45) {
            const text = isHub
              ? isHot || k >= 1.25
                ? n.label
                : truncateLabel(n.label, Math.max(10, Math.round(10 + k * 8)))
              : isHot || k >= 2.2
                ? n.label
                : truncateLabel(n.label, 26);
            labelItems.push({
              id: n.key,
              text,
              x: sx,
              y: sy,
              r: rad,
              font: `${isHub ? '600 11.5px' : '10.5px'} ${pal.font}`,
              color: isHot ? pal.accent : pal.text,
              hot: isHot,
              priority: n.kind === 'server' ? 1000 : isHub ? 100 : 1,
              candidates: isHub
                ? [
                    [0, 2, 'center'],
                    [0, rad + 10, 'center'],
                    [0, -rad - 8, 'center'],
                    [rad + 6, 0, 'left'],
                    [-rad - 6, 0, 'right'],
                  ]
                : [
                    [0, rad + 10, 'center'],
                    [0, -rad - 8, 'center'],
                    [rad + 6, 0, 'left'],
                    [-rad - 6, 0, 'right'],
                  ],
            });
          }
        }

        ctx.fillStyle = pal.noteCell;
        ctx.globalAlpha = pal.noteCellAlpha;
        ctx.fill(leafCells);
        ctx.strokeStyle = pal.noteCellStroke;
        ctx.globalAlpha = pal.noteCellStrokeAlpha;
        ctx.lineWidth = 1;
        ctx.stroke(leafCells);

        ctx.fillStyle = pal.honeyHub;
        ctx.globalAlpha = pal.hubCellAlpha;
        ctx.fill(hubCells);
        ctx.strokeStyle = pal.honeyHub;
        ctx.globalAlpha = 0.92;
        ctx.lineWidth = 1.6;
        ctx.stroke(hubCells);
        for (let i = 0; i < rings.length; i += 3) birthRing(rings[i], rings[i + 1], rings[i + 2], nowMs, true);
        ctx.globalAlpha = 1;

        if (!pal.isDefaultNature) {
          const srvX = toScreenX(nodes[0].x);
          const srvY = toScreenY(nodes[0].y);
          const srvR = nodes[0].r * k * 0.78;
          if (srvX >= -srvR && srvX <= w + srvR && srvY >= -srvR && srvY <= h + srvR) {
            ctx.strokeStyle = pal.accentStrong;
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            hexPath(ctx, srvX, srvY, srvR);
            ctx.stroke();
          }
        }

        if (hotNode) {
          ctx.beginPath();
          hexPath(ctx, hotNode.sx, hotNode.sy, hotNode.rad);
          ctx.fillStyle = pal.accent;
          ctx.globalAlpha = 0.36;
          ctx.fill();
          ctx.strokeStyle = pal.accent;
          ctx.globalAlpha = 1;
          ctx.lineWidth = 2.2;
          ctx.stroke();
        }
        ctx.globalAlpha = 1;

        const placed = resolveNonOverlappingLabels(labelItems, measureWidth, {
          width: w,
          height: h,
          topMargin: topLabelLimit,
          bottomMargin: botLabelLimit,
          hideRect,
          avoidRect,
          extraAvoidRects,
          nodeDots,
        });
        drawHaloLabels(ctx, placed, pal.bg, 3.8);
      } else if (mode === 'tree' && layout.tree) {
        const tree = layout.tree;
        const sway = (group: number, amp: number) => (anim ? Math.sin(t * 0.72 + group * 1.65) * amp : 0);
        const trunkTopSw = sway(0, 1.5);
        const tt = trans?.tree ?? null;
        const el = trans ? nowMs - trans.t0 : 0;
        const morphP = tt ? growProgress(el, tt.morphWin[0], tt.morphWin[1]) : 1;
        const lerp = (a: number, b: number, p: number) => a + (b - a) * p;
        const lerpCurve = (a: CubicCurve, b: CubicCurve, p: number): CubicCurve =>
          p >= 1
            ? b
            : {
                x0: lerp(a.x0, b.x0, p),
                y0: lerp(a.y0, b.y0, p),
                c1x: lerp(a.c1x, b.c1x, p),
                c1y: lerp(a.c1y, b.c1y, p),
                c2x: lerp(a.c2x, b.c2x, p),
                c2y: lerp(a.c2y, b.c2y, p),
                x1: lerp(a.x1, b.x1, p),
                y1: lerp(a.y1, b.y1, p),
              };
        const curTrunk = tt && morphP < 1 ? lerpCurve(tt.oldTree.trunk, tree.trunk, morphP) : tree.trunk;
        const curBaseHalf = tt && morphP < 1 ? lerp(tt.oldTree.baseHalf, tree.baseHalf, morphP) : tree.baseHalf;
        const curForkHalf = tt && morphP < 1 ? lerp(tt.oldTree.forkHalf, tree.forkHalf, morphP) : tree.forkHalf;

        for (let i = 0; i < nodes.length; i++) {
          const n = nodes[i];
          const amp = n.swayAmp ?? 0;
          const baseX = i > 0 && trans && morphP < 1 ? lerp(trans.fromX[i], n.x, morphP) : n.x;
          const baseY = i > 0 && trans && morphP < 1 ? lerp(trans.fromY[i], n.y, morphP) : n.y;
          pos[i * 2] = i > 0 ? baseX + sway(n.group, amp) : baseX;
          pos[i * 2 + 1] = baseY;
        }

        // 1. R7-G01: 3 layered undulating earth strata locked in world coordinates + cached vertical gradients.
        const palKey = JSON.stringify(pal);
        if (caches.soilKey !== palKey || caches.soilGrads.length < 3) {
          caches.soilKey = palKey;
          const g1 = ctx.createLinearGradient(0, -6, 0, 120);
          g1.addColorStop(0, withAlpha(pal.soilTop, 0));
          g1.addColorStop(0.06, pal.soilTop);
          g1.addColorStop(0.38, pal.soilMid);
          g1.addColorStop(1, pal.soilDeep);
          const g2 = ctx.createLinearGradient(0, 0, 0, 110);
          g2.addColorStop(0, pal.soilMid);
          g2.addColorStop(0.6, pal.soilDeep);
          g2.addColorStop(1, withAlpha(pal.bg, 0.96));
          const g3 = ctx.createLinearGradient(0, 0, 0, 130);
          g3.addColorStop(0, pal.soilDeep);
          g3.addColorStop(0.75, withAlpha(pal.bg, 0.94));
          g3.addColorStop(1, pal.bg);
          caches.soilGrads = [g1, g2, g3];
        }
        const drawSoilStratum = (baseY: number, phaseShift: number, amp: number, grad: CanvasGradient, alpha: number) => {
          const soilY = toScreenY(baseY);
          if (soilY >= h + 20) return;
          ctx.save();
          ctx.translate(0, soilY);
          ctx.scale(1, Math.max(0.05, k));
          ctx.fillStyle = grad;
          ctx.globalAlpha = alpha;
          ctx.beginPath();
          const stepX = 24;
          let prevX = 0;
          let prevY = soilWaveY(toWorldX(0) + phaseShift, 0, amp);
          ctx.moveTo(prevX, prevY);
          for (let sx = stepX; sx <= w + stepX; sx += stepX) {
            const wy = soilWaveY(toWorldX(sx) + phaseShift, 0, amp);
            ctx.quadraticCurveTo(prevX, prevY, (prevX + sx) * 0.5, (prevY + wy) * 0.5);
            prevX = sx;
            prevY = wy;
          }
          ctx.lineTo(prevX, prevY);
          const worldBottom = Math.max(150, (h - soilY + 20) / Math.max(0.05, k));
          ctx.lineTo(w, worldBottom);
          ctx.lineTo(0, worldBottom);
          ctx.closePath();
          ctx.fill();
          ctx.restore();
        };
        const soilAlpha = pal.dark ? 0.92 : 0.68;
        drawSoilStratum(5, 0, 1.0, caches.soilGrads[0], soilAlpha);
        drawSoilStratum(34, 90, 1.15, caches.soilGrads[1], Math.min(1, soilAlpha + 0.04));
        drawSoilStratum(70, -70, 1.3, caches.soilGrads[2], 0.96);
        ctx.globalAlpha = 1;

        // 2. Offscreen-cached 3-level root system (deep secondary/tertiary roots behind trunk; depth 0 buttresses over trunk foot).
        const rootKey = `${palKey}:${tree.key}`;
        let rootWant = Math.pow(2, Math.ceil(Math.log2(Math.max(0.25, k * appliedDpr))));
        if (caches.root) rootWant = Math.min(rootWant, 2560 / Math.max(caches.root.worldW, caches.root.worldH));
        if (!caches.root || caches.root.key !== rootKey || rootWant > caches.root.want * 1.001 || rootWant < caches.root.want / 4) {
          releaseOffscreen(caches.root?.deep);
          releaseOffscreen(caches.root?.main);
          caches.root = buildRootCache(tree, pal, rootKey, rootWant);
        }
        const rc = caches.root;
        const rX = toScreenX(rc.minX);
        const rY = toScreenY(rc.minY);
        const rW = rc.worldW * k;
        const rH = rc.worldH * k;
        const rootVis = rX + rW >= -10 && rX <= w + 10 && rY + rH >= -10 && rY <= h + 10;
        if (rootVis) ctx.drawImage(rc.deep, rX, rY, rW, rH);

        // 3. Offscreen-cached 2-layer Laubkrone (newly growing blobs fade in separately once twigs/leaves sprout).
        const growTag = tt?.bornOwners.size ? ':grow' : '';
        const crownKey = `${pal.dark}:${pal.crownDeep}:${pal.crownMid}:${pal.crownHi}:${pal.crownSun}:${tree.key}${growTag}`;
        let crownWant = Math.pow(2, Math.ceil(Math.log2(Math.max(0.25, k * appliedDpr))));
        if (caches.crown) crownWant = Math.min(crownWant, 2560 / Math.max(caches.crown.worldW, caches.crown.worldH));
        if (!caches.crown || caches.crown.key !== crownKey || crownWant > caches.crown.want * 1.001 || crownWant < caches.crown.want / 4) {
          releaseOffscreen(caches.crown?.back);
          releaseOffscreen(caches.crown?.front);
          caches.crown = buildCrownCache(tree, pal, crownKey, crownWant, tt?.bornOwners);
        }
        const cc = caches.crown;
        const cX = toScreenX(cc.minX);
        const cY = toScreenY(cc.minY);
        const cW = cc.worldW * k;
        const cH = cc.worldH * k;
        const swBack = anim ? Math.sin(t * 0.62) * 2.2 * k : 0;
        const swFront = anim ? Math.sin(t * 0.78 + 1.1) * 3.4 * k : 0;
        if (cX + cW >= -10 && cX <= w + 10 && cY + cH >= -10 && cY <= h + 10) {
          ctx.drawImage(cc.back, cX + swBack, cY, cW, cH);
          ctx.drawImage(cc.front, cX + swFront, cY, cW, cH);
        }

        const drawCrownBlob = (b: CrownBlob, alphaMult: number) => {
          if (alphaMult <= 0.01) return;
          const bx = toScreenX(b.x) + (b.layer === 0 ? swBack : swFront);
          const by = toScreenY(b.y);
          const br = b.r * k;
          if (bx + br < -10 || bx - br > w + 10 || by + br < -10 || by - br > h + 10) return;
          const baseA = b.big ? (pal.dark ? 0.14 : 0.18) : b.sun ? (pal.dark ? 0.17 : 0.24) : b.layer === 1 ? (pal.dark ? 0.20 : 0.27) : pal.dark ? 0.18 : 0.24;
          const a = baseA * alphaMult;
          const colIn = b.big ? pal.crownDeep : b.sun ? pal.crownSun : b.layer === 1 ? pal.crownMid : pal.crownDeep;
          const colMid = b.big ? pal.crownMid : b.sun ? pal.crownHi : pal.crownDeep;
          const gr = ctx.createRadialGradient(bx, by - (b.sun ? br * 0.12 : 0), 0, bx, by, br);
          gr.addColorStop(0, withAlpha(colIn, a));
          gr.addColorStop(0.58, withAlpha(colMid, a * 0.68));
          gr.addColorStop(1, withAlpha(colMid, 0));
          ctx.fillStyle = gr;
          ctx.beginPath();
          ctx.arc(bx, by, br, 0, Math.PI * 2);
          ctx.fill();
        };
        if (tt?.bornOwners.size) {
          const ca = growProgress(el, tt.firstCrownAt, TREE_GROW.crown);
          if (ca > 0.01) for (const b of tree.crownBlobs) if (tt.bornOwners.has(b.ownerKey)) drawCrownBlob(b, ca);
        }
        if (tt?.shrinkBlobs.length) {
          const sa = 1 - growProgress(el, TREE_SHRINK.leaf[0], TREE_SHRINK.leaf[1]);
          if (sa > 0.01) for (const b of tt.shrinkBlobs) drawCrownBlob(b, sa);
        }

        // 4. S-curved Trunk with monotonic concave root flare, shadow ridge, barkHi grooves & sap vein
        const trSw: CubicCurve = {
          x0: toScreenX(curTrunk.x0),
          y0: toScreenY(curTrunk.y0),
          c1x: toScreenX(curTrunk.c1x),
          c1y: toScreenY(curTrunk.c1y),
          c2x: toScreenX(curTrunk.c2x + trunkTopSw * 0.45),
          c2y: toScreenY(curTrunk.c2y),
          x1: toScreenX(curTrunk.x1 + trunkTopSw),
          y1: toScreenY(curTrunk.y1),
        };
        const trFlare = (tVal: number) => trunkWidth(curBaseHalf * 0.9, curForkHalf, tVal) * k;
        taperCubic(
          ctx,
          trSw.x0,
          trSw.y0,
          trSw.c1x,
          trSw.c1y,
          trSw.c2x,
          trSw.c2y,
          trSw.x1,
          trSw.y1,
          curBaseHalf * 2 * k,
          curForkHalf * 2 * k,
          pal.bark,
          20,
          trFlare,
          true,
        );
        ctx.strokeStyle = pal.barkShadow;
        ctx.globalAlpha = 0.24;
        ctx.lineCap = 'butt';
        ctx.lineWidth = Math.max(1.2, curForkHalf * 0.32 * k);
        strokeBarkHighlight(ctx, trSw, 0.44 * curBaseHalf * k, 0.42 * curForkHalf * k);
        ctx.strokeStyle = pal.barkHi;
        ctx.globalAlpha = 0.42;
        ctx.lineWidth = Math.max(0.8, 1.25 * k);
        strokeBarkHighlight(ctx, trSw, -0.36 * curBaseHalf * k, -0.36 * curForkHalf * 0.8 * k);
        strokeBarkHighlight(ctx, trSw, 0.22 * curBaseHalf * k, 0.22 * curForkHalf * 0.8 * k);
        ctx.strokeStyle = pal.sap;
        ctx.globalAlpha = 0.3;
        ctx.lineWidth = Math.max(0.65, 0.9 * k);
        strokeBarkHighlight(ctx, trSw, -0.08 * curBaseHalf * k, -0.06 * curForkHalf * k);
        ctx.globalAlpha = 1;
        // Main buttress roots overlap the trunk foot seamlessly.
        if (rootVis) ctx.drawImage(rc.main, rX, rY, rW, rH);

        // 5. Cubic S-curved Branches (parent-anchored morphing + hierarchical grow + reverse shrinking)
        forkLimbs.length = 0;
        const morphedBranches: CubicCurve[] = new Array(tree.branches.length);
        const branchProgress = new Float32Array(tree.branches.length).fill(1);
        for (let bi = 0; bi < tree.branches.length; bi++) {
          const b = tree.branches[bi];
          let sw0 = 0;
          let sw1 = 0;
          if (b.swayType === 'leitast') {
            sw0 = trunkTopSw;
            sw1 = trunkTopSw + sway(b.group, b.swayEndAmp);
          } else if (b.swayType === 'limbToVault' && b.limbInfo) {
            sw0 = trunkTopSw + sway(b.limbInfo.limbGroup, 3.0) * b.limbInfo.endU;
            sw1 = sway(b.group, b.swayEndAmp);
          } else if (b.swayType === 'trunkToVault') {
            sw0 = trunkTopSw * trunkBendWeight(b.trunkAttachU);
            sw1 = sway(b.group, b.swayEndAmp);
          } else {
            sw0 = sway(b.group, b.swayStartAmp);
            sw1 = sway(b.group, b.swayEndAmp);
          }
          branchSw[bi * 2] = sw0;
          branchSw[bi * 2 + 1] = sw1;

          const fromB = tt?.branchFrom[bi] ?? null;
          let baseCurve: CubicCurve =
            fromB && morphP < 1
              ? lerpCurve(fromB, b, morphP)
              : { x0: b.x0, y0: b.y0, c1x: b.c1x, c1y: b.c1y, c2x: b.c2x, c2y: b.c2y, x1: b.x1, y1: b.y1 };
          const bw0 = fromB && morphP < 1 ? lerp(fromB.w0, b.w0, morphP) : b.w0;
          let bw1 = fromB && morphP < 1 ? lerp(fromB.w1, b.w1, morphP) : b.w1;

          if (tt) {
            const pIdx = b.parentKey === 'trunk' ? undefined : branchIndexByKey?.get(b.parentKey);
            const needParentSnap = morphP < 1 || (pIdx !== undefined && pIdx < bi && branchProgress[pIdx] < b.parentAttachU);
            if (needParentSnap) {
              let anchorX = baseCurve.x0;
              let anchorY = baseCurve.y0;
              if (b.parentKey === 'trunk') {
                const [rxNow, ryNow] = cubicAt(curTrunk, b.trunkAttachU);
                const [rxFin, ryFin] = cubicAt(tree.trunk, b.trunkAttachU);
                let offX = b.x0 - rxFin;
                let offY = b.y0 - ryFin;
                if (fromB && fromB.parentKey === 'trunk' && morphP < 1) {
                  const [rxOld, ryOld] = cubicAt(tt.oldTree.trunk, fromB.trunkAttachU);
                  offX = lerp(fromB.x0 - rxOld, offX, morphP);
                  offY = lerp(fromB.y0 - ryOld, offY, morphP);
                }
                anchorX = rxNow + offX;
                anchorY = ryNow + offY;
              } else if (pIdx !== undefined && pIdx < bi) {
                const pFin = tree.branches[pIdx];
                const uLive = Math.min(b.parentAttachU, branchProgress[pIdx]);
                const [rxNow, ryNow] = cubicAt(morphedBranches[pIdx], uLive);
                const [rxFin, ryFin] = cubicAt(pFin, b.parentAttachU);
                let offX = b.x0 - rxFin;
                let offY = b.y0 - ryFin;
                if (fromB && fromB.parentKey === b.parentKey && morphP < 1) {
                  const oldP = tt.oldBranchByKey.get(b.parentKey);
                  if (oldP) {
                    const [rxOld, ryOld] = cubicAt(oldP, fromB.parentAttachU);
                    offX = lerp(fromB.x0 - rxOld, offX, morphP);
                    offY = lerp(fromB.y0 - ryOld, offY, morphP);
                  }
                }
                const offScale = branchProgress[pIdx] < b.parentAttachU ? branchProgress[pIdx] / Math.max(0.01, b.parentAttachU) : 1;
                anchorX = rxNow + offX * offScale;
                anchorY = ryNow + offY * offScale;
              }
              const dxA = anchorX - baseCurve.x0;
              const dyA = anchorY - baseCurve.y0;
              if (dxA !== 0 || dyA !== 0) {
                baseCurve = {
                  x0: anchorX,
                  y0: anchorY,
                  c1x: baseCurve.c1x + dxA,
                  c1y: baseCurve.c1y + dyA,
                  c2x: baseCurve.c2x + dxA * 0.35,
                  c2y: baseCurve.c2y + dyA * 0.35,
                  x1: baseCurve.x1,
                  y1: baseCurve.y1,
                };
              }
            }
          }

          morphedBranches[bi] = baseCurve;
          if (tt) tt.branchCur[bi] = baseCurve;

          const sc = swayCubic(baseCurve, sw0, sw1);
          const ux0 = toScreenX(sc.x0);
          const uy0 = toScreenY(sc.y0);
          const uc1x = toScreenX(sc.c1x);
          const uc1y = toScreenY(sc.c1y);
          const uc2x = toScreenX(sc.c2x);
          const uc2y = toScreenY(sc.c2y);
          const ux1 = toScreenX(sc.x1);
          const uy1 = toScreenY(sc.y1);
          let px0 = ux0;
          let py0 = uy0;
          let pc1x = uc1x;
          let pc1y = uc1y;
          let pc2x = uc2x;
          let pc2y = uc2y;
          let px1 = ux1;
          let py1 = uy1;

          let g = 1;
          if (tt) {
            const [start, dur] = tt.branchWin[bi];
            if (dur > 0) g = growProgress(el, start, dur);
          }
          branchProgress[bi] = g;
          if (tt) tt.branchG[bi] = g;
          if (b.nodeIndex >= 0) {
            const [tipX, tipY] = g <= 0.01 ? [sc.x0, sc.y0] : g < 1 ? cubicAt(sc, g) : [sc.x1, sc.y1];
            pos[b.nodeIndex * 2] = tipX;
            pos[b.nodeIndex * 2 + 1] = tipY;
          }
          if (g <= 0.01) continue;
          if (g < 1) {
            [px0, py0, pc1x, pc1y, pc2x, pc2y, px1, py1] = cubicHead(ux0, uy0, uc1x, uc1y, uc2x, uc2y, ux1, uy1, g);
            bw1 = bw0 + (bw1 - bw0) * g;
          }
          if (
            Math.max(px0, pc1x, pc2x, px1) < -28 ||
            Math.min(px0, pc1x, pc2x, px1) > w + 28 ||
            Math.max(py0, pc1y, pc2y, py1) < -28 ||
            Math.min(py0, pc1y, pc2y, py1) > h + 28
          )
            continue;

          const fromFork = b.kind === 'leitast' || (b.swayType === 'trunkToVault' && b.trunkAttachU === 1);
          if (fromFork) {
            forkLimbs.push({
              x0: px0,
              y0: py0,
              c1x: pc1x,
              c1y: pc1y,
              c2x: pc2x,
              c2y: pc2y,
              x1: px1,
              y1: py1,
              w: bw0 * k,
              full: { x0: ux0, y0: uy0, c1x: uc1x, c1y: uc1y, c2x: uc2x, c2y: uc2y, x1: ux1, y1: uy1 },
              g,
            });
          } else if (b.kind === 'vault') {
            ctx.fillStyle = pal.barkShadow;
            ctx.globalAlpha = 0.22;
            ctx.beginPath();
            ctx.arc(px0, py0, bw0 * k * 0.58, 0, Math.PI * 2);
            ctx.fill();
            ctx.globalAlpha = 1;
          }

          taperCubic(ctx, px0, py0, pc1x, pc1y, pc2x, pc2y, px1, py1, bw0 * k, bw1 * k, pal.bark, b.kind === 'folder' ? 18 : 20);

          if ((b.kind === 'leitast' || b.kind === 'vault') && bw0 * k >= 2.6) {
            ctx.strokeStyle = pal.barkHi;
            ctx.globalAlpha = 0.34;
            ctx.lineWidth = Math.max(0.7, 0.95 * k);
            strokeBarkHighlight(ctx, { x0: px0, y0: py0, c1x: pc1x, c1y: pc1y, c2x: pc2x, c2y: pc2y, x1: px1, y1: py1 }, -bw0 * k * 0.2, -bw1 * k * 0.18);
            ctx.globalAlpha = 1;
          }
        }

        // Helper for anchor delta of shrinking elements anchored to surviving morphing ancestors.
        const ancestorDelta = (ancestorKey: string, u: number): [number, number] => {
          if (!tt) return [0, 0];
          if (ancestorKey === 'trunk') {
            const [ox, oy] = cubicAt(tt.oldTree.trunk, u);
            const [nx, ny] = cubicAt(curTrunk, u);
            return [nx - ox, ny - oy];
          }
          const idx = branchIndexByKey?.get(ancestorKey);
          const ob = tt.oldBranchByKey.get(ancestorKey);
          if (idx === undefined || !ob) return [0, 0];
          const [ox, oy] = cubicAt(ob, u);
          const [nx, ny] = cubicAt(morphedBranches[idx], u);
          return [nx - ox, ny - oy];
        };

        const shrinkTipMap = tt ? new Map<string, [number, number, number]>() : null;
        if (tt?.shrinkBranches.length) {
          for (const sb of tt.shrinkBranches) {
            const p = 1 - growProgress(el, sb.subStart, sb.subDur);
            if (p <= 0.01) continue;
            const [dx, dy] = ancestorDelta(sb.ancestorKey, sb.ancestorU);
            const [sx0, sy0, sc1x, sc1y, sc2x, sc2y, sx1, sy1] = cubicHead(
              toScreenX(sb.b.x0 + dx),
              toScreenY(sb.b.y0 + dy),
              toScreenX(sb.b.c1x + dx),
              toScreenY(sb.b.c1y + dy),
              toScreenX(sb.b.c2x + dx),
              toScreenY(sb.b.c2y + dy),
              toScreenX(sb.b.x1 + dx),
              toScreenY(sb.b.y1 + dy),
              p,
            );
            shrinkTipMap?.set(sb.b.key, [sx1, sy1, p]);
            ctx.globalAlpha = Math.min(1, p * 1.25);
            taperCubic(ctx, sx0, sy0, sc1x, sc1y, sc2x, sc2y, sx1, sy1, sb.b.w0 * k * (0.4 + 0.6 * p), (sb.b.w0 + (sb.b.w1 - sb.b.w0) * p) * k * p, pal.bark, 14);
          }
          ctx.globalAlpha = 1;
        }

        // 5b. Rounded crotch between neighbouring limbs at the trunk top using full target curves.
        if (forkLimbs.length > 1) drawForkCrotch(ctx, forkLimbs, pal.bark);

        // 6. Cross-vault accent arcs (rendered after branch tip pos updates + smoothly fading removed arcs)
        let hasCross = false;
        const crossPath = new Path2D();
        for (const e of layout.edges) {
          if (!e.crossVault) continue;
          const fadeIn = trans?.born[e.from] || trans?.born[e.to] ? Math.min(curS[e.from], curS[e.to]) : 1;
          if (fadeIn < 0.3) continue;
          const ax = toScreenX(pos[e.from * 2]);
          const ay = toScreenY(pos[e.from * 2 + 1]);
          const bx = toScreenX(pos[e.to * 2]);
          const by = toScreenY(pos[e.to * 2 + 1]);
          const arch = 24 + Math.hypot(bx - ax, by - ay) * 0.14;
          if (Math.max(ax, bx) < -30 || Math.min(ax, bx) > w + 30 || Math.max(ay, by) < -30 || Math.min(ay, by) - arch > h + 30) continue;
          crossPath.moveTo(ax, ay);
          crossPath.quadraticCurveTo((ax + bx) * 0.5, Math.min(ay, by) - arch, bx, by);
          hasCross = true;
        }
        if (hasCross) {
          ctx.strokeStyle = pal.cross;
          ctx.globalAlpha = 0.42;
          ctx.lineWidth = Math.max(1, 1.2 * k);
          ctx.setLineDash([4, 5]);
          ctx.stroke(crossPath);
          ctx.setLineDash([]);
          ctx.globalAlpha = 1;
        }
        if (tt?.shrinkCross.length) {
          const scAlpha = 0.42 * (1 - growProgress(el, TREE_SHRINK.leaf[0], TREE_SHRINK.leaf[1]));
          if (scAlpha > 0.01) {
            const oldCrossPath = new Path2D();
            for (const c of tt.shrinkCross) {
              const ax = toScreenX(c.ax);
              const ay = toScreenY(c.ay);
              const bx = toScreenX(c.bx);
              const by = toScreenY(c.by);
              const arch = 24 + Math.hypot(bx - ax, by - ay) * 0.14;
              oldCrossPath.moveTo(ax, ay);
              oldCrossPath.quadraticCurveTo((ax + bx) * 0.5, Math.min(ay, by) - arch, bx, by);
            }
            ctx.strokeStyle = pal.cross;
            ctx.globalAlpha = scAlpha;
            ctx.lineWidth = Math.max(1, 1.2 * k);
            ctx.setLineDash([4, 5]);
            ctx.stroke(oldCrossPath);
            ctx.setLineDash([]);
            ctx.globalAlpha = 1;
          }
        }

        // 7. Batched curved twigs anchored at branchU of current curve + feathered leaves at growing twig tips
        ctx.strokeStyle = pal.leaf;
        ctx.globalAlpha = 0.56;
        ctx.lineWidth = Math.max(0.55, 0.88 * k);
        ctx.beginPath();
        const showZoomLeaves = k >= 2.0;
        const twigTips = tt ? new Map<string, [number, number, number]>() : null;
        for (let ti = 0; ti < tree.twigs.length; ti++) {
          const tw = tree.twigs[ti];
          const isHotLeaf = tw.nodeIndex >= 0 && hover?.key === nodes[tw.nodeIndex].key;
          if (tw.zoomOnly && !showZoomLeaves && !isHotLeaf) continue;
          const bG = branchProgress[tw.branchIndex] ?? 1;
          if (bG < tw.branchU - 0.01) continue;

          const bSw0 = branchSw[tw.branchIndex * 2];
          const bSw1 = branchSw[tw.branchIndex * 2 + 1];
          const sw0 = bSw0 + (bSw1 - bSw0) * tw.branchU;
          const sw1 = sway(tw.group, tw.swayEndAmp);

          // Anchor base directly onto the morphed parent branch curve at branchU.
          const fromTw = tt?.twigFrom[ti] ?? null;
          const [axW, ayW] = cubicAt(morphedBranches[tw.branchIndex], tw.branchU);
          const dxBase = axW - tw.x0;
          const dyBase = ayW - tw.y0;
          const x0 = toScreenX(axW + sw0);
          const y0 = toScreenY(ayW);
          const targetCxW = fromTw && morphP < 1 ? lerp(fromTw.cx, tw.cx + dxBase, morphP) : tw.cx + dxBase;
          const targetCyW = fromTw && morphP < 1 ? lerp(fromTw.cy, tw.cy + dyBase, morphP) : tw.cy + dyBase;
          const targetX1W = fromTw && morphP < 1 ? lerp(fromTw.x1, tw.x1 + dxBase, morphP) : tw.x1 + dxBase;
          const targetY1W = fromTw && morphP < 1 ? lerp(fromTw.y1, tw.y1 + dyBase, morphP) : tw.y1 + dyBase;
          const cx = toScreenX(targetCxW + (sw0 + sw1) * 0.5);
          const cy = toScreenY(targetCyW);
          let x1 = toScreenX(targetX1W + sw1);
          let y1 = toScreenY(targetY1W);
          if (Math.max(x0, cx, x1) < -18 || Math.min(x0, cx, x1) > w + 18 || Math.max(y0, cy, y1) < -18 || Math.min(y0, cy, y1) > h + 18) continue;

          let qx = cx;
          let qy = cy;
          let twigG = 1;
          if (tt && !fromTw) {
            const [bs, bd] = tt.branchWin[tw.branchIndex];
            const twigStart = bd > 0 ? bs + bd * tw.branchU : TREE_GROW.twig[0] * 0.35;
            twigG = growProgress(el, twigStart, TREE_GROW.twig[1]);
            if (twigG <= 0.01) continue;
            if (twigG < 1) {
              const ax = x0 + (cx - x0) * twigG;
              const ay = y0 + (cy - y0) * twigG;
              const bx = cx + (x1 - cx) * twigG;
              const by = cy + (y1 - cy) * twigG;
              qx = ax;
              qy = ay;
              x1 = ax + (bx - ax) * twigG;
              y1 = ay + (by - ay) * twigG;
            }
          }
          if (twigTips) twigTips.set(tw.key, [x1, y1, twigG]);
          ctx.moveTo(x0, y0);
          ctx.quadraticCurveTo(qx, qy, x1, y1);
        }
        if (tt?.shrinkTwigs.length) {
          for (const st of tt.shrinkTwigs) {
            const p = 1 - growProgress(el, st.subStart, st.subDur);
            if (p <= 0.01) continue;
            const [dx, dy] = ancestorDelta(st.ancestorKey, st.ancestorU);
            const x0 = toScreenX(st.tw.x0 + dx);
            const y0 = toScreenY(st.tw.y0 + dy);
            const cx = toScreenX(st.tw.cx + dx);
            const cy = toScreenY(st.tw.cy + dy);
            const x1 = toScreenX(st.tw.x1 + dx);
            const y1 = toScreenY(st.tw.y1 + dy);
            const ax = x0 + (cx - x0) * p;
            const ay = y0 + (cy - y0) * p;
            const bx = cx + (x1 - cx) * p;
            const by = cy + (y1 - cy) * p;
            ctx.moveTo(x0, y0);
            ctx.quadraticCurveTo(ax, ay, ax + (bx - ax) * p, ay + (by - ay) * p);
          }
        }
        ctx.stroke();

        // Zoom-dependent leaf size down to 1.5 px so dense trees do not clump when k < 0.5
        const baseLs = Math.max(1.5, Math.min(15, 8.4 * Math.pow(k, 0.82)));
        const addLeafShape = (p: Path2D | CanvasRenderingContext2D, px: number, py: number, a: number, ls: number) => {
          const ca = Math.cos(a);
          const sa = Math.sin(a);
          const sx0 = px - ls * 0.1 * ca;
          const sy0 = py - ls * 0.1 * sa;
          p.moveTo(sx0, sy0);
          p.bezierCurveTo(
            px + ls * 0.18 * ca + ls * 0.52 * sa,
            py + ls * 0.18 * sa - ls * 0.52 * ca,
            px + ls * 0.72 * ca + ls * 0.44 * sa,
            py + ls * 0.72 * sa - ls * 0.44 * ca,
            px + ls * 0.98 * ca,
            py + ls * 0.98 * sa,
          );
          p.bezierCurveTo(
            px + ls * 0.72 * ca - ls * 0.44 * sa,
            py + ls * 0.72 * sa + ls * 0.44 * ca,
            px + ls * 0.18 * ca - ls * 0.52 * sa,
            py + ls * 0.18 * sa + ls * 0.52 * ca,
            sx0,
            sy0,
          );
        };
        const leafPath = new Path2D();
        const leafHiPath = new Path2D();
        let hotLeaf: { px: number; py: number; a: number; ls: number } | null = null;

        for (const l of tree.leaves) {
          const isHot = l.nodeIndex >= 0 && hover?.key === nodes[l.nodeIndex].key;
          if (l.zoomOnly && !showZoomLeaves && !isHot) continue;
          const tip = twigTips?.get(l.twigKey);
          if (twigTips && !tip) continue;
          let px: number;
          let py: number;
          let grow = 1;
          if (tip) {
            px = tip[0];
            py = tip[1];
            const twigG = tip[2];
            if (twigG < 0.35) continue;
            grow = easeInOut((twigG - 0.35) / 0.65);
          } else {
            const sw = sway(l.group, l.swayAmp);
            px = toScreenX(l.x + sw);
            py = toScreenY(l.y);
            grow = l.nodeIndex >= 0 ? curS[l.nodeIndex] : 1;
          }
          if (px < -18 || px > w + 18 || py < -18 || py > h + 18 || grow < 0.05) continue;
          const flutter = anim ? Math.sin(t * 2.1 + l.seed * 9) * 0.16 : 0;
          const a = l.ang + flutter;
          if (isHot) {
            hotLeaf = { px, py, a, ls: Math.max(5.5, baseLs * 1.4) };
            continue;
          }
          addLeafShape(l.hi ? leafHiPath : leafPath, px, py, a + (1 - Math.min(1, grow)) * 1.1, (l.zoomOnly ? baseLs * 0.78 : baseLs) * grow);
        }
        ctx.fillStyle = pal.leaf;
        ctx.globalAlpha = 0.82;
        ctx.fill(leafPath);
        ctx.fillStyle = pal.leafLight;
        ctx.globalAlpha = 0.90;
        ctx.fill(leafHiPath);
        if (tt?.shrinkLeaves.length) {
          const p = growProgress(el, TREE_SHRINK.leaf[0], TREE_SHRINK.leaf[1]);
          const keep = 1 - p;
          if (keep > 0.02) {
            const shrinkLeafPath = new Path2D();
            for (const sl of tt.shrinkLeaves) {
              const px = toScreenX(sl.baseX);
              const py = toScreenY(sl.baseY) + p * 7 * k;
              if (px < -18 || px > w + 18 || py < -18 || py > h + 18) continue;
              addLeafShape(shrinkLeafPath, px, py, sl.lf.ang + p * 0.6, (sl.lf.zoomOnly ? baseLs * 0.78 : baseLs) * keep);
            }
            ctx.fillStyle = pal.leaf;
            ctx.globalAlpha = 0.75 * keep;
            ctx.fill(shrinkLeafPath);
          }
        }
        if (hotLeaf) {
          ctx.fillStyle = pal.accent;
          ctx.globalAlpha = 1;
          ctx.beginPath();
          addLeafShape(ctx, hotLeaf.px, hotLeaf.py, hotLeaf.a, hotLeaf.ls);
          ctx.fill();
        }
        ctx.globalAlpha = 1;

        // 8. Continuous sap flow + fine ascending light motes along trunk & root sap veins (R7-G01)
        if (!perf && tree.sapPaths.length) {
          const baseT = anim ? t * 0.17 : 0.42;
          const droplets = anim ? 2 : 1;
          const rad = Math.max(1.8, 2.7 * Math.min(1.4, k));
          for (const sap of tree.sapPaths) {
            // No sap along a branch that is still growing (R6-W11).
            if (treeGrows && trans?.born[sap.vault.nodeIndex]) continue;
            for (let d = 0; d < droplets; d++) {
              const ph = (baseT + sap.phaseOffset + d * 0.5) % 1;
              sampleContinuousSap(sap, ph, curTrunk, trunkTopSw, sway, sapPt);
              const px = toScreenX(sapPt[0]);
              const py = toScreenY(sapPt[1]);
              if (px < -20 || px > w + 20 || py < -20 || py > h + 20) continue;
              const fade = Math.sin(ph * Math.PI);
              ctx.fillStyle = pal.sap;
              ctx.globalAlpha = (anim ? 0.92 : 0.7) * fade;
              ctx.beginPath();
              ctx.arc(px, py, rad, 0, Math.PI * 2);
              ctx.fill();
              if (anim) {
                ctx.globalAlpha = 0.25 * fade;
                ctx.beginPath();
                ctx.arc(px, py, rad * 2.1, 0, Math.PI * 2);
                ctx.fill();
              }
            }
          }
          if (anim) {
            const moteCount = 8;
            const moteRad = Math.max(1.1, 1.5 * Math.min(1.3, k));
            ctx.fillStyle = pal.sap;
            for (let mi = 0; mi < moteCount; mi++) {
              const mp = (t * 0.14 + mi * (1 / moteCount)) % 1;
              const [tx, ty] = cubicAt(curTrunk, mp);
              const mOff = (((mi * 37) % 10) / 10 - 0.5) * curBaseHalf * (1 - mp * 0.5);
              const mx = toScreenX(tx + trunkTopSw * trunkBendWeight(mp) + mOff);
              const my = toScreenY(ty);
              ctx.globalAlpha = 0.75 * Math.sin(mp * Math.PI);
              ctx.beginPath();
              ctx.arc(mx, my, moteRad, 0, Math.PI * 2);
              ctx.fill();
            }
          }
          ctx.globalAlpha = 1;
        }

        // 9. Rootstock ("Vault Server") + Vault & Folder Nodes (persistent cached glowSprite)
        if (caches.glowKey !== pal.accent || !caches.glow) {
          releaseOffscreen(caches.glow);
          caches.glowKey = pal.accent;
          caches.glow = buildGlowSprite(pal.accent);
        }
        const glowSprite = caches.glow;
        const rsX = toScreenX(0);
        const rsY = toScreenY(5);
        const serverHot = hover?.key === nodes[0].key;
        const pulse = anim ? 0.30 + Math.sin(t * 2.1) * 0.08 : 0.30;
        const glowR = Math.max(16, 26 * Math.min(1.25, k));
        if (rsX + glowR >= 0 && rsX - glowR <= w && rsY + glowR >= 0 && rsY - glowR <= h) {
          ctx.globalAlpha = pulse * (serverHot ? 1.1 : 0.55);
          ctx.drawImage(glowSprite, rsX - glowR, rsY - glowR, glowR * 2, glowR * 2);
          ctx.globalAlpha = 1;
          const coreR = Math.min(9, Math.max(4, 5 * Math.sqrt(Math.max(0.4, k))));
          ctx.fillStyle = serverHot ? pal.accent : pal.barkShadow;
          ctx.beginPath();
          ctx.arc(rsX, rsY, coreR, 0, Math.PI * 2);
          ctx.fill();
          if (serverHot) {
            ctx.strokeStyle = pal.accent;
            ctx.lineWidth = 1.6;
            ctx.stroke();
          } else {
            ctx.strokeStyle = pal.sap;
            ctx.globalAlpha = 0.55;
            ctx.lineWidth = 1;
            ctx.stroke();
            ctx.globalAlpha = 1;
          }
        }

        const nodeDots: { id: string; x: number; y: number; r: number }[] = [];
        for (const v of tree.vaults) {
          const vx = toScreenX(pos[v.nodeIndex * 2]);
          const vy = toScreenY(pos[v.nodeIndex * 2 + 1]);
          const hot = hover?.key === nodes[v.nodeIndex].key;
          const grow = curS[v.nodeIndex];
          if (grow < 0.05) continue;
          const nr = Math.max(4.2, 6 * Math.min(1.35, k)) * (hot ? 1.32 : 1) * grow;
          if (vx < -nr * 3 || vx > w + nr * 3 || vy < -nr * 3 || vy > h + nr * 3) continue;
          nodeDots.push({ id: nodes[v.nodeIndex].key, x: vx, y: vy, r: nr });
          // In the growing tree the ring starts when the branch has reached the vault (R6-W11).
          if (trans?.born[v.nodeIndex]) birthRing(vx, vy, nr, treeGrows ? nowMs - TREE_GROW.pop.vault : nowMs, false);
          if (hot) {
            ctx.globalAlpha = 0.28;
            ctx.drawImage(glowSprite, vx - nr * 2.4, vy - nr * 2.4, nr * 4.8, nr * 4.8);
            ctx.globalAlpha = 1;
          }
          ctx.fillStyle = hot ? pal.accent : pal.nodeFill;
          ctx.beginPath();
          ctx.arc(vx, vy, nr, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = pal.bg;
          ctx.lineWidth = 1.8;
          ctx.stroke();
          ctx.strokeStyle = pal.nodeRing;
          ctx.lineWidth = 1;
          ctx.stroke();
        }
        const shrinkVaultDots: { id: string; text: string; x: number; y: number; r: number; p: number; right: boolean }[] = [];
        if (tt?.shrinkVaults.length) {
          for (const sv of tt.shrinkVaults) {
            const svP = 1 - growProgress(el, sv.subStart, sv.subDur);
            if (svP <= 0.04) continue;
            const tip = shrinkTipMap?.get(sv.branchKey);
            let vx: number;
            let vy: number;
            if (tip) {
              [vx, vy] = tip;
            } else {
              const [dx, dy] = ancestorDelta(sv.ancestorKey, sv.ancestorU);
              vx = toScreenX(sv.v.x + dx);
              vy = toScreenY(sv.v.y + dy);
            }
            const nr = Math.max(4.2, 6 * Math.min(1.35, k)) * svP;
            if (vx < -nr * 3 || vx > w + nr * 3 || vy < -nr * 3 || vy > h + nr * 3) continue;
            shrinkVaultDots.push({
              id: `shrink:v:${sv.v.id}`,
              text: sv.v.name,
              x: vx,
              y: vy,
              r: nr,
              p: svP,
              right: sv.v.x >= tree.crownCx - 1,
            });
            nodeDots.push({ id: `shrink:v:${sv.v.id}`, x: vx, y: vy, r: nr });
            ctx.globalAlpha = Math.min(1, svP * 1.2);
            ctx.fillStyle = pal.nodeFill;
            ctx.beginPath();
            ctx.arc(vx, vy, nr, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = pal.bg;
            ctx.lineWidth = 1.8;
            ctx.stroke();
            ctx.strokeStyle = pal.nodeRing;
            ctx.lineWidth = 1;
            ctx.stroke();
          }
          ctx.globalAlpha = 1;
        }

        // Folder junction dots only when zoomed in or hovered and past 30% grow threshold (R7-G02)
        if (k >= 1.2 || hover?.kind === 'folder') {
          for (let i = 0; i < nodes.length; i++) {
            const n = nodes[i];
            if (n.kind !== 'folder' || curS[i] <= 0.3) continue;
            const isHot = hover?.key === n.key;
            if (!isHot && k < 1.2) continue;
            const fx = toScreenX(pos[i * 2]);
            const fy = toScreenY(pos[i * 2 + 1]);
            if (fx < -16 || fx > w + 16 || fy < -16 || fy > h + 16) continue;
            ctx.fillStyle = isHot ? pal.accent : pal.bark;
            ctx.beginPath();
            ctx.arc(fx, fy, Math.max(2, n.r * k) * (isHot ? 1.3 : 1) * Math.min(1, curS[i]), 0, Math.PI * 2);
            ctx.fill();
          }
        }

        // 10. Dedicated Label Pass on top with cache when still/pan-free (R7-G09) & curS > 0.3 threshold (R7-G02)
        const labelCacheKey = !anim && !drag && !pinch && !trans && !camAnim
          ? `${mode}:${w}:${h}:${Math.round(view.x * 2)}:${Math.round(view.y * 2)}:${Math.round(view.k * 1000)}:${hover?.key ?? ''}:${palKey}:${layout.nodes.length}`
          : '';
        let placed: PlacedLabel[];
        if (labelCacheKey && caches.labels?.key === labelCacheKey) {
          placed = caches.labels.placed;
        } else {
          const labelItems: LabelPlacementItem[] = [];
          const srvFont = `700 12px ${pal.font}`;
          const srvYOff = Math.max(17, 22 * Math.min(1.2, k));
          if (rsX >= -100 && rsX <= w + 100 && rsY >= -60 && rsY <= h + 60) {
            labelItems.push({
              id: nodes[0].key,
              text: nodes[0].label,
              x: rsX,
              y: rsY,
              r: 10,
              font: srvFont,
              color: hover?.key === nodes[0].key ? pal.accent : pal.text,
              hot: true,
              priority: 2000,
              candidates: [
                [0, srvYOff, 'center'],
                [0, -srvYOff, 'center'],
              ],
            });
          }

          const vaultFont = `600 ${tree.vaults.length > 8 && k < 0.85 ? '11px' : '12px'} ${pal.font}`;
          for (const v of tree.vaults) {
            if (curS[v.nodeIndex] <= 0.3) continue;
            const n = nodes[v.nodeIndex];
            const vx = toScreenX(pos[v.nodeIndex * 2]);
            const vy = toScreenY(pos[v.nodeIndex * 2 + 1]);
            if (vx < -40 || vx > w + 40 || vy < -30 || vy > h + 30) continue;
            const isHot = hover?.key === n.key;
            const isTop = !v.isLower && Math.abs(Math.cos(v.ang)) < 0.24 && v.y < tree.crownCy - tree.ryDome * 0.45;
            const right = v.x >= tree.crownCx - 1;
            const candidates: readonly [number, number, CanvasTextAlign][] = isTop
              ? [
                  [0, -14, 'center'],
                  [10, -12, 'left'],
                  [-10, -12, 'right'],
                  [0, 15, 'center'],
                  [11, 0, 'left'],
                  [-11, 0, 'right'],
                  [0, -25, 'center'],
                  [11, -23, 'left'],
                  [-11, -23, 'right'],
                ]
              : right
                ? [
                    [10, 0, 'left'],
                    [10, -13, 'left'],
                    [10, 13, 'left'],
                    [0, -14, 'center'],
                    [0, 15, 'center'],
                    [10, -24, 'left'],
                    [10, 24, 'left'],
                    [-10, -12, 'right'],
                    [-10, 12, 'right'],
                  ]
                : [
                    [-10, 0, 'right'],
                    [-10, -13, 'right'],
                    [-10, 13, 'right'],
                    [0, -14, 'center'],
                    [0, 15, 'center'],
                    [-10, -24, 'right'],
                    [-10, 24, 'right'],
                    [10, -12, 'left'],
                    [10, 12, 'left'],
                  ];
            labelItems.push({
              id: n.key,
              text: n.label,
              x: vx,
              y: vy,
              r: 6,
              font: vaultFont,
              color: isHot ? pal.accent : pal.text,
              hot: isHot,
              priority: 100 + v.noteCount,
              candidates,
            });
          }
          for (const sv of shrinkVaultDots) {
            if (sv.p <= 0.25) continue;
            const labelA = Math.min(1, (sv.p - 0.25) / 0.6);
            labelItems.push({
              id: sv.id,
              text: sv.text,
              x: sv.x,
              y: sv.y,
              r: 6,
              font: vaultFont,
              color: labelA < 0.99 ? withAlpha(pal.text, labelA) : pal.text,
              hot: false,
              priority: 80,
              candidates: sv.right
                ? [
                    [10, 0, 'left'],
                    [10, -13, 'left'],
                    [10, 13, 'left'],
                    [0, -14, 'center'],
                    [0, 15, 'center'],
                  ]
                : [
                    [-10, 0, 'right'],
                    [-10, -13, 'right'],
                    [-10, 13, 'right'],
                    [0, -14, 'center'],
                    [0, 15, 'center'],
                  ],
            });
          }

          if (k >= 2.2 || hover?.kind === 'folder' || hover?.kind === 'file') {
            const leafFont = `11px ${pal.font}`;
            for (let i = 0; i < nodes.length; i++) {
              const n = nodes[i];
              if ((n.kind !== 'folder' && n.kind !== 'file') || curS[i] <= 0.3) continue;
              const isHot = hover?.key === n.key;
              if (!isHot && !(n.kind === 'folder' ? k >= 2.2 : k >= 3.5)) continue;
              const sx = toScreenX(pos[i * 2]);
              const sy = toScreenY(pos[i * 2 + 1]);
              if (sx < -40 || sx > w + 40 || sy < -30 || sy > h + 30) continue;
              const right = Math.cos(n.angle) >= 0;
              labelItems.push({
                id: n.key,
                text: isHot ? n.label : truncateLabel(n.label, 28),
                x: sx,
                y: sy,
                r: n.r,
                font: leafFont,
                color: isHot ? pal.accent : n.kind === 'folder' ? pal.muted : pal.text,
                hot: isHot,
                priority: n.kind === 'folder' ? 10 : 1,
                candidates: right
                  ? [
                      [9, 0, 'left'],
                      [-9, 0, 'right'],
                      [0, -12, 'center'],
                      [0, 12, 'center'],
                    ]
                  : [
                      [-9, 0, 'right'],
                      [9, 0, 'left'],
                      [0, -12, 'center'],
                      [0, 12, 'center'],
                    ],
              });
            }
          }

          placed = resolveNonOverlappingLabels(labelItems, measureWidth, {
            width: w,
            height: h,
            topMargin: topLabelLimit,
            bottomMargin: botLabelLimit,
            hideRect,
            avoidRect,
            extraAvoidRects,
            nodeDots,
          });
          if (labelCacheKey) caches.labels = { key: labelCacheKey, placed };
        }
        drawHaloLabels(ctx, placed, pal.bg, 4);
      } else {
        // Classic minimalist radial cluster graph (viewport-culled, batched, haloed label pass).
        // Aero's bubbles (2.35) share it: glass bubbles that bob gently, edges as fine threads of light.
        const bubbles = mode === 'bubbles';
        const bobX = (i: number) => (bubbles && t ? Math.sin(t * 0.7 + nodes[i].seed * 6.28) * 3 * Math.min(1, k) : 0);
        const bobY = (i: number) => (bubbles && t ? Math.cos(t * 0.55 + nodes[i].seed * 9.1) * 4 * Math.min(1, k) : 0);
        const regEdges = new Path2D();
        const crossEdges = new Path2D();
        for (const e of layout.edges) {
          if (curS[e.to] < 0.05 || curS[e.from] < 0.05) continue;
          // Bubbles: the notes float freely around their vault (no spokes), as in the preview.
          if (bubbles && !e.crossVault && nodes[e.to].kind !== 'vault') continue;
          const ax = toScreenX(curX[e.from]) + bobX(e.from);
          const ay = toScreenY(curY[e.from]) + bobY(e.from);
          // A new node's edge grows out towards it while it pops.
          const g = Math.min(1, curS[e.to]);
          const bx = ax + (toScreenX(curX[e.to]) + bobX(e.to) - ax) * g;
          const by = ay + (toScreenY(curY[e.to]) + bobY(e.to) - ay) * g;
          if (Math.max(ax, bx) < -20 || Math.min(ax, bx) > w + 20 || Math.max(ay, by) < -20 || Math.min(ay, by) > h + 20) continue;
          const p = e.crossVault ? crossEdges : regEdges;
          p.moveTo(ax, ay);
          p.lineTo(bx, by);
        }
        ctx.lineWidth = 1;
        ctx.strokeStyle = bubbles ? (pal.dark ? withAlpha(pal.accent, 0.4) : 'rgba(255,255,255,0.9)') : pal.border;
        ctx.globalAlpha = bubbles ? 1 : 0.65;
        ctx.stroke(regEdges);
        ctx.strokeStyle = pal.accent;
        ctx.globalAlpha = 0.58;
        ctx.lineWidth = 1.4;
        ctx.stroke(crossEdges);
        ctx.globalAlpha = 1;

        const leafDots = new Path2D();
        const hubDots = new Path2D();
        const labelItems: LabelPlacementItem[] = [];
        const nodeDots: { id: string; x: number; y: number; r: number }[] = [];
        let hotDot: { sx: number; sy: number; r: number } | null = null;
        let srvDot: { sx: number; sy: number; r: number } | null = null;
        const rings: number[] = [];
        const glass: { sx: number; sy: number; r: number; hub: boolean; hot: boolean }[] = [];

        for (let ni = 0; ni < nodes.length; ni++) {
          const n = nodes[ni];
          if (curS[ni] < 0.05) continue;
          const sx = toScreenX(curX[ni]) + bobX(ni);
          const sy = toScreenY(curY[ni]) + bobY(ni);
          const rad = Math.max(2.5, n.r * k) * curS[ni];
          if (trans?.born[ni]) rings.push(sx, sy, rad);
          if (sx < -rad - 8 || sx > w + rad + 8 || sy < -rad - 8 || sy > h + rad + 8) continue;
          const isHot = hover?.key === n.key;
          const isHub = n.kind === 'server' || n.kind === 'vault';
          if (isHub) nodeDots.push({ id: n.key, x: sx, y: sy, r: rad });

          if (bubbles && n.kind !== 'server') {
            glass.push({ sx, sy, r: isHot ? rad * 1.15 : rad, hub: isHub, hot: isHot });
          } else if (isHot) {
            hotDot = { sx, sy, r: rad * 1.3 };
          } else if (n.kind === 'server') {
            srvDot = { sx, sy, r: rad };
          } else {
            const p = isHub ? hubDots : leafDots;
            p.moveTo(sx + rad, sy);
            p.arc(sx, sy, rad, 0, Math.PI * 2);
          }

          if (isHub || isHot || k >= 1.45) {
            const text = isHot || k >= 1.6 ? n.label : truncateLabel(n.label, 26);
            const font = `${isHub ? '600 11.5px' : '10.5px'} ${pal.font}`;
            let candidates: readonly [number, number, CanvasTextAlign][];
            if (n.kind === 'server') {
              const gap = Math.max(16, rad + 12);
              candidates = [
                [0, gap, 'center'],
                [0, -gap, 'center'],
              ];
            } else if (n.kind === 'vault' && bubbles) {
              // Below the bubble first, like the preview; above or beside it when that is taken.
              candidates = [
                [0, rad + 13, 'center'],
                [0, -rad - 8, 'center'],
                [rad + 8, 0, 'left'],
                [-rad - 8, 0, 'right'],
              ];
            } else if (n.kind === 'vault') {
              const c = Math.cos(n.angle);
              const s = Math.sin(n.angle);
              const gap = rad + 9;
              const align: CanvasTextAlign = c > 0.35 ? 'right' : c < -0.35 ? 'left' : 'center';
              candidates = [
                [-c * gap, -s * gap, align],
                [c * gap, s * gap, c > 0.35 ? 'left' : c < -0.35 ? 'right' : 'center'],
                [0, -gap - 4, 'center'],
                [0, gap + 4, 'center'],
              ];
            } else {
              const gap = Math.max(8, rad + 6);
              candidates = [
                [gap, 0, 'left'],
                [-gap, 0, 'right'],
                [0, -gap, 'center'],
                [0, gap, 'center'],
              ];
            }
            labelItems.push({
              id: n.key,
              text,
              x: sx,
              y: sy,
              r: rad,
              font,
              color: isHot ? pal.accent : pal.text,
              hot: isHot || n.kind === 'server',
              priority: n.kind === 'server' ? 2000 : isHub ? 100 : 1,
              candidates,
            });
          }
        }

        ctx.fillStyle = pal.muted;
        ctx.fill(leafDots);
        ctx.fillStyle = pal.accentStrong;
        ctx.fill(hubDots);
        ctx.strokeStyle = pal.accent;
        ctx.lineWidth = 1.4;
        ctx.stroke(hubDots);
        if (glass.length) {
          const gc = glassColors(pal);
          for (const b of glass) drawGlassBubble(ctx, b.sx, b.sy, b.r, gc, b.hub, b.hot, perf);
        }
        for (let i = 0; i < rings.length; i += 3) birthRing(rings[i], rings[i + 1], rings[i + 2], nowMs, false, pal.accent);

        if (srvDot) {
          ctx.fillStyle = pal.accent;
          ctx.beginPath();
          ctx.arc(srvDot.sx, srvDot.sy, srvDot.r, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = pal.bg;
          ctx.lineWidth = 2;
          ctx.stroke();
          ctx.strokeStyle = pal.accentStrong;
          ctx.lineWidth = 1.2;
          ctx.stroke();
        }
        if (hotDot) {
          ctx.fillStyle = withAlpha(pal.accent, 0.25);
          ctx.beginPath();
          ctx.arc(hotDot.sx, hotDot.sy, hotDot.r * 2.1, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = pal.accent;
          ctx.beginPath();
          ctx.arc(hotDot.sx, hotDot.sy, hotDot.r, 0, Math.PI * 2);
          ctx.fill();
        }

        const placed = resolveNonOverlappingLabels(labelItems, measureWidth, {
          width: w,
          height: h,
          topMargin: topLabelLimit,
          bottomMargin: botLabelLimit,
          hideRect,
          avoidRect,
          extraAvoidRects,
          nodeDots,
        });
        drawHaloLabels(ctx, placed, pal.bg, 3.8);
      }
    };

    const step = (ts: number) => {
      raf = 0;
      if (document.hidden || (!shouldAnimate() && !trans && !camAnim)) return;
      // Hover redraws itself on change (onMove); a resting pointer needs no full-rate frames (R5-R02).
      const busy = !!drag || !!pinch || !!trans || !!camAnim || ts < busyUntil;
      if (busy || ts - lastDraw >= IDLE_MS) {
        lastDraw = ts;
        draw(ts);
      }
      raf = requestAnimationFrame(step);
    };

    const syncLoop = () => {
      const anim = shouldAnimate() || !!trans || !!camAnim;
      if (!anim || document.hidden) {
        if (raf) {
          cancelAnimationFrame(raf);
          raf = 0;
        }
        draw(performance.now());
      } else if (!raf) {
        lastDraw = 0;
        raf = requestAnimationFrame(step);
      }
    };
    syncLoopRef.current = syncLoop;

    const local = (e: { clientX: number; clientY: number }): [number, number] => {
      const b = canvas.getBoundingClientRect();
      return [e.clientX - b.left, e.clientY - b.top];
    };

    const onDown = (e: PointerEvent) => {
      poke();
      if (pendingClick) {
        clearTimeout(pendingClick);
        pendingClick = 0;
      }
      const [sx, sy] = local(e);
      pointers.set(e.pointerId, { x: sx, y: sy });
      canvas.setPointerCapture(e.pointerId);
      if (pointers.size === 2) {
        const [p, q] = [...pointers.values()];
        // R5-R09: two fingers starting close together must not jump to max zoom.
        pinch = { d: Math.max(40, Math.hypot(p.x - q.x, p.y - q.y)), k: view.k };
        wasPinch = true;
        drag = null;
        return;
      }
      wasPinch = false;
      if (e.pointerType !== 'mouse') hover = pick(sx, sy);
      drag = { id: e.pointerId, sx, sy, vx: view.x, vy: view.y, moved: false };
      canvas.style.cursor = 'grabbing';
      if (e.pointerType !== 'mouse' && !raf) draw(performance.now());
    };

    const onMove = (e: PointerEvent) => {
      poke();
      const [sx, sy] = local(e);
      if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: sx, y: sy });
      if (pinch && pointers.size === 2) {
        const [p, q] = [...pointers.values()];
        zoomAt((p.x + q.x) * 0.5, (p.y + q.y) * 0.5, pinch.k * (Math.max(40, Math.hypot(p.x - q.x, p.y - q.y)) / pinch.d));
        if (!raf) draw(performance.now());
        return;
      }
      if (drag && drag.id === e.pointerId) {
        if (Math.hypot(sx - drag.sx, sy - drag.sy) > 4) drag.moved = true;
        view.atBase = false;
        camAnim = null;
        caches.labels = null;
        view.x = drag.vx + (sx - drag.sx);
        view.y = drag.vy + (sy - drag.sy);
        if (!raf) draw(performance.now());
      } else {
        const next = pick(sx, sy);
        if (next !== hover) {
          hover = next;
          // Behind the login a node opens nothing: it lights up, the hand stays (R6-W10).
          canvas.style.cursor = hover && !backdrop ? 'pointer' : 'grab';
          if (!raf) draw(performance.now());
        }
      }
    };

    /** After a pinch the finger still down pans again (R5-R09), from where it is now. */
    const rearmDrag = () => {
      if (!pinch || pointers.size !== 1) return;
      pinch = null;
      const [[id, pt]] = [...pointers.entries()];
      drag = { id, sx: pt.x, sy: pt.y, vx: view.x, vy: view.y, moved: true };
    };

    const onUp = (e: PointerEvent) => {
      poke();
      pointers.delete(e.pointerId);
      rearmDrag();
      if (pointers.size < 2) pinch = null;
      const was = drag;
      if (drag?.id === e.pointerId) drag = null;
      canvas.style.cursor = hover && !backdrop ? 'pointer' : 'grab';
      if (was && was.id === e.pointerId && !was.moved && !wasPinch && e.detail < 2) {
        const [sx, sy] = local(e);
        const hit = pick(sx, sy);
        if (hit && hit.vaultId) {
          // Defer slightly so a double-click on a node fits the view instead of navigating on the first click.
          pendingClick = setTimeout(() => {
            pendingClick = 0;
            // R5-R10: the layout may have changed in these 220 ms – open what is under the pointer now.
            const now = pick(sx, sy);
            if (now && now.vaultId) activateRef.current(now);
          }, 220);
        }
      }
      if (pointers.size === 0) wasPinch = false;
    };

    const onCancel = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
      rearmDrag();
      if (pointers.size < 2) pinch = null;
      if (drag?.id === e.pointerId) drag = null;
      canvas.style.cursor = hover && !backdrop ? 'pointer' : 'grab';
      if (pointers.size === 0) wasPinch = false;
      if (pendingClick) {
        clearTimeout(pendingClick);
        pendingClick = 0;
      }
    };

    const onLeave = () => {
      if (!hover) return;
      hover = null;
      canvas.style.cursor = drag ? 'grabbing' : 'grab';
      if (!raf) draw(performance.now());
    };

    const onDouble = () => {
      poke();
      if (pendingClick) {
        clearTimeout(pendingClick);
        pendingClick = 0;
      }
      fit();
      if (!raf) draw(performance.now());
    };

    const onWheel = (e: WheelEvent) => {
      poke();
      e.preventDefault();
      const [sx, sy] = local(e);
      // R5-R08: Firefox reports lines (deltaMode 1) or pages (2); one notch should zoom alike everywhere.
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * h : e.deltaY;
      zoomAt(sx, sy, view.k * Math.exp(-Math.max(-300, Math.min(300, dy)) * 0.0015));
      if (!raf) draw(performance.now());
    };

    // Any <html> attribute write lands here (settings toggle classes and styles often): caches and the backing store
    // are rebuilt only when the palette or the size really changed (R5-R03).
    let palKey = JSON.stringify(pal);
    const refresh = () => {
      const next = readPalette();
      const key = JSON.stringify(next);
      if (key !== palKey) {
        palKey = key;
        pal = next;
        releaseOffscreen(caches.crown?.back);
        releaseOffscreen(caches.crown?.front);
        releaseOffscreen(caches.root?.deep);
        releaseOffscreen(caches.root?.main);
        releaseOffscreen(caches.glow);
        caches.crown = null;
        caches.root = null;
        caches.glow = null;
        caches.glowKey = '';
        caches.soilKey = '';
        caches.soilGrads = [];
        caches.width.clear();
        caches.labels = null;
      }
      resize();
      syncLoop();
    };

    const ro = new ResizeObserver(() => {
      resize();
      if (view.atBase && !camAnim) applyTargetView(zoomedRef.current);
      draw(performance.now());
    });
    ro.observe(canvas);
    // The login card can grow (an error, a second step): labels keep clear of it at once, even in a still frame.
    const avoidEl = avoidBehind ? canvas.parentElement?.querySelector(avoidBehind) : null;
    if (avoidEl) ro.observe(avoidEl);
    // R5-R04: a move to a screen with another pixel ratio, also while no frame runs (Classic, paused, low perf).
    let dprMq: MediaQueryList | null = null;
    const onDpr = () => {
      dprMq?.removeEventListener('change', onDpr);
      resize();
      draw(performance.now());
      armDpr();
    };
    const armDpr = () => {
      if (typeof matchMedia !== 'function') return;
      dprMq = matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
      dprMq.addEventListener('change', onDpr);
    };
    armDpr();
    const mo = new MutationObserver(refresh);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: THEME_ATTRS });
    const mqMotion = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
    const mqScheme = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;
    mqMotion?.addEventListener('change', refresh);
    mqScheme?.addEventListener('change', refresh);
    const onVisibility = () => syncLoop();
    document.addEventListener('visibilitychange', onVisibility);

    resize();
    if (view.fitted !== fitKey) {
      const tt0 = trans?.tree;
      if (tt0 && view.fitted && view.atBase) {
        // The tree grows or withdraws: the camera follows calmly instead of jumping in the first frame (2.34).
        const target = calcTargetView(zoomedRef.current);
        view.minK = target.minK;
        view.fitted = fitKey;
        camAnim = { fromX: view.x, fromY: view.y, fromK: view.k, toX: target.x, toY: target.y, toK: target.k, t0: trans!.t0 + tt0.morphWin[0], dur: Math.max(600, tt0.hasGrow ? 1400 : tt0.morphWin[1]), calm: true };
      } else {
        view.atBase = true;
        applyTargetView(zoomedRef.current);
      }
    }
    syncLoop();

    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onCancel);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('pointerleave', onLeave);
    canvas.addEventListener('dblclick', onDouble);

    return () => {
      // A change during a glide starts the next one from where the nodes are now, not from their old targets.
      if (trans && shownRef.current) for (let i = 0; i < nodeCount; i++) if (!trans.born[i]) shownRef.current.nodes.set(layout.nodes[i].key, [curX[i], curY[i]]);
      if (pendingClick) clearTimeout(pendingClick);
      cancelAnimationFrame(raf);
      syncLoopRef.current = null;
      goToRef.current = null;
      ro.disconnect();
      mo.disconnect();
      mqMotion?.removeEventListener('change', refresh);
      mqScheme?.removeEventListener('change', refresh);
      dprMq?.removeEventListener('change', onDpr);
      document.removeEventListener('visibilitychange', onVisibility);
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onCancel);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('pointerleave', onLeave);
      canvas.removeEventListener('dblclick', onDouble);
    };
  }, [layout, mode, lowPerf, hideBehind, avoidBehind, backdrop]);

  return <canvas ref={ref} className={`galaxy-canvas${backdrop ? ' is-backdrop' : ''}`} data-theme-graph={mode} aria-hidden="true" />;
}
