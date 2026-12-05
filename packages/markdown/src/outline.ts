import { BLOCK_ID_RE, atxHeading, codeMask, headingLines } from './links.js';

/** A heading of a note (line 0-based in the whole source, frontmatter included). */
export interface OutlineHeading {
  level: number;
  text: string;
  line: number;
}

export type OutlineBlockKind = 'paragraph' | 'list' | 'quote' | 'table' | 'code' | 'math';

/** A block of a note that a link can point to (`[[Note#^id]]`), like Obsidian's block suggestions. */
export interface OutlineBlock {
  kind: OutlineBlockKind;
  /** First and last line of the block (0-based, in the whole source). */
  line: number;
  end: number;
  /** Plain text to show (shortened, without the block id). */
  text: string;
  /** Its block id (`^id`), if it has one. */
  id?: string;
}

export interface NoteOutline {
  headings: OutlineHeading[];
  blocks: OutlineBlock[];
}

/** Blocks without an id listed at most (a huge note); blocks with an id up to OUTLINE_MAX_IDS. */
export const OUTLINE_MAX_BLOCKS = 2000;
export const OUTLINE_MAX_IDS = 5000;
const MAX_HEADINGS = 5000;
/** Longer headings (a setext heading over a whole long paragraph) are not suggested: no one links them by hand. */
const MAX_HEADING_TEXT = 1000;
const MAX_TEXT = 160;

