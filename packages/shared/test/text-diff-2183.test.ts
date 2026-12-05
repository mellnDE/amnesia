import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import * as Y from 'yjs';
import { applyTextOps, mergeTextOps, textDiffOps, type TextOp } from '../src/text-diff';

/*
 * 2.18.3 W5-S3, Q-195: textDiffOps/mergeTextOps were O(N·D) (fast-diff over line codes, and over the whole text above
 * 63 487 distinct lines) – a 5 MB note with 80 000 changed lines blocked the server for minutes. Now every call has a
 * work budget; the result must stay exact, small edits must stay minimal, and no hunk may split a surrogate pair.
 */

const apply = (from: string, ops: TextOp[]) => {
  let out = '';
  let p = 0;
  for (const op of ops) {
    if ('retain' in op) (out += from.slice(p, p + op.retain)), (p += op.retain);
    else if ('delete' in op) p += op.delete;
    else out += op.insert;
  }
  if (p > from.length) throw new Error('ops run past the text');
  return out + from.slice(p);
};

/** Strict application like a Y.Text (throws on positions outside the text). */
const strict = (text: string, ops: TextOp[]) => {
  let s = text;
  applyTextOps(
    {
      insert(i, t) {
        if (i > s.length) throw new Error('insert outside');
        s = s.slice(0, i) + t + s.slice(i);
      },
      delete(i, n) {
        if (i + n > s.length) throw new Error('delete outside');
        s = s.slice(0, i) + s.slice(i + n);
      },
    },
    ops,
  );
  return s;
};

const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;

/** Positions in `from` where an op starts or ends in the middle of a surrogate pair, and inserts with lone halves. */
function splits(from: string, ops: TextOp[]): string[] {
  const bad: string[] = [];
  const check = (p: number) => {
    if (p > 0 && p < from.length && isHigh(from.charCodeAt(p - 1)) && isLow(from.charCodeAt(p))) bad.push(`at ${p}`);
  };
  let p = 0;
  for (const op of ops) {
    check(p);
    if ('retain' in op) p += op.retain;
    else if ('delete' in op) p += op.delete;
    else if (/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(op.insert)) bad.push(`insert ${JSON.stringify(op.insert)}`);
    check(p);
  }
  return bad;
}

/** Deterministic PRNG (mulberry32). */
function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TOKENS = ['Zeile', 'Text', ' ', ' ', 'a', 'b', 'ä', '😀', '🎉', '\n', '\n', '\r\n', '[[Link]]', '#', '-', '\t', '𝔸'];

