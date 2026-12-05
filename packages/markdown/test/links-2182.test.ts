import { describe, expect, it } from 'vitest';
import { createLinkResolver, extractMetadata, extractSection, findSubpathLine, maskLinkTargets, renderMarkdown, rewriteLinks, vaultHref } from '../src/index';

const FILES = ['Ordner/Ziel.md', 'Ziel neu.md', 'Archiv/Ziel.md', 'Notiz.md', 'Bilder/bild.png'];
const resolve = createLinkResolver(FILES);
const linkHref = (p: string | null, target: string, heading?: string) => `#app/${p ?? target}${heading ? '#' + heading : ''}`;
/** Visible text of rendered HTML (tags removed). */
const textOf = (html: string) => html.replace(/<[^>]*>/g, '');
const render = (md: string, extra = {}) => renderMarkdown(md, { path: 'Notiz.md', resolve, linkHref, assetUrl: (p) => `/raw/${encodeURI(p)}`, ...extra });

describe('Q-15: internal Markdown links', () => {
  it('vaultHref: relative/vault hrefs (encoded, <…>, #heading); URLs are no vault links', () => {
    expect(vaultHref('Ziel%20neu.md')).toEqual({ target: 'Ziel neu.md', heading: undefined });
    expect(vaultHref('<Ziel neu.md#Teil A>')).toEqual({ target: 'Ziel neu.md', heading: 'Teil A' });
    expect(vaultHref('Ordner/Ziel.md#%C3%9Cberschrift')).toEqual({ target: 'Ordner/Ziel.md', heading: 'Überschrift' });
    expect(vaultHref('#Abschnitt')).toEqual({ target: '', heading: 'Abschnitt' });
    expect(vaultHref('https://example.org/x.md')).toBeNull();
    expect(vaultHref('mailto:a@b.de')).toBeNull();
    expect(vaultHref('//cdn.example.org/x')).toBeNull();
  });

  it('renders [Text](Ziel%20neu.md) as an internal link with data-href (reading view)', () => {
    const html = render('[Neu](Ziel%20neu.md) und [Teil](<Ordner/Ziel.md#Teil A>)');
    expect(html).toContain('<a href="#app/Ziel neu.md" class="internal-link" data-href="Ziel neu.md">Neu</a>');
    expect(html).toMatch(/<a href="#app\/Ordner\/Ziel.md#Teil A" class="internal-link" data-href="Ordner\/Ziel.md" data-heading="Teil A">Teil<\/a>/);
    // Unresolved: dimmed like a dangling wikilink (a click creates the note).
    expect(render('[x](Fehlt.md)')).toContain('class="internal-link is-unresolved" data-href="Fehlt.md"');
    // Same-note heading.
    expect(render('[oben](#Mein%20Abschnitt)')).toContain('data-href="Notiz.md" data-heading="Mein Abschnitt"');
    // Web links stay web links.
    expect(render('[w](https://example.org)')).toContain('<a href="https://example.org">w</a>');
  });

  it('keeps plain hrefs when rendering without a resolver (chat, widgets)', () => {
    expect(renderMarkdown('[x](Ziel.md)')).toContain('<a href="Ziel.md">x</a>');
  });

  it('indexes Markdown links with <…> and spaces', () => {
    expect(extractMetadata('[a](<Ziel neu.md>) [b](Ordner/Ziel.md#X)').mdLinks).toEqual(['Ziel neu.md', 'Ordner/Ziel.md']);
  });
});

