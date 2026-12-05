export type TextOp = { retain: number } | { insert: string } | { delete: number };

/**
 * Computes a minimal list of retain/insert/delete operations that transform `from` into `to`.
 * Used to merge external file edits (e.g. via SMB or Obsidian desktop) into a CRDT text
 * without replacing the whole document, so concurrent cursors and edits survive.
 */
export function textDiffOps(from: string, to: string): TextOp[] {
  if (from === to) return [];
  // Bounded work for any input (Q-195, see hunks): large texts by lines first, then words and characters.
  return opsOf(coarsen(hunks(from, to), from, []));
}

/** A change of `from` (range start…end replaced by insert), in positions of `from`. */
interface Hunk {
  start: number;
  end: number;
  insert: string;
}

/** One hunk replacing what lies between the common start and end of `from` and `to` (linear). */
function middleHunk(from: string, to: string, offset: number, out: Hunk[]) {
  if (from === to) return;
  const [pre, suf] = trimEnds(from, to);
  out.push({ start: offset + pre, end: offset + from.length - suf, insert: to.slice(pre, to.length - suf) });
}

/** Above this size, texts are diffed by lines first (a character diff alone needs long for e.g. LF → CRLF in 1 MB). */
const LINE_MODE_CHARS = 20_000;

/*
 * Q-195: fast-diff costs O(N·D), has no time limit, and its half-match step costs ~N²/period on periodic text – 80 000
 * changed lines in a 5 MB note blocked the server for minutes. Every hunks() call therefore gets work budgets
 * (roughly: compared characters, lines and words). fast-diff is no longer used: characters go to an own Myers with
 * bounded distance and work, charged by its actual steps (a flat worst-case charge for short pieces used the budget
 * up after ~1 500 lines, Prüfer W5-S3 M-D), with fast-diff's cleanupMerge; then by words, by lines (unique lines as
 * anchors like patience diff, bounded Myers, proportional slices, lines aligned by likeness), and what is still left
 * becomes one local hunk replacing its differing middle. Results stay exact; normal edits stay minimal, and the
 * three-way merge is never worse than with fast-diff (Prüfer W5-S3: H1, M1, M2, M-D).
 */
const WORK_BUDGET = 6_000_000;
/** Work budget of the character Myers on joined blocks (see walk), apart from WORK_BUDGET. */
const JOIN_BUDGET = 4_000_000;
/** Most work one character Myers may use. */
const PROBE_CAP = 4_000_000;
/** Most character changes the character Myers looks for (memory of its trace grows with the square). */
const CHAR_D_MAX = 1500;
/** Work budget and per-call cap of the line Myers (comparing line ids is several times cheaper than characters). */
const LINE_BUDGET = 6_000_000;
const LINE_CAP = 4_000_000;
/** Fixed cost charged per successful character Myers (call overhead dominates for many short lines). */
const CALL_COST = 50;
/** Per-call cap of the word Myers (same budget as the line Myers; ids of words and whitespace runs). */
const WORD_CAP = 1_000_000;
/** Characters split into words per hunks() call at most; smaller pieces than WORD_MIN are not split into words
 * (over the character bound they are one local hunk anyway). */
const WORD_CHARS = 1_000_000;
const WORD_MIN = 256;
/** Line ranges above this many lines (both sides) are split by unique lines before Myers is tried; without anchors
 * they are cut proportionally into slices of about this size, so every hunk stays local (Prüfer W5-S3 M2). */
const PATIENCE_LINES = 2000;
/** Most line changes the line Myers looks for (memory of its trace grows with the square). */
const LINE_D_MAX = 1000;
/** Largest line block (lines × lines) aligned by likeness when its character diff is over the bound. */
const ALIGN_CELLS = 250_000;
/** Most nested anchor splits. */
const MAX_DEPTH = 24;

interface Ctx {
  out: Hunk[];
  work: number;
  joinWork: number;
  lineWork: number;
  /** For the three-way merge: lines first even for small texts, blocks never joined (see hunks). */
  merge?: boolean;
  wordChars: number;
}

const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;

/** Lengths of the common start and end of a and b; never splits a surrogate pair (Yjs turns halves into U+FFFD). */
function trimEnds(a: string, b: string): [number, number] {
  let pre = commonPrefix(a, b);
  if (pre > 0 && isHigh(a.charCodeAt(pre - 1))) pre--;
  const max = Math.min(a.length, b.length) - pre;
  let suf = 0;
  while (suf < max && a.charCodeAt(a.length - 1 - suf) === b.charCodeAt(b.length - 1 - suf)) suf++;
  if (suf > 0 && isLow(a.charCodeAt(a.length - suf))) suf--;
  return [pre, suf];
}

/**
 * Character edit script of a → b by Myers with bounded distance and work, as runs like myersLines; null when over the
 * bound. Replaces fast-diff: it has no limit at all – its half-match step alone costs
 * ~N²/period on periodic text (a line of 50 000 "[[Ziel]] " with two renamed links took 6.5 s, Prüfer W5-S3 H1).
 */
function myersChars(a: string, b: string, ctx: Ctx, join = false): number[] | null {
  // Tries on joined blocks (see walk) have their own budget: failing ones must not use up the budget of the parts.
  const limit = Math.min(PROBE_CAP, join ? JOIN_BUDGET - ctx.joinWork : WORK_BUDGET - ctx.work);
  if (limit <= 0) return null;
  const n = a.length;
  const m = b.length;
  const dCap = Math.min(n + m, CHAR_D_MAX);
  // The distance is at least the difference in length: such a try would only use up the budget.
  if (Math.abs(n - m) > dCap) return null;
  let work = 0;
  try {
    for (let d = 0; d <= dCap; d++) {
      const T = traceRoom(d);
      const base = d * d + d; // round d, diagonal 0
      const prev = (d - 1) * (d - 1) + d - 1; // round d − 1, diagonal 0
      for (let k = -d; k <= d; k += 2) {
        // Same choice as step() (inlined: this loop is hot).
        let x = -1;
        if (d === 0) x = 0;
        else {
          const up = k < d ? T[prev + k + 1]! : -1;
          const left = k > -d ? T[prev + k - 1]! : -1;
          if (up >= 0 && up - k <= m) x = up;
          if (left >= 0 && left < n && left + 1 > x) x = left + 1;
        }
        work++;
        if (x >= 0) {
          let y = x - k;
          const sx = x;
          while (x < n && y < m && a.charCodeAt(x) === b.charCodeAt(y)) x++, y++;
          work += x - sx;
          if (x >= n && y >= m) {
            if (join) ctx.joinWork += work + CALL_COST;
            else ctx.work += work + CALL_COST;
            return backtrack(d, n, m);
          }
        }
        T[base + k] = x;
      }
      if (work > limit) break;
    }
    if (join) ctx.joinWork += work;
    else ctx.work += work;
    return null;
  } finally {
    traceRelease();
  }
}

