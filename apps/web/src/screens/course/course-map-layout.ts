import { courseNodeKey, type CourseAreaDTO, type CourseLinkDTO, type CourseMapCourse, type CourseMapDTO, type CourseMapEnd } from '@vault/shared';

/**
 * The layout of the course map (2.28, C; focus since C-11, a path since C-12). Areas are categories; the map shows one
 * thing at a time:
 *
 * - `all` (overview): the areas as a path. Areas are placed by their step in the graph of areas (an area comes after
 *   the areas it builds on); areas without links between them form paths of their own. One thick arrow per pair of
 *   areas, with the number of links it stands for. Wide: the path runs to the right; narrow: downwards. Inside each
 *   block the courses as rows by their steps inside the area.
 * - `area` and `course`: the area in the middle with all its courses; on the left what leads into it (three columns,
 *   the nearest first), on the right where it leads. A course in focus: its foundations and follow-ups up to three
 *   links away by level (`fade`), the rest of the area faint for orientation.
 *
 * Cards keep their key across modes, so the map can glide from one arrangement to the next.
 */

export const NODE_W = 210;
export const NODE_H = 74;
/** A course as a row in an overview block. */
export const ROW_W = 250;
export const ROW_H = 30;
const SIB_GAP = 14;
const STEP_GAP = 34;
const ROW_SIB = 4;
const ROW_STEP = 12;
/** The left edge of an area block, where its links run. */
const GUTTER = 34;
const PAD = 18;
/** The area head (name, tools). */
const HEAD = 40;
/** Between the columns of the overview path and of a focus (the arrows run there). */
const PATH_GAP = 120;
const COL_GAP = 120;
/** Between areas of one step of the overview (wide: above each other; narrow: side by side). */
const AREA_GAP = 44;
/** Narrow overview: between two steps (the arrows run there). */
const ROW_GAP = 96;
/** Between two paths of the overview. */
const PATHS_GAP = 80;
const GROUP_HEAD = 28;
const GROUP_GAP = 18;
const CORNER = 8;

export type MapFocus = { kind: 'all' } | { kind: 'course'; key: string } | { kind: 'area'; id: string | null };
/** How near a card is to the focus: 0 the course itself, 1–3 links away, null the rest (faint). */
export type MapFade = 0 | 1 | 2 | 3 | null;

export interface MapNode {
  key: string;
  /** The course, or null for a planned topic. */
  course: CourseMapCourse | null;
  title: string;
  areaId: string | null;
  x: number;
  y: number;
  /** Its step inside its area. */
  col: number;
  /** A row in an overview block (`ROW_W` × `ROW_H`) instead of a card. */
  compact?: boolean;
  fade: MapFade;
  /** 2.30 (C-20): on the main path of its area (the longest chain), drawn straight down. */
  main?: boolean;
  /** 2.30: a branch, indented by its depth (narrower by the indent); 0 or absent on the main path. */
  depth?: number;
  /** The width when indented. */
  w?: number;
}
/** Links between one area and another, counted. */
export interface AreaIo {
  areaId: string | null;
  n: number;
}
export interface MapArea {
  id: string | null;
  area: CourseAreaDTO | null;
  x: number;
  y: number;
  w: number;
  h: number;
  into: AreaIo[];
  out: AreaIo[];
}
/** The name of an area above a group of cards (focus). */
export interface MapGroup {
  areaId: string | null;
  area: CourseAreaDTO | null;
  x: number;
  y: number;
  fade: MapFade;
}
export interface MapEdge {
  id: string;
  link: CourseLinkDTO;
  from: string;
  to: string;
  /** Joins two areas (drawn dashed). */
  across: boolean;
  d: string;
  /** The weaker end's level (the edge fades with it). */
  fade: MapFade;
  /** On the way to or from the course in focus. */
  focus?: boolean;
  /** 2.30 (C-20): a step of an area's main path, or a branch off a shared stem. */
  kind?: 'main' | 'branch';
  /** Hidden until a card at one of its ends is selected or under the pointer (a detour, a second foundation, a link across areas). */
  latent?: boolean;
}
/** Overview: one thick arrow from one area to another for all links between them. */
export interface MapAreaEdge {
  id: string;
  from: string | null;
  to: string | null;
  n: number;
  d: string;
  /** Where the number sits. */
  bx: number;
  by: number;
  /** The colour of the area it comes from (curved arrows are drawn in it). */
  color: string | null;
}
export interface MapLayout {
  focus: MapFocus;
  nodes: MapNode[];
  areas: MapArea[];
  groups: MapGroup[];
  edges: MapEdge[];
  areaEdges: MapAreaEdge[];
  /** Course focus: the longest learning path to the course (keys, the course last). */
  chain: string[];
  /** The arrows are curves (C-13; since 2.31, B the only style). */
  curved?: boolean;
  width: number;
  height: number;
}

export type MapBase = Omit<MapNode, 'x' | 'y' | 'col' | 'fade' | 'compact'>;
type Pt = [number, number];
type Link = { link: CourseLinkDTO; from: string; to: string };
/** `curve`: `pts` are the four points of one cubic Bézier, else the corners of a square path. */
type Raw = {
  l: Link;
  pts: Pt[];
  across: boolean;
  fade: MapFade;
  focus?: boolean;
  curve?: boolean;
  kind?: 'main' | 'branch';
  latent?: boolean;
};
type RawArea = {
  id: string;
  from: string | null;
  to: string | null;
  n: number;
  pts: Pt[];
  curve?: boolean;
  /** The colour when the area it comes from is not one of the layout's boxes (focus: a group beside the area). */
  color?: string | null;
};
type Side = 'L' | 'R';

/** The nodes: every course, and every planned topic a link names (in its own area, else that of the course it joins). */
export function mapNodes(map: CourseMapDTO): Map<string, MapBase> {
  const nodes = new Map<string, MapBase>();
  for (const c of map.courses) {
    const key = courseNodeKey({ vaultId: c.vaultId, title: c.name });
    nodes.set(key, { key, course: c, title: c.name, areaId: c.areaId });
  }
  const topicArea = new Map((map.topicAreas ?? []).map((t) => [t.key, t.areaId]));
  const known = new Set(map.areas.map((a) => a.id));
  const areaOf = (e: CourseMapEnd) => (e.vaultId ? (map.courses.find((c) => c.vaultId === e.vaultId)?.areaId ?? null) : (topicArea.get(courseNodeKey(e)) ?? null));
  for (const l of map.links) {
    for (const [e, other] of [
      [l.from, l.to],
      [l.to, l.from],
    ] as const) {
      const key = courseNodeKey(e);
      if (e.vaultId || nodes.has(key)) continue;
      const own = topicArea.get(key);
      nodes.set(key, {
        key,
        course: null,
        title: e.title,
        areaId: own && known.has(own) ? own : areaOf(other),
      });
    }
  }
  return nodes;
}

