import { describe, expect, it } from 'vitest';
import { createLinkResolver, parseImageSize, renderMarkdown } from '../src/index';

const FILES = ['Notizen/Heute.md', 'Notizen/Anhänge/x y.png', 'Anhänge/Grüße.png', 'Archiv/x y.png'];
const resolve = createLinkResolver(FILES);
const render = (md: string) => renderMarkdown(md, { path: 'Notizen/Heute.md', resolve, assetUrl: (p) => `/raw/${encodeURI(p)}` });

describe('A-1: relative links (../) resolve against the linking note', () => {
  it('resolves ./ and ../ only relative to the note', () => {
    expect(resolve('../Anhänge/Grüße.png', 'Notizen/Heute.md')).toBe('Anhänge/Grüße.png');
    expect(resolve('./Anhänge/x y.png', 'Notizen/Heute.md')).toBe('Notizen/Anhänge/x y.png');
    expect(resolve('Anhänge/../Anhänge/x y.png', 'Notizen/Heute.md')).toBe('Notizen/Anhänge/x y.png');
  });

  it('never out of the vault, and no fallback by name for a relative path', () => {
    expect(resolve('../../Anhänge/Grüße.png', 'Notizen/Heute.md')).toBeNull();
    expect(resolve('../Grüße.png', 'Notizen/Heute.md')).toBeNull();
    expect(resolve('../x.png')).toBeNull();
  });
});

describe('A-1: images in the reading view', () => {
  it('Markdown images point into the vault (encoded, <…>, relative)', () => {
    expect(render('![](Anh%C3%A4nge/x%20y.png)')).toContain('src="/raw/Notizen/Anh%C3%A4nge/x%20y.png"');
    expect(render('![](<../Anhänge/Grüße.png>)')).toContain('src="/raw/Anh%C3%A4nge/Gr%C3%BC%C3%9Fe.png"');
    expect(render('![](Grüße.png)')).toContain('class="embed-image"');
  });

  it('size in the alt text: ![Alt|300](…), ![|300x200](…); web images too', () => {
    const html = render('![Alt|300](Grüße.png)');
    expect(html).toContain('width="300"');
    expect(html).toContain('alt="Alt"');
    expect(render('![|300x200](https://example.org/a.png)')).toMatch(/src="https:\/\/example.org\/a.png" alt="" width="300" height="200"/);
  });

  it('wikilink embeds with alias and size: ![[x.png|Alt|300]]', () => {
    const html = render('![[Grüße.png|Alt|300]]');
    expect(html).toContain('width="300"');
    expect(html).toContain('alt="Alt"');
    expect(render('![[../Anhänge/Grüße.png|200x100]]')).toMatch(/width="200" height="100"/);
  });

  it('tables: an escaped pipe before the size (![[x.png\\|300]], ![Alt\\|300](…))', () => {
    const html = render('| Bild |\n| --- |\n| ![[Grüße.png\\|300]] |\n| ![Alt\\|200](Grüße.png) |');
    expect(html).toMatch(/<img[^>]*width="300"/);
    expect(html).toMatch(/<img[^>]*alt="Alt"[^>]*width="200"/);
    expect(parseImageSize('Alt\\|300')).toEqual({ alt: 'Alt', width: 300, height: null });
    expect(parseImageSize('Alt\\|300', true)).toEqual({ alt: 'Alt', width: 300, height: null });
  });

  it('parseImageSize', () => {
    expect(parseImageSize('300')).toEqual({ alt: null, width: 300, height: null });
    expect(parseImageSize('Alt|300x200')).toEqual({ alt: 'Alt', width: 300, height: 200 });
    expect(parseImageSize('Alt')).toBeNull();
    // Q-179: like Obsidian, a Markdown alt text that is only a size scales the image too (`![300](x.png)`).
    expect(parseImageSize('2024', true)).toEqual({ alt: null, width: 2024, height: null });
    expect(parseImageSize('|120', true)).toEqual({ alt: null, width: 120, height: null });
  });
});

describe('embedded bases as Markdown embeds (reading view)', () => {
  const files = ['Notizen/Heute.md', 'Bases/Unbenannt 1.base', 'Notizen/Projekte.base'];
  const r = (md: string) => renderMarkdown(md, { path: 'Notizen/Heute.md', resolve: createLinkResolver(files), assetUrl: (p) => `/raw/${p}` });

  it('![](…base) is a base placeholder, resolved like a wikilink relative to the note', () => {
    expect(r('![](../Bases/Unbenannt%201.base)')).toContain('<span class="base-embed" data-path="Bases/Unbenannt 1.base">');
    expect(r('![](<Projekte.base>)')).toContain('data-path="Notizen/Projekte.base"');
    expect(r('![](Projekte.base#Offene%20Punkte)')).toContain('data-view="Offene Punkte"');
    // The wikilink form stays as it was.
    expect(r('![[Projekte.base#Tabelle]]')).toContain('data-path="Notizen/Projekte.base" data-view="Tabelle"');
  });
});

