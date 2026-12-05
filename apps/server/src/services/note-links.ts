import { WIKILINK_RE, WIKILINK_UNSAFE, fileLink, findMath, markdownLinksAndDefinitions, maskCode, wikilinkText, type LinkFormat, type LinkResolver } from '@vault/markdown';
import { bodyOffset, foldText, isMarkdown, noteTitle, type LocalGraphDTO, type LocalGraphNodeDTO, type MentionEditDTO, type UnlinkedMentionsDTO } from '@vault/shared';
import type { Database } from '../db.js';
import type { Hidden, Indexer } from './indexer.js';

/*
 * 2.19: the local graph of a note and its unlinked mentions (like Obsidian's local graph view and the "Unlinked
 * mentions" of its backlinks pane). Both read the resolved links of the vault, which are kept per vault until the link
 * rows or the file list change (Indexer.linkGeneration, a new resolver).
 */

/** Resolved links of a vault: note → notes it links to, note → notes linking to it, note → link targets without a note. */
export interface LinkAdjacency {
  out: Map<string, Set<string>>;
  in: Map<string, Set<string>>;
  ghosts: Map<string, Map<string, string>>;
}

interface CacheEntry {
  gen: number;
  resolver: LinkResolver;
  adj: LinkAdjacency;
}

const cache = new WeakMap<Indexer, Map<string, CacheEntry>>();
export const ATTACHMENT_RE = /\.(?:png|jpe?g|gif|webp|svg|bmp|avif|ico|pdf|mp3|wav|ogg|m4a|flac|aac|mp4|webm|mov|mkv|ogv|zip|docx?|xlsx?|pptx?|csv|txt|json|canvas|base)$/i;

/** Link targets that name another part of the same note or an anchor only are no edges. */
export function ghostName(target: string): string | null {
  const t = target.split('#')[0].trim();
  if (!t) return null;
  return t;
}

export function linkAdjacency(db: Database, indexer: Indexer, vaultId: string): LinkAdjacency {
  let perVault = cache.get(indexer);
  if (!perVault) cache.set(indexer, (perVault = new Map()));
  const resolve = indexer.resolver(vaultId);
  const gen = indexer.linkGeneration;
  const hit = perVault.get(vaultId);
  if (hit && hit.resolver === resolve) {
    if (hit.gen === gen) return hit.adj;
    // Only some notes changed (typing in one note): their rows again, not every link of the vault (~0.4 s at 10 000
    // notes). A new file list (new resolver) or a removed folder: everything again.
    const changes = indexer.linkChangesSince(hit.gen);
    const mine = changes?.filter((c) => c.vaultId === vaultId);
    if (mine && mine.length <= 500 && mine.every((c) => c.path !== null)) {
      for (const src of new Set(mine.map((c) => c.path!))) {
        dropSource(hit.adj, src);
        for (const row of db.all<{ target: string }>('SELECT target FROM note_links WHERE vault_id = ? AND src = ?', vaultId, src)) addLink(hit.adj, resolve, src, row.target);
      }
      hit.gen = gen;
      return hit.adj;
    }
  }
  const adj: LinkAdjacency = { out: new Map(), in: new Map(), ghosts: new Map() };
  for (const row of indexer.links(vaultId)) addLink(adj, resolve, row.src, row.target);
  perVault.delete(vaultId);
  perVault.set(vaultId, { gen, resolver: resolve, adj });
  // Bounded: a few vaults are kept.
  if (perVault.size > 8) perVault.delete(perVault.keys().next().value!);
  return adj;
}

function addLink(adj: LinkAdjacency, resolve: LinkResolver, src: string, target: string) {
  const t = resolve(target, src);
  if (t) {
    // Like the vault graph: notes only, no self links.
    if (t === src || !isMarkdown(t)) return;
    let o = adj.out.get(src);
    if (!o) adj.out.set(src, (o = new Set()));
    o.add(t);
    let i = adj.in.get(t);
    if (!i) adj.in.set(t, (i = new Set()));
    i.add(src);
    return;
  }
  const name = ghostName(target);
  // A missing attachment is no note to create (a name like "Version 2.1" is one).
  if (!name || ATTACHMENT_RE.test(name)) return;
  let g = adj.ghosts.get(src);
  if (!g) adj.ghosts.set(src, (g = new Map()));
  const key = name.replace(/\.md$/i, '').toLowerCase();
  if (!g.has(key)) g.set(key, name);
}

