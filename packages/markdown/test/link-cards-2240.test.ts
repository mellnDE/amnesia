import { describe, expect, it } from 'vitest';
import { renderMarkdown } from '../src/index.js';
import { linkPreviewsOffIn, plainLinkLine, standaloneLink, youtubeId } from '@vault/shared';

/** Link cards (2.24): which lines become a card, and how the reading view marks them. */

describe('standaloneLink', () => {
  it('a bare address or [Titel](url) alone on a line', () => {
    expect(standaloneLink('https://example.org/a?b=1')).toEqual({ url: 'https://example.org/a?b=1', label: '' });
    expect(standaloneLink('  [Härte](https://example.org/h "x")  ')).toEqual({ url: 'https://example.org/h', label: 'Härte' });
    expect(standaloneLink('https://de.wikipedia.org/wiki/Anubias_(Pflanze)')?.url).toBe('https://de.wikipedia.org/wiki/Anubias_(Pflanze)');
  });
  it('not: text around it, angle brackets, other schemes, trailing punctuation, images', () => {
    for (const line of ['Siehe https://example.org', '<https://example.org>', '[x](<https://example.org>)', 'ftp://example.org', 'javascript:alert(1)', 'https://example.org.', '![bild](https://example.org/a.png)', '- https://example.org', '> https://example.org', 'https://example.org)', 'https://user:pw@example.org/'])
      expect(standaloneLink(line), line).toBeNull();
  });
  it('plainLinkLine writes angle brackets (stays a link, no card)', () => {
    expect(plainLinkLine('https://example.org/a')).toBe('<https://example.org/a>');
    expect(plainLinkLine('  [Titel](https://example.org/a)')).toBe('  [Titel](<https://example.org/a>)');
    expect(standaloneLink(plainLinkLine('https://example.org/a')!)).toBeNull();
    expect(standaloneLink(plainLinkLine('[T](https://example.org/a)')!)).toBeNull();
  });
  it('youtubeId and the frontmatter switch', () => {
    expect(youtubeId('https://www.youtube.com/watch?v=Jf4rN7aQx2E&t=3')).toBe('Jf4rN7aQx2E');
    expect(youtubeId('https://youtu.be/Jf4rN7aQx2E')).toBe('Jf4rN7aQx2E');
    expect(youtubeId('https://www.youtube.com/shorts/Jf4rN7aQx2E')).toBe('Jf4rN7aQx2E');
    expect(youtubeId('https://evil.example/watch?v=Jf4rN7aQx2E')).toBeNull();
    expect(youtubeId('https://youtube.com/watch?v=kurz')).toBeNull();
    expect(linkPreviewsOffIn('---\ntitel: x\nlinkvorschau: false\n---\nText')).toBe(true);
    expect(linkPreviewsOffIn('---\nlinkvorschau: true\n---\n')).toBe(false);
    expect(linkPreviewsOffIn('linkvorschau: false')).toBe(false);
  });
});

describe('renderMarkdown linkCards', () => {
  const r = (md: string) => renderMarkdown(md, { linkCards: true });
  it('a link alone on a line becomes a placeholder with the link inside; the paragraph is split', () => {
    const html = r('Video zum Aufbinden:\nhttps://www.youtube.com/watch?v=Jf4rN7aQx2E\nUnd weiter.');
    expect(html).toContain('<p data-line="0">Video zum Aufbinden:</p>');
    expect(html).toContain('<div class="link-preview" data-url="https://www.youtube.com/watch?v=Jf4rN7aQx2E" data-line="1"><a href="https://www.youtube.com/watch?v=Jf4rN7aQx2E">');
    expect(html).toContain('<p data-line="2">Und weiter.</p>');
  });
  it('[Titel](url) too, the title stays the link text', () => {
    expect(r('[Härtegrade](https://example.org/h)')).toMatch(/<div class="link-preview" data-url="https:\/\/example.org\/h"[^>]*><a href="https:\/\/example.org\/h">Härtegrade<\/a><\/div>/);
  });
  it('no card: in a sentence, in lists and quotes, in code, with angle brackets, without the option', () => {
    for (const md of ['Mehr bei https://example.org steht', '- https://example.org', '> https://example.org', '```\nhttps://example.org\n```', '<https://example.org>', '[x](<https://example.org>)'])
      expect(r(md), md).not.toContain('link-preview');
    expect(renderMarkdown('https://example.org')).not.toContain('link-preview');
  });
  it('an address with HTML characters is escaped in the attribute', () => {
    const html = r('https://example.org/?a="><script>x</script>');
    expect(html).not.toContain('<script>');
  });
  it('a hand-written placeholder is no more than the address written as a link (the app checks it with validUrl)', () => {
    const html = r('<div class="link-preview" data-url="javascript:alert(1)">x</div>');
    expect(html).toContain('data-url="javascript:alert(1)"');
  });
});
