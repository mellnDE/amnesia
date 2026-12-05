import { describe, expect, it } from 'vitest';
import {
  TAG_RE,
  WIKILINK_RE,
  atxHeading,
  extractMetadata,
  markdownLinks,
  markdownLinksAndDefinitions,
  maskCode,
  maskLinkTargets,
  obsidianUriTarget,
  splitFrontmatter,
  type WikiLink,
} from '../src/index';

/*
 * 2.19 (large notes): extractMetadata of a note with 150 000 links was one block of 300–400 ms while indexing. Every
 * pass over the body now runs once (code masked once, wikilinks and Markdown links found once and shared with the
 * body refs, each link target decoded once per distinct text). The result must be exactly the one of the former
 * version: it is kept here as the reference and compared on random notes.
 */

/** parseWikiLink as up to 2.18.3. */
function parseWikiLinkRef(match: RegExpExecArray): WikiLink {
  const escaped = match[4] !== undefined;
  const unescape = (s: string) => (escaped ? s.replace(/\\$/, '') : s);
  const heading = match[3] !== undefined ? unescape(match[3]).trim() : undefined;
  return { embed: match[1] === '!', target: (match[3] === undefined ? unescape(match[2]) : match[2]).trim(), heading: heading || undefined, alias: match[4]?.trim() || undefined };
}

function toStringList(v: unknown): string[] {
  if (Array.isArray(v)) return v.filter((x) => x != null).map((x) => String(x).trim()).filter(Boolean);
  if (typeof v === 'string') return v.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
  return [];
}
function frontmatterStrings(value: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 8) return out;
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) frontmatterStrings(v, out, depth + 1);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) frontmatterStrings(v, out, depth + 1);
  return out;
}
const stripCode = (text: string, comments = true) => maskCode(text, comments).replace(/<\/?[a-zA-Z][^<>\n]*>/g, (b) => ' '.repeat(b.length));

