/**
 * Every place of a search query in a note. The full-text index (SQLite FTS5) picks the notes but knows only one
 * snippet per note and no positions; the server lists all places with this, and the client finds the n-th place
 * again with the same function – both count alike, so a hit can name its place by number.
 *
 * Matching follows the index: case and diacritics do not matter (unicode61), every word matches at the start of a
 * word as a prefix ("Apf" finds "Äpfel"). Quoted parts are phrases. Several words count where they stand together
 * (as a phrase); only when they never do, every word on its own.
 */

/** Same pattern as the markdown package's `splitFrontmatter`: the index holds the text after it. */
const FRONTMATTER_RE = /^---\r?\n(?:|[\s\S]*?\r?\n)---(?:\r?\n|$)/;

/** Offset where the indexed body of a note starts (after a YAML frontmatter block; 0 without one). */
export function bodyOffset(source: string): number {
  const m = FRONTMATTER_RE.exec(source);
  return m ? m[0].length : 0;
}

export interface TextOccurrence {
  from: number;
  to: number;
}

/** Phrases and words of a query taken into account at most (each). */
export const MAX_UNITS = 16;

/**
 * Operators of the vault search (like Obsidian): `path:x` (path contains x), `file:x` (file name contains x) and
 * `-word` / `-"a phrase"` (notes containing it are left out). Values may be quoted. Case and diacritics do not matter.
 */
export interface SearchOperators {
  path: string[];
  file: string[];
  /** `-path:x` / `-file:x`: notes whose path / file name contains it are left out. */
  notPath: string[];
  notFile: string[];
  exclude: string[];
}

const OPERATOR_RE = /(^|\s)(?:(-?)(path|file):(?:"([^"]*)"|(\S+))|-(?:"([^"]*)"|([^\s"-][^\s"]*)))(?=\s|$)/gi;

/** Splits the operators off a query: what is left is the text searched for. */
export function parseSearchQuery(query: string): SearchOperators & { text: string } {
  const ops: SearchOperators = { path: [], file: [], notPath: [], notFile: [], exclude: [] };
  const text = query.replace(OPERATOR_RE, (_m, lead: string, neg: string | undefined, op: string | undefined, opQ?: string, opW?: string, exQ?: string, exW?: string) => {
    if (op) {
      const v = (opQ ?? opW ?? '').trim();
      const kind = op.toLowerCase() as 'path' | 'file';
      if (v) ops[neg ? (kind === 'path' ? 'notPath' : 'notFile') : kind].push(v);
    } else {
      const v = (exQ ?? exW ?? '').trim();
      if (v) ops.exclude.push(v);
    }
    return lead || ' ';
  });
  const cap = (a: string[]) => a.slice(0, MAX_UNITS);
  return { path: cap(ops.path), file: cap(ops.file), notPath: cap(ops.notPath), notFile: cap(ops.notFile), exclude: cap(ops.exclude), text: text.replace(/\s+/g, ' ').trim() };
}

/**
 * One alternative of a query (2.25, Q1-08): words and phrases (`text`, all required) plus operators, among them
 * `tag:x` / `-tag:x` (the note has / lacks tag x or one below it, x/…; case does not matter, a leading `#` is dropped).
 */
export interface SearchClause extends SearchOperators {
  tags: string[];
  notTags: string[];
  /** Words and quoted phrases, as text for `ftsQuery`. */
  text: string;
}

/** Alternatives (`OR`, also from groups multiplied out) taken into account at most: each is one index query. */
export const MAX_ALTERNATIVES = 8;

const emptyClause = (): SearchClause => ({ path: [], file: [], notPath: [], notFile: [], exclude: [], tags: [], notTags: [], text: '' });

const joinClauses = (a: SearchClause, b: SearchClause): SearchClause => ({
  path: [...a.path, ...b.path],
  file: [...a.file, ...b.file],
  notPath: [...a.notPath, ...b.notPath],
  notFile: [...a.notFile, ...b.notFile],
  exclude: [...a.exclude, ...b.exclude],
  tags: [...a.tags, ...b.tags],
  notTags: [...a.notTags, ...b.notTags],
  text: a.text && b.text ? a.text + ' ' + b.text : a.text || b.text,
});

type Token = '(' | ')' | 'OR' | SearchClause;

