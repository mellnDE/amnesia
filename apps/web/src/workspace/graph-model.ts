import { foldText, type VaultGraphDTO } from '@vault/shared';

/*
 * 2.20: the graph view (tab ":graph", variant A "schwebend wie Obsidian"). Everything here is pure: settings and their
 * storage format, the vault data as items and links, the filter (search syntax), the local neighbourhood, colour groups
 * and the legend. The canvas, the layout and the interaction live in graph-engine.ts, the UI in GraphView.tsx.
 */

export type GraphItemKind = 'note' | 'attach' | 'ghost' | 'tag';

export interface GraphItem {
  /** Vault path for notes and attachments; `\0ghost:<name>` / `\0tag:<tag>` otherwise. */
  id: string;
  title: string;
  kind: GraphItemKind;
  /** Vault path (notes, attachments), null for ghosts and tags. */
  path: string | null;
  /** Top-level folder ('' at the root), null for ghosts and tags. */
  folder: string | null;
  /** Tags (notes; a tag node: its own tag, lower case). */
  tags: string[];
  /** Creation time (ms; 0 unknown) – for the timelapse. */
  ctime: number;
  /** Read-locked note: shown, its links and tags stay hidden. */
  locked?: boolean;
  /** Ghost: the link target as written (creating the note follows it). */
  target?: string;
}

export interface GraphEdge {
  a: string;
  b: string;
  /** Note → tag. */
  tag: boolean;
}

/** The vault as the graph knows it: every item and every link (source → target). */
export interface GraphSource {
  items: Map<string, GraphItem>;
  links: [string, string][];
  truncated: boolean;
}

export const TAG_PREFIX = '\0tag:';

export const GRAPH_COLORS = ['purple', 'blue', 'orange', 'green', 'red', 'yellow', 'pink', 'teal'] as const;
export type GraphColor = (typeof GRAPH_COLORS)[number];
export type GraphColorBy = 'folder' | 'tags' | 'custom' | 'none';
export type GraphSection = 'filter' | 'groups' | 'display' | 'forces';
export const GRAPH_SECTIONS: readonly GraphSection[] = ['filter', 'groups', 'display', 'forces'];

export interface GraphGroup {
  /** Search query (same syntax as the filter). */
  q: string;
  c: GraphColor;
}

export interface GraphSettings {
  mode: 'global' | 'local';
  depth: 1 | 2 | 3;
  search: string;
  showTags: boolean;
  showAttach: boolean;
  existingOnly: boolean;
  orphans: boolean;
  incoming: boolean;
  outgoing: boolean;
  neighborLinks: boolean;
  colorBy: GraphColorBy;
  groups: GraphGroup[];
  arrows: boolean;
  /** Text fade threshold: -1 labels early (zoomed out) … 1 late. */
  fade: number;
  nodeSize: number;
  linkWidth: number;
  sizeByLinks: boolean;
  center: number;
  repel: number;
  linkForce: number;
  linkDist: number;
  /** The settings card is open, and which of its sections. */
  panelOpen: boolean;
  openSecs: GraphSection[];
}

export const GRAPH_DEFAULTS: Readonly<GraphSettings> = Object.freeze({
  mode: 'global',
  depth: 1,
  search: '',
  showTags: false,
  showAttach: false,
  existingOnly: false,
  orphans: true,
  incoming: true,
  outgoing: true,
  neighborLinks: true,
  colorBy: 'folder',
  groups: [],
  arrows: false,
  fade: 0,
  nodeSize: 1,
  linkWidth: 1,
  sizeByLinks: true,
  center: 0.5,
  repel: 10,
  linkForce: 0.5,
  linkDist: 70,
  panelOpen: true,
  openSecs: ['filter'],
}) as GraphSettings;

/** Range sliders: min, max, step. */
export const GRAPH_RANGES = {
  fade: [-1, 1, 0.05],
  nodeSize: [0.5, 2.5, 0.05],
  linkWidth: [0.3, 3, 0.05],
  center: [0, 1, 0.01],
  repel: [0, 20, 0.5],
  linkForce: [0, 1, 0.01],
  linkDist: [30, 250, 1],
} as const satisfies Partial<Record<keyof GraphSettings, readonly [number, number, number]>>;

