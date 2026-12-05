import { beforeAll, describe, expect, it } from 'vitest';
import { EditorSelection, EditorState, Transaction, type TransactionSpec } from '@codemirror/state';
import { EditorView, keymap, type DecorationSet } from '@codemirror/view';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { setLanguage } from '@vault/shared';
import { blockWidgets, editTableSource, tableEdit } from '../src/blocks';
import { insertTable } from '../src/commands';
import * as M from '../src/table-model';
import { TableWidget } from '../src/table-widget';

/** 2.24: tables edited in place – the source transformations and when a table shows its Markdown. */

beforeAll(() => setLanguage('de'));

const T = '| A | B |\n| --- | :-: |\n| 1 | 2 |\n| 3 | 4 |';
const edit = (src: string, changes: M.TableChange[]) => M.applyTableChanges(src, changes);

describe('parsing', () => {
  it('splits rows on unescaped pipes, outer pipes optional', () => {
    expect(M.splitRow('| a | b \\| c |').map((c) => c.text)).toEqual(['a', 'b \\| c']);
    expect(M.splitRow('a | b').map((c) => c.text)).toEqual(['a', 'b']);
    expect(M.splitRow('| a | |').map((c) => c.text)).toEqual(['a', '']);
    expect(M.splitRow('|a|b').map((c) => c.text)).toEqual(['a', 'b']);
  });
  it('reads columns, alignment and rows (short rows padded)', () => {
    const t = M.parseTable('| A | B | C |\n|:--|:-:|--:|\n| 1 |');
    expect(t.cols).toBe(3);
    expect(t.aligns).toEqual(['left', 'center', 'right']);
    expect(M.tableRows(t)).toEqual([
      ['A', 'B', 'C'],
      ['1', '', ''],
    ]);
    expect(M.rowCount(t)).toBe(2);
  });
});

describe('cell edits', () => {
  const t = M.parseTable(T);
  it('changes only the cell’s span', () => {
    const ch = M.setCellChanges(t, 1, 1, 'zwei');
    expect(ch).toHaveLength(1);
    expect(edit(T, ch)).toBe('| A | B |\n| --- | :-: |\n| 1 | zwei |\n| 3 | 4 |');
    expect(edit(T, M.setCellChanges(t, 0, 0, 'Kopf'))).toBe('| Kopf | B |\n| --- | :-: |\n| 1 | 2 |\n| 3 | 4 |');
  });
  it('escapes pipes, makes line breaks spaces, trims, and is a no-op for the same text', () => {
    expect(edit(T, M.setCellChanges(t, 2, 0, 'a|b\nc '))).toBe('| A | B |\n| --- | :-: |\n| 1 | 2 |\n| a\\|b c | 4 |');
    expect(M.setCellChanges(t, 1, 0, ' 1 ')).toEqual([]);
    expect(M.unescapeCell(M.escapeCell('x | y'))).toBe('x | y');
    // An already escaped pipe stays one escape.
    expect(M.escapeCell('a\\|b')).toBe('a\\|b');
  });
  it('an empty cell keeps the table valid', () => {
    const out = edit(T, M.setCellChanges(t, 1, 0, ''));
    expect(out.split('\n')[2]).toBe('|  | 2 |');
    expect(M.tableRows(M.parseTable(out))[1]).toEqual(['', '2']);
  });
  it('a short row gets the missing cells', () => {
    const src = '| A | B | C |\n| --- | --- | --- |\n| 1 |';
    expect(edit(src, M.setCellChanges(M.parseTable(src), 1, 2, 'x'))).toBe('| A | B | C |\n| --- | --- | --- |\n| 1 | | x |');
    const open = 'A | B\n--- | ---\n1';
    const out = edit(open, M.setCellChanges(M.parseTable(open), 1, 1, 'y'));
    expect(M.tableRows(M.parseTable(out))[1]).toEqual(['1', 'y']);
  });
  it('a pipe typed into a cell does not add a column', () => {
    const out = edit(T, M.setCellChanges(t, 1, 0, '| oder |'));
    const p = M.parseTable(out);
    expect(p.lines[2].cells).toHaveLength(2);
    expect(M.unescapeCell(M.tableRows(p)[1][0])).toBe('| oder |');
  });
});

