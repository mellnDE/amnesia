import { parse as parseYaml } from 'yaml';
import { TAG_RE, WIKILINK_RE, atxHeading, maskLinkTargets, obsidianUriTarget, parseWikiLink, type WikiLink } from './links.js';
import { markdownLinks, maskCode, maskComments, referenceDefinitions, type MdLink } from './md-links.js';

export interface Heading {
  level: number;
  text: string;
  line: number;
}

export interface NoteMetadata {
  frontmatter: Record<string, unknown>;
  links: WikiLink[];
  /** Markdown links to local files, e.g. [x](Other%20Note.md). */
  mdLinks: string[];
  /** Tags without "#": body tags in document order, then frontmatter tags (like Obsidian's file.tags). */
  tags: string[];
  /** Links and embeds of the body in document order, as Obsidian lists them (link text as written, display text). */
  refs: BodyRef[];
  headings: Heading[];
  aliases: string[];
  /** Text without frontmatter, used for full-text indexing. */
  body: string;
}

export interface BodyRef {
  /** Link text as written, with #subpath ("Note#Heading", "Folder/file.png"). */
  link: string;
  /** Alias, "Note > Heading", or the link text. */
  display: string;
  embed: boolean;
}

/** Wikilinks of a text with their offsets. */
function wikiLinksOf(text: string): { index: number; link: WikiLink }[] {
  const out: { index: number; link: WikiLink }[] = [];
  for (const m of text.matchAll(WIKILINK_RE)) out.push({ index: m.index!, link: parseWikiLink(m as RegExpExecArray) });
  return out;
}

/** `decodeURIComponent`, the text as it is where it fails; once per distinct text (a note may link one target 100 000 times). */
function decoder(): (s: string) => string | null {
  const seen = new Map<string, string | null>();
  return (s) => {
    // Without "%" there is nothing to decode (and nothing that fails).
    if (!s.includes('%')) return s;
    let d = seen.get(s);
    if (d === undefined) {
      try {
        d = decodeURIComponent(s);
      } catch {
        d = null;
      }
      seen.set(s, d);
    }
    return d;
  };
}

/**
 * Body links and embeds in document order (wikilinks and Markdown links to local files), from the wikilinks and the
 * Markdown links of the text without code (each list in document order; merged, wikilinks first at the same offset –
 * as the former stable sort of both).
 */
function bodyRefs(wikis: { index: number; link: WikiLink }[], mdl: MdLink[], decode: (s: string) => string | null): BodyRef[] {
  const out: BodyRef[] = [];
  let j = 0;
  const pushMd = (m: MdLink) => {
    const href = m.href;
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('#')) return;
    out.push({ link: decode(href) ?? href, display: m.label, embed: m.embed });
  };
  for (const { index, link: l } of wikis) {
    if (!l.target && !l.heading) continue;
    while (j < mdl.length && mdl[j]!.from < index) pushMd(mdl[j++]!);
    const link = l.target + (l.heading ? '#' + l.heading : '');
    const display = l.alias ?? (l.heading ? (l.target ? `${l.target} > ${l.heading}` : l.heading) : l.target);
    out.push({ link, display, embed: l.embed });
  }
  while (j < mdl.length) pushMd(mdl[j++]!);
  return out;
}

/** The empty block `---\n---` first (Q-141). Same pattern as `bodyOffset` in @vault/shared. */
const FRONTMATTER_RE = /^---\r?\n(?:|([\s\S]*?)\r?\n)---(?:\r?\n|$)/;

/** Length of the frontmatter block at the start (0 without one), as splitFrontmatter reads it. */
export function frontmatterLength(source: string): number {
  return FRONTMATTER_RE.exec(source)?.[0].length ?? 0;
}

export function splitFrontmatter(source: string): { frontmatter: Record<string, unknown>; body: string; raw: string | null } {
  const m = FRONTMATTER_RE.exec(source);
  if (!m) return { frontmatter: {}, body: source, raw: null };
  let fm: Record<string, unknown> = {};
  try {
    const parsed = parseYaml(m[1] ?? '');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) fm = parsed as Record<string, unknown>;
  } catch {
    // Invalid YAML is treated as no frontmatter values, like Obsidian.
  }
  return { frontmatter: fm, body: source.slice(m[0].length), raw: m[1] ?? '' };
}

function toStringList(v: unknown): string[] {
  if (Array.isArray(v)) return v.filter((x) => x != null).map((x) => String(x).trim()).filter(Boolean);
  if (typeof v === 'string') return v.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
  return [];
}