/**
 * Hunks from character runs of x → y at `offset`. Like fast-diff's cleanupMerge, a pure insertion or deletion next
 * to an equal stretch it ends (or starts) with slides over it and joins the neighbouring hunk – Myers' raw script
 * may say "insert «X», keep \n, insert \n" where fast-diff said "insert «X»\n", and a three-way merge with typing
 * right there would then order the texts differently than 2.18.2 (Prüfer W5-S3, merge3). Hunk ends are moved off
 * the middle of a surrogate pair (Myers compares UTF-16 units; Yjs turns split halves into U+FFFD); hunks that then
 * touch are merged.
 */
function pushCharRuns(x: string, y: string, runs: number[], offset: number, out: Hunk[]) {
  // Raw hunks as [s, e, ts, te]: x[s, e) replaced by y[ts, te).
  let h: number[] = [];
  let i = 0;
  let j = 0;
  let open = false;
  for (let r = 0; r < runs.length; r += 2) {
    const count = runs[r + 1]!;
    if (runs[r] === 0) {
      open = false;
      i += count;
      j += count;
      continue;
    }
    if (!open) h.push(i, i, j, j), (open = true);
    if (runs[r] === 1) h[h.length - 3] = i += count;
    else h[h.length - 1] = j += count;
  }
  for (let changed = true, pass = 0; changed && pass < 8; pass++) {
    changed = false;
    const next: number[] = [];
    for (let k = 0; k < h.length; k += 4) {
      if (!next.length) {
        next.push(h[k]!, h[k + 1]!, h[k + 2]!, h[k + 3]!);
        continue;
      }
      const p = next.length - 4;
      const [s1, e1, ts1, te1] = [next[p]!, next[p + 1]!, next[p + 2]!, next[p + 3]!];
      const [s2, e2, ts2, te2] = [h[k]!, h[k + 1]!, h[k + 2]!, h[k + 3]!];
      const eq = s2 - e1;
      const E = x.slice(e1, s2);
      if (s2 === e2 && y.slice(ts2, te2).endsWith(E)) next[p + 3] = te2 - eq; // insertion slides left
      else if (ts2 === te2 && x.slice(s2, e2).endsWith(E)) next[p + 1] = e2 - eq; // deletion slides left
      else if (s1 === e1 && y.slice(ts1, te1).startsWith(E)) next.splice(p, 4, s2, e2, ts1 + eq, te2); // right
      else if (ts1 === te1 && x.slice(s1, e1).startsWith(E)) next.splice(p, 4, s1 + eq, e2, ts2, te2);
      else {
        next.push(s2, e2, ts2, te2);
        continue;
      }
      changed = true;
    }
    h = next;
  }
  const first = out.length;
  let prevTs = 0; // start in y of the last hunk pushed here
  for (let k = 0; k < h.length; k += 4) {
    let [s, e, ts, te] = [h[k]!, h[k + 1]!, h[k + 2]!, h[k + 3]!];
    // Before a hunk and behind it lie equal characters (or the ends of x and y, which trimEnds keeps whole).
    if (s > 0 && isHigh(x.charCodeAt(s - 1))) s--, ts--;
    if (e < x.length && isLow(x.charCodeAt(e))) e++, te++;
    const prev = out.length > first ? out[out.length - 1]! : null;
    if (prev && offset + s <= prev.end) {
      prev.end = offset + e;
      prev.insert = y.slice(prevTs, te);
    } else {
      out.push({ start: offset + s, end: offset + e, insert: y.slice(ts, te) });
      prevTs = ts;
    }
  }
}

/** Length of s without its line ending ("\n" or "\r\n"). */
function contentLength(s: string): number {
  let e = s.length;
  if (e && s.charCodeAt(e - 1) === 10) e--;
  if (e && s.charCodeAt(e - 1) === 13) e--;
  return e;
}

/**
 * Whether two lines are alike: their common start and end cover at least half of the shorter (line ends aside).
 * Adds the characters compared to ctx.work.
 */
function alike(x: string, y: string, ctx: Ctx): boolean {
  const lx = contentLength(x);
  const ly = contentLength(y);
  if (!lx || !ly) return lx === ly;
  const min = Math.min(lx, ly);
  let pre = 0;
  while (pre < min && x.charCodeAt(pre) === y.charCodeAt(pre)) pre++;
  let suf = 0;
  while (suf < min - pre && x.charCodeAt(lx - 1 - suf) === y.charCodeAt(ly - 1 - suf)) suf++;
  ctx.work += pre + suf + 1;
  return 2 * (pre + suf) >= min;
}

/**
 * Line edit script of ka[a0…a0+n) → kb[b0…b0+m) by Myers with bounded distance and work, as runs
 * [kind, count] (0 equal, 1 delete, 2 insert); null when over the bound.
 */
function myersLines(ka: Int32Array, a0: number, n: number, kb: Int32Array, b0: number, m: number, ctx: Ctx, cap = LINE_CAP): number[] | null {
  const limit = Math.min(cap, LINE_BUDGET - ctx.lineWork);
  if (limit <= 0) return null;
  const dCap = Math.min(n + m, LINE_D_MAX);
  let work = 0;
  try {
    for (let d = 0; d <= dCap; d++) {
      const T = traceRoom(d);
      const base = d * d + d;
      const prev = (d - 1) * (d - 1) + d - 1;
      for (let k = -d; k <= d; k += 2) {
        let x = -1;
        if (d === 0) x = 0;
        else {
          const up = k < d ? T[prev + k + 1]! : -1;
          const left = k > -d ? T[prev + k - 1]! : -1;
          if (up >= 0 && up - k <= m) x = up;
          if (left >= 0 && left < n && left + 1 > x) x = left + 1;
        }
        work++;
        if (x >= 0) {
          let y = x - k;
          const sx = x;
          while (x < n && y < m && ka[a0 + x] === kb[b0 + y]) x++, y++;
          work += x - sx;
          if (x >= n && y >= m) {
            ctx.lineWork += work;
            return backtrack(d, n, m);
          }
        }
        T[base + k] = x;
      }
      if (work > limit) break;
    }
    ctx.lineWork += work;
    return null;
  } finally {
    traceRelease();
  }
}

