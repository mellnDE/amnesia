/**
 * The AI animations of the themes Natur and Classic (2.34; preview vorschau-animationen.html, approved by the user).
 * Space keeps its galaxy (status-galaxy.ts) unchanged. Natur light is "honey" (bees, honeycombs), Natur dark "leaf"
 * (leaves, fireflies), Classic "classic" (lines and dots, no particles). Pure drawing functions on a 2D context; the
 * colour of the figure is the accent the caller reads.
 */
import { useSyncExternalStore } from 'react';
import { motionMs } from '../../lib/presence';
import type { StatusMode } from './status-galaxy';

export type AiAnim = 'space' | 'honey' | 'leaf' | 'classic' | 'aero';
export type StatusFigureMode = StatusMode | 'approval' | 'image';

/** Document attributes that affect theme animations, colours or reduced-motion state. */
export const THEME_ATTRS = ['style', 'class', 'data-color-scheme', 'data-theme', 'data-ai-anim', 'data-perf'];

/** The style in use (`data-ai-anim` on <html>, set by applySettings). */
export function aiAnim(): AiAnim {
  const v = typeof document === 'undefined' ? '' : document.documentElement.dataset.aiAnim;
  return v === 'honey' || v === 'leaf' || v === 'classic' || v === 'aero' ? v : 'space';
}

/** Whether the active theme uses the dark colour scheme. */
export function isDarkColorScheme(): boolean {
  return typeof document === 'undefined' || document.documentElement.dataset.colorScheme !== 'light';
}

/** Whether theme animations should hold still (reduced motion, or low-performance mode for non-Space themes). */
export function isThemeMotionStill(style: AiAnim): boolean {
  if (!motionMs(1)) return true;
  if (style !== 'space' && typeof document !== 'undefined' && document.documentElement.dataset.perf === '1') return true;
  return false;
}

/** Subscribes to theme, colour, motion-preference, performance-mode and visibility changes until disposed. */
export function observeAiTheme(onChange: () => void): () => void {
  if (typeof document === 'undefined') return () => {};
  const mo = new MutationObserver(onChange);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: THEME_ATTRS });
  const mq = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
  mq?.addEventListener('change', onChange);
  document.addEventListener('visibilitychange', onChange);
  return () => {
    mo.disconnect();
    mq?.removeEventListener('change', onChange);
    document.removeEventListener('visibilitychange', onChange);
  };
}

/*
 * One shared theme observer (R5-R18/R19): every tool row, status figure and the live circle used to run its own
 * MutationObserver and read getComputedStyle each frame. Now one observer bumps `themeVersion`, and the colours
 * are read once per version.
 */
const themeListeners = new Set<() => void>();
let stopShared: (() => void) | null = null;
let version = 0;
const varCache = new Map<string, string>();
const bump = () => {
  version++;
  varCache.clear();
  for (const l of [...themeListeners]) l();
};
const ensureShared = () => {
  if (!stopShared && typeof document !== 'undefined') stopShared = observeAiTheme(bump);
};

/** Subscribes to the shared theme observer (started on first use, stopped with the last listener gone). */
export function subscribeAiTheme(onChange: () => void): () => void {
  themeListeners.add(onChange);
  ensureShared();
  return () => {
    themeListeners.delete(onChange);
    if (!themeListeners.size && stopShared) {
      stopShared();
      stopShared = null;
      varCache.clear();
    }
  };
}

/** Grows with every theme, colour, motion or visibility change seen by the shared observer. */
export const themeVersion = () => version;

/**
 * A custom property of <html> (e.g. `--accent`), cached until the next theme change while anyone listens; without
 * a listener it is read directly (nothing would clear the cache).
 */
export function rootVar(name: string, fallback: string): string {
  if (typeof document === 'undefined') return fallback;
  if (stopShared) {
    const hit = varCache.get(name);
    if (hit !== undefined) return hit || fallback;
  }
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  if (stopShared) varCache.set(name, v);
  return v || fallback;
}

/**
 * An element's computed `color`, re-read after a theme change and at least every 500 ms (the colour can also follow a
 * class further down, e.g. `.ai-thinking.is-plain`, which the <html> observer does not see).
 */
export function cachedColor(el: Element, memo: { v: number; color: string; at?: number }): string {
  const now = performance.now();
  if (memo.v !== version || !stopShared || !memo.color || now - (memo.at ?? 0) > 500) {
    memo.color = getComputedStyle(el).color;
    memo.v = version;
    memo.at = now;
  }
  return memo.color;
}

/** Reactive current AI animation style from `data-ai-anim` (one shared observer for all users). */
export function useAiAnim(): AiAnim {
  return useSyncExternalStore(subscribeAiTheme, aiAnim, () => 'space');
}

/**
 * Mounts a fixed square canvas (`size` CSS px) with DPR scaling, reactive theme/perf observation,
 * `document.hidden` pause and automatic static drawing when `shouldAnimate()` is false.
 */