const unquote = (v: string) => {
  const m = /^"([^"]*)"$/.exec(v);
  return (m ? m[1] : v.replace(/"/g, '')).trim();
};

/** One term of a query as a clause: an operator, an excluded word/phrase or text. */
function termClause(raw: string): SearchClause {
  const c = emptyClause();
  const op = /^(-?)(path|file|tag):([\s\S]*)$/i.exec(raw);
  if (op) {
    const kind = op[2].toLowerCase();
    let v = unquote(op[3]);
    if (kind === 'tag') v = v.replace(/^#/, '');
    if (v) {
      const neg = !!op[1];
      const key = kind === 'path' ? (neg ? 'notPath' : 'path') : kind === 'file' ? (neg ? 'notFile' : 'file') : neg ? 'notTags' : 'tags';
      c[key].push(v);
    }
    return c;
  }
  const ex = /^-(?:"([^"]*)"|([^\s"-][^\s"]*))$/.exec(raw);
  if (ex) {
    const v = (ex[1] ?? ex[2]).trim();
    if (v) c.exclude.push(v);
    return c;
  }
  c.text = raw;
  return c;
}

/**
 * Bounds of a query (2.25, R3-EV01): groups nest at most MAX_GROUP_DEPTH deep (deeper parentheses are ignored – the
 * parser is recursive, 5 000 "(" overflowed the stack: 500 on the server, an exception in the client's search), and
 * at most MAX_QUERY_TOKENS terms, `OR`s and parentheses count (the rest is left out: each term is copied into every
 * alternative, and every hit parses the query again for its places – a 15 KB query took ~55 ms per parse).
 */
export const MAX_GROUP_DEPTH = 8;
export const MAX_QUERY_TOKENS = 256;

/** Terms, `OR` and parentheses of a query. Quotes hold spaces and parentheses; unbalanced parentheses are tolerated. */
function tokenize(query: string): Token[] {
  const out: Token[] = [];
  let depth = 0;
  // Parentheses opened beyond MAX_GROUP_DEPTH: ignored, and so are the ones that close them.
  let ignored = 0;
  for (let i = 0; i < query.length && out.length < MAX_QUERY_TOKENS; ) {
    const ch = query[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '(') {
      if (depth < MAX_GROUP_DEPTH) out.push('('), depth++;
      else ignored++;
      i++;
      continue;
    }
    if (ch === ')') {
      if (ignored > 0) ignored--;
      else if (depth > 0) out.push(')'), depth--;
      i++;
      continue;
    }
    let j = i;
    while (j < query.length && !/\s/.test(query[j])) {
      if (query[j] === '"') {
        const end = query.indexOf('"', j + 1);
        if (end < 0) {
          j = query.length;
          break;
        }
        j = end + 1;
      } else j++;
    }
    let raw = query.slice(i, j);
    i = j;
    // `b)` closes an open group (only then: a word may end with a parenthesis).
    let closes = 0;
    while (depth + ignored - closes > 0 && raw.length > 1 && raw.endsWith(')')) (raw = raw.slice(0, -1)), closes++;
    out.push(raw === 'OR' ? 'OR' : termClause(raw));
    for (; closes > 0; closes--) {
      if (ignored > 0) ignored--;
      else out.push(')'), depth--;
    }
  }
  return out;
}

const hasContent = (c: SearchClause) => {
  const u = searchUnitsOf(c.text);
  return u.phrases.length > 0 || u.words.length > 0 || hasSearchOperators(c) || hasTagOperators(c);
};

/**
 * A query as alternatives (Q1-08, like Obsidian): terms next to each other are all required, `OR` (in capitals)
 * separates alternatives and binds weaker than the space – `a b OR c` is "a and b, or c". Parentheses group:
 * `a (b OR c)` is "a and b, or a and c" (multiplied out, at most `MAX_ALTERNATIVES`). A query without `OR` is one clause.
 */
export function parseSearchClauses(query: string): SearchClause[] {
  const toks = tokenize(query);
  let at = 0;
  const cap = (list: SearchClause[]) => list.slice(0, MAX_ALTERNATIVES);
  const expr = (): SearchClause[] => {
    let alts = all();
    while (toks[at] === 'OR') {
      at++;
      alts = cap([...alts, ...all()]);
    }
    return alts;
  };
  const all = (): SearchClause[] => {
    let acc = [emptyClause()];
    while (at < toks.length && toks[at] !== 'OR' && toks[at] !== ')') {
      const t = toks[at++];
      const f = t === '(' ? group() : [t as SearchClause];
      const next: SearchClause[] = [];
      for (const a of acc) for (const b of f) if (next.length < MAX_ALTERNATIVES) next.push(joinClauses(a, b));
      acc = next;
    }
    return acc;
  };
  const group = (): SearchClause[] => {
    const e = expr();
    if (toks[at] === ')') at++;
    return e;
  };
  const out: SearchClause[] = [];
  while (at < toks.length) {
    out.push(...expr());
    if (toks[at] === ')') at++; // stray (cannot happen after tokenize, kept as a guard against loops)
  }
  const capUnits = (a: string[]) => a.slice(0, MAX_UNITS);
  return cap(
    out.filter(hasContent).map((c) => ({
      path: capUnits(c.path),
      file: capUnits(c.file),
      notPath: capUnits(c.notPath),
      notFile: capUnits(c.notFile),
      exclude: capUnits(c.exclude),
      tags: capUnits(c.tags),
      notTags: capUnits(c.notTags),
      text: c.text,
    })),
  );
}

/** True when the clause narrows the notes by tags. */
export function hasTagOperators(c: SearchClause): boolean {
  return c.tags.length > 0 || c.notTags.length > 0;
}

/** The query narrows the notes by their path (`path:`, `file:` or their negations). */
export function hasPathOperators(q: SearchOperators): boolean {
  return q.path.length > 0 || q.file.length > 0 || q.notPath.length > 0 || q.notFile.length > 0;
}

/** True when the query uses one of the operators. */
export function hasSearchOperators(q: SearchOperators): boolean {
  return hasPathOperators(q) || q.exclude.length > 0;
}

/** Path filter of the operators: every `path:` value in the path, every `file:` value in the file name, no negated one. */
export function matchesSearchPath(path: string, q: SearchOperators): boolean {
  const p = foldText(path);
  const name = p.slice(p.lastIndexOf('/') + 1);
  const inPath = (v: string) => p.includes(foldText(v));
  const inName = (v: string) => name.includes(foldText(v));
  return q.path.every(inPath) && q.file.every(inName) && !q.notPath.some(inPath) && !q.notFile.some(inName);
}

/**
 * An excluded term with punctuation (`-c#`, `-node.js`): left out literally, as a substring (case and diacritics
 * folded), like Obsidian. The index splits it into words (unicode61: `c#` → `c`), so as a word it would leave out every
 * note with a word on "c" (Q-200). Terms without letters or digits are not used at all (as before).
 */
export function isLiteralExclude(v: string): boolean {
  return /[\p{L}\p{N}]/u.test(v) && /[^\p{L}\p{N}\p{M}\s]/u.test(v);
}

/**
 * True when the text holds one of the excluded words or phrases (matched like the search: word starts, prefix; terms
 * with punctuation literally, see `isLiteralExclude`).
 */
export function hasExcluded(text: string, q: SearchOperators): boolean {
  if (!q.exclude.length) return false;
  const folded = foldText(text);
  return q.exclude.some((v) => (isLiteralExclude(v) ? folded.includes(foldText(v)) : matchesOf(folded, v, 1).length > 0));
}

/** Query → units to look for: quoted phrases and single words (as the index matches them). Operators do not count. */
export function searchUnits(query: string): { phrases: string[]; words: string[] } {
  // Every alternative's units (Q1-08): `tag:`, `OR` and parentheses are no text.
  const units = parseSearchClauses(query).map((c) => searchUnitsOf(c.text));
  const uniq = (a: string[]) => [...new Set(a)].slice(0, MAX_UNITS);
  return { phrases: uniq(units.flatMap((u) => u.phrases)), words: uniq(units.flatMap((u) => u.words)) };
}

/** Units of the text of one clause (no operators in it). */
function searchUnitsOf(query: string): { phrases: string[]; words: string[] } {
  const phrases: string[] = [];
  // Units without a letter or digit (`-`, `&`, `:`) match nothing in the index: left out, not a term that finds nothing (Q1-07).
  const wordy = (w: string) => /[\p{L}\p{N}]/u.test(w);
  const rest = query.replace(/"([^"]*)"/g, (_, p: string) => {
    if (wordy(p)) phrases.push(p.trim());
    return ' ';
  });
  const words = rest
    .replace(/"/g, ' ')
    .split(/\s+/)
    .filter(wordy);
  // Bounded: every unit is one pass over the text (and one FTS term).
  return { phrases: phrases.slice(0, MAX_UNITS), words: words.slice(0, MAX_UNITS) };
}

