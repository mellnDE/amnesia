import { beforeAll, describe, expect, it } from 'vitest';
import { EditorSelection, EditorState, Transaction, type TransactionSpec } from '@codemirror/state';
import { markdown } from '@codemirror/lang-markdown';
import { foldedRanges } from '@codemirror/language';
import type { EditorView } from '@codemirror/view';
import { setLanguage } from '@vault/shared';
import { EDITOR_COMMANDS, setDateInsertFormat } from '../src/commands';

/** Q-79 (2.18.2): Obsidian's common editor commands in the palette and the shortcut catalog. */

/** Just enough of an EditorView for the commands (they read the state and dispatch). */
function fakeView(doc: string, cursor = 0, readOnly = false) {
  const v = {
    state: EditorState.create({ doc, selection: EditorSelection.cursor(cursor), extensions: [markdown(), EditorState.readOnly.of(readOnly)] }),
    dispatch(tr: Transaction | TransactionSpec) {
      v.state = (tr instanceof Transaction ? tr : v.state.update(tr)).state;
    },
    focus() {},
    // Layout queries of the line and fold commands, by lines.
    lineBlockAt(pos: number) {
      const l = v.state.doc.lineAt(pos);
      return { from: l.from, to: l.to, length: l.length, top: 0, bottom: 0, height: 0 };
    },
    moveVertically(range: { head: number }, forward: boolean) {
      const l = v.state.doc.lineAt(range.head);
      const n = Math.min(v.state.doc.lines, Math.max(1, l.number + (forward ? 1 : -1)));
      return EditorSelection.cursor(v.state.doc.line(n).from);
    },
  };
  return v as unknown as EditorView & { state: EditorState };
}
const run = (id: string, v: EditorView) => EDITOR_COMMANDS.find((c) => c.id === id)!.run(v);

beforeAll(() => setLanguage('de'));

describe('new editor commands', () => {
  it('are in the list with a name, without default shortcuts', () => {
    const ids = ['insert.date', 'insert.time', 'format.heading1', 'format.heading6', 'format.heading0', 'line.duplicate', 'line.up', 'line.down', 'line.delete', 'fold.all', 'fold.none'];
    for (const id of ids) {
      const c = EDITOR_COMMANDS.find((x) => x.id === id);
      expect(c, id).toBeDefined();
      expect(c!.name).not.toBe('');
      expect(c!.hotkey).toBe('');
    }
    expect(new Set(EDITOR_COMMANDS.map((c) => c.id)).size).toBe(EDITOR_COMMANDS.length);
    expect(EDITOR_COMMANDS.find((c) => c.id === 'format.heading2')!.name).toBe('Überschrift 2 setzen/entfernen');
  });

  it('insert date and time in the formats the app sets', () => {
    setDateInsertFormat((kind) => (kind === 'date' ? '20.10.2026' : '14:05'));
    const v = fakeView('Heute: ', 7);
    run('insert.date', v);
    run('insert.time', v);
    expect(v.state.doc.toString()).toBe('Heute: 20.10.202614:05');
    // Read-only notes stay as they are.
    const ro = fakeView('x', 0, true);
    expect(run('insert.date', ro)).toBe(false);
  });

  it('set, change and remove headings', () => {
    const v = fakeView('Titel', 0);
    run('format.heading2', v);
    expect(v.state.doc.toString()).toBe('## Titel');
    run('format.heading3', v);
    expect(v.state.doc.toString()).toBe('### Titel');
    run('format.heading3', v);
    expect(v.state.doc.toString()).toBe('Titel');
    run('format.heading1', v);
    run('format.heading0', v);
    expect(v.state.doc.toString()).toBe('Titel');
  });

  it('duplicate, move and delete lines', () => {
    const v = fakeView('a\nb\nc', 2);
    run('line.duplicate', v);
    expect(v.state.doc.toString()).toBe('a\nb\nb\nc');
    run('line.up', v);
    expect(v.state.doc.toString()).toBe('a\nb\nb\nc');
    const w = fakeView('a\nb\nc', 2);
    run('line.up', w);
    expect(w.state.doc.toString()).toBe('b\na\nc');
    run('line.down', w);
    run('line.down', w);
    expect(w.state.doc.toString()).toBe('a\nc\nb');
    run('line.delete', w);
    expect(w.state.doc.toString()).toBe('a\nc');
  });

  it('fold all and unfold all headings', () => {
    const v = fakeView('# Eins\nText\n# Zwei\nMehr\n', 0);
    run('fold.all', v);
    expect(foldedRanges(v.state).size).toBe(2);
    run('fold.none', v);
    expect(foldedRanges(v.state).size).toBe(0);
  });
});