describe('Q-195: textDiffOps with bounded work', () => {
  const lines = Array.from({ length: 80_000 }, (_, i) => `Zeile ${i} mit etwas längerem Text, damit es Megabytes werden ${'x'.repeat(i % 20)}\n`);
  const big = lines.join(''); // ~5 MB
  const bigChanged = big.replace(/Zeile/g, 'Reihe');

  // Time limits (2.18.3 W5-S3): generous (15 s) so that the full parallel `npm test` on a loaded machine does not
  // fail them, inputs large enough that the old code needs far longer (measured: minutes or ≥ 20 s).
  it('5 MB with 80 000 changed lines: fast, exact, and every change stays inside its line', { timeout: 60_000 }, () => {
    const t0 = performance.now();
    const ops = textDiffOps(big, bigChanged);
    const ms = performance.now() - t0;
    expect(apply(big, ops)).toBe(bigChanged);
    // Before: minutes at 100 % CPU. Now ~0.1–0.4 s.
    expect(ms).toBeLessThan(15_000);
    const deleted = ops.reduce((n, o) => n + ('delete' in o ? o.delete : 0), 0);
    expect(deleted).toBeLessThanOrEqual(5 * 80_000);
  });

  it('three-way merge of the same change keeps typed text and stays fast', { timeout: 60_000 }, () => {
    const live = big + 'getippt';
    const t0 = performance.now();
    const ops = mergeTextOps(big, live, bigChanged);
    expect(performance.now() - t0).toBeLessThan(15_000); // before: minutes
    expect(apply(live, ops)).toBe(bigChanged + 'getippt');
  });

  it('40 000 lines all changed and 100 000 lines LF → CRLF (> 63 487 distinct lines) are fast', { timeout: 60_000 }, () => {
    const l = Array.from({ length: 40_000 }, (_, i) => `Zeile ${i} mit Text\n`);
    const from = l.join('');
    const to = from.replace(/Zeile/g, 'Reihe');
    let t0 = performance.now();
    expect(apply(from, textDiffOps(from, to))).toBe(to);
    expect(performance.now() - t0).toBeLessThan(15_000); // before: > 200 s (20 000 lines: ~6 s)

    const lf = Array.from({ length: 100_000 }, (_, i) => `Zeile ${i}\n`).join('');
    const crlf = lf.replace(/\n/g, '\r\n');
    t0 = performance.now();
    const ops = textDiffOps(lf, crlf);
    expect(performance.now() - t0).toBeLessThan(15_000); // before: ~90 s (fast-diff over the whole text)
    expect(ops.filter((o) => 'delete' in o)).toEqual([]);
    expect(ops.every((o) => !('insert' in o) || o.insert === '\r')).toBe(true);
  });

  it('heavy rewrites stay bounded (random text, shuffled lines, long rewritten lines)', { timeout: 120_000 }, () => {
    const r = rng(7);
    const rnd = (n: number, alpha: string) => Array.from({ length: n }, () => alpha[Math.floor(r() * alpha.length)]).join('');
    const pairs: [string, string][] = [
      [rnd(9900, 'abcdefghij \n'), rnd(9900, 'abcdefghij \n')],
      [rnd(1_000_000, 'abcdefghijklmnopqrstuvwxyz \n'), rnd(1_000_000, 'abcdefghijklmnopqrstuvwxyz \n')],
      (() => {
        const l = Array.from({ length: 50_000 }, (_, i) => `L${i}\n`);
        const s = l.slice();
        for (let i = s.length - 1; i > 0; i--) {
          const j = Math.floor(r() * (i + 1));
          [s[i], s[j]] = [s[j]!, s[i]!];
        }
        return [l.join(''), s.join('')] as [string, string];
      })(),
      [Array.from({ length: 100 }, () => rnd(19_000, 'abcd ')).join('\n'), Array.from({ length: 100 }, () => rnd(19_000, 'abcd ')).join('\n')],
    ];
    for (const [a, b] of pairs) {
      const t0 = performance.now();
      const ops = textDiffOps(a, b);
      expect(performance.now() - t0).toBeLessThan(15_000); // now ~0.05–0.4 s each
      expect(apply(a, ops)).toBe(b);
    }
  });
});

describe('Q-195: small edits stay minimal', () => {
  const lines = Array.from({ length: 100_000 }, (_, i) => `Zeile ${i} mit Text ${'x'.repeat(i % 7)}\n`);
  const from = lines.join('');

  it('edits in three far apart lines of 100 000 give exactly three small hunks', () => {
    const to = from.replace('Zeile 10 mit', 'Zeile 10 ohne').replace('Zeile 50000 mit', 'Zeile 50000 samt').replace('Zeile 99990 ', 'Zeile 99990 neu ');
    const ops = textDiffOps(from, to);
    expect(apply(from, ops)).toBe(to);
    const size = ops.reduce((n, o) => n + ('delete' in o ? o.delete : 'insert' in o ? o.insert.length : 0), 0);
    expect(size).toBeLessThanOrEqual(3 + 4 + 4 + 4);
  });

  it('inserted and deleted lines at several places are line-exact', () => {
    const l = lines.slice();
    l.splice(70_000, 1);
    l.splice(40_000, 0, 'neue Zeile A\n', 'neue Zeile B\n');
    l.splice(5, 2);
    const to = l.join('');
    const ops = textDiffOps(from, to);
    expect(apply(from, ops)).toBe(to);
    const inserted = ops.reduce((n, o) => n + ('insert' in o ? o.insert.length : 0), 0);
    const deleted = ops.reduce((n, o) => n + ('delete' in o ? o.delete : 0), 0);
    expect(inserted).toBeLessThanOrEqual('neue Zeile A\nneue Zeile B\n'.length);
    expect(deleted).toBeLessThanOrEqual(lines[70_000]!.length + lines[5]!.length + lines[6]!.length);
  });

  it('every 10th of 200 000 lines changed: fast, and each change stays a small hunk', { timeout: 120_000 }, () => {
    const l = Array.from({ length: 200_000 }, (_, i) => `Zeile ${i} mit Text ${'x'.repeat(i % 7)}\n`);
    const f = l.join('');
    const to = l.map((x, i) => (i % 10 === 0 ? x.replace('Zeile', 'Reihe') : x)).join('');
    const t0 = performance.now();
    const ops = textDiffOps(f, to);
    expect(performance.now() - t0).toBeLessThan(15_000); // before: 74 s (60 000 lines: ~5 s); now ~0.3 s
    expect(apply(f, ops)).toBe(to);
    const deleted = ops.reduce((n, o) => n + ('delete' in o ? o.delete : 0), 0);
    expect(deleted).toBeLessThanOrEqual(5 * 20_000);
  });

  it('a heavily edited small note is still diffed by characters', () => {
    expect(textDiffOps('Hallo Welt', 'Hallo schöne Welt')).toEqual([{ retain: 6 }, { insert: 'schöne ' }]);
    const a = Array.from({ length: 300 }, (_, i) => `Zeile ${i} Text`).join('\n');
    const b = a.replace(/Text/g, 'Test');
    const ops = textDiffOps(a, b);
    expect(apply(a, ops)).toBe(b);
    expect(ops.reduce((n, o) => n + ('delete' in o ? o.delete : 0), 0)).toBe(300);
  });
});

