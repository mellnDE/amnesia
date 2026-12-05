import { describe, expect, it } from 'vitest';
import { createLinkResolver, extractMetadata, obsidianUriTarget, renderMarkdown, splitVaultTarget } from '../src/index.js';

const files = ['Home.md', 'Projects/Alpha.md', 'Archive/Alpha.md', 'Projects/Sub/Beta.md', 'assets/pic.png'];
const resolve = createLinkResolver(files);

describe('link resolution', () => {
  it('resolves like Obsidian', () => {
    expect(resolve('Home')).toBe('Home.md');
    expect(resolve('home.md')).toBe('Home.md');
    expect(resolve('Beta')).toBe('Projects/Sub/Beta.md');
    expect(resolve('Sub/Beta')).toBe('Projects/Sub/Beta.md');
    expect(resolve('Archive/Alpha')).toBe('Archive/Alpha.md');
    expect(resolve('Alpha', 'Archive/Index.md')).toBe('Archive/Alpha.md');
    expect(resolve('pic.png')).toBe('assets/pic.png');
    expect(resolve('Missing')).toBeNull();
  });
});

describe('extractMetadata', () => {
  const src = [
    '---',
    'tags: [meta, "area/work"]',
    'aliases: Startseite',
    '---',
    '# Title #notatag',
    'Link to [[Alpha]] and [[Projects/Sub/Beta#Intro|beta]] and ![[pic.png]].',
    'Tags: #todo #2024 #project/x',
    '`[[NotALink]] #nottag`',
    '```',
    '[[AlsoNot]] #nope',
    '```',
    '[md](Other%20Note.md) [ext](https://x.y)',
    '## Second',
  ].join('\n');
  const meta = extractMetadata(src);

  it('finds links outside code', () => {
    expect(meta.links.map((l) => l.target)).toEqual(['Alpha', 'Projects/Sub/Beta', 'pic.png']);
    expect(meta.links[1]).toMatchObject({ heading: 'Intro', alias: 'beta', embed: false });
    expect(meta.links[2].embed).toBe(true);
    expect(meta.mdLinks).toEqual(['Other Note.md']);
  });
  it('collects tags from frontmatter and body', () => {
    expect(meta.tags.sort()).toEqual(['area/work', 'meta', 'notatag', 'project/x', 'todo'].sort());
  });
  it('collects headings and aliases', () => {
    expect(meta.headings.map((h) => [h.level, h.text])).toEqual([
      [1, 'Title #notatag'],
      [2, 'Second'],
    ]);
    expect(meta.aliases).toEqual(['Startseite']);
  });
});