function dropSource(adj: LinkAdjacency, src: string) {
  for (const t of adj.out.get(src) ?? []) {
    const i = adj.in.get(t);
    i?.delete(src);
    if (i && !i.size) adj.in.delete(t);
  }
  adj.out.delete(src);
  adj.ghosts.delete(src);
}

/** Notes shown in a local graph at most (closest first): the layout is quadratic in them. */
export const LOCAL_GRAPH_MAX_NOTES = 300;
/** Tags shown at most. */
const LOCAL_GRAPH_MAX_TAGS = 120;

export const GHOST = '\0ghost:';
const TAG = '\0tag:';

/**
 * The neighbourhood of `path` up to `depth` link steps (both directions), like Obsidian's local graph. Read-locked
 * notes are nodes like in the vault graph, but nothing they link to (or are tagged with) is revealed and the walk does
 * not go on through their links.
 */
export function localGraph(
  db: Database,
  indexer: Indexer,
  vaultId: string,
  path: string,
  opts: { depth: number; tags: boolean; ghosts: boolean; max?: number },
  hidden: Hidden,
): LocalGraphDTO {
  const adj = linkAdjacency(db, indexer, vaultId);
  const max = opts.max ?? LOCAL_GRAPH_MAX_NOTES;
  const depthOf = new Map<string, number>([[path, 0]]);
  let frontier = [path];
  let truncated = false;
  for (let d = 1; d <= opts.depth && frontier.length && !truncated; d++) {
    const next: string[] = [];
    for (const n of frontier) {
      const around = [...(hidden(n) ? [] : (adj.out.get(n) ?? [])), ...[...(adj.in.get(n) ?? [])].filter((src) => !hidden(src))];
      for (const m of [...around].sort()) {
        if (depthOf.has(m)) continue;
        if (depthOf.size >= max) {
          truncated = true;
          break;
        }
        depthOf.set(m, d);
        next.push(m);
      }
      if (truncated) break;
    }
    frontier = next;
  }
  const nodes: LocalGraphNodeDTO[] = [];
  const edges: [string, string][] = [];
  for (const [p, depth] of depthOf) {
    const locked = hidden(p);
    nodes.push(locked ? { id: p, kind: 'note', title: noteTitle(p), depth, locked: true } : { id: p, kind: 'note', title: noteTitle(p), depth });
  }
  for (const p of depthOf.keys()) {
    if (hidden(p)) continue;
    for (const t of adj.out.get(p) ?? []) if (depthOf.has(t)) edges.push([p, t]);
  }
  // Links without a note: from the notes inside the reach but not at its edge (their own neighbours, like a link).
  if (opts.ghosts) {
    const seen = new Set<string>();
    for (const [p, depth] of depthOf) {
      if (depth >= opts.depth || hidden(p)) continue;
      for (const [key, name] of adj.ghosts.get(p) ?? []) {
        const id = GHOST + key;
        if (!seen.has(id)) {
          if (seen.size >= max) break;
          seen.add(id);
          nodes.push({ id, kind: 'ghost', title: name.split('/').pop()!.replace(/\.md$/i, ''), depth: depth + 1, target: name });
        }
        edges.push([p, id]);
      }
    }
  }
  if (opts.tags) {
    const seen = new Set<string>();
    const shown = [...depthOf].filter(([p]) => !hidden(p));
    for (const [p, depth] of shown) {
      const tags = db.all<{ tag: string }>('SELECT DISTINCT tag FROM note_tags WHERE vault_id = ? AND path = ?', vaultId, p);
      for (const { tag } of tags) {
        const id = TAG + tag.toLowerCase();
        if (!seen.has(id)) {
          if (seen.size >= LOCAL_GRAPH_MAX_TAGS) continue;
          seen.add(id);
          nodes.push({ id, kind: 'tag', title: '#' + tag, depth: depth + 1 });
        }
        edges.push([p, id]);
      }
    }
  }
  return { path, depth: opts.depth, nodes, edges, truncated };
}