/** The longest chain of foundations of each key over the given pairs (cycles cut). */
function steps(keys: string[], pairs: [string, string][]): Map<string, number> {
  const inSet = new Set(keys);
  const preds = new Map<string, string[]>(keys.map((k) => [k, []]));
  for (const [a, b] of pairs) if (inSet.has(a) && inSet.has(b) && a !== b) preds.get(b)!.push(a);
  const out = new Map<string, number>();
  const visiting = new Set<string>();
  const depth = (k: string): number => {
    if (out.has(k)) return out.get(k)!;
    if (visiting.has(k)) return 0;
    visiting.add(k);
    const d = Math.max(-1, ...preds.get(k)!.map(depth)) + 1;
    visiting.delete(k);
    out.set(k, d);
    return d;
  };
  keys.forEach(depth);
  return out;
}

/** A path of horizontal and vertical runs with round corners. */
export function squarePath(pts: Pt[]): string {
  const p = pts.filter((q, i) => i === 0 || q[0] !== pts[i - 1][0] || q[1] !== pts[i - 1][1]);
  if (p.length < 2) return '';
  let d = `M${p[0][0]},${p[0][1]}`;
  for (let i = 1; i < p.length - 1; i++) {
    const [px, py] = p[i - 1];
    const [x, y] = p[i];
    const [nx, ny] = p[i + 1];
    const r = Math.min(CORNER, Math.hypot(x - px, y - py) / 2, Math.hypot(nx - x, ny - y) / 2);
    const ax = x - Math.sign(x - px) * r;
    const ay = y - Math.sign(y - py) * r;
    const bx = x + Math.sign(nx - x) * r;
    const by = y + Math.sign(ny - y) * r;
    d += ` L${ax},${ay} Q${x},${y} ${bx},${by}`;
  }
  const last = p[p.length - 1];
  return `${d} L${last[0]},${last[1]}`;
}

/** One cubic Bézier through four points (2.28, C-13: the curved arrows). */
export function curvePath(p: Pt[]): string {
  return `M${p[0][0]},${p[0][1]} C${p[1][0]},${p[1][1]} ${p[2][0]},${p[2][1]} ${p[3][0]},${p[3][1]}`;
}
/** The middle of a cubic Bézier (t = 0.5), where its number sits. */
const curveMid = (p: Pt[]): Pt => [(p[0][0] + 3 * p[1][0] + 3 * p[2][0] + p[3][0]) / 8, (p[0][1] + 3 * p[1][1] + 3 * p[2][1] + p[3][1]) / 8];
/** A control coordinate that brings a curve's middle to `to` (both ends at `from`). */
const reachTo = (from: number, to: number) => from + ((to - from) * 4) / 3;

interface Ctx {
  all: Map<string, MapBase>;
  links: Link[];
  /** Areas in order, "Ohne Bereich" (null) last. */
  order: (CourseAreaDTO | null)[];
  areaOf: (key: string) => string | null;
}

function context(map: CourseMapDTO): Ctx {
  const all = mapNodes(map);
  const links = map.links
    .map((link) => ({
      link,
      from: courseNodeKey(link.from),
      to: courseNodeKey(link.to),
    }))
    .filter((l) => all.has(l.from) && all.has(l.to) && l.from !== l.to);
  const known = new Set(map.areas.map((a) => a.id));
  const areaOf = (key: string) => {
    const a = all.get(key)?.areaId ?? null;
    return a && known.has(a) ? a : null;
  };
  return {
    all,
    links,
    order: [...[...map.areas].sort((a, b) => a.position - b.position), null],
    areaOf,
  };
}

const byTitle = (all: Map<string, MapBase>) => (a: string, b: string) => all.get(a)!.title.localeCompare(all.get(b)!.title, 'de');
const mid = (n: MapNode): number => n.y + (n.compact ? ROW_H : NODE_H) / 2;
export const nodeW = (n: MapNode) => n.w ?? (n.compact ? ROW_W : NODE_W);

/** Stacks keys from `y` at `x` (a wider gap between steps); returns the y below the last one. */
function stack(keys: string[], step: Map<string, number> | null, x: number, y: number, c: Ctx, nodes: MapNode[], compact = false, fade: (k: string) => MapFade = () => 0): number {
  let prev: number | null = null;
  for (const k of keys) {
    const s = step?.get(k) ?? 0;
    if (prev !== null) y += s !== prev ? (compact ? ROW_STEP : STEP_GAP) : compact ? ROW_SIB : SIB_GAP;
    prev = s;
    nodes.push({
      ...c.all.get(k)!,
      x,
      y,
      col: s,
      fade: fade(k),
      ...(compact ? { compact: true } : {}),
    });
    y += compact ? ROW_H : NODE_H;
  }
  return y;
}

/**
 * An area as a tree (2.30, C-20): the main path (the longest chain inside the area) straight down; every other course
 * indented right under the course it builds on, its branches on one shared stem; then the main path goes on. Links a
 * longer way already shows (detours), second foundations and links against the steps (cycles) are `hidden` – drawn
 * only when one of their cards is selected or under the pointer.
 */
interface AreaTree {
  keys: string[];
  step: Map<string, number>;
  depth: Map<string, number>;
  parent: Map<string, string>;
  main: Set<string>;
  /** Link ids drawn latent. */
  hidden: Set<string>;
}
/** How far branches indent at most (deeper ones go on at the same indent, straight down). */
const MAX_DEPTH = 3;
const INDENT = 24;
const INDENT_ROW = 16;
/** Where the main path and the stems run, from a card's left edge. */
const spineX = (n: MapNode) => n.x + (n.compact ? 6 : 9);
const stemX = (n: MapNode) => n.x + (n.compact ? 12 : 17);