describe('rows and columns', () => {
  const t = M.parseTable(T);
  it('inserts rows above, below and at the end', () => {
    expect(edit(T, M.insertRowChanges(t, 1)).split('\n')).toEqual(['| A | B |', '| --- | :-: |', '|  |  |', '| 1 | 2 |', '| 3 | 4 |']);
    expect(edit(T, M.insertRowChanges(t, 2)).split('\n')[3]).toBe('|  |  |');
    expect(edit(T, M.insertRowChanges(t, M.rowCount(t))).split('\n')).toEqual(['| A | B |', '| --- | :-: |', '| 1 | 2 |', '| 3 | 4 |', '|  |  |']);
    // Below the header of a table without body rows.
    const head = '| A |\n| --- |';
    expect(edit(head, M.insertRowChanges(M.parseTable(head), 1))).toBe('| A |\n| --- |\n|  |');
    // Never above the header.
    expect(edit(T, M.insertRowChanges(t, 0)).split('\n')[2]).toBe('|  |  |');
  });
  it('deletes body rows, never the header', () => {
    expect(edit(T, M.deleteRowChanges(t, 1))).toBe('| A | B |\n| --- | :-: |\n| 3 | 4 |');
    expect(edit(T, M.deleteRowChanges(t, 2))).toBe('| A | B |\n| --- | :-: |\n| 1 | 2 |');
    expect(M.deleteRowChanges(t, 0)).toEqual([]);
  });
  it('inserts columns (alignment of the others kept)', () => {
    expect(edit(T, M.insertColumnChanges(t, 0))).toBe('|  | A | B |\n| --- | --- | :-: |\n|  | 1 | 2 |\n|  | 3 | 4 |');
    expect(edit(T, M.insertColumnChanges(t, 1))).toBe('| A |  | B |\n| --- | --- | :-: |\n| 1 |  | 2 |\n| 3 |  | 4 |');
    const end = M.parseTable(edit(T, M.insertColumnChanges(t, 2)));
    expect(end.cols).toBe(3);
    expect(end.aligns).toEqual([null, 'center', null]);
  });
  it('deletes columns, never the last one', () => {
    expect(edit(T, M.deleteColumnChanges(t, 0))).toBe('| B |\n| :-: |\n| 2 |\n| 4 |');
    const one = '| A |\n| --- |\n| 1 |';
    expect(M.deleteColumnChanges(M.parseTable(one), 0)).toEqual([]);
  });
  it('aligns a column through the delimiter row only', () => {
    const ch = M.alignChanges(t, 0, 'right');
    expect(ch).toHaveLength(1);
    expect(edit(T, ch).split('\n')[1]).toBe('| ---: | :-: |');
    expect(edit(T, M.alignChanges(t, 0, 'left')).split('\n')[1]).toBe('| :--- | :-: |');
    expect(edit(T, M.alignChanges(t, 1, 'center'))).toBe(T.replace('| --- | :-: |', '| --- | :---: |'));
    expect(edit(T, M.alignChanges(t, 1, null)).split('\n')[1]).toBe('| --- | --- |');
  });
  it('a 200 × 10 table: a cell edit is one small change', () => {
    const rows = [M.formatRow(Array.from({ length: 10 }, (_, i) => `H${i}`)), M.formatRow(Array(10).fill('---'))];
    for (let r = 0; r < 200; r++) rows.push(M.formatRow(Array.from({ length: 10 }, (_, i) => `${r}.${i}`)));
    const src = rows.join('\n');
    const t0 = performance.now();
    const big = M.parseTable(src);
    const ch = M.setCellChanges(big, 150, 7, 'neu');
    expect(performance.now() - t0).toBeLessThan(200);
    expect(ch).toHaveLength(1);
    expect(ch[0].to - ch[0].from).toBeLessThan(10);
    expect(M.tableRows(M.parseTable(edit(src, ch)))[150][7]).toBe('neu');
  });
});

/** Just enough of an EditorView for insertTable. */
function fakeView(doc: string, cursor: number) {
  const v = {
    state: EditorState.create({ doc, selection: EditorSelection.cursor(cursor), extensions: [markdown()] }),
    dispatch(tr: Transaction | TransactionSpec) {
      v.state = (tr instanceof Transaction ? tr : v.state.update(tr)).state;
    },
    focus() {},
    contentDOM: { querySelectorAll: () => [] },
  };
  return v as unknown as EditorView & { state: EditorState };
}

