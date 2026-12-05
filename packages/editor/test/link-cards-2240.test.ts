import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView, type DecorationSet } from '@codemirror/view';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { linkCards } from '../src/link-cards';

/** 2.24: link cards in the live preview – which lines, and the address as text while the cursor is in the line. */

const mount = () => ({ update: () => {}, destroy: () => {} });

function cards(state: EditorState): string[] {
  const out: string[] = [];
  for (const d of state.facet(EditorView.decorations)) {
    if (typeof d === 'function') continue;
    (d as DecorationSet).between(0, state.doc.length, (_f, _t, v) => {
      const w = v.spec.widget as { url?: string } | undefined;
      if (w?.url) out.push(w.url);
    });
  }
  return out;
}

const make = (doc: string, anchor = 0, enabled = () => true) => EditorState.create({ doc, selection: { anchor }, extensions: [markdown({ base: markdownLanguage }), linkCards({ mount, enabled })] });

describe('link cards in the editor', () => {
  const doc = 'Video:\nhttps://www.youtube.com/watch?v=Jf4rN7aQx2E\n\n[Härte](https://example.org/h)\n\nMehr bei https://example.org/x im Satz.\n<https://example.org/plain>\n\n- https://example.org/liste\n\n```\nhttps://example.org/code\n```\n';
  it('only lines that are nothing but a web link; not in sentences, lists, code or with angle brackets', () => {
    expect(cards(make(doc, 0))).toEqual(['https://www.youtube.com/watch?v=Jf4rN7aQx2E', 'https://example.org/h']);
  });
  it('the cursor in the line shows the address; leaving it brings the card back', () => {
    let s = make(doc, 0);
    const at = doc.indexOf('https://www.youtube');
    s = s.update({ selection: { anchor: at + 5 } }).state;
    expect(cards(s)).toEqual(['https://example.org/h']);
    s = s.update({ selection: { anchor: 0 } }).state;
    expect(cards(s)).toHaveLength(2);
  });
  it('follows edits: a line typed into a link becomes a card, a changed line loses it', () => {
    let s = make('Text\n', 0);
    s = s.update({ changes: { from: 5, insert: 'https://example.org/neu' }, selection: { anchor: 0 } }).state;
    expect(cards(s)).toEqual(['https://example.org/neu']);
    s = s.update({ changes: { from: 5, insert: 'Siehe ' } }).state;
    expect(cards(s)).toEqual([]);
  });
  it('off: setting, frontmatter `linkvorschau: false`, and the frontmatter itself', () => {
    expect(cards(make(doc, 0, () => false))).toEqual([]);
    expect(cards(make(`---\nlinkvorschau: false\n---\n${doc}`, 0))).toEqual([]);
    const fm = '---\nquelle: x\n---\nhttps://example.org/a\n';
    expect(cards(make(fm, 0))).toEqual(['https://example.org/a']);
    // Switched in place: typing the property removes the cards.
    let s = make(fm, fm.length);
    s = s.update({ changes: { from: 4, insert: 'linkvorschau: false\n' } }).state;
    expect(cards(s)).toEqual([]);
  });
});
