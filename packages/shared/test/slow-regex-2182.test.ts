import { describe, expect, it } from 'vitest';
import { endsWithBlankLine, stepPiece } from '../src/ai';

/** S-68 (2.18.2, Prüfer W4-L′): `/\n\s*\n\s*$/` on model text was cubic – a loop gives the same answer in linear time. */
describe('endsWithBlankLine', () => {
  it('answers like the former pattern', () => {
    const parts = ['\n', ' ', '\t', 'a', '\r', ' '];
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), seed);
    for (let n = 0; n < 5000; n++) {
      let s = '';
      for (let k = rnd() % 9; k > 0; k--) s += parts[rnd() % parts.length];
      expect(endsWithBlankLine(s), JSON.stringify(s)).toBe(/\n\s*\n\s*$/.test(s));
    }
  });

  it('stays fast on long white-space runs', () => {
    const t0 = performance.now();
    expect(endsWithBlankLine('x' + '\n \n'.repeat(50_000) + 'y')).toBe(false);
    expect(stepPiece([{ kind: 'reasoning' } as any], 'text', 'a' + ' \n'.repeat(50_000) + 'b', 'c')).toBe('\n\nc');
    expect(performance.now() - t0).toBeLessThan(200);
  });
});
