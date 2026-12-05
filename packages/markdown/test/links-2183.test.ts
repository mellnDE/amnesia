import { describe, expect, it } from 'vitest';
import { parseDocument } from 'yaml';
import {
  buildToc,
  createLinkResolver,
  extractMetadata,
  extractSection,
  fileLink,
  findSubpathLine,
  headingKey,
  markdownLinks,
  mayClash,
  markdownHref,
  markdownLinkTo,
  parseImageSize,
  renderMarkdown,
  rewriteLinks,
  slugifyHeading,
  splitFrontmatter,
  type LinkFormat,
} from '../src/index';

/**
 * 2.18.3 W5-L: Obsidian compatibility of links (Q-171…Q-179). Expected texts are what Obsidian 1.14.4 wrote in the
 * same scenarios (Sucher L, scratchpad sucher4-L/out/s*.json) where our format allows it.
 */

/** Renames `from` → `to` (a file or a folder) and rewrites every note like the server does; returns the vault after. */
function rename(files: Record<string, string>, from: string, to: string, format: LinkFormat = 'shortest'): Record<string, string> {
  const before = Object.keys(files);
  const moved = new Map(before.filter((p) => p === from || p.startsWith(from + '/')).map((p) => [p, to + p.slice(from.length)]));
  const allPaths = before.map((p) => moved.get(p) ?? p);
  const resolveOld = createLinkResolver(before);
  const out: Record<string, string> = {};
  for (const oldPath of before) {
    const newPath = moved.get(oldPath) ?? oldPath;
    const content = files[oldPath];
    out[newPath] = oldPath.endsWith('.md') ? (rewriteLinks(content, { oldPath, newPath, moved, resolveOld, allPaths, format }) ?? content) : content;
  }
  return out;
}

const yamlOf = (note: string) => splitFrontmatter(note).raw ?? '';
const validYaml = (note: string) => {
  expect(parseDocument(yamlOf(note)).errors).toEqual([]);
  return splitFrontmatter(note).frontmatter;
};