/**
 * Myers trace of all rounds in one reused buffer: round d holds the furthest x of its diagonals −d…d from index d²
 * (no allocation per round – many small diffs made the garbage collector a main cost, Prüfer W5-S3).
 */
let traceBuf = new Int32Array(1 << 12);

/** The trace buffer with room for rounds 0…d (grown by doubling, earlier rounds kept). */
function traceRoom(d: number): Int32Array {
  const need = (d + 1) * (d + 1);
  if (traceBuf.length < need) {
    let size = traceBuf.length;
    while (size < need) size *= 2;
    const grown = new Int32Array(size);
    grown.set(traceBuf);
    traceBuf = grown;
  }
  return traceBuf;
}

/** Gives a large trace buffer back after a call (up to 2 500 rounds would keep 25 MB). */
function traceRelease() {
  if (traceBuf.length > 1 << 18) traceBuf = new Int32Array(1 << 12);
}

/** One Myers step onto diagonal k in round d (from round d − 1 in the trace): [x, came down (insertion)]; x < 0: none. */
function step(d: number, k: number, n: number, m: number): [number, boolean] {
  if (d === 0) return [0, false];
  const prev = (d - 1) * (d - 1) + d - 1;
  const up = k < d ? traceBuf[prev + k + 1]! : -1;
  const left = k > -d ? traceBuf[prev + k - 1]! : -1;
  let x = -1;
  let down = false;
  if (up >= 0 && up - k <= m) (x = up), (down = true);
  if (left >= 0 && left < n && left + 1 > x) (x = left + 1), (down = false);
  return [x, down];
}

/** Edit runs from the Myers trace (see myersLines). */
function backtrack(D: number, n: number, m: number): number[] {
  const rev: number[] = [];
  const push = (kind: number, count: number) => {
    if (count <= 0) return;
    if (rev.length && rev[rev.length - 2] === kind) rev[rev.length - 1]! += count;
    else rev.push(kind, count);
  };
  let x = n;
  let y = m;
  for (let d = D; d > 0; d--) {
    const k = x - y;
    const [sx, down] = step(d, k, n, m);
    push(0, x - sx);
    push(down ? 2 : 1, 1);
    const pk = down ? k + 1 : k - 1;
    x = traceBuf[(d - 1) * (d - 1) + d - 1 + pk]!;
    y = x - pk;
  }
  push(0, x);
  const runs: number[] = [];
  for (let i = rev.length - 2; i >= 0; i -= 2) runs.push(rev[i]!, rev[i + 1]!);
  return runs;
}

/** Scratch tables of anchors() per line id: generation stamp and position (-1: more than once) per side. */
interface Seen {
  gen: number;
  stampA: Int32Array;
  posA: Int32Array;
  stampB: Int32Array;
  posB: Int32Array;
}

/** Unique lines of both ranges as anchors in increasing order on both sides (longest increasing run, patience). */
function anchors(ka: Int32Array, a0: number, a1: number, kb: Int32Array, b0: number, b1: number, t: Seen): number[] {
  const g = ++t.gen;
  for (let i = a0; i < a1; i++) {
    const id = ka[i]!;
    if (t.stampA[id] === g) t.posA[id] = -1;
    else (t.stampA[id] = g), (t.posA[id] = i);
  }
  for (let j = b0; j < b1; j++) {
    const id = kb[j]!;
    if (t.stampB[id] === g) t.posB[id] = -1;
    else (t.stampB[id] = g), (t.posB[id] = j);
  }
  const pi: number[] = [];
  const pj: number[] = [];
  for (let i = a0; i < a1; i++) {
    const id = ka[i]!;
    if (t.posA[id] === i && t.stampB[id] === g && t.posB[id]! >= 0) pi.push(i), pj.push(t.posB[id]!);
  }
  if (!pi.length) return [];
  const tails: number[] = [];
  const prev = new Int32Array(pi.length);
  for (let q = 0; q < pj.length; q++) {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pj[tails[mid]!]! < pj[q]!) lo = mid + 1;
      else hi = mid;
    }
    prev[q] = lo > 0 ? tails[lo - 1]! : -1;
    tails[lo] = q;
  }
  const res: number[] = [];
  for (let q = tails[tails.length - 1]!; q >= 0; q = prev[q]!) res.push(pj[q]!, pi[q]!);
  return res.reverse(); // pairs i, j
}

/**
 * Character changes of x → y as hunks at `offset`: the differing middle is a plain
 * insertion/deletion when the shorter middle lies inside the longer one, else goes to the bounded Myers; over its
 * bound to a Myers over words, then (with `allowLines`) to the line diff, otherwise it becomes one hunk.
 */
function charLevel(x: string, y: string, offset: number, allowLines: boolean, ctx: Ctx) {
  if (x === y) return;
  const [pre, suf] = trimEnds(x, y);
  const xm = x.slice(pre, x.length - suf);
  const ym = y.slice(pre, y.length - suf);
  const at = offset + pre;
  if (charsTrimmed(xm, ym, at, ctx) || wordsTrimmed(xm, ym, at, ctx)) return;
  if (allowLines && xm.includes('\n') && ym.includes('\n')) lineLevel(xm, ym, at, ctx);
  else ctx.out.push({ start: at, end: at + xm.length, insert: ym });
}

/** The character diff of x → y within the budget (see charLevel); false – and nothing pushed – when over it. */
function tryChars(x: string, y: string, offset: number, ctx: Ctx): boolean {
  if (x === y) return true;
  const [pre, suf] = trimEnds(x, y);
  return charsTrimmed(x.slice(pre, x.length - suf), y.slice(pre, y.length - suf), offset + pre, ctx);
}

/** tryChars for xm, ym without common start and end. */
function charsTrimmed(xm: string, ym: string, at: number, ctx: Ctx, join = false): boolean {
  if (!xm || !ym) {
    ctx.out.push({ start: at, end: at + xm.length, insert: ym });
    return true;
  }
  // Linear special case (Prüfer W5-S3 M1): text added on both sides of an unchanged piece (or removed around one).
  if (contained(xm, ym, at, ctx)) return true;
  const runs = myersChars(xm, ym, ctx, join);
  if (!runs) return false;
  pushCharRuns(xm, ym, runs, at, ctx.out);
  return true;
}

