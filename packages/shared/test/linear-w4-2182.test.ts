import { describe, expect, it } from 'vitest';
import { calmText, speakableText, trimEndOf } from '../src/index';

/** 2.18.2 Welle 4 (W4-L″, Nachprüfung): regular expressions that were quadratic on long input, now linear. */

const time = (f: () => unknown) => {
  const t0 = performance.now();
  f();
  return performance.now() - t0;
};
const rep = (s: string, n = 40_000) => s.repeat(Math.ceil(n / s.length)).slice(0, n);

describe('speakableText and calmText on long crafted answers', () => {
  it('many unclosed images, links, tags, tone tags, "?" runs, blank lines: each under 1000 ms', () => {
    speakableText('warm');
    for (const s of ['![', '[', '[a](', '<a', '<ton>', '<ton ', '<stimme ', '?', ' \n', '\n']) {
      expect(time(() => speakableText(rep(s) + 'x'))).toBeLessThan(1000);
    }
    expect(time(() => calmText(rep('?')))).toBeLessThan(1000);
  });

  it('reads normal answers as before', () => {
    expect(speakableText('<ton>ruhig</ton>Hallo! Siehe [die Notiz](Notiz.md) und ![Bild](b.png).\n- Punkt eins\n  - Punkt zwei\nWirklich?! Ja!? <b>fett</b> `code` [1]')).toBe('Hallo. Siehe die Notiz und. Punkt eins Punkt zwei Wirklich? Ja? fett code');
    expect(speakableText('Wow, das ist toll!!')).toBe('Das ist toll.');
    expect(calmText('Super!! Wirklich?! Ja?!? `a != b` ![x](y.png)')).toBe('Super. Wirklich? Ja? `a != b` ![x](y.png)');
  });

  it('trimEndOf cuts the characters at the end only', () => {
    expect(trimEndOf('Hallo...!', '.!')).toBe('Hallo');
    expect(trimEndOf('„Titel“. \t', '"\'“”»«*.', true)).toBe('„Titel');
    expect(trimEndOf('...', '.')).toBe('');
    expect(time(() => trimEndOf(rep('.') + 'x' + rep('.'), '.'))).toBeLessThan(100);
  });
});