describe("Q-171: renaming keeps the frontmatter of linking notes valid YAML", () => {
  it("a \"'\" in the new name: doubled in '…', as is in \"…\" (s8)", () => {
    const q = "---\nsingle: '[[Ziel]]'\ndouble: \"[[Ziel]]\"\nplain: \"x\"\nliste:\n  - '[[Ziel|Alias]]'\ntags: [a]\n---\nbody [[Ziel]]\n";
    const out = rename({ 'Ziel.md': 'z\n', 'Q.md': q }, 'Ziel.md', "Rock'n'Roll.md")['Q.md'];
    expect(out).toBe("---\nsingle: '[[Rock''n''Roll]]'\ndouble: \"[[Rock'n'Roll]]\"\nplain: \"x\"\nliste:\n  - '[[Rock''n''Roll|Alias]]'\ntags: [a]\n---\nbody [[Rock'n'Roll]]\n");
    // The values Obsidian has after its rename (it writes "[[Rock'n'Roll]]" for both).
    expect(validYaml(out)).toEqual({ single: "[[Rock'n'Roll]]", double: "[[Rock'n'Roll]]", plain: 'x', liste: ["[[Rock'n'Roll|Alias]]"], tags: ['a'] });
    const meta = extractMetadata(out);
    expect(meta.tags).toEqual(['a']);
    // Four links like in Obsidian's cache: three properties and the body.
    expect(meta.links.map((l) => l.target)).toEqual(["Rock'n'Roll", "Rock'n'Roll", "Rock'n'Roll", "Rock'n'Roll"]);
  });

  it('a name a wikilink cannot carry: the Markdown link in "…" has no YAML-invalid backslash escapes', () => {
    const q = "---\nrel: \"[[FZ]]\"\nunq: \"[[FZ|Alias]]\"\nsingle: '[[FZ]]'\nliste:\n  - \"[[FZ#Teil]]\"\ntags: [a]\n---\nbody [[FZ]]\n";
    const out = rename({ 'FZ.md': '# Teil\n', 'Q.md': q }, 'FZ.md', 'FZ [1].md')['Q.md'];
    const fm = validYaml(out);
    expect(fm).toEqual({
      rel: '[FZ \\[1\\]](FZ%20%5B1%5D.md)',
      unq: '[Alias](FZ%20%5B1%5D.md)',
      single: '[FZ \\[1\\]](FZ%20%5B1%5D.md)',
      liste: ['[FZ \\[1\\] > Teil](FZ%20%5B1%5D.md#Teil)'],
      tags: ['a'],
    });
    expect(out).toContain('rel: "[FZ \\\\[1\\\\]](FZ%20%5B1%5D.md)"');
    expect(out.endsWith('---\nbody [FZ \\[1\\]](FZ%20%5B1%5D.md)\n')).toBe(true);
    // Each property is a whole Markdown link: a link for Obsidian (sucher4-L res3) and for the index (Q-176).
    expect(extractMetadata(out).mdLinks).toEqual(['FZ [1].md', 'FZ [1].md', 'FZ [1].md', 'FZ [1].md', 'FZ [1].md']);
    expect(extractMetadata(out).tags).toEqual(['a']);
  });

  it('plain, escaped and block values stay valid; an invalid frontmatter is left alone', () => {
    const q = '---\nplain: siehe [[Ziel]] hier\nesc: "a \\"b\\" \\\\ [[Ziel]]"\nblock: |\n  Zeile [[Ziel]]\n  zwei\nflow: ["[[Ziel]]", b]\nkey: wert # [[Ziel]] im Kommentar\n---\n';
    const out = rename({ 'Ziel.md': '', 'Q.md': q }, 'Ziel.md', "Rock'n'Roll: 2 #x.md")['Q.md'];
    const fm = validYaml(out);
    const link = '[Rock\'n\'Roll: 2 #x](Rock\'n\'Roll:%202%20%23x.md)';
    expect(fm).toEqual({ plain: `siehe ${link} hier`, esc: `a "b" \\ ${link}`, block: `Zeile ${link}\nzwei\n`, flow: [link, 'b'], key: 'wert' });
    // A YAML comment holds no link.
    expect(out).toContain('key: wert # [[Ziel]] im Kommentar');

    const broken = '---\na: "[[Ziel]]"\nb: [\n---\n[[Ziel]]\n';
    expect(rename({ 'Ziel.md': '', 'Q.md': broken }, 'Ziel.md', "Rock'n'Roll.md")['Q.md']).toBe("---\na: \"[[Ziel]]\"\nb: [\n---\n[[Rock'n'Roll]]\n");
  });

  it('CRLF frontmatter', () => {
    const q = "---\r\nsingle: '[[Ziel]]'\r\ntags: [a]\r\n---\r\nx\r\n";
    const out = rename({ 'Ziel.md': '', 'Q.md': q }, 'Ziel.md', "Rock'n'Roll.md")['Q.md'];
    expect(out).toBe("---\r\nsingle: '[[Rock''n''Roll]]'\r\ntags: [a]\r\n---\r\nx\r\n");
    expect(validYaml(out)).toEqual({ single: "[[Rock'n'Roll]]", tags: ['a'] });
  });
});

