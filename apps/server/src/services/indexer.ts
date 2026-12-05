import { createLinkResolver, extractMetadata, extractTasks, isTaskDone, markdownLinksAndDefinitions, maskCode, parseWikiLink, textStatVariants, vaultHref, WIKILINK_RE, type LinkResolver, type NoteTask, type TextStats } from '@vault/markdown';
import { findOccurrences, ftsQuery, normalizeEol, hasExcluded, hasPathOperators, hasSearchOperators, hasTagOperators, isLiteralExclude, isMarkdown, matchesSearchPath, matchSnippets, noteTitle, parseSearchClauses, type LinkInfo, type SearchClause, type SearchHit, type SearchOperators, type TagInfo } from '@vault/shared';
import type { Database } from '../db.js';

/** Places listed per note in a search hit (snippets; close places share one). */
const MATCHES_PER_NOTE = 50;
/**
 * Text read at most per search request to check excluded terms with punctuation (Q-200: they are matched in the text,
 * not by the index). When most candidates hold such a term, the search stops there with the hits found so far and
 * says so (`SearchBudget.truncated`).
 */
export const LITERAL_SCAN_CHARS = 32 * 1024 * 1024;
/**
 * Text of a note that goes into the full-text index (2.24, Q1-03): a 60 MB note made every search that found it block
 * the server for seconds. Beyond this the note is not searchable (Obsidian searches everything; documented limit).
 */
export const INDEX_TEXT_CHARS = 2 * 1024 * 1024;
/** Text of one hit scanned for its places and snippets (Q1-03); places further back are not listed or counted. */
export const PLACES_SCAN_CHARS = 1024 * 1024;
/** Text scanned for places per search request, shared by the vaults of a global search (Q1-03). */
export const PLACES_SCAN_TOTAL = 8 * 1024 * 1024;

/** Text left to read for excluded terms with punctuation – one per request, shared by the vaults of a global search. */
export interface SearchBudget {
  left: number;
  /** The budget ran out: not every note was checked. */
  truncated: boolean;
  /** Text left to scan for places (snippets); hits after that come without places (Q1-03). */
  places?: number;
}

export const searchBudget = (chars = LITERAL_SCAN_CHARS): SearchBudget => ({ left: chars, truncated: false, places: PLACES_SCAN_TOTAL });

type FtsRow = { rowid: number | bigint; path: string; title: string; body: string };
/** A row of one alternative of a query: `score` (bm25, lower is better) when the text was searched; no `body` when filters alone found it. */
type ClauseRow = { rowid: number | bigint; path: string; title: string; body?: string; score?: number };

interface ClauseContext {
  hidden: Hidden;
  budget: SearchBudget;
  /** Read-locked notes of the vault (counted once per request). */
  hiddenCount: () => number;
  /** Notes with a tag or one below it (read once per tag and request). */
  tagPaths: (tag: string) => Set<string>;
}

/**
 * Search, backlink and tag index. Raw link targets are stored per note and resolved at query
 * time against the current file list, so renames never leave stale resolved links behind.
 */
/** Predicate for paths whose content must not be revealed (read-locked protections). */
export type Hidden = (path: string) => boolean;
const none: Hidden = () => false;

export interface BaseNoteData {
  props: Record<string, unknown>;
  tags: string[];
  /** Link targets resolved to vault paths where possible (unresolved targets stay as written). */
  links: string[];
  embeds: string[];
  /** Body links and embeds in document order with display text. */
  refs?: { link: string; display: string; embed: boolean }[];
}

/** A link row of the index with its target resolved against the current file list (null: dangling). */
export interface ResolvedLink {
  src: string;
  target: string;
  resolved: string | null;
}

/** Vaults whose derived data (`baseData`, `resolvedLinks`, `noteTags`) is kept, and notes or link rows per cache at most (R2-P07). */
const DERIVED_CACHE_VAULTS = 4;
const DERIVED_CACHE_ENTRIES = 250_000;

interface DerivedCache<T> {
  version: number;
  resolver: LinkResolver;
  value: T;
  size: number;
}

/** Frozen down to the leaves: cached data shared by many requests cannot be changed by one of them. */
function deepFreeze<T>(v: T): T {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const x of Object.values(v)) deepFreeze(x);
  }
  return v;
}

/** [words, chars] per counting variant. */
export type WordStatVariants = Record<'' | 'c' | 'f' | 'cf', [number, number]>;

function wordStatVariants(content: string): WordStatVariants {
  // One or two passes instead of four (Q-199).
  const s = textStatVariants(content);
  const v = (x: TextStats): [number, number] => [x.words, x.chars];
  return { '': v(s.plain), c: v(s.code), f: v(s.frontmatter), cf: v(s.both) };
}

/** The file a note is indexed from (tree entry or stat): unchanged size and mtime → nothing to index again (Q-198). */
export interface IndexedFile {
  mtime?: number;
  size?: number;
  /** When the content was read (default: now) – a whole-second mtime close before it carries no stamp. */
  readAt?: number;
}

/**
 * Format of what the index holds per note. Raise it whenever indexing changes what is stored (links, tags, counts,
 * the FTS text …): the next start indexes every note again; unchanged notes are skipped otherwise (Q-198).
 */
export const INDEX_FORMAT = 3; // 2: tasks (note_tasks, 2.19); 3: text, links and tags per note bounded (2.24, Q1-03/Q1-04)

/**
 * Link rows (and body refs, embeds) kept per note (2.24, Q1-04): every place was a row, a note with a million links
 * made backlinks, graph, bases and the vault universe of everyone block for seconds. Every distinct target is kept
 * (up to this many) before repeated places; normal notes stay exactly as before.
 */
export const LINKS_PER_NOTE = 5_000;
/** Tags kept per note (Q1-04). */
export const TAGS_PER_NOTE = 2_000;

/** At most `max` items in document order: first one of each distinct key, then repeats while there is room. */
export function boundedPlaces<T>(items: T[], key: (x: T) => string, max = LINKS_PER_NOTE): T[] {
  if (items.length <= max) return items;
  const firsts = new Set<number>();
  const seen = new Set<string>();
  for (let i = 0; i < items.length && seen.size < max; i++) {
    const k = key(items[i]);
    if (seen.has(k)) continue;
    seen.add(k);
    firsts.add(i);
  }
  let repeats = max - firsts.size;
  return items.filter((x, i) => firsts.has(i) || (repeats > 0 && seen.has(key(x)) && repeats-- > 0));
}

