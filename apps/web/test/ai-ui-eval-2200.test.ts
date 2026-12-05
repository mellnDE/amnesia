import { describe, expect, it } from 'vitest';
import { isHtmlPage, splitHtmlPages } from '../src/screens/ai/ui/html-page';
import { overlaps, xText } from '../src/screens/ai/ui/UiChart';

/** 2.20 fixes from the evaluation with real models: ```html pages, chart axis and overlapping series. */
describe('```html pages as mini apps', () => {
  const page = '<!DOCTYPE html>\n<html lang="de"><head><title>Snake</title></head><body><canvas></canvas></body></html>';
  it('finds finished html blocks that are whole pages', () => {
    const parts = splitHtmlPages(`Hier ist dein Spiel:\n\n\`\`\`html\n${page}\n\`\`\`\n\nViel Spaß!`);
    expect(parts.map((p) => p.kind)).toEqual(['md', 'page', 'md']);
    expect(parts[1]).toEqual({ kind: 'page', source: page });
    expect((parts[2] as { text: string }).text).toContain('Viel Spaß!');
  });
  it('leaves snippets, other languages and unfinished blocks as Markdown', () => {
    expect(splitHtmlPages('```html\n<b>fett</b>\n```')).toEqual([{ kind: 'md', text: '```html\n<b>fett</b>\n```' }]);
    expect(splitHtmlPages(`\`\`\`js\n${page}\n\`\`\``)).toHaveLength(1);
    expect(splitHtmlPages(`\`\`\`html\n${page}`)).toEqual([{ kind: 'md', text: `\`\`\`html\n${page}` }]);
    expect(splitHtmlPages('nur Text')).toEqual([{ kind: 'md', text: 'nur Text' }]);
  });
  it('counts fragments that use the vault interface', () => {
    expect(isHtmlPage('<button onclick="vault.send({a:1})">x</button>')).toBe(true);
    expect(isHtmlPage('<div class="vault">x</div>')).toBe(false);
  });
});

describe('chart axis and overlapping series', () => {
  it('writes x numbers in the user format, years as they are', () => {
    expect(xText(2024)).toBe('2024');
    expect(xText(5.1)).toMatch(/^5[,.]1$/);
    expect(xText('Jan')).toBe('Jan');
  });
  it('marks a series lying on an earlier one', () => {
    expect(overlaps([[10, 20, 30], [10, 21, 30]], 1, 2)).toBe(true);
    expect(overlaps([[10, 20, 30], [50, 60, 70]], 1, 2)).toBe(false);
    expect(overlaps([[10, 20, 30]], 0, 2)).toBe(false);
  });
});