describe('Q-172: Markdown link targets encoded like Obsidian (& + , ; = @ $ stay)', () => {
  it('markdownHref', () => {
    expect(markdownHref('Ziel neu & mehr.md', 'Notizen/CRLF.md', 'relative')).toBe('../Ziel%20neu%20&%20mehr.md');
    expect(markdownHref('Smith, John.md', 'C/Quelle.md', 'relative')).toBe('../Smith,%20John.md');
    expect(markdownHref('a=b;c@d$e+f.md', 'Q.md', 'relative')).toBe('a=b;c@d$e+f.md');
    expect(markdownHref('50% (1) [x] #y ^z|`.md', 'Q.md', 'absolute')).toBe('50%25%20%281%29%20%5Bx%5D%20%23y%20%5Ez%7C%60.md');
    // Obsidian decodes a target like decodeURI: every target we write finds its file that way.
    for (const name of ['Ziel neu & mehr.md', 'Smith, John.md', 'a=b;c@d$e+f.md', 'C++ Tipps.md', '50% Rabatt.pdf', 'Über (1).md']) expect(decodeURI(markdownHref(name, 'Q.md', 'relative'))).toBe(name);
  });

  it('renaming writes Obsidian-readable targets, headings too (s1)', () => {
    const files = { 'Ziel.md': '## Teil A\n', 'Notizen/CRLF.md': 'a [[Ziel]]\r\n[m](../Ziel.md) [h](../Ziel.md#Teil%20A)\r\n' };
    expect(rename(files, 'Ziel.md', 'Ziel neu & mehr.md')['Notizen/CRLF.md']).toBe('a [[Ziel neu & mehr]]\r\n[m](../Ziel%20neu%20&%20mehr.md) [h](../Ziel%20neu%20&%20mehr.md#Teil%20A)\r\n');
    expect(markdownLinkTo('Q&A #1.md', 'X.md', 'shortest', false, 'Fragen & Antworten')).toBe('[Q&A #1 > Fragen & Antworten](Q&A%20%231.md#Fragen%20&%20Antworten)');
  });

  it('moving a note leaves working links to files that stayed as they are (s2)', () => {
    const quelle = '[s](../Smith,%20John.md) [q](../Q&A.md) [qh](../Q&A.md#Fragen%20&%20Antworten) [u](../Caf%C3%A9.md)\n';
    const files = { 'Smith, John.md': 'x\n', 'Q&A.md': '## Fragen & Antworten\n', 'Café.md': '', 'A/Quelle.md': quelle };
    // Obsidian keeps them byte for byte; we wrote `%2C` and `%26` (dead in Obsidian).
    expect(rename(files, 'A/Quelle.md', 'C/Quelle.md', 'relative')['C/Quelle.md']).toBe(quelle);
    expect(rename(files, 'A/Quelle.md', 'C/D/Quelle.md', 'relative')['C/D/Quelle.md']).toBe('[s](../../Smith,%20John.md) [q](../../Q&A.md) [qh](../../Q&A.md#Fragen%20&%20Antworten) [u](../../Café.md)\n');
  });
});

describe('Q-173: a rename onto a name another file has expands short links to that file', () => {
  it('notes and images like Obsidian (s9)', () => {
    let v: Record<string, string> = {
      'A/Projekt.md': 'a\n',
      'X/Eins.md': '1\n',
      'X/Q.md': '[[Projekt]] [[Eins]]\n',
      'Root.md': '[[Projekt]] [[Projekt#Teil|P]]\n',
      'Bilder/logo.png': '',
      'X/Bild-Q.md': '![[logo.png]] ![[logo.png|200]] [b](logo.png)\n',
      'X/alt.png': '',
      'X/Neu/Sub.md': '[[Projekt]]\n',
    };
    v = rename(v, 'X/Eins.md', 'X/Projekt.md');
    v = rename(v, 'X/alt.png', 'X/logo.png');
    expect(v['Root.md']).toBe('[[A/Projekt]] [[A/Projekt#Teil|P]]\n');
    expect(v['X/Neu/Sub.md']).toBe('[[A/Projekt]]\n');
    expect(v['X/Q.md']).toBe('[[A/Projekt]] [[X/Projekt]]\n');
    expect(v['X/Bild-Q.md']).toBe('![[Bilder/logo.png]] ![[Bilder/logo.png|200]] [b](../Bilder/logo.png)\n');
    // Each link still finds the file it found before.
    const resolve = createLinkResolver(Object.keys(v));
    expect(resolve('A/Projekt', 'Root.md')).toBe('A/Projekt.md');
    expect(resolve('Bilder/logo.png', 'X/Bild-Q.md')).toBe('Bilder/logo.png');
  });

  it('a rename without a new name clash changes nothing else', () => {
    const v = rename({ 'A/Projekt.md': '', 'X/Eins.md': '', 'Root.md': '[[Projekt]] [[Eins]]\n' }, 'X/Eins.md', 'X/Zwei.md');
    expect(v['Root.md']).toBe('[[Projekt]] [[Zwei]]\n');
  });
});

