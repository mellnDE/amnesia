import { useEffect, useRef, useState } from 'react';
import type { GalaxyShape, GalaxyView } from '@vault/shared';
import { baseView, CORE_R, neighbourMap, speedAt, type Galaxy, type GalaxyNode } from './galaxy';
import { css, galaxyTones, mix } from './galaxy-colors';
import { createDustRenderer } from './galaxy-gl';

/** Inclination of the disk (vertical squash) and its rotation on screen, like a galaxy seen at an angle. */
const TILT = 0.56;
const SKEW = -0.38;
/** Labels of all nodes from this zoom on (hubs a bit earlier); the hovered node always shows its name. */
const LABELS_FROM = 1.7;
const HUB_LABELS_FROM = 1.2;
/** Duration of the move between the two views. */
const VIEW_MS = 650;
/** Transitions when the galaxy changes (vault graph): nodes glide to their new orbit, new ones pop up, removed ones fade. */
const MORPH_MS = 900;
/** The galaxy grows or shrinks slowly to a new size (a new vault), so it fills up bit by bit. */
const SIZE_MS = 3200;
const POP_MS = 700;
const RING_MS = 1200;
const EDGE_MS = 700;
const EDGE_GLOW_MS = 1600;
const FADE_MS = 650;
/** A new node shows its name this long (the last 500 ms fading). */
const NAME_MS = 2600;
const ease = (p: number) => (p < 0.5 ? 4 * p * p * p : 1 - (-2 * p + 2) ** 3 / 2);
const easeOut = (p: number) => 1 - (1 - p) ** 3;
/** Identity of a node across rebuilds: its key (vault graph), else its index (the easter eggs keep their order). */
const nodeKey = (n: GalaxyNode) => n.key ?? `#${n.id}`;
/** Shortest turn from angle a to b. */
const turn = (a: number, b: number) => {
  const d = (b - a) % (Math.PI * 2);
  return d > Math.PI ? d - Math.PI * 2 : d < -Math.PI ? d + Math.PI * 2 : d;
};
/** Whether two galaxies have different dust (other count or form). */
const otherDust = (a: Galaxy, b: Galaxy) =>
  a.dust.length !== b.dust.length || a.nebula.length !== b.nebula.length || a.dust[0]?.r !== b.dust[0]?.r || a.dust[0]?.theta !== b.dust[0]?.theta || a.speeds.disk !== b.speeds.disk;

interface Colors {
  dark: boolean;
  accent: string;
  text: string;
  muted: string;
  font: string;
  tones: [string, string, string, string];
  /** Threads between the nodes: the accent's hue, a little greyed. */
  thread: string;
  /** Pre-computed light-mode sky tints so drawBack() never allocates canvases per frame. */
  sky: [string, string, string];
}

/** Single reused 1×1 canvas context + color cache (prevents per-frame <canvas> allocations). */
let probeCtx: CanvasRenderingContext2D | null = null;
const rgbCache = new Map<string, [number, number, number]>();

function getProbeCtx(): CanvasRenderingContext2D | null {
  if (!probeCtx && typeof document !== 'undefined') {
    const c = document.createElement('canvas');
    c.width = 1;
    c.height = 1;
    probeCtx = c.getContext('2d');
  }
  return probeCtx;
}

function readColors(): Colors {
  const cs = getComputedStyle(document.documentElement);
  const v = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback;
  const bgRgb = rgb01(v('--bg', '#1e1e24'));
  const lum = 0.2126 * bgRgb[0] + 0.7152 * bgRgb[1] + 0.0722 * bgRgb[2];
  const dark = lum < 0.5;
  const accent = v('--accent', '#a78bfa');
  // All colours follow the accent: its own hue and its neighbours on the colour wheel (pastels in the dark, vivid in the light).
  const tones = galaxyTones(rgb01(accent), dark);
  const toneCss = tones.map(css) as Colors['tones'];
  const muted = v('--text-muted', '#8b8b96');
  return {
    dark,
    accent: toneCss[1],
    text: v('--text', dark ? '#e5e5ea' : '#1f2328'),
    muted,
    font: v('--font-ui', 'system-ui, sans-serif'),
    tones: toneCss,
    thread: css(mix(tones[1], rgb01(muted), dark ? 0.45 : 0)),
    sky: [tint(toneCss[1], 0.09), tint(toneCss[3], 0.13), tint(toneCss[2], 0.12)],
  };
}

/** A colour with an alpha (the accent as a haze of the light sky; follows the user's or the server's colour). */
function tint(color: string, alpha: number): string {
  return `rgba(${rgb01(color).map((x) => Math.round(x * 255)).join(', ')}, ${alpha})`;
}

/** A CSS colour as [r, g, b] in 0…1 (cached; uses one shared 1×1 canvas probe). */
export function rgb01(color: string): [number, number, number] {
  const key = color.trim();
  const hit = rgbCache.get(key);
  if (hit) return hit;
  const probe = getProbeCtx();
  if (!probe) return [1, 1, 1];
  probe.fillStyle = '#ffffff';
  probe.fillStyle = key;
  const norm = String(probe.fillStyle);
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(norm);
  const rgb = hex ? hex.slice(1).map((x) => parseInt(x, 16)) : (/(\d+),\s*(\d+),\s*(\d+)/.exec(norm)?.slice(1).map(Number) ?? [255, 255, 255]);
  const out: [number, number, number] = [rgb[0] / 255, rgb[1] / 255, rgb[2] / 255];
  if (rgbCache.size > 256) rgbCache.clear();
  rgbCache.set(key, out);
  return out;
}

/** Frame interval while nothing happens (the galaxy turns slowly, 30 fps are plenty); interaction runs at full rate. */
const IDLE_MS = 1000 / 30;
/** Brightness steps of the star points (alpha is rounded to these, so the points can be batched). */
const LEVELS = [0.25, 0.42, 0.6, 0.9];

type Dust = Galaxy['dust'][number] & { level: number };

