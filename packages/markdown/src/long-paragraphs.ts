/**
 * Very long paragraphs split before parsing (2.24, R2-P01).
 *
 * micromark merges neighbouring text tokens of a paragraph with `splice` on the paragraph's whole event list
 * (`resolveAllText`), and GFM's autolink literal leaves one such token at every word start: the parse of a single
 * paragraph is quadratic in its length. A 5 MB note without blank lines (a pasted log, a list of lines) took 144 s
 * in the server's export and the same in the reading view – blocking the server, or the browser tab, for everyone.
 *
 * A paragraph of more than `PARAGRAPH_SPLIT_LINES` lines therefore gets a blank line every that many lines, which
 * makes it several paragraphs of the same text (the only visible change: a paragraph gap there). Only where that is
 * safe: the paragraph starts after a blank line with an unindented plain line (so it is no lazy line of a list or
 * quote), a split point is a plain line (nothing that would start a block of its own as a paragraph's first line –
 * list, quote, heading, table row, HTML, definition `[x]: …`, fence) after a line without a hard break, never inside
 * a code fence, `%%` comment or `<pre>`-like HTML block, and not at all when a setext underline (`===`/`---`) turns
 * the paragraph into a heading. `line` maps the lines of the result back to the given text (data-line, tasks).
 */
export const PARAGRAPH_SPLIT_LINES = 400;

export interface ParagraphSplit {
  text: string;
  /** Line (1-based) in `text` → line in the given text. */
  line: (l: number) => number;
  /** Number of blank lines put in. */
  inserted: number;
}

/** First line of a paragraph that stays one when a paragraph starts with it (and is no block of its own). */
const PLAIN_START = /^[^\s>#\-*+|<`~=[\d_$%:!\\]/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
/** Lines that end a paragraph and start a block of their own (setext underlines handled apart). */
const INTERRUPTS = /^ {0,3}(?:#{1,6}(?:[ \t]|$)|>|`{3,}|~{3,}|[-*+][ \t]|\d{1,9}[.)][ \t]|(?:\*[ \t]*){3,}$|(?:_[ \t]*){3,}$|<(?:pre|script|style|textarea|!--)|\$\$|%%)/i;
const SETEXT = /^ {0,3}(?:=+|-+)[ \t]*$/;
const RAW_HTML_OPEN = /^ {0,3}<(pre|script|style|textarea)(?:[\s>]|$)/i;

export function splitLongParagraphs(text: string, every = PARAGRAPH_SPLIT_LINES): ParagraphSplit | null {
  // Cheap way out: too few lines for any paragraph to be that long.
  let count = 0;
  for (let i = text.indexOf('\n'); i !== -1 && count <= every; i = text.indexOf('\n', i + 1)) count++;
  if (count <= every) return null;

  const lines = text.split('\n');
  /** Indices (in `lines`) before which a blank line goes. */
  const splits: number[] = [];
  let fence: { char: string; len: number } | null = null;
  let comment = false;
  let rawHtml: string | null = null;
  let prevBlank = true;
  // The running paragraph: its planned split points and lines since the last one; null outside one.
  // `inComment`: an inline `%%` comment runs on over the line end (no split inside, it would show its text).
  let para: { planned: number[]; run: number; inComment: boolean } | null = null;
  const endParagraph = (keep: boolean) => {
    if (para && keep) splits.push(...para.planned);
    para = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (fence) {
      const m = FENCE.exec(line);
      if (m && m[1][0] === fence.char && m[1].length >= fence.len && !line.slice(m[0].length).trim()) fence = null;
      prevBlank = false;
      continue;
    }
    if (comment) {
      if ((line.split('%%').length - 1) % 2 === 1) comment = false;
      prevBlank = false;
      continue;
    }
    if (rawHtml) {
      if (line.toLowerCase().includes(rawHtml)) rawHtml = null;
      prevBlank = false;
      continue;
    }
    const blank = !line.trim();
    if (blank) {
      endParagraph(true);
      prevBlank = true;
      continue;
    }
    if (para) {
      if (SETEXT.test(line)) {
        // The whole paragraph is the heading's text: left as it is.
        endParagraph(false);
      } else if (INTERRUPTS.test(line)) {
        endParagraph(true);
      } else {
        para.run++;
        const wasInComment = para.inComment;
        if ((line.split('%%').length - 1) % 2 === 1) para.inComment = !para.inComment;
        if (para.run > every && !wasInComment && isPlain(line) && !/(\\| {2,})$/.test(lines[i - 1])) {
          para.planned.push(i);
          para.run = 1;
        }
        prevBlank = false;
        continue;
      }
    }
    // Outside a paragraph (or the line that ended one): blocks that hide what follows.
    const f = FENCE.exec(line);
    if (f) fence = { char: f[1][0], len: f[1].length };
    else if (line.trimStart().startsWith('%%') && (line.split('%%').length - 1) % 2 === 1) comment = true;
    else if (/^ {0,3}<!--/.test(line) && !line.includes('-->')) rawHtml = '-->';
    else {
      const h = RAW_HTML_OPEN.exec(line);
      if (h && !line.toLowerCase().includes(`</${h[1].toLowerCase()}>`)) rawHtml = `</${h[1].toLowerCase()}>`;
      else if (prevBlank && isPlain(line)) para = { planned: [], run: 1, inComment: false };
    }
    prevBlank = false;
  }
  endParagraph(true);
  if (!splits.length) return null;

  const out: string[] = [];
  let next = 0;
  for (let i = 0; i < lines.length; i++) {
    if (splits[next] === i) {
      out.push('');
      next++;
    }
    out.push(lines[i]);
  }
  // New line numbers of the inserted blank lines (1-based, ascending): line l had `k` of them before it.
  const blankAt = splits.map((idx, k) => idx + k + 1);
  return {
    text: out.join('\n'),
    inserted: splits.length,
    line: (l) => {
      let lo = 0;
      let hi = blankAt.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (blankAt[mid] < l) lo = mid + 1;
        else hi = mid;
      }
      return l - lo;
    },
  };
}

/** A line that stays plain paragraph text when a paragraph starts with it. */
function isPlain(line: string): boolean {
  return PLAIN_START.test(line) && !line.includes('|') && !line.includes('$$') && !line.includes('%%');
}

/** remark: positions of a split text mapped back to the lines before the split (data-line, task checkboxes). */
export const remarkParagraphLines = (split: ParagraphSplit | null) => (tree: any) => {
  if (!split) return;
  const shift = (node: any) => {
    if (node.position) {
      node.position.start.line = split.line(node.position.start.line);
      node.position.end.line = split.line(node.position.end.line);
    }
    if (node.children) for (const c of node.children) shift(c);
  };
  shift(tree);
};