export function mountFigureCanvas(
  canvas: HTMLCanvasElement,
  size: number,
  shouldAnimate: () => boolean,
  draw: (ctx: CanvasRenderingContext2D, t: number) => void,
  minFrameMs = 0,
): () => void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return () => {};
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  canvas.width = size * dpr;
  canvas.height = size * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  let raf = 0;
  let lastPaint = -Infinity;
  const paint = (t: number) => {
    lastPaint = t;
    ctx.clearRect(0, 0, size, size);
    draw(ctx, t);
  };
  const sync = () => {
    if (raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
    if (document.hidden) return;
    if (!shouldAnimate()) {
      paint(1200);
      return;
    }
    lastPaint = -Infinity;
    const loop = (t: number) => {
      raf = 0;
      if (document.hidden) return;
      if (minFrameMs <= 0 || t - lastPaint >= minFrameMs) paint(t);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
  };
  const stopObserve = subscribeAiTheme(sync); // shared observer, not one per tool row (R5-R19)
  sync();
  return () => {
    stopObserve();
    if (raf) cancelAnimationFrame(raf);
  };
}

type Ctx = CanvasRenderingContext2D;
type Rgb = [number, number, number];
const TAU = Math.PI * 2;
const FIREFLY = '#fde68a';
const rgbCache = new Map<string, Rgb>();
let probeCtx: Ctx | null | undefined;

function parseRgb(color: string): Rgb {
  const key = color.trim();
  const cached = rgbCache.get(key);
  if (cached) return cached;
  let out: Rgb | null = null;
  const hex6 = /^#?([0-9a-f]{6})$/i.exec(key);
  if (hex6) {
    const n = parseInt(hex6[1], 16);
    out = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  } else {
    const hex3 = /^#([0-9a-f]{3})$/i.exec(key);
    if (hex3) {
      const [r, g, b] = hex3[1].split('').map((c) => parseInt(c + c, 16));
      out = [r, g, b];
    } else {
      const rgb = /^rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)/i.exec(key);
      if (rgb) out = [Math.round(Number(rgb[1])), Math.round(Number(rgb[2])), Math.round(Number(rgb[3]))];
    }
  }
  if (!out && typeof document !== 'undefined') {
    if (probeCtx === undefined) probeCtx = document.createElement('canvas').getContext('2d');
    if (probeCtx) {
      probeCtx.fillStyle = '#000000';
      probeCtx.fillStyle = key;
      const norm = String(probeCtx.fillStyle);
      const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(norm);
      if (m) out = [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
    }
  }
  const res: Rgb = out ?? [128, 128, 128];
  if (rgbCache.size > 256) rgbCache.clear();
  rgbCache.set(key, res);
  return res;
}

/** A colour (#rrggbb or rgb(…) as getComputedStyle gives it) with an alpha. */
export function rgba(color: string, a: number): string {
  const [r, g, b] = parseRgb(color);
  return `rgba(${r},${g},${b},${a})`;
}

function mixColor(c1: string, c2: string, t: number): string {
  const [r1, g1, b1] = parseRgb(c1);
  const [r2, g2, b2] = parseRgb(c2);
  const mix = (a: number, b: number) => Math.round(a + (b - a) * t);
  return `rgb(${mix(r1, r2)},${mix(g1, g2)},${mix(b1, b2)})`;
}

/** 2.35 Aero: a small glass bubble (tinted body, rim, highlight); with `fillCard` an opaque glass bead (slider thumb). */
function glassBubble(x: Ctx, cx: number, cy: number, r: number, color: string, a: number, fillCard?: string) {
  if (a <= 0.01 || r <= 0) return;
  x.save();
  x.globalAlpha *= Math.min(1, a);
  x.beginPath();
  x.arc(cx, cy, r, 0, TAU);
  if (fillCard) {
    const g = x.createRadialGradient(cx - r * 0.35, cy - r * 0.4, r * 0.1, cx, cy, r);
    g.addColorStop(0, '#ffffff');
    g.addColorStop(0.45, mixColor(color, '#ffffff', 0.45));
    g.addColorStop(1, color);
    x.fillStyle = g;
    x.fill();
    x.strokeStyle = fillCard;
    x.lineWidth = 1.5;
    x.stroke();
  } else {
    x.fillStyle = rgba(color, 0.28);
    x.fill();
    x.strokeStyle = rgba(color, 0.9);
    x.lineWidth = Math.max(0.8, r * 0.18);
    x.stroke();
    x.fillStyle = 'rgba(255,255,255,0.85)';
    x.beginPath();
    x.arc(cx - r * 0.35, cy - r * 0.38, Math.max(0.6, r * 0.28), 0, TAU);
    x.fill();
  }
  x.restore();
}

function sameColor(a: string, b: string): boolean {
  const [r1, g1, b1] = parseRgb(a);
  const [r2, g2, b2] = parseRgb(b);
  return Math.abs(r1 - r2) <= 2 && Math.abs(g1 - g2) <= 2 && Math.abs(b1 - b2) <= 2;
}

let honeyMemoKey = '';
let honeyMemoVal: ReturnType<typeof computeHoneyPal> | null = null;
function computeHoneyPal(color: string, dark: boolean) {
  if (sameColor(color, '#fcc419') || (dark && sameColor(color, '#f5b301'))) {
    if (dark) {
      return {
        main: '#fcc419',
        top: '#ffd43b',
        light: '#ffe066',
        deep: '#d98a00',
        mid: '#e5a300',
        cellFill: '#2c2316',
        liveCellFill: '#282013',
        cellStroke: '#6b5328',
        statusStroke: '#8c6b2d',
        deepStroke: '#b58316',
        pillOff: '#352a19',
        mutedFill: '#3b301e',
      };
    }
    return {
      main: '#fcc419',
      top: '#ffd43b',
      light: '#ffe066',
      deep: '#f59f00',
      mid: '#f5b700',
      cellFill: '#fff7e0',
      liveCellFill: '#fff4d0',
      cellStroke: '#e7c46a',
      statusStroke: '#e0b040',
      deepStroke: '#d99a00',
      pillOff: '#fff2c6',
      mutedFill: '#f1e3b5',
    };
  }
  if (dark) {
    return {
      main: color,
      top: mixColor(color, '#ffffff', 0.18),
      light: mixColor(color, '#ffffff', 0.32),
      deep: mixColor(color, '#000000', 0.22),
      mid: mixColor(color, '#000000', 0.1),
      cellFill: mixColor(color, '#18140d', 0.82),
      liveCellFill: mixColor(color, '#18140d', 0.85),
      cellStroke: mixColor(color, '#5c4b2e', 0.55),
      statusStroke: mixColor(color, '#735e38', 0.5),
      deepStroke: mixColor(color, '#000000', 0.2),
      pillOff: mixColor(color, '#18140d', 0.72),
      mutedFill: mixColor(color, '#2b2316', 0.72),
    };
  }
  return {
    main: color,
    top: mixColor(color, '#ffffff', 0.18),
    light: mixColor(color, '#ffffff', 0.35),
    deep: mixColor(color, '#000000', 0.22),
    mid: mixColor(color, '#000000', 0.1),
    cellFill: mixColor(color, '#ffffff', 0.88),
    liveCellFill: mixColor(color, '#ffffff', 0.85),
    cellStroke: mixColor(color, '#8a7a5a', 0.45),
    statusStroke: mixColor(color, '#8a7a5a', 0.4),
    deepStroke: mixColor(color, '#000000', 0.32),
    pillOff: mixColor(color, '#ffffff', 0.82),
    mutedFill: mixColor(color, '#d8d2c2', 0.65),
  };
}
/** Uses the exact approved preview hexes for the default accent and tints smoothly when a custom accent is active. */
function honeyPal(color: string, dark = false) {
  const key = `${color}|${dark ? 1 : 0}`;
  if (honeyMemoKey !== key || !honeyMemoVal) {
    honeyMemoKey = key;
    honeyMemoVal = computeHoneyPal(color, dark);
  }
  return honeyMemoVal;
}

let leafMemoKey = '';
let leafMemoVal: ReturnType<typeof computeLeafPal> | null = null;
function computeLeafPal(color: string, dark: boolean) {
  if (!dark) {
    const isDef = sameColor(color, '#2f9e44') || sameColor(color, '#157236') || sameColor(color, '#166534') || sameColor(color, '#4ade80');
    return isDef
      ? {
          main: '#2f9e44',
          dark: '#1a7f3c',
          light: '#51b964',
          dot: '#166534',
          lime: '#65a30d',
          glow: '#84cc16',
          off: '#cde0cb',
          firefly: '#d97706',
          flower: '#db2777',
          flowerCore: '#b45309',
          flowerPalette: ['#db2777', '#d97706', '#7c3aed', '#ea580c'],
        }
      : {
          main: color,
          dark: mixColor(color, '#000000', 0.25),
          light: mixColor(color, '#ffffff', 0.25),
          dot: mixColor(color, '#000000', 0.35),
          lime: mixColor(color, '#ffffff', 0.3),
          glow: mixColor(color, '#ffffff', 0.45),
          off: mixColor(color, '#e5eee3', 0.72),
          firefly: '#d97706',
          flower: '#db2777',
          flowerCore: '#b45309',
          flowerPalette: ['#db2777', '#d97706', '#7c3aed', '#ea580c'],
        };
  }
  if (sameColor(color, '#4ade80'))
    return {
      main: '#4ade80',
      dark: '#22c55e',
      light: '#86efac',
      dot: '#bbf7d0',
      lime: '#a3e635',
      glow: '#d9f99d',
      off: '#3f5a45',
      firefly: '#fde68a',
      flower: '#fef3c7',
      flowerCore: '#facc15',
      flowerPalette: ['#f9a8d4', '#fde68a', '#c4b5fd', '#fdba74'],
    };
  return {
    main: color,
    dark: mixColor(color, '#000000', 0.28),
    light: mixColor(color, '#ffffff', 0.35),
    dot: mixColor(color, '#ffffff', 0.6),
    lime: mixColor(color, '#ffffff', 0.4),
    glow: mixColor(color, '#ffffff', 0.55),
    off: mixColor(color, '#1f2922', 0.65),
    firefly: '#fde68a',
    flower: '#fef3c7',
    flowerCore: '#facc15',
    flowerPalette: ['#f9a8d4', '#fde68a', '#c4b5fd', '#fdba74'],
  };
}
function leafPal(color: string, dark = true) {
  const key = `${color}|${dark ? 1 : 0}`;
  if (leafMemoKey !== key || !leafMemoVal) {
    leafMemoKey = key;
    leafMemoVal = computeLeafPal(color, dark);
  }
  return leafMemoVal;
}

function rand(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}
export function hexPath(x: Ctx, cx: number, cy: number, r: number, rot = Math.PI / 6) {
  x.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = rot + (i * Math.PI) / 3;
    if (i) x.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
    else x.moveTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
  }
  x.closePath();
}
/** A bee, `t` in ms (wings beat). */
export function bee(x: Ctx, cx: number, cy: number, s: number, ang: number, t: number, dark = false) {
  x.save();
  x.translate(cx, cy);
  x.rotate(ang);
  const flap = Math.sin(t * 0.06) * 0.5 + 0.5;
  x.fillStyle = dark ? 'rgba(255,248,225,0.62)' : 'rgba(255,255,255,0.75)';
  x.strokeStyle = dark ? 'rgba(252,196,25,0.35)' : 'rgba(60,40,10,0.35)';
  x.lineWidth = 0.5;
  for (const sgn of [-1, 1]) {
    x.beginPath();
    x.ellipse(-s * 0.1, sgn * s * (0.45 + flap * 0.15), s * 0.42, s * (0.22 + flap * 0.1), sgn * 0.5, 0, TAU);
    x.fill();
    x.stroke();
  }
  x.fillStyle = '#f5b700';
  x.beginPath();
  x.ellipse(0, 0, s * 0.62, s * 0.38, 0, 0, TAU);
  x.fill();
  x.fillStyle = '#2b2111';
  for (const bx of [-0.2, 0.12]) x.fillRect(s * bx, -s * 0.36, s * 0.13, s * 0.72);
  x.beginPath();
  x.arc(s * 0.6, 0, s * 0.2, 0, TAU);
  x.fill();
  x.restore();
}
export function leaf(x: Ctx, cx: number, cy: number, s: number, ang: number, col: string, a = 1) {
  x.save();
  x.translate(cx, cy);
  x.rotate(ang);
  x.globalAlpha *= a;
  x.fillStyle = col;
  x.beginPath();
  x.moveTo(0, 0);
  x.quadraticCurveTo(s * 0.5, -s * 0.45, s, 0);
  x.quadraticCurveTo(s * 0.5, s * 0.45, 0, 0);
  x.fill();
  x.strokeStyle = 'rgba(0,0,0,0.25)';
  x.lineWidth = 0.6;
  x.beginPath();
  x.moveTo(s * 0.05, 0);
  x.lineTo(s * 0.85, 0);
  x.stroke();
  x.restore();
}
function flower(x: Ctx, cx: number, cy: number, r: number, rot: number, petal: string, core: string) {
  if (r < 0.5) return;
  x.fillStyle = petal;
  for (let i = 0; i < 5; i++) {
    const a = rot + (i * TAU) / 5;
    x.beginPath();
    x.ellipse(cx + Math.cos(a) * r * 0.7, cy + Math.sin(a) * r * 0.7, r * 0.55, r * 0.35, a, 0, TAU);
    x.fill();
  }
  x.fillStyle = core;
  x.beginPath();
  x.arc(cx, cy, r * 0.38, 0, TAU);
  x.fill();
}
/** Concentric glow sprite without shadowBlur (fast across Canvas 2D software & GPU paths). */
function firefly(x: Ctx, cx: number, cy: number, r: number, a: number, color = FIREFLY) {
  const prevA = x.globalAlpha;
  x.fillStyle = color;
  x.globalAlpha = prevA * a * 0.16;
  x.beginPath();
  x.arc(cx, cy, r * 3.4, 0, TAU);
  x.fill();
  x.globalAlpha = prevA * a * 0.36;
  x.beginPath();
  x.arc(cx, cy, r * 1.9, 0, TAU);
  x.fill();
  x.globalAlpha = prevA * a;
  x.beginPath();
  x.arc(cx, cy, r, 0, TAU);
  x.fill();
  x.globalAlpha = prevA;
}