export const FORCE_KEYS = ['center', 'repel', 'linkForce', 'linkDist'] as const;

const MAX_GROUPS = 20;
const MAX_QUERY = 300;

/** Settings are kept per user (user storage) and vault. */
export const graphSettingsKey = (vaultId: string) => `vault.graph.${vaultId}`;

/**
 * Stored settings over the defaults: unknown keys and wrong types fall back, numbers are clamped to their slider,
 * groups keep a known colour and a short query. Broken JSON gives the defaults.
 */
export function readGraphSettings(raw: string | null | undefined): GraphSettings {
  const out: GraphSettings = { ...GRAPH_DEFAULTS, groups: [], openSecs: [...GRAPH_DEFAULTS.openSecs] };
  let v: Record<string, unknown> | null = null;
  try {
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) v = parsed as Record<string, unknown>;
  } catch {
    v = null;
  }
  if (!v) return out;
  if (v.mode === 'global' || v.mode === 'local') out.mode = v.mode;
  if (v.depth === 1 || v.depth === 2 || v.depth === 3) out.depth = v.depth;
  if (typeof v.search === 'string') out.search = v.search.slice(0, MAX_QUERY);
  for (const k of ['showTags', 'showAttach', 'existingOnly', 'orphans', 'incoming', 'outgoing', 'neighborLinks', 'arrows', 'sizeByLinks', 'panelOpen'] as const) {
    if (typeof v[k] === 'boolean') out[k] = v[k] as boolean;
  }
  if (v.colorBy === 'folder' || v.colorBy === 'tags' || v.colorBy === 'custom' || v.colorBy === 'none') out.colorBy = v.colorBy;
  if (Array.isArray(v.groups)) {
    out.groups = v.groups
      .filter((g): g is { q: string; c: GraphColor } => !!g && typeof g === 'object' && typeof g.q === 'string' && (GRAPH_COLORS as readonly string[]).includes(g.c))
      .slice(0, MAX_GROUPS)
      .map((g) => ({ q: g.q.slice(0, MAX_QUERY), c: g.c }));
  }
  for (const [k, [min, max]] of Object.entries(GRAPH_RANGES) as [keyof typeof GRAPH_RANGES, readonly [number, number, number]][]) {
    const n = v[k];
    if (typeof n === 'number' && Number.isFinite(n)) out[k] = Math.min(max, Math.max(min, n));
  }
  if (Array.isArray(v.openSecs)) out.openSecs = GRAPH_SECTIONS.filter((s) => (v!.openSecs as unknown[]).includes(s));
  return out;
}

/** Top-level folder of a path ('' at the root). */
export const topFolder = (path: string) => (path.includes('/') ? path.slice(0, path.indexOf('/')) : '');

const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/** Server data → items and links. Ghosts get the creation time of the first note linking them (timelapse). */
export function graphSource(dto: VaultGraphDTO): GraphSource {
  const items = new Map<string, GraphItem>();
  for (const n of dto.nodes) {
    items.set(n.path, { id: n.path, title: n.title, kind: 'note', path: n.path, folder: topFolder(n.path), tags: n.tags ?? [], ctime: n.ctime ?? 0, ...(n.locked ? { locked: true } : {}) });
  }
  for (const f of dto.files ?? []) items.set(f.path, { id: f.path, title: f.title, kind: 'attach', path: f.path, folder: topFolder(f.path), tags: [], ctime: f.ctime ?? 0 });
  for (const g of dto.ghosts ?? []) items.set(g.id, { id: g.id, title: g.title, kind: 'ghost', path: null, folder: null, tags: [], ctime: 0, target: g.target });
  const links: [string, string][] = [];
  for (const list of [dto.edges, dto.fileEdges ?? [], dto.ghostEdges ?? []]) for (const [a, b] of list) if (items.has(a) && items.has(b)) links.push([a, b]);
  // Attachments without a time and ghosts appear with the first note pointing at them.
  for (const [a, b] of links) {
    const target = items.get(b)!;
    const t = items.get(a)!.ctime;
    if ((target.kind === 'ghost' || (target.kind === 'attach' && !target.ctime)) && t && (!target.ctime || t < target.ctime)) target.ctime = t;
  }
  return { items, links, truncated: !!dto.truncated };
}

