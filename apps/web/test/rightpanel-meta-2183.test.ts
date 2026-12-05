import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/* 2.18.3, Q-206: the details panel reads the open note once per text for headings and tags (twice took ~180 ms after
   every typing pause in a note of 80 000 lines). */
describe('Q-206: RightPanel reads the note once', () => {
  it('one extractMetadata for headings and tags', () => {
    const src = readFileSync(new URL('../src/workspace/RightPanel.tsx', import.meta.url), 'utf8');
    expect(src.match(/extractMetadata\(/g)?.length).toBe(1);
    expect(src).toMatch(/const headings = meta\?\.headings/);
    expect(src).toMatch(/inline: meta\.tags\.filter/);
  });
});