describe('Q-175: links in %% comments count and are rewritten (like Obsidian)', () => {
  it('rewritten (s1, s5)', () => {
    const v = rename({ 'Ziel.md': '', 'Q.md': '`[[Ziel]]` %%[[Ziel]]%% %%[k](Ziel.md)%%\n%%\n[[Ziel]]\n%%\n```\n[[Ziel]]\n```\n' }, 'Ziel.md', 'Neu Ziel.md');
    expect(v['Q.md']).toBe('`[[Ziel]]` %%[[Neu Ziel]]%% %%[k](Neu%20Ziel.md)%%\n%%\n[[Neu Ziel]]\n%%\n```\n[[Ziel]]\n```\n');
  });

  it('counted in the index; tags in comments still not', () => {
    const meta = extractMetadata('%%[[Ziel]]%% %%[k](Ziel.md)%% %% #kein %% `[[Code]]`\n');
    expect(meta.links.map((l) => l.target)).toEqual(['Ziel']);
    expect(meta.mdLinks).toEqual(['Ziel.md']);
    expect(meta.tags).toEqual([]);
    expect(meta.refs.map((r) => r.link)).toEqual(['Ziel', 'Ziel.md']);
  });
});

describe('Q-176: a Markdown link as the whole property value', () => {
  it('is rewritten and counted; inside other text too, like wikilinks there (s3, res3, Q-202)', () => {
    const q = '---\nmd: "[m](Ordner/Ziel.md)"\nr3: "text [y](Ordner/Ziel.md) mehr"\nang: "[a](<Ordner/Ziel.md>)"\n---\nb\n';
    expect(extractMetadata(q).mdLinks).toEqual(['Ordner/Ziel.md', 'Ordner/Ziel.md', 'Ordner/Ziel.md']);
    const out = rename({ 'Ordner/Ziel.md': '', 'Q.md': q }, 'Ordner/Ziel.md', 'Ordner2/Ziel Neu.md')['Q.md'];
    expect(out).toBe('---\nmd: "[m](Ordner2/Ziel%20Neu.md)"\nr3: "text [y](Ordner2/Ziel%20Neu.md) mehr"\nang: "[a](<Ordner2/Ziel Neu.md>)"\n---\nb\n');
    expect(validYaml(out).md).toBe('[m](Ordner2/Ziel%20Neu.md)');
  });
});