describe('Q-195: surrogate pairs are never split', () => {
  it('a changed emoji in a very long line is replaced whole (Yjs would turn halves into U+FFFD)', () => {
    const from = 'a'.repeat(30_000) + '😀' + 'b'.repeat(30_000);
    const to = 'a'.repeat(30_000) + '😃' + 'b'.repeat(30_000);
    const ops = textDiffOps(from, to);
    expect(splits(from, ops)).toEqual([]);
    expect(ops).toEqual([{ retain: 30_000 }, { delete: 2 }, { insert: '😃' }]);
    const doc = new Y.Doc();
    const text = doc.getText('t');
    text.insert(0, from);
    applyTextOps(text, ops);
    expect(text.toString()).toBe(to);
  });

  it('the same for many changed emoji lines beyond the budget', () => {
    const from = Array.from({ length: 50_000 }, (_, i) => `${i} 😀 Ende\n`).join('');
    const to = from.replace(/😀/g, '😃');
    const ops = textDiffOps(from, to);
    expect(apply(from, ops)).toBe(to);
    expect(splits(from, ops)).toEqual([]);
  });
});

describe('Q-195: fuzz – ops always give the target text', () => {
  /** A random text of `n` tokens (emoji never split, CRLF and LF mixed). */
  const text = (r: () => number, n: number) => Array.from({ length: n }, () => TOKENS[Math.floor(r() * TOKENS.length)]!);

  /** Random token-level edits: replace, insert, delete, line moves, line-ending changes. */
  function edit(r: () => number, tok: string[]): string[] {
    const t = tok.slice();
    const count = 1 + Math.floor(r() * (r() < 0.2 ? t.length / 3 : 8));
    for (let e = 0; e < count; e++) {
      const at = Math.floor(r() * (t.length + 1));
      const kind = r();
      if (kind < 0.3) t.splice(at, 1 + Math.floor(r() * 5));
      else if (kind < 0.6) t.splice(at, 0, ...text(r, 1 + Math.floor(r() * 6)));
      else if (kind < 0.85) t[at] = TOKENS[Math.floor(r() * TOKENS.length)]!;
      else if (kind < 0.95) t.splice(Math.floor(r() * t.length), 0, ...t.splice(at, 1 + Math.floor(r() * 20)));
      else for (let i = 0; i < t.length; i++) if (t[i] === '\n' && r() < 0.5) t[i] = '\r\n';
    }
    return t;
  }

  it('small and large texts, with emoji, CRLF and line moves', { timeout: 60_000 }, () => {
    const r = rng(2183);
    for (let round = 0; round < 400; round++) {
      // Mostly small texts (character diff), some above 20 000 characters (line diff).
      const n = round % 10 === 0 ? 8000 + Math.floor(r() * 8000) : Math.floor(r() * 400);
      const base = text(r, n);
      const fromTok = round % 3 === 0 ? base : edit(r, base);
      const toTok = edit(r, base);
      const from = fromTok.join('');
      const to = toTok.join('');
      // strict() is quadratic in the number of ops – the large texts use the linear apply() (also checks overruns).
      const run = from.length > 2000 ? apply : strict;
      const ops = textDiffOps(from, to);
      expect(run(from, ops)).toBe(to);
      expect(splits(from, ops)).toEqual([]);
      // Three-way merge: never throws, never runs outside the text, and with live === base equals the plain diff.
      const live = edit(r, fromTok).join('');
      const merged = run(live, mergeTextOps(from, live, to));
      expect(typeof merged).toBe('string');
      expect(run(from, mergeTextOps(from, from, to))).toBe(to);
    }
  });

  it('lone surrogate halves still give the exact target text', () => {
    const r = rng(42);
    for (let round = 0; round < 200; round++) {
      const tok = text(r, Math.floor(r() * 200)).map((x) => (r() < 0.05 ? (r() < 0.5 ? '\ud83d' : '\ude00') : x));
      const from = tok.join('');
      const to = edit(r, tok).join('');
      expect(strict(from, textDiffOps(from, to))).toBe(to);
    }
  });
});

