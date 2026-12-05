/**
 * Character model of the colour markup written by Textmarker and Colorful:
 *   <mark style="background: …;">…</mark>   (also plain <mark>)
 *   <span style="color: …;">…</span>        (also legacy <font color="…">)
 *
 * A line is parsed into visible units carrying a mark colour and a text colour. Colour changes are
 * applied to units and the line is serialized again in a canonical, always well-nested form
 * (mark outside, span inside). This makes partial recolouring, removal from a position and
 * per-line colouring of multi-line selections possible without stray or crossing tags.
 */

export type ColorKind = 'mark' | 'color';

/** Colour of a unit: null = none, '' = plain <mark> (default highlight). */
export interface ColorAttrs {
  mark: string | null;
  color: string | null;
}

export interface ColorUnit extends ColorAttrs {
  /** Source text of the unit (one character, or an unrelated tag kept verbatim). */
  text: string;
  /** Offsets in the parsed line. */
  from: number;
  to: number;
}

/** A matched pair of colour tags (for live preview decorations). */
export interface ColorTagPair {
  kind: ColorKind;
  /** Inline style for the content ("background: …" / "color: …"); '' for a plain <mark>. */
  style: string;
  openFrom: number;
  openTo: number;
  closeFrom: number;
  closeTo: number;
}

const MARK_OPEN = /^<mark(\s+[a-z-]+="[^"]*")*\s*>/i;
const SPAN_OPEN = /^<span(\s+[a-z-]+="[^"]*")*\s*>/i;
const FONT_OPEN = /^<font(\s+[a-z-]+="[^"]*")*\s*>/i;
const CLOSE = /^<\/(mark|span|font)\s*>/i;
const STYLE_ATTR = /\sstyle="([^"]*)"/i;

/** Only plain colour values (hex, rgb/hsl functions, named colours). */
const COLOR_VALUE = /^(#[0-9a-f]{3,8}|(?:rgb|rgba|hsl|hsla)\([\d\s.,%]+\)|[a-z]{3,20})$/i;

function styleValue(style: string, prop: 'background' | 'color'): string | null {
  const re = prop === 'background' ? /(?:^|;)\s*background(?:-color)?\s*:\s*([^;]+)/i : /(?:^|;)\s*(?<![-\w])color\s*:\s*([^;]+)/i;
  const v = re.exec(style)?.[1]?.trim() ?? null;
  return v && COLOR_VALUE.test(v) ? v : null;
}

interface Open {
  tag: 'mark' | 'span' | 'font';
  /** Colour carried by the tag; undefined = unrelated tag kept as text. */
  value?: string;
  from: number;
  to: number;
}

/** Parses one line into units and the matched colour tag pairs. */
export function parseColorLine(line: string): { units: ColorUnit[]; pairs: ColorTagPair[] } {
  const units: ColorUnit[] = [];
  const pairs: ColorTagPair[] = [];
  const marks: Open[] = [];
  const spans: Open[] = [];
  let i = 0;
  const top = (stack: Open[]) => {
    for (let k = stack.length - 1; k >= 0; k--) if (stack[k].value !== undefined) return stack[k].value!;
    return null;
  };
  const push = (text: string, from: number) => units.push({ text, from, to: from + text.length, mark: top(marks), color: top(spans) });
  while (i < line.length) {
    if (line[i] === '<') {
      const rest = line.slice(i);
      let m: RegExpExecArray | null;
      if ((m = MARK_OPEN.exec(rest))) {
        const style = STYLE_ATTR.exec(m[0])?.[1];
        const value = style === undefined ? '' : styleValue(style, 'background');
        marks.push({ tag: 'mark', value: value ?? '', from: i, to: i + m[0].length });
        i += m[0].length;
        continue;
      }
      if ((m = SPAN_OPEN.exec(rest)) || (m = FONT_OPEN.exec(rest))) {
        const tag = m[0].slice(1, 5).toLowerCase() === 'font' ? 'font' : 'span';
        const value = tag === 'font' ? (/\scolor="([^"]*)"/i.exec(m[0])?.[1] ?? null) : styleValue(STYLE_ATTR.exec(m[0])?.[1] ?? '', 'color');
        const valid = value && COLOR_VALUE.test(value) ? value : null;
        // A span without a colour is unrelated markup: kept verbatim as text.
        if (!valid) {
          spans.push({ tag, from: i, to: i + m[0].length });
          push(m[0], i);
        } else spans.push({ tag, value: valid, from: i, to: i + m[0].length });
        i += m[0].length;
        continue;
      }
      if ((m = CLOSE.exec(rest))) {
        const tag = m[1].toLowerCase() as Open['tag'];
        const stack = tag === 'mark' ? marks : spans;
        const open = stack.length && stack[stack.length - 1].tag === tag ? stack.pop()! : null;
        if (open && open.value !== undefined) {
          pairs.push({
            kind: tag === 'mark' ? 'mark' : 'color',
            style: tag === 'mark' ? (open.value ? `background: ${open.value}` : '') : `color: ${open.value}`,
            openFrom: open.from,
            openTo: open.to,
            closeFrom: i,
            closeTo: i + m[0].length,
          });
        } else push(m[0], i); // orphan or unrelated closing tag
        i += m[0].length;
        continue;
      }
    }
    // Keep surrogate pairs together.
    const cp = line.codePointAt(i)!;
    const ch = String.fromCodePoint(cp);
    push(ch, i);
    i += ch.length;
  }
  return { units, pairs };
}