/**
 * The diff of xm → ym (without common start and end) by words – runs of non-whitespace and of whitespace, with the
 * same machinery as lines (anchors, bounded Myers, slices) – each changed group refined by characters (Prüfer W5-S3:
 * a long paragraph with two larger insertions is beyond the character bound, but only a few hundred words apart; as
 * one hunk, a three-way merge with typing in it would double text). False – nothing pushed – for small pieces and once
 * WORD_CHARS are used up.
 */
function wordsTrimmed(xm: string, ym: string, at: number, ctx: Ctx): boolean {
  const size = xm.length + ym.length;
  if (size < WORD_MIN || ctx.wordChars + size > WORD_CHARS) return false;
  ctx.wordChars += size;
  lineLevel(xm, ym, at, ctx, true);
  return true;
}

/** First index of `pat` in `text` (Knuth–Morris–Pratt: linear in both lengths, unlike indexOf in the worst case). */
function findLinear(text: string, pat: string): number {
  const m = pat.length;
  if (!m) return 0;
  const fail = new Int32Array(m);
  for (let i = 1, k = 0; i < m; i++) {
    while (k > 0 && pat.charCodeAt(i) !== pat.charCodeAt(k)) k = fail[k - 1]!;
    if (pat.charCodeAt(i) === pat.charCodeAt(k)) k++;
    fail[i] = k;
  }
  for (let i = 0, k = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    while (k > 0 && c !== pat.charCodeAt(k)) k = fail[k - 1]!;
    if (c === pat.charCodeAt(k)) k++;
    if (k === m) return i - m + 1;
  }
  return -1;
}

/** When the shorter of x, y lies inside the longer: the two insertions (or deletions) around it as hunks. */
function contained(x: string, y: string, at: number, ctx: Ctx): boolean {
  const out = ctx.out;
  const ins = x.length < y.length;
  const short = ins ? x : y;
  const long = ins ? y : x;
  // Linear search, charged to the budget: indexOf costs |long| × run length on patterns of long equal runs (a 5 MB
  // text of "a…ab" runs took 51 s, Prüfer W5-S3 H-A).
  if (ctx.work >= WORK_BUDGET) return false;
  ctx.work += long.length + short.length;
  const idx = findLinear(long, short);
  if (idx < 0) return false;
  const end = idx + short.length;
  // Never cut a surrogate pair of the longer text.
  if (isLow(long.charCodeAt(idx)) && isHigh(long.charCodeAt(idx - 1))) return false;
  if (isLow(long.charCodeAt(end)) && isHigh(long.charCodeAt(end - 1))) return false;
  if (ins) {
    out.push({ start: at, end: at, insert: long.slice(0, idx) });
    out.push({ start: at + short.length, end: at + short.length, insert: long.slice(end) });
  } else {
    out.push({ start: at, end: at + idx, insert: '' });
    out.push({ start: at + end, end: at + long.length, insert: '' });
  }
  return true;
}

/** Whitespace as \s of a regular expression (ASCII, Latin-1 and the Unicode space separators). */
function isSpace(c: number): boolean {
  if (c <= 32) return c === 32 || (c >= 9 && c <= 13);
  if (c < 0xa0) return false;
  return (
    c === 0xa0 || c === 0x1680 || (c >= 0x2000 && c <= 0x200a) || c === 0x2028 || c === 0x2029 || c === 0x202f ||
    c === 0x205f || c === 0x3000 || c === 0xfeff
  );
}

/** Starts of the runs of whitespace and of non-whitespace in s (plus s.length at the end). */
function wordStarts(s: string): Int32Array {
  const res: number[] = [];
  let prev = -1;
  for (let p = 0; p < s.length; p++) {
    const sp = isSpace(s.charCodeAt(p)) ? 1 : 0;
    if (sp !== prev) res.push(p), (prev = sp);
  }
  res.push(s.length);
  return Int32Array.from(res);
}

/** Line starts of s (plus s.length at the end). */
function lineStarts(s: string): Int32Array {
  const res: number[] = [];
  for (let p = 0; p < s.length; ) {
    res.push(p);
    const nl = s.indexOf('\n', p);
    p = nl < 0 ? s.length : nl + 1;
  }
  res.push(s.length);
  return Int32Array.from(res);
}

/** Random start values of the unit hashes (per process; see lineLevel). */
const HASH_SEED = (() => {
  const v = new Uint32Array(2);
  try {
    globalThis.crypto.getRandomValues(v);
  } catch {
    v[0] = Math.floor(Math.random() * 0x100000000);
    v[1] = Math.floor(Math.random() * 0x100000000);
  }
  return v;
})();

/** Longest probe in the unit hash table before lineLevel falls back to a Map. */
const PROBE_MAX = 32;

/**
 * Dense ids of the units starts[i]…starts[i + 1] of both texts by hash (see lineLevel); `eol`: a final "\r\n" or
 * "\n" counts as "\n". Null when a probe runs longer than PROBE_MAX.
 */
function hashKeys(from: string, sa: Int32Array, to: string, sb: Int32Array, eol: boolean): [Int32Array, Int32Array, number] | null {
  let bits = 4;
  while (1 << bits < 2 * (sa.length + sb.length)) bits++;
  const size = 1 << bits;
  const shift = 32 - bits;
  const tH = new Int32Array(size);
  const tG = new Int32Array(size);
  const tId = new Int32Array(size).fill(-1);
  const mask = size - 1;
  let count = 0;
  const keys = (s: string, starts: Int32Array): Int32Array | null => {
    const res = new Int32Array(starts.length - 1);
    for (let i = 0; i < res.length; i++) {
      const b = starts[i]!;
      let e = starts[i + 1]!;
      const nl = eol && e > b && s.charCodeAt(e - 1) === 10;
      if (nl) e -= e - b >= 2 && s.charCodeAt(e - 2) === 13 ? 2 : 1;
      let h = HASH_SEED[0]! ^ (e - b);
      let g = HASH_SEED[1]! ^ (e - b);
      for (let p = b; p < e; p++) {
        const c = s.charCodeAt(p);
        h = Math.imul(h ^ c, 0x01000193);
        g = Math.imul((g << 5) | (g >>> 27), 0x5bd1e995) ^ c;
      }
      if (nl) (h = Math.imul(h ^ 10, 0x01000193)), (g ^= 0x2545f491);
      // Slot from the high bits of both hashes mixed (low bits of a multiplicative hash depend on low bits only).
      let k = (Math.imul(h ^ (g >>> 15), 0x85ebca6b) ^ g) >>> shift;
      let steps = 0;
      while (tId[k] !== -1 && (tH[k] !== h || tG[k] !== g)) {
        k = (k + 1) & mask;
        if (++steps > PROBE_MAX) return null;
      }
      if (tId[k] === -1) (tH[k] = h), (tG[k] = g), (tId[k] = count++);
      res[i] = tId[k]!;
    }
    return res;
  };
  const ka = keys(from, sa);
  const kb = ka && keys(to, sb);
  return ka && kb ? [ka, kb, count] : null;
}