function areaTree(c: Ctx, areaId: string | null): AreaTree {
  const keys = [...c.all.keys()].filter((k) => c.areaOf(k) === areaId);
  const inner = c.links.filter((l) => c.areaOf(l.from) === areaId && c.areaOf(l.to) === areaId);
  const step = steps(
    keys,
    inner.map((l) => [l.from, l.to]),
  );
  const cmp = byTitle(c.all);
  const hidden = new Set<string>();
  // Forward along the steps only (cuts cycles); one link per pair.
  const seenPair = new Set<string>();
  const fwd: Link[] = [];
  for (const l of inner) {
    const pair = `${l.from}>${l.to}`;
    if (step.get(l.to)! <= step.get(l.from)! || seenPair.has(pair)) hidden.add(l.link.id);
    else {
      seenPair.add(pair);
      fwd.push(l);
    }
  }
  // Detours: a link whose end can be reached another way.
  const reaches = (from: string, to: string, skip: Link) => {
    const todo = [from];
    const seen = new Set<string>();
    while (todo.length) {
      const k = todo.pop()!;
      for (const l of fwd) {
        if (l === skip || l.from !== k || seen.has(l.to)) continue;
        if (l.to === to) return true;
        seen.add(l.to);
        todo.push(l.to);
      }
    }
    return false;
  };
  const kept = fwd.filter((l) => {
    const detour = reaches(l.from, l.to, l);
    if (detour) hidden.add(l.link.id);
    return !detour;
  });
  const kids = new Map<string, string[]>(keys.map((k) => [k, []]));
  const preds = new Map<string, string[]>(keys.map((k) => [k, []]));
  for (const l of kept) {
    kids.get(l.from)!.push(l.to);
    preds.get(l.to)!.push(l.from);
  }
  const down = new Map<string, number>();
  const below = (k: string): number => {
    if (!down.has(k)) down.set(k, 1 + Math.max(0, ...kids.get(k)!.map(below)));
    return down.get(k)!;
  };
  const many = new Map<string, number>();
  const offspring = (k: string): number => {
    if (!many.has(k)) {
      const seen = new Set<string>();
      const todo = [k];
      while (todo.length) for (const x of kids.get(todo.pop()!)!) if (!seen.has(x)) (seen.add(x), todo.push(x));
      many.set(k, seen.size);
    }
    return many.get(k)!;
  };
  // Longest first, then the one with more after it, then by name.
  const best = (a: string, b: string) => below(b) - below(a) || offspring(b) - offspring(a) || cmp(a, b);
  const main = new Set<string>();
  const roots = keys.filter((k) => !preds.get(k)!.length).sort(best);
  if (roots.length && kids.get(roots[0])!.length) {
    let k: string | undefined = roots[0];
    while (k) {
      main.add(k);
      // On only where one way is clearly longest (or the only one); a fan of equal courses are all branches.
      const [a, b] = [...kids.get(k)!].sort(best);
      k = a && (!b || below(a) > below(b) || offspring(a) > offspring(b)) ? a : undefined;
    }
  }
  const order: string[] = [];
  const depth = new Map<string, number>();
  const parent = new Map<string, string>();
  const place = (k: string, d: number, p: string | null) => {
    order.push(k);
    depth.set(k, d);
    if (p) parent.set(k, p);
  };
  const branch = (k: string, d: number, p: string) => {
    place(k, d, p);
    for (const x of [...kids.get(k)!].sort(best)) if (!depth.has(x) && !main.has(x)) branch(x, Math.min(d + 1, MAX_DEPTH), k);
  };
  const walk = (k: string) => {
    for (const x of [...kids.get(k)!].sort(best)) if (!depth.has(x) && !main.has(x)) branch(x, 1, k);
  };
  let prev: string | null = null;
  for (const k of [...main].sort((a, b) => step.get(a)! - step.get(b)!)) {
    place(k, 0, prev);
    walk(k);
    prev = k;
  }
  // The rest (no link to the main path): own roots, by step and name, each with its branches.
  for (const k of [...keys].sort((a, b) => step.get(a)! - step.get(b)! || cmp(a, b))) {
    if (depth.has(k) || preds.get(k)!.some((p) => !depth.has(p))) continue;
    place(k, 0, null);
    walk(k);
  }
  // Whatever is left (a foundation placed later) hangs on its first placed foundation.
  for (const k of keys) if (!depth.has(k)) branch(k, 1, preds.get(k)!.find((p) => depth.has(p)) ?? k);
  // A second foundation of a course stays latent.
  for (const l of kept) if (parent.get(l.to) !== l.from) hidden.add(l.link.id);
  return { keys: order, step, depth, parent, main, hidden };
}

/** Stacks an area's tree from `y` at `x` (a wider gap before each course of the main path); returns the y below. */
function stackTree(t: AreaTree, x: number, y: number, c: Ctx, nodes: MapNode[], compact = false, fade: (k: string) => MapFade = () => 0): number {
  let first = true;
  for (const k of t.keys) {
    const d = t.depth.get(k) ?? 0;
    if (!first) y += d === 0 ? (compact ? ROW_STEP : STEP_GAP) : compact ? ROW_SIB : SIB_GAP;
    first = false;
    const ind = d * (compact ? INDENT_ROW : INDENT);
    nodes.push({
      ...c.all.get(k)!,
      x: x + ind,
      y,
      col: t.step.get(k) ?? 0,
      fade: fade(k),
      ...(compact ? { compact: true } : {}),
      ...(t.main.has(k) ? { main: true } : {}),
      ...(d ? { depth: d, w: (compact ? ROW_W : NODE_W) - ind } : {}),
    });
    y += compact ? ROW_H : NODE_H;
  }
  return y;
}

/**
 * The links inside an area as a tree (2.30): the main path straight down beside the cards' left edges; the branches
 * of a course from its shared stem into each card; the hidden links on lanes left of the area (latent).
 */
function treeLinks(c: Ctx, t: AreaTree, at: Map<string, MapNode>, edgeX: number, raw: Raw[], fadeOf: (l: Link) => { fade: MapFade; focus?: boolean } = () => ({ fade: 0 })) {
  const h = (n: MapNode) => (n.compact ? ROW_H : NODE_H);
  const latent: Link[] = [];
  for (const l of c.links) {
    const f = at.get(l.from);
    const to = at.get(l.to);
    if (!f || !to || c.areaOf(l.from) !== c.areaOf(l.to)) continue;
    if (t.hidden.has(l.link.id) || t.parent.get(l.to) !== l.from) {
      latent.push(l);
      continue;
    }
    // Straight down: the main path, or a branch going on at the deepest indent.
    const straight = (f.main && to.main) || (f.depth ?? 0) === (to.depth ?? 0);
    const pts: Pt[] = straight
      ? [
          [spineX(f), f.y + h(f)],
          [spineX(f), to.y],
        ]
      : [
          [stemX(f), f.y + h(f)],
          [stemX(f), mid(to)],
          [to.x, mid(to)],
        ];
    raw.push({ l, across: false, ...fadeOf(l), pts, kind: f.main && to.main ? 'main' : 'branch' });
  }
  const sources: string[] = [];
  for (const l of latent) {
    const f = at.get(l.from)!;
    const to = at.get(l.to)!;
    const lx = edgeX - 9 - (laneOf(sources, l.from) % 4) * 5;
    raw.push({
      l,
      across: false,
      ...fadeOf(l),
      latent: true,
      pts: [
        [f.x, mid(f)],
        [lx, mid(f)],
        [lx, mid(to)],
        [to.x, mid(to)],
      ],
    });
  }
}

