import katex from 'katex';
import { parser as baseParser, GFM, Subscript, Superscript, type MarkdownConfig, type InlineContext } from '@lezer/markdown';
import type { SyntaxNode } from '@lezer/common';
import { parseFragment } from 'parse5';
import { fromParse5 } from 'hast-util-from-parse5';
import { sanitize, type Schema } from 'hast-util-sanitize';
import { toHtml } from 'hast-util-to-html';
import { findAndReplace } from './tree-walk.js';
import { t } from '@vault/shared';
import { WIKILINK_RE } from './links.js';
import { HIGHLIGHT_RE, highlightColorOf } from './highlights.js';
import { maskCode } from './md-links.js';

/**
 * Math like Obsidian (2.19): `$…$` inline, `$$…$$` as display math – inline (`a $$x$$ b`) or as a block starting
 * at a line (`$$` … `$$` over several lines, like a code fence). Rules for inline `$`: no white space after the
 * opening and before the closing dollar, so amounts ("5 $ und 10 $", "$5 and $10") stay text. A backslash escapes
 * a dollar, code spans and code blocks are no math (inline `$` math ends at a backtick), nor are dollars inside a
 * [[wikilink]] or a `%%comment%%`. A closing `$` right before a digit does not close (Pandoc: "$10-$20", "US$5 und
 * US$6" stay text).
 *
 * The syntax is a @lezer/markdown extension, used by the editor (live preview) and – through `findMath` – by the
 * reading view and the export, so both find the same formulas.
 */

const DOLLAR = 36;
const BACKSLASH = 92;
const BACKTICK = 96;

function isSpace(c: number): boolean {
  return c === 32 || c === 9 || c === 10 || c === 13;
}

function isDigit(c: number): boolean {
  return c >= 48 && c <= 57;
}

/**
 * Per inline section: ranges that hold no math (wikilinks, `%%comments%%`) and where no closing dollar can follow
 * any more (a failed search from `p` fails from every later start: the candidates do not depend on the opening).
 * Keeps many lone dollars linear.
 */
let section: { text: string; links: [number, number][]; noInlineFrom: number; noInlineTo: number; noDisplayFrom: number; noDisplayTo: number } | null = null;

/** Characters looked at by the dollar searches (tests: linear, not quadratic). */
let scanSteps = 0;
export function mathScanSteps(): number {
  return scanSteps;
}