/**
 * Changes of `from` → `to` by lines (see Q-195 above), or with `words` by runs of non-whitespace and of whitespace.
 * Lines are compared without their line ending (LF ↔ CRLF on the other side would otherwise change every line); such
 * pairs are refined by characters.
 */
function lineLevel(from: string, to: string, offset: number, ctx: Ctx, words = false) {
  // Keys of the units (lines; in words mode runs of non-whitespace and of whitespace) as dense ids; lines without
  // their line ending ("\r\n" counts as "\n"). Two independent 32-bit hashes with a random start per process in an
  // open-addressing table instead of a Map of the strings – several times faster on 100 000s of lines (Prüfer
  // W5-S3). Even a collision of both would only make two units look equal for the alignment – pair() and block()
  // still compare by characters. Lines built to collide (a hash flood made the table quadratic, Prüfer W5-S3 H-B)
  // cannot be prepared without the random start; should a probe still run longer than PROBE_MAX steps, this call
  // switches to a Map of the strings.
  const sa = words ? wordStarts(from) : lineStarts(from);
  const sb = words ? wordStarts(to) : lineStarts(to);
  let ka: Int32Array;
  let kb: Int32Array;
  let idCount: number;
  const hashed = hashKeys(from, sa, to, sb, !words);
  if (hashed) [ka, kb, idCount] = hashed;
  else {
    const ids = new Map<string, number>();
    const keyOf = (s: string, starts: Int32Array) => {
      const res = new Int32Array(starts.length - 1);
      for (let i = 0; i < res.length; i++) {
        let unit = s.slice(starts[i]!, starts[i + 1]!);
        if (!words && unit.endsWith('\r\n')) unit = unit.slice(0, -2) + '\n';
        let id = ids.get(unit);
        if (id === undefined) ids.set(unit, (id = ids.size));
        res[i] = id;
      }
      return res;
    };
    ka = keyOf(from, sa);
    kb = keyOf(to, sb);
    idCount = ids.size;
  }
  const seen: Seen = {
    gen: 0,
    stampA: new Int32Array(idCount),
    posA: new Int32Array(idCount),
    stampB: new Int32Array(idCount),
    posB: new Int32Array(idCount),
  };
  const line = (s: string, starts: Int32Array, i: number) => s.slice(starts[i]!, starts[i + 1]!);
  const pair = (i: number, j: number) => {
    const x = line(from, sa, i);
    const y = line(to, sb, j);
    if (x !== y) charLevel(x, y, offset + sa[i]!, false, ctx);
  };
  /** Lines a0…a1 replaced by b0…b1 as one piece, refined by characters. */
  const gapLines = (a0: number, a1: number, b0: number, b1: number) => {
    if (a1 > a0 || b1 > b0) charLevel(from.slice(sa[a0]!, sa[a1]!), to.slice(sb[b0]!, sb[b1]!), offset + sa[a0]!, false, ctx);
  };
  const block = (a0: number, a1: number, b0: number, b1: number) => {
    if (words) {
      const bx = from.slice(sa[a0]!, sa[a1]!);
      const by = to.slice(sb[b0]!, sb[b1]!);
      if (!tryChars(bx, by, offset + sa[a0]!, ctx)) middleHunk(bx, by, offset + sa[a0]!, ctx.out);
      return;
    }
    if (a1 - a0 === b1 - b0) {
      for (let t = 0; a0 + t < a1; t++) pair(a0 + t, b0 + t);
      return;
    }
    const bx = from.slice(sa[a0]!, sa[a1]!);
    const by = to.slice(sb[b0]!, sb[b1]!);
    const [pre, suf] = trimEnds(bx, by);
    const xm = bx.slice(pre, bx.length - suf);
    const ym = by.slice(pre, by.length - suf);
    const at = offset + sa[a0]! + pre;
    if (charsTrimmed(xm, ym, at, ctx) || wordsTrimmed(xm, ym, at, ctx)) return;
    if (ctx.work >= WORK_BUDGET) {
      // Budget used up: one local hunk (likeness tests would only lead to the same).
      ctx.out.push({ start: at, end: at + xm.length, insert: ym });
      return;
    }
    // Unequal line counts and over the character bound (a rewritten region, e.g. table rows edited and added):
    // lines are aligned by likeness (LCS over alike lines), alike lines are refined on their own and only the rest
    // is replaced – an edited line next to a new paragraph would otherwise go into one coarse hunk with it, and a
    // three-way merge would then double text (Prüfer W5-S3 M1).
    const n = a1 - a0;
    const m = b1 - b0;
    // Each likeness test reads at most the shorter line: bounded by lines × characters of the other side.
    const cost = Math.min(m * (sa[a1]! - sa[a0]!), n * (sb[b1]! - sb[b0]!)) + n * m;
    if (n * m <= ALIGN_CELLS && cost <= WORK_BUDGET - ctx.work) {
      const L = new Int32Array((n + 1) * (m + 1));
      const w = m + 1;
      const ok = new Uint8Array(n * m);
      for (let i = n - 1; i >= 0; i--) {
        const x = line(from, sa, a0 + i);
        for (let j = m - 1; j >= 0; j--) {
          const best = Math.max(L[(i + 1) * w + j]!, L[i * w + j + 1]!);
          if (alike(x, line(to, sb, b0 + j), ctx)) {
            ok[i * m + j] = 1;
            L[i * w + j] = Math.max(best, L[(i + 1) * w + j + 1]! + 1);
          } else L[i * w + j] = best;
        }
      }
      let i = 0;
      let j = 0;
      let gi = 0;
      let gj = 0;
      while (i < n && j < m) {
        if (ok[i * m + j] && L[i * w + j] === L[(i + 1) * w + j + 1]! + 1) {
          gapLines(a0 + gi, a0 + i, b0 + gj, b0 + j);
          pair(a0 + i++, b0 + j++);
          gi = i;
          gj = j;
        } else if (L[(i + 1) * w + j]! >= L[i * w + j + 1]!) i++;
        else j++;
      }
      gapLines(a0 + gi, a1, b0 + gj, b1);
      return;
    }
    let e = 0;
    while (a0 < a1 && b0 < b1 && alike(line(from, sa, a0), line(to, sb, b0), ctx)) pair(a0++, b0++);
    while (a1 - e > a0 && b1 - e > b0 && alike(line(from, sa, a1 - 1 - e), line(to, sb, b1 - 1 - e), ctx)) e++;
    if (a1 - e > a0 || b1 - e > b0) {
      charLevel(from.slice(sa[a0]!, sa[a1 - e]!), to.slice(sb[b0]!, sb[b1 - e]!), offset + sa[a0]!, false, ctx);
    }
    for (let t = e; t > 0; t--) pair(a1 - t, b1 - t);
  };
  const walk = (runs: number[], a0: number, b0: number) => {
    // Changed blocks [i0, i1) × [j0, j1). A short equal stretch between two blocks that are larger than it (often a
    // blank line matched at the wrong place) joins them, so the character diff sees the whole region – like
    // diff-match-patch's semantic cleanup, by lines (Prüfer W5-S3: otherwise much coarser than fast-diff before).
    // A joined block is only used when the character diff manages it; otherwise its parts are diffed one by one with
    // the equal lines between them kept (a coarse joined hunk made the three-way merge double text, Prüfer W5-S3 M-C).
    const blocks: number[] = [];
    const parts: number[] = []; // original blocks, as quads
    const spans: number[] = []; // per block: first and end index (in quads) of its parts
    let i = a0;
    let j = b0;
    for (let r = 0; r <= runs.length; r += 2) {
      const count = runs[r + 1] ?? 0;
      if (r < runs.length && runs[r] !== 0) {
        const di = i;
        const dj = j;
        if (runs[r] === 1) i += count;
        else j += count;
        // Extend the open block (a delete run followed by an insert run) or start a new one.
        const k = blocks.length - 4;
        if (k >= 0 && blocks[k + 1] === di && blocks[k + 3] === dj) {
          (blocks[k + 1] = i), (blocks[k + 3] = j);
          (parts[parts.length - 3] = i), (parts[parts.length - 1] = j);
        } else {
          blocks.push(di, i, dj, j);
          spans.push(parts.length / 4, parts.length / 4 + 1);
          parts.push(di, i, dj, j);
        }
        continue;
      }
      // An equal run (or the end). First, like fast-diff's cleanupMerge by lines: a pure insertion or deletion slides
      // over the equal lines before it (or the one before slides forward) when the lines it passes repeat its own
      // last (first) lines, up to the neighbouring block, and joins it – typing into one of several empty lines was
      // "insert a line here, delete an empty line there", and the three-way merge then kept an empty line too many
      // (Prüfer W5-S3, merge5/merge6).
      // (Only while the last block is a single part: a joined block is not pure, and its parts must stay intact.)
      if (blocks.length >= 8 && spans[spans.length - 1]! - spans[spans.length - 2]! === 1) {
        const p = blocks.length - 8;
        const q = blocks.length - 4;
        let e = blocks[q]! - blocks[p + 1]!; // equal lines between (same count on both sides)
        let [qa0, qa1, qb0, qb1] = [blocks[q]!, blocks[q + 1]!, blocks[q + 2]!, blocks[q + 3]!];
        let [pa0, pa1, pb0, pb1] = [blocks[p]!, blocks[p + 1]!, blocks[p + 2]!, blocks[p + 3]!];
        if (qb0 === qb1) while (e > 0 && ka[qa0 - 1] === ka[qa1 - 1]) qa0--, qa1--, qb0--, qb1--, e--;
        else if (qa0 === qa1) while (e > 0 && kb[qb0 - 1] === kb[qb1 - 1]) qb0--, qb1--, qa0--, qa1--, e--;
        let pSlid = false;
        if (e > 0) {
          [qa0, qa1, qb0, qb1] = [blocks[q]!, blocks[q + 1]!, blocks[q + 2]!, blocks[q + 3]!];
          e = qa0 - pa1;
          pSlid = true;
          if (pb0 === pb1) while (e > 0 && ka[pa1] === ka[pa0]) pa0++, pa1++, pb0++, pb1++, e--;
          else if (pa0 === pa1) while (e > 0 && kb[pb1] === kb[pb0]) pb0++, pb1++, pa0++, pa1++, e--;
        }
        if (e === 0) {
          // Adjacent now: one block (and one part with the last part of p).
          blocks.length = p;
          blocks.push(Math.min(pa0, qa0), Math.max(pa1, qa1), Math.min(pb0, qb0), Math.max(pb1, qb1));
          parts.length -= 4;
          const last = parts.length - 4;
          // A sliding p is pure, so a single part: it becomes the whole block; otherwise p's last part grows to q's end.
          if (pSlid) (parts[last] = blocks[p]!), (parts[last + 2] = blocks[p + 2]!);
          (parts[last + 1] = blocks[p + 1]!), (parts[last + 3] = blocks[p + 3]!);
          spans.length = q / 2;
        }
      }
      // Then try to join the last two blocks across the equal stretch between them.
      while (!words && !ctx.merge && blocks.length >= 8) {
        const p = blocks.length - 8;
        const q = blocks.length - 4;
        const equal = sa[blocks[q]!]! - sa[blocks[p + 1]!]!;
        const sp = Math.max(sa[blocks[p + 1]!]! - sa[blocks[p]!]!, sb[blocks[p + 3]!]! - sb[blocks[p + 2]!]!);
        const sq = Math.max(sa[blocks[q + 1]!]! - sa[blocks[q]!]!, sb[blocks[q + 3]!]! - sb[blocks[q + 2]!]!);
        if (equal > sp || equal > sq) break;
        blocks[p + 1] = blocks[q + 1]!;
        blocks[p + 3] = blocks[q + 3]!;
        blocks.length = q;
        spans[p / 2 + 1] = spans[q / 2 + 1]!;
        spans.length = q / 2;
      }
      i += count;
      j += count;
    }
    // Blocks and the equal lines between them, in order.
    let pi = a0;
    let pj = b0;
    for (let k = 0; k < blocks.length; k += 4) {
      for (; pi < blocks[k]!; pi++, pj++) pair(pi, pj);
      const first = spans[k / 2]!;
      const end = spans[k / 2 + 1]!;
      if (end - first === 1) block(blocks[k]!, blocks[k + 1]!, blocks[k + 2]!, blocks[k + 3]!);
      else {
        const bx = from.slice(sa[blocks[k]!]!, sa[blocks[k + 1]!]!);
        const by = to.slice(sb[blocks[k + 2]!]!, sb[blocks[k + 3]!]!);
        const [pre, suf] = trimEnds(bx, by);
        const joined = charsTrimmed(bx.slice(pre, bx.length - suf), by.slice(pre, by.length - suf), offset + sa[blocks[k]!]! + pre, ctx, true);
        if (!joined) {
          let qi = blocks[k]!;
          let qj = blocks[k + 2]!;
          for (let t = first * 4; t < end * 4; t += 4) {
            for (; qi < parts[t]!; qi++, qj++) pair(qi, qj);
            block(parts[t]!, parts[t + 1]!, parts[t + 2]!, parts[t + 3]!);
            qi = parts[t + 1]!;
            qj = parts[t + 3]!;
          }
        }
      }
      pi = blocks[k + 1]!;
      pj = blocks[k + 3]!;
    }
    for (; pi < i; pi++, pj++) pair(pi, pj);
  };


  const range = (a0: number, a1: number, b0: number, b1: number, depth: number) => {
    while (a0 < a1 && b0 < b1 && ka[a0] === kb[b0]) pair(a0++, b0++);
    let e = 0;
    while (a1 - e > a0 && b1 - e > b0 && ka[a1 - 1 - e] === kb[b1 - 1 - e]) e++;
    middle(a0, a1 - e, b0, b1 - e, depth);
    for (let t = e; t > 0; t--) pair(a1 - t, b1 - t);
  };
  const middle = (a0: number, a1: number, b0: number, b1: number, depth: number) => {
    const n = a1 - a0;
    const m = b1 - b0;
    if (!n || !m || (n === 1 && m === 1)) {
      if (n || m) block(a0, a1, b0, b1);
      return;
    }
    if (n === 1 || m === 1) {
      // One line on one side (the common case between anchors): it is either among the other side's lines or not.
      let t = -1;
      if (n === 1) {
        for (let q = b0; q < b1 && t < 0; q++) if (kb[q] === ka[a0]) t = q;
        if (t >= 0) {
          block(a0, a0, b0, t);
          pair(a0, t);
          block(a1, a1, t + 1, b1);
          return;
        }
      } else {
        for (let q = a0; q < a1 && t < 0; q++) if (ka[q] === kb[b0]) t = q;
        if (t >= 0) {
          block(a0, t, b0, b0);
          pair(t, b0);
          block(t + 1, a1, b1, b1);
          return;
        }
      }
      block(a0, a1, b0, b1);
      return;
    }
    const large = n + m > PATIENCE_LINES;
    if (!large) {
      const runs = myersLines(ka, a0, n, kb, b0, m, ctx, words ? WORD_CAP : LINE_CAP);
      if (runs) return walk(runs, a0, b0);
    }
    if (depth < MAX_DEPTH) {
      const anc = anchors(ka, a0, a1, kb, b0, b1, seen);
      if (anc.length) {
        let pa = a0;
        let pb = b0;
        for (let t = 0; t < anc.length; t += 2) {
          range(pa, anc[t]!, pb, anc[t + 1]!, depth + 1);
          pair(anc[t]!, anc[t + 1]!);
          pa = anc[t]! + 1;
          pb = anc[t + 1]! + 1;
        }
        range(pa, a1, pb, b1, depth + 1);
        return;
      }
    }
    if (large) {
      const runs = myersLines(ka, a0, n, kb, b0, m, ctx, words ? WORD_CAP : LINE_CAP);
      if (runs) return walk(runs, a0, b0);
      if (n !== m) {
        // No anchors and too many changes: proportional slices, each diffed on its own (local hunks).
        const parts = Math.ceil((n + m) / PATIENCE_LINES);
        for (let q = 0; q < parts; q++) {
          const sa0 = a0 + Math.floor((n * q) / parts);
          const sb0 = b0 + Math.floor((m * q) / parts);
          range(sa0, a0 + Math.floor((n * (q + 1)) / parts), sb0, b0 + Math.floor((m * (q + 1)) / parts), MAX_DEPTH);
        }
        return;
      }
    }
    block(a0, a1, b0, b1);
  };
  range(0, ka.length, 0, kb.length, 0);
}

