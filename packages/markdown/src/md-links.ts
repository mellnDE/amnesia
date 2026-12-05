/**
 * Markdown links and images (`[text](ziel "Titel")`, `![](<Bild 1.png>)`) found by a scanner in linear time (S-65).
 * Regular expressions for them backtracked quadratically on crafted text (many `[`, `](`, or long runs of white
 * space); the scanner reads every character a bounded number of times:
 * - Openers `[` / `![` go on a stack that a `]` pops (one line; nesting like CommonMark, so an image inside a link –
 *   `[![Logo](logo.png)](Ziel.md)` – is the image and the link).
 * - The target after `](`: `<…>` (no `<` or line break inside) or bare with one level of balanced parentheses, as
 *   Obsidian writes them (`Bild%20(1).png`, also unencoded `[`/`]`); then an optional title `"…"`, `'…'` or `(…)`.
 */

export interface MdLink {
  /** Start (at `!` for an image) and end (after `)`) in the text. */
  from: number;
  to: number;
  embed: boolean;
  /** Link text as written (between the brackets). */
  label: string;
  /** Target as written, without the angle brackets of `<…>`. */
  href: string;
  /** Range of the target in the text (inside the angle brackets). */
  hrefFrom: number;
  hrefTo: number;
  angle: boolean;
}

