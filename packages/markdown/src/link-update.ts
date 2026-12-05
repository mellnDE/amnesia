import { basename, dirname, isMarkdown, noteTitle } from '@vault/shared';
import { parseDocument, visit as visitYaml } from 'yaml';
import { WIKILINK_RE, createLinkResolver, type LinkResolver } from './links.js';
import { markdownLinks, markdownLinksAndDefinitions, maskCode, type MdLink } from './md-links.js';
import { frontmatterLength } from './metadata.js';

export type LinkFormat = 'shortest' | 'relative' | 'absolute';

/** Relative path from a folder to a vault path ("../Other/Note.md"). */
export function relativePath(fromFolder: string, to: string): string {
  const a = fromFolder ? fromFolder.split('/') : [];
  const b = to.split('/');
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
  return [...a.slice(i).map(() => '..'), ...b.slice(i)].join('/');
}

/** Resolves "./" and "../" against a folder ("A/B" + "../C.md" → "A/C.md"). */
function joinRelative(folder: string, rel: string): string {
  const out = folder ? folder.split('/') : [];
  for (const seg of rel.split('/')) {
    if (seg === '..') out.pop();
    else if (seg !== '.' && seg !== '') out.push(seg);
  }
  return out.join('/');
}

/**
 * Text of a new wikilink to `target` (notes without ".md"), like Obsidian's "New link format":
 * shortest unambiguous name, path relative to the linking note, or full vault path.
 */
export function wikilinkText(target: string, fromPath: string, allPaths: readonly string[], format: LinkFormat): string {
  const strip = (p: string) => (isMarkdown(p) ? p.slice(0, -3) : p);
  if (format === 'absolute') return strip(target);
  if (format === 'relative') return strip(relativePath(dirname(fromPath), target));
  const name = isMarkdown(target) ? noteTitle(target) : basename(target);
  return (nameCounts(allPaths).get(name.toLowerCase()) ?? 0) <= 1 ? name : strip(target);
}

/** How many files carry each link name (lower case), once per file list (it was counted anew for every link). */
const nameCountCache = new WeakMap<readonly string[], { length: number; counts: Map<string, number> }>();
function nameCounts(allPaths: readonly string[]): Map<string, number> {
  const cached = nameCountCache.get(allPaths);
  // The length guards against a list changed in place.
  if (cached && cached.length === allPaths.length) return cached.counts;
  const counts = new Map<string, number>();
  for (const p of allPaths) {
    const n = (isMarkdown(p) ? noteTitle(p) : basename(p)).toLowerCase();
    counts.set(n, (counts.get(n) ?? 0) + 1);
  }
  nameCountCache.set(allPaths, { length: allPaths.length, counts });
  return counts;
}

/**
 * Href of a Markdown link like Obsidian writes it: spaces and the characters that would end or break the link
 * are percent-encoded, letters such as umlauts and `& + , ; = @ $` stay readable. Obsidian decodes a link target like
 * `decodeURI`: `%26 %2B %2C %3B %3D %40 %24` stay as they are and find no file (Q-172), so they are never encoded.
 */