/* ------------------------------------------------------------------ */
/* Filter: the vault search syntax                                     */
/* ------------------------------------------------------------------ */

const TERM_RE = /(^|\s)(-?)(?:(path|file|tag):)?(?:"([^"]*)"|([^\s"]+))/gi;

/**
 * A query in the syntax of the vault search as a test for graph items: `path:x` (path contains x), `file:x` (file name
 * contains x), `tag:x` / `tag:#x` (tag x or one below it, x/…), other words in the title or path, `-` in front leaves
 * out what matches. Quoted values may hold spaces. Every term must hold; case and diacritics do not matter. Null for an
 * empty query (everything matches).
 */
export function graphMatcher(query: string): ((it: GraphItem) => boolean) | null {
  const terms: { neg: boolean; op: 'path' | 'file' | 'tag' | 'text'; v: string }[] = [];
  for (const m of query.matchAll(TERM_RE)) {
    const raw = (m[4] ?? m[5] ?? '').trim();
    if (!raw) continue;
    const op = ((m[3] ?? 'text').toLowerCase() as 'path' | 'file' | 'tag' | 'text');
    const v = op === 'tag' ? raw.replace(/^#/, '').toLowerCase() : foldText(raw);
    if (!v) continue;
    terms.push({ neg: m[2] === '-', op, v });
  }
  if (!terms.length) return null;
  return (it) =>
    terms.every(({ neg, op, v }) => {
      let hit: boolean;
      if (op === 'tag') hit = it.tags.some((t) => ((t = t.toLowerCase()), t === v || t.startsWith(v + '/')));
      else if (op === 'path') hit = !!it.path && foldText(it.path).includes(v);
      else if (op === 'file') hit = foldText(it.path ? fileName(it.path) : it.title).includes(v);
      else hit = foldText(it.title).includes(v) || (!!it.path && foldText(it.path).includes(v));
      return neg ? !hit : hit;
    });
}

/* ------------------------------------------------------------------ */
/* What the graph shows                                                */
/* ------------------------------------------------------------------ */

export interface BuiltGraph {
  items: GraphItem[];
  edges: GraphEdge[];
  /** Local graph: link steps from the centre note (0 = the note). */
  depthOf: Map<string, number> | null;
  /** Local graph without a note to centre on (none open, or it is not in the vault graph). */
  noCenter: boolean;
}

/**
 * The items and links to draw: kinds switched on, tags as nodes, the neighbourhood of `center` in the local mode,
 * the filter (the centre note always stays, tags follow their notes), orphans and – for the timelapse – only what existed at `until`.
 */
export function buildGraph(src: GraphSource, s: GraphSettings, center: string | null, until: number | null = null): BuiltGraph {
  let items = [...src.items.values()].filter((it) => (it.kind !== 'attach' || s.showAttach) && (it.kind !== 'ghost' || !s.existingOnly));
  const ids = new Set(items.map((i) => i.id));
  let edges: GraphEdge[] = src.links.filter(([a, b]) => ids.has(a) && ids.has(b)).map(([a, b]) => ({ a, b, tag: false }));
  if (s.showTags) {
    const tagNodes = new Map<string, GraphItem>();
    for (const it of items) {
      if (it.kind !== 'note') continue;
      for (const t of it.tags) {
        const low = t.toLowerCase();
        const id = TAG_PREFIX + low;
        if (!tagNodes.has(id)) tagNodes.set(id, { id, title: '#' + t, kind: 'tag', path: null, folder: null, tags: [low], ctime: 0 });
        edges.push({ a: it.id, b: id, tag: true });
      }
    }
    items = items.concat([...tagNodes.values()]);
  }
  if (!s.orphans) {
    const linked = new Set<string>();
    for (const e of edges) linked.add(e.a).add(e.b);
    items = items.filter((it) => it.kind !== 'note' || linked.has(it.id));
  }
  let depthOf: Map<string, number> | null = null;
  let noCenter = false;
  if (s.mode === 'local') {
    depthOf = new Map();
    if (!center || !items.some((i) => i.id === center)) noCenter = true;
    else {
      const out = new Map<string, GraphEdge[]>();
      const inc = new Map<string, GraphEdge[]>();
      for (const e of edges) {
        (out.get(e.a) ?? out.set(e.a, []).get(e.a)!).push(e);
        (inc.get(e.b) ?? inc.set(e.b, []).get(e.b)!).push(e);
      }
      depthOf.set(center, 0);
      let frontier = [center];
      for (let d = 1; d <= s.depth && frontier.length; d++) {
        const next: string[] = [];
        for (const id of frontier) {
          for (const e of out.get(id) ?? []) if ((s.outgoing || e.tag) && !depthOf.has(e.b)) depthOf.set(e.b, d), next.push(e.b);
          for (const e of inc.get(id) ?? []) if ((s.incoming || e.tag) && !depthOf.has(e.a)) depthOf.set(e.a, d), next.push(e.a);
        }
        frontier = next;
      }
    }
    items = items.filter((it) => depthOf!.has(it.id));
  }
  const m = graphMatcher(s.search);
  // Tags stay while a note shown carries them (dropped below otherwise).
  if (m) items = items.filter((it) => it.kind === 'tag' || m(it) || depthOf?.get(it.id) === 0);
  if (until !== null) items = items.filter((it) => it.kind === 'tag' || it.ctime <= until);
  let keep = new Set(items.map((i) => i.id));
  edges = edges.filter((e) => keep.has(e.a) && keep.has(e.b));
  if (depthOf && !s.neighborLinks) edges = edges.filter((e) => depthOf!.get(e.a) !== depthOf!.get(e.b));
  // Tags without a note left (filter, timelapse): gone as well.
  if (s.showTags) {
    const used = new Set(edges.filter((e) => e.tag).map((e) => e.b));
    items = items.filter((it) => it.kind !== 'tag' || used.has(it.id));
    keep = new Set(items.map((i) => i.id));
    edges = edges.filter((e) => keep.has(e.a) && keep.has(e.b));
  }
  return { items, edges, depthOf, noCenter };
}

/**
 * Connections as the graph draws them (2.19.1, B-12): one line per pair, whatever the direction – Start→Ziel and
 * Ziel→Start are one connection, not two. Lines to tags and links of a note to itself are not counted.
 */
export function connectionCount(edges: readonly (readonly [string, string])[]): number {
  const pairs = new Set<string>();
  for (const [a, b] of edges) {
    if (a === b || a.startsWith(TAG_PREFIX) || b.startsWith(TAG_PREFIX)) continue;
    pairs.add(a < b ? `${a}\0${b}` : `${b}\0${a}`);
  }
  return pairs.size;
}

/* ------------------------------------------------------------------ */
/* Colour groups and legend                                            */
/* ------------------------------------------------------------------ */

/** Values in the order their colours are given: most notes first, then by name. */
function byCount(counts: Map<string, number>): string[] {
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k]) => k);
}