describe('insertTable', () => {
  it('keeps the first pipe and selects the first header cell', () => {
    const v = fakeView('', 0);
    insertTable(v);
    expect(v.state.doc.toString()).toBe('| Spalte 1 | Spalte 2 |\n| --- | --- |\n|  |  |\n');
    const sel = v.state.selection.main;
    expect(v.state.sliceDoc(sel.from, sel.to)).toBe('Spalte 1');
  });
  it('after text: a blank line before the table; text after the cursor moves below it', () => {
    const v = fakeView('Vorher danach', 6);
    insertTable(v);
    expect(v.state.doc.toString()).toBe('Vorher\n\n| Spalte 1 | Spalte 2 |\n| --- | --- |\n|  |  |\n\n danach');
    const t = M.parseTable(v.state.doc.toString().split('\n').slice(2, 5).join('\n'));
    expect(t.cols).toBe(2);
    const v2 = fakeView('Absatz\n', 7);
    insertTable(v2);
    expect(v2.state.doc.toString()).toBe('Absatz\n\n| Spalte 1 | Spalte 2 |\n| --- | --- |\n|  |  |\n');
  });
});

describe('live preview: the table stays rendered', () => {
  const doc = 'Vorher\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\nNachher';
  const tableFrom = doc.indexOf('| A');
  const tableTo = doc.indexOf('\n\nNachher');
  const tables = (state: EditorState) => {
    let n = 0;
    for (const d of state.facet(EditorView.decorations)) {
      if (typeof d === 'function') continue;
      (d as DecorationSet).between(0, state.doc.length, (_f, _t, v) => void (v.spec.widget instanceof TableWidget && n++));
    }
    return n;
  };
  const make = (anchor = 0) => EditorState.create({ doc, selection: { anchor }, extensions: [markdown({ base: markdownLanguage }), blockWidgets({ renderTable: () => '<table></table>' })] });

  it('with the cursor in its source (no more flipping at the edges)', () => {
    let s = make();
    expect(tables(s)).toBe(1);
    for (const pos of [tableFrom, tableFrom + 3, tableTo, tableTo - 1]) {
      s = s.update({ selection: { anchor: pos } }).state;
      expect(tables(s)).toBe(1);
    }
  });
  it('typing into its source shows the Markdown until the cursor leaves the table', () => {
    let s = make(tableTo);
    s = s.update({ changes: { from: tableTo, insert: 'x' }, selection: { anchor: tableTo + 1 }, userEvent: 'input.type' }).state;
    expect(tables(s)).toBe(0);
    s = s.update({ selection: { anchor: s.doc.length } }).state;
    expect(tables(s)).toBe(1);
  });
  it('the widget’s own edits and pastes keep it rendered', () => {
    let s = make(tableFrom + 2);
    s = s.update({ changes: { from: tableFrom + 2, insert: 'x' }, userEvent: 'input.table', annotations: tableEdit.of(true) }).state;
    expect(tables(s)).toBe(1);
    s = s.update({ changes: { from: tableFrom + 2, insert: 'y' }, userEvent: 'input.paste' }).state;
    expect(tables(s)).toBe(1);
  });
  it('EV-02 (bugfix after 2.25): typing on the blank line right under it (the text joins the table) shows the Markdown', () => {
    let s = make(tableTo + 1);
    s = s.update({ changes: { from: tableTo + 1, insert: 'x' }, selection: { anchor: tableTo + 2 }, userEvent: 'input.type' }).state;
    expect(tables(s)).toBe(0);
    s = s.update({ selection: { anchor: 0 } }).state;
    expect(tables(s)).toBe(1);
  });
  it('removing the blank line after it keeps it rendered', () => {
    let s = make(tableTo + 1);
    s = s.update({ changes: { from: tableTo, to: tableTo + 1 }, selection: { anchor: tableTo }, userEvent: 'delete.backward' }).state;
    expect(tables(s)).toBe(1);
  });
  it('a table completed while typing its delimiter row stays Markdown under the cursor', () => {
    const src = 'Text\n\n| a | b |\n| --- | --';
    let s = EditorState.create({ doc: src, selection: { anchor: src.length }, extensions: [markdown({ base: markdownLanguage }), blockWidgets({ renderTable: () => '' })] });
    s = s.update({ changes: { from: src.length, insert: '- |' }, selection: { anchor: src.length + 3 }, userEvent: 'input.type' }).state;
    expect(tables(s)).toBe(0);
    s = s.update({ selection: { anchor: 0 } }).state;
    expect(tables(s)).toBe(1);
  });
  it('"Tabelle als Markdown bearbeiten" shows the source until the cursor leaves', () => {
    let s = make();
    s = s.update({ effects: editTableSource.of(tableFrom), selection: { anchor: tableFrom + 5 } }).state;
    expect(tables(s)).toBe(0);
    s = s.update({ selection: { anchor: tableFrom + 12 } }).state;
    expect(tables(s)).toBe(0);
    s = s.update({ selection: { anchor: 0 } }).state;
    expect(tables(s)).toBe(1);
  });
});