/** Shared continuous growing vine stem with smooth tip fade for drawTool & status tool mode. */
function drawGrowingVine(x: Ctx, t: number, yStart: number, yEnd: number, amp: number, leafSize: number, stemColor: string, leafColor: string) {
  const g = (t * 0.0008) % 1;
  const fade = g > 0.86 ? Math.max(0, (1 - g) / 0.14) : 1;
  const prevA = x.globalAlpha;
  x.globalAlpha = prevA * fade;
  x.strokeStyle = stemColor;
  x.lineWidth = 1.5;
  x.lineCap = 'round';
  x.beginPath();
  const steps = 16;
  const maxK = Math.max(0.01, g);
  for (let i = 0; i <= steps; i++) {
    const k = (i / steps) * maxK;
    const yy = yStart - k * (yStart - yEnd);
    const xx = Math.sin(k * 7) * amp;
    if (i) x.lineTo(xx, yy);
    else x.moveTo(xx, yy);
  }
  x.stroke();
  const tipY = yStart - maxK * (yStart - yEnd);
  const tipX = Math.sin(maxK * 7) * amp;
  leaf(x, tipX, tipY, leafSize * Math.min(1, maxK * 5), -1.2, leafColor);
  x.globalAlpha = prevA;
}
const cell = (x: Ctx, cx: number, cy: number, r: number, fill: string, stroke = '#e0b040', lineWidth = 1) => {
  hexPath(x, cx, cy, r);
  x.fillStyle = fill;
  x.fill();
  x.strokeStyle = stroke;
  x.lineWidth = lineWidth;
  x.stroke();
};

/**
 * The small status figure of a phase (StatusGalaxy, 26 px) for honey/leaf/classic. Drawn in a 34-unit box around
 * the centre (scaled to the canvas); `t` in ms, `color` the accent, `muted` for classic's track.
 */
