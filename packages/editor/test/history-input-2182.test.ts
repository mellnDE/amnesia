import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { blocksHistoryInput, readOnlyHistoryInputGuard } from '../src/index';

/** Q-131 (Tester W4-B): the browser's own undo arrives as beforeinput historyUndo – blocked while read-only. */
describe('native undo/redo input while read-only', () => {
  const view = (readOnly: boolean) => ({ state: EditorState.create({ extensions: EditorState.readOnly.of(readOnly) }) }) as unknown as EditorView;

  it('blocks historyUndo/historyRedo only when read-only', () => {
    expect(blocksHistoryInput(view(true), 'historyUndo')).toBe(true);
    expect(blocksHistoryInput(view(true), 'historyRedo')).toBe(true);
    expect(blocksHistoryInput(view(true), 'insertText')).toBe(false);
    expect(blocksHistoryInput(view(false), 'historyUndo')).toBe(false);
  });

  it('is an editor extension (installed next to yCollab)', () => {
    expect(() => EditorState.create({ extensions: readOnlyHistoryInputGuard() })).not.toThrow();
  });
});