/** Keys in groups by area (in area order) at `x` from `y`, the area's name above each group; returns the y below. */
function grouped(keys: string[], x: number, y: number, c: Ctx, nodes: MapNode[], groups: MapGroup[], fade: (k: string) => MapFade): number {
  const cmp = byTitle(c.all);
  let first = true;
  for (const a of c.order) {
    const mine = keys.filter((k) => c.areaOf(k) === (a?.id ?? null)).sort(cmp);
    if (!mine.length) continue;
    if (!first) y += GROUP_GAP;
    first = false;
    // The name as strong as the nearest card under it.
    const levels = mine.map(fade);
    const best = levels.reduce<MapFade>((m, v) => (v === null ? m : m === null || v < m ? v : m), null);
    groups.push({ areaId: a?.id ?? null, area: a, x, y, fade: best });
    y = stack(mine, null, x, y + GROUP_HEAD, c, nodes, false, fade);
  }
  return y;
}

/** Moves everything so the top left is at (PAD, PAD); the size around it. */
function finish(focus: MapFocus, nodes: MapNode[], areas: MapArea[], groups: MapGroup[], raw: Raw[], rawAreas: RawArea[], chain: string[], badges: Map<string, Pt> = new Map()): MapLayout {
  const allPts = [...raw, ...rawAreas].flatMap((e) => e.pts);
  const xs = [...nodes.flatMap((n) => [n.x, n.x + nodeW(n)]), ...areas.flatMap((a) => [a.x, a.x + a.w]), ...allPts.map((p) => p[0])];
  const ys = [...nodes.flatMap((n) => [n.y, n.y + (n.compact ? ROW_H : NODE_H)]), ...areas.flatMap((a) => [a.y, a.y + a.h]), ...groups.map((g) => g.y), ...allPts.map((p) => p[1])];
  if (!xs.length)
    return {
      focus,
      nodes,
      areas,
      groups,
      edges: [],
      areaEdges: [],
      chain,
      width: 0,
      height: 0,
    };
  const dx = PAD - Math.min(...xs);
  const dy = PAD - Math.min(...ys);
  for (const o of [...nodes, ...areas, ...groups]) {
    o.x += dx;
    o.y += dy;
  }
  const move = (pts: Pt[]) => pts.map(([x, y]) => [x + dx, y + dy] as Pt);
  const path = (pts: Pt[], curve?: boolean) => (curve ? curvePath(move(pts)) : squarePath(move(pts)));
  const edges = raw.map(({ l, pts, across, fade, focus: on, curve, kind, latent }) => ({
    id: l.link.id,
    link: l.link,
    from: l.from,
    to: l.to,
    across,
    fade,
    ...(on ? { focus: true } : {}),
    ...(kind ? { kind } : {}),
    ...(latent ? { latent: true } : {}),
    d: path(pts, curve),
  }));
  const colorOf = new Map(areas.map((a) => [a.id, a.area?.color ?? null]));
  const areaEdges = rawAreas.map((e) => {
    const b = badges.get(e.id) ?? e.pts[0];
    return {
      id: e.id,
      from: e.from,
      to: e.to,
      n: e.n,
      d: path(e.pts, e.curve),
      bx: b[0] + dx,
      by: b[1] + dy,
      color: e.color !== undefined ? e.color : (colorOf.get(e.from) ?? null),
    };
  });
  return {
    focus,
    nodes,
    areas,
    groups,
    edges,
    areaEdges,
    chain,
    width: Math.max(...xs) + dx + PAD,
    height: Math.max(...ys) + dy + PAD,
  };
}

/** A lane per key: links of one key share it, links of different keys lie side by side. */
const laneOf = (list: string[], k: string) => {
  if (!list.includes(k)) list.push(k);
  return list.indexOf(k);
};

/**
 * Where the arrows meet a card (curved arrows, C-13): every arrow its own point on the card's side, in the order of
 * the other ends, so no two heads sit on each other. First all arrows are announced, then the points are read.
 */
class Ports {
  private sides = new Map<string, { id: string; other: number }[]>();
  add(n: MapNode, side: Side, id: string, other: number) {
    const k = `${n.key}|${side}`;
    const list = this.sides.get(k) ?? [];
    // A shared point (all arrows out of one card along a lane) is placed once, by its first other end.
    if (!list.some((p) => p.id === id)) this.sides.set(k, [...list, { id, other }]);
  }
  y(n: MapNode, side: Side, id: string): number {
    const list = [...(this.sides.get(`${n.key}|${side}`) ?? [])].sort((a, b) => a.other - b.other);
    const i = Math.max(
      0,
      list.findIndex((p) => p.id === id),
    );
    const h = n.compact ? ROW_H : NODE_H;
    const sp = list.length > 1 ? Math.min(n.compact ? 5 : 9, (h - 10) / (list.length - 1)) : 0;
    return mid(n) + (i - (list.length - 1) / 2) * sp;
  }
}
/** Lanes beside a column (curved arrows): one per card the arrows come from, the short ones nearest the cards. */
class Lanes {
  private groups = new Map<string, { id: string; span: number }[]>();
  add(group: string, id: string, span: number) {
    const list = this.groups.get(group) ?? [];
    const had = list.find((p) => p.id === id);
    if (had) had.span = Math.max(had.span, span);
    else this.groups.set(group, [...list, { id, span }]);
  }
  /** The lane's x: from `edge` outwards (`dir` −1 left, +1 right), within `room`. */
  x(group: string, l: Link, edge: number, dir: -1 | 1, room: number): number {
    const list = [...(this.groups.get(group) ?? [])].sort((a, b) => a.span - b.span);
    const i = Math.max(
      0,
      list.findIndex((p) => p.id === l.from),
    );
    const step = Math.min(7, Math.max(3, room / Math.max(1, list.length)));
    return edge + dir * (9 + i * step);
  }
}
/**
 * Announces an arrow along a column (both ends on the same side of their cards). The arrows out of one card share
 * its point and its lane and part only towards their targets – a branch like a tree, not a broom.
 */
function laneLink(ports: Ports, lanes: Lanes, group: string, l: Link, f: MapNode, t: MapNode, side: Side = 'L') {
  ports.add(f, side, `o:${l.from}`, mid(t));
  ports.add(t, side, l.link.id, mid(f));
  lanes.add(group, l.from, Math.abs(mid(t) - mid(f)));
}
/** A curve out of one card's side, out to its lane and back into the other card. */
function lanePts(ports: Ports, l: Link, f: MapNode, t: MapNode, lane: number, side: Side = 'L'): Pt[] {
  const fx = side === 'L' ? f.x : f.x + nodeW(f);
  const tx = side === 'L' ? t.x : t.x + nodeW(t);
  const y1 = ports.y(f, side, `o:${l.from}`);
  const y2 = ports.y(t, side, l.link.id);
  // Out to the lane quickly and along it: the branches of one card stay together until near their targets.
  const c = reachTo(fx, lane);
  return [
    [fx, y1],
    [c, y1 + (y2 - y1) * 0.1],
    [c, y2],
    [tx, y2],
  ];
}