export function drawStatusFigure(x: Ctx, style: AiAnim, mode: StatusFigureMode, size: number, t: number, color: string, muted: string, dark = isDarkColorScheme()) {
  if (style === 'space') return;
  x.save();
  x.translate(size / 2, size / 2);
  x.scale(size / 34, size / 34);
  const m = mode === 'listen' || mode === 'speak' || mode === 'muted' ? 'wait' : mode;
  if (style === 'honey') {
    const H = honeyPal(color, dark);
    if (m === 'wait') {
      cell(x, 0, 4, 6, H.cellFill, H.statusStroke);
      bee(x, Math.sin(t * 0.002) * 5, -6 + Math.sin(t * 0.006) * 1.5, 4.2, Math.cos(t * 0.002) > 0 ? 0 : Math.PI, t, dark);
    } else if (m === 'think') {
      const f = (t * 0.00035) % 1;
      cell(x, 0, 0, 7.5, H.cellFill, H.statusStroke);
      x.save();
      hexPath(x, 0, 0, 6.5);
      x.clip();
      x.fillStyle = H.main;
      x.fillRect(-8, 7 - 14 * f, 16, 16);
      x.restore();
      const a = t * 0.004;
      bee(x, Math.cos(a) * 11, Math.sin(a) * 9, 4.2, a + Math.PI / 2, t, dark);
    } else if (m === 'search') {
      const p = (t * 0.0007) % 1;
      const bx = Math.sin(p * TAU) * 10;
      for (let i = 0; i < 3; i++) cell(x, (i - 1) * 9, 6, 4.2, Math.round((bx + 9) / 9) === i ? rgba(H.main, 0.7) : H.cellFill, H.statusStroke);
      bee(x, bx, -4 + Math.sin(p * 18.85) * 3, 4, Math.cos(p * TAU) > 0 ? 0 : Math.PI, t, dark);
    } else if (m === 'read') {
      cell(x, 0, 2, 9, H.cellFill, H.statusStroke);
      x.strokeStyle = H.deepStroke;
      x.lineWidth = 1;
      for (let i = 0; i < 3; i++) {
        const len = 9 * Math.min(1, Math.max(0, ((t * 0.0012) % 4) - i));
        x.beginPath();
        x.moveTo(-4.5, -2 + i * 3);
        x.lineTo(-4.5 + len, -2 + i * 3);
        x.stroke();
      }
      bee(x, 9, -9, 3.6, 0.4, t, dark);
    } else if (m === 'tool') {
      const p = 0.5 + 0.5 * Math.sin(t * 0.005);
      hexPath(x, 0, 0, 8 + p * 2);
      x.strokeStyle = rgba(H.deep, 0.3 + p * 0.7);
      x.lineWidth = 1.4;
      x.stroke();
      cell(x, 0, 0, 5, H.main, H.deepStroke);
      const a = t * 0.003;
      bee(x, Math.cos(a) * 12, Math.sin(a) * 10, 3.6, a + Math.PI / 2, t, dark);
    } else if (m === 'approval') {
      const p = 0.5 + 0.5 * Math.sin(t * 0.003);
      cell(x, 0, 3, 7, rgba(H.main, 0.2 + p * 0.6), H.statusStroke);
      bee(x, 0, -9, 4, 0, t * 0.3, dark);
    } else if (m === 'image') {
      const cols = ['#ffd43b', '#ff922b', '#69db7c', '#74c0fc', '#f783ac', '#fcc419', '#b197fc'];
      const k = Math.floor(t * 0.003) % 8;
      const pos: [number, number][] = [[0, 0], [8.7, 0], [-8.7, 0], [4.35, 7.5], [-4.35, 7.5], [4.35, -7.5], [-4.35, -7.5]];
      pos.forEach(([hx, hy], i) => cell(x, hx, hy, 4.6, i < k ? cols[i] : H.cellFill, H.statusStroke));
    } else {
      // run: the cells fill one after another
      const k = Math.floor(t * 0.004) % 6;
      [[-6, -5], [6, -5], [-6, 5.4], [6, 5.4], [0, 0]].forEach(([hx, hy], i) => cell(x, hx, hy, 5.6, i < k ? H.main : H.cellFill, H.statusStroke));
    }
  } else if (style === 'leaf') {
    const L = leafPal(color, dark);
    if (m === 'wait') leaf(x, -6, 5, 13, -0.7 + Math.sin(t * 0.002) * 0.25, L.main);
    else if (m === 'think') {
      for (let i = 0; i < 3; i++) leaf(x, 0, 0, 10, t * 0.0025 + (i * TAU) / 3, i % 2 ? L.dark : L.main);
      firefly(x, 0, 0, 1.6, 0.5 + 0.5 * Math.sin(t * 0.004), L.firefly);
    } else if (m === 'search') {
      const a = t * 0.003;
      x.strokeStyle = rgba(L.firefly, 0.32);
      x.lineWidth = 1;
      x.beginPath();
      x.arc(0, 0, 10, 0, TAU);
      x.stroke();
      firefly(x, Math.cos(a) * 10, Math.sin(a) * 10, 1.4, 1, L.firefly);
      firefly(x, Math.cos(a - 0.3) * 10, Math.sin(a - 0.3) * 10, 1.2, 0.4, L.firefly);
      leaf(x, -3, 4, 7, -0.8, L.dark, 0.7);
    } else if (m === 'read') {
      const p = (Math.sin(t * 0.002) + 1) / 2;
      x.save();
      x.scale(0.4 + 0.6 * p, 1);
      leaf(x, -9, 0, 18, 0, L.main);
      x.strokeStyle = 'rgba(0,0,0,0.3)';
      x.lineWidth = 0.6;
      for (let i = 1; i < 4; i++) {
        x.beginPath();
        x.moveTo(-7 + i * 4, 0);
        x.lineTo(-5 + i * 4, -3);
        x.moveTo(-7 + i * 4, 0);
        x.lineTo(-5 + i * 4, 3);
        x.stroke();
      }
      x.restore();
    } else if (m === 'tool') {
      drawGrowingVine(x, t, 8.5, -7.5, 2.8, 5.5, L.main, L.light);
    } else if (m === 'approval') {
      const sway = Math.sin(t * 0.002) * 0.08;
      leaf(x, -1, 5, 8.5, -1.05 - sway, L.dark);
      leaf(x, 1, 5, 8.5, -Math.PI + 1.05 + sway, L.main);
      firefly(x, 0, 0.5, 1.1, 0.4 + 0.45 * (0.5 + 0.5 * Math.sin(t * 0.0025)), L.firefly);
    } else if (m === 'image') {
      const p = (Math.sin(t * 0.0015) + 1) / 2;
      x.strokeStyle = L.dark;
      x.lineWidth = 1.2;
      x.beginPath();
      x.moveTo(0, 12);
      x.lineTo(0, 2);
      x.stroke();
      flower(x, 0, -2, 4 + p * 5, t * 0.0005, L.flowerPalette[Math.floor(t * 0.0008) % 4], L.flowerCore);
    } else {
      // run: seeds sprout one after another
      for (let i = 0; i < 3; i++) {
        const p = Math.min(1, Math.max(0, ((t * 0.0012) % 4) - i));
        const bx = (i - 1) * 9;
        x.fillStyle = '#a16207';
        x.beginPath();
        x.ellipse(bx, 8, 2, 1.3, 0, 0, TAU);
        x.fill();
        if (p > 0) {
          x.strokeStyle = L.main;
          x.lineWidth = 1.2;
          x.beginPath();
          x.moveTo(bx, 7);
          x.lineTo(bx, 7 - p * 9);
          x.stroke();
          leaf(x, bx, 7 - p * 9, 5 * p, -0.6, L.main);
          leaf(x, bx, 7 - p * 9, 4 * p, -2.5, L.dark);
        }
      }
    }
  } else if (style === 'aero' && (m === 'wait' || m === 'think')) {
    // Three bubbles bobbing up and down (thinking: a little faster and closer together).
    const fast = m === 'think' ? 0.006 : 0.004;
    [
      [-6, 3, 4.2],
      [1, -4, 3.4],
      [6, 4, 2.8],
    ].forEach(([bx, by, r], i) => glassBubble(x, bx, by - Math.max(0, Math.sin(t * fast - i * 0.9)) * 3, r, color, 1));
  } else {
    x.lineCap = 'round';
    if (m === 'wait')
      for (let i = 0; i < 3; i++) {
        const p = Math.max(0, Math.sin(t * 0.006 - i * 0.7));
        x.fillStyle = rgba(color, 0.3 + p * 0.7);
        x.beginPath();
        x.arc((i - 1) * 6, -p * 2, 1.8, 0, TAU);
        x.fill();
      }
    else if (m === 'think') {
      x.strokeStyle = muted;
      x.lineWidth = 2;
      x.beginPath();
      x.arc(0, 0, 8, 0, TAU);
      x.stroke();
      const a = t * 0.005;
      x.strokeStyle = color;
      x.beginPath();
      x.arc(0, 0, 8, a, a + 1.3);
      x.stroke();
    } else if (m === 'search') {
      const p = Math.sin(t * 0.003) * 6;
      x.strokeStyle = color;
      x.lineWidth = 1.6;
      x.beginPath();
      x.arc(p - 1, -1, 4.5, 0, TAU);
      x.stroke();
      x.beginPath();
      x.moveTo(p + 2.3, 2.3);
      x.lineTo(p + 5.5, 5.5);
      x.stroke();
    } else if (m === 'read') {
      x.strokeStyle = muted;
      x.lineWidth = 1.6;
      for (let i = 0; i < 3; i++) {
        x.beginPath();
        x.moveTo(-8, -5 + i * 5);
        x.lineTo(8, -5 + i * 5);
        x.stroke();
      }
      const k = (t * 0.0015) % 3;
      const row = Math.floor(k);
      const len = (k - row) * 16;
      x.strokeStyle = color;
      for (let i = 0; i <= row; i++) {
        x.beginPath();
        x.moveTo(-8, -5 + i * 5);
        x.lineTo(-8 + (i < row ? 16 : len), -5 + i * 5);
        x.stroke();
      }
    } else if (m === 'tool') {
      x.strokeStyle = color;
      x.lineWidth = 1.6;
      x.rotate(t * 0.004);
      x.strokeRect(-5, -5, 10, 10);
    } else if (m === 'approval') {
      const p = 0.5 + 0.5 * Math.sin(t * 0.003);
      x.fillStyle = rgba(color, 0.3 + p * 0.7);
      x.beginPath();
      x.arc(0, 0, 3, 0, TAU);
      x.fill();
      x.strokeStyle = rgba(color, 0.3);
      x.lineWidth = 1;
      x.beginPath();
      x.arc(0, 0, 8, 0, TAU);
      x.stroke();
    } else if (m === 'image') {
      for (let i = 0; i < 9; i++) {
        const gx = (i % 3) * 6 - 6;
        const gy = Math.floor(i / 3) * 6 - 6;
        const on2 = ((t * 0.003) % 12) > i;
        x.fillStyle = on2 ? color : muted;
        x.fillRect(gx - 2.2, gy - 2.2, 4.4, 4.4);
      }
    } else {
      x.strokeStyle = muted;
      x.lineWidth = 2.5;
      x.beginPath();
      x.moveTo(-10, 0);
      x.lineTo(10, 0);
      x.stroke();
      const p = ((t * 0.0012) % 1.4) - 0.2;
      x.strokeStyle = color;
      x.beginPath();
      x.moveTo(-10 + Math.max(0, p) * 20, 0);
      x.lineTo(-10 + Math.min(1, p + 0.35) * 20, 0);
      x.stroke();
    }
  }
  x.restore();
}