/**
 * The changes `from` → `to` as sorted, non-overlapping hunks, with bounded work for any input (Q-195). Large texts
 * are compared by lines first; changed blocks are refined by characters – line by line where both sides have the
 * same number of lines (a line-ending change, edits in many lines), as a whole otherwise.
 */
function hunks(from: string, to: string, merge = false): Hunk[] {
  const ctx: Ctx = { out: [], work: 0, joinWork: 0, lineWork: 0, wordChars: 0, merge };
  // For the three-way merge always by lines first, and blocks are not joined across equal lines: a character diff over
  // several changed lines (minimal as it is) can interleave them, and typing that is not saved yet then landed in
  // another line or doubled text – 2.18.2 diffed by line codes first (Prüfer W5-S3 M-E). textDiffOps keeps the finer
  // way (minimal ops for everyday edits).
  if (!merge && from.length + to.length < LINE_MODE_CHARS) charLevel(from, to, 0, true, ctx);
  else lineLevel(from, to, 0, ctx);
  return ctx.out;
}

/** From this many hunks on, coarsen() joins close ones. */
const COARSE_MIN = 2000;
/** coarsen() joins hunks separated by fewer equal characters than this (and no line break). */
const COARSE_GAP = 16;

/**
 * Q-207: every op costs Yjs (and its observers) ~10 µs – 20 000 changed lines gave 96 000 ops and a server pause of
 * 1–2.5 s. With very many hunks, neighbours separated by a few equal characters within one line become one hunk
 * (that replaces the gap with itself): the same text, ~40 % fewer ops. Never across a line break (cursors and
 * concurrent typing on other lines stay exactly where they are), and never across or next to a hunk of `guard` (own
 * changes in mergeTextOps: joined over them, an external deletion would overlap them and be dropped).
 */