/** Top-level folders (most notes first; not the root) and first tags of the notes, for stable colours. */
export function colorOrder(src: GraphSource): { folders: string[]; tags: string[] } {
  const folders = new Map<string, number>();
  const tags = new Map<string, number>();
  for (const it of src.items.values()) {
    if (it.kind !== 'note') continue;
    if (it.folder) folders.set(it.folder, (folders.get(it.folder) ?? 0) + 1);
    const t = it.tags[0]?.toLowerCase();
    if (t) tags.set(t, (tags.get(t) ?? 0) + 1);
  }
  return { folders: byCount(folders), tags: byCount(tags) };
}

/** What colours a node: a palette colour, or the kind's own look ('tag', 'attach', 'ghost') or the neutral colour. */
export type NodeColor = GraphColor | 'tag' | 'attach' | 'ghost' | 'muted';

/** Compiled groups: the first matching group colours a note (empty queries match nothing). */
export function groupMatchers(groups: readonly GraphGroup[]): { c: GraphColor; m: (it: GraphItem) => boolean }[] {
  return groups.flatMap((g) => {
    const m = graphMatcher(g.q);
    return m ? [{ c: g.c, m }] : [];
  });
}

export function nodeColor(it: GraphItem, s: Pick<GraphSettings, 'colorBy'>, order: { folders: string[]; tags: string[] }, groups: ReturnType<typeof groupMatchers>): NodeColor {
  if (it.kind === 'tag') return 'tag';
  if (it.kind === 'ghost') return 'ghost';
  if (it.kind === 'attach') return 'attach';
  if (s.colorBy === 'folder') {
    const i = it.folder ? order.folders.indexOf(it.folder) : -1;
    return i < 0 ? 'muted' : GRAPH_COLORS[i % GRAPH_COLORS.length];
  }
  if (s.colorBy === 'tags') {
    const t = it.tags[0]?.toLowerCase();
    const i = t ? order.tags.indexOf(t) : -1;
    return i < 0 ? 'muted' : GRAPH_COLORS[i % GRAPH_COLORS.length];
  }
  if (s.colorBy === 'custom') for (const g of groups) if (g.m(it)) return g.c;
  return 'muted';
}