/*
 * Prüfer W5-S3 (after the first fix): fast-diff bypassed the budget on periodic text (H1), an edited line next to a
 * new paragraph became one coarse hunk and the three-way merge doubled text (M1), and a region without anchors became
 * one hunk over the whole document (M2). Rule: mergeTextOps must never be worse than 2.18.2.
 */
describe('Q-195 Nachbesserung: no fast-diff without bound (H1)', () => {
  it('periodic text changed at both ends: fast and minimal', { timeout: 120_000 }, () => {
    for (const n of [300_000, 500_000]) {
      const body = 'a'.repeat(n);
      const t0 = performance.now();
      const ops = textDiffOps('X' + body + 'Y', 'x' + body + 'y');
      expect(performance.now() - t0).toBeLessThan(15_000); // before: 21.8 s / 73 s; now < 20 ms
      expect(ops).toEqual([{ delete: 1 }, { insert: 'x' }, { retain: n }, { delete: 1 }, { insert: 'y' }]);
    }
  });

  it('a line of 110 000 links with the first and last renamed (Q-164 pattern)', { timeout: 120_000 }, () => {
    const unit = '[[Ziel]] ';
    const from = '# Liste\n\n' + unit.repeat(110_000) + '\n\nEnde\n';
    const to = '# Liste\n\n[[Neu]] ' + unit.repeat(109_998) + '[[Neu]] \n\nEnde\n';
    const t0 = performance.now();
    const ops = textDiffOps(from, to);
    expect(performance.now() - t0).toBeLessThan(15_000); // before: 28.6 s (50 000 links: 6.5 s); now ~40 ms
    expect(apply(from, ops)).toBe(to);
    expect(ops.reduce((n, o) => n + ('delete' in o ? o.delete : 'insert' in o ? o.insert.length : 0), 0)).toBeLessThanOrEqual(16);
  });
});

/** Text like a note: words from a larger vocabulary (rare words make lines and words distinguishable). */
function prose(r: () => number, chars: number): string {
  const common = ['der', 'die', 'das', 'und', 'mit', 'Notiz', 'Link', 'Text', 'Abschnitt', 'Server'];
  let s = '';
  while (s.length < chars) s += (r() < 0.6 ? common[Math.floor(r() * common.length)] : 'Wort' + Math.floor(r() * 5000)) + ' ';
  return s;
}