const ID_LINE_RE = /^\s*\^([A-Za-z0-9-]+)\s*$/;
const LIST_RE = /^\s*(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/;
const QUOTE_RE = /^ {0,3}>/;
const SETEXT_RE = /^ {0,3}(=+|-+)[ \t]*$/;
const isTableDelimiter = (line: string) => /^[ \t|:-]+$/.test(line) && line.includes('-') && line.includes('|');

/** Display text of a block's lines. */
function blockText(kind: OutlineBlockKind, lines: string[]): string {
  let parts = lines;
  if (kind === 'list') parts = [lines[0].replace(/^\s*(?:[-*+]|\d{1,9}[.)])\s*(?:\[.\]\s+)?/, ''), ...lines.slice(1)];
  else if (kind === 'quote') parts = lines.map((l) => l.replace(/^ {0,3}>\s?/, '').replace(/^\[!([^\]]+)\][+-]?\s*/, '$1: '));
  else if (kind === 'code') parts = lines.filter((l) => !/^\s*(`{3,}|~{3,})/.test(l)).slice(0, 3);
  else if (kind === 'math') parts = lines.map((l) => l.replace(/\$\$/g, ''));
  else if (kind === 'table') parts = [lines[0]];
  // Only as many lines as the shown text needs (a paragraph of a million lines).
  let text = '';
  for (const l of parts) {
    const piece = (kind === 'code' ? l : l.replace(BLOCK_ID_RE, '')).trim();
    if (piece) text += (text ? ' ' : '') + piece;
    if (text.length > MAX_TEXT) break;
  }
  if (text.length > MAX_TEXT) text = text.slice(0, MAX_TEXT - 1).trimEnd() + '…';
  return text;
}

/**
 * Headings and blocks of a note for link suggestions (`[[Note#`, `[[Note#^`): headings as `findSubpathLine` finds them,
 * blocks as Obsidian offers them – paragraphs, list items (each one), quotes and callouts, tables, code and math blocks –
 * with their id (` ^id` at the end, or `^id` alone on the line after the block). One pass over the lines.
 */
export function noteOutline(source: string): NoteOutline {
  const lines = source.split('\n').map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l));
  const mask = codeMask(lines);
  const heads = headingLines(lines, mask);
  const headings: OutlineHeading[] = [];
  const blocks: OutlineBlock[] = [];
  let withoutId = 0;
  let withId = 0;
  // The frontmatter: masked lines from the start (a fenced code block never starts at line 0 with "---").
  let fmEnd = 0;
  if (mask[0] && /^---\s*$/.test(lines[0] ?? '')) while (fmEnd < lines.length && mask[fmEnd]) fmEnd++;

  // `open`: a fenced code or math block that runs to the end of the note (no closing fence): an id would land in it.
  type Open = { kind: OutlineBlockKind; line: number; end: number; id?: string; indented?: boolean; open?: boolean };
  let cur = null as Open | null;
  // The block before a blank line: a `^id` line after it names it (tables, quotes, code).
  let last = null as OutlineBlock | null;
  let math = false;
  let comment = false;
  // Kind of the block before (also one left out): indented lines after a list belong to it, not to an indented code block.
  let prevKind: OutlineBlockKind | null = null;

  const close = () => {
    if (!cur) return;
    const b = cur;
    cur = null;
    prevKind = b.kind;
    // A fenced block without its closing fence: nothing to offer (a new id would go into the code).
    if (b.kind === 'code' && !b.indented && !closedFence(lines, b.line, b.end)) b.open = true;
    if (b.open && !b.id) {
      last = null;
      return;
    }
    if (!b.id && b.kind !== 'code') {
      const m = BLOCK_ID_RE.exec(lines[b.end]);
      if (m) b.id = m[1];
    }
    if (b.id ? withId >= OUTLINE_MAX_IDS : withoutId >= OUTLINE_MAX_BLOCKS) {
      last = null;
      return;
    }
    if (b.id) withId++;
    else withoutId++;
    const block: OutlineBlock = { kind: b.kind, line: b.line, end: b.end, text: blockText(b.kind, lines.slice(b.line, Math.min(b.end + 1, b.line + 40))) };
    if (b.id) block.id = b.id;
    blocks.push(block);
    last = block;
  };
  const open = (kind: OutlineBlockKind, i: number) => {
    close();
    cur = { kind, line: i, end: i };
  };

  for (let i = fmEnd; i < lines.length; i++) {
    const line = lines[i];
    if (mask[i]) {
      // A fenced code block: one block from fence to fence.
      if (cur?.kind === 'code' && !cur.indented && cur.end === i - 1) cur.end = i;
      else open('code', i);
      continue;
    }
    if (cur?.kind === 'code' && !cur.indented) close();
    if (math) {
      cur!.end = i;
      if (line.includes('$$')) {
        math = false;
        close();
      }
      continue;
    }
    if (comment) {
      if (line.includes('%%')) comment = false;
      continue;
    }
    const trimmed = line.trim();
    if (!trimmed) {
      close();
      continue;
    }
    // Indented code (4 spaces or a tab after a blank line, not under a list item): a code block, like CommonMark.
    const indent = /^[ \t]*/.exec(line)![0].replace(/\t/g, '    ').length;
    if (cur?.kind === 'code' && cur.indented) {
      if (indent >= 4) {
        cur.end = i;
        continue;
      }
      close();
    }
    if (!cur && indent >= 4 && prevKind !== 'list') {
      open('code', i);
      cur!.indented = true;
      continue;
    }
    const idOnly = ID_LINE_RE.exec(line);
    if (idOnly) {
      // `^id` alone: the block it follows (directly, or after a blank line).
      const c: Open | null = cur;
      if (c) {
        c.id ??= idOnly[1];
        close();
      } else if (last && !last.id) last.id = idOnly[1];
      last = null;
      continue;
    }
    const h = heads[i];
    if (h) {
      close();
      last = null;
      prevKind = null;
      if (headings.length < MAX_HEADINGS && h.text.length <= MAX_HEADING_TEXT) headings.push({ level: h.level, text: h.text, line: i });
      // A setext heading: its further text lines and the underline belong to it.
      if (!atxHeading(line)) while (i + 1 < lines.length && !SETEXT_RE.test(lines[i])) i++;
      continue;
    }
    if (trimmed.startsWith('$$')) {
      open('math', i);
      if (!trimmed.slice(2).includes('$$')) math = true;
      else close();
      continue;
    }
    if (trimmed.startsWith('%%')) {
      close();
      if (!trimmed.slice(2).includes('%%')) comment = true;
      continue;
    }
    if (LIST_RE.test(line) && !/^ {0,3}(?:([-*_])[ \t]*){3,}$/.test(line)) {
      open('list', i);
      continue;
    }
    if (QUOTE_RE.test(line)) {
      if (cur?.kind === 'quote') cur.end = i;
      else open('quote', i);
      continue;
    }
    if (cur) {
      const c: Open = cur;
      if (c.kind === 'paragraph' && i === c.line + 1 && line.includes('|') && isTableDelimiter(line) && lines[c.line].includes('|')) c.kind = 'table';
      c.end = i;
      continue;
    }
    // A thematic break is no block.
    if (/^ {0,3}(?:([-*_])[ \t]*){3,}$/.test(line)) continue;
    open('paragraph', i);
  }
  // `$$` without its closing one: the block runs to the end of the note.
  if (math && cur) (cur as Open).open = true;
  close();
  return { headings, blocks };
}

/** The fenced code block from `start` to `end` ends with its closing fence (same character, at least as long). */
function closedFence(lines: string[], start: number, end: number): boolean {
  const open = /^\s*(`{3,}|~{3,})/.exec(lines[start]);
  const close = end > start ? /^\s*(`{3,}|~{3,})\s*$/.exec(lines[end]) : null;
  return !!open && !!close && close[1][0] === open[1][0] && close[1].length >= open[1].length;
}

/** Kinds whose id goes on a line of its own after the block (Obsidian: lists items and paragraphs carry it inline). */
const ID_ON_OWN_LINE: OutlineBlockKind[] = ['quote', 'table', 'code', 'math'];

/**
 * Where a new block id goes, like Obsidian: ` ^id` at the end of a paragraph or list item, `^id` on a line of its own
 * after a blank line for quotes, tables, code and math. `at` is an offset in `source`.
 */
export function blockIdInsertion(source: string, block: Pick<OutlineBlock, 'kind' | 'end'>, id: string): { at: number; insert: string } {
  let start = 0;
  for (let l = 0; l < block.end; l++) {
    const nl = source.indexOf('\n', start);
    if (nl < 0) break;
    start = nl + 1;
  }
  const nl = source.indexOf('\n', start);
  let lineEnd = nl < 0 ? source.length : nl;
  if (lineEnd > start && source[lineEnd - 1] === '\r') lineEnd--;
  if (!ID_ON_OWN_LINE.includes(block.kind)) {
    let at = lineEnd;
    while (at > start && (source[at - 1] === ' ' || source[at - 1] === '\t')) at--;
    return { at, insert: ` ^${id}` };
  }
  const eol = source.slice(lineEnd, lineEnd + 2) === '\r\n' ? '\r\n' : '\n';
  let nextBlank = true;
  if (nl >= 0) {
    const after = source.indexOf('\n', nl + 1);
    nextBlank = !source.slice(nl + 1, after < 0 ? source.length : after).trim();
  }
  return { at: lineEnd, insert: `${eol}${eol}^${id}${nextBlank ? '' : eol}` };
}

/** The block a suggestion named (by line and text; else the one block with that text), or null. */
export function findOutlineBlock(outline: NoteOutline, ref: { line: number; text: string }): OutlineBlock | null {
  const at = outline.blocks.find((b) => b.line === ref.line && b.text === ref.text);
  if (at) return at;
  const same = outline.blocks.filter((b) => b.text === ref.text);
  return same.length === 1 ? same[0] : null;
}

/** A new block id like Obsidian's (six lowercase letters and digits), not used in the note yet. */
export function newBlockId(taken: Iterable<string>, random: () => number = Math.random): string {
  const used = new Set([...taken].map((x) => x.toLowerCase()));
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  for (;;) {
    let id = '';
    for (let i = 0; i < 6; i++) id += chars[Math.floor(random() * chars.length) % chars.length];
    if (!used.has(id)) return id;
  }
}