export interface LegendChip {
  color: NodeColor;
  label: string;
  /** Filter query a click sets (null: only shows the kind). */
  q: string | null;
  shape?: 'ring' | 'square' | 'diamond';
}

/** Quote a search value when it holds a space or a quote mark. */
export const quoteValue = (v: string) => (/[\s"]/.test(v) ? `"${v.replace(/"/g, '')}"` : v);

/** Chips under the graph: the colour groups present (at most `max`), then the kinds shown (ghost, attachment, tag). */
export function legendChips(built: BuiltGraph, s: GraphSettings, order: { folders: string[]; tags: string[] }, max = 10): LegendChip[] {
  const chips: LegendChip[] = [];
  const notes = built.items.filter((i) => i.kind === 'note');
  if (s.colorBy === 'folder') {
    const present = new Set(notes.map((n) => n.folder));
    order.folders.forEach((f, i) => present.has(f) && chips.push({ color: GRAPH_COLORS[i % GRAPH_COLORS.length], label: f, q: `path:${quoteValue(f + '/')}` }));
  } else if (s.colorBy === 'tags') {
    const present = new Set(notes.map((n) => n.tags[0]?.toLowerCase()));
    order.tags.forEach((t, i) => present.has(t) && chips.push({ color: GRAPH_COLORS[i % GRAPH_COLORS.length], label: '#' + t, q: `tag:#${quoteValue(t)}` }));
  } else if (s.colorBy === 'custom') {
    for (const g of s.groups) if (g.q.trim()) chips.push({ color: g.c, label: g.q.trim(), q: g.q.trim() });
  }
  const out = chips.slice(0, max);
  const kinds = new Set(built.items.map((i) => i.kind));
  if (kinds.has('ghost')) out.push({ color: 'ghost', label: 'ghost', q: null, shape: 'ring' });
  if (kinds.has('attach')) out.push({ color: 'attach', label: 'attach', q: null, shape: 'square' });
  if (kinds.has('tag')) out.push({ color: 'tag', label: 'tag', q: null, shape: 'diamond' });
  return out;
}

/** Links out of and into an item in the whole vault (hover card). */
export function linkCounts(src: GraphSource, id: string): { out: number; in: number } {
  let out = 0;
  let inc = 0;
  for (const [a, b] of src.links) {
    if (a === id) out++;
    if (b === id) inc++;
  }
  return { out, in: inc };
}

/** Earliest and latest creation time of the notes (timelapse); null without times. */
export function timeRange(src: GraphSource): { from: number; to: number } | null {
  let from = Infinity;
  let to = -Infinity;
  for (const it of src.items.values()) {
    if (!it.ctime) continue;
    from = Math.min(from, it.ctime);
    to = Math.max(to, it.ctime);
  }
  return from === Infinity ? null : { from, to };
}