/** The 16×16 icon on the "Nachdenken · …" pill for honey/leaf/classic (Space keeps Lucide Brain). */
export function drawPillIcon(x: Ctx, style: AiAnim, on: boolean, color: string, t: number, muted = '#888', size = 16, dark = isDarkColorScheme()) {
  if (style === 'space') return;
  x.save();
  x.translate(size / 2, size / 2);
  x.scale(size / 16, size / 16);
  if (style === 'honey') {
    const H = honeyPal(color, dark);
    hexPath(x, 0, 0, 6);
    x.fillStyle = on ? H.main : H.pillOff;
    x.fill();
    x.strokeStyle = H.deepStroke;
    x.lineWidth = 1;
    x.stroke();
  } else if (style === 'leaf') {
    const L = leafPal(color, dark);
    leaf(x, -5, 3, 11, -0.6 + (on ? Math.sin(t * 0.003) * 0.15 : 0), on ? L.main : L.off);
  } else if (style === 'aero') {
    glassBubble(x, 0, 0, 6, on ? color : muted, on ? 1 : 0.7);
  } else {
    x.strokeStyle = on ? color : muted;
    x.lineWidth = 1.5;
    x.beginPath();
    x.arc(0, 0, 5, 0, TAU);
    x.stroke();
    if (on) {
      x.fillStyle = color;
      x.beginPath();
      x.arc(0, 0, 2, 0, TAU);
      x.fill();
    }
  }
  x.restore();
}

/** The 18×18 running tool pulse in the timeline for honey/leaf/classic (Space keeps its dot + Lucide icon). */
export function drawTool(x: Ctx, style: AiAnim, color: string, t: number, muted = '#888', size = 18, dark = isDarkColorScheme()) {
  if (style === 'space') return;
  x.save();
  x.translate(size / 2, size / 2);
  x.scale(size / 18, size / 18);
  const p = 0.5 + 0.5 * Math.sin(t * 0.005);
  if (style === 'honey') {
    const H = honeyPal(color, dark);
    hexPath(x, 0, 0, 6 + p * 1.5);
    x.strokeStyle = rgba(H.deep, 0.4 + p * 0.6);
    x.lineWidth = 1.5;
    x.stroke();
    hexPath(x, 0, 0, 3.6);
    x.fillStyle = H.main;
    x.fill();
  } else if (style === 'leaf') {
    const L = leafPal(color, dark);
    drawGrowingVine(x, t, 6.5, -5.5, 2.4, 4.8, L.main, L.light);
  } else if (style === 'aero') {
    // Two bubbles rising and fading in turn.
    for (let i = 0; i < 2; i++) {
      const prog = (t * 0.0009 + i * 0.5) % 1;
      glassBubble(x, Math.sin(t * 0.004 + i * 3) * 2, 6 - prog * 12, 2.5 + (1 - prog) * 2.5, color, 1 - prog * 0.8);
    }
  } else {
    const a = t * 0.006;
    x.strokeStyle = muted;
    x.lineWidth = 1.5;
    x.beginPath();
    x.arc(0, 0, 6, 0, TAU);
    x.stroke();
    x.strokeStyle = color;
    x.beginPath();
    x.arc(0, 0, 6, a, a + 1.6);
    x.stroke();
  }
  x.restore();
}

/** Smooth dt-accumulated state for drawLiveFigure so speed switches never jump phase (R7-L02). */
export interface LiveFigureState {
  lastAt: number;
  angle: number;
  amp: number;
}

const liveGradCache = new WeakMap<Ctx, { honeyKey: string; honey: CanvasGradient | null; leafKey: string; leaf: CanvasGradient | null }>();
function cachedGrads(x: Ctx) {
  let c = liveGradCache.get(x);
  if (!c) {
    c = { honeyKey: '', honey: null, leafKey: '', leaf: null };
    liveGradCache.set(x, c);
  }
  return c;
}

/** The circle of the live mode (`voice` 0…1) for honey/leaf/classic in a w×h canvas. */
export function drawLiveFigure(
  x: Ctx,
  style: AiAnim,
  mode: StatusMode,
  w: number,
  h: number,
  t: number,
  voice: number,
  color: string,
  muted: string,
  dark = isDarkColorScheme(),
  animState?: LiveFigureState,
) {
  if (style === 'space') return;
  const cx = w / 2;
  const cy = h / 2;
  const sc = Math.min(w, h) / 200;
  const targetAmp = mode === 'speak' ? 0.3 + 0.7 * voice : mode === 'listen' ? 0.15 + 0.5 * voice : mode === 'muted' ? 0.05 : 0.35;
  const busy = mode !== 'listen' && mode !== 'speak' && mode !== 'muted';
  let amp = targetAmp;
  let phaseT = t;
  if (animState) {
    const dt = animState.lastAt ? Math.min(64, Math.max(0, t - animState.lastAt)) : 16;
    animState.lastAt = t;
    const rate = busy ? 2 : 1;
    animState.angle += dt * rate;
    const smooth = 1 - Math.exp(-dt / 85);
    animState.amp += (targetAmp - animState.amp) * smooth;
    amp = animState.amp;
    phaseT = animState.angle;
  }
  x.save();
  x.translate(cx, cy);
  x.scale(sc, sc);
  if (style === 'honey') {
    const H = honeyPal(color, dark);
    const S3 = Math.sqrt(3);
    const cells: [number, number][] = [[0, 0]];
    for (let i = 0; i < 6; i++) cells.push([Math.cos((i * Math.PI) / 3) * S3, Math.sin((i * Math.PI) / 3) * S3]);
    for (let i = 0; i < 6; i++) {
      const a = (i * Math.PI) / 3;
      cells.push([Math.cos(a) * 2 * S3, Math.sin(a) * 2 * S3], [Math.cos(a + Math.PI / 6) * 3, Math.sin(a + Math.PI / 6) * 3]);
    }
    const r = 10 * (1 + amp * 0.1);
    let fillGrad: CanvasGradient | null = null;
    if (mode !== 'muted') {
      const cache = cachedGrads(x);
      const gk = `${H.light}|${H.deep}|${Math.round(r * 10)}`;
      if (cache.honeyKey !== gk || !cache.honey) {
        const g = x.createLinearGradient(0, -r, 0, r);
        g.addColorStop(0, H.light);
        g.addColorStop(1, H.deep);
        cache.honeyKey = gk;
        cache.honey = g;
      }
      fillGrad = cache.honey;
    }
    cells.forEach(([u, v], i) => {
      const hx = u * r;
      const hy = v * r;
      hexPath(x, hx, hy, r * 0.93);
      x.fillStyle = H.liveCellFill;
      x.fill();
      x.strokeStyle = H.cellStroke;
      x.lineWidth = 1.5;
      x.stroke();
      if (mode === 'muted') {
        hexPath(x, hx, hy, r * 0.8);
        x.fillStyle = H.mutedFill;
        x.fill();
        return;
      }
      const lvl = Math.min(1, Math.max(0, amp * 1.4 + 0.35 - Math.hypot(u, v) * 0.18 + Math.sin(t * 0.004 + i) * 0.08));
      if (lvl <= 0) return;
      x.save();
      x.translate(hx, hy);
      hexPath(x, 0, 0, r * 0.8);
      x.clip();
      x.fillStyle = fillGrad!;
      x.fillRect(-r, r - 2 * r * lvl, 2 * r, 2 * r);
      x.restore();
    });
    if (mode !== 'muted')
      for (let i = 0; i < 3; i++) {
        const a = phaseT * (0.0012 + i * 0.0004) + i * 2.1;
        const rr = 70 + Math.sin(t * 0.002 + i) * 8;
        bee(x, Math.cos(a) * rr, Math.sin(a) * rr * 0.8, 6, a + Math.PI / 2, t + i * 50, dark);
      }
  } else if (style === 'leaf') {
    const L = leafPal(color, dark);
    const n = 14;
    const rr = 46 + amp * 18;
    for (let i = 0; i < n; i++) {
      const a = phaseT * 0.0005 + (i * TAU) / n;
      leaf(x, Math.cos(a) * rr * 0.55, Math.sin(a) * rr * 0.55, 20 + amp * 10 + Math.sin(t * 0.003 + i) * 2, a + Math.sin(t * 0.002 + i) * 0.2, i % 2 ? L.dark : L.main, mode === 'muted' ? 0.4 : 0.85);
    }
    const cache = cachedGrads(x);
    if (cache.leafKey !== L.glow || !cache.leaf) {
      const g = x.createRadialGradient(0, 0, 0, 0, 0, 30);
      g.addColorStop(0, rgba(L.glow, 1));
      g.addColorStop(1, rgba(L.glow, 0));
      cache.leafKey = L.glow;
      cache.leaf = g;
    }
    const prevA = x.globalAlpha;
    x.globalAlpha = prevA * (0.5 + amp * 0.4);
    x.fillStyle = cache.leaf;
    x.beginPath();
    x.arc(0, 0, 30, 0, TAU);
    x.fill();
    x.globalAlpha = prevA;
    const R = rand(3);
    if (mode !== 'muted')
      for (let i = 0; i < 16; i++) {
        const ph = R() * 10;
        const a = R() * 7 + t * 0.0003;
        const r2 = 55 + R() * 40;
        firefly(x, Math.cos(a) * r2 + Math.sin(t * 0.001 + ph) * 6, Math.sin(a) * r2 * 0.85 + Math.cos(t * 0.0013 + ph) * 6, 1.6, 0.4 + 0.6 * (0.5 + 0.5 * Math.sin(t * 0.004 + ph)), L.firefly);
      }
  } else {
    for (let i = 0; i < 3; i++) {
      const ph = (t * 0.0004 * (mode === 'speak' ? 2.2 : 1) + i / 3) % 1;
      x.strokeStyle = rgba(color, (1 - ph) * (mode === 'muted' ? 0.25 : 0.7));
      x.lineWidth = 1.5;
      x.beginPath();
      x.arc(0, 0, 24 + ph * 60, 0, TAU);
      x.stroke();
    }
    x.strokeStyle = muted;
    x.lineWidth = 2;
    x.beginPath();
    x.arc(0, 0, 24 + amp * 10, 0, TAU);
    x.stroke();
    if (busy) {
      const a = t * 0.005;
      x.strokeStyle = color;
      x.lineCap = 'round';
      x.beginPath();
      x.arc(0, 0, 24 + amp * 10, a, a + 1.4);
      x.stroke();
    }
    x.fillStyle = color;
    x.beginPath();
    x.arc(0, 0, 5 + amp * 6, 0, TAU);
    x.fill();
  }
  x.restore();
}