/** All string values of the properties (nested lists and objects included). */
function frontmatterStrings(value: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 8) return out;
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) frontmatterStrings(v, out, depth + 1);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) frontmatterStrings(v, out, depth + 1);
  return out;
}

/**
 * HTML tags blanked out (same length): attribute values like style="color: #E5484D" are no tags. No "<" inside a tag:
 * linear also for a crafted "<a<a<a…" (S-65). `changed` tells whether there was a tag at all.
 */
function maskHtml(text: string): { text: string; changed: boolean } {
  let changed = false;
  const out = text.replace(/<\/?[a-zA-Z][^<>\n]*>/g, (b) => ((changed = true), ' '.repeat(b.length)));
  return { text: changed ? out : text, changed };
}

/**
 * Extracts links, tags, headings and frontmatter of a note without a full markdown parse.
 *
 * Every pass over the body runs once (Q-40 follow-up, 2.19: a note with 150 000 links took 300–400 ms in one piece of
 * indexing): the text without code (`codeOnly`, links in `%%` comments count like in Obsidian, Q-175) is the source
 * of the Markdown links and the body refs; with HTML tags blanked out, of the wikilinks (the same list when there is no
 * tag); without comments and tags (`clean`), of tags and headings.
 */
export function extractMetadata(source: string): NoteMetadata {
  const { frontmatter, body } = splitFrontmatter(source);
  // Fenced code blocks and inline code blanked out; HTML-like text such as <path> link targets kept.
  const codeOnly = maskCode(body, false);
  const clean = maskHtml(maskComments(codeOnly)).text;
  const decode = decoder();

  const refWikis = wikiLinksOf(codeOnly);
  const html = maskHtml(codeOnly);
  // Links in comments count (Q-175); tags and headings in there do not.
  const links: WikiLink[] = (html.changed ? wikiLinksOf(html.text) : refWikis).map((w) => w.link);

  // Like Obsidian: wikilinks in properties ("[[Note]]" strings, also in lists) are links of the note too.
  for (const value of frontmatterStrings(frontmatter)) for (const m of value.matchAll(WIKILINK_RE)) links.push(parseWikiLink(m as RegExpExecArray));

  const mdLinks: string[] = [];
  // Not `clean`: `<Ziel neu.md>` link targets look like HTML tags there. Reference definitions (`[r]: Ziel.md`) are
  // links of the note too (Q-140), and Markdown links in property values (Q-176), anywhere in the value like wikilinks
  // (Q-202: what a rename writes there must count and be found again).
  const fmLinks = frontmatterStrings(frontmatter).flatMap((v) => (v.includes('](') ? markdownLinks(v) : []));
  const mdl = markdownLinks(codeOnly);
  // As markdownLinksAndDefinitions, with the links of the scan shared with the body refs.
  const defs = codeOnly.includes(']:') ? referenceDefinitions(codeOnly) : [];
  const bodyMd = defs.length ? [...mdl, ...defs].sort((a, b) => a.from - b.from) : mdl;
  for (const m of [...fmLinks, ...bodyMd]) {
    const href = m.href;
    // A link into another vault (Obsidian URI) is kept as "Vault:Path".
    const other = obsidianUriTarget(href);
    if (other) {
      mdLinks.push(other);
      continue;
    }
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('#')) continue;
    const path = href.split('#')[0];
    mdLinks.push(decode(path) ?? path);
  }

  // Like Obsidian: body tags first (document order), then frontmatter tags; tags with spaces are no tags.
  const tags = new Set<string>();
  // Link targets ([x](#Abschnitt), URLs with #fragment) hold no tags (Q-61).
  const noHeadings = maskLinkTargets(clean).replace(/^#{1,6}\s/gm, '   ');
  for (const m of noHeadings.matchAll(TAG_RE)) tags.add(m[2]);
  for (const t of toStringList(frontmatter.tags ?? frontmatter.tag)) if (!/\s/.test(t)) tags.add(t.replace(/^#/, ''));

  const headings: Heading[] = [];
  const lines = clean.split('\n');
  lines.forEach((line, i) => {
    // Without a regular expression (S-68: the former one took cubic time on long runs of spaces).
    const h = atxHeading(line);
    if (h) headings.push({ level: h.level, text: h.text, line: i });
  });

  return {
    frontmatter,
    links,
    mdLinks,
    tags: [...tags],
    refs: bodyRefs(refWikis, mdl, decode),
    headings,
    aliases: toStringList(frontmatter.aliases ?? frontmatter.alias),
    body,
  };
}
