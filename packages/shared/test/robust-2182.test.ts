import { describe, expect, it } from 'vitest';
import { applyTextOps, fitName, textDiffOps, longNamePart, MAX_NAME_BYTES, mergeTextOps, normalizeVaultPath, utf8Length } from '../src/index.js';

/* 2.18.2 Paket RS: Q-64 (three-way merge of external changes), Q-65 (name length in bytes). */

/**
 * Applies ops to a plain string the way they are applied to a Y.Text – linear: pieces collected and joined once
 * (slicing the whole string per op was quadratic and ran into the test timeout under load, 2.18.3 W5-S3 K-1).
 */
function apply(text: string, ops: ReturnType<typeof mergeTextOps>): string {
  const out: string[] = [];
  let p = 0;
  for (const op of ops) {
    if ('retain' in op) out.push(text.slice(p, (p += op.retain)));
    else if ('delete' in op) p += op.delete;
    else out.push(op.insert);
  }
  if (p > text.length) throw new Error('ops run past the text');
  out.push(text.slice(p));
  return out.join('');
}
const merge = (base: string, live: string, disk: string) => apply(live, mergeTextOps(base, live, disk));

describe('Q-64: mergeTextOps keeps edits that are not on disk yet', () => {
  it('external line on top + typing at the end: both survive', () => {
    expect(merge('eins\nzwei\n', 'eins\nzwei\ngetippt', 'extern\neins\nzwei\n')).toBe('extern\neins\nzwei\ngetippt');
  });

  it('typing in the middle of a line + external change elsewhere', () => {
    expect(merge('A\nB\nC\n', 'A\nBxy\nC\n', 'A\nB\nC geändert\n')).toBe('A\nBxy\nC geändert\n');
  });

  it('an external delete of an untouched line is applied', () => {
    expect(merge('A\nB\nC\n', 'A\nB\nC\nneu', 'A\nC\n')).toBe('A\nC\nneu');
  });

  it('overlapping changes keep both instead of deleting the live edit', () => {
    const out = merge('Satz alt.\n', 'Satz alt und neu getippt.\n', 'Ganz anderer Satz.\n');
    expect(out).toContain('und neu getippt');
    expect(out).toContain('anderer');
  });

  it('the same change on both sides is not doubled', () => {
    expect(merge('A\nB\n', 'A\nB\nC\n', 'A\nB\nC\n')).toBe('A\nB\nC\n');
  });

  it('without live edits the disk content wins exactly; without an external change nothing happens', () => {
    expect(merge('A\nB\n', 'A\nB\n', 'X\n')).toBe('X\n');
    expect(mergeTextOps('A\n', 'A\nB', 'A\n')).toEqual([]);
  });

  it('insertions at the same place share their common start and end (Prüfer RS-4)', () => {
    expect(merge('abc', 'abcX', 'abcXY')).toBe('abcXY');
    expect(merge('abc', 'abcXY', 'abcX')).toBe('abcXY');
    expect(merge('abc', 'abcXZ', 'abcXYZ')).toBe('abcXYZ');
    expect(merge('A\nB', 'A neu\nB', 'A neu\nB')).toBe('A neu\nB');
    // Both changed the same words: everything typed stays.
    expect(merge('Satz alt.', 'Satz neu getippt.', 'Satz neu extern.')).toContain('getippt');
  });

  it('an external deletion overlapping an own change is dropped (nothing typed is deleted)', () => {
    expect(merge('eins zwei drei', 'eins zwei! drei', 'eins drei')).toBe('eins zwei! drei');
  });

  it('is linear: 870 KB with many changes on both sides (and LF → CRLF on disk) stays fast', () => {
    const lines = Array.from({ length: 20000 }, (_, i) => `Zeile ${i} mit etwas Text und Inhalt ${i * 7}`);
    const base = lines.join('\n');
    const live = lines.map((l, i) => (i % 10 === 0 ? l + ' L' : l)).join('\n');
    const disk = lines.map((l, i) => (i % 10 === 5 ? l + ' D' : l)).join('\n');
    const crlf = lines.join('\r\n');
    // Timed: the merge itself (applying the ops below is not part of it).
    let t = performance.now();
    const ops = mergeTextOps(base, live, disk);
    expect(performance.now() - t).toBeLessThan(1500);
    const out = apply(live, ops);
    expect(out).toBe(lines.map((l, i) => (i % 10 === 0 ? l + ' L' : i % 10 === 5 ? l + ' D' : l)).join('\n'));
    t = performance.now();
    const convOps = mergeTextOps(base, live, crlf);
    expect(performance.now() - t).toBeLessThan(1500);
    const conv = apply(live, convOps);
    expect(conv.split('\r\n').length).toBe(20000);
    expect(conv).toContain('Zeile 0 mit etwas Text und Inhalt 0 L\r\n');
    // Without own edits the disk content wins exactly, also in line mode.
    expect(merge(base, base, crlf)).toBe(crlf);
    expect(merge(base, base, disk)).toBe(disk);
  });

  it('external insert inside a range the user replaced lands next to it (nothing lost)', () => {
    const out = merge('0123456789', '01XY6789', '01234ext56789');
    expect(out).toContain('XY');
    expect(out).toContain('ext');
  });
});

