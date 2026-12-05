import { describe, expect, it } from 'vitest';
import {
  createLinkResolver,
  extractMetadata,
  extractSection,
  fileLink,
  findSubpathLine,
  frontmatterBlock,
  markdownLinks,
  referenceDefinitions,
  renderMarkdown,
  rewriteFrontmatter,
  rewriteLinks,
  splitFrontmatter,
  updateFrontmatter,
  applyEdit,
  setProperty,
  vaultHref,
  atxHeading,
  buildToc,
  tocHeadings,
  textStats,
} from '../src/index';
import { bodyOffset } from '@vault/shared';

/* 2.18.2 Welle 4 (W4-L): links and Markdown – Q-132, Q-133, Q-138 … Q-142. */

function move(content: string, files: string[], moved: [string, string][], notePath: string, format: 'shortest' | 'relative' | 'absolute' = 'shortest') {
  const map = new Map(moved);
  const resolveOld = createLinkResolver(files);
  const allPaths = files.map((p) => map.get(p) ?? p);
  return rewriteLinks(content, { oldPath: notePath, newPath: map.get(notePath) ?? notePath, moved: map, resolveOld, allPaths, format });
}

describe('Q-132: new links to names a wikilink cannot carry', () => {
  const files = ['Quelle.md', 'C# Grundlagen.md', 'Foto [1].png', 'a^b.png', 'x|y.md', 'Sub/Ziel.md'];
  const link = (p: string, embed: boolean, linkFormat: 'shortest' | 'relative' | 'absolute' = 'shortest') =>
    fileLink(p, { fromPath: 'Quelle.md', allPaths: files, linkFormat, useWikilinks: true, embed });

  it('a Markdown link with an encoded target instead of [[C# Grundlagen]] (= heading "Grundlagen" of "C")', () => {
    const l = link('C# Grundlagen.md', false);
    expect(l).toBe('[C# Grundlagen](C%23%20Grundlagen.md)');
    // It points to the note again (index and resolver).
    const target = extractMetadata(l).mdLinks[0];
    expect(createLinkResolver(files)(target, 'Quelle.md')).toBe('C# Grundlagen.md');
  });

  it('dropped or pasted attachments: an embed that finds the file', () => {
    expect(link('Foto [1].png', true)).toBe('![](Foto%20%5B1%5D.png)');
    expect(link('a^b.png', true)).toBe('![](a%5Eb.png)');
    expect(link('x|y.md', false)).toBe('[x|y](x%7Cy.md)');
    expect(vaultHref('Foto%20%5B1%5D.png')).toEqual({ target: 'Foto [1].png', heading: undefined });
    // The reading view shows it as the image.
    const html = renderMarkdown(link('Foto [1].png', true), { path: 'Quelle.md', resolve: createLinkResolver(files), assetUrl: (p) => `/asset/${p}` });
    expect(html).toContain('src="/asset/Foto%20%5B1%5D.png"');
  });

  it('names without such characters keep wikilinks', () => {
    expect(link('Sub/Ziel.md', false)).toBe('[[Ziel]]');
    expect(link('Sub/Ziel.md', false, 'relative')).toBe('[[Sub/Ziel]]');
  });
});

