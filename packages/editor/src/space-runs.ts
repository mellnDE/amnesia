import type { MarkdownConfig } from '@lezer/markdown';

/**
 * Runs of spaces in one step (Q-157). @lezer/markdown's HardBreak parser looks ahead from every space to see whether
 * the run ends at a line break, so a long run inside a paragraph or heading (`x a` + 50 000 spaces + `b`) took
 * quadratic time: seconds on opening the note and on every change, also a remote one. A run that does not end at
 * a line break is text, skipped at once; one that does is left to HardBreak (two or more spaces = hard line break),
 * which then scans it a single time. The syntax tree stays the same.
 */
export const spaceRuns: MarkdownConfig = {
  parseInline: [
    {
      name: 'SpaceRun',
      parse(cx, next, start) {
        if (next !== 32 /* ' ' */) return -1;
        let pos = start + 1;
        while (cx.char(pos) === 32) pos++;
        return cx.char(pos) === 10 /* '\n' */ ? -1 : pos;
      },
      before: 'HardBreak',
    },
  ],
};