describe('Q-195 Nachbesserung: three-way merge never doubles or loses text (M1, M2)', () => {
  it('external: edit at 25 % of a long line and a new paragraph behind it; own typing at 90 % of the line', () => {
    const r = rng(11);
    for (let it = 0; it < 120; it++) {
      const paras = Array.from({ length: 6 + Math.floor(r() * 10) }, () => prose(r, 40 + Math.floor(r() * 900)).trim());
      const li = Math.floor(r() * paras.length);
      paras[li] = prose(r, 300 + Math.floor(r() * 1500)).trim();
      const base = paras.join('\n');
      const start = paras.slice(0, li).join('\n').length + (li ? 1 : 0);
      const end = start + paras[li]!.length;
      const ext = start + Math.floor(paras[li]!.length * 0.25);
      const big = prose(r, 200 + Math.floor(r() * 3000));
      const disk = base.slice(0, ext) + 'EXTERN ' + base.slice(ext, end) + '\n' + big + base.slice(end);
      const own = start + Math.floor(paras[li]!.length * 0.9);
      const live = base.slice(0, own) + 'GETIPPT ' + base.slice(own);
      const expected = base.slice(0, ext) + 'EXTERN ' + base.slice(ext, own) + 'GETIPPT ' + base.slice(own, end) + '\n' + big + base.slice(end);
      expect(apply(live, mergeTextOps(base, live, disk))).toBe(expected); // before: doubled text in 103 of 239
    }
  });

  it('a long paragraph with two larger insertions and typing between them (word level)', () => {
    const r = rng(12);
    for (let it = 0; it < 40; it++) {
      const para = prose(r, 2500 + Math.floor(r() * 2000));
      const base = 'Kopf\n\n' + para + '\n\nFuß\n';
      const p1 = 6 + Math.floor(para.length * 0.2);
      const p2 = 6 + Math.floor(para.length * 0.7);
      const i1 = prose(r, 800 + Math.floor(r() * 1200));
      const i2 = prose(r, 800 + Math.floor(r() * 1200));
      const disk = base.slice(0, p1) + i1 + base.slice(p1, p2) + i2 + base.slice(p2);
      const own = 6 + Math.floor(para.length * 0.45);
      const live = base.slice(0, own) + '«getippt»' + base.slice(own);
      const expected = base.slice(0, p1) + i1 + base.slice(p1, own) + '«getippt»' + base.slice(own, p2) + i2 + base.slice(p2);
      expect(apply(live, mergeTextOps(base, live, disk))).toBe(expected);
    }
  });

  it('100 000 lines of two kinds, 300 deleted and 200 inserted: local hunks, merge keeps one typed line', { timeout: 60_000 }, () => {
    const l: string[] = Array.from({ length: 100_000 }, (_, i) => (i % 3 ? 'gleich\n' : 'x\n'));
    const b = l.slice();
    const st = Math.floor(100_000 / 300);
    for (let i = 0; i < 300; i++) b.splice(i * st, 1);
    for (let i = 0; i < 200; i++) b.splice(i * st + 7, 0, 'neu\n');
    const from = l.join('');
    const to = b.join('');
    const t0 = performance.now();
    const ops = textDiffOps(from, to);
    expect(performance.now() - t0).toBeLessThan(15_000);
    expect(apply(from, ops)).toBe(to);
    // Before: one hunk over the whole document (1 million characters).
    expect(Math.max(...ops.map((o) => ('delete' in o ? o.delete : 'insert' in o ? o.insert.length : 0)))).toBeLessThan(200);
    const mid = from.indexOf('\n', from.length >> 1) + 1;
    const live = from.slice(0, mid) + 'GETIPPT\n' + from.slice(mid);
    const merged = apply(live, mergeTextOps(from, live, to));
    expect(merged.split('GETIPPT\n').length).toBe(2);
    expect(merged.replace('GETIPPT\n', '')).toBe(to); // before: the whole document twice
  });

  it('like fast-diff, an insertion slides over an equal stretch it ends with ("«E»" + kept "\\n" + "\\n" → "«E»\\n")', () => {
    const base = 'Erste Zeile mit etwas Text\nZweite Zeile [[Link]]\n\n\nä ä  b Text\nNoch eine Zeile mit Inhalt\nEnde\n';
    const pos = 50;
    const disk = base.slice(0, pos) + '«E»\n' + base.slice(pos).replace('Ende', 'Schluss');
    expect(textDiffOps(base, disk)).toEqual([{ retain: 50 }, { insert: '«E»\n' }, { retain: 40 }, { delete: 4 }, { insert: 'Schluss' }]);
    const live = base.slice(0, pos + 1) + '«O»' + base.slice(pos + 1);
    expect(apply(live, mergeTextOps(base, live, disk))).toBe(disk.slice(0, pos + 5) + '«O»' + disk.slice(pos + 5));
  });

  it('fuzz: typing and external edits at least 25 characters apart always give both (small and large notes)', { timeout: 60_000 }, () => {
    const r = rng(2183);
    const ri = (n: number) => Math.floor(r() * n);
    for (let it = 0; it < 150; it++) {
      let base = Array.from({ length: 5 + ri(it % 5 === 0 ? 600 : 40) }, () => prose(r, ri(400)).trim()).join(r() < 0.5 ? '\n' : '\n\n');
      if (r() < 0.2) base = base.replace(/\n/g, '\r\n');
      const own = ri(base.length + 1);
      const edits: [number, number, string][] = [];
      for (let e = 1 + ri(6); e > 0; e--) {
        const p = ri(base.length + 1);
        const kind = r();
        let del = 0;
        let ins = '';
        if (kind < 0.3) ins = prose(r, 1 + ri(40));
        else if (kind < 0.5) del = ri(60);
        else if (kind < 0.7) (del = ri(15)), (ins = prose(r, 1 + ri(15)));
        else if (kind < 0.85) ins = '\n' + prose(r, 100 + ri(3000)) + '\n';
        else del = ri(400);
        del = Math.min(del, base.length - p);
        if (p + del > own - 25 && p < own + 25) continue;
        if (edits.some(([q, d]) => p <= q + d + 1 && q <= p + del + 1)) continue;
        edits.push([p, del, ins]);
      }
      if (!edits.length) continue;
      edits.sort((x, y) => x[0] - y[0]);
      const build = (list: [number, number, string][]) => {
        let s = '';
        let c = 0;
        for (const [p, d, t] of list) (s += base.slice(c, p) + t), (c = p + d);
        return s + base.slice(c);
      };
      const disk = build(edits);
      const live = base.slice(0, own) + '«GETIPPT»' + base.slice(own);
      const expected = build([...edits, [own, 0, '«GETIPPT»'] as [number, number, string]].sort((x, y) => x[0] - y[0]));
      expect(apply(live, mergeTextOps(base, live, disk))).toBe(expected);
    }
  });
});