export interface SliderFigureOptions {
  w: number;
  h: number;
  spill: number;
  pad?: number;
  thumbX: number;
  target?: number;
  count?: number;
  max: number;
  burst: number;
  t: number;
  color: string;
  muted?: string;
  textMuted?: string;
  card?: string;
  dark?: boolean;
  pill: boolean;
}

/**
 * The reasoning slider in honey/leaf/classic (EffortSparkles' canvas, which reaches `spill` px beyond the track).
 * Draws the entire track, stops, thumb and ambient effects to match `vorschau-animationen.html` while the
 * accessible native `<input type="range">` sits transparently above it.
 */
/** Room around the "Nachdenken" pill for the Natur figures at the highest level (bee loop, falling drop, vine). */
export const PILL_MAX_SPILL = 26;

/** Point on the outline of a pill (rounded rect) at u ∈ [0,1), clockwise from the top centre; `out` grows it. */
function onPill(L: number, T: number, W: number, H: number, u: number, out = 0): [number, number, number] {
  const r = H / 2 + out;
  const straight = Math.max(0, W - H);
  const per = 2 * straight + TAU * r;
  let d = (((u % 1) + 1) % 1) * per;
  const cxL = L + H / 2;
  const cxR = L + W - H / 2;
  const cy = T + H / 2;
  if (d < straight / 2) return [L + W / 2 + d, cy - r, 0];
  d -= straight / 2;
  if (d < Math.PI * r) {
    const a = -Math.PI / 2 + d / r;
    return [cxR + Math.cos(a) * r, cy + Math.sin(a) * r, a + Math.PI / 2];
  }
  d -= Math.PI * r;
  if (d < straight) return [cxR - d, cy + r, Math.PI];
  d -= straight;
  if (d < Math.PI * r) {
    const a = Math.PI / 2 + d / r;
    return [cxL + Math.cos(a) * r, cy + Math.sin(a) * r, a + Math.PI / 2];
  }
  d -= Math.PI * r;
  return [cxL + d, cy - r, 0];
}

/**
 * R5-W05: the closed "Nachdenken" pill at the highest level in Natur – light: a bee flies a figure eight around it and
 * honey gathers at its lower edge, a drop forms and falls; dark: a vine grows around it with unfolding leaves, small
 * flowers open and fireflies drift. The pill sits at (spill, spill) with the canvas `w`×`h`; `t` in ms, `level` 0…1
 * fades it in and out. `still` (reduced motion, low-performance mode) draws a calm end state.
 */
export function drawPillMax(x: Ctx, style: AiAnim, o: { w: number; h: number; spill: number; t: number; level: number; color: string; still: boolean; dark?: boolean }) {
  if (o.level <= 0.005 || (style !== 'honey' && style !== 'leaf')) return;
  const dark = o.dark ?? isDarkColorScheme();
  const L = o.spill;
  const T = o.spill;
  const W = o.w - 2 * o.spill;
  const H = o.h - 2 * o.spill;
  const ts = o.still ? 2.2 : o.t / 1000;
  x.save();
  x.globalAlpha = o.level;
  if (style === 'honey') {
    const hp = honeyPal(o.color, dark);
    // Honey gathering seamlessly inside the lower pill rim (1 px overlap eliminates any air gap; R7-W02).
    const cyc = o.still ? 0.45 : (ts % 3.2) / 3.2;
    const y0 = T + H - 1;
    const x0 = L + H * 0.55;
    const x1 = L + W - H * 0.55;
    const span = Math.max(12, x1 - x0);
    const puddleY = (px: number) => {
      const u = Math.max(0, Math.min(1, (px - x0) / span));
      const arch = Math.sin(u * Math.PI);
      return y0 + arch * (2.6 + Math.sin(u * TAU * 2.5 + ts * 2) * 0.55);
    };
    x.fillStyle = rgba(hp.main, 0.94);
    x.beginPath();
    x.moveTo(x0, y0);
    for (let i = 0; i <= 20; i++) {
      const px = x0 + (span * i) / 20;
      x.lineTo(px, puddleY(px));
    }
    x.lineTo(x1, y0);
    x.closePath();
    x.fill();
    // Swelling honey drop stays continuously coupled to the puddle via a concave meniscus neck (no orphan droplet).
    const dx = Math.max(x0 + 5, Math.min(x1 - 5, L + W * 0.62));
    const dy0 = puddleY(dx) - 1.0;
    const swell = o.still ? 0.72 : 0.35 + 0.65 * Math.pow(Math.sin(cyc * Math.PI), 1.35);
    const neckW = 3.5 - swell * 1.1;
    const waistW = 1.75 - swell * 0.5;
    const bulbW = 2.3 + swell * 1.25;
    const dropLen = 4.6 + swell * 6.4;
    const waistY = dy0 + dropLen * 0.36;
    const bulbY = dy0 + dropLen * 0.74;
    const tipY = dy0 + dropLen;
    x.beginPath();
    x.moveTo(dx - neckW, dy0);
    x.quadraticCurveTo(dx - waistW, waistY, dx - bulbW, bulbY);
    x.quadraticCurveTo(dx - bulbW * 0.85, tipY, dx, tipY);
    x.quadraticCurveTo(dx + bulbW * 0.85, tipY, dx + bulbW, bulbY);
    x.quadraticCurveTo(dx + waistW, waistY, dx + neckW, dy0);
    x.closePath();
    x.fill();
    x.fillStyle = 'rgba(255,255,255,0.48)';
    x.beginPath();
    x.ellipse(dx - bulbW * 0.25, bulbY - 0.3, 0.9, 1.3, -0.2, 0, TAU);
    x.fill();
    x.fillStyle = 'rgba(255,255,255,0.55)';
    x.beginPath();
    x.ellipse(Math.max(x0 + 6, Math.min(x1 - 6, L + W * 0.35)), y0 + 1.4, Math.min(5, span * 0.16), 0.75, 0, 0, TAU);
    x.fill();
    // The bee: a lying figure eight around the pill with a dotted trail.
    const cx = L + W / 2;
    const cy = T + H / 2;
    const ax = W / 2 + Math.min(14, o.spill - 8);
    const ay = H / 2 + Math.min(10, o.spill - 8);
    const fig = (u: number): [number, number] => [cx + Math.sin(u * TAU) * ax, cy + Math.sin(u * TAU * 2) * ay];
    const u = ts * 0.16;
    x.fillStyle = rgba(hp.deep, 0.4);
    for (let k = 1; k <= 12; k++) {
      const [px, py] = fig(u - k * 0.012);
      x.beginPath();
      x.arc(px, py, 1 * (1 - k / 14), 0, TAU);
      x.fill();
    }
    const [bx, by] = fig(u);
    const [nx, ny] = fig(u + 0.004);
    bee(x, bx, by, 6, Math.atan2(ny - by, nx - bx), o.still ? 0 : o.t, dark);
  } else {
    const lp = leafPal(o.color, dark);
    // Continuous closed vine around the full pill (`u = 0..1`, strictly periodic wave without any 6s break; R7-W02).
    const wavePhase = o.still ? 0 : ts * 1.4;
    const vineOut = (uFromStart: number) => 2.6 + Math.sin(uFromStart * TAU * 7 + wavePhase) * 1.6;
    const levelEase = Math.min(1, Math.max(0.15, o.level));
    x.globalAlpha = o.level;
    x.strokeStyle = lp.dark;
    x.lineWidth = 1.5;
    x.lineCap = 'round';
    x.beginPath();
    const N = 120;
    for (let i = 0; i < N; i++) {
      const u = i / N;
      const [px, py] = onPill(L, T, W, H, u, vineOut(u));
      if (i) x.lineTo(px, py);
      else x.moveTo(px, py);
    }
    x.closePath();
    x.stroke();
    for (let k = 0; k < 9; k++) {
      const uLeaf = (k + 0.5) / 9;
      const [px, py, a] = onPill(L, T, W, H, uLeaf, vineOut(uLeaf) + 0.5);
      leaf(x, px, py, 7 * levelEase, a + (k % 2 ? -1.1 : 1.1) - Math.PI / 2, k % 2 ? lp.main : lp.light);
    }
    // All 3 flowers stay anchored directly onto the closed vine curve (`vineOut(u)`), never floating in mid-air.
    const spots: [number, string][] = [
      [0.05, lp.flowerPalette[0]],
      [0.38, lp.flowerPalette[1]],
      [0.71, lp.flowerPalette[2]],
    ];
    spots.forEach(([u, col], i) => {
      const c = o.still ? 0.5 : ((((ts - i * 0.7) % 5) + 5) % 5) / 5;
      const open = (c < 0.3 ? 1 - Math.pow(1 - c / 0.3, 3) : c > 0.85 ? 1 - (c - 0.85) / 0.15 : 1) * levelEase;
      const [px, py, a] = onPill(L, T, W, H, u, vineOut(u));
      x.save();
      x.translate(px, py);
      x.rotate(a);
      x.strokeStyle = lp.dark;
      x.lineWidth = 1.1;
      x.beginPath();
      x.moveTo(0, 1);
      x.lineTo(0, -3 * open);
      x.stroke();
      flower(x, 0, -4 * open, 3.2 * open, ts * 0.2, col, lp.flowerCore);
      x.restore();
    });
    for (let k = 0; k < 6; k++) {
      const ph = k * 1.7;
      const px = L - 8 + ((k * 37 + ts * 9) % (W + 16));
      const py = (k % 2 ? T + H + 6 : T - 6) + Math.sin(ts * 0.9 + ph) * 4;
      firefly(x, px, py, 1.3, 0.35 + 0.65 * (Math.sin(ts * 2.2 + ph) * 0.5 + 0.5), lp.firefly);
    }
  }
  x.restore();
}