/** Stamp of the file a note was indexed from, or null when it cannot tell a later change apart. */
function fileStamp(file: IndexedFile | undefined): string | null {
  if (file?.mtime === undefined || file.size === undefined) return null;
  // A file system with whole seconds only: a change within the same second (same size) would look unchanged.
  if (file.mtime % 1000 === 0 && (file.readAt ?? Date.now()) - file.mtime < 2000) return null;
  return `${INDEX_FORMAT}|${file.mtime}|${file.size}`;
}

export class Indexer {
  private resolvers = new Map<string, LinkResolver>();
  /**
   * Order of what the index holds (Q-207): a caller takes a mark before reading a note; what was read later wins,
   * whatever finishes first. Per note the mark of what the index holds (or of its removal); folders removed per vault
   * (the last ones; anything read before older removals counts as out of date).
   */
  private seq = 0;
  private written = new Map<string, number>();
  /** Marks below this were dropped from `written` (memory bound): whether something newer is in is unknown. */
  private writtenFloor = 0;
  private removedFolders = new Map<string, { list: [string, number][]; floor: number }>();
  /**
   * A state read so long ago that the order can no longer tell whether it is out of date (beyond the bounds above):
   * not written – the owner reads the note again from disk (set by the workspace).
   */
  onStale: ((vaultId: string, path: string) => void) | null = null;

  constructor(
    private db: Database,
    /** All file paths of a vault (notes and attachments). */
    private paths: (vaultId: string) => string[],
  ) {}

  invalidate(vaultId: string) {
    this.resolvers.delete(vaultId);
  }

  /** The file list link resolution is built from (the export worker builds the same resolver, R2-P02). */
  filePaths(vaultId: string): string[] {
    return this.paths(vaultId);
  }

  resolver(vaultId: string): LinkResolver {
    let r = this.resolvers.get(vaultId);
    if (!r) {
      r = createLinkResolver(this.paths(vaultId));
      this.resolvers.set(vaultId, r);
    }
    return r;
  }

  /** Per vault: changes with every write to its index (2.19, U-T: cached task lists know when they are out of date). */
  private versions = new Map<string, number>();
  private versionSeq = 0;
  version(vaultId: string): number {
    return this.versions.get(vaultId) ?? 0;
  }
  private changed(vaultId: string) {
    this.versions.set(vaultId, ++this.versionSeq);
  }

  /** Mark to take before reading a note that is indexed later (`index`, `indexInSteps`). */
  mark(): number {
    return ++this.seq;
  }

  /**
   * Nothing read after `mark` is in the index for this note already, nor was the note removed since. When that can
   * no longer be told (older than what is remembered), false as well, and the note is read again (`onStale`).
   */
  private upToDate(vaultId: string, path: string, mark: number): boolean {
    const w = this.written.get(vaultId + '\0' + path);
    if (w !== undefined && w > mark) return false;
    const r = this.removedFolders.get(vaultId);
    if (r?.list.some(([p, t]) => t > mark && path.startsWith(p + '/'))) return false;
    if ((w === undefined && mark < this.writtenFloor) || (r && mark < r.floor)) {
      this.onStale?.(vaultId, path);
      return false;
    }
    return true;
  }

  private setWritten(vaultId: string, path: string, mark: number) {
    this.written.set(vaultId + '\0' + path, mark);
    if (this.written.size <= 100_000) return;
    // Bounded: the older half goes (marks of states read long ago).
    const floor = this.seq - 50_000;
    for (const [k, m] of this.written) if (m < floor) this.written.delete(k);
    this.writtenFloor = Math.max(this.writtenFloor, floor);
  }

  /** The vault is deleted: nothing of it to remember. */
  forgetVault(vaultId: string) {
    for (const k of this.written.keys()) if (k.startsWith(vaultId + '\0')) this.written.delete(k);
    this.removedFolders.delete(vaultId);
    this.resolvers.delete(vaultId);
    this.baseCache.delete(vaultId);
    this.linkCache.delete(vaultId);
    this.tagCache.delete(vaultId);
  }

  /** Stamps of the files the notes of a vault were indexed from (Q-198). */
  stamps(vaultId: string): Map<string, string> {
    return new Map(this.db.all<{ path: string; stamp: string }>('SELECT path, stamp FROM note_stamps WHERE vault_id = ?', vaultId).map((r) => [r.path, r.stamp]));
  }

  /** The note was indexed from this very file (same index format, size and mtime). */
  unchanged(stamp: string | undefined, file: IndexedFile): boolean {
    return stamp !== undefined && stamp === fileStamp(file);
  }

  /**
   * `file`: what `content` was read from (stamp for skipping it after a restart; without it, it is indexed again
   * then). `mark`: taken before `content` was read – left out when something read later is in the index already.
   */
  index(vaultId: string, path: string, content: string, file?: IndexedFile, mark = this.mark()) {
    if (!isMarkdown(path) || !this.upToDate(vaultId, path, mark)) return;
    // Like the editor sees it ("\n" only, Q-156): snippets and counted places match the open note.
    content = normalizeEol(content);
    this.write(vaultId, path, extractMetadata(content), wordStatVariants(content), extractTasks(content), file, mark);
  }

  /**
   * `index` for a large note, its parts in turns of their own (Q-207: a 4 MB note blocked the server for 0.3–0.7 s in
   * one piece): links and properties, the counts, then the rows in one transaction. Left out when something read
   * after `mark` is in the index by then (an older state written meanwhile does not count).
   */
  async indexInSteps(vaultId: string, path: string, content: string, file?: IndexedFile, mark = this.mark()): Promise<void> {
    if (!isMarkdown(path)) return;
    const turn = () => new Promise((r) => setImmediate(r));
    content = normalizeEol(content);
    const meta = extractMetadata(content);
    await turn();
    const stats = wordStatVariants(content);
    const tasks = extractTasks(content);
    await turn();
    if (this.upToDate(vaultId, path, mark)) this.write(vaultId, path, meta, stats, tasks, file, mark);
  }

