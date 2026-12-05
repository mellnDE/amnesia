import { changeCount, wordDiff, type DiffPart } from '@vault/editor';
import { normalizeEol } from '@vault/shared';

/** A piece of the "Änderungen" view of the version history: kept, removed, added, or unchanged lines left out. */
export type HistoryDiffPart = DiffPart | { type: 'skip'; lines: number };

/** Unchanged lines kept around each change (the rest is folded into "n unveränderte Zeilen"). */
export const CONTEXT_LINES = 2;

/**
 * Word diff of an older and a newer text (Q-75, version history): removed and added words like tracked changes,
 * long unchanged stretches folded – only CONTEXT_LINES lines stay before and after each change.
 */
export function historyDiff(older: string, newer: string, context = CONTEXT_LINES): { parts: HistoryDiffPart[]; changes: number } {
  // Versions keep the file's line endings, the open editor has "\n" only (Q-156): compared without them.
  const parts = wordDiff(normalizeEol(older), normalizeEol(newer));
  const out: HistoryDiffPart[] = [];
  parts.forEach((p, k) => {
    if (p.type !== 'same') return void out.push(p);
    const lines = p.text.split('\n');
    const first = k === 0;
    const last = k === parts.length - 1;
    // Lines of this stretch that stay: the end of the line of the change before plus `context` full lines,
    // the same before the next change.
    const keepHead = first ? 0 : context + 1;
    const keepTail = last ? 0 : context + 1;
    if (lines.length <= keepHead + keepTail + 1) return void out.push(p);
    const head = lines.slice(0, keepHead).join('\n');
    const tail = lines.slice(lines.length - keepTail).join('\n');
    if (head) out.push({ type: 'same', text: head + '\n' });
    out.push({ type: 'skip', lines: lines.length - keepHead - keepTail });
    if (tail) out.push({ type: 'same', text: tail });
  });
  return { parts: out, changes: changeCount(parts) };
}