/*
 * Prüfer W5-S3, round 2: indexOf without bound (H-A), a hash flood in the line/word keys (H-B), and joining blocks
 * across equal lines made the three-way merge worse than 2.18.2 for rewrites with few distinct words (M-C).
 */
describe('Q-195 Runde 2: no unbounded search, no hash flood', () => {
  it('H-A: the shorter text checked inside the longer one in linear time', { timeout: 120_000 }, () => {
    // After the common ends only runs of "a" are left to search: 5 MB of 50 000-long runs against 100 000 × "a".
    const long = 'X0b' + ('a'.repeat(49_999) + 'b').repeat(100) + 'Y';
    const short = 'X0' + 'a'.repeat(100_000) + 'Y';
    for (const [a, b] of [
      [long, short],
      [short, long],
    ]) {
      const t0 = performance.now();
      const ops = textDiffOps(a!, b!);
      expect(performance.now() - t0).toBeLessThan(15_000); // before: 51 s (indexOf); now ~0.1–0.2 s
      expect(apply(a!, ops)).toBe(b);
    }
  });

  it('H-B: lines built to collide in the fixed-start hash do not make the key table quadratic', { timeout: 120_000 }, () => {
    // 17 pairs of 4-character blocks with equal FNV-1a state (start 0x811c9dc5 ^ length, as before the fix); every
    // combination gives a line with the same hash: 131 072 lines (8.6 MB).
    const r = rng(195);
    const K = 17;
    const step = (h: number, c: number) => Math.imul(h ^ c, 0x01000193);
    let state = 0x811c9dc5 ^ (4 * K);
    const pairs: [string, string][] = [];
    for (let k = 0; k < K; k++) {
      const seen = new Map<number, string>();
      for (;;) {
        let h = state;
        let blk = '';
        for (let q = 0; q < 4; q++) {
          const c = 0x4e00 + Math.floor(r() * 20000);
          h = step(h, c);
          blk += String.fromCharCode(c);
        }
        const o = seen.get(h);
        if (o !== undefined && o !== blk) {
          pairs.push([o, blk]);
          state = h;
          break;
        }
        seen.set(h, blk);
      }
    }
    const lines: string[] = [];
    for (let m = 0; m < 1 << K; m++) lines.push(pairs.map((p, k) => p[(m >> k) & 1]).join(''));
    const from = lines.join('\n');
    const to = from + '\nx';
    const t0 = performance.now();
    const ops = textDiffOps(from, to);
    expect(performance.now() - t0).toBeLessThan(15_000); // before: 43 s; now ~0.1 s
    expect(ops).toEqual([{ retain: from.length }, { insert: '\nx' }]);
  });
});

describe('Q-195 Runde 2: rewrites with few distinct words merge like 2.18.2 (M-C)', () => {
  it('typed lines survive exactly while many other lines are rewritten, deleted or added', { timeout: 120_000 }, () => {
    const r = rng(5);
    const ri = (n: number) => Math.floor(r() * n);
    const words = 'der die das und mit Notiz Link Text Abschnitt Server neu geändert wichtig | --- - [ ] # ## [[Ziel]]'.split(' ');
    const sent = (n: number) => {
      let s = '';
      while (s.length < n) s += words[ri(words.length)] + ' ';
      return s.trimEnd();
    };
    const genLine = (kind: number, i: number) =>
      kind === 0 ? `| ${i % 50} | ${sent(20)} |` : kind === 1 ? sent(40 + ri(400)) : kind === 2 ? `- [ ] ${sent(15)}` : ri(4) ? sent(60) : '';
    for (let it = 0; it < 80; it++) {
      const kind = ri(4);
      const n = 200 + ri(r() < 0.3 ? 8000 : 2000);
      const lines = Array.from({ length: n }, (_, i) => genLine(kind, i));
      const own = new Set<number>();
      for (let k = 0; k < 1 + ri(5); k++) own.add(1 + ri(n - 2));
      const L = lines.slice();
      for (const i of own) {
        const p = ri(L[i]!.length + 1);
        L[i] = L[i]!.slice(0, p) + 'GETIPPT' + L[i]!.slice(p);
      }
      const D: string[] = [];
      const E: string[] = [];
      const density = r() < 0.5 ? 0.05 : 0.5;
      for (let i = 0; i < n; i++) {
        if (own.has(i) || own.has(i - 1) || own.has(i + 1) || r() > density) {
          D.push(lines[i]!);
          E.push(L[i]!);
          continue;
        }
        const q = r();
        if (q < 0.4) {
          const l = lines[i]!.replace(/\b\w/, 'Ä') + ' EXT';
          D.push(l);
          E.push(l);
        } else if (q < 0.6) {
          /* deleted */
        } else if (q < 0.85) {
          const add = [genLine(kind, i), genLine(kind, i)];
          D.push(lines[i]!, ...add);
          E.push(L[i]!, ...add);
        } else {
          const l = sent(30 + ri(3000));
          D.push(l);
          E.push(l);
        }
      }
      const base = lines.join('\n');
      const live = L.join('\n');
      // Before: text doubled in 12 of 300 such cases (2.18.2: none).
      expect(apply(live, mergeTextOps(base, live, D.join('\n')))).toBe(E.join('\n'));
    }
  });
});

