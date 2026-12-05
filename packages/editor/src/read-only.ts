import { Annotation, EditorState } from '@codemirror/state';
import { ySyncAnnotation } from 'y-codemirror.next';

/** Marks a program change that may change a read-only document on purpose (none so far – keep it that way). */
export const readOnlyBypass = Annotation.define<boolean>();

/**
 * Read-only means read-only (Q-12): `EditorState.readOnly` only stops typing, a dispatch from a widget (task
 * checkbox), a command or a handler still changed the text. In a write-protected note (or as a reader) that change
 * reached the Y.Text and the offline cache although the server refuses it, and went to the server after unlocking.
 * Remote changes from Yjs (the y-codemirror binding) always pass, otherwise the editor would drift from the document.
 */
export const readOnlyGuard = EditorState.transactionFilter.of((tr) =>
  !tr.docChanged || !tr.startState.readOnly || tr.annotation(ySyncAnnotation) !== undefined || tr.annotation(readOnlyBypass) ? tr : [],
);
