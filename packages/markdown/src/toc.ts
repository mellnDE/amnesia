
import { t } from '@vault/shared';
import { atxHeading } from './links.js';
import { encodeHref } from './link-update.js';

/**
 * Table of contents (native, formerly the "toc-generator" extension): a list of the note's headings
 * between `<!-- toc -->` and `<!-- /toc -->`, formatted by the vault settings (.vault/settings.json → toc).
 */

export const TOC_START = '<!-- toc -->';
export const TOC_END = '<!-- /toc -->';
/** Also the empty block `---\n---` (Q-141). */
const FRONTMATTER = /^---\r?\n(?:|[\s\S]*?\r?\n)---[ \t]*(\r?\n|$)/;

export interface TocOptions {
  linkStyle: 'wikilink' | 'markdown' | 'text';
  listStyle: 'bullet' | 'numbered';
  minLevel: number;
  maxLevel: number;
  indent: '2' | '4' | 'tab';
  title: string;
}

export interface TocHeading {
  level: number;
  text: string;
}

/** Heading text without inline colour markup, white space runs as one space (atxHeading took the closing #s off). */
function clean(text: string): string {
  return text.replace(/<\/?[a-z][^<>]*>/gi, '').replace(/\s+/g, ' ').trim();
}

/** Headings of the note (outside code blocks, frontmatter and an existing TOC block). */
export function tocHeadings(text: string): TocHeading[] {
  const out: TocHeading[] = [];
  let inCode = false;
  let inToc = false;
  const fm = FRONTMATTER.exec(text);
  for (const line of (fm ? text.slice(fm[0].length) : text).split('\n')) {
    if (/^(```|~~~)/.test(line)) inCode = !inCode;
    if (line.trim() === TOC_START) inToc = true;
    if (line.trim() === TOC_END) {
      inToc = false;
      continue;
    }
    if (inCode || inToc) continue;
    // Without a regular expression (S-68: `/^(#{1,6})\s+(.+?)\s*$/` was quadratic on long runs of spaces).
    const m = atxHeading(line);
    if (m) out.push({ level: m.level, text: clean(m.text) });
  }
  return out;
}

/** The heading as a link can hold it: "#", "^", "[", "]" and "|" as spaces (Obsidian reads them as spaces there too). */
const linkableHeading = (text: string) => text.replace(/[[\]|#^]/g, ' ').replace(/\s+/g, ' ').trim();

/** The list entries of the table of contents (without markers). */
export function buildToc(text: string, o: TocOptions): string[] {
  const min = Math.min(o.minLevel, o.maxLevel);
  const max = Math.max(o.minLevel, o.maxLevel);
  const list = tocHeadings(text).filter((h) => h.level >= min && h.level <= max && h.text);
  if (!list.length) return [];
  const top = Math.min(...list.map((h) => h.level));
  const unit = o.indent === 'tab' ? '\t' : ' '.repeat(Number(o.indent) || 2);
  const counters: number[] = [];
  return list.map((h) => {
    const depth = h.level - top;
    counters.length = depth + 1;
    counters[depth] = (counters[depth] ?? 0) + 1;
    const bullet = o.listStyle === 'numbered' ? `${counters[depth]}.` : '-';
    const entry =
      o.linkStyle === 'markdown'
        ? // Obsidian finds no heading by "#C%23…" (Q-178): characters a link cannot hold become spaces, as below.
          `[${h.text.replace(/[[\]]/g, '')}](#${encodeHref(linkableHeading(h.text))})`
        : o.linkStyle === 'text'
          ? h.text
          : // Like "Link zur Überschrift kopieren" (linkableHeading): characters a link cannot hold become spaces (Q-158).
            `[[#${linkableHeading(h.text)}]]`;
    return `${unit.repeat(depth)}${bullet} ${entry}`;
  });
}

function block(entries: string[], o: TocOptions): string {
  const title = (o.title || '').trim();
  return [TOC_START, ...(title ? [`**${title}**`, ''] : []), ...entries, TOC_END].join('\n');
}

export function hasToc(text: string): boolean {
  const a = text.indexOf(TOC_START);
  return a >= 0 && text.indexOf(TOC_END, a) > a;
}

/**
 * Text with the TOC block replaced, or inserted after the frontmatter and a leading H1
 * (insertIfMissing). Returns null when nothing changes.
 */
export function withToc(text: string, o: TocOptions, insertIfMissing: boolean): string | null {
  const entries = buildToc(text, o);
  if (hasToc(text)) {
    const a = text.indexOf(TOC_START);
    const b = text.indexOf(TOC_END, a);
    const next = text.slice(0, a) + block(entries.length ? entries : [t('- (keine Überschriften)')], o) + text.slice(b + TOC_END.length);
    return next === text ? null : next;
  }
  if (!insertIfMissing || !entries.length) return null;
  const fm = FRONTMATTER.exec(text);
  let at = fm ? fm[0].length : 0;
  const h1 = /^\s*# .*(\n|$)/.exec(text.slice(at));
  if (h1) at += h1[0].length;
  const before = text.slice(0, at);
  return before + (before && !before.endsWith('\n') ? '\n' : '') + block(entries, o) + '\n\n' + text.slice(at).replace(/^\n+/, '');
}
