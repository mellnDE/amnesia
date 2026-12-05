import { describe, expect, it } from 'vitest';
import { createLinkResolver, extractMetadata, markdownLinks, markdownLinksAndDefinitions, maskLinkTargets, rewriteLinks, textStats } from '../src/index';

/**
 * S-65 (2.18.2): Markdown links are found in linear time. Before, every `[` of a line scanned the rest of it, so a
 * crafted note with 80 000 `[` took 9.5 s to index (and as long to rename a note it links to); `<a<a…` (HTML tags) and
 * `](<](<…` (link targets, Q-61 mask) likewise.
 */
const CRAFTED = [
  ...['[', '[](', '[](<', '](<', '[](a "', '![', '<a', '</a', '<a:', 'a.', '[](a(', '[a](b[c](d', '[](a \'', '[](a (', '\\['].map((unit) => unit.repeat(Math.ceil(80_000 / unit.length))),
  // Long runs of white space after "](" (Prüfer: 7.3 s for 40 000).
  '](' + ' '.repeat(80_000),
  '](' + '\n'.repeat(80_000),
  '[a](' + ' \n\t'.repeat(27_000),
  '[a](b' + ' '.repeat(80_000) + '"t',
  // Wikilinks and titles over line breaks (scanned to the next bracket / quote only).
  '[[a'.repeat(27_000),
  '[a](b "x\n'.repeat(8_000),
  '[a](b "' + '\n  '.repeat(20_000),
  // Unclosed code fences (each one searched the rest of the note).
  // (closed at the end: a block that is never closed runs to the end of the note)
  '```x\n'.repeat(16_000) + '```',
  '~~~x\n'.repeat(16_000) + '~~~',
  ' ```x\n> ~~~~y\n'.repeat(8_000) + '~~~~\n```',
];

