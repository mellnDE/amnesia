import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { ensureSyntaxTree } from '@codemirror/language';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { anyTaskList, buildDecorations } from '../src/live-preview';

/** Replacing ranges of the live preview that cross a line break (CodeMirror forbids them from a view plugin). */
function crossing(doc: string, cursor = doc.length) {
  const state = EditorState.create({ doc, selection: { anchor: cursor }, extensions: [markdown({ base: markdownLanguage, extensions: anyTaskList })] });
  ensureSyntaxTree(state, state.doc.length, 5000);
  const set = buildDecorations({ state, visibleRanges: [{ from: 0, to: state.doc.length }] }, { resolveImage: () => 'blob:x', linkExists: () => true });
  const bad: string[] = [];
  set.between(0, state.doc.length, (from, to, v) => {
    if (to > from && (v as { point?: boolean }).point && state.doc.sliceString(from, to).includes('\n')) bad.push(JSON.stringify(state.doc.sliceString(from, to)));
  });
  return bad;
}

const MULTILINE = [
  'A [a](Z.md "Titel\nzweite Zeile") E',
  'A [a](Z.md\n"Titel") E',
  'A ![bild](x.png\n"T") E',
  'A [a\nb](Z.md) E',
  '==Hervor\nhebung== x',
  '%%Kommentar\nzwei%% x',
  '**fett\nweiter** x',
  '`code\nweiter` x',
  '[[Ziel\n]] x',
  '<span style="color: red">rot\nweiter</span> x',
  '- [ ] Aufgabe\n  weiter',
  '> [!note] Titel\n> Inhalt',
  'Text[^1]\n\n[^1]: Fuß\n  note',
  '$a\nb$ x',
  '| a | b |\n|---|---|\n| [x](y.md\n"t") | c |',
];

describe('Q-104: no replacing decoration over a line break (live preview)', () => {
  it.each(MULTILINE)('%j', (doc) => {
    expect(crossing(doc, 0)).toEqual([]);
    expect(crossing(doc + '\n\nEnde')).toEqual([]);
  });

  it('a link on one line is still hidden as before', () => {
    const doc = 'A [a](Z.md "Titel") E\n\nEnde';
    const state = EditorState.create({ doc, selection: { anchor: doc.length }, extensions: [markdown({ base: markdownLanguage })] });
    ensureSyntaxTree(state, doc.length, 5000);
    let hidden = 0;
    buildDecorations({ state, visibleRanges: [{ from: 0, to: doc.length }] }, {}).between(0, doc.length, (f, t, v) => void ((v as { point?: boolean }).point && t > f && hidden++));
    expect(hidden).toBe(2);
  });

  it('fuzz: random Markdown with line breaks never gives one', () => {
    const parts = ['[', ']', '(', ')', '![', '[[', ']]', '==', '%%', '**', '*', '`', '"', '\n', '\n\n', ' ', 'x', 'Z.md', 'bild.png', '#tag', '- ', '> ', '| ', '<mark>', '</mark>', '^id', '$', '~~', '- [/] '];
    let seed = 42;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed % n);
    for (let i = 0; i < 400; i++) {
      let doc = '';
      const len = 4 + rnd(30);
      for (let j = 0; j < len; j++) doc += parts[rnd(parts.length)];
      expect(crossing(doc, rnd(doc.length + 1)), doc).toEqual([]);
    }
  });
});