describe('Q-133: relative wikilinks when the linking note moves', () => {
  it('[[../Ziel]] and [[./Bild.png]] are computed anew and stay relative', () => {
    const files = ['Sub/Quelle.md', 'Ziel.md', 'Sub/Bild.png'];
    expect(move('[[../Ziel]] ![[./Bild.png|300]]', files, [['Sub/Quelle.md', 'Other/Deep/Quelle.md']], 'Sub/Quelle.md')).toBe('[[../../Ziel]] ![[../../Sub/Bild.png|300]]');
    // Into the target's folder: "./" keeps it relative; heading and alias stay.
    expect(move('[[../Ziel#Teil|A]]', files, [['Sub/Quelle.md', 'Quelle.md']], 'Sub/Quelle.md')).toBe('[[./Ziel#Teil|A]]');
    // ".md" stays when it was written.
    expect(move('[[../Ziel.md]]', files, [['Sub/Quelle.md', 'A/B/Quelle.md']], 'Sub/Quelle.md')).toBe('[[../../Ziel.md]]');
  });

  it('a relative link to a moved target stays relative (also when the note did not move)', () => {
    const files = ['Sub/Quelle.md', 'Ziel.md'];
    expect(move('[[../Ziel]]', files, [['Ziel.md', 'Archiv/Ziel.md']], 'Sub/Quelle.md')).toBe('[[../Archiv/Ziel]]');
    // Both moved.
    expect(move('[[../Ziel]]', files, [['Ziel.md', 'Archiv/Ziel.md'], ['Sub/Quelle.md', 'Archiv/Quelle.md']], 'Sub/Quelle.md')).toBe('[[./Ziel]]');
  });

  it('shortest-path wikilinks stay as they are while they still find their file', () => {
    const files = ['Sub/Quelle.md', 'Ziel.md', 'Sub/Bild.png'];
    expect(move('[[Ziel]] ![[Bild.png]]', files, [['Sub/Quelle.md', 'Other/Quelle.md']], 'Sub/Quelle.md')).toBeNull();
    // Not unique: resolved in the note's folder before, from the new place it would be another file.
    const two = ['Sub/Quelle.md', 'Sub/Notiz.md', 'Other/Notiz.md'];
    expect(move('[[Notiz]]', two, [['Sub/Quelle.md', 'Other/Quelle.md']], 'Sub/Quelle.md')).toBe('[[Sub/Notiz]]');
  });

  it('the index resolves relative wikilinks from the note (backlinks)', () => {
    const resolve = createLinkResolver(['Sub/Deep/Quelle.md', 'Ziel.md']);
    const meta = extractMetadata('[[../../Ziel]]');
    expect(resolve(meta.links[0].target, 'Sub/Deep/Quelle.md')).toBe('Ziel.md');
  });
});

describe('Q-138: the Q-69 fallback in table cells', () => {
  const files = ['Notiz.md', 'Ziel.md', 'Bild.png'];
  const rename = (content: string, from: string, to: string) => move(content, files.includes(from) ? files : [...files, from], [[from, to]], 'Notiz.md');

  it('an image size in a table: the pipe stays escaped, the row stays whole', () => {
    const table = '| a | b |\n|---|---|\n| ![[Bild.png\\|300]] | x |';
    const out = rename(table, 'Bild.png', 'x#.png')!;
    expect(out).toBe('| a | b |\n|---|---|\n| ![x#.png\\|300](x%23.png) | x |');
    const html = renderMarkdown(out, { path: 'Notiz.md', resolve: createLinkResolver(['Notiz.md', 'Ziel.md', 'x#.png']), assetUrl: (p) => `/asset/${p}` });
    expect(html.match(/<td>/g)!.length).toBe(2);
    expect(html).toContain('width="300"');
  });

  it('heading with an escaped pipe: the backslash is no part of the heading', () => {
    expect(rename('| [[Ziel#Teil\\|Alias]] |', 'Ziel.md', 'C#.md')).toBe('| [Alias](C%23.md#Teil) |');
    // Still a wikilink: the backslash stays in front of the pipe.
    expect(rename('| [[Ziel#Teil\\|Alias]] |', 'Ziel.md', 'Neu.md')).toBe('| [[Neu#Teil\\|Alias]] |');
  });

  it('a name with "|" in a table row is escaped in the text', () => {
    expect(rename('| [[Ziel]] | x |', 'Ziel.md', 'x|y.md')).toBe('| [x\\|y](x%7Cy.md) | x |');
    // Outside a table it needs no escape.
    expect(rename('[[Ziel]]', 'Ziel.md', 'x|y.md')).toBe('[x|y](x%7Cy.md)');
  });
});