describe('S-65: Markdown links in linear time', () => {
  it.each(CRAFTED.map((text) => [text.slice(0, 5), text]))('indexing a line of %s… stays fast', (_label, text) => {
    const t0 = performance.now();
    expect(extractMetadata(`# Notiz\n${text}\n[ok](Ziel.md)\n`).mdLinks).toContain('Ziel.md');
    textStats(text, { countCode: false, countFrontmatter: false });
    expect(performance.now() - t0).toBeLessThan(500);
  });

  it('rewriting links of such a note on a rename stays fast', () => {
    const r = { oldPath: 'Quelle.md', newPath: 'Quelle.md', moved: new Map([['Ziel.md', 'Neu.md']]), resolveOld: createLinkResolver(['Ziel.md', 'Quelle.md']), allPaths: ['Neu.md', 'Quelle.md'], format: 'shortest' as const };
    for (const text of CRAFTED) {
      const t0 = performance.now();
      const out = rewriteLinks(`${text}\n[ok](Ziel.md)\n`, r);
      expect(performance.now() - t0).toBeLessThan(500);
      expect(out?.endsWith('[ok](Neu.md)\n')).toBe(true);
    }
  });

  it('still finds the links it found before', () => {
    const hrefs = (s: string) => markdownLinks(s).map((m) => [m.embed ? '!' : '', m.label, m.href]);
    expect(hrefs('[a](Ziel.md) ![](Bild%20x.png "Titel") [b](<Ziel neu.md>) [c](#Teil) [d](https://x.de/a_b)')).toEqual([
      ['', 'a', 'Ziel.md'],
      ['!', '', 'Bild%20x.png'],
      ['', 'b', 'Ziel neu.md'],
      ['', 'c', '#Teil'],
      ['', 'd', 'https://x.de/a_b'],
    ]);
    expect(extractMetadata('[x](Ziel.md) und ![](a.png)').mdLinks).toEqual(['Ziel.md', 'a.png']);
  });

  it('targets with parentheses as Obsidian writes them, unencoded brackets, the link around an image', () => {
    const hrefs = (s: string) => markdownLinks(s).map((m) => [m.embed ? '!' : '', m.label, m.href]);
    expect(hrefs('![](Bild%20(1).png) [x](Notiz%20(2).md "T") [y](Ziel[1].md)')).toEqual([
      ['!', '', 'Bild%20(1).png'],
      ['', 'x', 'Notiz%20(2).md'],
      ['', 'y', 'Ziel[1].md'],
    ]);
    // Both: the outer link to Ziel.md and the picture inside it.
    expect(hrefs('[![img](bild.png)](Ziel.md)')).toEqual([
      ['', '![img](bild.png)', 'Ziel.md'],
      ['!', 'img', 'bild.png'],
    ]);
    const meta = extractMetadata('![](Bild%20(1).png)\n[![img](bild.png)](Ziel.md)\n[n](Notiz%20(2).md)');
    expect(meta.mdLinks).toEqual(['Bild (1).png', 'Ziel.md', 'bild.png', 'Notiz (2).md']);
    expect(meta.refs).toEqual([
      { link: 'Bild (1).png', display: '', embed: true },
      { link: 'Ziel.md', display: '![img](bild.png)', embed: false },
      { link: 'bild.png', display: 'img', embed: true },
      { link: 'Notiz (2).md', display: 'n', embed: false },
    ]);
    // Two levels of parentheses, a link in a link (CommonMark: the inner one) and white space before the target.
    expect(hrefs('[a](x((y)).md)')).toEqual([]);
    expect(hrefs('[a [b](x.md) c](y.md)')).toEqual([['', 'b', 'x.md']]);
    expect(hrefs('[a]( x.md )')).toEqual([['', 'a', 'x.md']]);
  });

  it('renaming rewrites such targets (parentheses, link around an image)', () => {
    const r = (moved: [string, string][], all: string[]) => ({ oldPath: 'Quelle.md', newPath: 'Quelle.md', moved: new Map(moved), resolveOld: createLinkResolver([...moved.map(([a]) => a), 'Quelle.md']), allPaths: [...moved.map(([, b]) => b), 'Quelle.md'], format: 'shortest' as const });
    expect(rewriteLinks('![](Bild%20(1).png) und [n](Notiz%20(2).md)', r([['Bild (1).png', 'Bild 2.png'], ['Notiz (2).md', 'Notiz 3.md']], []))).toBe('![](Bild%202.png) und [n](Notiz%203.md)');
    expect(rewriteLinks('[![img](bild.png)](Ziel.md)', r([['bild.png', 'foto.png'], ['Ziel.md', 'Ende.md']], []))).toBe('[![img](foto.png)](Ende.md)');
  });

  it('link targets hold no tags, also with parentheses', () => {
    expect(maskLinkTargets('[x](Notiz%20(2).md#tag) #echt')).toBe('[x](                  ) #echt');
  });

  it('[[Ziel]](x.md) and ![[bild.png]](x.md) stay wikilinks with text after them (as in Obsidian)', () => {
    expect(markdownLinks('[[Ziel]](x.md) und ![[bild.png]](x.md) und [[Ziel|A]](y.md)')).toEqual([]);
    const meta = extractMetadata('[[Ziel]](x.md) ![[bild.png]](x.md)');
    expect(meta.mdLinks).toEqual([]);
    expect(meta.links.map((l) => l.target)).toEqual(['Ziel', 'bild.png']);
    // "[[" without a wikilink: the inner link counts.
    expect(markdownLinks('[[x](y.md)').map((l) => l.href)).toEqual(['y.md']);
  });

  it('a quoted title may go over a line break, not over a blank line', () => {
    expect(markdownLinks('[a](b.md "x\ny")').map((l) => l.href)).toEqual(['b.md']);
    expect(markdownLinks("[a](b.md 'x\n  y')").map((l) => l.href)).toEqual(['b.md']);
    expect(markdownLinks('[a](b.md "x\n\ny")')).toEqual([]);
    expect(markdownLinks('[a](b.md "x\n  \ny")')).toEqual([]);
  });
});

