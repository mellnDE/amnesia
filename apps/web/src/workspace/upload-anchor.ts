import * as Y from 'yjs';
import { linkInsertText } from '@vault/editor';
import { noteTitle, t } from '@vault/shared';
import { toast } from '../lib/store';

/** The live document of the note an upload started in (DocHandle). */
export interface AnchorDoc {
  readonly text: Y.Text;
  readonly readOnly: boolean;
  readonly unavailable: boolean;
  /** Locked for reading meanwhile (S-66): not to be written. */
  readonly forgotten?: boolean;
}

export interface UploadAnchorDeps {
  /** Holds the note's live document while the upload runs (sync.acquire), so the remembered place stays valid. */
  acquire(): AnchorDoc;
  release(): void;
  /** The note's path now (it may have been renamed meanwhile). */
  path(): string;
  /** Role and write protection of the path (Q-12). */
  canWrite(path: string): boolean;
  /** Text into the clipboard; true when it worked. */
  copy(text: string): Promise<boolean>;
}

/**
 * Remembers where an upload started in a note (Q-135). The returned function gets the links whose editor was
 * closed before the upload ended (note switched): they go into the note at that place – moved along with the edits
 * made meanwhile, here or elsewhere – through its live document, like typing. Where that is not possible (write
 * protection, gone, offline and not loaded), a notice offers the links for the clipboard: never a file in the vault
 * that nothing links to without a word. Call it exactly once (an empty list only releases the document).
 */
export function uploadAnchor(deps: UploadAnchorDeps, at: number): (orphaned: string[]) => void {
  const doc = deps.acquire();
  const rel = Y.createRelativePositionFromTypeIndex(doc.text, Math.max(0, Math.min(at, doc.text.length)));
  let settled = false;
  return (orphaned) => {
    if (settled) return;
    settled = true;
    try {
      if (!orphaned.length) return;
      const path = deps.path();
      const ydoc = doc.text.doc;
      // A document destroyed meanwhile (vault switched, signed out) syncs nowhere: never report it as linked.
      if (!ydoc || ydoc.isDestroyed || doc.forgotten || doc.readOnly || doc.unavailable || !deps.canWrite(path)) return offer(deps, path, orphaned);
      const abs = Y.createAbsolutePositionFromRelativePosition(rel, ydoc);
      if (!abs || abs.type !== doc.text) return offer(deps, path, orphaned);
      const text = doc.text.toString();
      const insert = linkInsertText(orphaned, text.slice(Math.max(0, abs.index - 1), abs.index), text.slice(abs.index, abs.index + 1));
      ydoc.transact(() => doc.text.insert(abs.index, insert));
      toast(orphaned.length > 1 ? t('Links in „{noteTitle}“ eingefügt', { noteTitle: noteTitle(path) }) : t('Link in „{noteTitle}“ eingefügt', { noteTitle: noteTitle(path) }), 'success');
    } finally {
      deps.release();
    }
  };
}

/** The file is in the vault, but no link could be written: the links for the clipboard. */
function offer(deps: UploadAnchorDeps, path: string, links: string[]) {
  toast(t('Hochgeladen, aber nicht in „{noteTitle}“ verlinkt.', { noteTitle: noteTitle(path) }), 'info', 15_000, {
    label: t('Link kopieren'),
    run: () => void deps.copy(links.join('\n')).then((ok) => toast(ok ? t('Link kopiert') : t('Kopieren fehlgeschlagen'), ok ? 'success' : 'error')),
  });
}
