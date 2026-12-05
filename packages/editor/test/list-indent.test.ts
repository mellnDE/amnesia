import { describe, expect, it } from 'vitest';
import { EditorState, type TransactionSpec, type Transaction } from '@codemirror/state';
import { indentUnit } from '@codemirror/language';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import type { EditorView } from '@codemirror/view';
import { indentList } from '../src/list-indent';

/** Enough of an EditorView for state commands (no DOM in the tests). */
function editor(doc: string, cursorLine: number) {
  let state = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage }), indentUnit.of('   '), EditorState.tabSize.of(4)] });
  state = state.update({ selection: { anchor: Math.min(state.doc.line(cursorLine).to, state.doc.line(cursorLine).from + 4) } }).state;
  const view = {
    get state() {
      return state;
    },
    dispatch(...specs: (TransactionSpec | Transaction)[]) {
      const tr = specs[0] && 'startState' in (specs[0] as object) ? (specs[0] as Transaction) : state.update(...(specs as TransactionSpec[]));
      state = tr.state;
    },
  } as unknown as EditorView;
  return { view, text: () => state.doc.toString() };
}

describe('Q-38: Tab / Shift+Tab in numbered lists number anew', () => {
  it('Tab: the indented item becomes 1., the outer list counts on', () => {
    const e = editor('1. a\n2. b\n3. c\n4. d', 3);
    expect(indentList(true)(e.view)).toBe(true);
    expect(e.text()).toBe('1. a\n2. b\n   1. c\n3. d');
  });

  it('Tab under an existing sub-list continues it', () => {
    const e = editor('1. a\n   1. x\n2. b\n3. c', 3);
    indentList(true)(e.view);
    expect(e.text()).toBe('1. a\n   1. x\n   2. b\n2. c');
  });

  it('Shift+Tab: back on the outer level, numbered in order', () => {
    const e = editor('1. a\n2. b\n   1. c\n3. d', 3);
    expect(indentList(false)(e.view)).toBe(true);
    expect(e.text()).toBe('1. a\n2. b\n3. c\n4. d');
  });

  it('Shift+Tab: the items left below the moved one form a new sub-list from 1, the rest counts on', () => {
    const e = editor('1. a\n   1. x\n   2. y\n   3. z\n2. b', 3);
    indentList(false)(e.view);
    expect(e.text()).toBe('1. a\n   1. x\n2. y\n   1. z\n3. b');
  });

  it('not in code blocks (a "1." there is text)', () => {
    expect(indentList(true)(editor('```\n1. a\n2. b\n```', 3).view)).toBe(false);
    expect(indentList(true)(editor('Text\n\n    1. eingerückter Code', 3).view)).toBe(false);
  });

  it('keeps the start of a list; other lines are left to the default Tab', () => {
    const e = editor('5. a\n6. b', 2);
    indentList(true)(e.view);
    indentList(false)(e.view);
    expect(e.text()).toBe('5. a\n6. b');
    expect(indentList(true)(editor('- a\n- b', 2).view)).toBe(false);
    expect(indentList(true)(editor('Text', 1).view)).toBe(false);
  });
});