describe('R2-F01: Tab in a table shown as Markdown', () => {
  /** The table keys of the live preview (Tab, Shift+Tab) run against a minimal view. */
  function editor(doc: string, anchor: number) {
    let state = EditorState.create({ doc, selection: { anchor }, extensions: [markdown({ base: markdownLanguage }), blockWidgets({ renderTable: () => '' })] });
    state = state.update({ effects: editTableSource.of(doc.indexOf('|')) }).state;
    const view = {
      get state() {
        return state;
      },
      dispatch(...specs: (TransactionSpec | Transaction)[]) {
        state = state.update(...(specs as TransactionSpec[])).state;
      },
    } as unknown as EditorView;
    const tab = (shift = false) => {
      for (const group of state.facet(keymap))
        for (const b of group) if (b.key === 'Tab' && (shift ? b.shift : b.run)?.(view)) return true;
      return false;
    };
    return { tab, head: () => state.selection.main.head, type: (s: string) => (state = state.update({ changes: { from: state.selection.main.head, insert: s }, selection: { anchor: state.selection.main.head + s.length } }).state), text: () => state.doc.toString() };
  }
  it('lands after the first space of an empty cell, so typed text reads "| x |"', () => {
    const doc = '| A | B |\n| --- | --- |\n| 1 |  |';
    const e = editor(doc, doc.indexOf('1') + 1);
    expect(e.tab()).toBe(true);
    e.type('2');
    expect(e.text().split('\n')[2]).toBe('| 1 | 2 |');
    // Back with Shift+Tab: the end of the filled cell's text.
    expect(e.tab(true)).toBe(true);
    expect(e.head()).toBe(e.text().indexOf('1 |', 20) + 1);
  });
  it('the first cell of the next row when it is empty', () => {
    const doc = '| A | B |\n| --- | --- |\n| 1 | 2 |\n|  |  |';
    const e = editor(doc, doc.indexOf('2') + 1);
    expect(e.tab()).toBe(true);
    e.type('x');
    expect(e.text().split('\n')[3]).toBe('| x |  |');
  });
});

describe('R2-F02: cells pasted from a spreadsheet', () => {
  it('reads tabs and line breaks, quoted cells, a trailing line break; plain text is no grid', () => {
    expect(M.parseGrid('a1\tb1\na2\tb2\n')).toEqual([['a1', 'b1'], ['a2', 'b2']]);
    expect(M.parseGrid('a\r\nb\r\n')).toEqual([['a'], ['b']]);
    expect(M.parseGrid('"zwei\nZeilen"\t"mit ""Zitat"""\nx\t')).toEqual([['zwei\nZeilen', 'mit "Zitat"'], ['x', '']]);
    expect(M.parseGrid('"halb offen\tb')).toEqual([['"halb offen', 'b']]);
    expect(M.parseGrid('nur Text')).toBeNull();
  });
  const t = M.parseTable(T);
  it('overwrites cells from the edited one on and changes only those rows', () => {
    const ch = M.pasteGridChanges(t, 1, 0, [['x', 'y']]);
    expect(ch).toHaveLength(1);
    expect(edit(T, ch)).toBe('| A | B |\n| --- | :-: |\n| x | y |\n| 3 | 4 |');
  });
  it('adds rows and columns as needed (alignment kept, pipes escaped, line breaks as spaces)', () => {
    expect(edit(T, M.pasteGridChanges(t, 2, 1, [['a|b', 'c'], ['d\ne', 'f']]))).toBe(
      '| A | B |  |\n| --- | :---: | --- |\n| 1 | 2 |  |\n| 3 | a\\|b | c |\n|  | d e | f |',
    );
  });
});
