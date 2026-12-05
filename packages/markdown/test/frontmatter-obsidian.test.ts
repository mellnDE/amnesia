import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { applyEdit, rewriteFrontmatter } from '../src/index.js';

// Measured in Obsidian 1.14.4 with app.fileManager.processFrontMatter (scripts/obsidian-oracle/ui/).
const cases: { src: string; set: Record<string, unknown>; remove: string[]; out: string }[] = JSON.parse(readFileSync(new URL('./fixtures/obsidian-1.14.4-processFrontMatter.json', import.meta.url), 'utf8'));

describe('rewriteFrontmatter writes like Obsidian processFrontMatter', () => {
  it.each(cases.map((c, i) => [i, c] as const))('case %i', (_i, c) => {
    const edit = rewriteFrontmatter(c.src, (fm) => {
      for (const k of c.remove) delete fm[k];
      Object.assign(fm, c.set);
    });
    expect(applyEdit(c.src, edit)).toBe(c.out);
  });
});