describe('rewriting the link around an image (Prüfer: data loss)', () => {
  const rw = (text: string, moved: [string, string][], files: string[], from = 'A.md', to = from) =>
    rewriteLinks(text, { oldPath: from, newPath: to, moved: new Map(moved), resolveOld: createLinkResolver(files), allPaths: files.map((f) => moved.find(([a]) => a === f)?.[1] ?? f), format: 'shortest' });

  it('the note moved: both targets relative from the new place', () => {
    expect(rw('Logo: [![Logo](bild.png)](Ziel.md)\n', [['A.md', 'Ordner/A.md']], ['A.md', 'Ziel.md', 'bild.png'], 'A.md', 'Ordner/A.md')).toBe('Logo: [![Logo](../bild.png)](../Ziel.md)\n');
  });

  it('both targets moved, to names of other lengths', () => {
    const files = ['A.md', 'Ziel.md', 'bild.png'];
    expect(rw('[![Logo](bild.png "T")](Ziel.md) Ende', [['bild.png', 'Bilder/bild neu.png'], ['Ziel.md', 'Archiv/Z.md']], files)).toBe('[![Logo](Bilder/bild%20neu.png "T")](Archiv/Z.md) Ende');
  });

  it('fuzz: nested links and images – only the targets change, the text around them stays', () => {
    let seed = 7;
    const rand = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed % n);
    const targets = ['a.md', 'b.png', 'c%20(1).md', 'd.md#Teil', 'https://x.de', '#lokal'];
    const piece = (depth: number): string => {
      switch (rand(depth > 2 ? 4 : 7)) {
        case 0:
          return 'wort ';
        case 1:
          return ['[', ']', '(', ')', '![', '](', ' "', '\\['][rand(8)];
        case 2:
          // Wikilinks to nothing (wikilinks of moved files are rewritten too – not what this checks).
          return `${rand(2) ? '!' : ''}[[${['nix', 'nix.png'][rand(2)]}]]${rand(2) ? '(a.md)' : ''}`;
        case 3:
          return '\n';
        case 4:
          return `[${piece(depth + 1)}${piece(depth + 1)}](${targets[rand(targets.length)]})`;
        case 5:
          return `![${piece(depth + 1)}](${targets[rand(targets.length)]}${rand(2) ? ' "Titel"' : ''})`;
        default:
          return `[![x](${targets[rand(targets.length)]})](${targets[rand(targets.length)]})`;
      }
    };
    const files = ['A.md', 'a.md', 'b.png', 'c (1).md', 'd.md'];
    const outside = (text: string) => {
      const ranges = markdownLinks(text).map((l) => [l.hrefFrom, l.hrefTo]).sort((x, y) => x[0] - y[0]);
      const parts: string[] = [];
      let at = 0;
      for (const [a, b] of ranges) {
        parts.push(text.slice(at, a));
        at = b;
      }
      parts.push(text.slice(at));
      return parts;
    };
    for (let k = 0; k < 400; k++) {
      const text = Array.from({ length: 4 + rand(12) }, () => piece(0)).join('');
      const moved = rw(text, [['A.md', 'Ordner/A.md']], files, 'A.md', 'Ordner/A.md') ?? text;
      expect(outside(moved), text).toEqual(outside(text));
      const both = rw(text, [['b.png', 'Bilder/bb.png'], ['a.md', 'Neu/aaaa.md']], files) ?? text;
      expect(outside(both), text).toEqual(outside(text));
    }
  });
});

