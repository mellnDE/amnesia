import { describe, expect, it } from 'vitest';
import { textDiffOps, type TextOp } from '../src/text-diff';

/** Tester W4-C: renaming a target linked 50 000 times in one line diffed that line by characters for minutes. */
const apply = (from: string, ops: TextOp[]) => {
  let out = '';
  let p = 0;
  for (const op of ops) {
    if ('retain' in op) (out += from.slice(p, p + op.retain)), (p += op.retain);
    else if ('delete' in op) p += op.delete;
    else out += op.insert;
  }
  return out + from.slice(p);
};

describe('text diff with a very long changed line', () => {
  it('stays fast and gives the new text', () => {
    const lines = (t: string) => Array.from({ length: 5000 }, (_, i) => `- [x${i}](${t}.md) und [[${t}#T|a]]`).join('\n');
    const from = '[[Ziel]] '.repeat(50_000) + '\n' + lines('Ziel') + '\n';
    const to = '[[Ziel neu]] '.repeat(50_000) + '\n' + lines('Ziel%20neu') + '\n';
    const t0 = performance.now();
    const ops = textDiffOps(from, to);
    expect(performance.now() - t0).toBeLessThan(3000);
    expect(apply(from, ops)).toBe(to);
  });

  it('a short change in a long line keeps the rest of the line', () => {
    const from = 'a'.repeat(30_000) + 'X' + 'b'.repeat(30_000);
    const to = 'a'.repeat(30_000) + 'Y' + 'b'.repeat(30_000);
    const ops = textDiffOps(from, to);
    expect(ops).toEqual([{ retain: 30_000 }, { delete: 1 }, { insert: 'Y' }]);
  });
});
