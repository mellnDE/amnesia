import { describe, expect, it } from 'vitest';
import { ownUndoTarget, undoKeyOf } from '../src/workspace/undo-outside';

/** 2.25.1 (Punkt 3, Prüfbericht 3-H1): Ctrl/⌘+Z with the focus outside any field goes to the open note's editor. */
const key = (k: string, o: Partial<{ ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; altKey: boolean }> = {}) => ({ key: k, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...o });

describe('undo keys', () => {
  it('Mac: ⌘Z undoes, ⌘⇧Z redoes; Ctrl+Z is no undo there', () => {
    expect(undoKeyOf(key('z', { metaKey: true }), true)).toBe('undo');
    expect(undoKeyOf(key('Z', { metaKey: true, shiftKey: true }), true)).toBe('redo');
    expect(undoKeyOf(key('z', { ctrlKey: true }), true)).toBeNull();
    expect(undoKeyOf(key('y', { metaKey: true }), true)).toBeNull();
  });
  it('Windows/Linux: Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y; Alt or another key is none', () => {
    expect(undoKeyOf(key('z', { ctrlKey: true }), false)).toBe('undo');
    expect(undoKeyOf(key('z', { ctrlKey: true, shiftKey: true }), false)).toBe('redo');
    expect(undoKeyOf(key('y', { ctrlKey: true }), false)).toBe('redo');
    expect(undoKeyOf(key('z', { ctrlKey: true, altKey: true }), false)).toBeNull();
    expect(undoKeyOf(key('x', { ctrlKey: true }), false)).toBeNull();
    expect(undoKeyOf(key('z'), false)).toBeNull();
  });
});

describe('targets with their own undo', () => {
  const at = (sel: string) => ({ closest: (q: string) => (q.split(',').map((x) => x.trim()).includes(sel) ? {} : null) }) as unknown as Element;
  it('fields, editors, dialogs and menus keep theirs; the body and plain elements do not', () => {
    for (const s of ['input', 'textarea', 'select', '[contenteditable="true"]', '.cm-editor', '.modal', '[role="dialog"]', '.context-menu', '[role="menu"]']) expect(ownUndoTarget(at(s))).toBe(true);
    expect(ownUndoTarget(at('body'))).toBe(false);
    expect(ownUndoTarget(null)).toBe(false);
  });
});
