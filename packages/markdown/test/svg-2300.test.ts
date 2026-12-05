import { describe, expect, it } from 'vitest';
import { createLinkResolver, renderMarkdown } from '../src/index';

const FILES = ['Notizen/Heute.md', 'Notizen/x.svg', 'Bilder/Plan.png', 'Bilder/y.svg', 'Notizen/Teil.md', 'Notizen/doc.pdf'];
const resolve = createLinkResolver(FILES);
const notes: Record<string, string> = { 'Notizen/Teil.md': '<svg width="10" height="10"><defs><linearGradient id="g"><stop offset="0" stop-color="red"/></linearGradient></defs><rect width="10" height="10" fill="url(#g)"/></svg>' };
const render = (md: string) => renderMarkdown(md, { path: 'Notizen/Heute.md', resolve, assetUrl: (p) => `/raw/${encodeURI(p)}`, readNote: (p) => notes[p] ?? null });

describe('2.30 A: svg files as images', () => {
  it('![[x.svg]] and ![](x.svg) point at the vault file', () => {
    expect(render('![[x.svg]]')).toContain('src="/raw/Notizen/x.svg"');
    expect(render('![](../Bilder/y.svg)')).toContain('src="/raw/Bilder/y.svg"');
  });
});

describe('2.30 A: raw <img src="relative">', () => {
  it('a relative address points into the vault like a Markdown image (any image type)', () => {
    expect(render('<img src="x.svg" alt="a">')).toContain('src="/raw/Notizen/x.svg"');
    expect(render('<img src="../Bilder/Plan.png" width="200">')).toMatch(/src="\/raw\/Bilder\/Plan.png"[^>]*width="200"|width="200"[^>]*src="\/raw\/Bilder\/Plan.png"/);
    expect(render('Text <img src="Plan.png"> im Satz')).toContain('src="/raw/Bilder/Plan.png"');
    expect(render('<img src="x%2Esvg">')).toContain('src="/raw/Notizen/x.svg"');
    expect(render('<img src="x.svg">')).toContain('class="embed-image"');
  });

  it('web, data:, absolute and unknown addresses stay as written; other files get no address', () => {
    expect(render('<img src="https://example.com/a.png">')).toContain('src="https://example.com/a.png"');
    expect(render('<img src="data:image/png;base64,AAAA">')).toContain('src="data:image/png;base64,AAAA"');
    expect(render('<img src="/favicon.svg">')).toContain('src="/favicon.svg"');
    expect(render('<img src="fehlt.png">')).toContain('src="fehlt.png"');
    expect(render('<img src="doc.pdf">')).toContain('src="doc.pdf"');
    expect(render('<img src="../../x.svg">')).toContain('src="../../x.svg"');
    expect(render('<img src="javascript:alert(1)">')).not.toContain('javascript');
  });
});

describe('2.30 A: inline <svg>', () => {
  it('a drawing stays (shapes, text, gradient), marked for the stylesheet', () => {
    const html = render('<svg xmlns="http://www.w3.org/2000/svg" width="120" height="60" viewBox="0 0 120 60"><rect width="120" height="60" rx="4" fill="#3b82f6" stroke-width="2"/><text x="10" y="35" fill="#fff" font-size="12" text-anchor="start">SVG ok</text><path d="M0 0L10 10" stroke="currentColor"/></svg>');
    expect(html).toContain('<svg');
    expect(html).toContain('class="inline-svg"');
    expect(html).toContain('viewBox="0 0 120 60"');
    expect(html).toContain('<rect width="120" height="60" rx="4" fill="#3b82f6" stroke-width="2">');
    expect(html).toMatch(/<text[^>]*font-size="12"[^>]*>SVG ok<\/text>/);
    expect(html).toContain('d="M0 0L10 10"');
  });

  it('references follow the id prefix of the sanitizer (gradient, use, clip path)', () => {
    const html = render('<svg width="10" height="10"><defs><linearGradient id="g"><stop offset="0" stop-color="red"/></linearGradient><clipPath id="c"><circle r="5"/></clipPath><symbol id="s"><rect width="1" height="1"/></symbol></defs><rect width="10" height="10" fill="url(#g)" clip-path="url(#c)"/><use href="#s"/><use xlink:href="#s"/></svg>');
    expect(html).toContain('id="user-content-g"');
    expect(html).toContain('fill="url(#user-content-g)"');
    expect(html).toContain('clip-path="url(#user-content-c)"');
    expect(html).toContain('href="#user-content-s"');
    expect(html).not.toMatch(/href="#s"/);
  });

  it('in an embedded note the prefix is added once', () => {
    const html = render('![[Teil]]');
    expect(html).toContain('id="user-content-g"');
    expect(html).toContain('fill="url(#user-content-g)"');
    expect(html).not.toContain('user-content-user-content');
  });

  it('nothing active or loading survives', () => {
    const html = render(
      [
        '<svg onload="alert(1)" width="10" height="10" style="position:fixed;inset:0">',
        '<script>alert(1)</script>',
        '<foreignObject><iframe src="https://evil.example"></iframe><body onload="alert(2)"></body></foreignObject>',
        '<image href="https://evil.example/pixel.png"/>',
        '<a href="javascript:alert(3)"><text>klick</text></a>',
        '<animate attributeName="href" values="javascript:alert(4)"/>',
        '<set attributeName="onmouseover" to="alert(5)"/>',
        '<style>rect{fill:url(https://evil.example/a)}</style>',
        '<use href="https://evil.example/a.svg#x"/><use href="andere.svg#x"/><use xlink:href="data:image/svg+xml,x#y"/>',
        '<rect onclick="alert(6)" fill="url(https://evil.example/f.svg#p)" stroke="url(javascript:alert(7))" clip-path="url(//evil.example/c#c)" mask="url(x.svg#m)" width="1" height="1"/>',
        '<filter id="f"><feImage href="https://evil.example/i.png"/></filter>',
        '<linearGradient href="https://evil.example/g.svg#g" id="h"/>',
        '</svg>',
      ].join(''),
    );
    expect(html).toContain('<svg');
    expect(html).not.toMatch(/onload|onclick|onmouseover|alert\(\d\)<|javascript|evil\.example|<script|<iframe|foreignObject|<image|<animate|<set|<style|<filter|feImage|position|andere\.svg|data:image/i);
    expect(html).toMatch(/<rect width="1" height="1">/);
    expect(html).toMatch(/<use><\/use>/);
  });

  it('oversized or odd sizes are limited', () => {
    expect(render('<svg width="999999" height="50"></svg>')).toContain('width="4000"');
    expect(render('<svg width="100%" height="50"></svg>')).toContain('width="100%"');
    expect(render('<svg width="calc(1px)" height="50"></svg>')).not.toContain('calc');
  });

  it('svg tags outside a drawing change nothing dangerous; classes from the note are filtered as before', () => {
    const html = render('<svg class="modal-backdrop" width="5" height="5"><g class="user-x"><circle r="2" fill="red"/></g></svg>');
    expect(html).not.toContain('modal-backdrop');
    expect(html).toContain('class="user-x"');
    expect(html).toContain('<circle r="2" fill="red">');
  });
});
