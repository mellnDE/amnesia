import { Prec, type Extension } from '@codemirror/state';
import { EditorView, type KeyBinding } from '@codemirror/view';

/** The parts of codemirror-vim's CodeMirror adapter that undo/redo go through (`u`, `Ctrl-R`, `.`). */
export interface VimAdapter {
  commands: Record<string, (cm: { cm6: EditorView }) => void>;
}

const patched = new WeakSet<object>();

/**
 * Vim's `u`, `Ctrl-R`, `:undo` and `:redo` call @codemirror/commands' undo/redo, which do nothing in an editor without CodeMirror's
 * history (realtime notes undo with Yjs, Q-34). Routes them to the editor's own undo (`historyFor`) where there is
 * one; other editors keep Vim's default. Idempotent.
 */
/** codemirror-vim's `Vim` API part for Ex commands (`:undo`, `:redo`). */
export interface VimApi {
  defineEx(name: string, prefix: string, fn: (cm: { cm6: EditorView }) => void): void;
}

/** A read-only editor (write protection, reader, offline and not loaded) takes no undo/redo (Q-131). */
const readOnly = (view: EditorView | undefined) => !!view?.state?.readOnly;

export function routeVimHistory(adapter: VimAdapter, historyFor: (view: EditorView) => { undo(): unknown; redo(): unknown } | null, vim?: VimApi): void {
  if (patched.has(adapter)) return;
  patched.add(adapter);
  // `:undo` / `:u` and `:redo` / `:red` bind the original commands when Vim loads – define them anew.
  vim?.defineEx('undo', 'u', (cm) => adapter.commands.undo(cm));
  vim?.defineEx('redo', 'red', (cm) => adapter.commands.redo(cm));
  const { undo, redo } = adapter.commands;
  // Y.UndoManager changes the Y.Text directly: its transaction carries the ySync annotation, so readOnlyGuard lets
  // it through and the server refuses it (Q-131) – nothing happens while the editor is read-only.
  adapter.commands.undo = (cm) => {
    if (readOnly(cm.cm6)) return;
    const h = historyFor(cm.cm6);
    if (h) h.undo();
    else undo(cm);
  };
  adapter.commands.redo = (cm) => {
    if (readOnly(cm.cm6)) return;
    const h = historyFor(cm.cm6);
    if (h) h.redo();
    else redo(cm);
  };
}

/**
 * Undo/redo key bindings (e.g. y-codemirror's `yUndoManagerKeymap`) that do nothing in a read-only editor (Q-131):
 * the key is taken (no other binding, no browser undo), the document stays as it is.
 */
export function readOnlySafeHistoryKeymap(bindings: readonly KeyBinding[]): KeyBinding[] {
  const guard = (run: KeyBinding['run']) => run && ((view: EditorView) => (readOnly(view) ? true : run(view)));
  return bindings.map((b) => ({ ...b, run: guard(b.run), shift: guard(b.shift) }));
}

/** True when a native undo/redo input must not reach the document (read-only). */
export function blocksHistoryInput(view: EditorView, inputType: string): boolean {
  return readOnly(view) && (inputType === 'historyUndo' || inputType === 'historyRedo');
}

/**
 * The browser's own undo/redo (Mod+Z with the focus outside the editor, Edit menu) arrives as `beforeinput`
 * historyUndo/historyRedo on the content, where yCollab undoes past readOnlyGuard: taken first while read-only
 * (Q-131, Tester W4-B).
 */
export function readOnlyHistoryInputGuard(): Extension {
  return Prec.highest(
    EditorView.domEventHandlers({
      beforeinput(event, view) {
        if (!blocksHistoryInput(view, event.inputType)) return false;
        event.preventDefault();
        return true;
      },
    }),
  );
}
