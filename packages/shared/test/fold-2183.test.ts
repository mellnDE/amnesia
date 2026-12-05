import { describe, expect, it } from 'vitest';
import { findOccurrences, foldText } from '../src/search-text.js';

/*
 * 2.18.3, Q-199: folding a 5 MB note for the search took 0.8 s (per hit and per excluded word), the server blocked.
 * foldText now copies unchanged runs and folds each character once per process – with the same result.
 */

/** foldText as it was up to 2.18.2: every character on its own. */
function reference(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    let f = ch.toLowerCase();
    if (f.length !== 1) f = ch;
    const bare = f.normalize('NFD').replace(/\p{M}+/gu, '');
    out += bare.length === 1 ? bare : f;
  }
  return out;
}

describe('Q-199: foldText', () => {
  it('folds every UTF-16 unit like before', () => {
    let all = '';
    for (let c = 0; c < 0x10000; c++) all += String.fromCharCode(c);
    expect(foldText(all)).toBe(reference(all));
    // Twice (from the cache), and in mixed texts with surrogate pairs.
    expect(foldText(all)).toBe(reference(all));
    for (const s of ['', 'abc', 'ABC', 'Äpfel und Birnen', 'İstanbul ǅ ß ẞ ﬁ', 'Emoji 😀 x 𝐀𝐁', 'áè', 'ÅNGSTRÖM ÉCOLE', 'x'.repeat(10) + 'É']) {
      expect(foldText(s), s).toBe(reference(s));
      expect(foldText(s).length).toBe(s.length);
    }
  });

  it('a 5 MB note: work per distinct character, not per character', () => {
    const words = 'Lorem ipsum Äpfel Garten Über straße [[Link]] #Tag'.split(' ');
    const s = Array.from({ length: 700_000 }, (_, i) => words[i % words.length]).join(' ');
    expect(s.length).toBeGreaterThan(4_000_000);
    // Counted instead of timed (no flakes on a busy machine): Unicode normalization was the cost of every
    // character (~800 ms for 5 MB); now once per distinct character at most.
    const normalize = String.prototype.normalize;
    let calls = 0;
    String.prototype.normalize = function (this: string, form?: string) {
      calls++;
      return normalize.call(this, form);
    };
    let f: string;
    let hits: number;
    try {
      f = foldText(s);
      hits = findOccurrences(s, 'garten', 50).length;
    } finally {
      String.prototype.normalize = normalize;
    }
    expect(calls).toBeLessThan(1000);
    expect(f.length).toBe(s.length);
    expect(f.slice(0, 200)).toBe(reference(s.slice(0, 200)));
    expect(hits).toBe(50);
  });
});
