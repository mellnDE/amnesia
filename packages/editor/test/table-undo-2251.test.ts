import { describe, expect, it } from 'vitest';
import { Annotation, EditorState, Transaction, type TransactionSpec } from '@codemirror/state';
import { history, undo, undoDepth } from '@codemirror/commands';
import * as Y from 'yjs';
import { TABLE_EVENT, tableEdit, tableUndoGroup, tableUndoGroups } from '../src/table-widget';

/**
 * Bugfix after 2.25 (package E): every table cell edit is an undo step of its own – apart from the typing before and
 * after it (Y.UndoManager merges changes within 500 ms) and not split by pauses while typing in the cell.
 */

const cellEdit = (group: number, from: number, insert: string): TransactionSpec => ({
  changes: { from, insert },
  userEvent: TABLE_EVENT,
  annotations: [tableEdit.of(true), tableUndoGroup.of(group)],
});
const typing = (from: number, insert: string): TransactionSpec => ({ changes: { from, insert }, userEvent: 'input.type' });

describe('tableUndoGroups with Y.UndoManager', () => {
  /** An editor state whose changes go into a Y.Text like y-codemirror's sync (tracked origin). */
  function setup(doc = 'Text\n| a |') {
    const ydoc = new Y.Doc();
    const ytext = ydoc.getText('t');
    ytext.insert(0, doc);
    const origin = { sync: true };
    const um = new Y.UndoManager(ytext, { trackedOrigins: new Set([origin]) });
    let state = EditorState.create({
      doc,
      extensions: tableUndoGroups({
        stop: () => um.stopCapturing(),
        hold: () => {
          if (um.lastChange > 0) um.lastChange = Date.now();
        },
      }),
    });
    /** `pause`: ms since the last change (Y.UndoManager reads its own clock: the last change is moved back). */
    const apply = (spec: TransactionSpec, pause = 0, toY = true) => {
      if (pause && um.lastChange > 0) um.lastChange -= pause;
      const tr = state.update(spec);
      state = tr.state;
      if (!toY) return;
      ydoc.transact(() => {
        let shift = 0;
        tr.changes.iterChanges((fa, ta, _fb, _tb, ins) => {
          if (ta > fa) ytext.delete(fa + shift, ta - fa);
          if (ins.length) ytext.insert(fa + shift, ins.toString());
          shift += ins.length - (ta - fa);
        });
      }, origin);
    };
    return { um, ytext, apply };
  }

  it('a cell edit is one step, apart from the typing right before and after it (within 500 ms)', () => {
    const { um, ytext, apply } = setup();
    apply(typing(4, '!'));
    apply(cellEdit(1, 9, 'b'), 100);
    apply(cellEdit(1, 10, 'c'), 100);
    apply(typing(5, '?'), 100);
    expect(ytext.toString()).toBe('Text!?\n| abc |');
    expect(um.undoStack.length).toBe(3);
    um.undo();
    expect(ytext.toString()).toBe('Text!\n| abc |');
    um.undo();
    expect(ytext.toString()).toBe('Text!\n| a |');
    um.redo();
    expect(ytext.toString()).toBe('Text!\n| abc |');
  });

  it('pauses while typing in one cell do not split the step; the next cell is a new step', () => {
    const { um, ytext, apply } = setup();
    apply(cellEdit(5, 7, 'x'));
    apply(cellEdit(5, 8, 'y'), 3000);
    apply(cellEdit(5, 9, 'z'), 3000);
    apply(cellEdit(6, 7, '1'));
    expect(ytext.toString()).toBe('Text\n| 1xyza |');
    expect(um.undoStack.length).toBe(2);
    um.undo();
    expect(ytext.toString()).toBe('Text\n| xyza |');
    um.undo();
    expect(ytext.toString()).toBe('Text\n| a |');
  });

  it('after an undo the same cell goes on in a new step; remote changes and plain typing keep their grouping', () => {
    const { um, ytext, apply } = setup();
    apply(cellEdit(7, 7, 'x'));
    um.undo();
    expect(ytext.toString()).toBe('Text\n| a |');
    // The undo as it comes back into the editor (no user event, already in the Y.Text): leaves the grouping alone.
    apply({ changes: { from: 7, to: 8 } }, 0, false);
    apply(cellEdit(7, 7, 'y'), 100);
    apply(cellEdit(7, 8, 'z'), 2000);
    expect(um.undoStack.length).toBe(1);
    um.undo();
    expect(ytext.toString()).toBe('Text\n| a |');
    // Plain typing still merges within 500 ms and splits after it (unchanged).
    apply(typing(0, 'A'));
    apply(typing(1, 'B'));
    apply(typing(2, 'C'), 800);
    expect(um.undoStack.length).toBe(2);
  });
});