/** The query for SQLite FTS5: every word as prefix, phrases quoted (prefix on their last word), all required. */
export function ftsQuery(query: string): string {
  const { phrases, words } = searchUnits(query);
  const quote = (s: string) => '"' + s.replace(/"/g, '""') + '"*';
  return [...phrases.map(quote), ...words.map(quote)].join(' AND ');
}

/** Lower case without diacritics, one character for one (positions stay valid). */
export function foldText(s: string): string {
  // Same result as folding every character on its own, but unchanged runs are copied as they are and each character
  // is folded once per process (Q-199: 0.8 s for a 5 MB note before – per search hit and per excluded word).
  let out = '';
  let from = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80 && (c < 0x41 || c > 0x5a)) continue; // ASCII apart from A–Z stays
    let f = FOLDED[c];
    if (f === undefined) f = FOLDED[c] = foldUnit(s[i]);
    if (f === s[i]) continue;
    out += s.slice(from, i) + f;
    from = i + 1;
  }
  return from ? out + s.slice(from) : s;
}

/** Folded form per UTF-16 unit (filled on use). */
const FOLDED: (string | undefined)[] = [];

function foldUnit(ch: string): string {
  let f = ch.toLowerCase();
  if (f.length !== 1) f = ch;
  const bare = f.normalize('NFD').replace(/\p{M}+/gu, '');
  return bare.length === 1 ? bare : f;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Pattern of one unit: its words in order, anything but letters/digits between them, the last word as prefix. */
function unitPattern(unit: string): string | null {
  const tokens = foldText(unit)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  if (!tokens.length) return null;
  return `(?<![\\p{L}\\p{N}])${tokens.map(escapeRe).join('[^\\p{L}\\p{N}]+')}[\\p{L}\\p{N}]*`;
}

function matchesOf(folded: string, unit: string, max: number): TextOccurrence[] {
  const src = unitPattern(unit);
  if (!src) return [];
  const out: TextOccurrence[] = [];
  const re = new RegExp(src, 'gu');
  for (let m = re.exec(folded); m && out.length < max; m = re.exec(folded)) {
    if (!m[0]) {
      re.lastIndex++;
      continue;
    }
    out.push({ from: m.index, to: m.index + m[0].length });
  }
  return out;
}

/** All places of the query in the text, in order, without overlaps (at most `max`). */
export function findOccurrences(text: string, query: string, max = 500): TextOccurrence[] {
  const clauses = parseSearchClauses(query).map((c) => searchUnitsOf(c.text));
  if (!clauses.some((u) => u.phrases.length || u.words.length)) return [];
  const folded = foldText(text);
  const set = new Set<string>();
  // Per alternative (Q1-08): several words count where they stand together; otherwise each word on its own.
  for (const { phrases, words } of clauses) {
    let units = [...phrases, ...words];
    if (words.length > 1) {
      const together = words.join(' ');
      if (matchesOf(folded, together, 1).length) units = [...phrases, together];
    }
    for (const u of units) set.add(u);
  }
  const units = [...set].slice(0, MAX_UNITS * 2);
  const all = units.flatMap((u) => matchesOf(folded, u, max)).sort((a, b) => a.from - b.from || b.to - a.to);
  const out: TextOccurrence[] = [];
  for (const o of all) {
    const last = out[out.length - 1];
    if (last && o.from < last.to) continue;
    out.push(o);
    if (out.length >= max) break;
  }
  return out;
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export interface TextMatch {
  /** HTML: the text around the place with the found words in <mark>, "…" where it was cut. */
  snippet: string;
  /** Number of the place's first occurrence in `findOccurrences` (0-based) – the client jumps there. */
  nth: number;
}

/**
 * The places of the query as snippets: occurrences close to each other share one snippet (like the hits of a
 * search panel), each snippet about `radius` characters of context to both sides, on one line.
 */
export function matchSnippets(text: string, query: string, opts: { max?: number; radius?: number; occurrences?: TextOccurrence[] } = {}): TextMatch[] {
  const radius = opts.radius ?? 48;
  const max = opts.max ?? 50;
  const occ = opts.occurrences ?? findOccurrences(text, query);
  const out: TextMatch[] = [];
  for (let i = 0; i < occ.length && out.length < max; ) {
    const first = i;
    let end = occ[i].to;
    // Close places share a snippet – within one paragraph.
    while (i + 1 < occ.length && occ[i + 1].from - end <= radius && !text.slice(end, occ[i + 1].from).includes('\n\n')) end = occ[++i].to;
    i++;
    const group = occ.slice(first, i);
    let from = Math.max(0, group[0].from - radius);
    let to = Math.min(text.length, end + radius);
    // Not across paragraphs; a cut inside a paragraph moves to the next word boundary and is marked with "…".
    let cutStart = from > 0;
    let cutEnd = to < text.length;
    const before = text.lastIndexOf('\n\n', group[0].from);
    if (before >= 0 && before + 2 >= from) (from = before + 2), (cutStart = false);
    const after = text.indexOf('\n\n', end);
    if (after >= 0 && after <= to) (to = after), (cutEnd = false);
    if (cutStart && /[\p{L}\p{N}]/u.test(text[from - 1] ?? '')) {
      const sp = text.indexOf(' ', from);
      if (sp >= 0 && sp < group[0].from) from = sp + 1;
    }
    if (cutEnd && /[\p{L}\p{N}]/u.test(text[to] ?? '')) {
      const sp = text.lastIndexOf(' ', to);
      if (sp > end) to = sp;
    }
    let html = cutStart ? '…' : '';
    let at = from;
    for (const o of group) {
      html += escapeHtml(text.slice(at, o.from)) + '<mark>' + escapeHtml(text.slice(o.from, o.to)) + '</mark>';
      at = o.to;
    }
    html += escapeHtml(text.slice(at, to)) + (cutEnd ? '…' : '');
    out.push({ snippet: html.replace(/\s+/g, ' ').trim(), nth: first });
  }
  return out;
}
