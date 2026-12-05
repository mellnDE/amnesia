import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { CompletionContext } from '@codemirror/autocomplete';
import { highlightChanges, type HighlightChoice } from '../src/highlight-model';
import { highlightColorCompletion } from '../src/index';

/** Applies a highlight to the text between "«" and "»" (or at "|" for a cursor). */
function apply(withSel: string, color: HighlightChoice) {
  const cursor = withSel.indexOf('|');
  const from = cursor >= 0 ? cursor : withSel.indexOf('«');
  const to = cursor >= 0 ? cursor : withSel.indexOf('»') - 1;
  const doc = withSel.replace('«', '').replace('»', '').replace('|', '');
  let out = doc;
  for (const c of [...highlightChanges(doc, [{ from, to }], color)].sort((x, y) => y.from - x.from)) out = out.slice(0, c.from) + c.insert + out.slice(c.to);
  return out;
}

describe('coloured highlights (Obsidian 1.14)', () => {
  it('wraps the selection with the colour emoji', () => {
    expect(apply('Ein «Wort» hier', 'red')).toBe('Ein ==🔴Wort== hier');
    expect(apply('Ein «Wort» hier', 'default')).toBe('Ein ==Wort== hier');
    expect(apply('Ein« Wort »hier', 'blue')).toBe('Ein ==🔵Wort== hier');
  });

  it('changes or removes the colour of an existing highlight (selection or cursor)', () => {
    expect(apply('a ==🔴«Wort»== b', 'green')).toBe('a ==🟢Wort== b');
    expect(apply('a ==Wo|rt== b', 'purple')).toBe('a ==🟣Wort== b');
    expect(apply('a ==🟣Wo|rt== b', 'default')).toBe('a ==Wort== b');
    expect(apply('a ==🟣Wo|rt== b', null)).toBe('a Wort b');
    expect(apply('a «==🟠Wort==» b', null)).toBe('a Wort b');
    // Cursor outside any highlight: nothing.
    expect(apply('a W|ort b', 'red')).toBe('a Wort b');
  });

  it('highlights every line on its own and keeps block prefixes outside', () => {
    expect(apply('- «eins\n- zwei»\n', 'yellow')).toBe('- ==🟡eins==\n- ==🟡zwei==\n');
    expect(apply('> «Zitat\n## Titel»', 'red')).toBe('> ==🔴Zitat==\n## ==🔴Titel==');
    // Code blocks and frontmatter stay untouched.
    expect(apply('«a\n```\ncode\n```\nb»', 'red')).toBe('==🔴a==\n```\ncode\n```\n==🔴b==');
  });

  it('keeps the markup inside colour tags (Colorful text, legacy marks)', () => {
    expect(apply('- <span style="color: red;">«eins</span>»', 'red')).toBe('- <span style="color: red;">==🔴eins==</span>');
    expect(apply('«a <span style="color: red;">b</span> c»', 'blue')).toBe('==🔵a== <span style="color: red;">==🔵b==</span> ==🔵c==');
  });

  it('suggests colours after an opening ==', () => {
    const complete = (doc: string) => {
      const state = EditorState.create({ doc });
      return highlightColorCompletion(new CompletionContext(state, doc.length, false));
    };
    const r = complete('Text ==');
    expect(r?.options.map((o) => o.label)).toEqual(['Standard', '🔴 Rot', '🟠 Orange', '🟡 Gelb', '🟢 Grün', '🔵 Blau', '🟣 Lila']);
    expect(r?.options[1].apply).toBe('🔴');
    // Closing markers get no suggestions.
    expect(complete('Text ==abc==')).toBeNull();
    expect(complete('Text =')).toBeNull();
  });
});
