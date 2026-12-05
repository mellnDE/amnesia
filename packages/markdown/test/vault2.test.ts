import { describe, expect, it } from 'vitest';
import { buildToc, createLinkResolver, readingMinutes, rewriteLinks, textStats, withToc, wikilinkText, type TocOptions } from '../src/index.js';

const TOC: TocOptions = { linkStyle: 'wikilink', listStyle: 'bullet', minLevel: 2, maxLevel: 6, indent: '2', title: '' };

describe('table of contents', () => {
  const note = '---\ntags: [a]\n---\n# Titel\n\n## Ziele\n\n### Teil <span style="color: red;">A</span>\n\n```\n## kein Titel\n```\n\n## Weg ##\n';
  it('builds entries in all formats', () => {
    expect(buildToc(note, TOC)).toEqual(['- [[#Ziele]]', '  - [[#Teil A]]', '- [[#Weg]]']);
    expect(buildToc(note, { ...TOC, linkStyle: 'markdown', listStyle: 'numbered', indent: '4' })).toEqual(['1. [Ziele](#Ziele)', '    1. [Teil A](#Teil%20A)', '2. [Weg](#Weg)']);
    expect(buildToc(note, { ...TOC, linkStyle: 'text', maxLevel: 2 })).toEqual(['- Ziele', '- Weg']);
  });
  it('inserts after frontmatter and H1, replaces an existing block', () => {
    const once = withToc(note, { ...TOC, title: 'Inhalt' }, true)!;
    expect(once).toContain('---\n# Titel\n<!-- toc -->\n**Inhalt**\n\n- [[#Ziele]]');
    expect(withToc(once, { ...TOC, title: 'Inhalt' }, true)).toBeNull();
    const updated = withToc(once.replace('## Weg ##', '## Ende'), { ...TOC, title: 'Inhalt' }, false)!;
    expect(updated).toContain('- [[#Ende]]\n<!-- /toc -->');
    expect(withToc('Text ohne Überschriften', TOC, true)).toBeNull();
  });
});

describe('word statistics', () => {
  it('counts words and characters, optionally code and frontmatter', () => {
    const t = '---\ntitel: Eins zwei\n---\nDas ist <mark>ein</mark> Test.\n\n```\ncode hier\n```\n';
    expect(textStats(t)).toEqual({ words: 4, chars: 14 });
    expect(textStats(t, { countCode: true }).words).toBe(6);
    expect(textStats(t, { countFrontmatter: true }).words).toBe(7);
    expect(readingMinutes(450, 200)).toBe(2);
    expect(readingMinutes(0, 200)).toBe(0);
  });
});

describe('link update after rename/move', () => {
  const before = ['Projekte/Plan.md', 'Notiz.md', 'Bilder/bild.png', 'Archiv/Plan.md'];
  const rewrite = (content: string, moved: [string, string][], oldPath = 'Notiz.md', newPath = oldPath, format: 'shortest' | 'relative' | 'absolute' = 'shortest') => {
    const m = new Map(moved);
    const after = before.map((p) => m.get(p) ?? p).concat(newPath !== oldPath ? [] : []);
    return rewriteLinks(content, { oldPath, newPath, moved: m, resolveOld: createLinkResolver(before), allPaths: after.map((p) => (p === oldPath ? newPath : p)), format });
  };
  it('rewrites wikilinks, embeds, headings and aliases', () => {
    const text = 'Siehe [[Projekte/Plan#Ziele|den Plan]] und ![[bild.png]] sowie `[[Projekte/Plan]]`.\n```\n[[Projekte/Plan]]\n```';
    const out = rewrite(text, [['Projekte/Plan.md', 'Projekte/Roadmap.md'], ['Bilder/bild.png', 'Bilder/foto.png']])!;
    expect(out).toContain('[[Roadmap#Ziele|den Plan]]');
    expect(out).toContain('![[foto.png]]');
    expect(out).toContain('`[[Projekte/Plan]]`');
    expect(out).toContain('```\n[[Projekte/Plan]]\n```');
    // Ambiguous names keep the path.
    expect(rewrite('[[Archiv/Plan]]', [['Archiv/Plan.md', 'Archiv/Alt/Plan.md']])).toBe('[[Archiv/Alt/Plan]]');
    expect(rewrite('[[Notiz]]', [['Projekte/Plan.md', 'X.md']])).toBeNull();
  });
  it('rewrites Markdown links, also relative ones of a moved note', () => {
    expect(rewrite('[Plan](Projekte/Plan.md#Ziele)', [['Projekte/Plan.md', 'Projekte/Neuer Plan.md']])).toBe('[Plan](Projekte/Neuer%20Plan.md#Ziele)');
    expect(rewrite('[Plan](Projekte/Plan.md)', [['Notiz.md', 'Archiv/Notiz.md']], 'Notiz.md', 'Archiv/Notiz.md')).toBe('[Plan](../Projekte/Plan.md)');
    expect(rewrite('[web](https://x.de/a.md)', [['Projekte/Plan.md', 'a.md']])).toBeNull();
  });
  it('builds link texts in the configured format', () => {
    expect(wikilinkText('A/B/Note.md', 'A/C/Other.md', ['A/B/Note.md'], 'shortest')).toBe('Note');
    expect(wikilinkText('A/B/Note.md', 'A/C/Other.md', [], 'relative')).toBe('../B/Note');
    expect(wikilinkText('A/B/Note.md', 'A/C/Other.md', [], 'absolute')).toBe('A/B/Note');
  });
});
