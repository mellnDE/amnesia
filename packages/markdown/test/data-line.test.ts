import { describe, expect, it } from 'vitest';
import { renderMarkdown } from '../src/index';

describe('source lines in reading view (2.13.1)', () => {
  it('stamps every top-level block with its line, after the frontmatter', () => {
    const html = renderMarkdown('---\na: 1\n---\n# Kopf\n\nText\n\n> [!note] Hi\n> body\n\n- a\n- [ ] b\n\n```js\nx\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n---\n');
    const lines = [...html.matchAll(/<(\w+)[^>]*data-line="(\d+)"/g)].map((m) => [m[1], Number(m[2])]);
    expect(lines).toEqual([
      ['h1', 3],
      ['p', 5],
      ['div', 7],
      ['ul', 10],
      ['li', 11],
      ['code', 13],
      ['table', 17],
      ['hr', 21],
    ]);
  });

  it('leaves the lines of embedded notes out', () => {
    const html = renderMarkdown('Vorher\n\n![[Andere]]\n', { resolve: () => 'Andere.md', readNote: () => '# Fremd\n\nInhalt' });
    expect(html).toContain('Fremd');
    expect(html).not.toMatch(/<h1[^>]*data-line/);
  });
});
