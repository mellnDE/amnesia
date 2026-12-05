import { describe, expect, it } from 'vitest';
import { textStats } from '../src/word-stats';

/** 2.18.3, Q-191: resizing an image must not change the word count. */
describe('word count of resized images (Q-191)', () => {
  it('the size of an embed is no word', () => {
    const before = textStats('Ein Bild ![[wide.png]]').words;
    expect(textStats('Ein Bild ![[wide.png|223]]').words).toBe(before);
    expect(textStats('Ein Bild ![[wide.png|223x100]]').words).toBe(before);
    expect(textStats('Ein Bild ![wide|223](wide.png)').words).toBe(textStats('Ein Bild ![wide](wide.png)').words);
  });

  it('also with alt text (as image-resize writes it) and inside a table (K1)', () => {
    expect(textStats('Bild ![[x.png|Alt|300]]').words).toBe(textStats('Bild ![[x.png|Alt]]').words);
    expect(textStats('| a | ![[x.png\\|Alt\\|223]] |').words).toBe(textStats('| a | ![[x.png\\|Alt]] |').words);
    expect(textStats('| a | ![[x.png\\|223]] |').words).toBe(textStats('| a | ![[x.png]] |').words);
  });

  it('a bare size as alt text is a size too (Q-179), real alt text counts (T5-A)', () => {
    expect(textStats('Bild ![223](x.png)').words).toBe(textStats('Bild ![](x.png)').words);
    expect(textStats('Bild ![223x100](x.png)').words).toBe(textStats('Bild ![](x.png)').words);
    expect(textStats('Bild ![Logo](x.png)').words).toBe(textStats('Bild ![](x.png)').words + 1);
    expect(textStats('[223](x.md) und ![Logo 2](x.png)').words).toBe(textStats('[223](x.md) und ![](x.png)').words + 2);
  });

  it('other numbers and link aliases still count', () => {
    expect(textStats('[[Notiz|223]] und 223').words).toBe(4);
    expect(textStats('![[Notiz|Alias]]').words).toBe(2);
  });

  it('stays linear on crafted input', () => {
    const t0 = performance.now();
    textStats('![['.repeat(50_000) + '!['.repeat(50_000) + 'a'.repeat(50_000));
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});