describe('Q-31: escaped pipe in tables and links in properties', () => {
  it('[[Ordner/Ziel\\|Alias]] resolves the target without the backslash', () => {
    const meta = extractMetadata('| a | b |\n|---|---|\n| [[Ordner/Ziel\\|Alias]] | [[Ordner/Ziel#H\\|Al]] |\n');
    expect(meta.links.map((l) => l.target)).toEqual(['Ordner/Ziel', 'Ordner/Ziel']);
    expect(meta.links[1].heading).toBe('H');
    expect(render('| a |\n|---|\n| [[Ordner/Ziel\\|Alias]] |')).toContain('data-href="Ordner/Ziel.md">Alias</a>');
  });

  it('indexes wikilinks in frontmatter properties (like Obsidian)', () => {
    const meta = extractMetadata('---\nverweis: "[[Ordner/Ziel]]"\nliste:\n  - "[[Notiz|N]]"\n  - text\nzahl: 3\n---\nText [[Archiv/Ziel]]\n');
    expect(meta.links.map((l) => l.target)).toEqual(['Archiv/Ziel', 'Ordner/Ziel', 'Notiz']);
    // Not part of the body refs (those list the body in document order).
    expect(meta.refs.map((r) => r.link)).toEqual(['Archiv/Ziel']);
  });

  const before = FILES;
  const rw = (content: string, moved: [string, string][]) => {
    const m = new Map(moved);
    return rewriteLinks(content, { oldPath: 'Notiz.md', newPath: 'Notiz.md', moved: m, resolveOld: createLinkResolver(before), allPaths: before.map((p) => m.get(p) ?? p), format: 'shortest' });
  };

  it('rewrites [[x\\|Alias]] in tables and keeps the escaped pipe', () => {
    const out = rw('| [[Ordner/Ziel\\|Alias]] | [[Ordner/Ziel#H\\|A]] |', [['Ordner/Ziel.md', 'Ordner/Ende.md']]);
    expect(out).toBe('| [[Ende\\|Alias]] | [[Ende#H\\|A]] |');
  });

  it('rewrites links in frontmatter properties', () => {
    const out = rw('---\nverweis: "[[Ordner/Ziel]]"\n---\nText', [['Ordner/Ziel.md', 'Neu/Ziel.md']]);
    expect(out).toBe('---\nverweis: "[[Neu/Ziel]]"\n---\nText');
  });

  it('rewrites Markdown links written with <…>', () => {
    const out = rw('[a](<Ziel neu.md>) [b](Ziel%20neu.md#X)', [['Ziel neu.md', 'Ordner/Ziel neu.md']]);
    expect(out).toBe('[a](<Ordner/Ziel neu.md>) [b](Ordner/Ziel%20neu.md#X)');
  });
});