const aKey = (id: string | null) => id ?? '';
const counted = (c: Ctx, here: (l: Link) => string | null, there: (l: Link) => string | null, id: string | null): AreaIo[] => {
  const n = new Map<string | null, number>();
  for (const l of c.links) if (here(l) === id && there(l) !== id) n.set(there(l), (n.get(there(l)) ?? 0) + 1);
  return c.order.filter((a) => n.has(a?.id ?? null)).map((a) => ({ areaId: a?.id ?? null, n: n.get(a?.id ?? null)! }));
};

/**
 * The overview as a path: area blocks placed by their step in the graph of areas; separate paths for areas without
 * links between them; one thick arrow per pair of areas.
 */
function overview(c: Ctx, narrow: boolean): MapLayout {
  const blockW = GUTTER + ROW_W + PAD;
  const nodes: MapNode[] = [];
  const areas: MapArea[] = [];
  const raw: Raw[] = [];
  const rawAreas: RawArea[] = [];
  const badges = new Map<string, Pt>();
  const blocks = c.order
    .map((a) => ({ a, id: a?.id ?? null, tree: areaTree(c, a?.id ?? null) }))
    .map((b) => ({ ...b, keys: b.tree.keys }))
    // An area without courses still shows (to sort courses into); "Ohne Bereich" only when it has some.
    .filter((b) => b.keys.length || b.a);
  const ids = blocks.map((b) => aKey(b.id));
  // The graph of areas: a link between two areas counts for the pair.
  const pairs = new Map<string, { from: string | null; to: string | null; n: number }>();
  for (const l of c.links) {
    const f = c.areaOf(l.from);
    const t = c.areaOf(l.to);
    if (f === t) continue;
    const k = `${aKey(f)}>${aKey(t)}`;
    const p = pairs.get(k) ?? { from: f, to: t, n: 0 };
    p.n++;
    pairs.set(k, p);
  }
  const edgesA = [...pairs.values()].filter((p) => ids.includes(aKey(p.from)) && ids.includes(aKey(p.to)));
  const level = steps(
    ids,
    edgesA.map((e) => [aKey(e.from), aKey(e.to)] as [string, string]),
  );
  // Paths: parts of the graph that hang together (union-find), the largest first.
  const parent = new Map(ids.map((k) => [k, k]));
  const root = (k: string): string => (parent.get(k) === k ? k : root(parent.get(k)!));
  for (const e of edgesA) parent.set(root(aKey(e.from)), root(aKey(e.to)));
  const parts = new Map<string, string[]>();
  for (const k of ids) parts.set(root(k), [...(parts.get(root(k)) ?? []), k]);
  const paths = [...parts.values()].sort((a, b) => b.length - a.length || ids.indexOf(a[0]) - ids.indexOf(b[0]));
  const box = new Map<string, MapArea>();
  const sizeOf = (b: (typeof blocks)[number]) => {
    const h = HEAD + Math.max(ROW_H, stackTree(b.tree, 0, 0, c, [], true)) + PAD;
    return { w: blockW, h };
  };
  let at = 0;
  for (const path of paths) {
    const byStep = new Map<number, string[]>();
    for (const k of path) byStep.set(level.get(k)!, [...(byStep.get(level.get(k)!) ?? []), k]);
    const stepsHere = [...byStep.keys()].sort((a, b) => a - b);
    const mine = edgesA.filter((e) => path.includes(aKey(e.from)));
    const skips = mine.filter((e) => level.get(aKey(e.to))! - level.get(aKey(e.from))! !== 1);
    // Room for the lane of arrows that leap over a step (above the path, or left of it when narrow).
    const lane = skips.length ? 30 + skips.length * 18 : 0;
    const centre = (k: string) => {
      const b = box.get(k);
      return b ? (narrow ? b.x + b.w / 2 : b.y + b.h / 2) : 0;
    };
    let far = at;
    // Narrow: the y of the current step's row; wide: each step a column from the top of the path.
    let rowY = at;
    for (const st of stepsHere) {
      // Within a step: near the middle of the areas they build on (fewer crossings), else in area order.
      const wish = (k: string) => {
        const before = mine.filter((e) => aKey(e.to) === k && box.has(aKey(e.from))).map((e) => centre(aKey(e.from)));
        return before.length ? before.reduce((s, v) => s + v, 0) / before.length : Infinity;
      };
      const list = byStep.get(st)!.sort((a, b) => wish(a) - wish(b) || ids.indexOf(a) - ids.indexOf(b));
      let run = narrow ? lane : at + lane;
      let tallest = 0;
      for (const k of list) {
        const b = blocks.find((x) => aKey(x.id) === k)!;
        const { w, h } = sizeOf(b);
        const area: MapArea = {
          id: b.id,
          area: b.a,
          x: narrow ? run : st * (blockW + PATH_GAP),
          y: narrow ? rowY : run,
          w,
          h,
          into: counted(
            c,
            (l) => c.areaOf(l.to),
            (l) => c.areaOf(l.from),
            b.id,
          ),
          out: counted(
            c,
            (l) => c.areaOf(l.from),
            (l) => c.areaOf(l.to),
            b.id,
          ),
        };
        box.set(k, area);
        areas.push(area);
        const rows: MapNode[] = [];
        stackTree(b.tree, area.x + GUTTER, area.y + HEAD, c, rows, true);
        nodes.push(...rows);
        treeLinks(c, b.tree, new Map(rows.map((n) => [n.key, n])), area.x + GUTTER, raw);
        run += (narrow ? w : h) + AREA_GAP;
        tallest = Math.max(tallest, h);
        far = Math.max(far, area.y + h);
      }
      if (narrow) rowY += tallest + ROW_GAP;
    }
    // Curved arrows between the areas of this path (C-13; the square ones were dropped in 2.31, B).
    const below = curvedAreaArrows(mine, box, level, narrow, narrow ? lane : at + lane, rawAreas, badges);
    at = far + below + PATHS_GAP;
  }
  return finish({ kind: 'all' }, nodes, areas, [], raw, rawAreas, [], badges);
}

type AreaPair = { from: string | null; to: string | null; n: number };
/**
 * Curved arrows between the areas of one path (C-13). To the next step: from the right side to the left one (narrow:
 * bottom to top), each arrow on its own point, ordered by where the other end is. Over steps: an arch above the path
 * (narrow: left of it), the wider the arch the higher, leaving and entering on the top (left) side, nested.
 */
