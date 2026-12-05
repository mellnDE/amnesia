import { describe, expect, it } from 'vitest';
import { textStats, textStatVariants } from '../src/word-stats.js';

/*
 * 2.18.3, Q-199: the index counted words of every stored note four times (code blocks / frontmatter counted or not);
 * for a 5 MB note that alone took 0.3 s per store. textStatVariants needs one or two passes – with the same numbers.
 */

const four = (t: string) => ({
  plain: textStats(t),
  code: textStats(t, { countCode: true }),
  frontmatter: textStats(t, { countFrontmatter: true }),
  both: textStats(t, { countCode: true, countFrontmatter: true }),
});

describe('Q-199: textStatVariants', () => {
  it('same counts as four calls of textStats', () => {
    const cases = [
      '',
      'nur Text',
      '---\n---\n',
      '---\n---',
      '---\ntitle: a b\ntags: [x]\n---\nText hier\n',
      '---\ntitle: a\n---   \nText',
      '---\ntitle: a\n---\n```js\nconst a = 1;\n```\nnach dem Code',
      '---\nbeschreibung: <b>fett</b>\n---\nText <i>kursiv</i>',
      '---\nx: "<a"\n---\nText > mehr',
      '---\nblock: |\n  ```\n  code\n---\nnoch ```\n```\nText',
      '---\n~~~\n---\n~~~\nzu\n~~~\n',
      '```\nnur code\n```',
      'Text\n~~~py\nx = 1\n~~~\nEnde ![[bild.png|200]] und ![alt|10x20](a.png)',
      '---\nbild: "![[a.png|300]]"\n---\n![[b.png|20]]',
      '---\nkein Ende\nText',
      '---\r\ntitle: crlf\r\n---\r\nText\r\n```\r\nc\r\n```\r\n',
      'Wörter—mit’s Bindestrich-Wort und 123 Zahlen',
    ];
    for (const t of cases) expect(textStatVariants(t), JSON.stringify(t)).toEqual(four(t));
  });

  it('random documents built from the tricky parts', () => {
    const parts = ['---\n', 'title: x\n', '```\n', '~~~\n', 'code\n', '<b>', '</b>', '<a\n', '>', 'Wort ', '![[x.png|30]]', '![a|1x2](b.png)', '\n', '\r\n', '---   \n', 'ä-ö’s '];
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    for (let n = 0; n < 3000; n++) {
      let t = rnd() < 0.7 ? '---\n' : '';
      const len = Math.floor(rnd() * 14);
      for (let i = 0; i < len; i++) t += parts[Math.floor(rnd() * parts.length)];
      expect(textStatVariants(t), JSON.stringify(t)).toEqual(four(t));
    }
  });

  it('a large note is counted in one pass, not four', () => {
    // Frontmatter without code blocks: one pass over the text plus the frontmatter (four before).
    let body = '---\ntitle: groß\ntags: [a, b]\n---\n';
    while (body.length < 1_000_000) body += 'lorem ipsum dolor Garten Äpfel\n';
    // Counted instead of timed (no flakes on a busy machine): word matches over the whole text.
    const match = String.prototype.match;
    let passes = 0;
    String.prototype.match = function (this: string, re: any) {
      if (this.length > 900_000) passes++;
      return match.call(this, re);
    } as typeof match;
    let got;
    try {
      got = textStatVariants(body);
    } finally {
      String.prototype.match = match;
    }
    expect(passes).toBe(1);
    expect(got).toEqual(four(body));
  });
});
