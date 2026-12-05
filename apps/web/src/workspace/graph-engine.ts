import type { BuiltGraph, GraphItem, GraphSettings, NodeColor } from './graph-model';

/*
 * 2.20: canvas, layout and interaction of the graph view (no external dependency). A force layout like Obsidian's:
 * repulsion between all nodes (pairwise for small graphs, Barnes-Hut above BH_FROM nodes), springs along the links and
 * a pull to the centre. It draws only while something moves, and not while the page is hidden. Positions stay when the
 * shown set changes (filter, local graph following another note); new nodes start next to a neighbour.
 */

export interface SimNode extends GraphItem {
  x: number;
  y: number;
  vx: number;
  vy: number;
  degree: number;
  depth: number;
  /** When it appeared (ms, performance clock): it grows in. */
  born: number;
}

/** From this many nodes the repulsion uses the Barnes-Hut tree instead of every pair. */
export const BH_FROM = 500;
const THETA2 = 0.81;
/** Pairs further apart than this (squared) do not push each other (the centre force keeps the graph together). */
const MAX_D2 = 300_000;
const ZOOM_MIN = 0.05;
const ZOOM_MAX = 4;

interface Quad {
  x: number;
  y: number;
  size: number;
  mass: number;
  cx: number;
  cy: number;
  node: SimNode | null;
  kids: (Quad | null)[] | null;
}

function quad(x: number, y: number, size: number): Quad {
  return { x, y, size, mass: 0, cx: 0, cy: 0, node: null, kids: null };
}

function insert(q: Quad, n: SimNode, depth: number) {
  q.cx = (q.cx * q.mass + n.x) / (q.mass + 1);
  q.cy = (q.cy * q.mass + n.y) / (q.mass + 1);
  q.mass++;
  if (!q.kids && !q.node) {
    q.node = n;
    return;
  }
  // Very close points (or a deep tree): they share the leaf, counted by mass.
  if (depth > 24) return;
  if (!q.kids) {
    q.kids = [null, null, null, null];
    const old = q.node!;
    q.node = null;
    place(q, old, depth);
  }
  place(q, n, depth);
}

function place(q: Quad, n: SimNode, depth: number) {
  const h = q.size / 2;
  const i = (n.x >= q.x + h ? 1 : 0) + (n.y >= q.y + h ? 2 : 0);
  let k = q.kids![i];
  if (!k) k = q.kids![i] = quad(q.x + (i & 1 ? h : 0), q.y + (i & 2 ? h : 0), h);
  insert(k, n, depth + 1);
}

/** Repulsion of every node by every other: pairwise, or approximated with a Barnes-Hut quadtree for large graphs. */
export function repel(nodes: SimNode[], strength: number, alpha: number) {
  if (strength <= 0 || nodes.length < 2) return;
  if (nodes.length < BH_FROM) {
    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i];
      for (let j = i + 1; j < nodes.length; j++) {
        const b = nodes[j];
        let dx = a.x - b.x;
        let dy = a.y - b.y;
        const d2 = dx * dx + dy * dy || 0.01;
        if (d2 > MAX_D2) continue;
        const d = Math.sqrt(d2);
        const f = (strength / d2) * alpha;
        dx /= d;
        dy /= d;
        a.vx += dx * f;
        a.vy += dy * f;
        b.vx -= dx * f;
        b.vy -= dy * f;
      }
    }
    return;
  }
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const n of nodes) {
    if (n.x < x0) x0 = n.x;
    if (n.y < y0) y0 = n.y;
    if (n.x > x1) x1 = n.x;
    if (n.y > y1) y1 = n.y;
  }
  const root = quad(x0 - 1, y0 - 1, Math.max(x1 - x0, y1 - y0) + 2);
  for (const n of nodes) insert(root, n, 0);
  const stack: Quad[] = [];
  for (const n of nodes) {
    stack.length = 0;
    stack.push(root);
    while (stack.length) {
      const q = stack.pop()!;
      if (q.node === n && !q.kids) continue;
      let dx = n.x - q.cx;
      let dy = n.y - q.cy;
      const d2 = dx * dx + dy * dy || 0.01;
      const far = q.size * q.size < THETA2 * d2;
      if (q.kids && !far) {
        for (const k of q.kids) if (k) stack.push(k);
        continue;
      }
      if (d2 > MAX_D2) continue;
      // A leaf holding this node and others at the same point: the others only.
      const mass = q.node === n ? q.mass - 1 : q.mass;
      if (mass <= 0) continue;
      const d = Math.sqrt(d2);
      const f = ((strength * mass) / d2) * alpha;
      dx /= d;
      dy /= d;
      n.vx += dx * f;
      n.vy += dy * f;
    }
  }
}