/** extractMetadata as up to 2.18.3. */
function extractMetadataRef(source: string) {
  const { frontmatter, body } = splitFrontmatter(source);
  const clean = stripCode(body);
  const links: WikiLink[] = [];
  for (const m of stripCode(body, false).matchAll(WIKILINK_RE)) links.push(parseWikiLinkRef(m as RegExpExecArray));
  for (const value of frontmatterStrings(frontmatter)) for (const m of value.matchAll(WIKILINK_RE)) links.push(parseWikiLinkRef(m as RegExpExecArray));
  const mdLinks: string[] = [];
  const fmLinks = frontmatterStrings(frontmatter).flatMap((v) => (v.includes('](') ? markdownLinks(v) : []));
  for (const m of [...fmLinks, ...markdownLinksAndDefinitions(maskCode(body, false))]) {
    const href = m.href;
    const other = obsidianUriTarget(href);
    if (other) {
      mdLinks.push(other);
      continue;
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('#')) continue;
    try {
      mdLinks.push(decodeURIComponent(href.split('#')[0]));
    } catch {
      mdLinks.push(href.split('#')[0]);
    }
  }
  const tags = new Set<string>();
  const noHeadings = maskLinkTargets(clean).replace(/^#{1,6}\s/gm, '   ');
  for (const m of noHeadings.matchAll(TAG_RE)) tags.add(m[2]);
  for (const t of toStringList(frontmatter.tags ?? frontmatter.tag)) if (!/\s/.test(t)) tags.add(t.replace(/^#/, ''));
  const headings: { level: number; text: string; line: number }[] = [];
  clean.split('\n').forEach((line, i) => {
    const h = atxHeading(line);
    if (h) headings.push({ level: h.level, text: h.text, line: i });
  });
  const found: { index: number; ref: { link: string; display: string; embed: boolean } }[] = [];
  const refText = maskCode(body, false);
  for (const m of refText.matchAll(WIKILINK_RE)) {
    const l = parseWikiLinkRef(m as RegExpExecArray);
    if (!l.target && !l.heading) continue;
    const link = l.target + (l.heading ? '#' + l.heading : '');
    const display = l.alias ?? (l.heading ? (l.target ? `${l.target} > ${l.heading}` : l.heading) : l.target);
    found.push({ index: m.index!, ref: { link, display, embed: l.embed } });
  }
  for (const m of markdownLinks(refText)) {
    const href = m.href;
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('#')) continue;
    let link = href;
    try {
      link = decodeURIComponent(href);
    } catch {
      /* keep */
    }
    found.push({ index: m.from, ref: { link, display: m.label, embed: m.embed } });
  }
  const refs = found.sort((a, b) => a.index - b.index).map((x) => x.ref);
  return { frontmatter, links, mdLinks, tags: [...tags], refs, headings, aliases: toStringList(frontmatter.aliases ?? frontmatter.alias), body };
}

const PIECES = ['[[Ziel]]', '[[Ziel|Alias]]', '[[#Kopf]]', '![[bild.png]]', '[[a#b|c]]', '[[a\\|b]]', '[[a#h\\|b]]', '[[a\\]]', '| [[T\\|x]] |', '[x](Ziel%20neu.md)', '[x](a%ZZ.md)', '[x](a.md#T%C3%A4l)',
  '![b](<Bild 1.png>)', '[x](https://e.de#a)', '[x](#Abschnitt)', '\n[r]: Ziel.md\n', '\n[r]: <a b.md>\n', '#tag', '#tag/sub', '#123', ' (#t)', '`code [[nicht]]`', '\n```\n[[im code]]\n```\n', '%%[[komm]] #ktag%%', '%%',
  '<a href="[[x]]">', '<span style="color: #E5484D">', '<b>', '</b>', '[[a<b>c]]', '\n# Kopf\n', '\n## K2 #x\n', '\n    eingerückt [y](z.md)\n', '\n> [q](q.md)\n', '[', ']', '(', ')', '](', '![', '\\[', '\n', '\n\n', ' ', 'text', 'ä', '%',
  '[x](a.md "Titel")', '[![Logo](logo.png)](Ziel.md)', '[[Z]](x.md)', '[o](obsidian://open?vault=V&file=Note)', '\r\n', '~~~\n', '[^1]: fn #t', '<https://x.de#y>', 'http://a.b/#c', '[x](a\nb.md)'];
const FMS = ['', '---\ntags: [a, b]\n---\n', '---\nup: "[[Oben]]"\nrel: "[m](Mx%20y.md)"\naliases: [A]\n---\n', '---\n---\n', '---\ntag: x y\nbad: [\n---\n'];

describe('extractMetadata in one pass per kind of link (2.19)', () => {
  it('same result as the former version on random notes', () => {
    let seed = 2190;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    for (let round = 0; round < 3000; round++) {
      let s = FMS[Math.floor(rnd() * FMS.length)]!;
      const k = Math.floor(rnd() * 60);
      for (let i = 0; i < k; i++) s += PIECES[Math.floor(rnd() * PIECES.length)]!;
      expect(JSON.stringify(extractMetadata(s)), JSON.stringify(s)).toBe(JSON.stringify(extractMetadataRef(s)));
    }
  });

  it('a target linked 20 000 times is decoded once, the wikilinks are read once', () => {
    let s = '';
    for (let i = 0; i < 10_000; i++) s += `Text [Ziel](Ziel%20neu.md) und [[Ziel|z]]\n`;
    const decode = globalThis.decodeURIComponent;
    const matchAll = String.prototype.matchAll;
    let decodes = 0;
    let wikiPasses = 0;
    globalThis.decodeURIComponent = (x: string) => (decodes++, decode(x));
    String.prototype.matchAll = function (this: string, re: RegExp) {
      if (re === WIKILINK_RE && this.length > 1000) wikiPasses++;
      return matchAll.call(this, re);
    } as typeof matchAll;
    let meta: ReturnType<typeof extractMetadata>;
    try {
      meta = extractMetadata(s);
    } finally {
      globalThis.decodeURIComponent = decode;
      String.prototype.matchAll = matchAll;
    }
    // Before: 20 000 decodes (links and refs) and two passes for the wikilinks.
    expect(decodes).toBe(1);
    expect(wikiPasses).toBe(1);
    expect(meta.links).toHaveLength(10_000);
    expect(meta.mdLinks).toHaveLength(10_000);
    expect(meta.refs).toHaveLength(20_000);
    expect(meta.refs[0]).toEqual({ link: 'Ziel neu.md', display: 'Ziel', embed: false });
    expect(meta.refs[1]).toEqual({ link: 'Ziel', display: 'z', embed: false });
  });
});