describe('Q-177: headings compare like Obsidian (punctuation as space, case and runs of spaces ignored)', () => {
  const prog = '# Prog\n## Teil 12\n## Teil 1.2\n## x y\n## x-y\n## Version 10\n## Version 1.0\n## **Fett** Titel\n## C#\n';

  it('findSubpathLine and extractSection', () => {
    expect(findSubpathLine(prog, 'Teil 1.2')).toBe(2);
    expect(findSubpathLine(prog, 'Teil 12')).toBe(1);
    expect(findSubpathLine(prog, 'x-y')).toBe(4);
    expect(findSubpathLine(prog, 'x y')).toBe(3);
    expect(findSubpathLine(prog, 'Version 1.0')).toBe(6);
    expect(findSubpathLine(prog, 'Version 10')).toBe(5);
    // Still tolerant where Obsidian is.
    expect(findSubpathLine(prog, 'teil   1.2')).toBe(2);
    expect(findSubpathLine(prog, 'Fett Titel')).toBe(7);
    expect(findSubpathLine(prog, '**Fett** Titel')).toBe(7);
    expect(findSubpathLine(prog, 'C')).toBe(8);
    expect(findSubpathLine(prog, 'gibtsnicht')).toBeNull();
    expect(extractSection(prog, 'Teil 1.2')).toBe('## Teil 1.2\n');
  });

  it('nested parts on deeper levels, in order', () => {
    const text = '# A\n## B\n# C\n## B\n### D\n';
    expect(findSubpathLine(text, 'A#B')).toBe(1);
    expect(findSubpathLine(text, 'C#B')).toBe(3);
    expect(findSubpathLine(text, 'C#B#D')).toBe(4);
    // No match by Obsidian's rule (C is no deeper level than B): the former comparison is the fallback (K6).
    expect(findSubpathLine(text, 'B#C')).toBe(2);
    expect(findSubpathLine(text, 'B#X')).toBeNull();
  });

  it('heading ids of the reading view differ by number', () => {
    expect(headingKey('**Teil** 1.2')).toBe('teil 1 2');
    expect(slugifyHeading('Teil 1.2')).not.toBe(slugifyHeading('Teil 12'));
    expect(slugifyHeading('Version 1.0')).not.toBe(slugifyHeading('Version 10'));
    const html = renderMarkdown('## Teil 12\n\n## Teil 1.2\n');
    expect(html).toContain('id="user-content-teil-12"');
    expect(html).toContain('id="user-content-teil-1-2"');
  });
});