describe('Q-32: section and block embeds', () => {
  const NOTE = '---\na: 1\n---\n# Ziel\n\nEinleitung\n\n## Abschnitt\n\nInhalt A ^block1\n\n### Unter\n\nTiefer\n\n## Weiter\n\nSpäter\n\n- Punkt eins ^li\n  - Kind\n- Punkt zwei\n';

  it('extractSection: heading to the next heading of the same or higher level; blocks; nested headings', () => {
    expect(extractSection(NOTE, 'Abschnitt')).toBe('## Abschnitt\n\nInhalt A ^block1\n\n### Unter\n\nTiefer\n');
    expect(extractSection(NOTE, 'abschnitt#Unter')).toBe('### Unter\n\nTiefer\n');
    expect(extractSection(NOTE, '^block1')).toBe('Inhalt A');
    expect(extractSection(NOTE, '^li')).toBe('- Punkt eins\n  - Kind');
    expect(extractSection(NOTE, 'Fehlt')).toBeNull();
    expect(extractSection('```\n## Kein Titel\n```\n## Echt\nx', 'Kein Titel')).toBeNull();
  });

  it('findSubpathLine: heading and block lines (0-based)', () => {
    const lines = NOTE.split('\n');
    expect(lines[findSubpathLine(NOTE, 'Abschnitt')!]).toBe('## Abschnitt');
    expect(lines[findSubpathLine(NOTE, '^block1')!]).toBe('Inhalt A ^block1');
    expect(findSubpathLine(NOTE, '^nix')).toBeNull();
  });

  it('![[Ziel#Abschnitt]] embeds only the section in a block wrapper', () => {
    const html = render('Vorher\n\n![[Ordner/Ziel#Abschnitt]]\n\nNachher', { readNote: () => NOTE });
    expect(html).toContain('<div class="embed-note"');
    expect(html).not.toMatch(/<p>\s*<div class="embed-note"/);
    expect(html).toContain('Inhalt A');
    expect(html).toContain('Tiefer');
    expect(html).not.toContain('Einleitung');
    expect(html).not.toContain('Später');
    expect(textOf(html)).not.toContain('^block1');
    // The section's heading is the title – no extra file title.
    expect(html).not.toContain('class="embed-title');
  });

  it('![[Ziel#^block1]] embeds the block; a missing section says so', () => {
    const html = render('![[Ordner/Ziel#^block1]]', { readNote: () => NOTE });
    expect(html).toContain('Inhalt A');
    expect(html).not.toContain('Einleitung');
    expect(render('![[Ordner/Ziel#Nirgends]]', { readNote: () => NOTE })).toContain('embed-missing');
  });

  it('an embed in the middle of a paragraph splits it cleanly (no empty or torn paragraphs)', () => {
    const html = render('Text davor ![[Ordner/Ziel#^block1]] und danach', { readNote: () => NOTE });
    expect(html).toMatch(/^<p data-line="0">Text davor<\/p>\s*<div class="embed-note"[^]*<\/div>\s*<p>und danach<\/p>$/);
    expect(html).not.toContain('<p></p>');
  });

  it('a whole-note embed shows the title once', () => {
    const html = render('![[Ordner/Ziel]]', { readNote: () => NOTE });
    expect(html.match(/>Ziel</g)!.length).toBe(1);
    const other = render('![[Ordner/Ziel]]', { readNote: () => 'Nur Text' });
    expect(other).toContain('class="embed-title internal-link"');
  });

  it('hides ^block ids at the end of a paragraph and gives the block an id', () => {
    const html = render('Ein Absatz ^abc-1\n\n- Liste ^li2\n\nText\n\n^solo\n');
    expect(textOf(html)).not.toContain('^');
    expect(textOf(html)).toContain('Ein Absatz');
    expect(html).toContain('id="user-content-^abc-1"');
    expect(html).toContain('id="user-content-^li2"');
    expect(html).toContain('id="user-content-^solo"');
  });
});

describe('Q-22: a dangling link creates the note in the folder for new notes', () => {
  it('bare names go to the folder, paths keep their path', async () => {
    const { pathForNewNote } = await import('../src/index');
    expect(pathForNewNote('Neu', 'Eingang')).toBe('Eingang/Neu.md');
    expect(pathForNewNote('Neu.md', '/Eingang/')).toBe('Eingang/Neu.md');
    expect(pathForNewNote('Projekte/Neu', 'Eingang')).toBe('Projekte/Neu.md');
    expect(pathForNewNote('Neu')).toBe('Neu.md');
  });

  it('only known file types count as extension (a dot in the name stays part of it)', async () => {
    const { pathForNewNote } = await import('../src/index');
    expect(pathForNewNote('Protokoll 1.2')).toBe('Protokoll 1.2.md');
    expect(pathForNewNote('v2.0 Plan', 'Eingang')).toBe('Eingang/v2.0 Plan.md');
    expect(pathForNewNote('Skizze.canvas')).toBe('Skizze.canvas');
    expect(pathForNewNote('Tabelle.base')).toBe('Tabelle.base');
    expect(pathForNewNote('Bild.PNG')).toBe('Bild.PNG');
    expect(pathForNewNote('Notiz.md')).toBe('Notiz.md');
  });
});

describe('Q-40: tasks with any status character', () => {
  it('- [/] and - [-] are tasks (checked, character kept) in the reading view', () => {
    const html = renderMarkdown('- [/] halb\n- [-] abgebrochen\n- [ ] offen\n- [x] fertig\n- [link](x) kein Task');
    expect(html.match(/type="checkbox"/g)!.length).toBe(4);
    expect(html).toMatch(/<li class="task-list-item" data-task="\/" data-line="0"><input type="checkbox" checked disabled> halb<\/li>/);
    expect(html).toContain('data-task="-"');
    expect(textOf(html)).not.toContain('[/]');
  });
});