  private write(vaultId: string, path: string, meta: ReturnType<typeof extractMetadata>, stats: WordStatVariants, tasks: NoteTask[], file: IndexedFile | undefined, mark: number) {
    const targets = boundedPlaces([...meta.links.map((l) => l.target).filter(Boolean), ...meta.mdLinks], (t) => t);
    const tags = meta.tags.slice(0, TAGS_PER_NOTE);
    const refs = boundedPlaces(meta.refs, (r) => r.link);
    const embeds = boundedPlaces(meta.links.filter((l) => l.embed && l.target).map((l) => l.target), (t) => t);
    this.setWritten(vaultId, path, mark);
    this.changed(vaultId);
    this.db.transaction(() => {
      this.removeRows(vaultId, path);
      const ftsRowid = this.db.run('INSERT INTO note_fts (vault_id, path, title, body) VALUES (?, ?, ?, ?)', vaultId, path, noteTitle(path), indexText(meta.body)).lastInsertRowid;
      for (const t of targets) this.db.run('INSERT INTO note_links (vault_id, src, target) VALUES (?, ?, ?)', vaultId, path, t);
      for (const t of tags) this.db.run('INSERT INTO note_tags (vault_id, path, tag) VALUES (?, ?, ?)', vaultId, path, t);
      this.db.run('INSERT INTO note_fts_ids (vault_id, path, fts_rowid) VALUES (?, ?, ?)', vaultId, path, ftsRowid);
      this.db.run('INSERT INTO note_props (vault_id, path, props, embeds, stats, refs) VALUES (?, ?, ?, ?, ?, ?)',
        vaultId,
        path,
        JSON.stringify(jsonSafe(meta.frontmatter)),
        JSON.stringify(embeds),
        JSON.stringify(stats),
        JSON.stringify(refs),
      );
      for (const t of tasks)
        this.db.run('INSERT OR REPLACE INTO note_tasks (vault_id, path, line, status, done, text, due, tags) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', vaultId, path, t.line, t.status, isTaskDone(t.status) ? 1 : 0, t.text, t.due, JSON.stringify(t.tags));
      const stamp = fileStamp(file);
      if (stamp) this.db.run('INSERT INTO note_stamps (vault_id, path, stamp) VALUES (?, ?, ?)', vaultId, path, stamp);
    });
  }

  remove(vaultId: string, path: string) {
    this.setWritten(vaultId, path, this.mark());
    this.changed(vaultId);
    this.removeRows(vaultId, path);
  }

  /**
   * Raised whenever link rows change (every write and removal runs through removeRows, folders in removePrefix):
   * caches built from `links` (the local graph, unlinked mentions – 2.19) are valid while it stays the same, and are
   * brought up to date by the notes changed since (`linkChangesSince`).
   */
  private linkGen = 0;
  /** What changed per generation (bounded): a note's rows, or a whole vault (`path` null: a folder removed). */
  private linkLog: { gen: number; vaultId: string; path: string | null }[] = [];
  get linkGeneration(): number {
    return this.linkGen;
  }

  /** Notes whose rows changed after generation `since` (null for a whole vault), or null when that is no longer known. */
  linkChangesSince(since: number): { vaultId: string; path: string | null }[] | null {
    if (since === this.linkGen) return [];
    if (!this.linkLog.length || this.linkLog[0].gen > since + 1) return null;
    return this.linkLog.filter((e) => e.gen > since);
  }

  private linkChanged(vaultId: string, path: string | null) {
    this.linkLog.push({ gen: ++this.linkGen, vaultId, path });
    if (this.linkLog.length > 2000) this.linkLog.splice(0, 1000);
  }

  private removeRows(vaultId: string, path: string) {
    this.linkChanged(vaultId, path);
    // note_fts can only be searched by MATCH or rowid (its vault_id/path columns are UNINDEXED: filtering by them scans
    // the whole table). note_fts_ids keeps the rowid of each note (migration 26).
    const row = this.db.get<{ fts_rowid: number | bigint }>('SELECT fts_rowid FROM note_fts_ids WHERE vault_id = ? AND path = ?', vaultId, path);
    if (row) {
      this.db.run('DELETE FROM note_fts WHERE rowid = ?', row.fts_rowid);
      this.db.run('DELETE FROM note_fts_ids WHERE vault_id = ? AND path = ?', vaultId, path);
    }
    this.db.run('DELETE FROM note_links WHERE vault_id = ? AND src = ?', vaultId, path);
    this.db.run('DELETE FROM note_tags WHERE vault_id = ? AND path = ?', vaultId, path);
    this.db.run('DELETE FROM note_props WHERE vault_id = ? AND path = ?', vaultId, path);
    this.db.run('DELETE FROM note_stamps WHERE vault_id = ? AND path = ?', vaultId, path);
    this.db.run('DELETE FROM note_tasks WHERE vault_id = ? AND path = ?', vaultId, path);
  }

  /** Removes a note or every note below a folder (case-sensitive, like the paths on disk). */
  removePrefix(vaultId: string, prefix: string) {
    const lo = prefix + '/';
    const hi = prefix + '0'; // '0' follows '/': every "prefix/…" sorts between lo and hi
    let below = 0;
    this.changed(vaultId);
    this.db.transaction(() => {
      this.remove(vaultId, prefix);
      this.db.run('DELETE FROM note_fts WHERE rowid IN (SELECT fts_rowid FROM note_fts_ids WHERE vault_id = ? AND path > ? AND path < ?)', vaultId, lo, hi);
      for (const t of ['note_fts_ids', 'note_tags', 'note_props', 'note_stamps', 'note_tasks']) below += Number(this.db.run(`DELETE FROM ${t} WHERE vault_id = ? AND path > ? AND path < ?`, vaultId, lo, hi).changes);
      this.db.run('DELETE FROM note_links WHERE vault_id = ? AND src > ? AND src < ?', vaultId, lo, hi);
      this.linkChanged(vaultId, null);
    });
    // A file alone is remembered in `written`; a folder only when notes below it were in the index.
    if (!below) return;
    const r = this.removedFolders.get(vaultId) ?? { list: [], floor: 0 };
    r.list.push([prefix, this.mark()]);
    if (r.list.length > 1000) r.floor = r.list.shift()![1];
    this.removedFolders.set(vaultId, r);
  }

  indexedPaths(vaultId: string): string[] {
    return this.db.all<{ path: string }>('SELECT path FROM note_props WHERE vault_id = ?', vaultId).map((r) => r.path);
  }