function sectionInfo(text: string) {
  if (section?.text !== text) {
    const links: [number, number][] = [];
    if (text.includes('[[')) for (const m of text.matchAll(new RegExp(WIKILINK_RE.source, 'g'))) links.push([m.index, m.index + m[0].length]);
    // Comments, not counting `%%` in code spans (blanked first, same length).
    if (text.includes('%%')) for (const m of text.replace(/`[^`\n]*`/g, (c) => ' '.repeat(c.length)).matchAll(/%%[\s\S]*?%%/g)) links.push([m.index, m.index + m[0].length]);
    links.sort((a, b) => a[0] - b[0]);
    // Disjoint for the binary search (a wikilink inside a comment).
    for (let i = 1; i < links.length; i++)
      if (links[i][0] < links[i - 1][1]) {
        links[i - 1][1] = Math.max(links[i - 1][1], links[i][1]);
        links.splice(i--, 1);
      }
    section = { text, links, noInlineFrom: Infinity, noInlineTo: -1, noDisplayFrom: Infinity, noDisplayTo: -1 };
  }
  return section;
}

function inLink(links: [number, number][], pos: number): boolean {
  let lo = 0;
  let hi = links.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const [a, b] = links[mid];
    if (pos < a) hi = mid - 1;
    else if (pos >= b) lo = mid + 1;
    else return true;
  }
  return false;
}

/**
 * Inline math starting with the `$` at `pos` of `text` (up to `end`): its end (after the closing dollars) and
 * whether it is display math (`$$…$$`), or null. Exported for tests.
 */
export function inlineMathAt(text: string, pos: number, end = text.length): { to: number; display: boolean; empty?: boolean } | null {
  if (text.charCodeAt(pos) !== DOLLAR) return null;
  const info = sectionInfo(text);
  if (info.links.length && inLink(info.links, pos)) return null;
  if (text.charCodeAt(pos + 1) === DOLLAR) {
    if (pos >= info.noDisplayFrom && pos < info.noDisplayTo) return null;
    let i = pos + 2;
    for (; i < end - 1; i++) {
      scanSteps++;
      const c = text.charCodeAt(i);
      if (c === BACKSLASH) i++;
      else if (c === 37 /* % */ && info.links.length && inLink(info.links, i)) break;
      // `$$$$` / `$$ $$`: no formula, and its dollars open none either.
      else if (c === DOLLAR && text.charCodeAt(i + 1) === DOLLAR) return text.slice(pos + 2, i).trim() ? { to: i + 2, display: true } : { to: i + 2, display: true, empty: true };
    }
    info.noDisplayFrom = pos;
    info.noDisplayTo = i;
    return null;
  }
  const first = text.charCodeAt(pos + 1);
  if (pos + 1 >= end || isSpace(first)) return null;
  if (pos >= info.noInlineFrom && pos < info.noInlineTo) return null;
  let i = pos + 1;
  for (; i < end; i++) {
    scanSteps++;
    const c = text.charCodeAt(i);
    if (c === BACKSLASH) i++;
    // A code span, wikilink or comment wins over a formula around it (`10 $, `$x$`` is no formula from the first
    // dollar).
    else if (c === BACKTICK || ((c === 91 /* [ */ || c === 37) /* % */ && info.links.length && inLink(info.links, i))) break;
    // Closing: no space before it, no digit after it ("$10-$20").
    else if (c === DOLLAR && !isSpace(text.charCodeAt(i - 1)) && !isDigit(text.charCodeAt(i + 1))) return { to: i + 1, display: false };
  }
  // Every later opening before `i` fails as well (its candidates are a subset).
  info.noInlineFrom = pos;
  info.noInlineTo = i;
  return null;
}

/** Index of the first `$$` in `line` from `from` (escaped dollars skipped), or -1. */
function closingFence(line: string, from: number): number {
  for (let i = from; i < line.length - 1; i++) {
    const c = line.charCodeAt(i);
    if (c === BACKSLASH) i++;
    else if (c === DOLLAR && line.charCodeAt(i + 1) === DOLLAR) return i;
  }
  return -1;
}

/** Whether a line (from `pos`, after container markers) opens a math block: `$$` without a closing `$$` on it. */
function opensMathBlock(text: string, pos: number): boolean {
  return text.charCodeAt(pos) === DOLLAR && text.charCodeAt(pos + 1) === DOLLAR && closingFence(text, pos + 2) < 0;
}

/** The lezer markdown extension: `InlineMath` (with `MathMark` children; `$$` marks = display) and `MathBlock`. */
export const mathSyntax: MarkdownConfig = {
  defineNodes: [{ name: 'MathBlock', block: true }, { name: 'InlineMath' }, { name: 'MathMark' }],
  parseInline: [
    {
      name: 'InlineMath',
      parse(cx: InlineContext, next: number, pos: number) {
        if (next !== DOLLAR) return -1;
        const m = inlineMathAt(cx.text, pos - cx.offset);
        if (!m) return -1;
        const to = m.to + cx.offset;
        if (m.empty) return to;
        const len = m.display ? 2 : 1;
        return cx.addElement(cx.elt('InlineMath', pos, to, [cx.elt('MathMark', pos, pos + len), cx.elt('MathMark', to - len, to)]));
      },
      before: 'Escape',
    },
  ],
  parseBlock: [
    {
      name: 'MathBlock',
      parse(cx, line) {
        if (line.indent - line.baseIndent >= 4 || !opensMathBlock(line.text, line.pos)) return false;
        const from = cx.lineStart + line.pos;
        const children = [cx.elt('MathMark', from, from + 2)];
        let to = cx.lineStart + line.text.length;
        // `depth` (containers still open on the line) is internal, like in lezer's own FencedCode.
        while (cx.nextLine() && (line as any).depth >= cx.depth) {
          for (const m of line.markers) children.push(m);
          const close = closingFence(line.text, line.basePos);
          if (close >= 0) {
            to = cx.lineStart + close + 2;
            children.push(cx.elt('MathMark', cx.lineStart + close, to));
            cx.nextLine();
            cx.addElement(cx.elt('MathBlock', from, to, children));
            return true;
          }
          to = cx.lineStart + line.text.length;
        }
        // Not closed: the rest stays math source (like an open code fence); rendered only once closed.
        cx.addElement(cx.elt('MathBlock', from, Math.max(from + 2, cx.prevLineEnd()), children));
        return true;
      },
      endLeaf: (_cx, line) => line.indent - line.baseIndent < 4 && opensMathBlock(line.text, line.pos),
      before: 'FencedCode',
    },
  ],
};

/**
 * Long runs of spaces in one step (Q-157, like `spaceRuns` of the editor): lezer's HardBreak looks ahead from every
 * space – quadratic on a long run. Here only for `findMath`'s own parse.
 */
const spaceRunsLocal: MarkdownConfig = {
  parseInline: [
    {
      name: 'MathSpaceRun',
      parse(cx, next, start) {
        if (next !== 32) return -1;
        let pos = start + 1;
        while (cx.char(pos) === 32) pos++;
        return cx.char(pos) === 10 ? -1 : pos;
      },
      before: 'HardBreak',
    },
  ],
};

const mathParser = baseParser.configure([GFM, Subscript, Superscript, mathSyntax, spaceRunsLocal]);

export interface MathSpan {
  /** Range in the source, including the dollars. */
  from: number;
  to: number;
  /** The TeX between the dollars (block quote markers of continuation lines removed). */
  tex: string;
  display: boolean;
  /** A `$$` block on lines of its own (not `$$…$$` inside a paragraph). */
  block: boolean;
}

/** Strips the `>` markers of a block quote from the continuation lines of a formula. */
function stripQuoteMarkers(tex: string, node: SyntaxNode): string {
  if (!tex.includes('\n')) return tex;
  let quoted = false;
  for (let p = node.parent; p; p = p.parent) if (p.name === 'Blockquote') quoted = true;
  return quoted ? tex.replace(/\n[ \t]*(?:>[ \t]?)+/g, '\n') : tex;
}

/** Math of one syntax node (`InlineMath` or `MathBlock`), or null if not closed. */
export function mathOfNode(node: SyntaxNode, read: (from: number, to: number) => string): MathSpan | null {
  const marks = node.getChildren('MathMark');
  if (node.name === 'InlineMath') {
    if (marks.length < 2) return null;
    const display = marks[0].to - marks[0].from === 2;
    return { from: node.from, to: node.to, tex: stripQuoteMarkers(read(marks[0].to, marks[1].from), node), display, block: false };
  }
  if (node.name === 'MathBlock') {
    if (marks.length < 2) return null;
    const last = marks[marks.length - 1];
    return { from: node.from, to: last.to, tex: stripQuoteMarkers(read(marks[0].to, last.from), node), display: true, block: true };
  }
  return null;
}

/** All formulas of a note body (without frontmatter), in order. */
export function findMath(source: string): MathSpan[] {
  if (!source.includes('$')) return [];
  const found = withoutCellPipes(source, findMathRaw(source));
  if (!found.length || !source.includes('%%')) return found;
  // `%%comments%%` hide what is in them (also over several paragraphs): a formula touching one stays text, so the
  // comment is removed as a whole (render.ts). Code is no comment (masked first, like the index does).
  const comments: [number, number][] = [];
  for (const m of maskCode(source, false).matchAll(/%%[\s\S]*?%%/g)) comments.push([m.index, m.index + m[0].length]);
  // Both sorted: one pass.
  let c = 0;
  return found.filter((f) => {
    while (c < comments.length && comments[c][1] <= f.from) c++;
    return !(c < comments.length && comments[c][0] < f.to);
  });
}

const DELIMITER_ROW = /^[ \t>]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
const CELL_PIPE = /(^|[^\\])\|/;

/**
 * In the lines of a pipe table an unescaped `|` ends the cell before any formula (GFM, Obsidian: `$a\|b$`), so a
 * formula with one there stays text – and the table is split like without formulas. Table lines: a delimiter row
 * (`|---|---|`), the line above it and the lines after it up to a blank line.
 */
function withoutCellPipes(source: string, found: MathSpan[]): MathSpan[] {
  if (!found.some((f) => source.slice(f.from, f.to).includes('|'))) return found;
  const lines = source.split('\n');
  const tables: [number, number][] = [];
  let pos = 0;
  const starts = lines.map((l) => {
    const s = pos;
    pos += l.length + 1;
    return s;
  });
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i].includes('|') || !lines[i].includes('-') || !DELIMITER_ROW.test(lines[i]) || !lines[i - 1].includes('|')) continue;
    let j = i + 1;
    while (j < lines.length && lines[j].trim() && lines[j].trim() !== '>') j++;
    tables.push([starts[i - 1], starts[j - 1] + lines[j - 1].length]);
    i = j;
  }
  // Both sorted: one pass. In a table line `\|` is a pipe for the cell's text (GFM), so for the formula too.
  let t = 0;
  const out: MathSpan[] = [];
  for (const f of found) {
    while (t < tables.length && tables[t][1] < f.from) t++;
    const inTable = t < tables.length && f.from >= tables[t][0];
    if (!inTable) out.push(f);
    else if (!CELL_PIPE.test(source.slice(f.from, f.to))) out.push(f.tex.includes('\\|') ? { ...f, tex: f.tex.replace(/\\\|/g, '|') } : f);
  }
  return out;
}

function findMathRaw(source: string): MathSpan[] {
  const out: MathSpan[] = [];
  const read = (a: number, b: number) => source.slice(a, b);
  mathParser.parse(source).iterate({
    enter: (n) => {
      if (n.name === 'FencedCode' || n.name === 'CodeBlock' || n.name === 'HTMLBlock' || n.name === 'CommentBlock') return false;
      if (n.name !== 'InlineMath' && n.name !== 'MathBlock') return undefined;
      const m = mathOfNode(n.node, read);
      if (m) out.push(m);
      else if (n.name === 'MathBlock') {
        // An open `$$` block is text in reading view: the formulas in the lines it swallowed still count (that
        // part holds no `$$` – it would have closed the block –, so one more parse of it is enough).
        const lineEnd = source.indexOf('\n', n.from);
        if (lineEnd >= 0 && lineEnd < n.to) for (const s of findMathRaw(source.slice(lineEnd, n.to))) out.push({ ...s, from: s.from + lineEnd, to: s.to + lineEnd });
      }
      return false;
    },
  });
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Rendering (KaTeX). The output is generated from untrusted TeX: KaTeX runs with `trust: false` (no \href, \url,
// \includegraphics, \htmlClass …), a size limit and macro limit, and its HTML is sanitized once more with a schema
// of exactly what KaTeX produces (defence in depth against KaTeX bugs).

/**
 * Largest user-specified size in em, per value (\rule, \kern, \raisebox). Several values add up (`\kern` ten
 * times): a formula can still reach a few hundred em – it covers text around it at worst, it cannot link or run
 * anything; display formulas scroll inside their own box (styles.css).
 */
const MAX_SIZE_EM = 10;

/** Macro expansions per formula (KaTeX counts expansions, not their size – see `macroCheck`). */
const MAX_EXPAND = 100;

/**
 * Limits against formulas that cost seconds (S-DoS, 2.19 review): KaTeX's HTML grows with the source (~160 bytes per
 * character, ~1 kB per nesting level) and sanitizing it costs more than KaTeX itself; very deep nesting overflows the
 * stack. Beyond these a formula shows as red source ("Formel zu groß").
 */
export const MATH_LIMITS = {
  /** Characters of TeX per formula. */
  tex: 10_000,
  /** Nesting depth ({…}, \left…\right, \begin…\end). */
  depth: 100,
  /** Bytes of KaTeX output per formula (checked before sanitizing). */
  output: 1_000_000,
  /** Fresh work per render of a note (cache hits are free): TeX characters and output bytes; beyond that the rest of
   *  the formulas stay source (not red) until a later render has budget again. */
  renderTex: 100_000,
  renderOutput: 8_000_000,
  /** Characters of a macro body (\def, \newcommand, …). */
  macroBody: 200,
  /** With a macro that uses a parameter twice: calls of such macros and characters of TeX (`macroCheck`). */
  multiCalls: 6,
  multiTex: 500,
  /** Cache size in bytes of HTML; larger single results are not kept. */
  cacheBytes: 16_000_000,
  cacheEntry: 512_000,
};

/** The balanced `{…}` group starting at `open` (a `{`): its end (after `}`), or -1. Escaped braces do not count. */
function groupEnd(tex: string, open: number): number {
  let depth = 0;
  for (let i = open; i < tex.length; i++) {
    const c = tex.charCodeAt(i);
    if (c === BACKSLASH) i++;
    else if (c === 123) depth++;
    else if (c === 125 && --depth === 0) return i + 1;
  }
  return -1;
}

/** Definitions of macros: prefixes, the command, then the name (in braces or not). */
const DEFINE_RE = /\\(?:(?:global|long)\s*\\)*(g?def|let|futurelet|(?:re|provide)?newcommand\*?|DeclareMathOperator\*?|DeclareRobustCommand\*?)(?![a-zA-Z])\s*(\{\s*)?\\([a-zA-Z@]+|[^a-zA-Z@\s])\s*(\})?/g;

/** A macro definition found in TeX (see `macroCheck`). */
export interface MacroDef {
  /** Range of the whole definition in the TeX. */
  from: number;
  to: number;
  name: string;
  /** Uses of the most used parameter in the body (1 when none is used twice). */
  uses: number;
}

export type MacroVerdict = { ok: true; defs: MacroDef[] } | { ok: false; error: string };

/**
 * Checks the macros a formula defines, before KaTeX runs (2.19 review). KaTeX's `maxExpand` counts expansions,
 * not what they produce – a long body called often, a parameter copied in nested calls or a definition that expands
 * ahead grow to millions of tokens (minutes, gigabytes). Allowed, like everyday MathJax/Obsidian use:
 * - `\def`/`\gdef` with plain parameters `#1…#9` right before the body; `\newcommand` & co. with `[n]` and an
 *   optional default; `\let`. Delimited parameters (`\def\a.{…}`, `\def\a#1.{…}`), `\edef`, `\xdef` and
 *   `\expandafter`: "Makro nicht unterstützt".
 * - A body (with its default argument) of at most `MATH_LIMITS.macroBody` characters: the text grows by at most
 *   100 × 200 with `MAX_EXPAND` expansions, as long as each parameter appears once (an argument only moves).
 * - A parameter used twice doubles its argument, nested calls double again (n^k): at most 2 uses per parameter, at
 *   most `MATH_LIMITS.multiCalls` calls of such macros (and of names `\let` to anything) and at most
 *   `MATH_LIMITS.multiTex` characters of TeX – then the result is at most 2^6 × 500 tokens.
 * KaTeX's own macros use each parameter once (checked for 0.19).
 */
export function macroCheck(tex: string): MacroVerdict {
  if (!tex.includes('\\')) return { ok: true, defs: [] };
  const unsupported = { ok: false as const, error: t('Makro nicht unterstützt') };
  const tooBig = { ok: false as const, error: t('Formel zu groß') };
  if (/\\(?:edef|xdef|expandafter)(?![a-zA-Z])/.test(tex)) return unsupported;
  // Every defining command must be one DEFINE_RE recognises – `\def~…` or `\def a…` (an active character or a
  // letter as the name, which KaTeX accepts) would otherwise skip all limits (Prüfer U-M round 4).
  const commands = tex.match(/\\(?:g?def|let|futurelet|(?:re|provide)?newcommand|DeclareMathOperator|DeclareRobustCommand)(?![a-zA-Z])/g)?.length ?? 0;
  if (commands > [...tex.matchAll(DEFINE_RE)].length) return unsupported;
  const defs: MacroDef[] = [];
  const lets = new Set<string>();
  for (const m of tex.matchAll(DEFINE_RE)) {
    const kind = m[1];
    const name = m[3];
    if ((m[2] === undefined) !== (m[4] === undefined) && !/^(?:g?def|let|futurelet)$/.test(kind)) return unsupported;
    let at = m.index + m[0].length;
    if (kind === 'let' || kind === 'futurelet') {
      lets.add(name);
      continue;
    }
    // What stands between the name and the body.
    let between = '';
    while (at < tex.length && tex[at] !== '{') {
      if (tex[at] === '[' && !/^(?:g?def)$/.test(kind)) {
        const close = tex.indexOf(']', at);
        if (close < 0) return unsupported;
        between += tex.slice(at, close + 1);
        at = close + 1;
      } else between += tex[at++];
    }
    if (tex[at] !== '{') return unsupported;
    let extra = 0;
    if (/^g?def$/.test(kind)) {
      // Only #1#2… in order, nothing else (no delimiters).
      const params = between.replace(/\s+/g, '');
      if (
        !/^(?:#[1-9])*$/.test(params) ||
        params
          .split('#')
          .slice(1)
          .some((d, i) => Number(d) !== i + 1)
      )
        return unsupported;
    } else {
      // [n] and an optional [default]; the default counts like body text (it is copied like an argument).
      const opt = /^\s*(?:\[\s*([1-9])\s*\]\s*(?:\[([^\]]*)\]\s*)?)?$/.exec(between);
      if (!opt) return unsupported;
      extra = opt[2]?.length ?? 0;
    }
    const end = groupEnd(tex, at);
    if (end < 0) return unsupported;
    const body = tex.slice(at + 1, end - 1);
    if (body.length + extra > MATH_LIMITS.macroBody) return tooBig;
    let uses = 1;
    for (let d = 1; d <= 9; d++) uses = Math.max(uses, body.split(new RegExp(`(?<!#)#${d}`)).length - 1);
    if (uses > 2) return tooBig;
    defs.push({ from: m.index, to: end, name, uses });
  }
  const multi = new Set(defs.filter((d) => d.uses > 1).map((d) => d.name));
  if (multi.size) {
    for (const l of lets) multi.add(l);
    if (tex.length > MATH_LIMITS.multiTex) return tooBig;
    let calls = 0;
    for (const name of multi) calls += countCalls(tex, name) - defs.filter((d) => d.name === name).length;
    if (calls > MATH_LIMITS.multiCalls) return tooBig;
  }
  return { ok: true, defs };
}

/** Occurrences of `\name` (whole control word). */
function countCalls(tex: string, name: string): number {
  const word = /^[a-zA-Z@]+$/.test(name);
  const re = new RegExp('\\\\' + (word ? name : name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) + (word ? '(?![a-zA-Z@])' : ''), 'g');
  return (tex.match(re) ?? []).length;
}

/**
 * MathJax/Obsidian forms KaTeX lacks: `\DeclareMathOperator{\x}{y}` becomes `\def\x{\operatorname{y}}` (with `*`:
 * `\operatorname*`). Exported for tests.
 */
export function mathJaxCompat(tex: string): string {
  if (!tex.includes('\\DeclareMathOperator')) return tex;
  return tex
    .replace(/\\DeclareMathOperator(\*?)\s*(?:\{\s*(\\[a-zA-Z@]+)\s*\}|(\\[a-zA-Z@]+))\s*\{/g, (_m, star: string, a?: string, b?: string) => `\\def${a ?? b}{\\operatorname${star}{`)
    .replace(/(\\def\\[a-zA-Z@]+\{\\operatorname\*?\{)([^{}]*)\}/g, '$1$2}}');
}

/** Deepest nesting of groups in TeX (escaped braces do not count). */
export function texDepth(tex: string): number {
  let depth = 0;
  let max = 0;
  for (let i = 0; i < tex.length; i++) {
    const c = tex.charCodeAt(i);
    if (c === BACKSLASH) {
      const word = /^\\(left|right|begin|end)(?![a-zA-Z])/.exec(tex.slice(i, i + 7));
      if (word) {
        depth += word[1] === 'left' || word[1] === 'begin' ? 1 : -1;
        max = Math.max(max, depth);
        i += word[0].length - 1;
      } else i++;
    } else if (c === 123) max = Math.max(max, ++depth);
    else if (c === 125) depth--;
  }
  return max;
}

const KATEX_OPTIONS = { throwOnError: true, trust: false, strict: 'ignore' as const, maxSize: MAX_SIZE_EM, maxExpand: MAX_EXPAND, output: 'htmlAndMathml' as const };

const MATHML_TAGS = [
  'math',
  'semantics',
  'annotation',
  'mrow',
  'mi',
  'mn',
  'mo',
  'ms',
  'mtext',
  'mspace',
  'mfrac',
  'msqrt',
  'mroot',
  'msub',
  'msup',
  'msubsup',
  'munder',
  'mover',
  'munderover',
  'mtable',
  'mtr',
  'mtd',
  'mlabeledtr',
  'mstyle',
  'mpadded',
  'mphantom',
  'menclose',
];
const MATHML_ATTRS = [
  'mathvariant',
  'accent',
  'accentunder',
  'stretchy',
  'fence',
  'separator',
  'lspace',
  'rspace',
  'minsize',
  'maxsize',
  'symmetric',
  'largeop',
  'movablelimits',
  'form',
  'linethickness',
  'width',
  'height',
  'depth',
  'voffset',
  'scriptlevel',
  'displaystyle',
  'rowspacing',
  'columnspacing',
  'columnalign',
  'rowalign',
  'columnlines',
  'rowlines',
  'frame',
  'framespacing',
  'notation',
  'mathcolor',
  'mathbackground',
  'side',
  'equalrows',
  'equalcolumns',
];

/** Exported for tests. */
export const KATEX_SCHEMA: Schema = {
  tagNames: ['span', 'svg', 'path', 'line', ...MATHML_TAGS],
  attributes: {
    '*': ['className', 'style', 'ariaHidden'],
    math: ['xmlns', 'display'],
    annotation: ['encoding'],
    svg: ['xmlns', 'width', 'height', 'viewBox', 'preserveAspectRatio'],
    path: ['d'],
    line: ['x1', 'y1', 'x2', 'y2', 'strokeWidth'],
    ...Object.fromEntries(MATHML_TAGS.filter((t) => t !== 'math' && t !== 'annotation').map((t) => [t, MATHML_ATTRS])),
  },
  protocols: {},
  clobber: [],
  strip: ['script', 'style'],
  allowComments: false,
  allowDoctypes: false,
};

const LENGTH = /^-?(?:\d+\.?\d*|\.\d+)(?:em|ex|pt|px|mu|%)?$/;
const COLOR = /^(#[0-9a-f]{3,8}|[a-z]{3,20})$/i;
const STYLE_VALUES: Record<string, RegExp> = {
  height: LENGTH,
  width: LENGTH,
  'min-width': LENGTH,
  'vertical-align': LENGTH,
  top: LENGTH,
  bottom: LENGTH,
  left: LENGTH,
  'margin-left': LENGTH,
  'margin-right': LENGTH,
  'margin-top': LENGTH,
  'margin-bottom': LENGTH,
  'padding-left': LENGTH,
  'padding-right': LENGTH,
  'padding-top': LENGTH,
  'padding-bottom': LENGTH,
  'border-width': LENGTH,
  'border-top-width': LENGTH,
  'border-bottom-width': LENGTH,
  'border-left-width': LENGTH,
  'border-right-width': LENGTH,
  'border-style': /^solid$/,
  'border-color': COLOR,
  border: /^(?:(?:-?[\d.]+(?:em|ex|pt|px)?|solid|#[0-9a-f]{3,8}|[a-z]{3,20})\s*){1,3}$/i,
  position: /^relative$/,
  color: COLOR,
  'background-color': COLOR,
};

/** Keeps the declarations KaTeX writes (sizes, offsets, colours) and drops everything else (url(), fixed, …). */
export function katexStyle(style: string): string {
  const out: string[] = [];
  for (const decl of style.split(';')) {
    const i = decl.indexOf(':');
    if (i < 0) continue;
    const prop = decl.slice(0, i).trim().toLowerCase();
    const value = decl.slice(i + 1).trim();
    const ok = STYLE_VALUES[prop];
    if (ok && ok.test(value) && !/url|expression|\\/i.test(value)) out.push(`${prop}:${value}`);
  }
  return out.join(';');
}

function cleanStyles(node: any): void {
  if (node.type === 'element') {
    const p = node.properties;
    if (p) {
      if (typeof p.style === 'string') {
        const s = katexStyle(p.style);
        if (s) p.style = s;
        else delete p.style;
      }
      for (const k of ['mathcolor', 'mathbackground']) if (k in p && !(typeof p[k] === 'string' && COLOR.test(p[k]))) delete p[k];
    }
  }
  if (node.children) for (const c of node.children) cleanStyles(c);
}

export interface RenderedMath {
  /** Sanitized HTML (KATEX_SCHEMA, katexStyle). */
  html: string;
  error?: string;
}

/** Rendered formulas (HTML only), limited by bytes; least recently used go first. */
const cache = new Map<string, RenderedMath>();
let cacheBytes = 0;
let renders = 0;
let renderedTex = 0;

/** Number of KaTeX runs so far (for tests: the cache keeps re-renders cheap). */
export function mathRenderCount(): number {
  return renders;
}

/** Work done so far (tests): KaTeX runs, TeX characters given to KaTeX, bytes held by the cache. */
export function mathWork(): { renders: number; tex: number; cacheBytes: number } {
  return { renders, tex: renderedTex, cacheBytes };
}

/** Fresh work left for one render of a note (see MATH_LIMITS). */
export interface MathBudget {
  tex: number;
  output: number;
}

export function mathBudget(): MathBudget {
  return { tex: MATH_LIMITS.renderTex, output: MATH_LIMITS.renderOutput };
}

function remember(key: string, out: RenderedMath): void {
  const size = key.length + out.html.length;
  if (size > MATH_LIMITS.cacheEntry) return;
  cache.set(key, out);
  cacheBytes += size;
  for (const [k, v] of cache) {
    if (cacheBytes <= MATH_LIMITS.cacheBytes) break;
    cache.delete(k);
    cacheBytes -= k.length + v.html.length;
  }
}

/** The error form: the source with its dollars, in red (`.math-error`), the message as tooltip. */
function errorMath(tex: string, display: boolean, message: string): RenderedMath {
  const d = display ? '$$' : '$';
  const node = { type: 'element', tagName: 'span', properties: { className: ['math-error'], title: message }, children: [{ type: 'text', value: d + tex + d }] };
  return { html: toHtml(node as any), error: message };
}

/** The source as plain text: a formula left for a later render (budget used up, export worker out of time). */
export function pendingMath(tex: string, display: boolean): RenderedMath {
  const d = display ? '$$' : '$';
  const node = { type: 'element', tagName: 'span', properties: { className: ['math-pending'], title: t('Formel nicht dargestellt – die Notiz enthält zu viele oder zu große Formeln.') }, children: [{ type: 'text', value: d + tex + d }] };
  return { html: toHtml(node as any), error: 'budget' };
}

/**
 * KaTeX output for one formula (sanitized, cached). Never throws: errors come back as red source. With a budget
 * (one render of a note), fresh work counts against it; once it is used up the formula stays source.
 */
export function renderMath(tex: string, display: boolean, budget?: MathBudget, prefix = ''): RenderedMath {
  // `prefix`: macro definitions of earlier formulas of the note (notewide like Obsidian, see `noteMacros`).
  const full = prefix + tex;
  const key = (display ? 'D' : 'I') + full;
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const src = mathJaxCompat(full);
  const verdict = tex.length > MATH_LIMITS.tex || texDepth(src) > MATH_LIMITS.depth ? { ok: false as const, error: t('Formel zu groß') } : macroCheck(src);
  if (!verdict.ok) {
    const out = errorMath(tex, display, verdict.error);
    remember(key, out);
    return out;
  }
  if (budget && (budget.tex <= 0 || budget.output <= 0)) return pendingMath(tex, display);
  renders++;
  renderedTex += src.length;
  if (budget) budget.tex -= src.length;
  let out: RenderedMath;
  try {
    const html = katexWithRedefine(src, display);
    if (budget) budget.output -= html.length;
    if (html.length > MATH_LIMITS.output) throw new Error(t('Formel zu groß'));
    const tree: any = sanitize(fromParse5(parseFragment(html)) as any, KATEX_SCHEMA);
    cleanStyles(tree);
    out = { html: toHtml(tree) };
  } catch (e) {
    // A stack overflow (nesting beyond what the depth count sees) is a formula too big as well.
    const msg = e instanceof RangeError ? t('Formel zu groß') : e instanceof Error ? e.message.replace(/^KaTeX parse error: /, '') : String(e);
    out = errorMath(tex, display, msg);
  }
  remember(key, out);
  return out;
}

/**
 * KaTeX, with `\newcommand` allowed to redefine an existing macro like in MathJax/Obsidian (`\newcommand{\R}`):
 * KaTeX refuses that, so the refused definition becomes `\renewcommand` and KaTeX runs again (a few times at most).
 */
function katexWithRedefine(src: string, display: boolean): string {
  for (let tries = 0; ; tries++) {
    try {
      return katex.renderToString(src, { ...KATEX_OPTIONS, displayMode: display });
    } catch (e) {
      const m = e instanceof Error && tries < 5 ? /attempting to redefine (\\[a-zA-Z@]+|\\.); use \\renewcommand/.exec(e.message) : null;
      if (!m) throw e;
      const name = m[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const next = src.replace(new RegExp(`\\\\newcommand(\\*?\\s*\\{?\\s*)${name}(?![a-zA-Z@])`), '\\renewcommand$1' + m[1].replace(/\$/g, '$$$$'));
      if (next === src) throw e;
      src = next;
    }
  }
}

/** Longest carried macro text of a note (definitions of earlier formulas, see `noteMacros`). */
const NOTE_MACROS_MAX = 2000;

/** The macro definitions of a formula (as written; `\let` not carried), for the formulas after it in the note. */
export function noteMacros(tex: string): string {
  if (!/\\(?:(?:global|long)\s*\\)*(?:g?def|(?:re|provide)?newcommand|DeclareMathOperator|DeclareRobustCommand)(?![a-zA-Z])/.test(tex)) return '';
  const src = mathJaxCompat(tex);
  const v = macroCheck(src);
  return v.ok ? v.defs.map((d) => src.slice(d.from, d.to)).join('') : '';
}

/** A formula the export renders later in a worker (see `renderMathInHast`). */
export interface MathJob {
  tex: string;
  display: boolean;
  prefix: string;
  /** Text in the HTML to replace by the formula's HTML. */
  marker: string;
}

// ---------------------------------------------------------------------------------------------------------------
// Pipeline helpers for render.ts: formulas are cut out of the source before remark parses it (so `_`, `*`, `\\`
// inside stay TeX), replaced by placeholders, and come back as `inlineMath` nodes.

const PH_OPEN = '';
const PH_CLOSE = '';
export const MATH_PLACEHOLDER_RE = /(\d+)/g;

export interface MathCut {
  body: string;
  spans: MathSpan[];
  /** The source of each formula as written (for a placeholder that did not end up in text). */
  raw: string[];
  /** Original source line (1-based, within the body) for a line of the cut body. */
  line: (cutLine: number) => number;
}

/** Replaces every formula of `body` by a placeholder. */
export function cutMath(body: string): MathCut | null {
  const spans = findMath(body);
  if (!spans.length) return null;
  let out = '';
  let last = 0;
  // Lines removed before a given cut line: [cut line of the placeholder, removed line breaks].
  const shifts: [number, number][] = [];
  let cutLine = 1;
  spans.forEach((s, i) => {
    const before = body.slice(last, s.from);
    out += before;
    cutLine += countNl(before);
    out += PH_OPEN + i + PH_CLOSE;
    const removed = countNl(body.slice(s.from, s.to));
    if (removed) shifts.push([cutLine, removed]);
    last = s.to;
  });
  out += body.slice(last);
  const sums: number[] = [];
  shifts.forEach(([, n], i) => sums.push((i ? sums[i - 1] : 0) + n));
  return {
    body: out,
    spans,
    raw: spans.map((s) => body.slice(s.from, s.to)),
    line: (l) => {
      // Sum of the removed line breaks of placeholders on lines before `l` (prefix sums, binary search).
      let lo = 0;
      let hi = shifts.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (shifts[mid][0] < l) lo = mid + 1;
        else hi = mid;
      }
      return l + (lo ? sums[lo - 1] : 0);
    },
  };
}

function countNl(s: string): number {
  let n = 0;
  for (let i = s.indexOf('\n'); i >= 0; i = s.indexOf('\n', i + 1)) n++;
  return n;
}

/** The placeholder's mdast node: a span with the TeX as text (rendered after sanitizing, see `renderMathInHast`). */
export function mathNode(span: MathSpan): any {
  return { type: 'inlineMath', value: span.tex, data: { hName: 'span', hProperties: { className: ['math', span.display ? 'math-display' : 'math-inline'] }, hChildren: [{ type: 'text', value: span.tex }] } };
}

function textOf(node: any): string {
  if (node.type === 'text') return node.value;
  return node.children ? node.children.map(textOf).join('') : '';
}

/** Replaces the TeX of `span.math-inline` / `span.math-display` elements by KaTeX output (or the red source). */
export function renderMathInHast(tree: any, jobs?: MathJob[]): void {
  const budget = mathBudget();
  // Macros hold for the rest of the note (Obsidian/MathJax): definitions of earlier formulas go before later ones.
  let prefix = '';
  const nonce = jobs ? Math.random().toString(36).slice(2) : '';
  const walk = (node: any) => {
    if (!node.children) return;
    for (const c of node.children) {
      if (c.type !== 'element') continue;
      const cls: unknown = c.properties?.className;
      const list = Array.isArray(cls) ? cls : typeof cls === 'string' ? cls.split(/\s+/) : [];
      if (c.tagName === 'span' && list.includes('math') && (list.includes('math-inline') || list.includes('math-display'))) {
        // Raw HTML: sanitized already, and a string is much cheaper than a tree of thousands of nodes per note.
        // render.ts stringifies with `allowDangerousHtml`; raw nodes from the note never get there (the sanitizer
        // drops them, rehype-raw parsed the note's HTML before).
        const tex = textOf(c);
        const display = list.includes('math-display');
        if (jobs) {
          // The export renders formulas in a worker (time and memory limit): a marker no note text can forge.
          const marker = `\uE020${nonce}:${jobs.length}\uE021`;
          jobs.push({ tex, display, prefix, marker });
          c.children = [{ type: 'raw', value: marker }];
        } else c.children = [{ type: 'raw', value: renderMath(tex, display, budget, prefix).html }];
        const defs = noteMacros(tex);
        if (defs && prefix.length + defs.length <= NOTE_MACROS_MAX) prefix += defs;
        continue;
      }
      walk(c);
    }
  };
  walk(tree);
}

/** remark: placeholders back as `inlineMath` nodes; positions mapped to the lines of the source (data-line, tasks). */
export const remarkMathRestore = (cut: MathCut | null) => (tree: any) => {
  if (!cut) return;
  const shift = (node: any) => {
    if (node.position) {
      node.position.start.line = cut.line(node.position.start.line);
      node.position.end.line = cut.line(node.position.end.line);
    }
    if (node.children) for (const c of node.children) shift(c);
  };
  shift(tree);
  findAndReplace(tree, [[new RegExp(MATH_PLACEHOLDER_RE.source, 'g'), (_: string, i: string) => (cut.spans[Number(i)] ? mathNode(cut.spans[Number(i)]) : false)]] as any, { ignore: ['inlineCode', 'code'] });
  highlightAroundMath(tree);
};

const MATH_MARK = '\uE002';

/**
 * `==…$x$…==`: a highlight around a formula. The highlight pattern of render.ts looks at one text node at a time,
 * and a formula splits the text – so these become <mark> here (the text in them is still processed later).
 */
function highlightAroundMath(node: any): void {
  if (!node.children) return;
  for (const c of node.children) highlightAroundMath(c);
  if (!node.children.some((c: any) => c.type === 'inlineMath')) return;
  // The children as one string: text as it is, a formula as one mark character, anything else ends a highlight.
  let flat = '';
  const owner: number[] = [];
  const offset: number[] = [];
  node.children.forEach((c: any, i: number) => {
    const piece = c.type === 'text' ? c.value : c.type === 'inlineMath' ? MATH_MARK : '\n';
    for (let k = 0; k < piece.length; k++) {
      owner.push(i);
      offset.push(k);
    }
    flat += piece;
  });
  const re = new RegExp(HIGHLIGHT_RE.source, 'gu');
  const found: { from: number; to: number; emoji?: string }[] = [];
  for (const m of flat.matchAll(re)) if (m[2].includes(MATH_MARK)) found.push({ from: m.index, to: m.index + m[0].length, emoji: m[1] });
  // Back to front, so earlier positions stay valid.
  for (const f of found.reverse()) {
    const open = 2 + (f.emoji?.length ?? 0);
    const [ai, ao] = [owner[f.from], offset[f.from]];
    const [bi, bo] = [owner[f.to - 1], offset[f.to - 1]];
    const kids = node.children;
    // Only around a real formula (a U+E002 written in the text is none), with both `==` in text.
    if (ai === bi || kids[ai].type !== 'text' || kids[bi].type !== 'text' || !kids.slice(ai + 1, bi).some((k: any) => k.type === 'inlineMath')) continue;
    const first = kids[ai];
    const last = kids[bi];
    const before = first.value.slice(0, ao);
    const after = last.value.slice(bo + 1);
    const innerStart = { type: 'text', value: first.value.slice(ao + open) };
    const innerEnd = { type: 'text', value: last.value.slice(0, bo - 1) };
    const inner = [innerStart, ...kids.slice(ai + 1, bi), innerEnd].filter((k: any) => k.type !== 'text' || k.value);
    const color = highlightColorOf(f.emoji);
    const mark = { type: 'vaultElement', data: { hName: 'mark', hProperties: color ? { className: [`hl-${color}`] } : {} }, children: inner };
    const repl = [...(before ? [{ type: 'text', value: before }] : []), mark, ...(after ? [{ type: 'text', value: after }] : [])];
    kids.splice(ai, bi - ai + 1, ...repl);
  }
}

/** rehype: a placeholder outside of text (raw HTML attribute, …) becomes the formula's source again. */
export const rehypeMathLeftovers = (cut: MathCut | null) => (tree: any) => {
  if (!cut) return;
  const back = (s: string) => (s.includes(PH_OPEN) ? s.replace(new RegExp(MATH_PLACEHOLDER_RE.source, 'g'), (m, i) => cut.raw[Number(i)] ?? m) : s);
  const walk = (node: any) => {
    if (node.type === 'text' || node.type === 'raw' || node.type === 'comment') node.value = back(node.value);
    if (node.properties)
      for (const [k, v] of Object.entries(node.properties)) {
        if (typeof v === 'string') node.properties[k] = back(v);
        else if (Array.isArray(v)) node.properties[k] = v.map((x) => (typeof x === 'string' ? back(x) : x));
      }
    if (node.children) for (const c of node.children) walk(c);
  };
  walk(tree);
};