describe('renderMarkdown', () => {
  it('shows a link into another vault as the note or vault name', () => {
    const isVaultLink = (t: string) => splitVaultTarget(t, ['Gaming']) !== null;
    const html = renderMarkdown('[[Gaming:]] [[Gaming:Listen/Meine Spiele]] [[Gaming:Listen/Meine Spiele.md]] [[Gaming:Top#Liste]] [[Gaming:Top|Hier]]', { isVaultLink });
    const labels = [...html.matchAll(/<a[^>]*>([^<]*)<\/a>/g)].map((m) => m[1]);
    expect(labels).toEqual(['Gaming', 'Meine Spiele', 'Meine Spiele', 'Top > Liste', 'Hier']);
    expect(html).toContain('data-href="Gaming:Listen/Meine Spiele"');
  });

  it('renders wikilinks, dangling links, tags and highlights', () => {
    const html = renderMarkdown('See [[Alpha]] and [[Nope]] ==hi== #tag', { resolve, path: 'Home.md' });
    expect(html).toContain('class="internal-link" data-href="Archive/Alpha.md"');
    expect(html).toContain('class="internal-link is-unresolved" data-href="Nope"');
    expect(html).toContain('<mark>hi</mark>');
    expect(html).toContain('class="tag"');
  });
  it('renders coloured highlights (Obsidian 1.14) without the emoji', () => {
    const html = renderMarkdown('==🔴Wichtig== und ==🔵Referenz== und ==normal== und ==🟣**fett**==', { path: 'Home.md' });
    expect(html).toContain('<mark class="hl-red">Wichtig</mark>');
    expect(html).toContain('<mark class="hl-blue">Referenz</mark>');
    expect(html).toContain('<mark>normal</mark>');
    expect(html).not.toContain('🔴');
    // Unknown emoji stay part of the text (default colour).
    expect(renderMarkdown('==⚫x==', { path: 'Home.md' })).toContain('<mark>⚫x</mark>');
  });
  it('embeds images and notes', () => {
    const html = renderMarkdown('![[pic.png]]\n\n![[Home]]', {
      resolve,
      path: 'Projects/Alpha.md',
      assetUrl: (p) => `/raw/${p}`,
      readNote: () => '# Embedded **bold**',
    });
    expect(html).toContain('<img src="/raw/assets/pic.png"');
    expect(html).toContain('class="embed-note"');
    expect(html).toContain('<strong>bold</strong>');
  });
  it('limits recursive embeds', () => {
    const html = renderMarkdown('![[Home]]', { resolve, path: 'Other.md', readNote: () => '![[Home]]' });
    expect(html.match(/embed-note/g)!.length).toBeLessThanOrEqual(3);
  });
  it('renders callouts', () => {
    const html = renderMarkdown('> [!warning] Achtung\n> Inhalt hier');
    expect(html).toContain('data-callout="warning"');
    expect(html).toContain('class="callout-title">Achtung');
    expect(html).toContain('Inhalt hier');
  });
  it('renders gfm and strips frontmatter', () => {
    const html = renderMarkdown('---\na: 1\n---\n- [x] done\n\n| a | b |\n|---|---|\n| 1 | 2 |');
    expect(html).not.toContain('a: 1');
    expect(html).toContain('type="checkbox"');
    expect(html).toMatch(/<table[ >]/);
  });
  it('sanitizes dangerous html', () => {
    const html = renderMarkdown('<img src=x onerror="alert(1)"><script>alert(2)</script><a href="javascript:alert(3)">x</a>\n\n[y](javascript:alert(4))');
    expect(html).not.toMatch(/onerror|<script|javascript:/i);
  });
  it('does not treat code as links', () => {
    const html = renderMarkdown('`[[Alpha]]`\n\n```js\nconst a = "[[Alpha]]";\n```', { resolve });
    expect(html).not.toContain('internal-link');
    expect(html).toContain('hljs');
  });
});

describe('links into other vaults (2.10)', () => {
  it('splits a vault prefix only when it names a vault', () => {
    const names = ['Arbeit', 'Privat Notizen'];
    expect(splitVaultTarget('Arbeit:Projekte/Plan', names)).toEqual({ vault: 'Arbeit', path: 'Projekte/Plan' });
    expect(splitVaultTarget('privat notizen:', names)).toEqual({ vault: 'Privat Notizen', path: '' });
    expect(splitVaultTarget('Fremd:Notiz', names)).toBeNull();
    expect(splitVaultTarget('Notiz', names)).toBeNull();
  });

  it('reads Obsidian URIs as vault links', () => {
    expect(obsidianUriTarget('obsidian://open?vault=Arbeit&file=Projekte%2FPlan')).toBe('Arbeit:Projekte/Plan');
    expect(obsidianUriTarget('obsidian://open?vault=Arbeit')).toBe('Arbeit:');
    expect(obsidianUriTarget('https://example.com')).toBeNull();
    const meta = extractMetadata('Siehe [Plan](obsidian://open?vault=Arbeit&file=Plan) und [[Arbeit:Ziele]] und [x](https://a.b)');
    expect(meta.mdLinks).toEqual(['Arbeit:Plan']);
    expect(meta.links.map((l) => l.target)).toEqual(['Arbeit:Ziele']);
  });
});
