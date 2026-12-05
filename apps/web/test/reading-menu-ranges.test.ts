/// <reference types="node" />
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/** S-67 (Prüfer W4-K′ N1): the reading menu checks every range of the selection against protected embeds, not only the first. */
describe('reading menu: all selection ranges count (S-67)', () => {
  it('passes every range to selectionShielded', () => {
    const src = fs.readFileSync(path.resolve(new URL('.', import.meta.url).pathname, '../src/workspace/EditorMenu.tsx'), 'utf8');
    expect(src).toContain('selection.getRangeAt(i)');
    expect(src).toContain('ranges.some((r) => r.intersectsNode(node))');
    expect(src).not.toContain('getRangeAt(0) : null');
  });
});
