import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { altText } from '../src/paste';
import { inLinkTarget } from '../src/index';

/** 2.18.2 Welle 4 (W4-L″): patterns that were quadratic on long lines. */

const time = (f: () => unknown) => {
  const t0 = performance.now();
  f();
  return performance.now() - t0;
};

describe('alt text of pasted images', () => {
  it('long white space stays fast, the result as before', () => {
    expect(time(() => altText(' '.repeat(40_000) + 'x' + ' '.repeat(40_000) + '|'))).toBeLessThan(1000);
    expect(altText('a | 300')).toBe('a / 300');
    expect(altText(' Bild\n  [1] |  | `x` ')).toBe('Bild \\[1\\] / / \\`x\\`');
  });
});

describe('[[ completion reopens inside a link target', () => {
  const at = (doc: string) => inLinkTarget(EditorState.create({ doc: doc.replace('|', ''), selection: { anchor: doc.indexOf('|') } }));
  it('a long line of "[[" stays fast; the last 250 characters count, like the completion', () => {
    expect(time(() => at('[['.repeat(20_000) + ']|'))).toBeLessThan(1000);
    expect(at('Text [[Zie|]] mehr')).toBe(true);
    expect(at('Text [[Ziel]] |')).toBe(false);
    expect(at('x'.repeat(1000) + ' [[Zi|')).toBe(true);
  });
});
