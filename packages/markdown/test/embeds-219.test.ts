import { describe, expect, it } from 'vitest';
import { createLinkResolver, mediaEmbed, mediaSrc, renderMarkdown, type RenderOptions } from '../src/index';

/* 2.19 (Q-36): PDF, audio and video embedded in the reading view; notes as Markdown embeds; locked notes and cycles. */

const FILES = ['A.md', 'B.md', 'C.md', 'Geheim.md', 'Docs/Handbuch.pdf', 'ton.mp3', 'clip.mp4', 'film.webm', 'Bild.png'];
const NOTES: Record<string, string> = { 'A.md': 'A oben\n\n![[B]]', 'B.md': 'B oben\n\n![[A]]\n\n## Teil\nNur Teil', 'C.md': 'C Text', 'Geheim.md': 'streng geheim' };
const opts = (over: Partial<RenderOptions> = {}): RenderOptions => ({
  path: 'Hier.md',
  resolve: createLinkResolver(FILES),
  assetUrl: (p) => `/api/raw?path=${encodeURIComponent(p)}`,
  readNote: (p) => NOTES[p] ?? null,
  isLocked: (p) => p === 'Geheim.md',
  ...over,
});
const render = (md: string, over?: Partial<RenderOptions>) => renderMarkdown(md, opts(over));

describe('2.19: PDF, audio and video in the reading view', () => {
  it('![[x.pdf]] is a frame of the vault file (no sandbox attribute – the raw answer isolates it, H1), #page=3 and |400 like Obsidian', () => {
    const html = render('![[Handbuch.pdf#page=3|400]]');
    expect(html).toContain('<iframe src="/api/raw?path=Docs%2FHandbuch.pdf#page=3"');
    // The sandbox attribute always blocks Chromium's PDF viewer (a plugin).
    expect(html).not.toContain('sandbox');
    expect(html).toContain('width="400"');
    expect(render('![[Handbuch.pdf#height=300]]')).toContain('height="300"');
    // Also as a Markdown embed.
    expect(render('![](Docs/Handbuch.pdf#page=2)')).toContain('<iframe src="/api/raw?path=Docs%2FHandbuch.pdf#page=2"');
  });

  it('audio and video get players with controls (never autoplay), sizes like images', () => {
    expect(render('![[ton.mp3]]')).toContain('<audio src="/api/raw?path=ton.mp3" controls preload="metadata" class="embed-audio"');
    const video = render('![[clip.mp4|320x200]]');
    expect(video).toContain('<video src="/api/raw?path=clip.mp4" controls');
    expect(video).toContain('width="320" height="200"');
    expect(render('![[film.webm]]')).toContain('<video');
    expect(render('![Alt|300](clip.mp4)')).toContain('width="300"');
  });

  it('nothing written in a note becomes a frame, autoplay or script; a written placeholder shows only a vault PDF', () => {
    const html = render('<iframe src="https://evil.example"></iframe><video src="x.mp4" autoplay onerror="alert(1)"></video><audio src="y" onplay="x"></audio>');
    expect(html).not.toContain('<iframe');
    expect(html).not.toContain('autoplay');
    expect(html).not.toContain('onerror');
    expect(html).not.toContain('onplay');
    // The placeholder the embed uses, written by hand: still only this vault's PDF, sandboxed.
    expect(render('<span class="pdf-embed" data-path="https://evil.example/x.pdf">x</span>')).not.toContain('<iframe');
    expect(render('<span class="pdf-embed" data-path="ton.mp3">x</span>')).not.toContain('<iframe');
    expect(render('<span class="pdf-embed" data-path="Docs/Handbuch.pdf" data-page="1 onload=x">x</span>')).toContain('src="/api/raw?path=Docs%2FHandbuch.pdf" title');
  });

  it('a PDF in an embedded note keeps its frame (sanitized twice)', () => {
    const html = render('![[N]]', { resolve: createLinkResolver([...FILES, 'N.md']), readNote: (p) => (p === 'N.md' ? 'Mit PDF\n\n![[Handbuch.pdf]]' : null) });
    expect(html).toContain('class="embed-note"');
    expect(html.match(/<iframe/g)).toHaveLength(1);
  });

  it('H1: a blob: or data: address (native apps, no CSP answer) is never framed – a link to the file instead', () => {
    for (const url of ['blob:tauri://localhost/123', 'data:application/pdf;base64,AA']) {
      const html = render('![[Handbuch.pdf]]', { assetUrl: () => url });
      expect(html, url).not.toContain('<iframe');
      expect(html).toContain('class="internal-link embed-file" data-href="Docs/Handbuch.pdf"');
    }
  });

  it('K5: in the export (mediaLinks) PDF, audio and video are links to the file, no empty players or frames', () => {
    for (const md of ['![[Handbuch.pdf#page=2]]', '![[ton.mp3]]', '![[clip.mp4|300]]', '![](clip.mp4)']) {
      const html = render(md, { mediaLinks: true });
      expect(html, md).not.toMatch(/<(iframe|audio|video)/);
      expect(html).toMatch(/<a href="\/api\/raw\?path=[^"]+" class="embed-file"/);
    }
  });

  it('without an asset URL (chat) or for an unknown file: a link as before', () => {
    expect(render('![[ton.mp3]]', { assetUrl: undefined })).not.toContain('<audio');
    expect(render('![[fehlt.mp3]]')).not.toContain('<audio');
  });

  it('mediaEmbed / mediaSrc', () => {
    expect(mediaEmbed('x.pdf', 'page=2&height=500', '300')).toEqual({ kind: 'pdf', page: 2, width: 300, height: 500 });
    expect(mediaEmbed('x.pdf', 'Kapitel', null)).toEqual({ kind: 'pdf' });
    expect(mediaEmbed('x.MP3')).toEqual({ kind: 'audio' });
    expect(mediaEmbed('x.png')).toBeNull();
    expect(mediaSrc('/raw?x#old', { kind: 'pdf', page: 4 })).toBe('/raw?x#page=4');
    expect(mediaSrc('/raw?x', { kind: 'audio' })).toBe('/raw?x');
  });
});