function coarsen(list: Hunk[], src: string, guard: Hunk[]): Hunk[] {
  if (list.length < COARSE_MIN) return list;
  const out: Hunk[] = [];
  let g = 0;
  for (const h of list) {
    const prev = out[out.length - 1];
    if (prev && h.start - prev.end < COARSE_GAP) {
      const gap = src.slice(prev.end, h.start);
      while (g < guard.length && guard[g]!.end < prev.start) g++;
      const guarded = g < guard.length && guard[g]!.start <= h.end;
      if (!guarded && !/[\r\n]/.test(gap)) {
        prev.insert += gap + h.insert;
        prev.end = h.end;
        continue;
      }
    }
    out.push({ start: h.start, end: h.end, insert: h.insert });
  }
  return out;
}

/**
 * External hunks that touch an own change, diffed again by characters with a budget of their own (Prüfer W5-S3 M-D):
 * once the budget of hunks() is used up (e.g. a link renamed in 20 000 lines), every further line is one hunk, and
 * where it overlaps typing that is not saved yet, the merge drops its deletion and the line stood there twice. Own
 * changes are few (typing), so this budget is ample; should it run out, the hunk stays as it is.
 */
function refineTouching(list: Hunk[], base: string, own: Hunk[]): Hunk[] {
  if (!own.length) return list;
  // merge: like hunks() for the three-way merge – blocks never joined across equal lines (a joined hunk overlapping
  // typing would make the merge drop or double text).
  const ctx: Ctx = { out: [], work: 0, joinWork: 0, lineWork: 0, wordChars: 0, merge: true };
  const res: Hunk[] = [];
  let g = 0;
  for (const h of list) {
    while (g < own.length && own[g]!.end < h.start) g++;
    const touches = g < own.length && own[g]!.start <= h.end;
    if (!touches || ctx.work >= WORK_BUDGET) {
      res.push(h);
      continue;
    }
    ctx.out = res;
    charLevel(base.slice(h.start, h.end), h.insert, h.start, true, ctx);
  }
  return res;
}