export interface GalaxyCanvasProps {
  galaxy: Galaxy;
  mode: GalaxyView;
  /** Low performance mode: no glow and no clouds (2D points only), no rotation, no shimmer, no light sky. */
  lowPerf?: boolean;
  /** A click on a node (without dragging it). */
  onActivate?: (node: GalaxyNode) => void;
  /** Names are not drawn behind this element (relative to the canvas' parent), e.g. the login card. */
  hideBehind?: string;
  /** Largest zoom (big vault graphs need more to read their notes). */
  maxZoom?: number;
  /** Zoom from which the hubs show their names (0: always). */
  hubLabelsFrom?: number;
  /** Form of the galaxy (only shown as data-shape, for tests). */
  shape?: GalaxyShape;
  /** Share (0…1) of the room the galaxy fills: the vault graph is small with few notes and grows with more. */
  size?: number;
  /** false holds the rotation (the vault graph's space key); the galaxy then stands still like with reduced motion. */
  spinning?: boolean;
}

/**
 * Animated galaxy of graph nodes. It turns slowly; nodes can be dragged (they spring back into their orbit and
 * pull their neighbours a little), the view can be panned and zoomed (wheel, pinch; double click resets), and
 * zoomed in the nodes show their names.
 *
 * Three layers: the glow of the core (redrawn only when the view changes), the dust – thousands of stars with
 * glow, drawn by the GPU in one call (WebGL; without it the 2D canvas draws them) – and on top the links, nodes
 * and names in a handful of batched paths. While nobody interacts it draws at 30 fps.
 *
 * A new `galaxy` or `size` does not start over: view and hover stay, nodes glide to their new orbit (matched by
 * their key), new ones pop up with a ring and their name, removed ones fade, new links grow from their source.
 */
