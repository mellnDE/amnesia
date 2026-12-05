import { describe, expect, it } from 'vitest';
import { renderMarkdown } from '../src/index.js';

/** S-06 (docs/security/FINDINGS.md): transclusions are limited in total, not only in depth. */
describe('embed budget', () => {
  it('a fan-out of embeds stays bounded', () => {
    const notes: Record<string, string> = {};
    const fan = (name: string) => Array.from({ length: 30 }, () => `![[${name}]]`).join('\n');
    notes['a.md'] = fan('b');
    notes['b.md'] = fan('c');
    notes['c.md'] = fan('d');
    notes['d.md'] = 'blatt';
    let reads = 0;
    const html = renderMarkdown(fan('a'), {
      path: 'root.md',
      resolve: (t) => (notes[`${t}.md`] !== undefined ? `${t}.md` : null),
      readNote: (p) => {
        reads++;
        return notes[p] ?? null;
      },
    });
    // Without a budget: 30 + 30² + 30³ = 27 930 reads.
    expect(reads).toBeLessThanOrEqual(200);
    expect(html).toContain('embed-note');
  });
});