/** A wikilink at the position (sticky; same shape as WIKILINK_RE in links.ts). */
const WIKILINK_AT = /\[\[[^\[\]\n|#]*(?:#[^\[\]\n|]*)?(?:\|[^\[\]\n]*)?\]\]/y;

const isSpace = (c: string | undefined) => c === ' ' || c === '\t' || c === '\n' || c === '\r';

/**
 * Parses the part after `](` starting at `p` (just behind the `(`): target, title, closing `)`. Returns the target's
 * range and the index after `)`, or null.
 */
export function linkTail(text: string, p: number): { hrefFrom: number; hrefTo: number; angle: boolean; end: number } | null {
  const n = text.length;
  let i = p;
  while (i < n && isSpace(text[i])) i++;
  let hrefFrom = i;
  let hrefTo = i;
  let angle = false;
  if (text[i] === '<') {
    angle = true;
    hrefFrom = ++i;
    while (i < n && text[i] !== '>' && text[i] !== '<' && text[i] !== '\n') i++;
    if (text[i] !== '>') return null;
    hrefTo = i++;
  } else {
    let depth = 0;
    for (; i < n; i++) {
      const c = text[i];
      if (c === '\\' && i + 1 < n && !isSpace(text[i + 1])) {
        i++;
        continue;
      }
      if (isSpace(c)) break;
      if (c === '(') {
        // One level of balanced parentheses (keeps the scan short: it ends at the second "(").
        if (depth === 1) return null;
        depth++;
      } else if (c === ')') {
        if (depth === 0) break;
        depth--;
      }
    }
    if (depth !== 0) return null;
    hrefTo = i;
  }
  // Title: only after white space (or right after an empty target).
  const before = i;
  while (i < n && isSpace(text[i])) i++;
  const q = text[i];
  if ((q === '"' || q === "'" || q === '(') && (i > before || hrefTo === hrefFrom)) {
    const close = q === '(' ? ')' : q;
    i++;
    // A quoted title may go over a line break, not over a blank line (CommonMark); "(…)" stays on its line. A
    // backslash escapes the next character (`"a\"b"`, Q-139).
    while (i < n && text[i] !== close && !(q === '(' && (text[i] === '(' || text[i] === '\n'))) {
      if (text[i] === '\\' && i + 1 < n && text[i + 1] !== '\n') {
        i += 2;
        continue;
      }
      if (text[i] === '\n') {
        let j = i + 1;
        while (text[j] === ' ' || text[j] === '\t') j++;
        if (j >= n || text[j] === '\n' || text[j] === '\r') return null;
      }
      i++;
    }
    if (text[i] !== close) return null;
    i++;
    while (i < n && isSpace(text[i])) i++;
  }
  if (text[i] !== ')') return null;
  return { hrefFrom, hrefTo, angle, end: i + 1 };
}

/**
 * The start of the line at `p`: its `>` markers, and whether it is blank (also only `>` markers), an ATX heading, or
 * starts a block that ends a paragraph before it (fence, list item). Reads only the line's start (white space and `>`
 * before the first other character, then a few characters), so the scan stays linear.
 */
function lineStart(text: string, p: number): { quote: number; blank: boolean; heading: boolean; block: boolean; indented: boolean } {
  const n = text.length;
  let i = p;
  let quote = 0;
  let col = 0;
  for (; i < n && (text[i] === ' ' || text[i] === '\t' || text[i] === '>'); i++) {
    if (text[i] === '>') quote++;
    else if (!quote) col += text[i] === '\t' ? 4 : 1;
  }
  const blank = i >= n || text[i] === '\n' || text[i] === '\r';
  const rest = blank ? '' : text.slice(i, i + 12);
  const heading = /^#{1,6}(?:[ \t\r]|$)/.test(rest);
  return { quote, blank, heading, block: heading || /^(`{3}|~{3}|[-*+][ \t]|\d{1,9}[.)][ \t])/.test(rest), indented: col >= 4 };
}

/** Every Markdown link and image of the text in document order (outer link before an image inside it). */
export function markdownLinks(text: string): MdLink[] {
  const out: MdLink[] = [];
  const openers: { at: number; embed: boolean }[] = [];
  const n = text.length;
  let line = lineStart(text, 0);
  // An indented line after a blank line (or at the start) is code, no paragraph: nothing goes on from it.
  let code = line.indented;
  for (let i = 0; i < n; i++) {
    const c = text[i];
    if (c === '\\' && text[i + 1] !== '\n') {
      i++;
      continue;
    }
    // A link text may go over a line break (Q-139), not out of a heading, over a blank line or into a new block
    // (a blockquote starting is one too; inside a quote the next line has the same markers).
    if (c === '\n') {
      const next = lineStart(text, i + 1);
      if (line.heading || code || next.blank || next.block || next.quote > line.quote) openers.length = 0;
      code = next.indented && (line.blank || code);
      line = next;
    }
    else if (c === '[' && text[i + 1] === '[') {
      // A wikilink ([[Ziel]], ![[bild.png]]) is no link text: `[[Ziel]](x.md)` stays a wikilink with text after it,
      // as in Obsidian. Its brackets open nothing; the pattern stops at the next bracket (linear).
      WIKILINK_AT.lastIndex = i;
      const w = WIKILINK_AT.exec(text);
      if (w) i += w[0].length - 1;
      // "[[" without a wikilink: the second "[" may open a link text, the first not.
    } else if (c === '[') openers.push({ at: i, embed: text[i - 1] === '!' });
    else if (c === ']') {
      const o = openers.pop();
      if (!o || text[i + 1] !== '(') continue;
      const tail = linkTail(text, i + 2);
      if (!tail || tail.hrefTo === tail.hrefFrom) continue;
      out.push({
        from: o.embed ? o.at - 1 : o.at,
        to: tail.end,
        embed: o.embed,
        label: text.slice(o.at + 1, i),
        href: text.slice(tail.hrefFrom, tail.hrefTo),
        hrefFrom: tail.hrefFrom,
        hrefTo: tail.hrefTo,
        angle: tail.angle,
      });
      // A link holds no further link (CommonMark): the openers before it are no links any more; an image may sit
      // inside a link.
      if (!o.embed) openers.length = 0;
      i = tail.end - 1;
    }
  }
  return out.sort((a, b) => a.from - b.from);
}

/**
 * A reference definition on its line: up to three spaces, `[label]:`, the target (`<…>` or without spaces), an optional
 * title. Per line and anchored, so linear. Footnotes (`[^1]: …`) are no definitions.
 */
const DEFINITION_LINE = /^([ \t]{0,3}\[(?!\^)(?:[^\]\\\n]|\\.){1,999}\]:[ \t]*)(?:<([^<>\n]*)>|([^\s<][^\s]*))(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^()\n]*\)))?[ \t]*\r?$/;

/**
 * Reference definitions (`[r]: Ziel.md`, `[r]: <Ziel neu.md> "Titel"`) as links (Q-140): their target is the target of
 * `[x][r]` and `[r]`. Like CommonMark a definition starts a block – at the start, after a blank line, a heading or
 * another definition; inside a running paragraph `[r]: x` is text. `from` and `to` span the label and the target;
 * the label is the reference's name.
 */
export function referenceDefinitions(text: string): MdLink[] {
  const out: MdLink[] = [];
  let prev: 'block' | 'text' = 'block';
  let at = 0;
  for (const line of text.split('\n')) {
    const def = prev === 'block' && line.includes(']:') ? DEFINITION_LINE.exec(line) : null;
    if (def) {
      const angle = def[2] !== undefined;
      const href = def[2] ?? def[3];
      // `[r]: <>` links nowhere (an empty target would resolve to the note itself, Q-151).
      if (!href) {
        prev = 'block';
        at += line.length + 1;
        continue;
      }
      const hrefFrom = at + def[1].length + (angle ? 1 : 0);
      const open = line.indexOf('[');
      out.push({ from: at + open, to: hrefFrom + href.length + (angle ? 1 : 0), embed: false, label: line.slice(open + 1, def[1].lastIndexOf(']')), href, hrefFrom, hrefTo: hrefFrom + href.length, angle });
      prev = 'block';
    } else prev = !line.trim() || /^[ \t]{0,3}#{1,6}(\s|$)/.test(line) ? 'block' : 'text';
    at += line.length + 1;
  }
  return out;
}

/** Markdown links and images plus reference definitions, in document order. */
export function markdownLinksAndDefinitions(text: string): MdLink[] {
  const defs = text.includes(']:') ? referenceDefinitions(text) : [];
  const links = markdownLinks(text);
  return defs.length ? [...links, ...defs].sort((a, b) => a.from - b.from) : links;
}

const blankOut = (s: string) => s.replace(/[^\n]/g, ' ');

/**
 * Fenced code blocks blanked out (same length), like CommonMark and Obsidian: a fence of at least three ``` or ~~~
 * opens a block – also indented (list items, tabs) or behind `>` – and the next fence of the same character and at
 * least the same length with nothing but white space after it closes it (CRLF too); a block that is never closed
 * runs to the end of the note. Backtick fences hold no backtick in their info text. One pass over the lines
 * (S-65: the former pattern searched the rest of the note from every unclosed opener).
 */
export function maskFences(text: string): string {
  const lines = text.split('\n');
  let open: { ch: string; len: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const m = FENCE_LINE.exec(lines[i]);
    if (open) {
      lines[i] = blankOut(lines[i]);
      if (m && m[1][0] === open.ch && m[1].length >= open.len && /^[ \t]*\r?$/.test(m[2])) open = null;
    } else if (m && !(m[1][0] === '`' && m[2].includes('`'))) {
      open = { ch: m[1][0], len: m[1].length };
      lines[i] = blankOut(lines[i]);
    }
  }
  return lines.join('\n');
}

/** A fence line: white space and quote markers before it, the fence, the rest (info text). */
const FENCE_LINE = /^[ \t>]*(`{3,}|~{3,})([^\n]*)$/;

/**
 * Code and comments blanked out in the same length (offsets stay): fenced blocks, inline code and `%%…%%` – what
 * the index ignores. Links are looked for with `comments` false: Obsidian counts and rewrites links in `%%` comments
 * (Q-175), only code hides them.
 */
export function maskCode(text: string, comments = true): string {
  const code = maskFences(text).replace(/`[^`\n]*`/g, (b) => ' '.repeat(b.length));
  return comments ? maskComments(code) : code;
}

/** `%%…%%` comments blanked out (same length): `maskCode(t, true)` is `maskComments(maskCode(t, false))`. */
export function maskComments(text: string): string {
  return text.replace(/%%[\s\S]*?%%/g, blankOut);
}