describe('what counts as a backlink is what gets rewritten (QE′)', () => {
  const files = ['A.md', 'Ziel.md', 'Fest.md'];
  const rw = (text: string) => rewriteLinks(text, { oldPath: 'A.md', newPath: 'A.md', moved: new Map([['Ziel.md', 'Archiv/Neu.md']]), resolveOld: createLinkResolver(files), allPaths: ['A.md', 'Archiv/Neu.md', 'Fest.md'], format: 'shortest' });
  it.each([
    ['[a](Ziel.md "a\nb")', '[a](Archiv/Neu.md "a\nb")'],
    ['[a](\nZiel.md)', '[a](\nArchiv/Neu.md)'],
    ['[a](Ziel.md\n"T")', '[a](Archiv/Neu.md\n"T")'],
    ['[`code`](Ziel.md)', '[`code`](Archiv/Neu.md)'],
    ['[a](Ziel.md "a`b`c")', '[a](Archiv/Neu.md "a`b`c")'],
  ])('%j', (text, expected) => {
    expect(extractMetadata(text).mdLinks).toEqual(['Ziel.md']);
    expect(rw(text)).toBe(expected);
  });
  it('links in code stay as they are, in the index and when rewriting', () => {
    // Links in %% comments count and are rewritten, like in Obsidian (Q-175, links-2183.test.ts).
    for (const text of ['`[a](Ziel.md)`', '```\n[a](Ziel.md)\n```', '[a](`Ziel.md`)']) {
      expect(extractMetadata(text).mdLinks).toEqual([]);
      expect(rw(text)).toBeNull();
    }
    // A fence that is never closed runs to the end of the note (CommonMark, Obsidian): its links are code.
    expect(extractMetadata('```\n[a](Ziel.md)').mdLinks).toEqual([]);
    expect(rw('```\n[a](Ziel.md)')).toBeNull();
  });

  it('fences like CommonMark: CRLF, indented, behind ">", same character and at least the same length', () => {
    expect(extractMetadata('```c\r\n#include <x>\r\n```\r\ntext #echt\r\n').tags).toEqual(['echt']);
    const crlf = '```\r\n[a](Ziel.md)\r\n```\r\n[b](Fest.md)\r\n';
    expect(extractMetadata(crlf).mdLinks).toEqual(['Fest.md']);
    expect(rw(crlf)).toBeNull();
    const fest = (text: string) => rewriteLinks(text, { oldPath: 'A.md', newPath: 'A.md', moved: new Map([['Fest.md', 'F2.md']]), resolveOld: createLinkResolver(files), allPaths: ['A.md', 'Ziel.md', 'F2.md'], format: 'shortest' });
    expect(fest(crlf)).toBe('```\r\n[a](Ziel.md)\r\n```\r\n[b](F2.md)\r\n');
    for (const text of [
      '- Punkt\n  ```\n  [a](Ziel.md)\n  ```\n[b](Fest.md)',
      '\t```\n[a](Ziel.md)\n\t```\n[b](Fest.md)',
      '> ```\n> [a](Ziel.md)\n> ```\n[b](Fest.md)',
      '````\n```\n[a](Ziel.md)\n```\n````\n[b](Fest.md)',
      '~~~\n```\n[a](Ziel.md)\n~~~\n[b](Fest.md)',
      '```js\n[a](Ziel.md)\n``` \t\n[b](Fest.md)',
    ]) {
      expect(extractMetadata(text).mdLinks, text).toEqual(['Fest.md']);
      expect(rw(text), text).toBeNull();
    }
    // "``` x `y`" is inline code, no fence.
    expect(extractMetadata('``` a `b`\n[a](Ziel.md)').mdLinks).toEqual(['Ziel.md']);
    // A closer needs nothing but white space after the fence.
    expect(extractMetadata('```\n```js\n[a](Ziel.md)').mdLinks).toEqual([]);
  });
});

