import type { EditorView } from '@codemirror/view';
import type { TextOp } from '@vault/shared';

/** Open CodeMirror editors by note path (for commands and header actions that need the view). */
export const editorViews = new Map<string, EditorView>();

/** Retain/insert/delete operations (text-diff) → CodeMirror changes on the original document. */
export function opsToChanges(ops: TextOp[]): { from: number; to?: number; insert?: string }[] {
  const out: { from: number; to?: number; insert?: string }[] = [];
  let pos = 0;
  for (const op of ops) {
    if ('retain' in op) pos += op.retain;
    else if ('delete' in op) {
      out.push({ from: pos, to: pos + op.delete });
      pos += op.delete;
    } else out.push({ from: pos, insert: op.insert });
  }
  return out;
}