  /**
   * Every path the index holds rows for (S-131): not only those with properties – a row left in the search table, the
   * tasks or the tags alone (an older version, a crash) is swept with the notes gone while the server was off.
   */
  rowPaths(vaultId: string): string[] {
    return this.db
      .all<{ path: string }>(
        'SELECT path FROM note_props WHERE vault_id = ? UNION SELECT path FROM note_fts_ids WHERE vault_id = ? UNION SELECT DISTINCT path FROM note_tasks WHERE vault_id = ? UNION SELECT DISTINCT path FROM note_tags WHERE vault_id = ?',
        vaultId,
        vaultId,
        vaultId,
        vaultId,
      )
      .map((r) => r.path);
  }

  /**
   * Consistency sweep of the search table (S-131): rows of `note_fts` that no `note_fts_ids` row points to belong to
   * no note any more (a version before migration 26 kept duplicates, a crash) – the plain search by vault would still
   * find their text. Removed in batches with turns in between, at most `maxRows` per call. Returns how many went.
   */
  async sweepOrphans(maxRows = 50_000, batch = 500): Promise<number> {
    let gone = 0;
    while (gone < maxRows) {
      const rows = this.db.all<{ rowid: number | bigint }>('SELECT rowid FROM note_fts WHERE rowid NOT IN (SELECT fts_rowid FROM note_fts_ids) LIMIT ?', Math.min(batch, maxRows - gone));
      if (!rows.length) break;
      this.db.transaction(() => {
        for (const r of rows) this.db.run('DELETE FROM note_fts WHERE rowid = ?', r.rowid);
      });
      gone += rows.length;
      await new Promise((r) => setImmediate(r));
    }
    return gone;
  }

  /** Raw link targets of all notes (wikilinks and Markdown links). */
  links(vaultId: string): { src: string; target: string }[] {
    return this.db.all<{ src: string; target: string }>('SELECT src, target FROM note_links WHERE vault_id = ?', vaultId);
  }

  /**
   * Link rows that may resolve to `path` (Q1-04/V1-04: not every row of the vault per opened note). A link to a file
   * always holds its name; SQLite's LIKE folds ASCII only, so it filters by the longest ASCII run of the name (a
   * superset, resolved exactly afterwards). Without such a run every row is read. The run comes from the NFC form: a
   * name stored in NFD (Finder, SMB: "Ka\u0308se") would give "Ka", which a link written as "Käse" does not hold (Q-70);
   * the ASCII runs of the NFC form are in both spellings.
   */
  private linksMaybeTo(vaultId: string, path: string): { src: string; target: string }[] {
    const name = noteTitle(path).normalize('NFC');
    const run = (name.match(/[\x20-\x7e]+/g) ?? []).map((x) => x.trim()).sort((x, y) => y.length - x.length)[0] ?? '';
    if (run.length < 2) return this.links(vaultId);
    const like = '%' + run.replace(/[%_\\]/g, '\\$&') + '%';
    return this.db.all<{ src: string; target: string }>("SELECT src, target FROM note_links WHERE vault_id = ? AND target LIKE ? ESCAPE '\\'", vaultId, like);
  }

  /** Link targets that can point into another vault ("Vault:path"): the vault universe reads only these (Q1-04). */
  vaultLinks(vaultId: string): { src: string; target: string }[] {
    return this.db.all<{ src: string; target: string }>("SELECT src, target FROM note_links WHERE vault_id = ? AND instr(target, ':') > 1", vaultId);
  }

  /** Word/character counts per note for the four counting variants ('' | 'c' code | 'f' frontmatter | 'cf'). */
  wordStats(vaultId: string): Map<string, WordStatVariants> {
    const out = new Map<string, WordStatVariants>();
    for (const r of this.db.all<{ path: string; stats: string | null }>('SELECT path, stats FROM note_props WHERE vault_id = ?', vaultId)) {
      try {
        if (r.stats) out.set(r.path, JSON.parse(r.stats));
      } catch {
        /* reindexed on next tree build */
      }
    }
    return out;
  }

  search(vaultId: string, query: string, limit = 50, hidden: Hidden = none, budget: SearchBudget = searchBudget()): SearchHit[] {
    // Alternatives (Q1-08): `a OR b`, groups multiplied out – each runs as a query of its own (operators included), the
    // hits are merged: by rank (bm25 of the same table, comparable), notes found by filters alone after them by path.
    const clauses = parseSearchClauses(query);
    if (!clauses.length) return [];
    let hiddenN: number | undefined;
    const ctx: ClauseContext = { hidden, budget, hiddenCount: () => (hiddenN ??= this.hiddenCount(vaultId, hidden)), tagPaths: this.tagPathsOnce(vaultId) };
    let rows: ClauseRow[];
    if (clauses.length === 1) rows = this.clauseRows(vaultId, clauses[0], limit, ctx);
    else {
      // Alternatives of words and phrases alone (no operators, no exclusions) go to the index as one MATCH
      // `(a) OR (b)`: one query and one ranking instead of one per alternative.
      const plain = clauses.filter((c) => !hasSearchOperators(c) && !hasTagOperators(c) && ftsQuery(c.text));
      const runs: [SearchClause, string | undefined][] = plain.length > 1
        ? [[plain[0], plain.map((c) => `(${ftsQuery(c.text)})`).join(' OR ')], ...clauses.filter((c) => !plain.includes(c)).map((c): [SearchClause, undefined] => [c, undefined])]
        : clauses.map((c): [SearchClause, undefined] => [c, undefined]);
      const best = new Map<string, ClauseRow>();
      for (const [c, match] of runs) {
        for (const r of this.clauseRows(vaultId, c, limit, ctx, match)) {
          const had = best.get(r.path);
          if (!had || (r.score !== undefined && (had.score === undefined || r.score < had.score))) best.set(r.path, r);
        }
      }
      rows = [...best.values()].sort((a, b) =>
        a.score !== undefined && b.score !== undefined ? a.score - b.score : a.score !== undefined ? -1 : b.score !== undefined ? 1 : a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
      );
    }
    const texts = clauses.map((c) => ftsQuery(c.text)).filter(Boolean);
    const match = texts.length > 1 ? texts.map((m) => `(${m})`).join(' OR ') : (texts[0] ?? '');
    return rows.slice(0, limit).map((r) => {
      // Found by filters alone (tags, path, exclusions): listed without places.
      if (r.body === undefined) return { path: r.path, title: r.title, snippet: '' };
      // FTS picks the notes; every place of the query in the body comes from scanning it (same rules as the index).
      // Bounded per note and per request (Q1-03): the first PLACES_SCAN_CHARS of a note, PLACES_SCAN_TOTAL in all.
      const body = r.body ?? '';
      const scan = Math.min(body.length, PLACES_SCAN_CHARS, Math.max(0, budget.places ?? PLACES_SCAN_TOTAL));
      if (budget.places !== undefined) budget.places -= scan;
      const text = scan < body.length ? body.slice(0, scan) : body;
      const occurrences = scan ? findOccurrences(text, query.trim()) : [];
      const matches = scan ? matchSnippets(text, query.trim(), { max: MATCHES_PER_NOTE, occurrences }) : [];
      const total = occurrences.length;
      // FTS5's snippet is quadratic in the hits of a note: not for long ones (W4-C, Q1-03).
      const snippet = matches[0]?.snippet ?? (body.length <= PLACES_SCAN_CHARS ? escapeSnippet(this.ftsSnippet(r.rowid, match)) : '');
      const hit: SearchHit = { path: r.path, title: r.title, snippet };
      if (matches.length) {
        hit.matches = matches;
        hit.total = total;
      }
      return hit;
    });
  }