describe('Q-65: name length in UTF-8 bytes', () => {
  it('utf8Length counts bytes, umlauts twice', () => {
    expect(utf8Length('abc')).toBe(3);
    expect(utf8Length('äöü')).toBe(6);
    expect(utf8Length('😀')).toBe(4);
  });

  it('longNamePart finds the first part over the limit', () => {
    expect(longNamePart('a/b.md')).toBeNull();
    expect(longNamePart('ok/' + 'a'.repeat(MAX_NAME_BYTES - 3) + '.md')).toBeNull();
    expect(longNamePart('ok/' + 'a'.repeat(MAX_NAME_BYTES - 2) + '.md')).toBe('a'.repeat(MAX_NAME_BYTES - 2) + '.md');
    // 120 umlauts are 240 bytes: too long although only 120 characters.
    expect(longNamePart('ä'.repeat(120) + '.md')).not.toBeNull();
  });

  it('normalizeVaultPath still accepts existing long names (up to 255 characters)', () => {
    expect(normalizeVaultPath('a'.repeat(250) + '.md')).not.toBeNull();
  });

  it('fitName adds a suffix before the extension and shortens the stem to fit', () => {
    expect(fitName('Notiz.md', ' 1')).toBe('Notiz 1.md');
    expect(fitName('Ordner', ' 2', 255, false)).toBe('Ordner 2');
    const long = 'a'.repeat(252) + '.md';
    const fitted = fitName(long, ' 1');
    expect(utf8Length(fitted)).toBeLessThanOrEqual(255);
    expect(fitted.endsWith(' 1.md')).toBe(true);
    // Never cuts a character in half.
    const umlauts = fitName('ä'.repeat(126) + '.md', ' 12');
    expect(utf8Length(umlauts)).toBeLessThanOrEqual(255);
    expect(umlauts).toMatch(/^ä+ 12\.md$/);
    expect(fitName('😀'.repeat(63) + '.md', ' 1')).toMatch(/^(😀)+ 1\.md$/u);
  });
});

describe('textDiffOps: by lines for large texts (Prüfer RS, loadDocument/setText)', () => {
  const lines = Array.from({ length: 20000 }, (_, i) => `Zeile ${i} mit etwas Text und Inhalt ${i * 7}`);
  const base = lines.join('\n');

  it('1 MB with LF → CRLF and with many edited lines stays fast and exact', () => {
    const crlf = lines.join('\r\n');
    const edited = lines.map((l, i) => (i % 7 === 0 ? l + ' neu' : i % 11 === 0 ? 'ersetzt' : l)).filter((_, i) => i % 13 !== 0).join('\n');
    for (const to of [crlf, edited, base.slice(500) + '\nEnde', 'ganz anders']) {
      const t = performance.now();
      const ops = textDiffOps(base, to);
      // fast-diff over the whole 1 MB (before RS) took 3.9 s for LF → CRLF on an idle machine; now ~12–100 ms. The
      // parallel test run on a loaded machine exceeded 1 500 ms, so the limit leaves ~30× room but stays red for
      // the old way (2.18.3, W5-S3 K2).
      expect(performance.now() - t).toBeLessThan(3000);
      expect(apply(base, ops)).toBe(to);
    }
    // Minimal for a line-ending change: only the "\r" go in.
    const ops = textDiffOps(base, crlf);
    expect(ops.filter((o) => 'delete' in o)).toEqual([]);
    expect(ops.filter((o) => 'insert' in o).every((o) => 'insert' in o && o.insert === '\r')).toBe(true);
  });

  it('small texts: the same ops as before (fast-diff directly)', () => {
    expect(textDiffOps('Hallo Welt', 'Hallo schöne Welt')).toEqual([{ retain: 6 }, { insert: 'schöne ' }]);
    expect(textDiffOps('abc', 'abX')).toEqual([{ retain: 2 }, { delete: 1 }, { insert: 'X' }]);
    expect(textDiffOps('a\nb\n', 'a\r\nb\r\n')).toEqual([{ retain: 1 }, { insert: '\r' }, { retain: 2 }, { insert: '\r' }]);
    expect(textDiffOps('gleich', 'gleich')).toEqual([]);
  });
});

describe('Prüfer RS′ K1: lone surrogate halves never break the diff', () => {
  /** Applies ops with bounds checks (ops outside the text throw). */
  function strict(text: string, ops: ReturnType<typeof textDiffOps>): string {
    let s = text;
    applyTextOps(
      {
        insert: (i, t) => {
          if (i < 0 || i > s.length) throw new Error('insert outside the text');
          s = s.slice(0, i) + t + s.slice(i);
        },
        delete: (i, n) => {
          if (i < 0 || n < 0 || i + n > s.length) throw new Error('delete outside the text');
          s = s.slice(0, i) + s.slice(i + n);
        },
      },
      ops,
    );
    return s;
  }
  const filler = Array.from({ length: 1500 }, (_, i) => `Zeile ${i} mit Text`).join('\r\n') + '\r\n';
  const cases: [string, string][] = [
    ['😀\r\n', '\ud83db\ude00\r\n'],
    ['a\ud83d\r\nb', 'a😀\r\nb'],
    ['\ude00x', '\ud83dx'],
    ['😀😁', '😀\ud83d'],
  ];

  it('small and large (line mode) texts: exact result, no ops outside the text', () => {
    for (const [a, b] of cases) {
      expect(strict(a, textDiffOps(a, b))).toBe(b);
      expect(strict(filler + a, textDiffOps(filler + a, filler + b))).toBe(filler + b);
      expect(strict(a + filler, textDiffOps(a + filler, b + filler))).toBe(b + filler);
    }
  });

  it('merge, too', () => {
    for (const [a, b] of cases) {
      const live = filler + a + 'getippt';
      const out = strict(live, mergeTextOps(filler + a, live, 'extern\r\n' + filler + b));
      expect(out.startsWith('extern\r\n')).toBe(true);
      expect(out).toContain('getippt');
      expect(strict(a, mergeTextOps(a, a, b))).toBe(b);
    }
  });
});