describe('Q-178: Markdown-style table of contents', () => {
  it('a "#" in a heading becomes a space, like the wikilink style (Obsidian finds "#C%23…" not)', () => {
    const text = '## C# Grundlagen\n## Fragen & Antworten\n## 50% [Rabatt] | Ende\n';
    const toc = buildToc(text, { linkStyle: 'markdown', listStyle: 'bullet', minLevel: 1, maxLevel: 6, indent: '2', title: '' });
    expect(toc).toEqual(['- [C# Grundlagen](#C%20Grundlagen)', '- [Fragen & Antworten](#Fragen%20&%20Antworten)', '- [50% Rabatt | Ende](#50%25%20Rabatt%20Ende)']);
    // Each fragment finds its heading.
    expect(toc.map((e) => findSubpathLine(text, decodeURI(/\(#(.*)\)$/.exec(e)![1])))).toEqual([0, 1, 2]);
  });
});

describe('Q-179: a Markdown image whose alt text is only a size', () => {
  it('scales like in Obsidian', () => {
    expect(parseImageSize('300', true)).toEqual({ alt: null, width: 300, height: null });
    expect(parseImageSize('300x100', true)).toEqual({ alt: null, width: 300, height: 100 });
    expect(parseImageSize('Alt 300', true)).toBeNull();
    expect(renderMarkdown('![300](https://example.com/x.png)')).toMatch(/<img[^>]*width="300"/);
    const html = renderMarkdown('![300x100](https://example.com/x.png)');
    expect(html).toMatch(/width="300"/);
    expect(html).toMatch(/height="100"/);
    // The file name is the alt text (Obsidian), with a pipe the alt text stays as written.
    expect(html).toMatch(/alt="x"/);
    expect(renderMarkdown('![|300](https://example.com/x.png)')).toMatch(/alt=""/);
  });
});

describe('Q-177: heading ids match links written with formatting', () => {
  it('the id of the rendered heading is the slug of the source text', () => {
    for (const h of ['_x_ Titel', '**Fett** 1.2', 'my_var', '`code` == mark ==']) {
      const id = /id="user-content-([^"]*)"/.exec(renderMarkdown(`## ${h}\n`))![1];
      expect(id, h).toBe(slugifyHeading(h));
    }
  });
});

describe('Nachprüfung W5-L (K1–K6, Q-178, Q-179)', () => {
  it("K1: a multi-line '…' value with a blank line is written as \"…\"; the other changes stay", () => {
    const q = "---\nrel: \"[[Ziel]]\"\nnotiz: 'Absatz eins [[Ziel]]\n\n  Absatz zwei'\n---\nText [[Ziel]]\n";
    const out = rename({ 'Ziel.md': '', 'Q.md': q }, 'Ziel.md', 'Neu.md')['Q.md'];
    expect(validYaml(out)).toEqual({ rel: '[[Neu]]', notiz: 'Absatz eins [[Neu]]\nAbsatz zwei' });
    expect(out.endsWith('---\nText [[Neu]]\n')).toBe(true);
  });

  it('K2: a Markdown link as a block value follows like it counts', () => {
    const q = '---\nmd: |\n  [m](Ziel.md)\nw: >\n  [[Ziel]]\n---\n';
    expect(extractMetadata(q).mdLinks).toEqual(['Ziel.md']);
    const out = rename({ 'Ziel.md': '', 'Q.md': q }, 'Ziel.md', 'Ziel neu.md')['Q.md'];
    expect(out).toBe('---\nmd: |\n  [m](Ziel%20neu.md)\nw: >\n  [[Ziel neu]]\n---\n');
    expect(extractMetadata(out).mdLinks).toEqual(['Ziel neu.md']);
  });

  it('K3: a name that reads like a URL scheme gets "./" or "/" in front', () => {
    expect(markdownHref('Todo:Heute.md', 'Q.md', 'relative')).toBe('./Todo:Heute.md');
    expect(markdownHref('Todo:Heute.md', 'A/Q.md', 'absolute')).toBe('/Todo:Heute.md');
    expect(markdownHref('A/Todo:Heute.md', 'Q.md', 'absolute')).toBe('A/Todo:Heute.md');
    expect(markdownHref('Todo:Heute.md', 'B/Q.md', 'relative')).toBe('../Todo:Heute.md');
    const out = rename({ 'Ziel.md': '', 'Q.md': '[x](Ziel.md)\n' }, 'Ziel.md', 'Todo:Heute.md')['Q.md'];
    expect(out).toBe('[x](./Todo:Heute.md)\n');
    // A backlink in the index, resolved relative like Obsidian (decodeURI).
    const md = extractMetadata(out).mdLinks;
    expect(md).toEqual(['./Todo:Heute.md']);
    expect(createLinkResolver(['Q.md', 'Todo:Heute.md'])(decodeURI(md[0]), 'Q.md')).toBe('Todo:Heute.md');
    const o = { fromPath: 'Q.md', allPaths: ['Q.md', 'A/Todo:Heute.md'], useWikilinks: false, embed: false };
    expect(fileLink('A/Todo:Heute.md', { ...o, linkFormat: 'shortest' })).toBe('[Todo:Heute](/A/Todo:Heute.md)');
    expect(fileLink('A/Todo:Heute.md', { ...o, linkFormat: 'relative', fromPath: 'A/Q.md' })).toBe('[Todo:Heute](./Todo:Heute.md)');
  });

  it('K4: a new file of the same name in the vault root – the link to the neighbour gets "./"; case alone is no change', () => {
    const files = { 'A/Ziel.md': '', 'A/Q.md': '[x](Ziel.md) [[Ziel]] [[Ziel|al]]\n', 'X/Eins.md': '' };
    const v = rename(files, 'X/Eins.md', 'Ziel.md', 'relative');
    expect(v['A/Q.md']).toBe('[x](./Ziel.md) [[./Ziel]] [[./Ziel|al]]\n');
    const resolve = createLinkResolver(Object.keys(v));
    expect(resolve('./Ziel', 'A/Q.md')).toBe('A/Ziel.md');
    expect(resolve('./Ziel.md', 'A/Q.md')).toBe('A/Ziel.md');
    const w = rename({ 'A/projekt.md': '', 'A/Q.md': '[[Projekt|al]] [x](Projekt.md)\n', 'X/Eins.md': '' }, 'X/Eins.md', 'B/Projekt.md', 'relative');
    expect(w['A/Q.md']).toBe('[[Projekt|al]] [x](Projekt.md)\n');
  });

  it('K5: only names a moved file carries now can clash', () => {
    const moved = new Map([['X/Eins.md', 'X/Projekt.md'], ['X/alt.png', 'X/logo.png']]);
    expect(['Projekt', 'projekt.md', ' PROJEKT ', 'logo.png'].map((l) => mayClash(moved, l))).toEqual([true, true, true, true]);
    expect(['Eins', 'logo', 'Anderes'].map((l) => mayClash(moved, l))).toEqual([false, false, false]);
  });

  it('K6: links in the former slug style still find their heading when nothing matches by Obsidian\'s rule', () => {
    const text = '# Erste Schritte\n## Teil 1.2\n## Teil 12\n';
    expect(findSubpathLine(text, 'erste-schritte')).toBe(0);
    // The former comparison, as before: the first heading with that slug ("Teil 1.2" and "Teil 12" were both teil-12).
    expect(findSubpathLine(text, 'Erste Schritte#teil-12')).toBe(1);
    expect(findSubpathLine('# Erste Schritte\n## Teil 1.2\n', 'teil-12')).toBe(1);
    expect(extractSection(text, 'erste-schritte')).toBe(text);
    // An exact match by Obsidian's rule wins as before (Q-177).
    expect(findSubpathLine(text, 'Teil 12')).toBe(2);
    expect(findSubpathLine(text, 'Teil 1.2')).toBe(1);
  });

  it('Q-178: a ")" in a heading is encoded in the Markdown-style table of contents', () => {
    const toc = buildToc('## Schritt 1)\n', { linkStyle: 'markdown', listStyle: 'bullet', minLevel: 1, maxLevel: 6, indent: '2', title: '' });
    expect(toc).toEqual(['- [Schritt 1)](#Schritt%201%29)']);
    expect(markdownLinks(toc[0]).map((l) => [l.href, l.to])).toEqual([['#Schritt%201%29', toc[0].length]]);
  });

  it('Q-179: an image whose alt text is only a size has its file name as alt text', () => {
    expect(renderMarkdown('![2024](https://example.com/Urlaub%201.png)')).toMatch(/alt="Urlaub 1"/);
  });
});

describe('Q-202: what a rename writes into a property is found at the next rename', () => {
  it('wikilinks inside values become Markdown links (Q-69) and follow the second rename; the link count stays', () => {
    const q = "---\nganz: \"[[FZ]]\"\nmehrzeilig: 'Siehe [[FZ]] und\n  mehr'\ngefaltet: >-\n  Siehe [[FZ]] dort\nblock: |\n  Zeile [[FZ]]\n  zwei\n---\nText [[FZ]]\n";
    const count = (note: string) => extractMetadata(note).links.length + extractMetadata(note).mdLinks.length;
    let v = rename({ 'FZ.md': '', 'Quellen/Q1.md': q }, 'FZ.md', 'FZ [1].md');
    expect(count(v['Quellen/Q1.md'])).toBe(5);
    expect(extractMetadata(v['Quellen/Q1.md']).mdLinks).toEqual(Array(5).fill('../FZ [1].md'));
    v = rename(v, 'FZ [1].md', "Neu, Teil 2 & mehr's.md");
    const out = v['Quellen/Q1.md'];
    expect(count(out)).toBe(5);
    // The Markdown links keep their text (like in the body) and point to the renamed file.
    const link = "[FZ \\[1\\]](../Neu,%20Teil%202%20&%20mehr's.md)";
    expect(extractMetadata(out).mdLinks).toEqual(Array(5).fill("../Neu, Teil 2 & mehr's.md"));
    expect(validYaml(out)).toEqual({ ganz: link, mehrzeilig: `Siehe ${link} und mehr`, gefaltet: `Siehe ${link} dort`, block: `Zeile ${link}\nzwei\n` });
    expect(out.endsWith(`---\nText ${link}\n`)).toBe(true);
  });
});
