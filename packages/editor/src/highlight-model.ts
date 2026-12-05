import { HIGHLIGHT_RE, highlightEmoji, type HighlightColor } from '@vault/markdown';
import { blockPrefixLength, protectedLines } from './color-model.js';

/** Colour for `setHighlight`: a named colour, 'default' (no emoji) or null (remove the highlight). */
export type HighlightChoice = HighlightColor | 'default' | null;

export interface HighlightSpan {
  /** Line offsets: whole markup `==🔴text==`. */
  from: number;
  to: number;
  /** End of the opening markup (`==` plus emoji). */
  openTo: number;
}

/** All highlights of a single line. */
export function highlightsInLine(line: string): HighlightSpan[] {
  const out: HighlightSpan[] = [];
  for (const m of line.matchAll(new RegExp(HIGHLIGHT_RE.source, 'gu'))) {
    out.push({ from: m.index!, to: m.index! + m[0].length, openTo: m.index! + 2 + (m[1]?.length ?? 0) });
  }
  return out;
}

type Change = { from: number; to: number; insert: string };

const COLOR_TAG = /<\/?(?:span|mark|font)\b[^>]*>/gi;

/**
 * Changes for applying a highlight colour to document ranges, per line (Obsidian highlights cannot
 * span lines): ranges touching an existing highlight change its colour (or remove it), other text is
 * wrapped in `==<emoji>…==` with block prefixes (lists, quotes, headings) and outer spaces left outside.
 * An empty range only acts on a highlight around it.
 */
export function highlightChanges(doc: string, ranges: { from: number; to: number }[], color: HighlightChoice): Change[] {
  const lines = doc.split('\n');
  const skip = protectedLines(lines);
  const changes: Change[] = [];
  const seen = new Set<number>();
  let start = 0;
  const open = `==${color && color !== 'default' ? highlightEmoji(color) : ''}`;
  lines.forEach((line, i) => {
    const lineFrom = start;
    const lineTo = start + line.length;
    start = lineTo + 1;
    if (skip.has(i)) return;
    const prefix = blockPrefixLength(line);
    for (const r of ranges) {
      if (r.to < lineFrom || r.from > lineTo) continue;
      const a = Math.max(r.from, lineFrom) - lineFrom;
      const b = Math.min(r.to, lineTo) - lineFrom;
      const hits = highlightsInLine(line).filter((h) => (a === b ? a >= h.from && a <= h.to : a < h.to && b > h.from));
      if (hits.length) {
        for (const h of hits) {
          if (seen.has(lineFrom + h.from)) continue;
          seen.add(lineFrom + h.from);
          if (color === null) {
            changes.push({ from: lineFrom + h.from, to: lineFrom + h.openTo, insert: '' }, { from: lineFrom + h.to - 2, to: lineFrom + h.to, insert: '' });
          } else if (line.slice(h.from, h.openTo) !== open) {
            changes.push({ from: lineFrom + h.from, to: lineFrom + h.openTo, insert: open });
          }
        }
        continue;
      }
      if (color === null || a === b) continue;
      // Wrap the visible text between colour tags (<span>/<mark>/<font>) segment by segment, so the
      // markup never crosses a tag and the highlight also renders inside coloured text.
      const from = Math.max(a, prefix);
      const segments: [number, number][] = [];
      let pos = from;
      for (const t of line.slice(0, b).matchAll(COLOR_TAG)) {
        const ts = t.index!;
        if (ts + t[0].length <= from) continue;
        if (ts > pos) segments.push([pos, ts]);
        pos = Math.max(pos, ts + t[0].length);
      }
      if (pos < b) segments.push([pos, b]);
      for (let [x, y] of segments) {
        while (x < y && /\s/.test(line[x])) x++;
        while (y > x && /\s/.test(line[y - 1])) y--;
        if (x >= y || line.slice(x, y).includes('==')) continue;
        changes.push({ from: lineFrom + x, to: lineFrom + x, insert: open }, { from: lineFrom + y, to: lineFrom + y, insert: '==' });
      }
    }
  });
  return changes.sort((x, y) => x.from - y.from);
}