/* ------------------------------------------------------------------ */
/* Unlinked mentions                                                   */
/* ------------------------------------------------------------------ */

/** Aliases looked for at most per note, and their length. */
const MAX_TERMS = 20;
const MAX_TERM_LENGTH = 200;
/** Places listed per source note (the count says how many there are). */
export const MENTION_PLACES_PER_NOTE = 20;
/** Mentions counted per note at most. */
const MENTIONS_COUNTED = 500;
/** Notes per page of unlinked mentions. */
export const MENTIONS_PAGE = 30;
/** Text read at most per page (a common title in a large vault): the page ends there, the next one goes on. */
export const MENTIONS_SCAN_CHARS = 16 * 1024 * 1024;

/** Title and aliases of a note as mention terms: distinct after folding, with a letter or digit, not too long. */
export function mentionTerms(title: string, aliases: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of [title, ...aliases]) {
    const term = raw.replace(/\s+/g, ' ').trim();
    if (!term || term.length > MAX_TERM_LENGTH || !/[\p{L}\p{N}]/u.test(term)) continue;
    const key = foldText(term);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(term);
    if (out.length >= MAX_TERMS) break;
  }
  return out;
}

/** Aliases of a note from its frontmatter (`aliases` / `alias`, any case; a text value split at commas, like `Indexer.aliases`). */
export function noteAliases(db: Database, vaultId: string, path: string): string[] {
  const row = db.get<{ props: string }>('SELECT props FROM note_props WHERE vault_id = ? AND path = ?', vaultId, path);
  if (!row) return [];
  let props: Record<string, unknown>;
  try {
    props = JSON.parse(row.props);
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const [key, value] of Object.entries(props ?? {})) {
    if (!/^alias(?:es)?$/i.test(key)) continue;
    const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
    for (const v of list) if (v != null && typeof v !== 'object' && String(v).trim()) out.push(String(v).trim());
  }
  return out;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** One pattern for all terms (folded): whole words only, the longest term first, spaces as any run of blanks. */
function mentionPattern(terms: readonly string[]): RegExp | null {
  const alts = terms
    .map((t) => foldText(t).split(' ').filter(Boolean).map(escapeRe).join('[ \\t]+'))
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  if (!alts.length) return null;
  return new RegExp(`(?<![\\p{L}\\p{N}_])(?:${alts.join('|')})(?![\\p{L}\\p{N}_])`, 'gu');
}

function blank(text: string, ranges: [number, number][]): string {
  if (!ranges.length) return text;
  ranges.sort((a, b) => a[0] - b[0]);
  let out = '';
  let at = 0;
  for (const [a, b] of ranges) {
    if (b <= at) continue;
    const from = Math.max(a, at);
    out += text.slice(at, from) + ' '.repeat(b - from);
    at = b;
  }
  return out + text.slice(at);
}

/**
 * The body with everything that is no plain text blanked out (same length, positions stay): code, %% and <!-- -->
 * comments, math, wikilinks and embeds, Markdown links and reference definitions, bare URLs, e-mail addresses and
 * domains, HTML tags, #tags and block ids (`^id` at the end of a line). Linear (S-65).
 */
export function maskForMentions(body: string, terms: readonly string[] = []): string {
  const masked = maskCode(body, true);
  const ranges: [number, number][] = [];
  if (masked.includes('[[')) for (const m of masked.matchAll(WIKILINK_RE)) ranges.push([m.index!, m.index! + m[0].length]);
  if (masked.includes('](') || masked.includes(']:') || masked.includes('<')) for (const m of markdownLinksAndDefinitions(masked)) ranges.push([m.from, m.to]);
  for (const m of masked.matchAll(/\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s<>()[\]]+/gi)) ranges.push([m.index!, m.index! + m[0].length]);
  for (const m of masked.matchAll(/<\/?[A-Za-z][^<>\n]*>/g)) ranges.push([m.index!, m.index! + m[0].length]);
  for (const m of masked.matchAll(/(?<![\p{L}\p{N}_&/])#[\p{L}\p{N}_/-]+/gu)) ranges.push([m.index!, m.index! + m[0].length]);
  // HTML comments (an unclosed one hides the rest, like in Markdown); found by indexOf – a lazy pattern would scan the
  // rest of the text again for every unclosed "<!--".
  for (let i = masked.indexOf('<!--'); i >= 0; ) {
    const end = masked.indexOf('-->', i + 4);
    ranges.push([i, end < 0 ? masked.length : end + 3]);
    if (end < 0) break;
    i = masked.indexOf('<!--', end + 3);
  }
  // Block ids, e-mail addresses and domains (each run is tried once: the look-behind allows no start inside it).
  for (const m of masked.matchAll(/(?<=^|[ \t])\^[A-Za-z0-9-]+(?=[ \t]*$)/gm)) ranges.push([m.index!, m.index! + m[0].length]);
  if (masked.includes('@')) for (const m of masked.matchAll(/(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+/gu)) ranges.push([m.index!, m.index! + m[0].length]);
  // A name with a dot that is looked for ("Node.js", "Ziel.danach") is no domain (Prüfer U-R N-1).
  const names = new Set(terms.map((t) => foldText(t.trim())));
  for (const m of masked.matchAll(/(?<![\p{L}\p{N}._-])(?:[\p{L}\p{N}-]+\.)+[a-z]{2,24}(?![\p{L}\p{N}])/gu)) {
    if (!names.has(foldText(m[0]))) ranges.push([m.index!, m.index! + m[0].length]);
  }
  // Math ($…$, $$…$$) as the renderer reads it.
  if (masked.includes('$')) for (const f of findMath(body)) ranges.push([f.from, f.to]);
  return blank(masked, ranges);
}

export interface MentionOccurrence {
  from: number;
  to: number;
  text: string;
}

/** The mentions of the terms in a note body, in order: whole words, any case and diacritics, never in links or code. */
export function findMentions(body: string, terms: readonly string[], max = MENTIONS_COUNTED): MentionOccurrence[] {
  const re = mentionPattern(terms);
  if (!re) return [];
  const folded = foldText(maskForMentions(body, terms));
  const out: MentionOccurrence[] = [];
  for (let m = re.exec(folded); m && out.length < max; m = re.exec(folded)) out.push({ from: m.index, to: m.index + m[0].length, text: body.slice(m.index, m.index + m[0].length) });
  return out;
}

/** The line of a mention as HTML with the mention in <mark>; a long line is cut to about 50 characters on each side. */
export function mentionSnippet(body: string, o: { from: number; to: number }): string {
  const lineStart = body.lastIndexOf('\n', o.from - 1) + 1;
  let lineEnd = body.indexOf('\n', o.to);
  if (lineEnd < 0) lineEnd = body.length;
  let from = lineStart;
  let to = lineEnd;
  if (to - from > 120) {
    from = Math.max(lineStart, o.from - 50);
    to = Math.min(lineEnd, o.to + 50);
    const sp = body.indexOf(' ', from);
    if (from > lineStart && sp >= 0 && sp < o.from) from = sp + 1;
    const ep = body.lastIndexOf(' ', to);
    if (to < lineEnd && ep > o.to) to = ep;
  }
  const html =
    (from > lineStart ? '…' : '') +
    escapeHtml(body.slice(from, o.from)) +
    '<mark>' +
    escapeHtml(body.slice(o.from, o.to)) +
    '</mark>' +
    escapeHtml(body.slice(o.to, to)) +
    (to < lineEnd ? '…' : '');
  return html.replace(/\s+/g, ' ').trim();
}

/** FTS5 phrase for a term (its words; punctuation is no token), null without any. */
function ftsPhrase(term: string): string | null {
  const words = term.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return words.length ? '"' + words.join(' ').replace(/"/g, '""') + '"' : null;
}

/**
 * Notes that mention `path` (title or alias, whole words, case and diacritics as in the search) as plain text, in
 * title order, a page at a time. The index picks the candidates (one FTS MATCH over the body column, rowids
 * only); the texts of the candidates decide. Mentions inside links are none, so a note that links `path` once is
 * listed with its other mentions (like Obsidian). Read-locked notes are left out; aliases of a read-locked note are
 * not used (they are its content).
 */
export function unlinkedMentions(
  db: Database,
  indexer: Indexer,
  vaultId: string,
  path: string,
  opts: { offset?: number; limit?: number; scanChars?: number },
  hidden: Hidden,
): UnlinkedMentionsDTO & { scanned: number; candidates: number } {
  const terms = mentionTerms(noteTitle(path), hidden(path) ? [] : noteAliases(db, vaultId, path));
  const empty = { terms, notes: [], next: null, scanned: 0, candidates: 0 };
  const phrases = terms.map(ftsPhrase).filter((p): p is string => !!p);
  if (!phrases.length) return empty;
  const byRowid = new Map<number, string>();
  for (const r of db.all<{ path: string; fts_rowid: number | bigint }>('SELECT path, fts_rowid FROM note_fts_ids WHERE vault_id = ?', vaultId)) byRowid.set(Number(r.fts_rowid), r.path);
  const candidates: { path: string; title: string; rowid: number }[] = [];
  for (const r of db.all<{ rowid: number | bigint }>('SELECT rowid FROM note_fts WHERE note_fts MATCH ?', `body : (${phrases.join(' OR ')})`)) {
    const p = byRowid.get(Number(r.rowid));
    // A note that links here elsewhere is listed too (its other mentions, like Obsidian).
    if (!p || p === path || hidden(p)) continue;
    candidates.push({ path: p, title: noteTitle(p), rowid: Number(r.rowid) });
  }
  candidates.sort((a, b) => a.title.localeCompare(b.title) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const limit = Math.max(1, Math.min(opts.limit ?? MENTIONS_PAGE, 100));
  const budget = opts.scanChars ?? MENTIONS_SCAN_CHARS;
  const notes: UnlinkedMentionsDTO['notes'] = [];
  let scanned = 0;
  let i = Math.max(0, opts.offset ?? 0);
  for (; i < candidates.length && notes.length < limit && scanned < budget; i++) {
    const c = candidates[i];
    const body = db.get<{ body: string }>('SELECT body FROM note_fts WHERE rowid = ?', c.rowid)?.body ?? '';
    scanned += body.length;
    const occ = findMentions(body, terms);
    if (!occ.length) continue;
    notes.push({
      path: c.path,
      title: c.title,
      count: occ.length,
      places: occ.slice(0, MENTION_PLACES_PER_NOTE).map((o, nth) => ({ snippet: mentionSnippet(body, o), nth, text: o.text })),
    });
  }
  return { terms, notes, next: i < candidates.length ? i : null, scanned, candidates: candidates.length };
}

export interface MentionLinkOptions {
  fromPath: string;
  allPaths: readonly string[];
  linkFormat: LinkFormat;
  useWikilinks: boolean;
  /** The mention stands in a table row: a "|" in the link is escaped (`\|`), else it would end the cell. */
  table?: boolean;
}

/**
 * The link that replaces a mention, in the vault's link format: `[[Titel]]` when the text is the link text,
 * `[[Titel|Text]]` otherwise (another case, an alias), like Obsidian. Without wikilinks (or for a name a wikilink cannot
 * carry) a Markdown link with the text as label.
 */
export function mentionLink(target: string, shown: string, o: MentionLinkOptions): string {
  const pipe = o.table ? '\\|' : '|';
  if (o.useWikilinks) {
    const text = wikilinkText(target, o.fromPath, o.allPaths, o.linkFormat);
    if (!WIKILINK_UNSAFE.test(text) && !/[[\]|]/.test(shown)) return shown === text ? `[[${text}]]` : `[[${text}${pipe}${shown}]]`;
  }
  const md = fileLink(target, { fromPath: o.fromPath, allPaths: o.allPaths, linkFormat: o.linkFormat, useWikilinks: false, embed: false });
  const label = noteTitle(target).replace(/([[\]])/g, '\\$1');
  const rest = md.slice(label.length + 2);
  const text = shown.replace(o.table ? /[[\]|]/g : /[[\]]/g, (c) => '\\' + c);
  return `[${text}]${rest}`;
}

/** The line of `at` is a table row (starts or ends with "|"). */
function inTableRow(text: string, at: number): boolean {
  const start = text.lastIndexOf('\n', at - 1) + 1;
  let end = text.indexOf('\n', at);
  if (end < 0) end = text.length;
  const line = text.slice(start, end).trim();
  return line.startsWith('|') || line.endsWith('|');
}

/**
 * The replacements that link mentions in a note's live text (frontmatter left alone). `places`: the ones the user
 * picked (by number, checked against their text – when the text moved, the next place with the same text), or all.
 * Returns the edits and, for "Rückgängig", where each link stands afterwards.
 */
export function mentionEdits(
  text: string,
  terms: readonly string[],
  places: readonly { nth: number; text: string }[] | 'all',
  link: (shown: string, table: boolean) => string,
): { edits: { from: number; to: number; insert: string }[]; done: MentionEditDTO[] } {
  const off = bodyOffset(text);
  const body = text.slice(off);
  const occ = findMentions(body, terms, 100_000);
  let chosen: MentionOccurrence[];
  if (places === 'all') chosen = occ;
  else {
    const used = new Set<number>();
    chosen = [];
    for (const p of places) {
      let k = occ[p.nth]?.text === p.text && !used.has(p.nth) ? p.nth : -1;
      if (k < 0) {
        // Moved: the closest unused place with the same text.
        let best = Infinity;
        occ.forEach((o, j) => {
          if (o.text === p.text && !used.has(j) && Math.abs(j - p.nth) < best) (best = Math.abs(j - p.nth)), (k = j);
        });
      }
      if (k < 0) continue;
      used.add(k);
      chosen.push(occ[k]);
    }
    chosen.sort((a, b) => a.from - b.from);
  }
  const edits: { from: number; to: number; insert: string }[] = [];
  const done: MentionEditDTO[] = [];
  let shift = 0;
  for (const o of chosen) {
    const from = off + o.from;
    const to = off + o.to;
    const insert = link(o.text, inTableRow(text, from));
    edits.push({ from, to, insert });
    done.push({ at: from + shift, link: insert, text: o.text });
    shift += insert.length - (to - from);
  }
  return { edits, done };
}

/**
 * The replacements that undo linked mentions: each link back to its text, found at its place or – the text changed
 * meanwhile – the closest place within a few thousand characters where it stands. Links no longer there stay away.
 */
export function unlinkEdits(text: string, done: readonly MentionEditDTO[]): { from: number; to: number; insert: string }[] {
  const edits: { from: number; to: number; insert: string }[] = [];
  const taken: [number, number][] = [];
  const free = (a: number, b: number) => !taken.some(([x, y]) => a < y && b > x);
  for (const d of done) {
    if (!d.link) continue;
    let at = -1;
    if (text.startsWith(d.link, d.at) && free(d.at, d.at + d.link.length)) at = d.at;
    else {
      const lo = Math.max(0, d.at - 5000);
      let best = Infinity;
      for (let i = text.indexOf(d.link, lo); i >= 0 && i <= d.at + 5000; i = text.indexOf(d.link, i + 1)) {
        if (free(i, i + d.link.length) && Math.abs(i - d.at) < best) (best = Math.abs(i - d.at)), (at = i);
      }
    }
    if (at < 0) continue;
    taken.push([at, at + d.link.length]);
    edits.push({ from: at, to: at + d.link.length, insert: d.text });
  }
  return edits;
}