/** Ops from hunks (positions in the source text). */
function opsOf(list: Hunk[]): TextOp[] {
  const ops: TextOp[] = [];
  let cursor = 0;
  for (const h of list) {
    if (h.start > cursor) ops.push({ retain: h.start - cursor });
    if (h.end > h.start) ops.push({ delete: h.end - h.start });
    if (h.insert) ops.push({ insert: h.insert });
    cursor = h.end;
  }
  return ops;
}

/** Length of the common prefix of a and b. */
function commonPrefix(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  return i;
}

/**
 * Three-way merge (Q-64): ops that bring the changes base → disk into `live`, which may hold edits not on disk yet
 * (store debounce, offline edits arriving by reconnect). Plain `textDiffOps(live, disk)` would take those for
 * external deletions. Rules:
 *  - external changes that touch no own change are applied as they are;
 *  - both sides changed the same range (or inserted at the same place): the common start and end of both
 *    insertions go in once, the rest of the external text in front of the own one ("abc" → own "abcX", disk
 *    "abcXY" gives "abcXY") – behind it when it starts a new line and the own text continues the current one;
 *  - an external deletion that overlaps an own change is dropped (only its inserted text goes in, in front of the
 *    own change) – nothing typed is ever deleted.
 * Linear in the number of changes: both hunk lists are sorted and walked once; hunks() itself has bounded work (Q-195).
 */
export function mergeTextOps(base: string, live: string, disk: string): TextOp[] {
  if (disk === base || disk === live) return [];
  if (live === base) return opsOf(coarsen(hunks(live, disk), live, []));
  const own = hunks(base, live);
  const edits: { at: number; del: number; insert: string }[] = [];
  let j = 0; // first own hunk that ends after the current position
  let shift = 0; // live − base offset of all own hunks before j
  for (const h of refineTouching(coarsen(hunks(base, disk, true), base, own), base, own)) {
    while (j < own.length && own[j]!.end <= h.start && !(own[j]!.start === h.start && own[j]!.end === h.start && h.start === h.end)) {
      shift += own[j]!.insert.length - (own[j]!.end - own[j]!.start);
      j++;
    }
    const o = own[j];
    // Same range on both sides (also: both inserted at the same place).
    if (o && o.start === h.start && o.end === h.end) {
      const pre = commonPrefix(h.insert, o.insert);
      const restE = h.insert.slice(pre);
      const restO = o.insert.slice(pre);
      let suf = 0;
      while (suf < restE.length && suf < restO.length && restE.charCodeAt(restE.length - 1 - suf) === restO.charCodeAt(restO.length - 1 - suf)) suf++;
      const mid = restE.slice(0, restE.length - suf);
      const ownMid = restO.slice(0, restO.length - suf);
      // External text that starts a new line goes behind own text that continues the current one (e.g. "\r" of a
      // LF → CRLF conversion behind what was typed at the end of the line); otherwise in front.
      const behind = /^[\r\n]/.test(mid) && !/\n$/.test(ownMid);
      if (mid) edits.push({ at: h.start + shift + pre + (behind ? ownMid.length : 0), del: 0, insert: mid });
      continue;
    }
    const until = h.start < h.end ? h.end : h.start;
    const overlaps = !!o && o.start < until && (h.start < h.end || o.start < h.start);
    if (!overlaps) edits.push({ at: h.start + shift, del: h.end - h.start, insert: h.insert });
    else if (h.insert) edits.push({ at: Math.min(h.start, o!.start) + shift, del: 0, insert: h.insert });
  }
  const ops: TextOp[] = [];
  let cursor = 0;
  for (const e of edits) {
    const at = Math.max(e.at, cursor);
    if (at > cursor) ops.push({ retain: at - cursor });
    const del = Math.max(0, Math.min(e.del, live.length - at));
    if (del > 0) ops.push({ delete: del });
    if (e.insert) ops.push({ insert: e.insert });
    cursor = at + del;
  }
  return ops;
}

/** Minimal interface of a Y.Text needed to apply ops (keeps this package free of a yjs dependency). */
export interface TextLike {
  insert(index: number, text: string): void;
  delete(index: number, length: number): void;
}

export function applyTextOps(target: TextLike, ops: TextOp[]): void {
  let index = 0;
  for (const op of ops) {
    if ('retain' in op) index += op.retain;
    else if ('insert' in op) {
      target.insert(index, op.insert);
      index += op.insert.length;
    } else target.delete(index, op.delete);
  }
}