function curvedAreaArrows(mine: AreaPair[], box: Map<string, MapArea>, level: Map<string, number>, narrow: boolean, top: number, rawAreas: RawArea[], badges: Map<string, Pt>): number {
  const id = (e: AreaPair) => `${aKey(e.from)}>${aKey(e.to)}`;
  const s = (e: AreaPair) => box.get(aKey(e.from))!;
  const t = (e: AreaPair) => box.get(aKey(e.to))!;
  const cx = (a: MapArea) => a.x + a.w / 2;
  const cy = (a: MapArea) => a.y + a.h / 2;
  const isNext = (e: AreaPair) => level.get(aKey(e.to))! - level.get(aKey(e.from))! === 1;
  // Points along one side of a block: `n` points from `lo` to `hi`, at most `gap` apart, around the middle.
  const spread = (i: number, n: number, lo: number, hi: number, gap: number) => {
    const sp = n > 1 ? Math.min(gap, (hi - lo) / (n - 1)) : 0;
    return (lo + hi) / 2 + (i - (n - 1) / 2) * sp;
  };
  const rank = <T>(list: T[], key: (x: T) => number) => [...list].sort((a, b) => key(a) - key(b));
  const by = (end: 'from' | 'to', list: AreaPair[]) => {
    const m = new Map<string, AreaPair[]>();
    for (const e of list) m.set(aKey(e[end]), [...(m.get(aKey(e[end])) ?? []), e]);
    return m;
  };
  const next = mine.filter(isNext);
  const leaps = mine.filter((e) => !isNext(e));
  const port = new Map<string, { a: Pt; b: Pt }>();
  const set = (e: AreaPair, end: 'a' | 'b', p: Pt) =>
    port.set(id(e), {
      ...(port.get(id(e)) ?? { a: [0, 0], b: [0, 0] }),
      [end]: p,
    });
  // To the next step.
  for (const [, list] of by('from', next)) {
    const sorted = rank(list, (e) => (narrow ? cx(t(e)) : cy(t(e))));
    sorted.forEach((e, i) => {
      const a = s(e);
      set(e, 'a', narrow ? [spread(i, sorted.length, a.x + GUTTER, a.x + a.w - 14, 26), a.y + a.h] : [a.x + a.w, spread(i, sorted.length, a.y + HEAD, a.y + a.h - 12, 22)]);
    });
  }
  for (const [, list] of by('to', next)) {
    const sorted = rank(list, (e) => (narrow ? cx(s(e)) : cy(s(e))));
    sorted.forEach((e, i) => {
      const b = t(e);
      set(e, 'b', narrow ? [spread(i, sorted.length, b.x + GUTTER, b.x + b.w - 14, 26), b.y] : [b.x, spread(i, sorted.length, b.y + HEAD, b.y + b.h - 12, 22)]);
    });
  }
  // Over steps: the outer arch leaves first and enters last, so the arches nest. Wide: above the path, unless a block
  // of the same column stands above an end (the arch would cut through it) – then below the path.
  const far = (e: AreaPair) => (narrow ? cy(t(e)) - cy(s(e)) : cx(t(e)) - cx(s(e)));
  const blocks = [...new Set(mine.flatMap((e) => [s(e), t(e)]))];
  // Narrow the same with left and right: the arch runs right of the path when a block of the row stands left of an end.
  const first = (a: MapArea) => !blocks.some((o) => o !== a && (narrow ? o.y === a.y && o.x < a.x : o.x === a.x && o.y < a.y));
  const last = (a: MapArea) => !blocks.some((o) => o !== a && (narrow ? o.y === a.y && o.x > a.x : o.x === a.x && o.y > a.y));
  const under = new Set(leaps.filter((e) => !(first(s(e)) && first(t(e))) && last(s(e)) && last(t(e))).map(id));
  const floor = Math.max(...blocks.map((a) => (narrow ? a.x + a.w : a.y + a.h)));
  for (const [, list] of by('from', leaps)) {
    rank(list, (e) => -far(e)).forEach((e, i) => {
      const a = s(e);
      const y = under.has(id(e)) ? a.y + a.h : a.y;
      set(e, 'a', narrow ? [under.has(id(e)) ? a.x + a.w : a.x, Math.min(a.y + HEAD + i * 18, a.y + a.h - 10)] : [Math.max(a.x + a.w - 24 - (list.length - 1 - i) * 18, a.x + GUTTER), y]);
    });
  }
  for (const [, list] of by('to', leaps)) {
    rank(list, (e) => far(e)).forEach((e, i) => {
      const b = t(e);
      const y = under.has(id(e)) ? b.y + b.h : b.y;
      set(e, 'b', narrow ? [under.has(id(e)) ? b.x + b.w : b.x, Math.min(b.y + 14 + i * 18, b.y + HEAD)] : [Math.min(b.x + 24 + i * 18, b.x + b.w - 14), y]);
    });
  }
  const leapLevel = new Map<string, number>();
  for (const below of [false, true]) rank(leaps.filter((e) => under.has(id(e)) === below), (e) => Math.abs(far(e))).forEach((e, i) => leapLevel.set(id(e), i));
  for (const e of mine) {
    const { a, b } = port.get(id(e))!;
    let pts: Pt[];
    if (isNext(e)) {
      const m = narrow ? (b[1] - a[1]) / 2 : (b[0] - a[0]) / 2;
      pts = narrow ? [a, [a[0], a[1] + m], [b[0], b[1] - m], b] : [a, [a[0] + m, a[1]], [b[0] - m, b[1]], b];
    } else {
      const lane = under.has(id(e)) ? floor + 30 + leapLevel.get(id(e))! * 18 : top - 12 - leapLevel.get(id(e))! * 18;
      if (narrow) {
        const c = reachTo((a[0] + b[0]) / 2, lane);
        pts = [a, [c, a[1]], [c, b[1]], b];
      } else {
        const c = reachTo((a[1] + b[1]) / 2, lane);
        pts = [a, [a[0], c], [b[0], c], b];
      }
    }
    rawAreas.push({
      id: id(e),
      from: e.from,
      to: e.to,
      n: e.n,
      pts,
      curve: true,
    });
    badges.set(id(e), curveMid(pts));
  }
  // The room the arches below the path take (narrow: those right of it widen the map, not the path).
  return under.size && !narrow ? 30 + under.size * 18 : 0;
}

/** The longest learning path to a node over all links (cycles cut), the node last. */
export function longestChain(links: { from: string; to: string }[], key: string): string[] {
  const memo = new Map<string, string[]>();
  const walk = (k: string, seen: Set<string>): string[] => {
    if (memo.has(k)) return memo.get(k)!;
    if (seen.has(k)) return [];
    seen.add(k);
    let best: string[] = [];
    for (const l of links) {
      if (l.to !== k) continue;
      const p = walk(l.from, seen);
      if (p.length > best.length) best = p;
    }
    seen.delete(k);
    const out = [...best, k];
    memo.set(k, out);
    return out;
  };
  return walk(key, new Set());
}

/** Levels from a key along the links (backwards: foundations; forwards: follow-ups), up to three links away. */
function reach(links: Link[], key: string, back: boolean): Map<string, 1 | 2 | 3> {
  const out = new Map<string, 1 | 2 | 3>();
  let front = [key];
  for (const d of [1, 2, 3] as const) {
    const next: string[] = [];
    for (const k of front)
      for (const l of links) {
        const [a, b] = back ? [l.to, l.from] : [l.from, l.to];
        if (a === k && b !== key && !out.has(b)) {
          out.set(b, d);
          next.push(b);
        }
      }
    front = next;
  }
  return out;
}

