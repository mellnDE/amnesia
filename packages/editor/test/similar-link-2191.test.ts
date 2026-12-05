import { describe, expect, it } from 'vitest';
import { EditorSelection, EditorState, type TransactionSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { undo } from '@codemirror/commands';
import { linkAppendText, linkPlace, markdownEditor, markdownPrefix, placeFileLinks } from '../src/index';

// 2.19.1, B-9: "Verlinken" of the similar notes put the link at the cursor even when the user never put it anywhere –
// at 0 in a freshly opened note, "# Ziele" became "[[Team]] # Ziele".

function editor(doc: string) {
  const view = {
    state: EditorState.create({ doc, extensions: markdownEditor({ getFiles: () => [] }) }),
    dispatch(...specs: TransactionSpec[]) {
      view.state = view.state.update(...specs).state;
    },
    focus() {},
  };
  return view as typeof view & EditorView;
}
const click = (v: EditorView, pos: number) => v.dispatch({ selection: EditorSelection.cursor(pos), userEvent: 'select.pointer' });

describe('where "Verlinken" puts the link (B-9)', () => {
  it('a freshly opened note (cursor at 0, never placed): a line of its own at the end, after a blank line; undo takes it back', () => {
    const v = editor('# Ziele\n\nMehr Zeit.');
    expect(linkPlace(v.state)).toBe('end');
    placeFileLinks(v, ['[[Team]]']);
    expect(v.state.doc.toString()).toBe('# Ziele\n\nMehr Zeit.\n\n[[Team]]');
    // The cursor stays where it was.
    expect(v.state.selection.main.head).toBe(0);
    // A second one goes below it, still not "placed by the user".
    placeFileLinks(v, ['[[Plan]]']);
    expect(v.state.doc.toString()).toBe('# Ziele\n\nMehr Zeit.\n\n[[Team]]\n\n[[Plan]]');
    undo(v);
    undo(v);
    expect(v.state.doc.toString()).toBe('# Ziele\n\nMehr Zeit.');
  });

  it('a cursor set by a restored place or a remote change does not count; a click, arrow keys or typing do', () => {
    const v = editor('# Ziele\n\nMehr Zeit.');
    v.dispatch({ selection: EditorSelection.cursor(12) });
    expect(linkPlace(v.state)).toBe('end');
    v.dispatch({ changes: { from: 0, insert: 'x' } });
    expect(linkPlace(v.state)).toBe('end');
    click(v, 13);
    expect(linkPlace(v.state)).toBe('cursor');
    const keys = editor('Text');
    keys.dispatch({ selection: EditorSelection.cursor(2), userEvent: 'select' });
    expect(linkPlace(keys.state)).toBe('cursor');
    const typed = editor('Text');
    typed.dispatch({ changes: { from: 4, insert: '!' }, selection: EditorSelection.cursor(5), userEvent: 'input.type' });
    expect(linkPlace(typed.state)).toBe('cursor');
  });

  it('placed by the user: at the cursor – but never in the frontmatter or at the start of a heading', () => {
    const v = editor('---\ntags: [a]\n---\n# Ziele\n\nMehr Zeit für das Team.');
    const at = v.state.doc.toString().indexOf('das');
    click(v, at);
    placeFileLinks(v, ['[[Team]]']);
    expect(v.state.doc.toString()).toContain('Mehr Zeit für [[Team]] das Team.');
    // In the frontmatter: at the end.
    const fm = editor('---\ntags: [a]\n---\nText');
    click(fm, 6);
    placeFileLinks(fm, ['[[Team]]']);
    expect(fm.state.doc.toString()).toBe('---\ntags: [a]\n---\nText\n\n[[Team]]');
    // At the start of a heading: at the end (inside the heading text it is the user's choice).
    const h = editor('# Ziele\n');
    click(h, 0);
    placeFileLinks(h, ['[[Team]]']);
    expect(h.state.doc.toString()).toBe('# Ziele\n\n[[Team]]');
  });

  it('the blank line before an appended link only where needed', () => {
    expect(linkAppendText('', ['[[A]]'])).toBe('[[A]]');
    expect(linkAppendText('x', ['[[A]]'])).toBe('\n\n[[A]]');
    expect(linkAppendText('x\n', ['[[A]]'])).toBe('\n[[A]]');
    expect(linkAppendText('\n\n', ['[[A]]', '[[B]]'])).toBe('[[A]]\n[[B]]');
  });
});

describe('a cursor the user put there still never breaks the structure (B-9 M2)', () => {
  const place = (doc: string, pos: number) => {
    const v = editor(doc);
    click(v, pos);
    placeFileLinks(v, ['[[Team]]']);
    return v.state.doc.toString();
  };

  it('the reviewer’s cases go to the end', () => {
    // Before the frontmatter and at the end of its closing line.
    expect(place('---\ntags: [a]\n---\nText', 0)).toBe('---\ntags: [a]\n---\nText\n\n[[Team]]');
    expect(place('---\ntags: [a]\n---\nText', 17)).toBe('---\ntags: [a]\n---\nText\n\n[[Team]]');
    // In a heading's #s, before a task box.
    expect(place('## Ziele\nx', 1)).toBe('## Ziele\nx\n\n[[Team]]');
    expect(place('- [ ] Aufgabe', 0)).toBe('- [ ] Aufgabe\n\n[[Team]]');
    expect(place('> - [x] Erledigt', 3)).toBe('> - [x] Erledigt\n\n[[Team]]');
  });

  it('after the prefix and in the text it stays at the cursor', () => {
    expect(place('## Ziele', 3)).toBe('## [[Team]] Ziele');
    expect(place('- [ ] Aufgabe', 6)).toBe('- [ ] [[Team]] Aufgabe');
    expect(place('---\ntags: [a]\n---\nText', 18)).toBe('---\ntags: [a]\n---\n[[Team]] Text');
  });

  it('measures the prefix of headings, lists, tasks and quotes, also nested', () => {
    expect(markdownPrefix('## Ziele')).toBe(3);
    expect(markdownPrefix('#tag am Anfang')).toBe(0);
    expect(markdownPrefix('- [ ] Aufgabe')).toBe(6);
    expect(markdownPrefix('  1. Punkt')).toBe(5);
    expect(markdownPrefix('> > - Zitat')).toBe(6);
    expect(markdownPrefix('- [ ]')).toBe(5);
    expect(markdownPrefix('Text - kein Präfix')).toBe(0);
  });
});

describe('a selection is never replaced (B-9, decision of the lead)', () => {
  it('the link goes behind the selection’s end with a blank; also a selection of the search', () => {
    const v = editor('Mehr Zeit für das Team.');
    v.dispatch({ selection: EditorSelection.range(5, 9), userEvent: 'select.pointer' });
    placeFileLinks(v, ['[[Team]]']);
    expect(v.state.doc.toString()).toBe('Mehr Zeit [[Team]] für das Team.');
    expect(v.state.selection.main.empty).toBe(true);
    const found = editor('abc def');
    found.dispatch({ selection: EditorSelection.range(0, 3), userEvent: 'select.search' });
    placeFileLinks(found, ['[[Team]]']);
    expect(found.state.doc.toString()).toBe('abc [[Team]] def');
    // The rules hold for the end: a selection ending in the frontmatter goes to the end of the note.
    const fm2 = editor('---\ntags: [a]\n---\nText');
    fm2.dispatch({ selection: EditorSelection.range(4, 8), userEvent: 'select.pointer' });
    placeFileLinks(fm2, ['[[Team]]']);
    expect(fm2.state.doc.toString()).toBe('---\ntags: [a]\n---\nText\n\n[[Team]]');
  });
});

describe('R2 rest points: words, tags and whole lines (B-9)', () => {
  const place = (doc: string, from: number, to = from) => {
    const v = editor(doc);
    v.dispatch({ selection: EditorSelection.range(from, to), userEvent: 'select.pointer' });
    placeFileLinks(v, ['[[Team]]']);
    return v.state.doc.toString();
  };

  it('in the middle of a word or tag: behind it; never makes a tag at the line start a heading', () => {
    expect(place('#tag Text', 1)).toBe('#tag [[Team]] Text');
    expect(place('Drei Punkte', 2)).toBe('Drei [[Team]] Punkte');
    expect(place('Am Ende', 6)).toBe('Am Ende [[Team]]');
    // Before a "#" at the line start (tag or heading): at the end of the note.
    expect(place('#tag Text', 0)).toBe('#tag Text\n\n[[Team]]');
    expect(place('## Ziele', 1)).toBe('## Ziele\n\n[[Team]]');
  });

  it('a whole line with its line break (triple click): behind that line, not at the start of the next', () => {
    expect(place('Erste Zeile\nZweite', 0, 12)).toBe('Erste Zeile [[Team]]\nZweite');
  });
});
