import type { ChangeSpec } from '@codemirror/state';
import { ViewPlugin } from '@codemirror/view';
import type * as Y from 'yjs';
import { ySync, ySyncAnnotation } from 'y-codemirror.next';
import { normalizeEol, textDiffOps } from '@vault/shared';

/**
 * The changes that bring the editor's text `doc` to the realtime text `ytext` as CodeMirror reads it (every line break
 * one "\n"); null when they match.
 */
export function resyncChanges(doc: string, ytext: string): ChangeSpec[] | null {
  const want = normalizeEol(ytext);
  if (want === doc) return null;
  const changes: ChangeSpec[] = [];
  let pos = 0;
  for (const op of textDiffOps(doc, want)) {
    if ('retain' in op) pos += op.retain;
    else if ('delete' in op) {
      changes.push({ from: pos, to: pos + op.delete });
      pos += op.delete;
    } else changes.push({ from: pos, insert: op.insert });
  }
  return changes;
}

/**
 * Keeps the editor on the realtime text (Q-156). y-codemirror.next maps positions 1:1, CodeMirror counts "\r\n" as one
 * character: an offline copy from before 2.18.2 still holds "\r" in the Y.Text, and the server's removal of them then
 * lands one character off per line in the editor (lines joined). After a remote change whose result does not have the
 * Y.Text's length, the editor takes the Y.Text's content again – marked as coming from Yjs, so nothing is written back.
 */
export function yTextGuard(ytext: Y.Text) {
  return ViewPlugin.define((view) => {
    let queued = false;
    let destroyed = false;
    const check = () => {
      queued = false;
      if (destroyed || view.state.doc.length === ytext.length) return;
      const changes = resyncChanges(view.state.doc.toString(), ytext.toString());
      // The binding's own config: only with it does ySync leave the change out of the Y.Text.
      const conf = (view.plugin(ySync) as { conf?: unknown } | null)?.conf;
      if (!changes || conf === undefined) return;
      view.dispatch({ changes, annotations: ySyncAnnotation.of(conf as never) });
    };
    // After the binding applied the change (and outside an editor update: own typing also reaches this observer).
    const observer = () => {
      if (queued) return;
      queued = true;
      queueMicrotask(check);
    };
    ytext.observe(observer);
    return {
      destroy() {
        destroyed = true;
        ytext.unobserve(observer);
      },
    };
  });
}