/**
 * Focus (2.30, C-20 "nur am Rand"): one arrow per pair of neighbouring units – the area in the middle, or a group of
 * one area's courses in a column beside it – with the number of links it stands for. The links themselves stay latent
 * until a card at one end is selected or under the pointer.
 */
function rimArrows(c: Ctx, nodes: MapNode[], columnOf: Map<string, number>, order: (k: number) => number, block: MapArea, narrow: boolean, rawAreas: RawArea[], badges: Map<string, Pt>, shown: (l: Link) => boolean) {
  type Unit = { key: string; areaId: string | null; x1: number; y1: number; x2: number; y2: number; block?: boolean };
  const units = new Map<string, Unit>();
  const unitOf = (n: MapNode): Unit => {
    const col = columnOf.get(n.key) ?? 0;
    const key = col === 0 ? 'area' : `${col}|${aKey(c.areaOf(n.key))}`;
    let u = units.get(key);
    if (!u) {
      u = col === 0 ? { key, areaId: block.id, x1: block.x, y1: block.y, x2: block.x + block.w, y2: block.y + block.h, block: true } : { key, areaId: c.areaOf(n.key), x1: n.x, y1: n.y, x2: n.x + nodeW(n), y2: n.y + NODE_H };
      units.set(key, u);
    }
    if (!u.block) {
      u.x1 = Math.min(u.x1, n.x);
      u.y1 = Math.min(u.y1, n.y);
      u.x2 = Math.max(u.x2, n.x + nodeW(n));
      u.y2 = Math.max(u.y2, n.y + NODE_H);
    }
    return u;
  };
  const at = new Map(nodes.map((n) => [n.key, n]));
  const pairs = new Map<string, { a: Unit; b: Unit; n: number }>();
  for (const l of c.links) {
    const f = at.get(l.from);
    const t = at.get(l.to);
    if (!f || !t) continue;
    const cf = columnOf.get(l.from) ?? 0;
    const ct = columnOf.get(l.to) ?? 0;
    // Drawn already (on the way of the course in focus): no arrow at the edge for it.
    if ((cf === 0 && ct === 0) || order(ct) - order(cf) !== 1 || shown(l)) continue;
    const a = unitOf(f);
    const b = unitOf(t);
    const k = `${a.key}>${b.key}`;
    const p = pairs.get(k) ?? { a, b, n: 0 };
    p.n++;
    pairs.set(k, p);
  }
  const midY = (u: Unit) => (u.y1 + u.y2) / 2;
  // On the area's side: near the other end, at least 20 apart, inside the area below its head.
  const onBlock = (list: { other: Unit; set: (y: number) => void }[]) => {
    let last = -Infinity;
    for (const { other, set } of [...list].sort((x, y) => midY(x.other) - midY(y.other))) {
      const y = Math.max(last + 20, Math.min(Math.max(midY(other), block.y + HEAD + 10), block.y + block.h - 12));
      set(y);
      last = y;
    }
  };
  type Arrow = { id: string; p: { a: Unit; b: Unit; n: number }; ay: number; by: number };
  const arrows: Arrow[] = [...pairs.entries()].map(([id, p]) => ({ id: `rim:${id}`, p, ay: midY(p.a), by: midY(p.b) }));
  if (!narrow) {
    onBlock(arrows.filter((x) => x.p.b.block).map((x) => ({ other: x.p.a, set: (y) => (x.by = y) })));
    onBlock(arrows.filter((x) => x.p.a.block).map((x) => ({ other: x.p.b, set: (y) => (x.ay = y) })));
  }
  const colorOf = (id: string | null) => c.order.find((o) => (o?.id ?? null) === id)?.color ?? null;
  let lane = 0;
  for (const { id, p, ay, by } of arrows) {
    let pts: Pt[];
    let badge: Pt;
    if (!narrow) {
      const a: Pt = [p.a.x2, ay];
      const b: Pt = [p.b.x1, by];
      const m = (b[0] - a[0]) / 2;
      pts = [a, [a[0] + m, a[1]], [b[0] - m, b[1]], b];
      badge = curveMid(pts);
    } else {
      // Narrow: the columns above and below each other – along the right of the area.
      const lx = block.x + block.w + 14 + (lane++ % 4) * 10;
      pts = [
        [p.a.x2, ay],
        [lx, ay],
        [lx, by],
        [p.b.x2, by],
      ];
      badge = [lx, (ay + by) / 2];
    }
    rawAreas.push({ id, from: p.a.areaId, to: p.b.areaId, n: p.n, pts, ...(!narrow ? { curve: true } : {}), color: colorOf(p.a.areaId) });
    badges.set(id, badge);
  }
}

/**
 * An area in focus (and maybe one of its courses): the area with all its courses in the middle; columns of other
 * areas' courses on the left (what leads in: L1 directly, L2 into L1, L3 into L2) and on the right (R1–R3).
 */
