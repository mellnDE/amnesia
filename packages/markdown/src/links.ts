import { TEXT_EXTENSIONS, basename, extname, isMarkdown, noteTitle } from '@vault/shared';
import { linkTail } from './md-links.js';

export interface WikiLink {
  /** Raw link target without alias/heading, e.g. "Folder/Note" or "image.png". */
  target: string;
  heading?: string;
  alias?: string;
  embed: boolean;
}

/** Matches [[target#heading|alias]] and ![[embed]]. */
export const WIKILINK_RE = /(!?)\[\[([^\[\]\n|#]*)(?:#([^\[\]\n|]*))?(?:\|([^\[\]\n]*))?\]\]/g;

export function parseWikiLink(match: RegExpExecArray): WikiLink {
  // In tables the pipe is escaped (`[[Ziel\\|Alias]]`): the backslash belongs to the pipe, not to the target.
  const escaped = match[4] !== undefined;
  const h = match[3];
  // No closure per link: a note may hold 150 000 of them (2.19).
  const heading = h !== undefined ? (escaped && h.endsWith('\\') ? h.slice(0, -1) : h).trim() : undefined;
  const t = match[2];
  return {
    embed: match[1] === '!',
    target: (h === undefined && escaped && t.endsWith('\\') ? t.slice(0, -1) : t).trim(),
    heading: heading || undefined,
    alias: match[4]?.trim() || undefined,
  };
}

/**
 * Target of a Markdown link into the vault (`[x](Ziel%20neu.md#Teil)`, `[x](<Ziel neu.md>)`, `[x](#Teil)`), decoded;
 * null for URLs with a scheme (https:, mailto:, obsidian:) and protocol-relative ones.
 */
export function vaultHref(raw: string): { target: string; heading?: string } | null {
  let href = raw.trim();
  if (href.startsWith('<') && href.endsWith('>')) href = href.slice(1, -1).trim();
  if (!href || /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//')) return null;
  const decode = (s: string) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  };
  const hash = href.indexOf('#');
  const target = decode(hash >= 0 ? href.slice(0, hash) : href).trim();
  const heading = hash >= 0 ? decode(href.slice(hash + 1)).trim() || undefined : undefined;
  return { target, heading };
}

/** ` ^block-id` at the end of a line (Obsidian block reference). */
export const BLOCK_ID_RE = /(?:^|\s)\^([A-Za-z0-9-]+)\s*$/;

/** The source lines with fenced code blocks and frontmatter marked (no headings or block ids in there). */
export function codeMask(lines: string[]): boolean[] {
  const mask = lines.map(() => false);
  let i = 0;
  // CRLF too (Q-142: "---\r" was no frontmatter, a YAML comment "# x" in it counted as a heading).
  if (/^---\r?$/.test(lines[0] ?? '')) {
    let end = 1;
    while (end < lines.length && !/^---[ \t]*\r?$/.test(lines[end])) end++;
    if (end < lines.length) for (; i <= end; i++) mask[i] = true;
  }
  let fence: string | null = null;
  for (; i < lines.length; i++) {
    const m = /^\s*(`{3,}|~{3,})/.exec(lines[i]);
    if (fence) {
      mask[i] = true;
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length) fence = null;
    } else if (m) {
      fence = m[1];
      mask[i] = true;
    }
  }
  return mask;
}

const isSpaceChar = (c: string) => c === ' ' || c === '\t' || c === '\r' || c === '\f' || c === '\v' || c === '\u00a0';

/**
 * The ATX heading of a line (`## Titel ##`): level and text, else null. Read without a regular expression (S-68: the
 * former `/^(#{1,6})\s+(.+?)\s*#*\s*$/` took cubic time on long runs of spaces – 14 s for 3000). A closing run of
 * "#" only counts after white space (CommonMark: "# C#" is "C#").
 */
export function atxHeading(line: string): { level: number; text: string } | null {
  let level = 0;
  while (level < 7 && line[level] === '#') level++;
  if (level < 1 || level > 6 || !isSpaceChar(line[level] ?? '') || line[level] === '\r') return null;
  let end = line.length;
  while (end > level && isSpaceChar(line[end - 1])) end--;
  let hashes = end;
  while (hashes > level && line[hashes - 1] === '#') hashes--;
  if (hashes < end && isSpaceChar(line[hashes - 1])) {
    end = hashes;
    while (end > level && isSpaceChar(line[end - 1])) end--;
  }
  let start = level;
  while (start < end && isSpaceChar(line[start])) start++;
  return start < end ? { level, text: line.slice(start, end) } : null;
}

const headingOf = atxHeading;

/** A setext underline: `===` (level 1) or `---` (level 2), up to three spaces in front. */
const SETEXT_RE = /^ {0,3}(=+|-+)[ \t]*\r?$/;

/** A list item: `- `, `* `, `+ `, `1. `, `1) ` (or the marker alone). */
const LIST_ITEM_RE = /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:[ \t]|\r?$)/;
/** A thematic break (`***`, `- - -`). */
const RULE_RE = /^ {0,3}(?:([-*_])[ \t]*){3,}\r?$/;
/** The delimiter row of a table (`|---|:-:|`, `--|--`): only these characters (one class, linear) and a "-". */
const isTableDelimiter = (line: string) => /^[ \t|:-]+\r?$/.test(line) && line.includes('-') && line.includes('|');

/** Cells of a table row: unescaped "|" between them, a leading and a trailing one left out. */
function tableCells(line: string): number {
  const t = line.trim();
  let cells = 1;
  for (let i = 0; i < t.length; i++) {
    if (t[i] === '\\') i++;
    else if (t[i] === '|' && i > 0 && i < t.length - 1) cells++;
  }
  return cells;
}

/**
 * The headings of a note by line: ATX (`## Titel`) and setext (`Titel` with `===` or `---` below it, like Obsidian and
 * CommonMark – `---` right under a paragraph line is a heading, not a rule; Q-142). A setext heading is on the line of
 * its text. Only lines of a real paragraph are setext text (Q-149): not a table, a list item and its continuation, a
 * quote and its lazy lines, an HTML block, a footnote, an indented code block, `$$` math or a `%%` comment – they run
 * to the next blank line (lists: while the lines after it stay indented). One pass over the lines.
 */
export function headingLines(lines: string[], mask: boolean[]): ({ level: number; text: string } | null)[] {
  const out: ({ level: number; text: string } | null)[] = lines.map(() => null);
  // Start of the running paragraph (its lines may form the setext heading's text), or -1.
  let para = -1;
  // A block that runs to the next blank line (table, quote, HTML, footnote) or a list.
  let container: 'block' | 'list' | null = null;
  // An open `$$` or `%%` block.
  let fenced: '$$' | '%%' | null = null;
  let prevBlank = true;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const blank = !line.trim();
    if (mask[i] || fenced) {
      if (!mask[i] && line.includes(fenced!)) fenced = null;
      para = -1;
      prevBlank = false;
      continue;
    }
    if (blank) {
      para = -1;
      if (container === 'block') container = null;
      prevBlank = true;
      continue;
    }
    const wasBlank = prevBlank;
    prevBlank = false;
    const atx = headingOf(line);
    if (atx) {
      out[i] = atx;
      para = -1;
      // A block (HTML, table, quote, footnote) goes on to the blank line: no setext heading below in it either.
      if (container !== 'block') container = null;
      continue;
    }
    const indent = /^[ \t]*/.exec(line)![0].replace(/\t/g, '    ').length;
    if (container === 'list') {
      // Items, indented lines and lazy lines (no blank line before) belong to the list.
      if (LIST_ITEM_RE.test(line) || indent >= 2 || !wasBlank) continue;
      container = null;
    }
    if (container === 'block') continue;
    const trimmed = line.trim();
    if (trimmed.startsWith('$$') || trimmed.startsWith('%%')) {
      const mark = trimmed.slice(0, 2) as '$$' | '%%';
      if (!trimmed.slice(2).includes(mark)) fenced = mark;
      para = -1;
      continue;
    }
    if (para >= 0) {
      // A table: the header row (a "|" in it) and its delimiter row.
      if (i === para + 1 && isTableDelimiter(line) && tableCells(line) === tableCells(lines[para])) {
        container = 'block';
        para = -1;
        continue;
      }
      const setext = SETEXT_RE.exec(line);
      if (setext) {
        out[para] = { level: setext[1][0] === '=' ? 1 : 2, text: lines.slice(para, i).map((l) => l.trim()).join(' ') };
        para = -1;
        continue;
      }
    }
    if (LIST_ITEM_RE.test(line) && !RULE_RE.test(line)) {
      container = 'list';
      para = -1;
    } else if (/^ {0,3}(?:>|<|\[\^[^\]\n]*\]:)/.test(line)) {
      // A quote, an HTML block, a footnote: to the next blank line (an HTML block of type 7 cannot interrupt a
      // paragraph, but none of them is setext text).
      container = 'block';
      para = -1;
    } else if (RULE_RE.test(line)) para = -1;
    else if (para < 0) para = indent >= 4 ? -1 : i;
  }
  return out;
}

/** Line (0-based) of `heading` (also nested: "A#B") or of a block (`^id`) in a note, else null. */
export function findSubpathLine(source: string, subpath: string): number | null {
  const lines = source.split('\n');
  const mask = codeMask(lines);
  const sub = subpath.trim();
  if (sub.startsWith('^')) {
    const id = sub.slice(1).toLowerCase();
    for (let i = 0; i < lines.length; i++) if (!mask[i] && BLOCK_ID_RE.exec(lines[i])?.[1].toLowerCase() === id) return i;
    return null;
  }
  const heads = headingLines(lines, mask);
  // "A#B": B under A, like Obsidian – each part searched after the previous one, on a deeper level. Headings compare by
  // headingKey (Q-177: "Teil 1.2" is not "Teil 12", "x y" not "x-y").
  const parts = sub.split('#').map(headingKey).filter(Boolean);
  if (!parts.length) return null;
  let part = 0;
  let level = 0;
  for (let i = 0; i < lines.length; i++) {
    const h = heads[i];
    if (!h || h.level <= level || headingKey(h.text) !== parts[part]) continue;
    level = h.level;
    if (++part === parts.length) return i;
  }
  // Nothing matches by Obsidian's rule: links written in the slug style of earlier versions (`#erste-schritte`,
  // `#teil-12` for "Teil 1.2") keep working by the former comparison – each part after the previous one.
  let from = 0;
  let found: number | null = null;
  for (const slug of sub.split('#').map(legacySlug).filter(Boolean)) {
    found = null;
    for (let i = from; i < lines.length && found === null; i++) if (heads[i] && legacySlug(heads[i]!.text) === slug) found = i;
    if (found === null) return null;
    from = found + 1;
  }
  return found;
}

/**
 * The part of a note a subpath embeds, like Obsidian: a heading with everything up to the next heading of the same or
 * a higher level, or a block (`^id`: the paragraph or list item with its children, without the id). Null if missing.
 */
export function extractSection(source: string, subpath: string): string | null {
  const at = findSubpathLine(source, subpath);
  if (at === null) return null;
  const lines = source.split('\n');
  const mask = codeMask(lines);
  const heads = headingLines(lines, mask);
  if (!subpath.trim().startsWith('^')) {
    const level = heads[at]!.level;
    let end = at + 1;
    for (; end < lines.length; end++) {
      const h = heads[end];
      if (h && h.level <= level) break;
    }
    // Trailing line breaks by a loop (`/\n*$/` is quadratic on long runs of them).
    let text = lines.slice(at, end).join('\n');
    let cut = text.length;
    while (cut > 0 && text[cut - 1] === '\n') cut--;
    text = text.slice(0, cut) + '\n';
    return text;
  }
  const strip = (l: string) => l.replace(BLOCK_ID_RE, '');
  // "^id" alone on a line refers to the block above it.
  let line = at;
  if (/^\s*\^[A-Za-z0-9-]+\s*$/.test(lines[at])) {
    line = at - 1;
    while (line >= 0 && !lines[line].trim()) line--;
    if (line < 0) return '';
  }
  const item = /^(\s*)(?:[-*+]|\d+[.)])\s/.exec(lines[line]);
  let start = line;
  let end = line + 1;
  if (item) {
    // The list item and its (more indented) children.
    const indent = item[1].length;
    while (end < lines.length && lines[end].trim() && /^\s*/.exec(lines[end])![0].length > indent) end++;
  } else {
    while (start > 0 && lines[start - 1].trim() && !headingOf(lines[start - 1])) start--;
    while (end < lines.length && lines[end].trim() && !headingOf(lines[end])) end++;
  }
  return lines
    .slice(start, end)
    .map(strip)
    .filter((l) => !/^\s*\^[A-Za-z0-9-]+\s*$/.test(l))
    .join('\n')
    .trimEnd();
}

/** Tags like #project or #area/sub. Must contain at least one non-digit (Obsidian rule). */
export const TAG_RE = /(^|[\s(])#([\p{L}\p{N}_\-/]*[\p{L}_\-/][\p{L}\p{N}_\-/]*)/gu;

/**
 * The text with link targets blanked out (same length, offsets stay): Markdown link targets `[x](#Abschnitt)`,
 * `[x](<a b.md#Teil>)`, autolinks `<https://…#x>`, bare URLs and reference definitions. A "#" in there is no tag
 * (Q-61).
 */
export function maskLinkTargets(text: string): string {
  // Most targets hold no line break: then spaces of the same length (no replace per character, 2.19).
  const blank = (s: string) => (s.includes('\n') ? s.replace(/[^\n]/g, ' ') : ' '.repeat(s.length));
  // [x](target "title"), 'title' or (title), the target also in <…> or after spaces: all up to the closing ")" –
  // read by the linear scanner of the Markdown links (S-65: the former pattern backtracked quadratically on long
  // runs of white space after "](" or on many "](<").
  let withTargets = '';
  let at = 0;
  for (let i = text.indexOf(']('); i >= 0; i = text.indexOf('](', i + 1)) {
    if (i + 2 < at) continue;
    const tail = linkTail(text, i + 2);
    if (!tail) continue;
    withTargets += text.slice(at, i + 2) + blank(text.slice(i + 2, tail.end - 1));
    at = tail.end - 1;
    i = at - 1;
  }
  withTargets += text.slice(at);
  const masked = withTargets
    // Autolinks and bare URLs; the scheme starts where no scheme character stands before it (one start per run,
    // linear also for "a.a.a.a…").
    .replace(/<[a-z][a-z0-9+.-]*:[^<>\s]*>/gi, blank)
    .replace(/(?<![a-z0-9+.-])[a-z][a-z0-9+.-]*:\/\/[^\s<>]*/gi, blank);
  // Reference definitions start a block: at the start, after a blank line, a heading or another definition (in a
  // running paragraph "[r]: #x" is text, and #x a tag).
  const lines = masked.split('\n');
  let prev: 'block' | 'text' = 'block';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // Footnotes (`[^1]: siehe #wichtig`) are text: tags in them count (Q-151).
    const def = prev === 'block' ? /^([ \t]{0,3}\[(?!\^)[^\]\n]+\]:[ \t]*)(.*)$/.exec(line) : null;
    if (def) {
      lines[i] = def[1] + blank(def[2]);
      prev = 'block';
    } else prev = !line.trim() || /^[ \t]{0,3}#{1,6}(\s|$)/.test(line) ? 'block' : 'text';
  }
  return lines.join('\n');
}

export type LinkResolver = (target: string, fromPath?: string) => string | null;

/**
 * Keys of paths and link targets: first lower case only (as before), then also in Unicode form NFC. Files named outside
 * the app (Finder, SMB) are often in NFD ("Käse" as "a" + combining diaeresis), links typed in the editor in NFC – both
 * mean the same file (Q-70). The NFC pass only runs when the first finds nothing, so no existing resolution changes.
 */
const LINK_KEYS = [(s: string) => s.toLowerCase(), (s: string) => s.normalize('NFC').toLowerCase()];

/**
 * Obsidian-compatible link resolution:
 *  1. exact vault path (with or without ".md")
 *  2. relative to the linking note's folder
 *  3. shortest path whose file name matches
 * Compared case-insensitively and regardless of the Unicode form (NFC/NFD); the result is the path as it is.
 */
export function createLinkResolver(paths: Iterable<string>): LinkResolver {
  const all = [...paths];
  // The NFC pass is built on first need (most links resolve in the first).
  const passes: (LinkResolver | undefined)[] = [];
  return (rawTarget, fromPath) => {
    for (let i = 0; i < LINK_KEYS.length; i++) {
      const hit = (passes[i] ??= resolverWith(all, LINK_KEYS[i]))(rawTarget, fromPath);
      if (hit) return hit;
    }
    return null;
  };
}

function resolverWith(all: string[], linkKey: (s: string) => string): LinkResolver {
  const exact = new Map<string, string>();
  const byName = new Map<string, string[]>();
  const keys: string[] = [];
  for (const p of all) {
    const lower = linkKey(p);
    keys.push(lower);
    exact.set(lower, p);
    if (isMarkdown(p)) exact.set(lower.slice(0, -3), p);
    const names = [linkKey(basename(p))];
    if (isMarkdown(p)) names.push(linkKey(noteTitle(p)));
    for (const n of names) {
      const list = byName.get(n) ?? [];
      list.push(p);
      byName.set(n, list);
    }
  }
  for (const list of byName.values()) list.sort((a, b) => a.split('/').length - b.split('/').length || a.length - b.length);

  return (rawTarget, fromPath) => {
    const target = rawTarget.replace(/^\/+/, '').trim();
    if (!target) return fromPath ?? null;
    const lower = linkKey(target);
    const fromFolder = fromPath ? linkKey(fromPath.slice(0, Math.max(0, fromPath.lastIndexOf('/')))) : '';
    // "./x" and "../x" (link format "relative"): only relative to the linking note, never out of the vault.
    if (/(^|\/)\.\.?\//.test(lower)) {
      const rel = resolveRelative(fromFolder, lower);
      return rel === null ? null : (exact.get(rel) ?? null);
    }
    const direct = exact.get(lower);
    if (direct) return direct;
    if (fromPath && fromPath.includes('/')) {
      // The keys are lower case: the folder too (Q-56: "Ordner/Sub" never matched before).
      const hit = exact.get(`${fromFolder}/${lower}`);
      if (hit) return hit;
    }
    if (!lower.includes('/')) {
      return byName.get(lower)?.[0] ?? null;
    }
    // Partial path ("Sub/Note") → match by suffix.
    const suffix = '/' + lower;
    const candidates = all.filter((_, i) => keys[i].endsWith(suffix) || keys[i].endsWith(suffix + '.md'));
    candidates.sort((a, b) => a.length - b.length);
    return candidates[0] ?? null;
  };
}

/**
 * A base embedded alone on a line: `![[x.base#View]]`, or as a Markdown embed `![](x.base#View)`, `![](<x y.base>)`,
 * `![](x%20y.base)` (decoded; resolved like a wikilink, relative to the note).
 */
export function baseEmbedLine(text: string): { path: string; view?: string } | null {
  const wiki = /^\s*!\[\[([^\]|#]+\.base)(?:#([^\]|]+))?(?:\|[^\]]*)?\]\]\s*$/.exec(text);
  if (wiki) return { path: wiki[1].trim(), view: wiki[2]?.trim() || undefined };
  const md = /^\s*!\[[^\]\n]*\]\((?:<([^>\n]+)>|([^)\s]+))(?:\s+"[^"\n]*")?\)\s*$/.exec(text);
  if (!md) return null;
  const href = md[1] ?? md[2];
  const hash = href.indexOf('#');
  const decode = (s: string) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  };
  const path = decode(hash >= 0 ? href.slice(0, hash) : href).trim();
  if (!/\.base$/.test(path)) return null;
  return { path, view: hash >= 0 ? decode(href.slice(hash + 1)).trim() || undefined : undefined };
}

/** `rel` ("../A/x.png") against `folder`; null when it leaves the vault. */
function resolveRelative(folder: string, rel: string): string | null {
  const out = folder ? folder.split('/') : [];
  for (const seg of rel.split('/')) {
    if (seg === '..') {
      if (!out.length) return null;
      out.pop();
    } else if (seg !== '.' && seg !== '') out.push(seg);
  }
  return out.join('/');
}

export interface ImageSize {
  /** Text in front of the size (alt text / alias), or null. */
  alt: string | null;
  width: number;
  height: number | null;
}

/**
 * Size suffix of an image embed like Obsidian: `![[x.png|300]]`, `![[x.png|300x200]]`, `![[x.png|Alt|300]]`
 * (`label` is the alias) and `![Alt|300](x.png)` (`label` is the alt text). A Markdown image whose alt text is only a
 * size (`![300](x.png)`, `![300x100](x.png)`) is scaled too, like in Obsidian (Q-179); `markdownAlt` is kept for the
 * callers and reads the same.
 */
export function parseImageSize(label: string | null | undefined, markdownAlt = false): ImageSize | null {
  void markdownAlt;
  if (!label) return null;
  // In tables the pipe is escaped (`Alt\|300`).
  const m = /^(?:(.*?)\\?\|)?\s*(\d+)(?:x(\d+))?\s*$/s.exec(label);
  if (!m) return null;
  return { alt: m[1] !== undefined ? m[1].trim() || null : null, width: Number(m[2]), height: m[3] ? Number(m[3]) : null };
}

/**
 * Alt text of an image whose alt text is only a size (`![300](Fotos/Urlaub%201.png)` → "Urlaub 1"): the file name
 * without its type, decoded (Q-179; before, the image had alt="").
 */
export function imageAltFromHref(href: string): string {
  const path = href.replace(/^<|>$/g, '').split(/[?#]/)[0];
  let name = path.slice(path.lastIndexOf('/') + 1);
  try {
    name = decodeURIComponent(name);
  } catch {
    /* as written */
  }
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

/** File types a link target may name (Obsidian's attachments and text files); any other "." is part of the name. */
const FILE_EXTENSIONS = new Set([
  ...TEXT_EXTENSIONS,
  ...['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif', 'heic', 'tif', 'tiff', 'ico'],
  'pdf',
  ...['mp3', 'wav', 'm4a', 'ogg', 'oga', 'opus', 'flac', '3gp', 'aac'],
  ...['mp4', 'webm', 'ogv', 'mov', 'mkv', 'm4v'],
]);

/**
 * Path a new note gets when a dangling link is followed: like Obsidian, a bare name goes to the folder for new notes
 * (vault setting, "" = vault root), a link with a path keeps its path.
 */
export function pathForNewNote(target: string, folder = ''): string {
  const t = target.trim().replace(/^\/+/, '');
  // Only a known file type is an extension ("Protokoll 1.2" becomes "Protokoll 1.2.md", like Obsidian).
  const file = FILE_EXTENSIONS.has(extname(t).toLowerCase()) ? t : `${t}.md`;
  const dir = folder.replace(/^\/+|\/+$/g, '');
  return dir && !file.includes('/') ? `${dir}/${file}` : file;
}

/** Punctuation Obsidian reads as a space when it compares a heading with the heading part of a link. */
const HEADING_PUNCTUATION = /[!"#$%&()*+,.:;<=>?@^`{|}~/[\]\\\r\n]/g;

/**
 * A heading as Obsidian compares it with the heading part of a link (Q-177): punctuation like `. # * [ ] :` read as a
 * space, runs of white space as one, ends trimmed, case ignored – "**Teil** 1.2" is "teil 1 2", "Teil 12" stays
 * "teil 12" and "x-y" is not "x y". Formatting marks (`*`, `==`, `` ` ``) fall away like that.
 */
export function headingKey(text: string): string {
  // NFC: a link typed in another Unicode form ("é" as e + accent) finds its heading too, like files (Q-70).
  return text.normalize('NFC').replace(HEADING_PUNCTUATION, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * The heading slug of versions before 2.18.3 (punctuation dropped, spaces as "-"): only a fallback for links written in
 * that style, when no heading matches by headingKey (Q-177).
 */
export function legacySlug(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-');
}

/**
 * Anchor id of a heading (reading view, export): its headingKey with "-" for the spaces, so headings Obsidian tells
 * apart by number ("Teil 1.2" → "teil-1-2", "Teil 12" → "teil-12") get different ids (Q-177). The id comes from the
 * rendered text ("_x_" is "x" there), a link from the source: "_" counts as a space here, like "*".
 */
export function slugifyHeading(text: string): string {
  return headingKey(text.replace(/_/g, ' ')).replace(/ /g, '-');
}

/**
 * A link into another vault: `[[Vault:Folder/Note]]` (`[[Vault:]]` = the vault itself). The prefix before the first
 * colon only counts when it names one of the given vaults (case-insensitive); Obsidian allows no colon in file names.
 */
export function splitVaultTarget(target: string, vaultNames: Iterable<string>): { vault: string; path: string } | null {
  const i = target.indexOf(':');
  if (i <= 0) return null;
  const prefix = target.slice(0, i).trim().toLowerCase();
  for (const name of vaultNames) {
    if (name.trim().toLowerCase() === prefix) return { vault: name, path: target.slice(i + 1).trim().replace(/^\/+/, '') };
  }
  return null;
}

/** `obsidian://open?vault=Name&file=Folder%2FNote` as a vault link target ("Name:Folder/Note"), else null. */
export function obsidianUriTarget(href: string): string | null {
  const m = /^obsidian:\/\/open\/?\?(.*)$/i.exec(href.trim());
  if (!m) return null;
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(m[1]);
  } catch {
    return null;
  }
  const vault = params.get('vault')?.trim();
  if (!vault) return null;
  return `${vault}:${(params.get('file') ?? '').trim()}`;
}