  /**
   * The rows of one alternative of a query, best first (at most `limit`, hidden notes left out). Operators (Q-74):
   * `path:`/`file:` narrow the notes by path, `tag:` by tags (Q1-08), `-word` leaves notes out; the rest is the text.
   * Rows without `body` come from the filters alone (no text searched).
   */
  private clauseRows(vaultId: string, c: SearchClause, limit: number, ctx: ClauseContext, match = ftsQuery(c.text)): ClauseRow[] {
    const { hidden, budget } = ctx;
    const allow = this.tagFilter(c, ctx.tagPaths);
    if (!match && !hasSearchOperators(c) && !allow) return [];
    // Terms with punctuation are not given to the index (it would split `c#` into `c`, Q-200): the text decides.
    const excl = c.exclude.filter((w) => /[\p{L}\p{N}]/u.test(w) && !isLiteralExclude(w));
    const exclMatch = excl.map((w) => '"' + w.replace(/"/g, '""') + '"*').join(' OR ');
    const literal = c.exclude.some(isLiteralExclude);
    const keep = (r: { title: string; body: string }) => !hasExcluded(r.title + '\n' + (r.body ?? ''), c);
    if (!match) {
      // Tags without text: the candidates are the notes of the rarest tag, not every note of the vault.
      const only = c.tags.length ? c.tags.map(ctx.tagPaths).reduce((a, b) => (b.size < a.size ? b : a)) : null;
      return this.listByPath(vaultId, c, exclMatch, limit, hidden, literal ? keep : null, budget, allow, only);
    }
    // Excluded words left out by the index already (checked again below with the same rules as the places).
    const fts = exclMatch ? `(${match}) NOT (${exclMatch})` : match;
    // No snippet() here: FTS5 builds it in time quadratic in the hits of a note (a long note and a one-letter prefix
    // blocked the whole server for seconds, Tester W4-C) – the places come from scanning the body below.
    // Read-locked notes go before the cut, as with the path operators: otherwise better ranked locked notes could
    // take every place of the visible ones (S-29).
    // With literal terms the texts decide which notes are left: the notes in rank order until enough are kept.
    // Only read-locked notes in the way (Q1-09): the vault's own ranking with room for all of them – at most
    // `hiddenCount` of the rows go, so the visible ones are the same as from `scopedRows`, without ranking every note of
    // the server (bm25 uses the statistics of the whole table either way).
    // Tags narrow like the path operators: the allowed notes of the vault, the MATCH once in rank order (Q-192).
    const rows: ClauseRow[] =
      hasPathOperators(c) || allow || literal
        ? this.scopedRows(vaultId, c, fts, limit * 2, hidden, literal ? keep : null, budget, allow)
        : this.db.all<ClauseRow>(
            'SELECT rowid, path, title, body, bm25(note_fts, 0, 0, 5, 1) AS score FROM note_fts WHERE vault_id = ? AND note_fts MATCH ? ORDER BY score LIMIT ?',
            vaultId,
            fts,
            limit * 2 + ctx.hiddenCount(),
          );
    return rows.filter((r) => !hidden(r.path) && (literal || keep(r as FtsRow))).slice(0, limit);
  }

  /** Path test of a clause's tags (`tag:` all present, `-tag:` none), or null without tag operators (Q1-08). */
  private tagFilter(c: SearchClause, tagPaths: (tag: string) => Set<string>): ((path: string) => boolean) | null {
    if (!hasTagOperators(c)) return null;
    const need = c.tags.map(tagPaths);
    const not = c.notTags.map(tagPaths);
    return (p) => need.every((s) => s.has(p)) && !not.some((s) => s.has(p));
  }

  /**
   * Paths per tag for one request: the vault's tag spellings are read once, each tag's notes once (index
   * `note_tags_vault`). A tag also finds the ones below it (x/…); case does not matter (folded in JS, Q1-08).
   */
  private tagPathsOnce(vaultId: string): (tag: string) => Set<string> {
    let spellings: string[] | null = null;
    const memo = new Map<string, Set<string>>();
    return (tag) => {
      const want = tag.toLowerCase();
      let set = memo.get(want);
      if (set) return set;
      spellings ??= this.db.all<{ tag: string }>('SELECT DISTINCT tag FROM note_tags WHERE vault_id = ?', vaultId).map((r) => r.tag);
      set = new Set<string>();
      for (const t of spellings) {
        const low = t.toLowerCase();
        if (low !== want && !low.startsWith(want + '/')) continue;
        for (const r of this.db.all<{ path: string }>('SELECT path FROM note_tags WHERE vault_id = ? AND tag = ?', vaultId, t)) set.add(r.path);
      }
      memo.set(want, set);
      return set;
    };
  }

  /**
   * The best `max` notes of a MATCH among those the path operators allow (Q-192). Not as `rowid IN (…)` next to the
   * MATCH: FTS5 evaluates the MATCH once per listed rowid (~2 ms each – seconds per keystroke in a large vault, a
   * minute for the search over all vaults). The MATCH runs once, rowids in rank order only (no texts), filtered here;
   * the texts are read for the picked notes alone. With `keep`, each note's text is read in rank order and only notes it
   * keeps count (excluded terms with punctuation, Q-200; as much text as `budget` has left).
   */
  private scopedRows(vaultId: string, ops: SearchOperators, fts: string, max: number, hidden: Hidden, keep: ((r: FtsRow) => boolean) | null, budget: SearchBudget, allow: ((path: string) => boolean) | null = null): ClauseRow[] {
    const allowed = new Set<number>();
    for (const r of this.db.all<{ path: string; fts_rowid: number | bigint }>('SELECT path, fts_rowid FROM note_fts_ids WHERE vault_id = ?', vaultId)) {
      if (matchesSearchPath(r.path, ops) && (!allow || allow(r.path)) && !hidden(r.path)) allowed.add(Number(r.fts_rowid));
    }
    if (!allowed.size) return [];
    const picked: { rowid: number | bigint; score: number }[] = [];
    const out: ClauseRow[] = [];
    const read = this.literalReader(budget);
    for (const r of this.db.all<{ rowid: number | bigint; score: number }>('SELECT rowid, bm25(note_fts, 0, 0, 5, 1) AS score FROM note_fts WHERE note_fts MATCH ? ORDER BY score', fts)) {
      if (!allowed.has(Number(r.rowid))) continue;
      if (keep) {
        const row = read(r.rowid);
        if (row === null) break;
        if (row && keep(row)) out.push({ ...row, score: r.score });
        if (out.length >= max) break;
        continue;
      }
      picked.push(r);
      if (picked.length >= max) break;
    }
    return keep ? out : picked.flatMap((p) => this.db.all<FtsRow>('SELECT rowid, path, title, body FROM note_fts WHERE rowid = ?', p.rowid).map((row) => ({ ...row, score: p.score })));
  }

  /** Reads notes by rowid for the literal check: `null` (and `budget.truncated`) once the budget's text is read. */
  private literalReader(budget: SearchBudget): (rowid: number | bigint) => FtsRow | undefined | null {
    return (rowid) => {
      if (budget.left <= 0) {
        budget.truncated = true;
        return null;
      }
      const row = this.db.get<FtsRow>('SELECT rowid, path, title, body FROM note_fts WHERE rowid = ?', rowid);
      if (row) budget.left -= (row.body ?? '').length + (row.title ?? '').length;
      return row;
    };
  }

  /** How many notes of the vault are hidden. */
  private hiddenCount(vaultId: string, hidden: Hidden): number {
    if (hidden === none) return 0;
    let n = 0;
    for (const r of this.db.all<{ path: string }>('SELECT path FROM note_fts_ids WHERE vault_id = ?', vaultId)) if (hidden(r.path)) n++;
    return n;
  }

  /** FTS5's own snippet of one note – only when scanning found no place of its own (e.g. a hit in the title alone). */
  private ftsSnippet(rowid: number | bigint, match: string): string {
    const row = this.db.get<{ snippet: string }>(`SELECT snippet(note_fts, 3, '<mark>', '</mark>', '…', 12) AS snippet FROM note_fts WHERE note_fts MATCH ? AND rowid = ?`, match, rowid);
    return row?.snippet ?? '';
  }

  /**
   * A query of operators only (`path:x`, `-wort` …): the notes in path order, without places. Reads paths only – the
   * candidates come from note_fts_ids (indexed by vault), the excluded ones from one FTS MATCH (rowids, no texts) –
   * and stops after `limit` notes (Q-74, against long scans of every note's text per keystroke).
   */
  private listByPath(vaultId: string, ops: SearchOperators, exclMatch: string, limit: number, hidden: Hidden, keep: ((r: FtsRow) => boolean) | null, budget: SearchBudget, allow: ((path: string) => boolean) | null = null, only: ReadonlySet<string> | null = null): ClauseRow[] {
    const ok = (p: string) => matchesSearchPath(p, ops) && (!allow || allow(p));
    // With `only` (the notes of a tag) their rowids are looked up one by one, and only when exclusions need them.
    const rowidOf = (p: string) => this.db.get<{ fts_rowid: number | bigint }>('SELECT fts_rowid FROM note_fts_ids WHERE vault_id = ? AND path = ?', vaultId, p)?.fts_rowid ?? -1;
    const candidates: { path: string; fts_rowid: number | bigint | null }[] = only
      ? [...only].filter(ok).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).map((p) => ({ path: p, fts_rowid: null }))
      : this.db.all<{ path: string; fts_rowid: number | bigint }>('SELECT path, fts_rowid FROM note_fts_ids WHERE vault_id = ? ORDER BY path', vaultId).filter((r) => ok(r.path));
    let excluded: Set<number> | null = null;
    if (exclMatch && candidates.length) {
      excluded = new Set(
        this.db
          // The MATCH alone (rowids of every vault, no texts): next to `rowid IN (…)` FTS5 evaluated it once per
          // candidate (Q-192, 23 s for `file:M -masse` in 13 000 notes).
          .all<{ rowid: number | bigint }>('SELECT rowid FROM note_fts WHERE note_fts MATCH ?', exclMatch)
          .map((r) => Number(r.rowid)),
      );
    }
    const out: ClauseRow[] = [];
    const read = this.literalReader(budget);
    for (const r of candidates) {
      if (out.length >= limit) break;
      if (hidden(r.path)) continue;
      const rowid = r.fts_rowid ?? (excluded || keep ? rowidOf(r.path) : -1);
      if (excluded?.has(Number(rowid))) continue;
      if (keep) {
        // Excluded terms with punctuation: the note's text decides (Q-200).
        const row = read(rowid);
        if (row === null) break;
        if (!row || !keep(row)) continue;
      }
      out.push({ rowid, path: r.path, title: noteTitle(r.path) });
    }
    return out;
  }

  backlinks(vaultId: string, path: string, hidden: Hidden = none): LinkInfo[] {
    const resolve = this.resolver(vaultId);
    const counts = new Map<string, number>();
    for (const row of this.linksMaybeTo(vaultId, path)) {
      if (row.src === path || hidden(row.src)) continue;
      if (resolve(row.target, row.src) === path) counts.set(row.src, (counts.get(row.src) ?? 0) + 1);
    }
    return [...counts]
      .map(([p, count]): LinkInfo => ({ path: p, title: noteTitle(p), count }))
      .sort((a, b) => a.title.localeCompare(b.title))
      .map((b, i) => {
        // The places of the links in the source (Q-73): its line with the link marked, like Obsidian's backlinks pane.
        // Only for the first sources (each one reads its text); the rest are listed with their count.
        if (i >= BACKLINKS_WITH_PLACES) return b;
        const body = this.db.get<{ body: string }>('SELECT body FROM note_fts WHERE rowid = (SELECT fts_rowid FROM note_fts_ids WHERE vault_id = ? AND path = ?)', vaultId, b.path)?.body ?? '';
        const places = linkPlaces(body, (target) => resolve(target, b.path) === path);
        return places.length ? { ...b, places } : b;
      });
  }

  outgoing(vaultId: string, path: string): (LinkInfo & { resolved: boolean })[] {
    const resolve = this.resolver(vaultId);
    const counts = new Map<string, { resolved: boolean; count: number }>();
    for (const row of this.db.all<{ target: string }>('SELECT target FROM note_links WHERE vault_id = ? AND src = ?', vaultId, path)) {
      const r = resolve(row.target, path);
      const key = r ?? row.target;
      const e = counts.get(key) ?? { resolved: !!r, count: 0 };
      e.count++;
      counts.set(key, e);
    }
    return [...counts].map(([p, e]) => ({ path: p, title: e.resolved ? noteTitle(p) : p, count: e.count, resolved: e.resolved }));
  }

  /** Tags of the vault: case does not matter (like Obsidian, Q1-08) – listed under their first spelling. */
  tags(vaultId: string, hidden: Hidden = none): TagInfo[] {
    const counts = new Map<string, { tag: string; paths: Set<string> }>();
    for (const r of this.db.all<{ tag: string; path: string }>('SELECT tag, path FROM note_tags WHERE vault_id = ? ORDER BY rowid', vaultId)) {
      if (hidden(r.path)) continue;
      const key = r.tag.toLowerCase();
      let e = counts.get(key);
      if (!e) counts.set(key, (e = { tag: r.tag, paths: new Set<string>() }));
      e.paths.add(r.path);
    }
    return [...counts.values()].map(({ tag, paths }) => ({ tag, count: paths.size })).sort((a, b) => a.tag.localeCompare(b.tag, undefined, { sensitivity: 'base' }));
  }

  /**
   * Aliases of the notes (`aliases`/`alias` in the frontmatter, any case like Obsidian; a text value is split at commas)
   * for the [[ suggestions (2.19, Q-37). Read-locked notes are left out.
   */
  aliases(vaultId: string, hidden: Hidden = none): { path: string; alias: string }[] {
    const out: { path: string; alias: string }[] = [];
    // Only rows that can hold one are parsed ("alias" in the JSON text; LIKE ignores case for ASCII).
    for (const r of this.db.all<{ path: string; props: string }>("SELECT path, props FROM note_props WHERE vault_id = ? AND props LIKE '%alias%'", vaultId)) {
      if (hidden(r.path)) continue;
      let props: Record<string, unknown>;
      try {
        props = JSON.parse(r.props);
      } catch {
        continue;
      }
      const seen = new Set<string>();
      for (const [key, value] of Object.entries(props)) {
        if (!/^alias(?:es)?$/i.test(key)) continue;
        const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
        for (const v of list) {
          if (v == null || typeof v === 'object') continue;
          const alias = String(v).trim();
          if (!alias || seen.has(alias)) continue;
          seen.add(alias);
          out.push({ path: r.path, alias });
        }
      }
    }
    return out;
  }

  /** Notes with the tag or one of its nested tags; case does not matter (like Obsidian, Q1-08 – SQLite folds ASCII only). */
  notesWithTag(vaultId: string, tag: string, hidden: Hidden = none): string[] {
    return [...this.tagPathsOnce(vaultId)(tag)].filter((p) => !hidden(p)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  }

  /**
   * Everything a base (.base view) needs to evaluate filters and formulas, per note: frontmatter,
   * tags and raw link targets resolved to vault paths. Hidden notes are left out entirely.
   *
   * The data of all notes is cached per vault (R2-P07: 0.5–0.7 s for 20 000 notes on every call) while the index
   * (`version`) and the link resolution (the file list) stay the same; `hidden` filters afterwards, per call – the
   * cache holds nothing user-dependent. Entries are frozen and shared between calls: never change them, copy.
   */
  baseData(vaultId: string, hidden: Hidden = none): Map<string, BaseNoteData> {
    const all = this.allBaseData(vaultId);
    const out = new Map<string, BaseNoteData>();
    for (const [p, d] of all) if (!hidden(p)) out.set(p, d);
    return out;
  }

  /** Raw link rows with their resolved target (null: dangling), cached like `baseData` (R2-P07, the graph). */
  resolvedLinks(vaultId: string): readonly ResolvedLink[] {
    return this.cached(this.linkCache, vaultId, () => {
      const resolve = this.resolver(vaultId);
      return Object.freeze(this.links(vaultId).map((r) => Object.freeze({ src: r.src, target: r.target, resolved: resolve(r.target, r.src) })));
    }, (v) => v.length);
  }

  /** Every indexed note with its tags (in index order), cached like `baseData` (R2-P07, the graph). */
  noteTags(vaultId: string): ReadonlyMap<string, readonly string[]> {
    return this.cached(this.tagCache, vaultId, () => {
      const out = new Map<string, string[]>(this.indexedPaths(vaultId).map((p) => [p, []]));
      for (const r of this.db.all<{ path: string; tag: string }>('SELECT path, tag FROM note_tags WHERE vault_id = ? ORDER BY rowid', vaultId)) out.get(r.path)?.push(r.tag);
      for (const t of out.values()) Object.freeze(t);
      return out;
    }, (v) => v.size);
  }

  private baseCache = new Map<string, DerivedCache<ReadonlyMap<string, BaseNoteData>>>();
  private linkCache = new Map<string, DerivedCache<readonly ResolvedLink[]>>();
  private tagCache = new Map<string, DerivedCache<ReadonlyMap<string, readonly string[]>>>();

  /**
   * A value derived from the index of a vault and its link resolution: valid while `version` and the resolver (new
   * after every change of the file list, `invalidate`) are the same. Few vaults and entries at most (LRU).
   */
  private cached<T>(cache: Map<string, DerivedCache<T>>, vaultId: string, build: () => T, size: (v: T) => number): T {
    const version = this.version(vaultId);
    const resolver = this.resolver(vaultId);
    const hit = cache.get(vaultId);
    if (hit && hit.version === version && hit.resolver === resolver) {
      cache.delete(vaultId);
      cache.set(vaultId, hit);
      return hit.value;
    }
    cache.delete(vaultId);
    const value = build();
    const entry = { version, resolver, value, size: size(value) };
    cache.set(vaultId, entry);
    let total = 0;
    for (const e of cache.values()) total += e.size;
    for (const [k, e] of cache) {
      if (cache.size <= DERIVED_CACHE_VAULTS && total <= DERIVED_CACHE_ENTRIES) break;
      if (e === entry) continue;
      cache.delete(k);
      total -= e.size;
    }
    // A single vault above the bound is not kept at all.
    if (entry.size > DERIVED_CACHE_ENTRIES) cache.delete(vaultId);
    return value;
  }

  private allBaseData(vaultId: string): ReadonlyMap<string, BaseNoteData> {
    return this.cached(this.baseCache, vaultId, () => {
      const resolve = this.resolver(vaultId);
      const out = new Map<string, BaseNoteData>();
      for (const r of this.db.all<{ path: string; props: string; embeds: string; refs: string | null }>('SELECT path, props, embeds, refs FROM note_props WHERE vault_id = ?', vaultId)) {
        let props: Record<string, unknown> = {};
        let embeds: string[] = [];
        let refs: BaseNoteData['refs'];
        try {
          props = JSON.parse(r.props);
          embeds = (JSON.parse(r.embeds) as string[]).map((t) => resolve(t, r.path) ?? t);
          if (r.refs) refs = JSON.parse(r.refs);
        } catch {
          /* ignore */
        }
        out.set(r.path, { props, tags: [], links: [], embeds, ...(refs ? { refs } : {}) });
      }
      for (const [p, tags] of this.noteTags(vaultId)) out.get(p)?.tags.push(...tags);
      // Distinct targets per note through a Set (was `includes`: quadratic in a note's links, Q1-04).
      const seen = new Map<string, Set<string>>();
      // The link rows resolved once for the graph and the bases (one query instead of two when both are cold).
      for (const r of this.resolvedLinks(vaultId)) {
        const e = out.get(r.src);
        if (!e) continue;
        const t = r.resolved ?? r.target;
        let set = seen.get(r.src);
        if (!set) seen.set(r.src, (set = new Set()));
        if (set.has(t)) continue;
        set.add(t);
        e.links.push(t);
      }
      for (const d of out.values()) deepFreeze(d);
      return out;
    }, (v) => v.size);
  }
}

/** The text of a note for the full-text index: at most INDEX_TEXT_CHARS (Q1-03), never half a surrogate pair. */
export function indexText(body: string): string {
  if (body.length <= INDEX_TEXT_CHARS) return body;
  let end = INDEX_TEXT_CHARS;
  const c = body.charCodeAt(end - 1);
  if (c >= 0xd800 && c <= 0xdbff) end--;
  return body.slice(0, end);
}

/** YAML values that JSON cannot represent (dates) become strings, like Obsidian stores them. */
function jsonSafe(v: unknown): unknown {
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v.toISOString().replace(/T00:00:00\.000Z$/, '').replace(/\.000Z$/, '');
  if (Array.isArray(v)) return v.map(jsonSafe);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, jsonSafe(x)]));
  if (typeof v === 'number' && !Number.isFinite(v)) return null;
  if (typeof v === 'bigint') return Number(v);
  return v;
}