describe('tableUndoGroups with CodeMirror history', () => {
  it('typing right after a table edit is an event of its own (CodeMirror keeps each table change as its own event anyway)', () => {
    let state = EditorState.create({ doc: 'Text\n| a |', extensions: [history(), tableUndoGroups()] });
    const run = (spec: TransactionSpec) => (state = state.update(spec).state);
    const back = () => undo({ state, dispatch: (tr: Transaction) => (state = tr.state) });
    run(typing(4, '!'));
    run(cellEdit(1, 9, 'b'));
    expect(undoDepth(state)).toBe(2);
    back();
    expect(state.doc.toString()).toBe('Text!\n| a |');
    back();
    expect(state.doc.toString()).toBe('Text\n| a |');
    // Typing right after a table edit: a new event too (isolated before it).
    run(cellEdit(2, 9, 'x'));
    run(typing(10, 'y'));
    expect(undoDepth(state)).toBe(2);
  });
});

describe('tableUndoGroups: split view and automatic follow-up changes (EV-05, EV-06)', () => {
  /** Editors on one Y.Text with one undo manager (like two views of the same note); each view has its own sync origin. */
  function setup(doc: string, views: number, extra: { scope?: boolean; follows?: (tr: Transaction) => boolean } = {}) {
    const ydoc = new Y.Doc();
    const ytext = ydoc.getText('t');
    ytext.insert(0, doc);
    const origins = Array.from({ length: views }, (_, i) => ({ view: i }));
    const um = new Y.UndoManager(ytext, { trackedOrigins: new Set(origins) });
    const states = origins.map(() =>
      EditorState.create({
        doc,
        extensions: tableUndoGroups({
          ...(extra.scope === false ? {} : { scope: um }),
          follows: extra.follows,
          stop: () => um.stopCapturing(),
          hold: () => {
            if (um.lastChange > 0) um.lastChange = Date.now();
          },
        }),
      }),
    );
    const apply = (v: number, spec: TransactionSpec, pause = 0) => {
      if (pause && um.lastChange > 0) um.lastChange -= pause;
      const tr = states[v].update(spec);
      states[v] = tr.state;
      ydoc.transact(() => {
        let shift = 0;
        tr.changes.iterChanges((fa, ta, _fb, _tb, ins) => {
          if (ta > fa) ytext.delete(fa + shift, ta - fa);
          if (ins.length) ytext.insert(fa + shift, ins.toString());
          shift += ins.length - (ta - fa);
        });
      }, origins[v]);
      // The other views receive the change like a remote update (no user event).
      for (let o = 0; o < states.length; o++) if (o !== v) states[o] = states[o].update({ changes: tr.changes }).state;
    };
    return { um, ytext, apply };
  }

  it('EV-05: a cell in one view and typing in the other within 500 ms are two steps (one scope per undo manager)', () => {
    const { um, ytext, apply } = setup('Text\n| a |', 2);
    apply(0, cellEdit(41, 7, 'x'));
    apply(1, typing(4, '!'), 100);
    expect(ytext.toString()).toBe('Text!\n| xa |');
    expect(um.undoStack.length).toBe(2);
    um.undo();
    expect(ytext.toString()).toBe('Text\n| xa |');
    // And the other way round: typing in view 2, then a cell in view 1.
    apply(1, typing(4, '?'), 100);
    apply(0, cellEdit(42, 8, 'y'), 100);
    expect(um.undoStack.length).toBe(3);
    um.undo();
    expect(ytext.toString()).toBe('Text?\n| xa |');
  });

  it('EV-05 counter-check: without a shared scope the two views merge (the old behaviour)', () => {
    const { um, apply } = setup('Text\n| a |', 2, { scope: false });
    apply(0, cellEdit(43, 7, 'x'));
    apply(1, typing(4, '!'), 100);
    expect(um.undoStack.length).toBe(1);
  });

  it('EV-06: the automatic table of contents during a pause in a cell does not split the cell\'s step', () => {
    const auto = Annotation.define<boolean>();
    const { um, ytext, apply } = setup('# T\n\n| a |', 1, { follows: (tr) => tr.annotation(auto) === true });
    const toc = (insert: string): TransactionSpec => ({ changes: { from: 0, insert }, userEvent: 'input.toc', annotations: auto.of(true) });
    apply(0, cellEdit(44, 7, 'x'));
    apply(0, toc('[T]\n'), 800);
    apply(0, cellEdit(44, 12, 'y'), 300);
    apply(0, cellEdit(44, 13, 'z'), 2000);
    expect(ytext.toString()).toBe('[T]\n# T\n\n| xyza |');
    expect(um.undoStack.length).toBe(1);
    um.undo();
    expect(ytext.toString()).toBe('# T\n\n| a |');
    // Plain typing: the follow-up keeps the undo manager's own grouping (a step of its own after 500 ms).
    apply(0, typing(3, '!'));
    apply(0, toc('[T]\n'), 800);
    expect(um.undoStack.length).toBe(2);
    // Typing after the follow-up is still a step apart from the next cell.
    apply(0, cellEdit(45, 12, 'q'), 100);
    expect(um.undoStack.length).toBe(3);
  });
});