function focusLayout(c: Ctx, id: string | null, course: string | null, narrow: boolean): MapLayout {
  const nodes: MapNode[] = [];
  const groups: MapGroup[] = [];
  const raw: Raw[] = [];
  const tree = areaTree(c, id);
  const keys = tree.keys;
  const inArea = new Set(keys);
  const area = c.order.find((a) => (a?.id ?? null) === id) ?? null;
  // The columns beside the area, nearest first.
  const left: string[][] = [];
  const right: string[][] = [];
  const placed = new Set(keys);
  for (let i = 0; i < 3; i++) {
    const to = i === 0 ? inArea : new Set(left[i - 1]);
    const col = [...new Set(c.links.filter((l) => to.has(l.to) && !placed.has(l.from)).map((l) => l.from))];
    col.forEach((k) => placed.add(k));
    left.push(col);
  }
  for (let i = 0; i < 3; i++) {
    const from = i === 0 ? inArea : new Set(right[i - 1]);
    const col = [...new Set(c.links.filter((l) => from.has(l.from) && !placed.has(l.to)).map((l) => l.to))];
    col.forEach((k) => placed.add(k));
    right.push(col);
  }
  // How near each card is: by links from the course, or (area focus) by its column.
  const before = course ? reach(c.links, course, true) : null;
  const after = course ? reach(c.links, course, false) : null;
  const fade = (k: string): MapFade => {
    if (!course) {
      if (inArea.has(k)) return 0;
      const i = left.findIndex((col) => col.includes(k));
      const j = right.findIndex((col) => col.includes(k));
      return ((i >= 0 ? i : j) + 1) as 1 | 2 | 3;
    }
    if (k === course) return 0;
    return before!.get(k) ?? after!.get(k) ?? null;
  };
  const columnOf = new Map<string, number>();
  keys.forEach((k) => columnOf.set(k, 0));
  left.forEach((col, i) => col.forEach((k) => columnOf.set(k, -(i + 1))));
  right.forEach((col, i) => col.forEach((k) => columnOf.set(k, i + 1)));
  const shownLeft = left.map((col, i) => ({ col, i })).filter((x) => x.col.length);
  const shownRight = right.map((col, i) => ({ col, i })).filter((x) => x.col.length);
  const blockW = GUTTER + NODE_W + PAD;
  let block: MapArea;
  const mine: MapNode[] = [];
  if (!narrow) {
    // Left columns outermost first; the area; the right columns.
    let x = 0;
    for (const { col } of [...shownLeft].reverse()) {
      grouped(col, x, HEAD, c, nodes, groups, fade);
      x += NODE_W + COL_GAP;
    }
    const bottom = stackTree(tree, x + GUTTER, HEAD, c, mine, false, fade);
    block = {
      id,
      area,
      x,
      y: 0,
      w: blockW,
      h: Math.max(bottom, HEAD + NODE_H) + PAD,
      into: [],
      out: [],
    };
    x += blockW + COL_GAP;
    for (const { col } of shownRight) {
      grouped(col, x, HEAD, c, nodes, groups, fade);
      x += NODE_W + COL_GAP;
    }
  } else {
    let y = 0;
    for (const { col } of [...shownLeft].reverse()) y = grouped(col, GUTTER, y, c, nodes, groups, fade) + COL_GAP / 2;
    const bottom = stackTree(tree, GUTTER, y + HEAD, c, mine, false, fade);
    block = {
      id,
      area,
      x: 0,
      y,
      w: blockW,
      h: Math.max(bottom, y + HEAD + NODE_H) - y + PAD,
      into: [],
      out: [],
    };
    y = block.y + block.h + COL_GAP / 2;
    for (const { col } of shownRight) y = grouped(col, GUTTER, y, c, nodes, groups, fade) + COL_GAP / 2;
  }
  nodes.push(...mine);
  const at = new Map(nodes.map((n) => [n.key, n]));
  // An edge as near as its weaker end; on the course's own way when both ends lie on it.
  const fadeOf = (l: Link): { fade: MapFade; focus?: boolean } => {
    const a = fade(l.from);
    const b = fade(l.to);
    const f: MapFade = a === null || b === null ? null : (Math.max(a, b) as MapFade);
    if (!course) return { fade: f };
    const way = (l.to === course || before!.has(l.to)) && before!.has(l.from) ? true : (l.from === course || after!.has(l.from)) && after!.has(l.to);
    return { fade: way ? f : null, ...(way ? { focus: true } : {}) };
  };
  // 2.30 (C-20): inside the area a tree; links to and from other areas latent unless on the course's own way (their
  // areas are joined by one arrow each at the area's edge instead, see `rimArrows`).
  treeLinks(c, tree, new Map(mine.map((n) => [n.key, n])), block.x + GUTTER, raw, fadeOf);
  const across = (l: Link) => ({ ...fadeOf(l), ...(fadeOf(l).focus ? {} : { latent: true }) });
  const order = (k: number) =>
    k < 0 ? shownLeft.length - shownLeft.findIndex((x) => x.i === -k - 1) - 1 : k === 0 ? shownLeft.length : shownLeft.length + 1 + shownRight.findIndex((x) => x.i === k - 1);
// C-13: every arrow its own point on each card and its own lane; curves instead of shared runs.
  const ports = new Ports();
  const lanes = new Lanes();
  type Job = {
    l: Link;
    f: MapNode;
    t: MapNode;
    lane?: { group: string; edge: number; dir: -1 | 1; side: Side };
  };
  const jobs: Job[] = [];
  for (const l of c.links) {
    const f = at.get(l.from);
    const t = at.get(l.to);
    if (!f || !t) continue;
    const cf = columnOf.get(l.from)!;
    const ct = columnOf.get(l.to)!;
    const step = order(ct) - order(cf);
    if (cf === 0 && ct === 0) continue;
    if (step === 0)
      jobs.push({
        l,
        f,
        t,
        lane: { group: `s${cf}`, edge: f.x, dir: -1, side: 'L' },
      });
    else if (step !== 1) continue;
    else if (narrow)
      jobs.push({
        l,
        f,
        t,
        lane: {
          group: `n${order(ct)}`,
          edge: block.x + block.w,
          dir: 1,
          side: 'R',
        },
      });
    else jobs.push({ l, f, t });
  }
  for (const j of jobs) {
    if (j.lane) laneLink(ports, lanes, j.lane.group, j.l, j.f, j.t, j.lane.side);
    else {
      ports.add(j.f, 'R', j.l.link.id, mid(j.t));
      ports.add(j.t, 'L', j.l.link.id, mid(j.f));
    }
  }
  for (const { l, f, t, lane } of jobs) {
    let pts: Pt[];
    if (lane) pts = lanePts(ports, l, f, t, lanes.x(lane.group, l, lane.edge, lane.dir, lane.group === 'in' ? GUTTER - 12 : 40), lane.side);
    else {
      const x1 = f.x + nodeW(f);
      const x2 = t.x;
      const m = (x2 - x1) / 2;
      const y1 = ports.y(f, 'R', l.link.id);
      const y2 = ports.y(t, 'L', l.link.id);
      pts = [
        [x1, y1],
        [x1 + m, y1],
        [x2 - m, y2],
        [x2, y2],
      ];
    }
    raw.push({ l, across: c.areaOf(l.from) !== c.areaOf(l.to), ...across(l), curve: true, pts });
  }
  const rawAreas: RawArea[] = [];
  const badges = new Map<string, Pt>();
  rimArrows(c, nodes, columnOf, order, block, narrow, rawAreas, badges, (l) => !!fadeOf(l).focus);
  const chain = course ? longestChain(c.links, course) : [];
  return finish(course ? { kind: 'course', key: course } : { kind: 'area', id }, nodes, [block], groups, raw, rawAreas, chain, badges);
}

/** The map as the focus wants it; `narrow` (a phone) runs the path downwards and stacks a focus. Arrows are curves (C-13). */
export function layoutCourseMap(map: CourseMapDTO, focus: MapFocus = { kind: 'all' }, opts: { narrow?: boolean } = {}): MapLayout {
  const c = context(map);
  if (focus.kind === 'course' && c.all.has(focus.key))
    return {
      ...focusLayout(c, c.areaOf(focus.key), focus.key, !!opts.narrow),
      curved: true,
    };
  if (focus.kind === 'area' && (focus.id === null || map.areas.some((a) => a.id === focus.id)))
    return {
      ...focusLayout(c, focus.id, null, !!opts.narrow),
      curved: true,
    };
  return { ...overview(c, !!opts.narrow), curved: true };
}
