import { describe, expect, it } from 'vitest';
import { renderMarkdown } from '../src/index';
import { PARAGRAPH_SPLIT_LINES, splitLongParagraphs } from '../src/long-paragraphs';

// R2-P01: a paragraph of thousands of lines parsed quadratically (5 MB note: 144 s in the export).
const lines = (n: number, f: (i: number) => string) => Array.from({ length: n }, (_, i) => f(i)).join('\n');
const N = PARAGRAPH_SPLIT_LINES;

describe('very long paragraphs (R2-P01)', () => {
  it('leaves texts without such a paragraph alone', () => {
    expect(splitLongParagraphs('kurz\n\ntext')).toBeNull();
    // Many lines, but short paragraphs.
    expect(splitLongParagraphs(lines(3 * N, (i) => (i % 3 === 2 ? '' : `Zeile ${i}`)))).toBeNull();
  });

  it('splits a long plain paragraph every N lines and maps the lines back', () => {
    const src = lines(2 * N + 5, (i) => `wort ${i}`);
    const s = splitLongParagraphs(src)!;
    expect(s.inserted).toBe(2);
    const out = s.text.split('\n');
    expect(out[N]).toBe('');
    expect(out[N + 1]).toBe(`wort ${N}`);
    // Every original line maps back to its own number.
    out.forEach((l, i) => {
      if (l) expect(src.split('\n')[s.line(i + 1) - 1]).toBe(l);
    });
  });

  it('never splits inside fences, comments, raw HTML or a heading-to-be', () => {
    const body = lines(2 * N, (i) => `zeile ${i}`);
    for (const src of [
      '```\n' + body + '\n```',
      '~~~~\n' + body + '\n~~~~',
      '%%\n' + body + '\n%%',
      '<pre>\n' + body + '\n</pre>',
      '<!--\n' + body + '\n-->',
      body + '\n===',
      body + '\n---',
    ]) expect(splitLongParagraphs(src), src.slice(-12)).toBeNull();
  });

  it('only splits at plain lines and not after a hard break or inside an inline comment', () => {
    const special = ['- liste', '> zitat', '# kopf', '| a | b |', '[x]: /url', '1. eins', '    eingerückt', '<b>x</b>'];
    const src = lines(3 * N, (i) => (i >= N - 2 && i < N + 10 ? special[i % special.length] : `wort ${i}`));
    const s = splitLongParagraphs(src);
    for (const idx of s ? s.text.split('\n').flatMap((l, i, a) => (l === '' ? [a[i + 1]] : [])) : []) expect(idx).toMatch(/^wort \d+$/);
    const hard = lines(2 * N, (i) => `wort ${i}\\`);
    expect(splitLongParagraphs(hard)).toBeNull();
    const comment = lines(2 * N, (i) => (i === N - 5 ? 'a %% b' : i === N + 50 ? 'c %% d' : `wort ${i}`));
    const c = splitLongParagraphs(comment)!;
    expect(c.text.split('\n').indexOf('')).toBeGreaterThan(N + 50);
  });

  it('renders the same text with tasks and data-lines in place after the paragraph', () => {
    const big = lines(3 * N, (i) => `apfel ${i} [[N1]] #gross`);
    const src = `${big}\n\n- [ ] aufgabe\n`;
    const html = renderMarkdown(src);
    expect((html.match(/<p/g) ?? []).length).toBe(3);
    expect(html).toContain('apfel 0 ');
    expect(html).toContain(`apfel ${3 * N - 1} `);
    // The task checkbox keeps its source line (3N lines, blank, task → 0-based line 3N + 1).
    expect(html).toMatch(new RegExp(`<ul[^>]*data-line="${3 * N + 1}"`));
    const li = /<li[^>]*data-line="(\d+)"/.exec(html);
    expect(Number(li?.[1])).toBe(3 * N + 1);
  });

  it('stays fast for a paragraph of 1.5 MB', () => {
    const src = lines(20000, (i) => `apfel birne kirsche ${i} [[N1]] #gross dattel feige traube melone`);
    const t0 = performance.now();
    renderMarkdown(src);
    // Was ~16 s for 1.5 MB (quadratic); now ~1 s. The bound leaves room for a busy machine and still fails the old way.
    expect(performance.now() - t0).toBeLessThan(10_000);
  }, 30_000);
});