export interface EngineEdge {
  a: SimNode;
  b: SimNode;
  tag: boolean;
}

/** One step of the layout. Returns the next alpha (it cools down). */
export function simulate(nodes: SimNode[], edges: EngineEdge[], s: Pick<GraphSettings, 'center' | 'repel' | 'linkForce' | 'linkDist'>, alpha: number, fixed?: SimNode | null, pinned?: SimNode | null): number {
  repel(nodes, 140 * s.repel, alpha);
  const lf = 0.08 * s.linkForce;
  for (const { a, b, tag } of edges) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const d = Math.sqrt(dx * dx + dy * dy) || 1;
    const f = ((d - s.linkDist * (tag ? 0.8 : 1)) / d) * lf * alpha;
    a.vx += dx * f;
    a.vy += dy * f;
    b.vx -= dx * f;
    b.vy -= dy * f;
  }
  const cf = 0.008 * s.center;
  for (const n of nodes) {
    n.vx -= n.x * cf * alpha;
    n.vy -= n.y * cf * alpha;
    if (n === fixed) continue;
    // The note of a local graph glides to the middle and stays there.
    if (n === pinned) {
      n.x *= 0.85;
      n.y *= 0.85;
      n.vx = n.vy = 0;
      continue;
    }
    n.x += n.vx;
    n.y += n.vy;
    n.vx *= 0.6;
    n.vy *= 0.6;
  }
  return alpha * 0.985;
}

/** Radius of a node (world units). */
export function nodeRadius(n: Pick<SimNode, 'kind' | 'degree' | 'depth'>, s: Pick<GraphSettings, 'nodeSize' | 'sizeByLinks'>, local: boolean): number {
  if (n.kind === 'tag' || n.kind === 'ghost') return 4 * s.nodeSize;
  if (n.kind === 'attach') return 3.5 * s.nodeSize;
  const base = (local && n.depth === 0 ? 7 : 4) * s.nodeSize;
  return base + (s.sizeByLinks ? Math.sqrt(n.degree) * 1.8 * s.nodeSize : 0);
}

/**
 * New graph data on top of the nodes shown so far: nodes that stay keep their place, new ones start next to a
 * neighbour that was there (or around the centre). With a new centre note (local graph), the picture moves so that
 * the note comes to the middle from where it was.
 */
export function mergeNodes(prev: Map<string, SimNode>, built: BuiltGraph, now: number, rnd: () => number = Math.random): { nodes: SimNode[]; edges: EngineEdge[]; changed: boolean } {
  const centre = built.depthOf ? [...built.depthOf].find(([, d]) => d === 0)?.[0] : undefined;
  const was = centre ? prev.get(centre) : undefined;
  if (was && was.depth !== 0) {
    const { x: dx, y: dy } = was;
    for (const n of prev.values()) {
      n.x -= dx;
      n.y -= dy;
    }
  }
  const map = new Map<string, SimNode>();
  for (const it of built.items) {
    const depth = built.depthOf?.get(it.id) ?? 1;
    const old = prev.get(it.id);
    if (old) map.set(it.id, Object.assign(old, it, { degree: 0, depth }));
    else {
      const a = rnd() * Math.PI * 2;
      const r = depth === 0 ? 0 : 80 + rnd() * 160;
      map.set(it.id, { ...it, x: r ? Math.cos(a) * r : 0, y: r ? Math.sin(a) * r : 0, vx: 0, vy: 0, degree: 0, depth, born: now });
    }
  }
  const edges: EngineEdge[] = [];
  for (const e of built.edges) {
    const a = map.get(e.a);
    const b = map.get(e.b);
    if (!a || !b || a === b) continue;
    a.degree++;
    b.degree++;
    edges.push({ a, b, tag: e.tag });
  }
  // New nodes next to a neighbour that was shown already: the picture grows instead of jumping.
  const placed = new Set<SimNode>();
  for (const { a, b } of edges) {
    const [fresh, anchor] = !prev.has(a.id) && (prev.has(b.id) || placed.has(b)) ? [a, b] : !prev.has(b.id) && (prev.has(a.id) || placed.has(a)) ? [b, a] : [null, null];
    if (!fresh || !anchor || placed.has(fresh) || fresh.depth === 0) continue;
    placed.add(fresh);
    const ang = rnd() * Math.PI * 2;
    const r = 20 + rnd() * 30;
    fresh.x = anchor.x + Math.cos(ang) * r;
    fresh.y = anchor.y + Math.sin(ang) * r;
  }
  const nodes = [...map.values()];
  const changed = nodes.length !== prev.size || nodes.some((n) => !prev.has(n.id));
  return { nodes, edges, changed };
}