describe('fuzz of QE′ (scratchpad fuzz2.ts): 5000 notes, targets resolve right, text outside the targets stays', () => {
  it('has no failures', () => {
    let seed = 12345; const rnd = (n: number) => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return (((t ^ (t >>> 14)) >>> 0) % n); };
    const pick = <T,>(a: T[]) => a[rnd(a.length)];
    const before = ['A.md', 'Ziel.md', 'Ziel neu.md', 'bild.png', 'Bild (1).png', 'Ordner/X.md', 'Ordner/Sub/Y.md', 'Fest.md'];
    const enc = (p: string) => p.split('/').map((s) => encodeURIComponent(s)).join('/');
    const encObs = (p: string) => p.replace(/ /g, '%20');
    function linkFrag(): string {
      const f = pick(before.filter((p) => p !== 'A.md'));
      const img = /\.png$/.test(f);
      const href = pick([enc(f), encObs(f), `<${f}>`, './' + enc(f)]);
      const frag = !img && rnd(3) === 0 ? '#Teil%20A' : '';
      const hrefF = href.startsWith('<') ? href.slice(0, -1) + frag.replace('%20', ' ') + '>' : href + frag;
      const title = pick(['', ' "T i"', " 'x'", ' (t)']);
      const body = `(${hrefF}${title})`;
      if (img) return `![b${rnd(9)}]${body}`;
      if (rnd(4) === 0) { const g = pick(['bild.png', 'Bild%20(1).png']); return `[![i](${g})]${body}`; }
      return `[t ${rnd(9)}]${body}`;
    }
    const noise = ['Wort', ' ', '\n', '`[c](Ziel.md)`', '[^1]', '- [ ] ', '[[Fest]]', '![[Fest.md|300]]', '[x](https://w.de/A_(B))', '| a | ', '\\[', '(', ')', '"', '[ref]: Fest.md\n', '**', '<b>'];
    function text(): string { let s = ''; const n = 3 + rnd(20); for (let i = 0; i < n; i++) s += rnd(2) ? linkFrag() : pick(noise); return s; }
    const resolveIn = (paths: string[]) => createLinkResolver(paths);
    // Reference definitions (`[ref]: Fest.md` in the noise) are links too and get rewritten (Q-140).
    const targetsOf = (t: string, from: string, resolve: (x: string, f?: string) => string | null) =>
      markdownLinksAndDefinitions(t.replace(/`[^`\n]*`/g, (m) => " ".repeat(m.length))).filter((l) => !/^[a-z][a-z0-9+.-]*:/i.test(l.href) && !l.href.startsWith('#')).map((l) => {
        const raw = t.slice(l.hrefFrom, l.hrefTo).split('#')[0]; let d = raw; try { d = l.angle ? raw : decodeURIComponent(raw); } catch {}
        return resolve(d, from);
      });
    const outside = (t: string) => { const ls = markdownLinksAndDefinitions(t.replace(/`[^`\n]*`/g, (m) => " ".repeat(m.length))).sort((a, b) => b.hrefFrom - a.hrefFrom); let o = t; for (const l of ls) o = o.slice(0, l.hrefFrom) + '¤' + o.slice(l.hrefTo); return o; };
    let fails = 0, changed = 0;
        const first: unknown[] = [];
    for (let k = 0; k < 5000; k++) {
      const t = text();
      const moves: [string, string][] = [];
      if (rnd(2)) moves.push(['Ziel.md', pick(['Archiv/Ziel umbenannt.md', 'Z (3).md', 'Neu/Ziel.md'])]);
      if (rnd(2)) moves.push(['bild.png', pick(['Medien/bild lang.png', 'b (1).png'])]);
      if (rnd(2)) moves.push(['Bild (1).png', 'Medien/Bild (2).png']);
      if (rnd(3) === 0) moves.push(['Ordner/X.md', 'X.md']);
      const newPath = pick(['A.md', 'Ordner/A.md', 'Tief/Er/A.md']);
      if (newPath !== 'A.md') moves.push(['A.md', newPath]);
      const moved = new Map(moves);
      const after = before.map((p) => moved.get(p) ?? p);
      const r = rewriteLinks(t, { oldPath: 'A.md', newPath, moved, resolveOld: resolveIn(before), allPaths: after, format: 'shortest' });
      const res = r ?? t; if (r !== null) changed++;
      const exp = targetsOf(t, 'A.md', resolveIn(before)).map((p) => (p ? moved.get(p) ?? p : p));
      const got = targetsOf(res, newPath, resolveIn(after));
      const okT = JSON.stringify(exp) === JSON.stringify(got);
      const okO = outside(t) === outside(res);
      if (!okT || !okO) { if (fails++ < 3) first.push({ t, res, exp, got }); }
    }
    expect(first).toEqual([]);
        expect(fails).toBe(0);
        expect(changed).toBeGreaterThan(1000);
  });
});
