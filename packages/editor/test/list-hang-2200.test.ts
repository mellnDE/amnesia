import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { ensureSyntaxTree } from '@codemirror/language';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { listTextStart } from '../src/list-hang';

/** 2.20: hanging indent of wrapped list items – where the text of an item starts. */
function at(doc: string, line: number) {
  const state = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] });
  ensureSyntaxTree(state, state.doc.length, 5000);
  const l = state.doc.line(line);
  const start = listTextStart(state, l.from);
  return start === null ? null : start - l.from;
}

describe('listTextStart', () => {
  it('finds the text after bullet, number, checkbox and indentation', () => {
    expect(at('- eins', 1)).toBe(2);
    expect(at('- eins\n\t- zwei', 2)).toBe(3);
    expect(at('- eins\n    - zwei', 2)).toBe(6);
    expect(at('1. eins', 1)).toBe(3);
    expect(at('- [ ] Aufgabe', 1)).toBe(6);
    expect(at('- [x] erledigt', 1)).toBe(6);
  });
  it('is no list item in code, in plain text or without text', () => {
    expect(at('```\n- kein Punkt\n```', 2)).toBeNull();
    expect(at('Text - mit Strich', 1)).toBeNull();
    expect(at('- ', 1)).toBeNull();
    expect(at('> - Zitat', 1)).toBeNull();
  });
});