export function GalaxyCanvas({ galaxy, mode, lowPerf = false, onActivate, hideBehind = ':scope > .card', maxZoom = 6, hubLabelsFrom = HUB_LABELS_FROM, shape, size = 1, spinning = true }: GalaxyCanvasProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const backRef = useRef<HTMLCanvasElement>(null);
  const dustRef = useRef<HTMLCanvasElement>(null);
  const modeRef = useRef(mode);
  const setModeRef = useRef<((m: GalaxyView) => void) | null>(null);
  const activateRef = useRef(onActivate);
  activateRef.current = onActivate;
  /** The latest galaxy, size and zoom limit: read when the canvas is set up, later handed to the running canvas. */
  const latest = useRef({ galaxy, size, maxZoom, spinning });
  latest.current = { galaxy, size, maxZoom, spinning };
  const applyRef = useRef<((g: Galaxy, size: number) => void) | null>(null);
  /** Bumped when the browser restores a lost WebGL context: the dust gets a fresh canvas and renderer. */
  const [glGen, setGlGen] = useState(0);
  useEffect(() => {
    modeRef.current = mode;
    setModeRef.current?.(mode);
  }, [mode]);

  useEffect(() => {
    const canvas = ref.current;
    const back = backRef.current;
    const dustCanvas = dustRef.current;
    if (!canvas || !back || !dustCanvas) return;
    const ctx = canvas.getContext('2d');
    const bctx = back.getContext('2d');
    if (!ctx || !bctx) return;
    let galaxy = latest.current.galaxy;
    let neighbours = neighbourMap(galaxy);
    let nodes = galaxy.nodes;
    let state = nodes.map(() => ({ ox: 0, oy: 0, vx: 0, vy: 0, x: 0, y: 0 }));
    const toDust = (g: Galaxy): Dust[] => g.dust.map((d) => ({ ...d, level: LEVELS.reduce((best, v, i) => (Math.abs(v - d.alpha) < Math.abs(LEVELS[best] - d.alpha) ? i : best), 0) }));
    let dust = toDust(galaxy);
    /** Screen positions of the dust in the current frame (x, y pairs; only without WebGL). */
    let dustXY = new Float32Array(dust.length * 2);
    // The low performance mode skips the GPU: plain points on the 2D canvas, no glow, no clouds.
    const gpu = lowPerf ? null : createDustRenderer(dustCanvas, galaxy.dust, galaxy.nebula, { coreR: CORE_R, ...galaxy.speeds }, TILT, SKEW);
    dustCanvas.style.display = gpu ? '' : 'none';
    dustCanvas.style.opacity = '';
    canvas.dataset.gpu = gpu ? '1' : '0';
    // The browser may take the context (GPU reset, too many contexts): keep it restorable and start over then.
    const onLost = (e: Event) => e.preventDefault();
    const onRestored = () => setGlGen((n) => n + 1);
    dustCanvas.addEventListener('webglcontextlost', onLost);
    dustCanvas.addEventListener('webglcontextrestored', onRestored);
    let colors = readColors();
    /** Soft round glow per colour family, drawn scaled for every star. */
    const makeSprites = (c: Colors) =>
      c.tones.map((tone) => {
        const el = document.createElement('canvas');
        el.width = el.height = 32;
        const g2 = el.getContext('2d')!;
        const grad = g2.createRadialGradient(16, 16, 0, 16, 16, 16);
        grad.addColorStop(0, tone);
        // To transparent black in the dark (adds up), to the transparent tone in the light (black would grey it).
        grad.addColorStop(1, c.dark ? 'rgba(0, 0, 0, 0)' : `rgba(${rgb01(tone).map((x) => Math.round(x * 255)).join(', ')}, 0)`);
        g2.fillStyle = grad;
        g2.fillRect(0, 0, 32, 32);
        return el;
      });
    /** Core glow and the faint disk as unit-radius gradients (scaled by the transform, built once per theme). */
    const makeGlows = (c: Colors) => {
      const disk = bctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      disk.addColorStop(0, tint(c.accent, c.dark ? 0.1 : 0.12));
      disk.addColorStop(1, 'rgba(0, 0, 0, 0)');
      // In the light the core shines white on the tinted sky, ringed with gold, rose and lavender.
      const core = bctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      core.addColorStop(0, c.dark ? 'rgba(255, 244, 225, 0.95)' : 'rgba(255, 255, 255, 0.95)');
      core.addColorStop(0.1, c.dark ? 'rgba(255, 226, 196, 0.55)' : 'rgba(255, 196, 120, 0.55)');
      core.addColorStop(0.3, tint(css(mix(rgb01(c.tones[1]), rgb01(c.tones[3]), 0.5)), c.dark ? 0.18 : 0.22));
      core.addColorStop(0.6, tint(c.tones[2], c.dark ? 0.06 : 0.08));
      core.addColorStop(1, 'rgba(0, 0, 0, 0)');
      // In the light a white light lies over the dust of the core (on the page light cannot add up below it).
      const shine = bctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      shine.addColorStop(0, 'rgba(255, 255, 255, 0.7)');
      shine.addColorStop(0.3, 'rgba(255, 250, 238, 0.32)');
      shine.addColorStop(0.65, 'rgba(255, 248, 235, 0.08)');
      shine.addColorStop(1, 'rgba(255, 255, 255, 0)');
      return { disk, core, shine };
    };
    let sprites = makeSprites(colors);
    let glows = makeGlows(colors);
    /** The view the core glow was last drawn for (it only changes with pan, zoom, size and theme). */
    let backFor = '';
    const applyLook = () => {
      gpu?.setLook({ dark: colors.dark, tones: colors.tones.map(rgb01) });
      // The glowing dust adds up with the core glow below it in the dark.
      dustCanvas.style.mixBlendMode = colors.dark ? 'plus-lighter' : 'normal';
      backFor = '';
    };
    applyLook();
    const reducedQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    // Standing still: reduced motion, or the low performance mode (no rotation, no shimmer, drawn only on change).
    const reduced = { get matches() {
      return reducedQuery.matches || lowPerf || document.documentElement.classList.contains('reduce-motion');
    } };
    let w = 0;
    let h = 0;
    let dpr = 1;
    let unit = 1;
    /** Galaxy radius in px at size 1; `unit` is it times the (gliding) size. */
    let baseUnit = 1;
    let curSize = latest.current.size;
    let sizeTo = curSize;
    let sizeAnim: { from: number; to: number; start: number } | null = null;
    /** Transitions after a change of the galaxy (see `apply`); `clock` is the time of the current frame. */
    let clock = performance.now();
    let tweens = new Map<number, { r: number; theta: number; turn: number; start: number }>();
    let births = new Map<number, number>();
    let edgeAnim = new Map<number, number>();
    let ghosts: { node: GalaxyNode; r: number; theta: number; start: number }[] = [];
    let ghostEdges: { a: string; b: string; start: number }[] = [];
    let dustSwap: { start: number; swapped: boolean } | null = null;
    let animUntil = 0;
    const view = { x: 0, y: 0, k: 1 };
    /** The view still is the mode's starting view (it follows resizes); false once the visitor pans or zooms. */
    let atBase = true;
    /** A running move between two views. */
    let move: { from: typeof view; to: typeof view; start: number } | null = null;
    /** 0…1: the vault (the hub of the core) is hovered and every link lights up – it holds everything together. */
    let vaultGlow = 0;
    let hover: GalaxyNode | null = null;
    /** Last mouse position over the canvas: the hover is picked again every frame, as the galaxy turns under a still mouse. */
    let cursor: { x: number; y: number } | null = null;
    let drag: { node: GalaxyNode | null; id: number; sx: number; sy: number; x0: number; y0: number; vx: number; vy: number; moved: boolean } | null = null;
    const pointers = new Map<number, { x: number; y: number }>();
    let pinch: { d: number; k: number } | null = null;
    let t = 0;
    let last = performance.now();
    let raf = 0;
    /** Until when the full frame rate is kept after an input event. */
    let busyUntil = 0;
    /** Nodes are back in their orbits: the springs need no work. */
    let settled = true;
    /** Something changed that must be drawn even when the galaxy stands still (reduced motion). */
    let dirty = true;

    const poke = () => {
      busyUntil = performance.now() + 400;
      dirty = true;
    };
    /** Halo radius and point scale of the dust at a zoom (stars grow a little when zooming in). */
    const dustLook = (k: number) => {
      const zoom = Math.min(1.6, Math.max(1, Math.sqrt(k)));
      // In the light a tighter, denser glow: wide pale halos would wash the stars out instead of letting them shine.
      return { zoom, halo: (colors.dark ? 12 : 7) * zoom };
    };
    /** The soft glow of a star (drawn into the low-resolution buffer). */
    const drawHalo = (g: CanvasRenderingContext2D, d: Dust, x: number, y: number, halo: number) => {
      const hs = halo * (d.r < 0.13 ? 1.4 : 1);
      g.globalAlpha = d.alpha * (colors.dark ? 0.26 : 0.62);
      g.drawImage(sprites[d.tone], x - hs, y - hs, hs * 2, hs * 2);
    };
    /** The sharp points of the stars: one path per colour and brightness step instead of a call per star. */
    const drawPoints = (zoom: number, cull: number) => {
      const c = colors;
      const paths = new Map<number, Path2D>();
      for (let i = 0; i < dust.length; i++) {
        const d = dust[i];
        const x = dustXY[i * 2];
        const y = dustXY[i * 2 + 1];
        if (x < -cull || y < -cull || x > w + cull || y > h + cull) continue;
        const key = d.tone * 4 + d.level;
        let path = paths.get(key);
        if (!path) paths.set(key, (path = new Path2D()));
        const sz = d.size * zoom * (c.dark ? 1 : 1.15);
        path.rect(x - sz / 2, y - sz / 2, sz, sz);
      }
      for (const [key, path] of paths) {
        ctx.globalAlpha = Math.min(1, LEVELS[key & 3] * (c.dark ? 1.25 : 1.7));
        ctx.fillStyle = c.tones[key >> 2];
        ctx.fill(path);
      }
    };
    const resize = () => {
      dpr = lowPerf ? 1 : Math.min(2, window.devicePixelRatio || 1);
      w = canvas.clientWidth;
      h = canvas.clientHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      // Portrait (phones): larger than the width, so the arms reach out above and below the card.
      baseUnit = h > w ? Math.max(160, Math.min(w * 1.05, h * 0.55)) : Math.max(160, Math.min(w * 0.5, h * 0.95));
      unit = baseUnit * curSize;
      back.width = canvas.width;
      back.height = canvas.height;
      bctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      gpu?.resize(w, h, dpr);
      if (atBase && !move) Object.assign(view, startView(modeRef.current));
      backFor = '';
      dirty = true;
    };
    /** The starting view of a mode; a galaxy larger than the room (size > 1) is seen from a little further away. */
    const startView = (mode: GalaxyView, size = curSize) => {
      const v = baseView(mode, w, h);
      const f = size > 1 ? 1 / Math.sqrt(size) : 1;
      return { x: v.x * f, y: v.y * f, k: v.k * f };
    };
    /** Glides to the starting view of a mode (jumps with reduced motion). */
    const goTo = (mode: GalaxyView) => {
      atBase = true;
      const to = startView(mode);
      if (reduced.matches) {
        move = null;
        Object.assign(view, to);
      } else move = { from: { ...view }, to, start: performance.now() };
      poke();
    };
    setModeRef.current = goTo;
    /** Galaxy coordinates (radius 0…1, angle) → world (px at zoom 1, centre 0/0). */
    const project = (r: number, a: number): [number, number] => {
      const x = Math.cos(a) * r * unit;
      const y = Math.sin(a) * r * unit * TILT;
      return [x * Math.cos(SKEW) - y * Math.sin(SKEW), x * Math.sin(SKEW) + y * Math.cos(SKEW)];
    };
    const toScreen = (x: number, y: number): [number, number] => [w / 2 + view.x + x * view.k, h / 2 + view.y + y * view.k];
    const toWorld = (sx: number, sy: number): [number, number] => [(sx - w / 2 - view.x) / view.k, (sy - h / 2 - view.y) / view.k];
    const local = (e: { clientX: number; clientY: number }): [number, number] => {
      const b = canvas.getBoundingClientRect();
      return [e.clientX - b.left, e.clientY - b.top];
    };
    const pick = (sx: number, sy: number): GalaxyNode | null => {
      let best: GalaxyNode | null = null;
      let bestD = 14 * 14;
      for (const n of nodes) {
        const [x, y] = toScreen(state[n.id].x, state[n.id].y);
        const d = (x - sx) ** 2 + (y - sy) ** 2;
        if (d < bestD) {
          bestD = d;
          best = n;
        }
      }
      return best;
    };

    /** Orbit of a node (radius, angle at t = 0), on its way to the new one after a change. */
    const orbit = (n: GalaxyNode): [number, number] => {
      const tw = tweens.get(n.id);
      if (!tw) return [n.r, n.theta];
      const p = Math.min(1, (clock - tw.start) / MORPH_MS);
      if (p >= 1) {
        tweens.delete(n.id);
        return [n.r, n.theta];
      }
      const e = ease(p);
      return [tw.r + (n.r - tw.r) * e, tw.theta + tw.turn * e];
    };
    /** Size factor of a node popping up (0 → a bit too big → 1). */
    const pop = (id: number) => {
      const b = births.get(id);
      if (b === undefined) return 1;
      const p = (clock - b) / POP_MS;
      if (p >= 1) return 1;
      // Born after this frame's clock (many new stars at once, e.g. "Kurse zeigen", 2.30): not there yet – a negative
      // size made canvas arc() throw.
      if (p <= 0) return 0;
      return p < 0.6 ? 1.35 * easeOut(p / 0.6) : 1.35 - 0.35 * ease((p - 0.6) / 0.4);
    };
    /** Visibility of a new node's name. */
    const newName = (id: number) => {
      const b = births.get(id);
      if (b === undefined) return 0;
      const age = clock - b;
      return age < NAME_MS - 500 ? 1 : Math.max(0, (NAME_MS - age) / 500);
    };

    /**
     * Takes a changed galaxy (or size) without starting over: nodes are matched by their key, glide to their new
     * orbit, new ones pop up, removed ones and their links fade, new links grow; the dust is swapped under a short
     * fade when it changed. Without motion everything jumps.
     */
    const apply = (next: Galaxy, nextSize: number) => {
      const now = performance.now();
      const animate = !(reducedQuery.matches || document.documentElement.classList.contains('reduce-motion'));
      const changed = next !== galaxy;
      const resized = nextSize !== sizeTo;
      if (resized) {
        sizeTo = nextSize;
        if (animate) sizeAnim = { from: curSize, to: nextSize, start: now };
        else {
          curSize = nextSize;
          unit = baseUnit * curSize;
          if (atBase && !move) Object.assign(view, startView(modeRef.current));
        }
        backFor = '';
      }
      if (changed) {
        clock = now;
        const old = galaxy;
        const oldState = state;
        const index = new Map(next.nodes.map((n) => [nodeKey(n), n.id]));
        const oldIndex = new Map(old.nodes.map((n) => [nodeKey(n), n.id]));
        const nextTweens: typeof tweens = new Map();
        const nextBirths: typeof births = new Map();
        state = next.nodes.map((n) => {
          const o = oldIndex.get(nodeKey(n));
          if (o === undefined) {
            if (animate) nextBirths.set(n.id, now);
            return { ox: 0, oy: 0, vx: 0, vy: 0, x: 0, y: 0 };
          }
          const was = old.nodes[o];
          const born = births.get(o);
          if (born !== undefined) nextBirths.set(n.id, born);
          if (animate && (was.r !== n.r || was.theta !== n.theta || tweens.has(o))) {
            const [r, theta] = orbit(was);
            nextTweens.set(n.id, { r, theta, turn: turn(theta, n.theta), start: now });
          }
          return { ...oldState[o] };
        });
        if (animate) {
          for (const n of old.nodes) {
            if (index.has(nodeKey(n))) continue;
            const [r, theta] = orbit(n);
            ghosts.push({ node: n, r, theta, start: now });
          }
          const edgeKey = (g: Galaxy, a: number, b: number) => {
            const ka = nodeKey(g.nodes[a]);
            const kb = nodeKey(g.nodes[b]);
            return ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
          };
          const oldEdges = new Map(old.edges.map(([a, b], i) => [edgeKey(old, a, b), i]));
          const nextEdges = new Set<string>();
          const nextEdgeAnim: typeof edgeAnim = new Map();
          next.edges.forEach(([a, b], i) => {
            const key = edgeKey(next, a, b);
            nextEdges.add(key);
            const was = oldEdges.get(key);
            if (was === undefined) nextEdgeAnim.set(i, now);
            else if (edgeAnim.has(was)) nextEdgeAnim.set(i, edgeAnim.get(was)!);
          });
          for (const [a, b] of old.edges) {
            if (!nextEdges.has(edgeKey(old, a, b))) ghostEdges.push({ a: nodeKey(old.nodes[a]), b: nodeKey(old.nodes[b]), start: now });
          }
          edgeAnim = nextEdgeAnim;
        } else edgeAnim = new Map();
        tweens = nextTweens;
        births = nextBirths;
        galaxy = next;
        nodes = next.nodes;
        neighbours = neighbourMap(next);
        const remap = (n: GalaxyNode | null) => {
          const i = n ? index.get(nodeKey(n)) : undefined;
          return i === undefined ? null : nodes[i];
        };
        hover = remap(hover);
        if (drag?.node) {
          const node = remap(drag.node);
          if (node) drag.node = node;
          else drag = null;
        }
        if (otherDust(old, next)) {
          if (animate) dustSwap = { start: now, swapped: false };
          else swapDust();
        }
      }
      if (animate && (changed || resized)) animUntil = Math.max(animUntil, now + Math.max(changed ? NAME_MS : MORPH_MS, resized ? SIZE_MS : 0));
      poke();
    };
    const swapDust = () => {
      dust = toDust(galaxy);
      dustXY = new Float32Array(dust.length * 2);
      gpu?.setStars(galaxy.dust, galaxy.nebula, galaxy.speeds);
    };
    applyRef.current = apply;

    const step = (dt: number) => {
      if (!reduced.matches && latest.current.spinning) t += dt;
      const held = hover ?? drag?.node ?? null;
      const glowTo = held?.hub && held.cluster === 0 ? 1 : 0;
      if (vaultGlow !== glowTo) {
        vaultGlow = reduced.matches ? glowTo : glowTo > vaultGlow ? Math.min(1, vaultGlow + dt / 0.35) : Math.max(0, vaultGlow - dt / 0.35);
        poke();
      }
      const springs = !settled || !!drag?.node;
      let moving = false;
      for (const n of nodes) {
        const s = state[n.id];
        const [r, theta] = orbit(n);
        const [bx, by] = project(r, theta + speedAt(galaxy, r) * t);
        if (drag?.node === n) {
          const [px, py] = toWorld(drag.sx, drag.sy);
          s.ox = px - bx;
          s.oy = py - by;
          s.vx = s.vy = 0;
        } else if (springs) {
          // Spring back into the orbit, pulled a little towards the neighbours' displacement.
          let ax = -s.ox * 18;
          let ay = -s.oy * 18;
          for (const m of neighbours.get(n.id)!) {
            ax += (state[m].ox - s.ox) * 6;
            ay += (state[m].oy - s.oy) * 6;
          }
          s.vx = (s.vx + ax * dt) * Math.pow(0.02, dt);
          s.vy = (s.vy + ay * dt) * Math.pow(0.02, dt);
          s.ox += s.vx * dt;
          s.oy += s.vy * dt;
          if (Math.abs(s.ox) + Math.abs(s.oy) + Math.abs(s.vx) + Math.abs(s.vy) > 0.05) moving = true;
        }
        s.x = bx + s.ox;
        s.y = by + s.oy;
      }
      // Everyone is back home: snap the rest away and skip the springs until the next drag.
      if (springs && !moving && !drag?.node) {
        for (const s of state) {
          s.x -= s.ox;
          s.y -= s.oy;
          s.ox = s.oy = s.vx = s.vy = 0;
        }
        settled = true;
      } else if (springs) settled = false;
    };

    /** The glowing core and the faint disk on the back layer (additive in the dark, tinted in the light). */
    const drawBack = () => {
      const key = `${view.x}|${view.y}|${view.k}|${w}|${h}|${unit}`;
      if (key === backFor) return;
      backFor = key;
      const c = colors;
      const [cx, cy] = toScreen(0, 0);
      bctx.clearRect(0, 0, w, h);
      if (!c.dark && !lowPerf) {
        // A light sky with a lavender haze round the galaxy and a dawn tint in the corners, so the core can shine.
        const m = Math.max(w, h);
        for (const [x, y, r, color] of [
          [cx, cy, m * 0.75, c.sky[0]],
          [0, 0, m * 0.6, c.sky[1]],
          [w, h, m * 0.6, c.sky[2]],
        ] as const) {
          const sky = bctx.createRadialGradient(x, y, 0, x, y, r);
          sky.addColorStop(0, color);
          sky.addColorStop(1, 'rgba(255, 255, 255, 0)');
          bctx.fillStyle = sky;
          bctx.fillRect(0, 0, w, h);
        }
      }
      bctx.save();
      bctx.translate(cx, cy);
      bctx.rotate(SKEW);
      bctx.scale(1, TILT);
      if (c.dark) bctx.globalCompositeOperation = 'lighter';
      for (const [r, fill] of [
        [unit * 1.05 * view.k, glows.disk],
        [unit * 0.5 * view.k, glows.core],
      ] as const) {
        bctx.save();
        bctx.scale(r, r);
        bctx.fillStyle = fill;
        bctx.beginPath();
        bctx.arc(0, 0, 1, 0, Math.PI * 2);
        bctx.fill();
        bctx.restore();
      }
      bctx.restore();
    };

    const draw = () => {
      const c = colors;
      const k = view.k;
      drawBack();
      ctx.clearRect(0, 0, w, h);
      const { zoom, halo } = dustLook(k);
      if (gpu) {
        const [cx, cy] = toScreen(0, 0);
        gpu.draw({ t, cx, cy, k, unit, halo, zoom });
      } else {
        // Without WebGL: glow and point per star on the 2D canvas (only the ones on screen), clouds first in the light.
        if (!c.dark && !lowPerf) {
          for (const n of galaxy.nebula) {
            const [x, y] = toScreen(...project(n.r, n.theta + speedAt(galaxy, n.r) * t));
            const s = n.size * unit * k;
            if (x < -s || y < -s || x > w + s || y > h + s) continue;
            ctx.globalAlpha = n.alpha * 0.08;
            ctx.drawImage(sprites[n.tone], x - s, y - s, s * 2, s * 2);
          }
        }
        if (c.dark) ctx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < dust.length; i++) {
          const d = dust[i];
          const [x, y] = toScreen(...project(d.r, d.theta + speedAt(galaxy, d.r) * t));
          dustXY[i * 2] = x;
          dustXY[i * 2 + 1] = y;
          if (lowPerf) continue;
          if (x < -halo * 1.4 || y < -halo * 1.4 || x > w + halo * 1.4 || y > h + halo * 1.4) continue;
          drawHalo(ctx, d, x, y, halo);
        }
        drawPoints(zoom, 4);
      }
      ctx.globalCompositeOperation = 'source-over';
      if (!c.dark && !lowPerf) {
        const [cx, cy] = toScreen(0, 0);
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(SKEW);
        ctx.scale(1, TILT);
        const r = unit * 0.16 * k;
        ctx.scale(r, r);
        ctx.fillStyle = glows.shine;
        ctx.beginPath();
        ctx.arc(0, 0, 1, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      const focus = hover ?? (drag?.node || null);
      const near = focus ? neighbours.get(focus.id)! : null;
      const glow = vaultGlow;
      const lit = (n: GalaxyNode) => !focus || glow > 0.5 || n === focus || near!.has(n.id);
      const screen = nodes.map((n) => toScreen(state[n.id].x, state[n.id].y));

      // Links: all in one path, the ones of the focused node in a second, highlighted one.
      ctx.lineWidth = 0.7 + 0.3 * glow;
      ctx.beginPath();
      const growing = edgeAnim.size > 0;
      galaxy.edges.forEach(([a, b], i) => {
        if (focus && (a === focus.id || b === focus.id)) return;
        if (growing && edgeAnim.has(i)) return;
        ctx.moveTo(screen[a][0], screen[a][1]);
        ctx.lineTo(screen[b][0], screen[b][1]);
      });
      const base = focus ? 0.07 : c.dark ? 0.2 : 0.11;
      ctx.globalAlpha = base + (0.5 - base) * glow;
      // Threads in the accent's hue (greyed in the dark, faint in the light: they must not stand out more than there);
      // all in the accent while the vault holds them.
      ctx.strokeStyle = glow > 0.05 ? c.accent : c.thread;
      ctx.stroke();
      // Where removed nodes fade: their place on screen (they keep turning).
      const ghostAt = new Map<string, [number, number]>();
      const ghostAlpha = (start: number) => Math.max(0, 1 - (clock - start) / FADE_MS);
      ghosts = ghosts.filter((g) => ghostAlpha(g.start) > 0);
      for (const g of ghosts) ghostAt.set(nodeKey(g.node), toScreen(...project(g.r, g.theta + speedAt(galaxy, g.r) * t)));
      // Removed links fade out.
      ghostEdges = ghostEdges.filter((e) => ghostAlpha(e.start) > 0);
      if (ghostEdges.length) {
        const keyAt = new Map(nodes.map((n) => [nodeKey(n), screen[n.id]]));
        ctx.strokeStyle = c.thread;
        for (const e of ghostEdges) {
          const pa = keyAt.get(e.a) ?? ghostAt.get(e.a);
          const pb = keyAt.get(e.b) ?? ghostAt.get(e.b);
          if (!pa || !pb) continue;
          ctx.globalAlpha = base * ghostAlpha(e.start);
          ctx.beginPath();
          ctx.moveTo(pa[0], pa[1]);
          ctx.lineTo(pb[0], pb[1]);
          ctx.stroke();
        }
      }
      // New links grow from their source and glow in the accent for a moment.
      if (growing) {
        for (const [i, start] of edgeAnim) {
          const age = clock - start;
          if (age >= EDGE_GLOW_MS) {
            edgeAnim.delete(i);
            continue;
          }
          const [a, b] = galaxy.edges[i];
          const p = easeOut(Math.min(1, age / EDGE_MS));
          const fade = Math.min(1, age / EDGE_GLOW_MS);
          ctx.globalAlpha = 0.85 * (1 - fade) + base * fade;
          ctx.strokeStyle = c.accent;
          ctx.beginPath();
          ctx.moveTo(screen[a][0], screen[a][1]);
          ctx.lineTo(screen[a][0] + (screen[b][0] - screen[a][0]) * p, screen[a][1] + (screen[b][1] - screen[a][1]) * p);
          ctx.stroke();
        }
      }
      if (focus) {
        ctx.beginPath();
        for (const m of near!) {
          ctx.moveTo(screen[focus.id][0], screen[focus.id][1]);
          ctx.lineTo(screen[m][0], screen[m][1]);
        }
        ctx.globalAlpha = 0.75;
        ctx.strokeStyle = c.accent;
        ctx.stroke();
      }

      // Nodes: a soft halo for hubs, then the dots – batched by colour, highlight and shimmer phase.
      const scale = Math.min(1.8, Math.max(0.8, Math.sqrt(k)));
      const groups = new Map<number, GalaxyNode[]>();
      for (const n of nodes) {
        const [x, y] = screen[n.id];
        if (x < -20 || y < -20 || x > w + 20 || y > h + 20) continue;
        const phase = Math.floor((n.phase / (Math.PI * 2)) * 4) & 3;
        const key = n.tone * 8 + (lit(n) ? 4 : 0) + phase;
        const list = groups.get(key);
        if (list) list.push(n);
        else groups.set(key, [n]);
      }
      for (const [key, list] of groups) {
        const tone = key >> 3;
        const on = (key & 4) !== 0;
        const shimmer = reduced.matches ? 1 : 0.85 + 0.15 * Math.sin(t * 1.3 + ((key & 3) + 0.5) * (Math.PI / 2));
        ctx.fillStyle = c.tones[tone];
        const hubs = list.filter((n) => n.hub);
        if (hubs.length) {
          ctx.globalAlpha = (on ? 0.22 : 0.06) * shimmer;
          ctx.beginPath();
          for (const n of hubs) {
            const r = n.size * scale * (n === focus ? 1.5 : 1) * 3 * pop(n.id);
            ctx.moveTo(screen[n.id][0] + r, screen[n.id][1]);
            ctx.arc(screen[n.id][0], screen[n.id][1], r, 0, Math.PI * 2);
          }
          ctx.fill();
        }
        ctx.globalAlpha = (on ? 0.95 : 0.3) * shimmer;
        ctx.beginPath();
        for (const n of list) {
          const r = n.size * scale * (n === focus ? 1.5 : 1) * pop(n.id);
          ctx.moveTo(screen[n.id][0] + r, screen[n.id][1]);
          ctx.arc(screen[n.id][0], screen[n.id][1], r, 0, Math.PI * 2);
        }
        ctx.fill();
      }
      // A ring spreads round every new node; removed nodes shrink and fade.
      if (births.size) {
        ctx.strokeStyle = c.accent;
        ctx.lineWidth = 1.5;
        for (const [id, start] of births) {
          const p = (clock - start) / RING_MS;
          if (p >= 1 || p < 0 || !nodes[id]) continue;
          const [x, y] = screen[id];
          ctx.globalAlpha = 0.8 * (1 - p);
          ctx.beginPath();
          ctx.arc(x, y, nodes[id].size * scale + 4 + easeOut(p) * 26, 0, Math.PI * 2);
          ctx.stroke();
        }
      }
      for (const g of ghosts) {
        const p = 1 - ghostAlpha(g.start);
        const [x, y] = ghostAt.get(nodeKey(g.node))!;
        ctx.globalAlpha = 0.9 * (1 - p);
        ctx.fillStyle = c.tones[g.node.tone];
        ctx.beginPath();
        ctx.arc(x, y, Math.max(0.1, g.node.size * scale * (1 - 0.7 * p)), 0, Math.PI * 2);
        ctx.fill();
      }

      // Names when zoomed in (hubs first), the hovered node and its neighbours always; new nodes for a moment.
      const all = Math.min(1, Math.max(0, (k - LABELS_FROM) / 0.35));
      const hubLabels = hubLabelsFrom <= 0 ? 1 : Math.min(1, Math.max(0, (k - hubLabelsFrom) / 0.3));
      const folderLabels = Math.min(1, Math.max(0, (k - HUB_LABELS_FROM) / 0.3));
      if (all > 0.01 || hubLabels > 0.01 || folderLabels > 0.01 || focus || births.size || ghosts.length) {
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        let font = '';
        // No names behind the card: they would shine through its glass and mix with the form.
        const card = canvas.parentElement?.querySelector(hideBehind)?.getBoundingClientRect();
        const origin = card ? canvas.getBoundingClientRect() : null;
        for (const n of nodes) {
          const shown = n === focus ? 1 : near?.has(n.id) ? Math.max(0.85, all) : n.hub ? Math.max(hubLabels, all, glow) : n.folder ? Math.max(folderLabels, all) : all;
          const a = births.size ? Math.max(shown, newName(n.id)) : shown;
          if (a <= 0.01) continue;
          const [x, y] = screen[n.id];
          if (x < -80 || y < -20 || x > w + 80 || y > h + 20) continue;
          if (card && origin) {
            const ly = y + n.size * scale + 5;
            const half = n.label.length * 3.6;
            if (x + half > card.left - origin.left && x - half < card.right - origin.left && ly + 14 > card.top - origin.top && ly < card.bottom - origin.top) continue;
          }
          ctx.globalAlpha = a * (lit(n) ? 1 : 0.4);
          const f = `${n.hub ? '600 13px' : '12px'} ${c.font}`;
          if (f !== font) ctx.font = font = f;
          const ly = y + n.size * scale + 5;
          // Names on the glowing core (and of hubs) get a soft rim of the page colour, else they vanish in the glow.
          const inCore = n.r < CORE_R * 1.6;
          if (n.hub || inCore || n === focus) {
            ctx.lineJoin = 'round';
            ctx.lineWidth = 3;
            ctx.strokeStyle = c.dark ? 'rgba(16, 16, 24, 0.75)' : 'rgba(255, 255, 255, 0.85)';
            ctx.strokeText(n.label, x, ly);
          }
          ctx.fillStyle = n === focus || (inCore && c.dark) ? c.text : c.dark ? 'rgba(235, 235, 245, 0.85)' : 'rgba(30, 32, 40, 0.85)';
          ctx.fillText(n.label, x, ly);
        }
        // A removed node's name fades with it.
        for (const g of ghosts) {
          const [x, y] = ghostAt.get(nodeKey(g.node))!;
          const f = `${g.node.hub ? '600 13px' : '12px'} ${c.font}`;
          if (f !== font) ctx.font = font = f;
          ctx.globalAlpha = 0.7 * ghostAlpha(g.start);
          ctx.fillStyle = c.muted;
          ctx.fillText(g.node.label, x, y + g.node.size * scale + 5);
        }
      }
      ctx.globalAlpha = 1;
    };

    let spunLast = latest.current.spinning;
    const frame = (now: number) => {
      if (document.hidden) {
        raf = 0;
        return;
      }
      raf = requestAnimationFrame(frame);
      clock = now;
      if (sizeAnim) {
        const p = Math.min(1, (now - sizeAnim.start) / SIZE_MS);
        curSize = sizeAnim.from + (sizeAnim.to - sizeAnim.from) * ease(p);
        unit = baseUnit * curSize;
        // The starting view follows the size (unless the visitor moved it).
        if (atBase && !move) Object.assign(view, startView(modeRef.current));
        backFor = '';
        if (p >= 1) sizeAnim = null;
        dirty = true;
      }
      if (dustSwap) {
        // The dust fades out, is swapped and fades in again.
        const p = Math.min(1, (now - dustSwap.start) / (FADE_MS * 1.2));
        if (p >= 0.5 && !dustSwap.swapped) {
          dustSwap.swapped = true;
          swapDust();
        }
        dustCanvas.style.opacity = String(Math.abs(1 - 2 * p));
        if (p >= 1) {
          dustSwap = null;
          dustCanvas.style.opacity = '';
        }
        dirty = true;
      }
      if (now < animUntil) dirty = true;
      else if (births.size) births.clear();
      if (move) {
        const p = Math.min(1, (now - move.start) / VIEW_MS);
        const e = p < 0.5 ? 4 * p * p * p : 1 - (-2 * p + 2) ** 3 / 2;
        // Zoom geometrically, so the move feels even; the offset follows the zoom.
        view.k = move.from.k * (move.to.k / move.from.k) ** e;
        view.x = move.from.x + (move.to.x - move.from.x) * e;
        view.y = move.from.y + (move.to.y - move.from.y) * e;
        if (p >= 1) move = null;
        poke();
      }
      if (latest.current.spinning !== spunLast) {
        spunLast = latest.current.spinning;
        dirty = true;
      }
      const busy = now < busyUntil || now < animUntil || !!drag || !!pinch || !settled;
      // Standing still (reduced motion, rotation held) and nothing to show: skip. Idle: every other frame is enough.
      if ((reduced.matches || !spunLast) && !busy && !dirty) {
        last = now;
        return;
      }
      if (!busy && !dirty && now - last < IDLE_MS - 2) return;
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      dirty = false;
      if (cursor && !drag && !pinch) {
        const next = pick(cursor.x, cursor.y);
        if (next !== hover) {
          hover = next;
          canvas.dataset.hover = hover?.label ?? '';
          setCursor();
        }
      }
      step(dt);
      draw();
    };

    /* ---------------- input ---------------- */
    const setCursor = () => (canvas.style.cursor = drag?.node ? 'grabbing' : drag ? 'grabbing' : hover ? 'grab' : 'default');
    const zoomAt = (sx: number, sy: number, k: number) => {
      atBase = false;
      move = null;
      // A galaxy larger than the room may be zoomed out until it is whole again.
      const next = Math.min(latest.current.maxZoom, Math.max(0.6 / Math.max(1, curSize), k));
      const [wx, wy] = toWorld(sx, sy);
      view.k = next;
      view.x = sx - w / 2 - wx * next;
      view.y = sy - h / 2 - wy * next;
    };
    const onDown = (e: PointerEvent) => {
      poke();
      const [sx, sy] = local(e);
      pointers.set(e.pointerId, { x: sx, y: sy });
      canvas.setPointerCapture(e.pointerId);
      if (pointers.size === 2) {
        const [p, q] = [...pointers.values()];
        pinch = { d: Math.hypot(p.x - q.x, p.y - q.y), k: view.k };
        drag = null;
        return;
      }
      const node = pick(sx, sy);
      drag = { node, id: e.pointerId, sx, sy, x0: sx, y0: sy, vx: view.x, vy: view.y, moved: false };
      hover = node;
      setCursor();
    };
    const onMove = (e: PointerEvent) => {
      poke();
      const [sx, sy] = local(e);
      cursor = e.pointerType === 'mouse' ? { x: sx, y: sy } : null;
      if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: sx, y: sy });
      if (pinch && pointers.size === 2) {
        const [p, q] = [...pointers.values()];
        zoomAt((p.x + q.x) / 2, (p.y + q.y) / 2, pinch.k * (Math.hypot(p.x - q.x, p.y - q.y) / Math.max(1, pinch.d)));
        return;
      }
      if (drag && drag.id === e.pointerId) {
        if (!drag.node) {
          atBase = false;
          move = null;
          view.x = drag.vx + (sx - drag.sx);
          view.y = drag.vy + (sy - drag.sy);
        } else {
          drag.sx = sx;
          drag.sy = sy;
        }
        if (Math.hypot(sx - drag.x0, sy - drag.y0) > 4) drag.moved = true;
        return;
      }
      hover = pick(sx, sy);
      canvas.dataset.hover = hover?.label ?? '';
      setCursor();
    };
    const onUp = (e: PointerEvent) => {
      poke();
      pointers.delete(e.pointerId);
      if (e.type === 'pointercancel') cursor = null;
      if (pointers.size < 2) pinch = null;
      if (drag?.id === e.pointerId) {
        // A click (no drag) on a node opens what it stands for.
        if (e.type === 'pointerup' && !drag.moved && drag.node && !pinch) activateRef.current?.(drag.node);
        drag = null;
      }
      setCursor();
    };
    const onWheel = (e: WheelEvent) => {
      poke();
      e.preventDefault();
      const [sx, sy] = local(e);
      zoomAt(sx, sy, view.k * Math.exp(-e.deltaY * 0.0015));
    };
    const onDouble = () => goTo(modeRef.current);
    const onLeave = () => {
      poke();
      cursor = null;
      if (!drag) hover = null;
      setCursor();
    };

    // Theme and accent changes (settings, system appearance) are picked up right away.
    const refresh = () => {
      colors = readColors();
      sprites = makeSprites(colors);
      glows = makeGlows(colors);
      applyLook();
      dirty = true;
    };
    const mo = new MutationObserver(refresh);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-color-scheme', 'data-app-theme', 'style', 'class'] });
    const scheme = window.matchMedia('(prefers-color-scheme: dark)');
    scheme.addEventListener('change', refresh);
    const onVis = () => {
      if (!document.hidden && !raf) {
        last = performance.now();
        dirty = true;
        raf = requestAnimationFrame(frame);
      }
    };
    document.addEventListener('visibilitychange', onVis);
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    resize();
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onUp);
    canvas.addEventListener('pointerleave', onLeave);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('dblclick', onDouble);
    // For the end-to-end tests: where the nodes are on screen (no globals).
    (canvas as unknown as { galaxyNodes: () => { label: string; x: number; y: number }[] }).galaxyNodes = () =>
      nodes.map((n) => {
        const [x, y] = toScreen(state[n.id].x, state[n.id].y);
        const b = canvas.getBoundingClientRect();
        return { label: n.label, x: x + b.left, y: y + b.top };
      });
    (canvas as unknown as { galaxyView: () => { x: number; y: number; k: number } }).galaxyView = () => ({ ...view });
    (canvas as unknown as { galaxyVaultGlow: () => number }).galaxyVaultGlow = () => vaultGlow;
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      gpu?.dispose();
      dustCanvas.removeEventListener('webglcontextlost', onLost);
      dustCanvas.removeEventListener('webglcontextrestored', onRestored);
      mo.disconnect();
      ro.disconnect();
      scheme.removeEventListener('change', refresh);
      document.removeEventListener('visibilitychange', onVis);
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
      canvas.removeEventListener('pointerleave', onLeave);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('dblclick', onDouble);
      setModeRef.current = null;
      applyRef.current = null;
    };
  }, [lowPerf, hideBehind, hubLabelsFrom, glGen]);

  useEffect(() => {
    applyRef.current?.(galaxy, size);
  }, [galaxy, size]);

  return (
    <>
      <canvas ref={backRef} className="galaxy-layer" aria-hidden="true" />
      {/* A fresh element per mode: switching the low performance mode never reuses a canvas whose context is gone. */}
      <canvas key={`${lowPerf ? 'low' : 'gl'}-${glGen}`} ref={dustRef} className="galaxy-layer" aria-hidden="true" />
      <canvas ref={ref} className="galaxy-canvas" aria-hidden="true" data-shape={shape} data-size={size} data-low-perf={lowPerf ? '' : undefined} />
    </>
  );
}