export function encodeHref(path: string): string {
  return path.replace(/[%\s()<>[\]#^|`]/g, (c) =>
    [...new TextEncoder().encode(c)].map((b) => '%' + b.toString(16).toUpperCase().padStart(2, '0')).join(''),
  );
}

/** A target that starts like a URL scheme (`Todo:Heute.md`): read as a link out of the vault, not as a file. */
export const SCHEME_LIKE = /^[a-z][a-z0-9+.-]*:/i;

/**
 * Href of a new Markdown link (relative unless absolute is wanted), encoded like Obsidian (Q-172). A name that would
 * read as a URL scheme gets "./" (relative) or "/" (vault path) in front – `%3A` stays encoded for Obsidian (decodeURI).
 */
export function markdownHref(target: string, fromPath: string, format: LinkFormat): string {
  const href = encodeHref(format === 'absolute' ? target : relativePath(dirname(fromPath), target));
  return SCHEME_LIKE.test(href) ? (format === 'absolute' ? '/' : './') + href : href;
}

/** Characters a wikilink target cannot carry (they end the target or start a heading/block part). */
export const WIKILINK_UNSAFE = /[#^[\]|]/;

/**
 * Markdown link (or embed) to `target` for names a wikilink cannot carry: `[Ziel#1](Ziel%231.md)`, with the
 * heading as fragment (`#Teil%20A`, block ids `#^id`) and the alias as text; image sizes stay `![name|300](…)`.
 * In a table row (`table`) a "|" in the text is escaped as `\|` (Q-138), else it would end the cell.
 */
export function markdownLinkTo(target: string, fromPath: string, format: LinkFormat, embed: boolean, heading?: string, alias?: string, table = false): string {
  const name = isMarkdown(target) ? noteTitle(target) : basename(target);
  const escapeText = (s: string) => s.replace(table ? /[[\]|]/g : /[[\]]/g, (c) => '\\' + c);
  // An alias of a table row comes with its pipes escaped (`Alt\|300`): escaped once, not twice.
  if (table && alias !== undefined) alias = alias.replace(/\\\|/g, '|');
  const size = alias !== undefined && /^\d+(x\d+)?$/.test(alias.trim());
  let text = alias !== undefined && !(embed && size) ? alias : name + (heading !== undefined ? ` > ${heading}` : '');
  if (embed && size) text = `${name}|${alias!.trim()}`;
  const frag = heading !== undefined ? '#' + encodeHref(heading).replace(/%5E/g, '^') : '';
  return `${embed ? '!' : ''}[${escapeText(text)}](${markdownHref(target, fromPath, format === 'absolute' ? 'absolute' : 'relative')}${frag})`;
}

export interface LinkRewrite {
  /** Old path of the linking note (for resolving its links before the move). */
  oldPath: string;
  /** Path of the linking note now. */
  newPath: string;
  /** Old target path → new target path. */
  moved: ReadonlyMap<string, string>;
  /** Resolver over the file list before the move. */
  resolveOld: LinkResolver;
  /** File list after the move (for shortest names). */
  allPaths: readonly string[];
  format: LinkFormat;
}

/**
 * Resolver over a file list after a move, once per list (Q-150: one per moved note took ~33 ms at 20 000 paths, a
 * folder of 1000 notes half a minute). The caller passes the same `allPaths` array for all notes of one operation.
 */
const resolversAfter = new WeakMap<readonly string[], LinkResolver>();
export function resolverAfter(paths: readonly string[]): LinkResolver {
  let r = resolversAfter.get(paths);
  if (!r) resolversAfter.set(paths, (r = createLinkResolver(paths)));
  return r;
}

/** A path written relative to the note ("./x", "../x", also "a/../x"), like the resolver reads it. */
const RELATIVE = /(^|\/)\.\.?\//;

/** The name a short link finds a file by (note title or file name), compared like the resolver does. */
export const linkName = (path: string) => (isMarkdown(path) ? noteTitle(path) : basename(path)).normalize('NFC').toLowerCase();

/**
 * Link names that renamed files carry now and did not before (Q-173): a short link to another file of that name
 * becomes ambiguous and gets its path, like Obsidian writes it (`[[Projekt]]` → `[[A/Projekt]]`). Once per operation.
 */
const takenCache = new WeakMap<ReadonlyMap<string, string>, Set<string>>();
export function namesTaken(moved: ReadonlyMap<string, string>): Set<string> {
  let taken = takenCache.get(moved);
  if (!taken) {
    taken = new Set();
    for (const [from, to] of moved) if (linkName(from) !== linkName(to)) taken.add(linkName(to));
    takenCache.set(moved, taken);
  }
  return taken;
}

/**
 * Names (link name and file name, lower case) the moved files carry after the move, once per operation: only a short
 * link to one of them can find another file now or have become ambiguous (Q-173) – the others need no resolving.
 */
const newNamesCache = new WeakMap<ReadonlyMap<string, string>, Set<string>>();
function newNames(moved: ReadonlyMap<string, string>): Set<string> {
  let names = newNamesCache.get(moved);
  if (!names) {
    names = new Set();
    for (const to of moved.values()) names.add(linkName(to)).add(basename(to).normalize('NFC').toLowerCase());
    newNamesCache.set(moved, names);
  }
  return names;
}

/** Whether the short link text `link` (no "/") is a name a moved file carries now (see newNames). */
export function mayClash(moved: ReadonlyMap<string, string>, link: string): boolean {
  const n = link.trim().normalize('NFC').toLowerCase();
  const names = newNames(moved);
  return names.has(n) || (n.endsWith('.md') && names.has(n.slice(0, -3)));
}

interface Edit {
  from: number;
  to: number;
  insert: string;
}

/** Edits applied (from the end back, an edit overlapping a later one is left out); null when nothing changes. */
function applyEdits(content: string, edits: Edit[]): string | null {
  if (!edits.length) return null;
  // Applied from the end back (offsets stay): target ranges never overlap one another, but a link around an image
  // starts before the image and has its target behind it. An edit overlapping a later one (a wikilink written as
  // a Markdown target) is left out.
  edits.sort((a, b) => b.from - a.from);
  const kept: Edit[] = [];
  let limit = Infinity;
  for (const e of edits) {
    if (e.to > limit) continue;
    kept.push(e);
    limit = e.from;
  }
  // Put together in one pass (slicing the whole text per edit was quadratic for many links).
  let out = '';
  let at = 0;
  for (let i = kept.length - 1; i >= 0; i--) {
    out += content.slice(at, kept[i].from) + kept[i].insert;
    at = kept[i].to;
  }
  out += content.slice(at);
  return out === content ? null : out;
}

/** One rewrite of a note: the request and what is computed once for all its links. */
interface Rewriter {
  r: LinkRewrite;
  noteMoved: boolean;
  taken: Set<string>;
  shortText: Map<string, string>;
}

/**
 * Where a link that found `old` before should point now, or null to leave it: the new place of a moved file; when the
 * note moved, a relative link anew and another one when it no longer finds its file from the new place (a name that
 * is not unique, resolved in the note's folder before). A short link (a bare name) to a file that did not move gets
 * the path when a renamed file now carries its name too, or when it would now find another file (Q-173).
 */
function nextTarget(w: Rewriter, old: string, link: string, relative: boolean): string | null {
  const next = w.r.moved.get(old);
  if (next) return next;
  const stays = () => resolverAfter(w.r.allPaths)(link, w.r.newPath) === old;
  if (!relative && !link.includes('/') && mayClash(w.r.moved, link) && (w.taken.has(linkName(old)) || !stays())) return old;
  if (!w.noteMoved) return null;
  return relative || !stays() ? old : null;
}

/**
 * The wikilinks of `masked` (code blanked out, same length as `text`) rewritten: edits in `text`. `inTableRow(at)` says
 * whether the link at `at` sits in a table row (asked in order, only for names a wikilink cannot carry).
 */
function wikilinkEdits(w: Rewriter, text: string, masked: string, inTableRow: (at: number) => boolean): Edit[] {
  const edits: Edit[] = [];
  const r = w.r;
  for (const m of masked.matchAll(new RegExp(WIKILINK_RE.source, 'g'))) {
    const from = m.index!;
    const whole = m[0];
    // Code inside the link (masked): not a link of the note.
    if (text.slice(from, from + whole.length) !== whole) continue;
    const [, bang, target, rawHeading, alias] = m as unknown as [string, string, string, string | undefined, string | undefined];
    // `[[Ziel\\|Alias]]` / `[[Ziel#Teil\\|Alias]]` in a table: the backslash escapes the pipe and stays in front of it;
    // it is no part of the name or the heading (Q-138).
    const escaped = alias !== undefined && (rawHeading !== undefined ? rawHeading.endsWith('\\') : target.endsWith('\\'));
    const heading = escaped && rawHeading !== undefined ? rawHeading.slice(0, -1) : rawHeading;
    const t = (escaped && rawHeading === undefined ? target.slice(0, -1) : target).trim();
    if (!t) continue;
    const old = r.resolveOld(t, r.oldPath);
    if (!old) continue;
    const relative = RELATIVE.test(t);
    const next = nextTarget(w, old, t, relative);
    if (!next) continue;
    let linkText: string;
    if (relative) {
      // Relative stays relative (Q-133): "./" in front unless it goes up; ".md" only when it was written.
      const rel = relativePath(dirname(r.newPath), next);
      const shown = isMarkdown(next) && !/\.md$/i.test(t) ? rel.slice(0, -3) : rel;
      linkText = shown.startsWith('../') ? shown : './' + shown;
    } else {
      // Once per target (it looks through all paths for the shortest name).
      linkText = w.shortText.get(next) ?? wikilinkText(next, r.newPath, r.allPaths, r.format);
      w.shortText.set(next, linkText);
      // A short name that finds another file (a file of that name in the vault root, the target in the note's folder):
      // "./" makes it relative (Q-173). For a file that did not move, only another case of the same name is no change
      // ("[[Projekt|al]]" stays, not "[[projekt|al]]").
      if (!linkText.includes('/')) {
        if (resolverAfter(r.allPaths)(linkText, r.newPath) !== next) linkText = './' + linkText;
        else if (next === old && linkText.toLowerCase() === t.toLowerCase()) continue;
      }
    }
    // A name with "#", "^", "[" or "]" cannot be the target of a wikilink ("[[Ziel#1]]" would link to the
    // heading "1" of "Ziel"): a Markdown link with an encoded target instead (Q-69); in a table row with "|" escaped.
    const insert = WIKILINK_UNSAFE.test(linkText)
      ? markdownLinkTo(next, r.newPath, relative ? 'relative' : r.format, bang === '!', heading, alias, escaped || inTableRow(from))
      : `${bang}[[${linkText}${heading !== undefined ? '#' + heading : ''}${escaped ? '\\' : ''}${alias !== undefined ? '|' + alias : ''}]]`;
    if (insert !== whole) edits.push({ from, to: from + whole.length, insert });
  }
  return edits;
}

const decodeOr = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** The new target of a Markdown link (or reference definition) in `text`, or null to keep it. */
function markdownLinkEdit(w: Rewriter, text: string, l: MdLink): Edit | null {
  const r = w.r;
  // `<Ziel neu.md>`: written unencoded in angle brackets, and kept that way.
  const angle = l.angle;
  const href = text.slice(l.hrefFrom, l.hrefTo);
  if (href !== l.href) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('#')) return null;
  const hash = href.indexOf('#');
  const pathPart = hash >= 0 ? href.slice(0, hash) : href;
  const frag = hash >= 0 ? href.slice(hash) : '';
  const decoded = decodeOr(pathPart);
  const absolute = decoded.startsWith('/');
  const relative = !absolute && RELATIVE.test(decoded);
  const old = r.resolveOld(relative ? joinRelative(dirname(r.oldPath), decoded) : decoded, r.oldPath);
  if (!old) return null;
  let target = r.moved.get(old);
  // Q-173: a bare name whose file a renamed file now shares its name with (or that now finds another file).
  if (!target && !absolute && !decoded.includes('/') && mayClash(r.moved, decoded) && (w.taken.has(linkName(old)) || resolverAfter(r.allPaths)(decoded, r.newPath) !== old)) target = old;
  if (!target && !(w.noteMoved && !absolute)) return null;
  const next = target ?? old;
  let nextHref = markdownHref(next, r.newPath, absolute ? 'absolute' : 'relative');
  // A short name that would find another file now (a new file of that name in the vault root): "./" (Q-173).
  if (!absolute && !nextHref.includes('/') && resolverAfter(r.allPaths)(decodeOr(nextHref), r.newPath) !== next) nextHref = './' + nextHref;
  // In <…> the name stays readable, except "#" (it would start the heading part).
  const value = (absolute && !nextHref.startsWith('/') ? '/' : '') + (angle ? decodeOr(nextHref).replace(/#/g, '%23') : nextHref);
  // The same target written another way (`Caf%C3%A9.md`, `Smith%2C%20John.md`, another case of a file that did not
  // move) stays as written.
  if (value === pathPart || decodeOr(value) === decoded || (next === old && decodeOr(value).toLowerCase() === decoded.toLowerCase())) return null;
  return { from: l.hrefFrom, to: l.hrefTo, insert: value + frag };
}

/** The frontmatter block: where its YAML starts and the YAML itself, or null. */
const FRONTMATTER_YAML = /^---\r?\n(?:|([\s\S]*?)\r?\n)---(?:\r?\n|$)/;

/**
 * Links in the properties (Q-171, Q-176, Q-202): wikilinks and Markdown links in a text value. The values are read
 * with the YAML parser and written back with the quoting they had – a "'" in '…' doubled, in "…" escaped like JSON, a
 * plain value that changes gets "…" – so the frontmatter stays valid YAML (before, `'[[Rock'n'Roll]]'` or
 * `"[FZ \[1\]](…)"` broke all properties of the note). Block scalars (`|`, `>`) take the text as written. A change
 * after which the YAML would not parse is left out.
 */
function frontmatterEdits(w: Rewriter, content: string): Edit[] {
  const fm = FRONTMATTER_YAML.exec(content);
  const yaml = fm?.[1];
  if (!yaml || (!yaml.includes('[[') && !yaml.includes(']('))) return [];
  const base = content.indexOf('\n') + 1;
  const doc = parseDocument(yaml);
  if (doc.errors.length) return [];
  // Wikilinks and Markdown links anywhere in the text (Q-202): Obsidian reads a Markdown link only as the whole value
  // (Q-176), but a link we write there (a name a wikilink cannot carry, Q-69) must be found at the next rename again.
  const linkEdits = (text: string) => [...wikilinkEdits(w, text, text, () => false), ...markdownLinks(text).flatMap((l) => markdownLinkEdit(w, text, l) ?? [])];
  const edits: Edit[] = [];
  visitYaml(doc, {
    Scalar(key, node) {
      if (key === 'key' || typeof node.value !== 'string' || !node.range) return;
      const [from, to] = node.range;
      const source = yaml.slice(from, to);
      let insert: string | null;
      // Block scalars: the text as written (indented lines, no escapes).
      if (node.type === 'BLOCK_LITERAL' || node.type === 'BLOCK_FOLDED') insert = applyEdits(source, linkEdits(source));
      else {
        const next = applyEdits(node.value, linkEdits(node.value));
        // '…' only for one line: a line break there would have to be folded anew (a blank line is one), "…" keeps it.
        insert = next === null ? null : node.type === 'QUOTE_SINGLE' && !/[\n\r]/.test(next) ? `'${next.replace(/'/g, "''")}'` : JSON.stringify(next);
      }
      if (insert !== null && insert !== source) edits.push({ from, to, insert });
    },
  });
  const parses = (list: Edit[]) => {
    const next = applyEdits(yaml, list.map((x) => ({ ...x })));
    return next !== null && !parseDocument(next).errors.length;
  };
  // All changes at once (one parse, also for 50 000 values); should the YAML not parse with them, each is kept only
  // when it still parses with it – one value that cannot be written leaves the others (up to 200 checks, a parse each).
  let kept: Edit[] = [];
  if (edits.length && !parses(edits)) {
    if (edits.length <= 200) for (const e of edits) if (parses([...kept, e])) kept.push(e);
  } else kept = edits;
  return kept.map((e) => ({ from: base + e.from, to: base + e.to, insert: e.insert }));
}

/**
 * Rewrites links in a note after files were renamed or moved: wikilinks and embeds to a moved file
 * (heading and alias are kept), and Markdown links to a moved file or – when the note itself moved –
 * relative Markdown links. Relative wikilinks (`[[./Bild]]`, `[[../Ziel]]`) stay relative and are computed anew when
 * the note moved (Q-133); other wikilinks of a moved note only change when they would now resolve to another file.
 * Short links to a file whose name a renamed file now carries too get the path (Q-173). Reference definitions
 * (`[r]: Ziel.md`) count like Markdown links (Q-140), links in properties like Obsidian reads them (Q-171, Q-176).
 * Code blocks and inline code stay untouched; `%%` comments not (Obsidian rewrites links there too, Q-175). Returns
 * null when nothing changes.
 */
export function rewriteLinks(content: string, r: LinkRewrite): string | null {
  const w: Rewriter = { r, noteMoved: r.oldPath !== r.newPath, taken: namesTaken(r.moved), shortText: new Map() };
  // Links are found in the whole text with code masked like the index does (fences, inline code; same length): what
  // counts as a backlink is exactly what gets rewritten – also links over a line break and links with code in their
  // text or title. Positions come from the masked text, the text from the original. The frontmatter is read as YAML.
  const fmEnd = frontmatterLength(content);
  const masked = content.slice(0, fmEnd).replace(/[^\n]/g, ' ') + maskCode(content.slice(fmEnd), false);
  // Table rows, followed line by line up to the current wikilink (the matches come in order: linear, every line is read
  // at most three times). A row starts with "|" (also behind ">") or belongs to a table: a header row with a "|" and
  // a delimiter row below it, then rows up to a blank line (Q-151: rows without a leading "|").
  let scanned = 0;
  let inTable = false;
  let row = false;
  const lineAt = (from: number) => {
    const nl = content.indexOf('\n', from);
    return content.slice(from, nl < 0 ? content.length : nl).replace(/^[ \t>]*/, '');
  };
  const isDelimiter = (l: string) => /^[ \t|:-]+\r?$/.test(l) && l.includes('-') && l.includes('|');
  const startLine = (from: number) => {
    const line = lineAt(from);
    if (!line.trim()) inTable = false;
    else if (!inTable && line.includes('|')) {
      const nl = content.indexOf('\n', from);
      // A header row: the next line is the delimiter row; the delimiter row itself keeps the table going.
      if (nl >= 0 && isDelimiter(lineAt(nl + 1))) inTable = true;
    }
    row = inTable || line.startsWith('|');
  };
  startLine(0);
  const inTableRow = (at: number) => {
    for (; scanned < at; scanned++)
      if (content.charCodeAt(scanned) === 10) startLine(scanned + 1);
    return row;
  };
  const edits = [...frontmatterEdits(w, content), ...wikilinkEdits(w, content, masked, inTableRow)];
  // Markdown links by the linear scanner (S-65); targets with one level of parentheses (`Bild%20(1).png`, as
  // Obsidian writes them) and the link around an image count too, and reference definitions (Q-140).
  for (const l of markdownLinksAndDefinitions(masked)) {
    const e = markdownLinkEdit(w, content, l);
    if (e) edits.push(e);
  }
  return applyEdits(content, edits);
}