describe('2.19: embedded notes – Markdown form, locks, cycles', () => {
  it('![](Note.md) and ![](Note.md#Teil) embed like ![[…]] (vault setting "Markdown links")', () => {
    const whole = render('![](C.md)');
    expect(whole).toContain('class="embed-note"');
    expect(whole).toContain('C Text');
    const section = render('![](B.md#Teil)');
    expect(section).toContain('Nur Teil');
    expect(section).not.toContain('B oben');
  });

  it('a read-locked note shows its name and a notice, never its text (Q-13)', () => {
    for (const md of ['![[Geheim]]', '![](Geheim.md)']) {
      const html = render(md);
      expect(html).toContain('embed-note is-locked');
      expect(html).toContain('kennwortgeschützt');
      expect(html).not.toContain('streng geheim');
    }
  });

  it('A → B → A: the inner embed of A stays a link (a cycle), also a note embedding itself', () => {
    const html = render('![[A]]');
    expect(html.match(/A oben/g)).toHaveLength(1);
    expect(html.match(/B oben/g)).toHaveLength(1);
    expect(render('![[Hier]]', { resolve: createLinkResolver([...FILES, 'Hier.md']), readNote: () => 'ich' })).not.toContain('embed-note');
    // A section of the note itself still may be embedded.
    expect(render('# T\nx\n\n![[#T]]', { resolve: createLinkResolver([...FILES, 'Hier.md']), readNote: () => '# T\nx' })).toContain('embed-note');
  });
});

describe('2.19: ![](Note.md) not embedded', () => {
  it('while loading or in a cycle it is a link to the note, never an <img> of the .md file', () => {
    const html = render('![](C.md#Teil)', { readNote: () => null });
    expect(html).not.toContain('<img');
    expect(html).toContain('class="internal-link" data-href="C.md" data-heading="Teil"');
  });
});