/*
 * Q-207: every op costs Yjs ~10 µs; 20 000 changed lines gave 96 000 ops and a server pause of 1–2.5 s. With very many
 * hunks, neighbours within a line separated by a few equal characters are joined (same text, fewer ops) – never
 * across a line break, never over own changes in the three-way merge.
 */
describe('Q-207: fewer ops for very many changes', () => {
  const words = 'lorem ipsum dolor sit amet consectetur adipiscing elit sed do'.split(' ');
  const lines = ['# Gross', ''];
  for (let i = 1; i <= 80_000; i++) lines.push(`Zeile ${String(i).padStart(6, '0')} ${words[i % 10]} ${words[(i * 7) % 10]} Text mit etwas Inhalt.`);
  const base = lines.join('\n') + '\n';
  const changed = lines.map((l, i) => (i >= 50_000 && i < 70_000 ? l.replace('Text mit', 'TEXT MIT') : l));
  const disk = changed.join('\n') + '\n';

  it('20 000 changed lines: one hunk per line, none across a line break', { timeout: 60_000 }, () => {
    const ops = textDiffOps(base, disk);
    expect(apply(base, ops)).toBe(disk);
    expect(ops.length).toBeLessThanOrEqual(3 * 20_000 + 2); // before: 96 293 ops ("ext"→"EXT", " ", "mit"→"MIT")
    let p = 0;
    for (const o of ops) {
      if ('delete' in o) expect(base.slice(p, p + o.delete)).not.toMatch(/\n/);
      if ('retain' in o) p += o.retain;
      else if ('delete' in o) p += o.delete;
    }
  });

  it('typing between two joined changes of a line stays exactly where it is (merge)', { timeout: 60_000 }, () => {
    const at = base.indexOf('Zeile 060000') + base.slice(base.indexOf('Zeile 060000')).indexOf('Text mit') + 4; // between "Text" and " mit"
    const live = base.slice(0, at) + 'GETIPPT' + base.slice(at);
    const lineStart = disk.indexOf('Zeile 060000');
    const dat = lineStart + disk.slice(lineStart).indexOf('TEXT MIT') + 4;
    const expected = disk.slice(0, dat) + 'GETIPPT' + disk.slice(dat);
    expect(apply(live, mergeTextOps(base, live, disk))).toBe(expected);
  });

  it('a few changes stay minimal (below the threshold nothing is joined)', () => {
    const few = lines.map((l, i) => (i >= 50_000 && i < 50_100 ? l.replace('Text mit', 'TEXT MIT') : l)).join('\n') + '\n';
    const ops = textDiffOps(base, few);
    expect(ops.filter((o) => 'delete' in o).length).toBe(200); // "ext" and "mit" separately in each of 100 lines
  });
});

/*
 * Prüfer W5-S3 M-D: every short line pair was charged with its worst case (size² + 300), so the budget was used up
 * after ~1 500 changed lines; every further line became one hunk, and the three-way merge doubled a line with typing
 * in it (renaming in Obsidian desktop while someone types in the web). 2.18.2 got it right.
 */