describe('Q-139: the scanner like remark', () => {
  it('link text over a line break (not over a blank line or into a new block)', () => {
    expect(markdownLinks('[Text\nmehr](Ziel.md)').map((l) => l.href)).toEqual(['Ziel.md']);
    expect(markdownLinks('> [Text\n> mehr](Ziel.md)').map((l) => l.href)).toEqual(['Ziel.md']);
    expect(markdownLinks('[Text\n\nmehr](Ziel.md)')).toEqual([]);
    expect(markdownLinks('# [Titel\nmehr](Ziel.md)')).toEqual([]);
    expect(markdownLinks('[a\n- b](Ziel.md)')).toEqual([]);
    expect(markdownLinks('[a\n> b](Ziel.md)')).toEqual([]);
    expect(extractMetadata('[Text\nmehr](Ziel.md)').mdLinks).toEqual(['Ziel.md']);
    expect(move('[Text\nmehr](Ziel.md)', ['Notiz.md', 'Ziel.md'], [['Ziel.md', 'Neu.md']], 'Notiz.md')).toBe('[Text\nmehr](Neu.md)');
  });

  it('an escaped quote in the title', () => {
    expect(markdownLinks('[x](Ziel.md "a\\"b")').map((l) => l.href)).toEqual(['Ziel.md']);
    expect(markdownLinks("[x](Ziel.md 'a\\'b')").map((l) => l.href)).toEqual(['Ziel.md']);
    expect(move('[x](Ziel.md "a\\"b")', ['Notiz.md', 'Ziel.md'], [['Ziel.md', 'Neu.md']], 'Notiz.md')).toBe('[x](Neu.md "a\\"b")');
  });

  it('stays linear on many line breaks inside link texts', () => {
    const text = '[a\n'.repeat(50_000) + '](Ziel.md)' + ' [x\ny'.repeat(50_000);
    const t0 = performance.now();
    expect(markdownLinks(text).length).toBe(1);
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});

describe('rewriting many links stays linear (found with Q-138; S-65)', () => {
  it('100 000 links on one line (also in a table row, to a name needing a Markdown link)', () => {
    for (const [pre, to] of [['', 'Neu.md'], ['| ', 'Z#.md']]) {
      const t0 = performance.now();
      const out = move(pre + '[[Ziel]] '.repeat(100_000), ['Notiz.md', 'Ziel.md'], [['Ziel.md', to]], 'Notiz.md')!;
      expect(performance.now() - t0).toBeLessThan(2000);
      expect(out.split(to === 'Neu.md' ? '[[Neu]]' : '[Z#](Z%23.md)').length).toBe(100_001);
    }
  });
});

describe('Q-140: reference links', () => {
  const files = ['Notiz.md', 'Ziel.md', 'Bild 1.png'];
  const resolve = createLinkResolver(files);

  it('render as internal links (no browser tab)', () => {
    for (const src of ['[x][r]\n\n[r]: Ziel.md', '[r]\n\n[r]: <Ziel.md> "Titel"', '[x][]\n\n[x]: Ziel.md#Teil']) {
      const html = renderMarkdown(src, { path: 'Notiz.md', resolve });
      expect(html).toContain('class="internal-link"');
      expect(html).toContain('data-href="Ziel.md"');
    }
    expect(renderMarkdown('![b][i]\n\n[i]: Bild%201.png', { path: 'Notiz.md', resolve, assetUrl: (p) => `/asset/${p}` })).toContain('src="/asset/Bild%201.png"');
    // External ones stay external.
    expect(renderMarkdown('[x][r]\n\n[r]: https://example.org', { path: 'Notiz.md', resolve })).toContain('href="https://example.org"');
  });

  it('definitions are links of the note (index) and are rewritten on a rename', () => {
    expect(extractMetadata('[x][r]\n\n[r]: Ziel.md "T"').mdLinks).toEqual(['Ziel.md']);
    expect(move('[x][r]\n\n[r]: Ziel.md "T"\n[s]: <Ziel.md#Teil>', files, [['Ziel.md', 'Neu Name.md']], 'Notiz.md')).toBe('[x][r]\n\n[r]: Neu%20Name.md "T"\n[s]: <Neu Name.md#Teil>');
    // In a running paragraph or as a footnote it is text.
    expect(referenceDefinitions('Text\n[r]: Ziel.md')).toEqual([]);
    expect(referenceDefinitions('[^1]: Ziel.md')).toEqual([]);
    expect(extractMetadata('```\n[r]: Ziel.md\n```').mdLinks).toEqual([]);
  });
});

describe('Q-141: empty frontmatter and line endings', () => {
  it('---\\n--- is a frontmatter block', () => {
    expect(frontmatterBlock('---\n---\nText')).toEqual({ from: 0, to: 8, yaml: '' });
    expect(frontmatterBlock('---\r\n---\r\nText')).toEqual({ from: 0, to: 10, yaml: '' });
    expect(splitFrontmatter('---\n---\nText').body).toBe('Text');
    expect(bodyOffset('---\n---\nText')).toBe(8);
    // Not the YAML up to a later "---".
    expect(frontmatterBlock('---\n---\nA\n---\nB')!.yaml).toBe('');
    expect(splitFrontmatter('---\n---\nA\n---\nB').body).toBe('A\n---\nB');
  });

  it('a property goes into the empty block, no second one', () => {
    const note = '---\n---\nText';
    expect(applyEdit(note, updateFrontmatter(note, (d) => setProperty(d, 'tags', 'a')))).toBe('---\ntags: a\n---\nText');
    expect(applyEdit(note, rewriteFrontmatter(note, (fm) => (fm.tags = 'a')))).toBe('---\ntags: a\n---\nText');
    expect(applyEdit('---\n---\nA\n---\nB', rewriteFrontmatter('---\n---\nA\n---\nB', (fm) => (fm.x = 1)))).toBe('---\nx: 1\n---\nA\n---\nB');
  });

  it('CRLF notes get their frontmatter with CRLF', () => {
    const note = '---\r\ntags: b\r\n---\r\nText\r\n';
    expect(applyEdit(note, updateFrontmatter(note, (d) => setProperty(d, 'neu', 1)))).toBe('---\r\ntags: b\r\nneu: 1\r\n---\r\nText\r\n');
    expect(applyEdit('Text\r\nmehr', updateFrontmatter('Text\r\nmehr', (d) => setProperty(d, 'a', 1)))).toBe('---\r\na: 1\r\n---\r\nText\r\nmehr');
    // rewriteFrontmatter imitates Obsidian's processFrontMatter, which writes LF lines there (fixture case 6).
  });
});

describe('Q-142: jumping to and embedding a section', () => {
  it('CRLF frontmatter is masked: a YAML comment is no heading', () => {
    const note = '---\r\n# Teil\r\ntags: a\r\n---\r\nText\r\n# Teil\r\nInhalt\r\n';
    expect(findSubpathLine(note, 'Teil')).toBe(5);
    expect(extractSection(note, 'Teil')).toBe('# Teil\r\nInhalt\r\n');
  });

  it('setext headings are found (=== level 1, --- right under a paragraph level 2)', () => {
    const note = 'Einleitung\n\nTitel\n===\nText\n\nUnter\n---\nMehr\n\n---\n\nEnde';
    expect(findSubpathLine(note, 'Titel')).toBe(2);
    expect(findSubpathLine(note, 'Unter')).toBe(6);
    expect(findSubpathLine(note, 'Titel#Unter')).toBe(6);
    // The section of "Unter" ends at the next heading of the same level or higher; a rule after a blank line is none.
    expect(extractSection(note, 'Unter')).toBe('Unter\n---\nMehr\n\n---\n\nEnde\n');
    expect(extractSection(note, 'Titel')).toBe('Titel\n===\nText\n\nUnter\n---\nMehr\n\n---\n\nEnde\n');
    // A list item or a rule after a blank line is no heading text.
    expect(findSubpathLine('- Punkt\n---\n', 'Punkt')).toBeNull();
    // Embedding renders the section.
    const html = renderMarkdown('![[Ziel#Unter]]', { path: 'Notiz.md', resolve: createLinkResolver(['Notiz.md', 'Ziel.md']), readNote: () => note });
    expect(html).toContain('Mehr');
    expect(html).not.toContain('embed-missing');
  });
});

/* Nachprüfung W4-L′: Q-148 (S-68) … Q-151. */

describe('Q-148 / S-68: headings without backtracking', () => {
  const spaces = ' '.repeat(50_000);
  it('50 000 spaces in a heading line stay fast (index, jump, embed, table of contents)', () => {
    // Warm up (first calls compile the code).
    for (const text of ['# a  b', '# a\n\n\nb']) extractMetadata(text), findSubpathLine(text, 'x'), extractSection(text, 'a'), tocHeadings(text);
    for (const text of ['# a' + spaces + 'b', '# a' + spaces + '#' + spaces + 'b', '#' + spaces + 'a', '## x' + spaces]) {
      const t0 = performance.now();
      extractMetadata(text);
      findSubpathLine(text, 'nix');
      extractSection(text, 'a');
      tocHeadings(text);
      // Generous under full load (the former pattern took 14 s for 3000 spaces).
      expect(performance.now() - t0).toBeLessThan(1000);
    }
    const t0 = performance.now();
    extractSection('# a\n' + 'x' + '\n'.repeat(50_000) + 'y', 'a');
    expect(performance.now() - t0).toBeLessThan(1000);
    // The paragraph around an embedded note, with long white space before the embed.
    const t1 = performance.now();
    renderMarkdown('a' + ' \t'.repeat(25_000) + 'b' + ' '.repeat(50_000) + '![[Ziel]]', { path: 'Notiz.md', resolve: createLinkResolver(['Notiz.md', 'Ziel.md']), readNote: () => 'Text' });
    expect(performance.now() - t1).toBeLessThan(1000);
  });

  it('reads headings like CommonMark: closing #s only after white space', () => {
    expect(atxHeading('## Titel ##')).toEqual({ level: 2, text: 'Titel' });
    expect(atxHeading('# C#')).toEqual({ level: 1, text: 'C#' });
    expect(atxHeading('#  Teil  #  \r')).toEqual({ level: 1, text: 'Teil' });
    expect(atxHeading('#Tag')).toBeNull();
    expect(atxHeading('####### sieben')).toBeNull();
    expect(atxHeading('#   ')).toBeNull();
    expect(extractMetadata('# a' + ' '.repeat(3000) + 'b').headings).toEqual([{ level: 1, text: 'a' + ' '.repeat(3000) + 'b', line: 0 }]);
  });
});

describe('Q-149: setext only under real paragraph lines', () => {
  it('a rule after a table, a list, a quote, HTML or a footnote is no heading', () => {
    const table = '## Zahlen\n| Monat | Betrag |\n|---|---|\n| Jan | 10 |\n---\nNotiz danach\n## Weiter';
    expect(extractSection(table, 'Zahlen')).toBe('## Zahlen\n| Monat | Betrag |\n|---|---|\n| Jan | 10 |\n---\nNotiz danach\n');
    expect(extractSection('## X\n- a\n  b\n---\nmehr', 'X')).toBe('## X\n- a\n  b\n---\nmehr\n');
    expect(extractSection('## X\n> a\nb\n---\nmehr', 'X')).toBe('## X\n> a\nb\n---\nmehr\n');
    expect(extractSection('## X\n<div>\nhtml\n</div>\n---\nmehr', 'X')).toBe('## X\n<div>\nhtml\n</div>\n---\nmehr\n');
    expect(extractSection('## X\n[^1]: Fuß\n---\nmehr', 'X')).toBe('## X\n[^1]: Fuß\n---\nmehr\n');
    expect(extractSection('## X\n$$\nx\n$$\n---\nmehr', 'X')).toBe('## X\n$$\nx\n$$\n---\nmehr\n');
    expect(extractSection('## X\nText\n- - -\nmehr', 'X')).toBe('## X\nText\n- - -\nmehr\n');
    // An ATX line in an HTML block does not end the block: no setext heading below it.
    expect(findSubpathLine('<div>\n# Titel\nWort\n---', 'Wort')).toBeNull();
    expect(findSubpathLine('<div>\n# Titel\nWort\n---', 'Titel')).toBe(1);
  });

  it('still a heading under a paragraph (also when the "table" does not match)', () => {
    expect(extractSection('## X\nText\n---\nmehr', 'X')).toBe('## X\n');
    expect(extractSection('## X\n|a|b|\n---\nmehr', 'X')).toBe('## X\n');
    expect(findSubpathLine('- a\n\nPara\n---\n', 'Para')).toBe(2);
  });
});

describe('Q-150: the resolver after a move is built once per operation', () => {
  it('1000 moved notes with 20 000 paths', () => {
    const paths = Array.from({ length: 20_000 }, (_, i) => `Ordner${i % 50}/Notiz ${i}.md`);
    const moved = new Map(paths.slice(0, 1000).map((p) => [p, 'Neu/' + p] as [string, string]));
    const allPaths = paths.map((p) => moved.get(p) ?? p);
    const resolveOld = createLinkResolver(paths);
    const t0 = performance.now();
    for (const [oldPath, newPath] of moved) rewriteLinks('[[Notiz 5000]] und [[Notiz 7]]', { oldPath, newPath, moved, resolveOld, allPaths, format: 'shortest' });
    expect(performance.now() - t0).toBeLessThan(3000);
  });
});

describe('Q-151: frontmatter, empty definitions, tables, footnotes', () => {
  const files = ['Notiz.md', 'Ziel.md'];
  const rename = (content: string, to = 'Neu.md') => move(content, files, [['Ziel.md', to]], 'Notiz.md');

  it('the frontmatter holds no Markdown links or definitions, its wikilinks stay links, a fence in it masks nothing', () => {
    expect(rename('---\ntitle: x\n---\n[r]: Ziel.md')).toBe('---\ntitle: x\n---\n[r]: Neu.md');
    expect(extractMetadata('---\ntitle: x\n---\n[r]: Ziel.md').mdLinks).toEqual(['Ziel.md']);
    expect(rename('---\nalias: [a\n---\nb](Ziel.md)')).toBeNull();
    expect(rename('---\nx: "```"\n---\n[[Ziel]] [a](Ziel.md)')).toBe('---\nx: "```"\n---\n[[Neu]] [a](Neu.md)');
    expect(rename('---\nrel: "[[Ziel]]"\n---\nText')).toBe('---\nrel: "[[Neu]]"\n---\nText');
  });

  it('[r]: <> is no link (it would point to the note itself)', () => {
    expect(referenceDefinitions('[r]: <>')).toEqual([]);
    expect(move('[r]: <>', files, [['Notiz.md', 'Andere.md']], 'Notiz.md')).toBeNull();
  });

  it('table rows without a leading "|" and behind ">"', () => {
    expect(rename('a | b\n--|--\n[[Ziel]] | x', 'x|y.md')).toBe('a | b\n--|--\n[x\\|y](x%7Cy.md) | x');
    expect(rename('[[Ziel]] | b\n--|--', 'x|y.md')).toBe('[x\\|y](x%7Cy.md) | b\n--|--');
    expect(rename('> | [[Ziel]] | x |', 'x|y.md')).toBe('> | [x\\|y](x%7Cy.md) | x |');
    // After the blank line the table is over.
    expect(rename('a | b\n--|--\n\n[[Ziel]] | x', 'x|y.md')).toBe('a | b\n--|--\n\n[x|y](x%7Cy.md) | x');
  });

  it('footnotes are no definitions: tags in them count', () => {
    expect(extractMetadata('[^1]: siehe #wichtig').tags).toEqual(['wichtig']);
    expect(extractMetadata('[r]: #abschnitt').tags).toEqual([]);
  });

  it('empty frontmatter in the table of contents and the word count (Q-141)', () => {
    // Not up to a later rule.
    expect(tocHeadings('---\n---\n# Titel\n---\n# Zwei')).toEqual([{ level: 1, text: 'Titel' }, { level: 1, text: 'Zwei' }]);
    expect(textStats('---\n---\neins zwei\n---\ndrei').words).toBe(3);
  });
});

describe('Q-158: table of contents with long white space in a heading', () => {
  it('anchors like "Link zur Überschrift kopieren": runs of white space as one space, link characters as spaces', () => {
    const toc = { linkStyle: 'wikilink', listStyle: 'bullet', minLevel: 1, maxLevel: 6, indent: '2', title: '' } as const;
    expect(buildToc('# a' + ' '.repeat(50_000) + 'b\n## C#  Teil\n## x|y', toc)).toEqual(['- [[#a b]]', '  - [[#C Teil]]', '  - [[#x y]]']);
    expect(buildToc('# a \t b', { ...toc, linkStyle: 'markdown' })).toEqual(['- [a b](#a%20b)']);
  });
});