/** Backlink sources (in title order) whose places are listed; further sources come with their count only. */
export const BACKLINKS_WITH_PLACES = 50;
/** Places of a backlink listed at most per source note. */
export const PLACES_PER_BACKLINK = 20;
const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Lines of a note body with links whose target `isTarget` accepts, as HTML snippets: the line (trimmed, cut to about
 * 160 characters around the first link) with every such link in <mark>. Links in code are no links.
 */
export function linkPlaces(body: string, isTarget: (target: string) => boolean, max = PLACES_PER_BACKLINK): { snippet: string }[] {
  // Same masking as the index (fences, inline code; same length, positions stay), linear (S-65). Links in %% comments
  // count like in Obsidian (Q-175).
  const masked = maskCode(body, false);
  // Markdown links once over the whole text (a title or target may go over a line break): each belongs to the line
  // it starts on. Reference definitions (`[r]: Ziel.md`) count like in the index (Q-140).
  const mdAll = markdownLinksAndDefinitions(masked);
  let md = 0;
  const out: { snippet: string }[] = [];
  let start = 0;
  for (const line of masked.split('\n')) {
    const lineStart = start;
    const text = body.slice(start, start + line.length);
    start += line.length + 1;
    if (out.length >= max) break;
    const marks: [number, number][] = [];
    if (line.includes('[[')) {
      for (const m of line.matchAll(WIKILINK_RE)) {
        const target = parseWikiLink(m as RegExpExecArray).target;
        if (target && isTarget(target)) marks.push([m.index!, m.index! + m[0].length]);
      }
    }
    for (; md < mdAll.length && mdAll[md].from < lineStart + line.length; md++) {
      const m = mdAll[md];
      const a = m.from - lineStart;
      const b = Math.min(m.to - lineStart, line.length);
      // An image inside a link: the outer link is marked (marks do not nest).
      if (marks.some(([x, y]) => a < y && b > x)) continue;
      const href = vaultHref(m.angle ? `<${m.href}>` : m.href);
      if (href?.target && isTarget(href.target)) marks.push([a, b]);
    }
    if (!marks.length) continue;
    marks.sort((a, b) => a[0] - b[0]);
    // Long lines: about 80 characters around the first link, cut at spaces.
    let from = 0;
    let to = text.length;
    if (text.length > 160) {
      const [a, b] = marks[0];
      from = Math.max(0, a - 80);
      to = Math.min(text.length, b + 80);
      const sp = text.indexOf(' ', from);
      if (from > 0 && sp >= 0 && sp < a) from = sp + 1;
      const ep = text.lastIndexOf(' ', to);
      if (to < text.length && ep > b) to = ep;
    }
    let html = from > 0 ? '…' : '';
    let at = from;
    for (const [a, b] of marks) {
      if (a < at || b > to) continue;
      html += escapeHtml(text.slice(at, a)) + '<mark>' + escapeHtml(text.slice(a, b)) + '</mark>';
      at = b;
    }
    html += escapeHtml(text.slice(at, to)) + (to < text.length ? '…' : '');
    out.push({ snippet: html.replace(/\s+/g, ' ').trim() });
  }
  return out;
}

/** FTS snippets contain raw note text; escape everything except our <mark> markers. */
function escapeSnippet(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/&lt;mark&gt;/g, '<mark>')
    .replace(/&lt;\/mark&gt;/g, '</mark>');
}