/** Opening tag in the Highlightr format (marks) / plain inline style (text colour). */
export function colorOpenTag(kind: ColorKind, color: string): string {
  if (kind === 'mark') return color ? `<mark style="background: ${color};">` : '<mark>';
  return `<span style="color: ${color};">`;
}

/**
 * Serializes units in canonical form. Returns the text and the new [from, to) of every unit.
 */
export function serializeColorUnits(units: ColorUnit[]): { text: string; offsets: [number, number][] } {
  let out = '';
  const offsets: [number, number][] = [];
  let i = 0;
  while (i < units.length) {
    const mark = units[i].mark;
    let j = i;
    while (j < units.length && units[j].mark === mark) j++;
    if (mark !== null) out += colorOpenTag('mark', mark);
    let k = i;
    while (k < j) {
      const color = units[k].color;
      let l = k;
      while (l < j && units[l].color === color) l++;
      if (color !== null) out += colorOpenTag('color', color);
      for (let u = k; u < l; u++) {
        offsets[u] = [out.length, out.length + units[u].text.length];
        out += units[u].text;
      }
      if (color !== null) out += '</span>';
      k = l;
    }
    if (mark !== null) out += '</mark>';
    i = j;
  }
  return { text: out, offsets };
}

/** Markdown block prefix (heading, list, task, quote, indentation) that colour tags must not include. */
export function blockPrefixLength(line: string): number {
  const m = /^(\s*(?:>\s?)*\s*(?:#{1,6}\s+|(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)?)/.exec(line);
  return m ? m[1].length : 0;
}

/**
 * Applies a colour to the parts of a line in [from, to) (line offsets) outside the block prefix.
 * Returns null when nothing changes; otherwise the new line and the new offsets of the coloured range.
 */
export function recolorLine(
  line: string,
  ranges: [number, number][],
  kind: ColorKind,
  color: string | null,
): { text: string; from: number; to: number } | null {
  const { units } = parseColorLine(line);
  const prefix = blockPrefixLength(line);
  let changed = false;
  let first = -1;
  let last = -1;
  units.forEach((u, idx) => {
    if (u.from < prefix) return;
    if (!ranges.some(([a, b]) => u.from >= a && u.to <= b)) return;
    if (first < 0) first = idx;
    last = idx;
    const key = kind === 'mark' ? 'mark' : 'color';
    if (u[key] !== color) {
      u[key] = color;
      changed = true;
    }
  });
  if (first < 0) return null;
  const { text, offsets } = serializeColorUnits(units);
  if (!changed && text === line) return null;
  return { text, from: offsets[first][0], to: offsets[last][1] };
}

/** Lines (0-based) inside the frontmatter or fenced code blocks: never coloured. */
export function protectedLines(lines: string[]): Set<number> {
  const out = new Set<number>();
  let i = 0;
  if (lines[0] === '---') {
    out.add(0);
    for (i = 1; i < lines.length; i++) {
      out.add(i);
      if (lines[i] === '---' || lines[i] === '...') {
        i++;
        break;
      }
    }
  }
  let fence: string | null = null;
  for (; i < lines.length; i++) {
    const m = /^\s*(`{3,}|~{3,})/.exec(lines[i]);
    if (fence) {
      out.add(i);
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length) fence = null;
    } else if (m) {
      fence = m[1];
      out.add(i);
    }
  }
  return out;
}

export interface RecolorResult {
  changes: { from: number; to: number; insert: string }[];
  /** New selection ranges (positions after applying all changes). */
  selection: [number, number][];
}

/**
 * Colours (or uncolours, color = null) the given document ranges. Every affected line is rewritten
 * on its own; multi-line selections get tags per line, block prefixes stay outside.
 */
export function recolorText(doc: string, ranges: { from: number; to: number }[], kind: ColorKind, color: string | null): RecolorResult {
  const lines = doc.split('\n');
  const starts: number[] = [];
  let pos = 0;
  for (const l of lines) {
    starts.push(pos);
    pos += l.length + 1;
  }
  const lineAt = (p: number) => {
    let lo = 0;
    let hi = lines.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= p) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const skip = protectedLines(lines);
  // Per line: line-relative ranges to colour.
  const perLine = new Map<number, [number, number][]>();
  for (const r of ranges) {
    if (r.to <= r.from) continue;
    const a = lineAt(r.from);
    const b = lineAt(r.to);
    for (let n = a; n <= b; n++) {
      if (skip.has(n)) continue;
      const from = n === a ? r.from - starts[n] : 0;
      const to = n === b ? r.to - starts[n] : lines[n].length;
      if (to > from) perLine.set(n, [...(perLine.get(n) ?? []), [from, to]]);
    }
  }
  const changes: RecolorResult['changes'] = [];
  const spans: { line: number; from: number; to: number }[] = [];
  for (const n of [...perLine.keys()].sort((x, y) => x - y)) {
    const res = recolorLine(lines[n], perLine.get(n)!, kind, color);
    if (!res) continue;
    changes.push({ from: starts[n], to: starts[n] + lines[n].length, insert: res.text });
    spans.push({ line: n, from: res.from, to: res.to });
  }
  // Positions after the changes: shift by the length differences of earlier rewritten lines.
  const newStart = (n: number) => {
    let delta = 0;
    for (const c of changes) if (c.from < starts[n]) delta += c.insert.length - (c.to - c.from);
    return starts[n] + delta;
  };
  const selection: [number, number][] = spans.length
    ? [[newStart(spans[0].line) + spans[0].from, newStart(spans[spans.length - 1].line) + spans[spans.length - 1].to]]
    : [];
  return { changes, selection };
}
