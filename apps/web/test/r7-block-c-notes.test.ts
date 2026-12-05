import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { deltaTouchesFrontmatter } from '../src/workspace/Properties';
import { lineAtTopCached, type LineBlockPos } from '../src/workspace/ViewArea';

describe('R7-N02: frontmatter delta filter', () => {
  it('ignores document edits past the frontmatter limit and triggers inside it', () => {
    expect(deltaTouchesFrontmatter([{ retain: 5000 }, { insert: 'body text' }], 512)).toBe(false);
    expect(deltaTouchesFrontmatter([{ retain: 513 }, { delete: 3 }], 512)).toBe(false);
    expect(deltaTouchesFrontmatter([{ retain: 120 }, { insert: 'tag' }], 512)).toBe(true);
    expect(deltaTouchesFrontmatter([{ insert: '---\n' }], 512)).toBe(true);
  });
});

describe('R7-N03: cached binary search lineAtTopCached', () => {
  const blocks: LineBlockPos[] = [
    { line: 1, top: 0, end: 100 },
    { line: 5, top: 100, end: 300 },
    { line: 15, top: 300, end: 500 },
    { line: 30, top: 500, end: 620 },
  ];

  it('resolves top, interpolated middle lines, and end without DOM reflows', () => {
    expect(lineAtTopCached([], 200)).toBeNull();
    expect(lineAtTopCached(blocks, 0)).toBe(1);
    expect(lineAtTopCached(blocks, 1)).toBe(1);
    expect(lineAtTopCached(blocks, 100)).toBe(5);
    expect(lineAtTopCached(blocks, 200)).toBe(10);
    expect(lineAtTopCached(blocks, 400)).toBe(22);
    expect(lineAtTopCached(blocks, 700)).toBe(30);
  });
});

describe('R7-N01 / R7-N07 / R7-N08 / R7-N11: note view CSS & DOM regressions', () => {
  it('keeps callout title contrast fallback and removes inline sidebar display rules', () => {
    const editorIdx = readFileSync(resolve(__dirname, '../../../packages/editor/src/index.ts'), 'utf8');
    expect(editorIdx).toContain("'.cm-callout-title': { fontWeight: '600', color: 'var(--callout, var(--accent-text))' }");

    const workspace = readFileSync(resolve(__dirname, '../src/workspace/Workspace.tsx'), 'utf8');
    expect(workspace).not.toContain('window.matchMedia');

    const css = readFileSync(resolve(__dirname, '../src/styles.css'), 'utf8');
    expect(css).toContain('@media (min-width: 821px) { .sidebar:not(.open) { display: none; } }');
    expect(css).toContain('.tabbar-scroll');
    expect(css).toContain('.reading-properties:empty + .markdown-body { padding-top: 4px; }');
  });

  it('avoids redundant TableWidget eq html() runs when version matches', async () => {
    const { TableWidget } = await import('../../../packages/editor/src/table-widget');
    const render = vi.fn((md: string) => `<p>${md}</p>`);
    const a = new TableWidget('| A |\n| - |\n| 1 |', 0, render, {}, 3);
    const b = new TableWidget('| A |\n| - |\n| 1 |', 0, render, {}, 3);
    expect(a.eq(b)).toBe(true);
    expect(render).not.toHaveBeenCalled();
  });
});
