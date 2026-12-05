import { useEffect } from 'react';
import { runScopeHandlers } from '@codemirror/view';
import { editorViews } from './editors';
import type { WorkspaceStore } from './store';

/**
 * Ctrl/⌘+Z outside the editor (2.25.1, Punkt 3 of the bug round): after changing a table and clicking the tab bar, the
 * note's header or an empty part of the file tree, the focus is on no field at all and the key did nothing. Then it
 * goes to the editor of the open note – through the editor's own keymap, so table cells, the Yjs undo manager and the
 * undo groups behave as inside it. Fields, other editors, dialogs and menus keep their own Ctrl+Z.
 */
export type UndoKey = 'undo' | 'redo' | null;

export function undoKeyOf(e: { key: string; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }, mac: boolean): UndoKey {
  const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!mod || e.altKey) return null;
  const k = e.key.toLowerCase();
  if (k === 'z') return e.shiftKey ? 'redo' : 'undo';
  if (k === 'y' && !mac && !e.shiftKey) return 'redo';
  return null;
}

/** Where a key event belongs to something else than the open note: a field, an editor, a dialog or a menu. */
export function ownUndoTarget(target: Element | null): boolean {
  if (!target) return false;
  return !!target.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""], .cm-editor, .modal, [role="dialog"], .context-menu, [role="menu"]');
}

export function useUndoOutsideEditor(store: WorkspaceStore) {
  useEffect(() => {
    const mac = /Mac|iP(hone|[oa]d)/.test(navigator.platform);
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !undoKeyOf(e, mac)) return;
      if (ownUndoTarget(e.target instanceof Element ? e.target : null) || document.querySelector('.modal-backdrop, .context-menu')) return;
      const s = store.getState();
      const path = s.activePath();
      if (!path || s.isReadMode(path)) return;
      const view = editorViews.get(path);
      if (!view || view.state.readOnly) return;
      if (runScopeHandlers(view, e, 'editor')) e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [store]);
}