/** The next node from `from` in an arrow direction (keyboard): ahead in that direction, close and not far to the side. */
export function nextInDirection(nodes: readonly SimNode[], from: SimNode, key: string): SimNode | null {
  const dir = ({ ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, [number, number]>)[key];
  if (!dir) return null;
  let best: SimNode | null = null;
  let score = Infinity;
  for (const n of nodes) {
    if (n === from) continue;
    const dx = n.x - from.x;
    const dy = n.y - from.y;
    const along = dx * dir[0] + dy * dir[1];
    if (along <= 0) continue;
    const across = Math.abs(dx * dir[1] - dy * dir[0]);
    const sc = along + across * 2.2;
    if (sc < score) {
      score = sc;
      best = n;
    }
  }
  return best;
}

/* ------------------------------------------------------------------ */
/* The engine                                                          */
/* ------------------------------------------------------------------ */

export interface EngineCallbacks {
  onHover(n: SimNode | null): void;
  onOpen(n: SimNode, newTab: boolean): void;
  onContext(n: SimNode, clientX: number, clientY: number): void;
  /** Keyboard focus moved to a node (announce it). */
  onFocus(n: SimNode | null): void;
  /** Keys the view handles (L, G, /, ?, Escape). Returns true when handled. */
  onKey(e: KeyboardEvent, focused: SimNode | null): boolean;
}

interface Colors {
  bg: string;
  text: string;
  muted: string;
  faint: string;
  accent: string;
  success: string;
  font: string;
  pal: Record<string, string>;
}

const PALETTE_VARS: Record<string, string> = {
  purple: '--hl-purple-solid',
  blue: '--hl-blue-solid',
  orange: '--hl-orange-solid',
  green: '--hl-green-solid',
  red: '--hl-red-solid',
  yellow: '--hl-yellow-solid',
  pink: '#ec4899',
  teal: '#14b8a6',
};

export function readColors(): Colors {
  const cs = getComputedStyle(document.documentElement);
  const v = (n: string, fb = '#888') => (n.startsWith('--') ? cs.getPropertyValue(n).trim() || fb : n);
  return {
    bg: v('--bg', '#fff'),
    text: v('--text'),
    muted: v('--text-muted'),
    faint: v('--text-faint'),
    accent: v('--accent'),
    success: v('--success'),
    font: v('--font-ui', 'sans-serif'),
    pal: Object.fromEntries(Object.entries(PALETTE_VARS).map(([k, x]) => [k, v(x)])),
  };
}

export class GraphEngine {
  private ctx: CanvasRenderingContext2D;
  private view = { x: 0, y: 0, k: 1 };
  private byId = new Map<string, SimNode>();
  nodes: SimNode[] = [];
  private edges: EngineEdge[] = [];
  private adj = new Map<SimNode, Set<SimNode>>();
  private alpha = 1;
  private raf = 0;
  private hover: SimNode | null = null;
  focused: SimNode | null = null;
  private hf = 0;
  private drag: { node: SimNode | null; sx: number; sy: number; vx: number; vy: number; moved: boolean } | null = null;
  private pointers = new Map<number, { x: number; y: number }>();
  private pinch: { d: number; k: number; cx: number; cy: number; vx: number; vy: number } | null = null;
  private tween: { t0: number; x0: number; y0: number; k0: number; x1: number; y1: number; k1: number } | null = null;
  private colors: Colors;
  private local = false;
  private active: string | null = null;
  private colorOf: (n: SimNode) => NodeColor = () => 'muted';
  private s: GraphSettings;
  private first = true;
  private cleanup: (() => void)[] = [];
  /** Space taken by the floating cards on each side (px), for `fit`. */
  insets: (() => { top: number; right: number; bottom: number; left: number }) | null = null;

  constructor(
    private canvas: HTMLCanvasElement,
    private card: HTMLElement | null,
    s: GraphSettings,
    private cb: EngineCallbacks,
  ) {
    this.ctx = canvas.getContext('2d')!;
    this.s = s;
    this.colors = readColors();
    const on = (el: HTMLElement | Document | Window, type: string, fn: (e: any) => void, opts?: AddEventListenerOptions) => {
      el.addEventListener(type, fn, opts);
      this.cleanup.push(() => el.removeEventListener(type, fn, opts));
    };
    on(canvas, 'pointerdown', (e: PointerEvent) => this.onDown(e));
    on(canvas, 'pointermove', (e: PointerEvent) => this.onMove(e));
    on(canvas, 'pointerup', (e: PointerEvent) => this.onUp(e));
    on(canvas, 'pointercancel', (e: PointerEvent) => this.onUp(e, true));
    on(canvas, 'pointerleave', () => !this.drag && this.setHover(null));
    on(canvas, 'auxclick', (e: MouseEvent) => {
      if (e.button !== 1) return;
      const n = this.pick(e.clientX, e.clientY);
      if (n) {
        e.preventDefault();
        cb.onOpen(n, true);
      }
    });
    // Middle click must not start the browser's autoscroll.
    on(canvas, 'mousedown', (e: MouseEvent) => e.button === 1 && e.preventDefault());
    on(canvas, 'wheel', (e: WheelEvent) => this.onWheel(e), { passive: false });
    on(canvas, 'contextmenu', (e: MouseEvent) => {
      const n = this.pick(e.clientX, e.clientY);
      e.preventDefault();
      if (!n) return;
      this.setHover(null);
      cb.onContext(n, e.clientX, e.clientY);
    });
    on(canvas, 'keydown', (e: KeyboardEvent) => this.onKey(e));
    on(canvas, 'blur', () => {
      if (!this.focused) return;
      this.focused = null;
      this.setHover(null);
      cb.onFocus(null);
    });
    on(document, 'visibilitychange', () => (document.hidden ? this.stop() : this.kick()));
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => this.resize()) : null;
    ro?.observe(canvas);
    this.cleanup.push(() => ro?.disconnect());
    // Light/dark switched (attribute, or the system with the theme "system"): new colours.
    const recolor = () => {
      this.colors = readColors();
      this.kick();
    };
    const mo = new MutationObserver(recolor);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme', 'data-color-scheme', 'data-app-theme', 'style'] });
    this.cleanup.push(() => mo.disconnect());
    const dark = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;
    dark?.addEventListener('change', recolor);
    this.cleanup.push(() => dark?.removeEventListener('change', recolor));
    this.resize();
  }

  destroy() {
    this.stop();
    for (const c of this.cleanup) c();
    this.cleanup = [];
  }

  private stop() {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  kick = () => {
    if (!this.raf && !document.hidden) this.raf = requestAnimationFrame(this.step);
  };

  private resize() {
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.max(1, Math.round(this.canvas.clientWidth * dpr));
    this.canvas.height = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.kick();
  }

  setSettings(s: GraphSettings) {
    const forces = s.center !== this.s.center || s.repel !== this.s.repel || s.linkForce !== this.s.linkForce || s.linkDist !== this.s.linkDist;
    this.s = s;
    if (forces) this.alpha = Math.max(this.alpha, 0.7);
    this.kick();
  }

  setColorFn(fn: (n: SimNode) => NodeColor) {
    this.colorOf = fn;
    this.kick();
  }

  setGraph(built: BuiltGraph, opts: { local: boolean; active: string | null }) {
    this.local = opts.local;
    this.active = opts.active;
    const now = performance.now();
    const m = mergeNodes(this.byId, built, now);
    this.nodes = m.nodes;
    this.edges = m.edges;
    this.byId = new Map(m.nodes.map((n) => [n.id, n]));
    this.adj = new Map(m.nodes.map((n) => [n, new Set<SimNode>()]));
    for (const { a, b } of m.edges) {
      this.adj.get(a)!.add(b);
      this.adj.get(b)!.add(a);
    }
    if (this.hover && !this.byId.has(this.hover.id)) this.setHover(null);
    if (this.focused && !this.byId.has(this.focused.id)) {
      this.focused = null;
      this.cb.onFocus(null);
    }
    if (this.first && this.nodes.length) {
      // The first picture settles before it is shown (within a time budget), then fits the canvas.
      this.first = false;
      for (const n of this.nodes) n.born = -1e9;
      const t0 = performance.now();
      for (let i = 0; i < 300 && performance.now() - t0 < 160; i++) this.alpha = simulate(this.nodes, this.edges, this.s, this.alpha, null, this.pinned());
      this.alpha = Math.max(this.alpha, 0.3);
      this.fit(false);
    } else if (m.changed) this.alpha = Math.max(this.alpha, 0.6);
    this.kick();
  }

  /** A node shown by id. */
  node(id: string): SimNode | undefined {
    return this.byId.get(id);
  }

  neighbours(n: SimNode): number {
    return this.adj.get(n)?.size ?? 0;
  }

  private pinned(): SimNode | null {
    return this.local ? (this.nodes.find((n) => n.depth === 0) ?? null) : null;
  }

  private toWorld(cx: number, cy: number) {
    const r = this.canvas.getBoundingClientRect();
    return { x: (cx - r.left - r.width / 2 - this.view.x) / this.view.k, y: (cy - r.top - r.height / 2 - this.view.y) / this.view.k };
  }

  toScreen(n: { x: number; y: number }) {
    return { x: this.canvas.clientWidth / 2 + this.view.x + n.x * this.view.k, y: this.canvas.clientHeight / 2 + this.view.y + n.y * this.view.k };
  }

  private radius(n: SimNode) {
    return nodeRadius(n, this.s, this.local);
  }

  private pick(cx: number, cy: number): SimNode | null {
    const p = this.toWorld(cx, cy);
    let best: SimNode | null = null;
    let bd = Infinity;
    for (const n of this.nodes) {
      const d = (n.x - p.x) ** 2 + (n.y - p.y) ** 2;
      const r = this.radius(n) + 6 / this.view.k;
      if (d < r * r && d < bd) {
        best = n;
        bd = d;
      }
    }
    return best;
  }

  private setHover(n: SimNode | null) {
    if (n === this.hover) return;
    this.hover = n;
    this.canvas.classList.toggle('on-node', !!n);
    this.cb.onHover(n);
    this.placeCard();
    this.kick();
  }

  private placeCard() {
    const card = this.card;
    if (!card || !this.hover) return;
    const s = this.toScreen(this.hover);
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    const cw = card.offsetWidth || 240;
    const ch = card.offsetHeight || 120;
    let x = s.x + 14;
    let y = s.y + 14;
    if (x + cw > w - 8) x = s.x - cw - 14;
    if (y + ch > h - 8) y = s.y - ch - 14;
    card.style.left = `${Math.max(8, x)}px`;
    card.style.top = `${Math.max(8, y)}px`;
  }

  private onDown(e: PointerEvent) {
    this.canvas.setPointerCapture?.(e.pointerId);
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.pointers.size === 2) {
      const [p1, p2] = [...this.pointers.values()];
      this.pinch = { d: Math.hypot(p1.x - p2.x, p1.y - p2.y) || 1, k: this.view.k, cx: (p1.x + p2.x) / 2, cy: (p1.y + p2.y) / 2, vx: this.view.x, vy: this.view.y };
      this.drag = null;
      return;
    }
    if (e.button !== 0) return;
    this.drag = { node: this.pick(e.clientX, e.clientY), sx: e.clientX, sy: e.clientY, vx: this.view.x, vy: this.view.y, moved: false };
    this.tween = null;
  }

  private onMove(e: PointerEvent) {
    if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.pinch && this.pointers.size === 2) {
      // Pinch: zoom around the point between the fingers, move with them.
      const [p1, p2] = [...this.pointers.values()];
      const d = Math.hypot(p1.x - p2.x, p1.y - p2.y);
      const cx = (p1.x + p2.x) / 2;
      const cy = (p1.y + p2.y) / 2;
      const r = this.canvas.getBoundingClientRect();
      const mx = this.pinch.cx - r.left - r.width / 2;
      const my = this.pinch.cy - r.top - r.height / 2;
      const k1 = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, this.pinch.k * (d / this.pinch.d)));
      this.view.x = mx - ((mx - this.pinch.vx) * k1) / this.pinch.k + (cx - this.pinch.cx);
      this.view.y = my - ((my - this.pinch.vy) * k1) / this.pinch.k + (cy - this.pinch.cy);
      this.view.k = k1;
      this.placeCard();
      this.kick();
      return;
    }
    const drag = this.drag;
    if (!drag) {
      if (e.pointerType !== 'touch') this.setHover(this.pick(e.clientX, e.clientY));
      return;
    }
    if (Math.abs(e.clientX - drag.sx) + Math.abs(e.clientY - drag.sy) > 4) {
      drag.moved = true;
      this.canvas.classList.add('dragging');
    }
    if (!drag.moved) return;
    if (drag.node) {
      const p = this.toWorld(e.clientX, e.clientY);
      drag.node.x = p.x;
      drag.node.y = p.y;
      drag.node.vx = drag.node.vy = 0;
      this.alpha = Math.max(this.alpha, 0.3);
      this.placeCard();
    } else {
      this.view.x = drag.vx + e.clientX - drag.sx;
      this.view.y = drag.vy + e.clientY - drag.sy;
      if (this.hover) this.setHover(null);
    }
    this.kick();
  }

  private onUp(e: PointerEvent, cancel = false) {
    this.pointers.delete(e.pointerId);
    if (this.pinch) {
      if (this.pointers.size < 2) this.pinch = null;
      this.drag = null;
      return;
    }
    this.canvas.classList.remove('dragging');
    const d = this.drag;
    this.drag = null;
    if (!cancel && d && !d.moved && d.node) this.cb.onOpen(d.node, e.ctrlKey || e.metaKey);
    this.kick();
  }

  private onWheel(e: WheelEvent) {
    e.preventDefault();
    this.tween = null;
    const r = this.canvas.getBoundingClientRect();
    const mx = e.clientX - r.left - r.width / 2;
    const my = e.clientY - r.top - r.height / 2;
    // Trackpad pinch arrives as a wheel with Ctrl: a little stronger.
    const k1 = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, this.view.k * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015))));
    this.view.x = mx - ((mx - this.view.x) * k1) / this.view.k;
    this.view.y = my - ((my - this.view.y) * k1) / this.view.k;
    this.view.k = k1;
    this.placeCard();
    this.kick();
  }

  private onKey(e: KeyboardEvent) {
    if (e.altKey) return;
    const k = e.key;
    if (k.startsWith('Arrow')) {
      e.preventDefault();
      const from = this.focused ?? (this.active ? this.byId.get(this.active) : undefined) ?? this.pinned() ?? this.nodes[0];
      if (!from) return;
      if (!this.focused) this.focused = from;
      else this.focused = nextInDirection(this.nodes, from, k) ?? from;
      this.setHover(this.focused);
      this.cb.onFocus(this.focused);
      this.ensureVisible(this.focused);
      this.kick();
      return;
    }
    if (k === 'Enter' && this.focused) {
      e.preventDefault();
      this.cb.onOpen(this.focused, e.ctrlKey || e.metaKey);
      return;
    }
    if ((k === 'ContextMenu' || (k === 'F10' && e.shiftKey)) && this.focused) {
      e.preventDefault();
      const p = this.toScreen(this.focused);
      const r = this.canvas.getBoundingClientRect();
      this.cb.onContext(this.focused, r.left + p.x, r.top + p.y);
      return;
    }
    if (e.ctrlKey || e.metaKey) return;
    if (k === '+' || k === '=') return e.preventDefault(), this.zoomBy(1.25);
    if (k === '-') return e.preventDefault(), this.zoomBy(0.8);
    if (k === 'f' || k === 'F' || k === '0') return e.preventDefault(), this.fit();
    if (this.cb.onKey(e, this.focused)) {
      e.preventDefault();
      return;
    }
    if (k === 'Escape' && this.focused) {
      this.focused = null;
      this.setHover(null);
      this.cb.onFocus(null);
      this.kick();
    }
  }

  private ensureVisible(n: SimNode) {
    const s = this.toScreen(n);
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (s.x < 40 || s.y < 40 || s.x > w - 40 || s.y > h - 40) this.tweenTo(-n.x * this.view.k, -n.y * this.view.k, this.view.k);
  }

  private tweenTo(x1: number, y1: number, k1: number) {
    this.tween = { t0: performance.now(), x0: this.view.x, y0: this.view.y, k0: this.view.k, x1, y1, k1 };
    this.kick();
  }

  zoomBy(f: number) {
    const k1 = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, this.view.k * f));
    this.tweenTo((this.view.x * k1) / this.view.k, (this.view.y * k1) / this.view.k, k1);
  }

  /** Fits every node into the canvas (with room for the floating cards). */
  fit(animate = true) {
    if (!this.nodes.length) return;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const n of this.nodes) {
      x0 = Math.min(x0, n.x);
      y0 = Math.min(y0, n.y);
      x1 = Math.max(x1, n.x);
      y1 = Math.max(y1, n.y);
    }
    const w = this.canvas.clientWidth || 600;
    const h = this.canvas.clientHeight || 400;
    // The free part of the canvas: the floating cards (tools, open settings, legend) are left out when there is room.
    const ins = this.insets?.() ?? { top: 0, right: 0, bottom: 0, left: 0 };
    const pad = 40;
    let { top, right, bottom, left } = ins;
    if (w - left - right < w * 0.5) left = right = 0;
    if (h - top - bottom < h * 0.5) top = bottom = 0;
    const fw = Math.max(40, w - left - right - pad * 2);
    const fh = Math.max(40, h - top - bottom - pad * 2);
    const k = Math.min(2.2, Math.max(ZOOM_MIN, Math.min(fw / Math.max(1, x1 - x0), fh / Math.max(1, y1 - y0))));
    // Centre of the free part relative to the canvas centre.
    const cx = (left - right) / 2;
    const cy = (top - bottom) / 2;
    const tx = -((x0 + x1) / 2) * k + cx;
    const ty = -((y0 + y1) / 2) * k + cy;
    if (animate) this.tweenTo(tx, ty, k);
    else {
      this.view = { x: tx, y: ty, k };
      this.kick();
    }
  }

  /** The picture as PNG (background included). */
  toBlob(): Promise<Blob | null> {
    const c = document.createElement('canvas');
    c.width = this.canvas.width;
    c.height = this.canvas.height;
    const g = c.getContext('2d')!;
    g.fillStyle = this.colors.bg;
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(this.canvas, 0, 0);
    return new Promise((r) => c.toBlob(r, 'image/png'));
  }

  private step = (now: number) => {
    this.raf = 0;
    if (this.alpha > 0.004) this.alpha = simulate(this.nodes, this.edges, this.s, this.alpha, this.drag?.node ?? null, this.pinned());
    const target = this.hover ? 1 : 0;
    this.hf += (target - this.hf) * 0.25;
    if (Math.abs(target - this.hf) < 0.01) this.hf = target;
    const tw = this.tween;
    if (tw) {
      const p = Math.min(1, (now - tw.t0) / 320);
      const e = 1 - Math.pow(1 - p, 3);
      this.view.x = tw.x0 + (tw.x1 - tw.x0) * e;
      this.view.y = tw.y0 + (tw.y1 - tw.y0) * e;
      this.view.k = tw.k0 + (tw.k1 - tw.k0) * e;
      if (p >= 1) this.tween = null;
    }
    this.draw(now);
    if (this.hover) this.placeCard();
    const growing = this.nodes.length < 3000 && this.nodes.some((n) => now - n.born < 400);
    if (this.alpha > 0.004 || this.drag || this.tween || growing || (this.hf !== 0 && this.hf !== 1)) this.kick();
  };

  private draw(now: number) {
    const { ctx, view, colors: C, s } = this;
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    ctx.clearRect(0, 0, w, h);
    ctx.save();
    ctx.translate(w / 2 + view.x, h / 2 + view.y);
    ctx.scale(view.k, view.k);
    // The visible part of the world (with a margin): nodes and labels outside are not drawn.
    const m = 40 / view.k;
    const vx0 = (-w / 2 - view.x) / view.k - m;
    const vx1 = (w / 2 - view.x) / view.k + m;
    const vy0 = (-h / 2 - view.y) / view.k - m;
    const vy1 = (h / 2 - view.y) / view.k + m;
    const inView = (n: SimNode) => n.x >= vx0 && n.x <= vx1 && n.y >= vy0 && n.y <= vy1;
    const hover = this.hover;
    const nb = hover ? (this.adj.get(hover) ?? new Set<SimNode>()) : null;
    const lit = (n: SimNode) => !hover || n === hover || nb!.has(n);
    const hf = this.hf;
    const lw = s.linkWidth / view.k;

    // Links: the plain ones in two batched paths (solid, dashed), highlighted ones on top.
    const solid = new Path2D();
    const dashed = new Path2D();
    const hot: EngineEdge[] = [];
    for (const e of this.edges) {
      const { a, b } = e;
      if ((a.x < vx0 && b.x < vx0) || (a.x > vx1 && b.x > vx1) || (a.y < vy0 && b.y < vy0) || (a.y > vy1 && b.y > vy1)) continue;
      if ((hover && (a === hover || b === hover)) || (this.local && !hover && (a.depth === 0 || b.depth === 0))) {
        hot.push(e);
        continue;
      }
      const p = b.kind === 'ghost' || e.tag ? dashed : solid;
      p.moveTo(a.x, a.y);
      p.lineTo(b.x, b.y);
    }
    ctx.lineWidth = lw;
    ctx.strokeStyle = C.faint;
    ctx.globalAlpha = 0.35 * (1 - 0.7 * hf);
    ctx.stroke(solid);
    ctx.setLineDash([3 / view.k, 3 / view.k]);
    ctx.globalAlpha = 0.25 * (1 - 0.7 * hf);
    ctx.stroke(dashed);
    ctx.setLineDash([]);
    for (const e of hot) {
      const hl = !!hover;
      ctx.strokeStyle = C.accent;
      ctx.globalAlpha = hl ? 0.9 : 0.6;
      ctx.lineWidth = hl ? lw * 1.6 : lw;
      ctx.setLineDash(e.b.kind === 'ghost' || e.tag ? [3 / view.k, 3 / view.k] : []);
      ctx.beginPath();
      ctx.moveTo(e.a.x, e.a.y);
      ctx.lineTo(e.b.x, e.b.y);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    if (s.arrows) {
      for (const e of this.edges) {
        if (e.tag || !inView(e.b)) continue;
        const { a, b } = e;
        const isHot = hot.includes(e);
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d = Math.hypot(dx, dy) || 1;
        const r = this.radius(b) + 2;
        const sz = Math.max(4, 5 * s.linkWidth) / Math.max(view.k, 0.6);
        const ux = dx / d;
        const uy = dy / d;
        const tx = b.x - ux * r;
        const ty = b.y - uy * r;
        ctx.fillStyle = isHot ? C.accent : C.faint;
        ctx.globalAlpha = isHot ? 0.9 : 0.5 * (1 - 0.7 * hf);
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(tx - ux * sz - uy * sz * 0.55, ty - uy * sz + ux * sz * 0.55);
        ctx.lineTo(tx - ux * sz + uy * sz * 0.55, ty - uy * sz - ux * sz * 0.55);
        ctx.closePath();
        ctx.fill();
      }
    }

    // Nodes and labels.
    const thr = 1.15 + s.fade * 0.6;
    const labelAlpha = Math.max(0, Math.min(1, (view.k - thr) / 0.35 + 1));
    const fontPx = 12 / Math.max(view.k, 0.75);
    const many = this.nodes.length;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.lineJoin = 'round';
    for (const n of this.nodes) {
      if (!inView(n)) continue;
      const grow = Math.min(1, (now - n.born) / 300 + 0.2);
      const r = this.radius(n) * grow;
      const isActive = n.id === this.active;
      const l = lit(n);
      ctx.globalAlpha = l ? (this.local && n.depth >= 2 && !hover ? 0.7 : 1) : 1 - 0.82 * hf;
      const key = this.colorOf(n);
      const col = n === hover ? C.accent : key === 'tag' ? C.success : key === 'attach' ? C.faint : key === 'muted' || key === 'ghost' ? C.muted : C.pal[key];
      ctx.beginPath();
      if (n.kind === 'attach') {
        const sq = r * 1.7;
        ctx.rect(n.x - sq / 2, n.y - sq / 2, sq, sq);
      } else if (n.kind === 'tag') {
        const q = r * 1.25;
        ctx.moveTo(n.x, n.y - q);
        ctx.lineTo(n.x + q, n.y);
        ctx.lineTo(n.x, n.y + q);
        ctx.lineTo(n.x - q, n.y);
        ctx.closePath();
      } else ctx.arc(n.x, n.y, r, 0, Math.PI * 2);
      if (n.kind === 'ghost') {
        ctx.fillStyle = C.bg;
        ctx.fill();
        ctx.strokeStyle = n === hover ? C.accent : C.faint;
        ctx.lineWidth = 1.4 / view.k;
        ctx.setLineDash([2.5 / view.k, 2 / view.k]);
        ctx.stroke();
        ctx.setLineDash([]);
      } else {
        ctx.fillStyle = col;
        ctx.fill();
        if (n.locked) {
          // Read-locked: a ring – its links stay hidden.
          ctx.strokeStyle = C.text;
          ctx.lineWidth = 1.2 / view.k;
          ctx.stroke();
        }
      }
      if (isActive) {
        ctx.beginPath();
        ctx.arc(n.x, n.y, r + 3.5 / view.k + 1, 0, Math.PI * 2);
        ctx.strokeStyle = C.accent;
        ctx.lineWidth = 2 / view.k;
        ctx.stroke();
      }
      if (n === this.focused) {
        ctx.beginPath();
        ctx.arc(n.x, n.y, r + 7 / view.k + 1, 0, Math.PI * 2);
        ctx.strokeStyle = C.accent;
        ctx.lineWidth = 1.5 / view.k;
        ctx.setLineDash([3 / view.k, 2 / view.k]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      const strong = n === hover || isActive || n === this.focused || (!!hover && nb!.has(n)) || (this.local && n.depth <= 1 && many < 40) || (n.degree >= 6 && view.k > 0.6 && many < 400);
      let la = strong ? 1 : labelAlpha;
      if (hover && !strong) la = Math.min(la, 1 - hf);
      if (!l) la *= 1 - 0.9 * hf;
      if (la > 0.02) {
        const base = ctx.globalAlpha;
        ctx.globalAlpha = Math.min(base, la);
        ctx.font = `${isActive || n === hover ? '600 ' : ''}${fontPx}px ${C.font}`;
        const y = n.y + r + 4 / Math.max(view.k, 0.75);
        ctx.lineWidth = 3 / Math.max(view.k, 0.75);
        ctx.strokeStyle = C.bg;
        ctx.strokeText(n.title, n.x, y);
        ctx.fillStyle = n === hover || isActive ? C.text : n.kind === 'ghost' ? C.faint : C.muted;
        ctx.fillText(n.title, n.x, y);
      }
    }
    ctx.restore();
    ctx.globalAlpha = 1;
  }
}