export function drawSliderFigure(x: Ctx, style: AiAnim, o: SliderFigureOptions) {
  if (style === 'space' || o.pill) return;
  const { w, h, spill, pad = 15, thumbX, target = 0, count = 4, max, burst, t, color, muted = '#888', textMuted = muted, card = '#fff', dark = false } = o;
  const y = h / 2;
  const n = Math.max(1, count);
  const startX = spill + pad;
  const endX = w - spill - pad;
  const span = Math.max(1, endX - startX);
  const px = (i: number) => startX + span * (n > 1 ? i / (n - 1) : 1);
  const activeIdx = n > 1 ? Math.round(Math.min(1, Math.max(0, target)) * (n - 1)) : 0;
  const R0 = rand(77);
  const ease = 1 - (1 - Math.min(1, Math.max(0, burst))) ** 3;
  const fade = burst < 0.15 ? burst / 0.15 : 1 - (burst - 0.15) / 0.85;
  const bursting = burst >= 0 && burst < 1 && max > 0.05;

  if (style === 'honey') {
    const H = honeyPal(color, dark);
    const r = 10;
    if (max > 0.01) {
      const gl = x.createLinearGradient(0, 0, w, 0);
      gl.addColorStop(0, rgba(H.light, 0));
      gl.addColorStop(0.5, rgba(H.light, 0.35 * max * (0.8 + 0.2 * Math.sin(t * 0.003))));
      gl.addColorStop(1, rgba(H.light, 0));
      x.fillStyle = gl;
      x.fillRect(0, y - 16, w, 32);
    }
    for (let i = 0; i < n; i++) {
      const cx = px(i);
      cell(x, cx, y, r, H.cellFill, H.cellStroke, 1.5);
      if (i <= activeIdx) {
        const lvlFill = i < activeIdx || max > 0.5 ? 1 : 0.55 + 0.45 * ((Math.sin(t * 0.003) + 1) / 2);
        x.save();
        hexPath(x, cx, y, r - 1.2);
        x.clip();
        const top = y + r - 2 * r * lvlFill;
        const g = x.createLinearGradient(0, top, 0, y + r);
        g.addColorStop(0, H.top);
        g.addColorStop(1, H.deep);
        x.fillStyle = g;
        x.beginPath();
        x.moveTo(cx - r, y + r);
        for (let k = 0; k <= 10; k++) {
          const xx = cx - r + (k / 10) * 2 * r;
          x.lineTo(xx, top + Math.sin(t * 0.005 + k) * 1.1);
        }
        x.lineTo(cx + r, y + r);
        x.fill();
        x.restore();
      }
      if (i < n - 1) {
        const x1 = cx + r * 0.87;
        const x2 = px(i + 1) - r * 0.87;
        if (x2 > x1) {
          x.strokeStyle = i < activeIdx ? H.mid : H.cellStroke;
          x.lineWidth = 1.5;
          x.beginPath();
          x.moveTo(x1, y);
          x.lineTo(x2, y);
          x.stroke();
        }
      }
      if (max > 0.3) {
        const ph = (t * 0.0009 + i * 0.27) % 1;
        x.fillStyle = rgba(H.deep, (1 - ph) * max);
        x.beginPath();
        x.ellipse(cx, y + 9.5 + ph * 10.5, 1.5, 2 + ph, 0, 0, TAU);
        x.fill();
      }
    }
    if (max <= 0.3) {
      const ph = (t * 0.0012) % 1;
      x.fillStyle = rgba(H.deep, 1 - ph);
      x.beginPath();
      x.ellipse(thumbX, y + 9.5 + ph * 11, 1.6, 2.2 + ph, 0, 0, TAU);
      x.fill();
    }
    if (bursting)
      for (let i = 0; i < 12; i++) {
        const a = -Math.PI * (0.1 + R0() * 0.8);
        const v = 14 + R0() * 26;
        x.fillStyle = rgba(H.deep, fade);
        x.beginPath();
        x.arc(thumbX + Math.cos(a) * v * ease, y + Math.sin(a) * v * ease + burst * burst * 14, 1.4 + R0(), 0, TAU);
        x.fill();
      }
    const bx = thumbX + Math.sin(t * 0.0025) * 9;
    const by = Math.max(6, y - 16) + Math.sin(t * 0.005) * 3;
    bee(x, bx, by, 6, Math.cos(t * 0.0025) > 0 ? 0 : Math.PI, t, dark);
    if (max > 0.05) {
      x.save();
      x.globalAlpha *= max;
      for (let i = 0; i < 4; i++) {
        const a = t * (0.0018 + i * 0.0003) + i * 1.7;
        const sx = w / 2 + Math.cos(a) * (w / 2 - spill - 8) * (0.6 + 0.4 * max);
        const sy = y - 4 + Math.sin(a * 2) * 13;
        bee(x, sx, sy, 4.5, Math.cos(a) > 0 ? Math.PI : 0, t + i * 40, dark);
      }
      x.restore();
    }
  } else if (style === 'leaf') {
    const L = leafPal(color, dark);
    const vy = (xx: number) => y + Math.sin(((xx - startX) / span) * TAU * 4) * 3;
    x.strokeStyle = rgba(textMuted, 0.25);
    x.lineWidth = 2;
    x.lineCap = 'round';
    x.beginPath();
    x.moveTo(startX, y);
    x.lineTo(endX, y);
    x.stroke();

    if (thumbX >= startX) {
      x.strokeStyle = L.main;
      x.lineWidth = 2.5;
      x.lineCap = 'round';
      x.beginPath();
      for (let xx = startX; xx <= thumbX; xx += 2) {
        if (xx === startX) x.moveTo(xx, vy(xx));
        else x.lineTo(xx, vy(xx));
      }
      x.lineTo(thumbX, vy(thumbX));
      x.stroke();
    }
    for (let i = 0; i < n; i++) {
      const cx = px(i);
      if (cx > thumbX + 1) break;
      const cy = vy(cx);
      const sw = Math.sin(t * 0.002 + i) * 0.15;
      leaf(x, cx, cy, 11, -Math.PI / 2 - 0.6 + sw, L.main);
      leaf(x, cx, cy, 9, -Math.PI / 2 + 0.7 + sw, L.dark);
    }
    if (max > 0.01) {
      for (let i = 0; i < n; i++) {
        const cx = px(i);
        const cy = vy(cx);
        flower(x, cx, cy - 1, 5.5 * max, t * 0.0006 + i, L.flower, L.flowerCore);
        if (i < n - 1)
          for (let k = 1; k < 4; k++) {
            const xx = cx + ((px(i + 1) - cx) * k) / 4;
            leaf(x, xx, vy(xx), 6 * max, (k % 2 ? -1 : 1) * 1.1 + Math.sin(t * 0.003 + k) * 0.2, L.light, 0.9);
          }
      }
    }
    for (let i = 0; i < n; i++) {
      const cx = px(i);
      x.fillStyle = cx <= thumbX + 1 ? L.dot : rgba(textMuted, 0.5);
      x.beginPath();
      x.arc(cx, vy(cx), 1.8, 0, TAU);
      x.fill();
    }
    const R = rand(9);
    const ffCount = 4 + Math.round(max * 14);
    for (let i = 0; i < 18; i++) {
      const bx = startX + R() * span;
      const by = y + (R() - 0.5) * (h - 8);
      const ph = R() * 10;
      if (i >= ffCount) continue;
      const a = 0.5 + 0.5 * Math.sin(t * 0.003 + ph);
      const dx = Math.sin(t * 0.0008 + ph) * 6;
      const dy = Math.cos(t * 0.001 + ph) * 4;
      firefly(x, bx + dx, by + dy, 1.4, a, L.firefly);
    }
    if (bursting)
      for (let i = 0; i < 10; i++) {
        const a = R0() * TAU;
        const v = 14 + R0() * 30;
        leaf(x, thumbX + Math.cos(a) * v * ease, y + Math.sin(a) * v * ease * 0.7, 7, a + burst * 6, i % 2 ? L.main : L.lime, fade);
      }
  } else if (style === 'aero') {
    // Aero (2.35): an aqua glass tube, a glossy fill that turns green glass towards the highest level, glass dots,
    // a glass bead as thumb and bubbles rising from the fill at "Maximal".
    const tube = 8;
    const fill = max > 0.01 ? mixColor(color, '#52b947', Math.min(1, max)) : color;
    x.lineCap = 'round';
    x.strokeStyle = rgba(muted, dark ? 0.45 : 0.35);
    x.lineWidth = tube;
    x.beginPath();
    x.moveTo(startX, y);
    x.lineTo(endX, y);
    x.stroke();
    const g = x.createLinearGradient(0, y - tube / 2, 0, y + tube / 2);
    g.addColorStop(0, mixColor(fill, '#ffffff', 0.55));
    g.addColorStop(0.5, fill);
    g.addColorStop(0.51, mixColor(fill, '#002a44', 0.22));
    g.addColorStop(1, mixColor(fill, '#ffffff', 0.3));
    x.strokeStyle = g;
    x.beginPath();
    x.moveTo(startX, y);
    x.lineTo(Math.max(startX + 0.1, thumbX), y);
    x.stroke();
    // Flowing diagonal light stripes inside the fill (the preview's moving aqua), clipped to the filled capsule.
    if (thumbX > startX + 2) {
      x.save();
      x.beginPath();
      x.moveTo(startX, y - tube / 2);
      x.lineTo(thumbX, y - tube / 2);
      x.arc(thumbX, y, tube / 2, -Math.PI / 2, Math.PI / 2);
      x.lineTo(startX, y + tube / 2);
      x.arc(startX, y, tube / 2, Math.PI / 2, (3 * Math.PI) / 2);
      x.closePath();
      x.clip();
      x.strokeStyle = 'rgba(255,255,255,0.35)';
      x.lineWidth = 3;
      const shift = (t * 0.026) % 12;
      x.beginPath();
      for (let sx = startX - 16 + shift; sx < thumbX + tube; sx += 12) {
        x.moveTo(sx, y + tube / 2);
        x.lineTo(sx + 6, y - tube / 2);
      }
      x.stroke();
      x.restore();
    }
    x.strokeStyle = 'rgba(255,255,255,0.6)';
    x.lineWidth = 1.4;
    x.beginPath();
    x.moveTo(startX + 1, y - tube * 0.22);
    x.lineTo(Math.max(startX + 1.1, thumbX - 3), y - tube * 0.22);
    x.stroke();
    for (let i = 0; i < n; i++) {
      x.fillStyle = i <= activeIdx ? 'rgba(255,255,255,0.85)' : rgba(textMuted, 0.55);
      x.beginPath();
      x.arc(px(i), y, 1.8, 0, TAU);
      x.fill();
    }
    if (max > 0.01) {
      const R = rand(31);
      for (let i = 0; i < 10; i++) {
        const bx = startX + R() * Math.max(1, thumbX - startX);
        const sp = 0.25 + R() * 0.35;
        const ph = R();
        const prog = (t * 0.001 * sp + ph) % 1;
        const by = y - 3 - prog * (h / 2 + 2);
        glassBubble(x, bx + Math.sin(t * 0.002 + i) * 2, by, 1.4 + R() * 2.4, fill, max * (1 - prog));
      }
    }
    if (bursting)
      for (let i = 0; i < 10; i++) {
        const a = R0() * TAU;
        const v = 12 + R0() * 26;
        glassBubble(x, thumbX + Math.cos(a) * v * ease, y + Math.sin(a) * v * ease * 0.7, 2 + R0() * 2.5, fill, fade);
      }
    glassBubble(x, thumbX, y, 8, fill, 1, card);
  } else {
    x.strokeStyle = muted;
    x.lineWidth = 2;
    x.lineCap = 'round';
    x.beginPath();
    x.moveTo(startX, y);
    x.lineTo(endX, y);
    x.stroke();

    x.strokeStyle = color;
    x.lineWidth = 2 + max;
    x.beginPath();
    x.moveTo(startX, y);
    x.lineTo(thumbX, y);
    x.stroke();

    if (max > 0.01) {
      const sx = startX + (((t * 0.0004) % 1.3) / 1.3) * Math.max(1, thumbX - startX);
      const edge = dark ? '#4f46e5' : '#a5b4fc';
      const streak = dark ? '#ffffff' : '#c7d2fe';
      const g = x.createLinearGradient(sx - 24, 0, sx + 24, 0);
      g.addColorStop(0, rgba(edge, 0));
      g.addColorStop(0.5, rgba(streak, 0.9 * max));
      g.addColorStop(1, rgba(edge, 0));
      x.strokeStyle = g;
      x.lineWidth = 3;
      x.beginPath();
      x.moveTo(Math.max(startX, sx - 24), y);
      x.lineTo(Math.min(thumbX, sx + 24), y);
      x.stroke();
    }
    for (let i = 0; i < n; i++) {
      x.fillStyle = i <= activeIdx ? color : muted;
      x.beginPath();
      x.arc(px(i), y, 3, 0, TAU);
      x.fill();
    }
    if (bursting) {
      x.strokeStyle = rgba(color, fade * 0.8);
      x.lineWidth = 1.2;
      x.beginPath();
      x.arc(thumbX, y, 8 + ease * 16, 0, TAU);
      x.stroke();
    }
    x.fillStyle = card;
    x.strokeStyle = color;
    x.lineWidth = 2;
    x.beginPath();
    x.arc(thumbX, y, 7, 0, TAU);
    x.fill();
    x.stroke();
    if (max > 0.01) {
      x.strokeStyle = rgba(color, 0.35 * max);
      x.lineWidth = 1;
      x.beginPath();
      x.arc(thumbX, y, 10.5, 0, TAU);
      x.stroke();
    }
  }
}