describe('Q-56: a link resolves in the linking note’s folder first (folders with capitals)', () => {
  it('[[Ziel]] from Ordner/Sub/A.md is Ordner/Sub/Ziel.md, not a shorter Ziel elsewhere', () => {
    const r = createLinkResolver(['Z/Ziel.md', 'Ordner/Sub/Ziel.md', 'Ordner/Sub/A.md', 'Ordner/Sub/Bilder/x.png']);
    expect(r('Ziel', 'Ordner/Sub/A.md')).toBe('Ordner/Sub/Ziel.md');
    expect(r('ziel', 'ORDNER/sub/A.md')).toBe('Ordner/Sub/Ziel.md');
    expect(r('Bilder/x.png', 'Ordner/Sub/A.md')).toBe('Ordner/Sub/Bilder/x.png');
    // Elsewhere the shortest path still wins.
    expect(r('Ziel', 'Anderswo/B.md')).toBe('Z/Ziel.md');
  });
});

describe('Q-61: a "#" in a link target is no tag', () => {
  const md = '[oben](#Abschnitt) [b](<Ziel neu.md#Teil>) <https://x.org/a#frag> (https://x.org/#frag2)\n\n[r]: #ref\n\nEcht: #projekt (#klammer)';
  it('index: only real tags', () => {
    expect(extractMetadata(md).tags).toEqual(['projekt', 'klammer']);
  });
  it('maskLinkTargets keeps offsets and the link text', () => {
    const masked = maskLinkTargets(md);
    expect(masked.length).toBe(md.length);
    expect(masked).toContain('[oben](          )');
    expect(masked).not.toContain('#Abschnitt');
    expect(masked).not.toContain('#frag');
    expect(masked).toContain('#projekt (#klammer)');
  });
  it('reading view renders no tag inside a link', () => {
    const html = render(md);
    expect(html.match(/class="tag"/g)!.length).toBe(2);
  });
});

describe('ids in embedded notes', () => {
  it('headings and block ids of an embed are prefixed once', () => {
    const html = render('![[Ordner/Ziel#Abschnitt]]\n\n## Eigen', { readNote: () => '## Abschnitt\n\nText ^b1\n' });
    expect(html).toContain('id="user-content-abschnitt"');
    expect(html).toContain('id="user-content-^b1"');
    expect(html).toContain('id="user-content-eigen"');
    expect(html).not.toContain('user-content-user-content');
  });
});

describe('Q-61 (review): titles, spaces and definition blocks', () => {
  it('link titles in "…", \'…\' and (…) and a target after spaces hold no tags', () => {
    const md = `[a](#sq 'Titel #t1') [b](#pt (Titel)) [c]( #sp ) [d](x.md "Titel #t2") [e](a_(b)#par) und #echt`;
    expect(extractMetadata(md).tags).toEqual(['echt']);
    const masked = maskLinkTargets(md);
    expect(masked.length).toBe(md.length);
    expect(masked).not.toMatch(/#(sq|pt|sp|t1|t2|par)/);
  });

  it('definition blocks: following lines and definitions right after a heading', () => {
    expect(extractMetadata('Text\n\n[a]: #refa\n[b]: #refb "T"\n\n## Teil\n[c]: #refc\n').tags).toEqual([]);
    // In a running paragraph it is text – and the tag counts, like in Obsidian.
    expect(extractMetadata('Text\n[r]: #echt\n').tags).toEqual(['echt']);
  });
});

describe('ids in embedded notes (review)', () => {
  it('id and name attributes from HTML in an embed are prefixed exactly once', () => {
    const html = render('![[Ordner/Ziel]]', { readNote: () => 'Text\n\n<a id="location" name="cookie">x</a>\n' });
    expect(html).toContain('id="user-content-location"');
    expect(html).toContain('name="user-content-cookie"');
    expect(html).not.toContain('user-content-user-content');
  });

  it('the internal depth option cannot be passed from outside (no HTML without the prefix)', () => {
    const html = renderMarkdown('## Titel\n\n<a id="location">x</a>', { depth: 1 } as never);
    expect(html).toContain('id="user-content-titel"');
    expect(html).toContain('id="user-content-location"');
  });
});