describe('Q-195 M-D: renaming a link in many lines while someone types', () => {
  const make = (n: number) => {
    const lines = Array.from({ length: n }, (_, i) => `- [[Alt]] Aufgabe ${i} siehe [[Alt]]`);
    const base = lines.join('\n');
    const disk = base.replace(/\[\[Alt\]\]/g, '[[Neu]]');
    return { lines, base, disk };
  };

  it('the typed line keeps both renames and the typing (2 000 and 20 000 lines)', { timeout: 60_000 }, () => {
    for (const n of [2000, 20_000]) {
      const { lines, base, disk } = make(n);
      const k = n - 5;
      const L = lines.slice();
      L[k] = L[k]!.replace('Aufgabe', 'Aufgabe GETIPPT');
      const live = L.join('\n');
      const want = disk.split('\n');
      want[k] = want[k]!.replace('Aufgabe', 'Aufgabe GETIPPT');
      const t0 = performance.now();
      const merged = apply(live, mergeTextOps(base, live, disk));
      expect(performance.now() - t0).toBeLessThan(15_000);
      // Before: "- [[Neu]] Aufgabe 1995 siehe [[NeuAlt]] Aufgabe GETIPPT 1995 siehe [[Alt]]".
      expect(merged.split('\n')[k]).toBe(want[k]);
      expect(merged).toBe(want.join('\n'));
    }
  });

  it('every renamed line stays a small change (cursors of others do not jump to the middle of the line)', { timeout: 60_000 }, () => {
    const { base, disk } = make(20_000);
    const ops = textDiffOps(base, disk);
    expect(apply(base, ops)).toBe(disk);
    // Before: 18 394 lines replaced as a whole once the budget was used up.
    expect(ops.filter((o) => 'delete' in o && o.delete > 3).length).toBe(0);
  });
});

/*
 * Prüfer W5-S3 M-E: typing that is not saved yet landed in another line (partly doubled) – a character diff over
 * several changed lines of a small note (or blocks joined across equal lines) interleaved the lines. The merge now
 * diffs base → disk by lines first and joins no blocks; textDiffOps keeps the finer way.
 */
describe('Q-195 M-E: the merge keeps typing in its own line', () => {
  /** The merge5 generator of the Prüfer (deterministic per seed). */
  function* merge5Cases(seed: number, count: number) {
    const r = rng(seed);
    const ri = (n: number) => Math.floor(r() * n);
    const words = 'der die das und mit Notiz Link Text Abschnitt Server neu geändert wichtig | --- - [ ] # ## [[Ziel]]'.split(' ');
    const sent = (n: number) => {
      let s = '';
      while (s.length < n) s += words[ri(words.length)] + ' ';
      return s.trimEnd();
    };
    const genLine = (kind: number, i: number) =>
      kind === 0 ? `| ${i % 50} | ${sent(20)} |` : kind === 1 ? sent(40 + ri(400)) : kind === 2 ? `- [ ] ${sent(15)}` : ri(4) ? sent(60) : '';
    for (let it = 0; it < count; it++) {
      const kind = ri(4);
      const n = 200 + ri(r() < 0.3 ? 8000 : 2000);
      const lines = Array.from({ length: n }, (_, i) => genLine(kind, i));
      const own = new Set<number>();
      for (let k = 0; k < 1 + ri(5); k++) own.add(1 + ri(n - 2));
      const L = lines.slice();
      for (const i of own) {
        const p = ri(L[i]!.length + 1);
        L[i] = L[i]!.slice(0, p) + 'GETIPPT' + L[i]!.slice(p);
      }
      const D: string[] = [];
      const E: string[] = [];
      const density = r() < 0.5 ? 0.05 : 0.5;
      for (let i = 0; i < n; i++) {
        if (own.has(i) || own.has(i - 1) || own.has(i + 1) || r() > density) {
          D.push(lines[i]!);
          E.push(L[i]!);
          continue;
        }
        const q = r();
        if (q < 0.4) {
          const l = lines[i]!.replace(/\b\w/, 'Ä') + ' EXT';
          D.push(l);
          E.push(l);
        } else if (q < 0.6) {
          /* deleted */
        } else if (q < 0.85) {
          const add = [genLine(kind, i), genLine(kind, i)];
          D.push(lines[i]!, ...add);
          E.push(L[i]!, ...add);
        } else {
          const l = sent(30 + ri(3000));
          D.push(l);
          E.push(l);
        }
      }
      yield { it, base: lines.join('\n'), live: L.join('\n'), disk: D.join('\n'), expected: E.join('\n') };
    }
  }

  it('merge5 seed 56, cases 24, 61 and 465 (small notes with many changes)', { timeout: 60_000 }, () => {
    let checked = 0;
    for (const c of merge5Cases(56, 466)) {
      if (![24, 61, 465].includes(c.it)) continue;
      expect(apply(c.live, mergeTextOps(c.base, c.live, c.disk))).toBe(c.expected); // before: typing in another line
      checked++;
    }
    expect(checked).toBe(3);
  });

  it('merge8 case: parts of the i18n file, external paragraphs inserted, typing in an unchanged line', () => {
    const c = JSON.parse(readFileSync(new URL('./text-diff-2183-merge8.json', import.meta.url), 'utf8')) as Record<'base' | 'live' | 'disk' | 'expected', string>;
    expect(apply(c.live, mergeTextOps(c.base, c.live, c.disk))).toBe(c.expected);
  });
});
