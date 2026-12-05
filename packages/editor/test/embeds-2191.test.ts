import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView, type DecorationSet } from '@codemirror/view';
import { ensureSyntaxTree } from '@codemirror/language';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { createLinkResolver, renderMarkdown } from '@vault/markdown';
import { isMarkdown } from '@vault/shared';
import { blockWidgets, type BlockWidgetOptions } from '../src/blocks';

/*
 * 2.19.1 B-4: a note embedded in the continuation line of a list item ("- Punkt", below "  ![[Ziel#Teil]]" without a
 * marker of its own) stood at the left edge as a block in the live preview; the reading view and Obsidian indent it.
 */

const FILES = ['Notiz.md'];
const resolve = createLinkResolver(FILES);
const opts: BlockWidgetOptions = {
  renderEmbed: (md) => renderMarkdown(md, { path: 'Hier.md', resolve, readNote: () => '# Notiz\n\n## Teil\nNur der Teil\n', assetUrl: (p) => `/raw/${p}` }),
  isNote: (t) => {
    const p = resolve(t, 'Hier.md');
    return !!p && isMarkdown(p);
  },
};

function noteEmbeds(doc: string) {
  let state = EditorState.create({ doc, selection: { anchor: doc.length }, extensions: [markdown({ base: markdownLanguage }), blockWidgets(opts)] });
  ensureSyntaxTree(state, state.doc.length, 1e9);
  state = state.update({}).state;
  const out: { text: string; inline: boolean; block: boolean }[] = [];
  for (const d of state.facet(EditorView.decorations)) {
    if (typeof d === 'function') continue;
    (d as DecorationSet).between(0, state.doc.length, (from, to, v) => {
      if (v.spec.widget?.constructor.name === 'NoteEmbedWidget') out.push({ text: state.doc.sliceString(from, to), inline: v.spec.widget.inline, block: !!v.spec.block });
    });
  }
  return out;
}

describe('B-4: embeds in a list item’s continuation line', () => {
  it('indented under "- Punkt": after the indentation, inline like the line’s text (not a block at the left edge)', () => {
    expect(noteEmbeds('- Punkt\n  ![[Notiz#Teil]]\n\nEnde')).toEqual([{ text: '![[Notiz#Teil]]', inline: true, block: false }]);
    // Tab-indented under a nested item, and a paragraph of the item after a blank line.
    expect(noteEmbeds('- Punkt\n\t- Tiefer\n\t  ![[Notiz]]\n\nEnde')).toEqual([{ text: '![[Notiz]]', inline: true, block: false }]);
    expect(noteEmbeds('- Punkt\n\n  ![[Notiz]]\n\nEnde')).toEqual([{ text: '![[Notiz]]', inline: true, block: false }]);
  });

  it('unchanged: own marker (inline after it), alone at the left or indented outside a list (block)', () => {
    expect(noteEmbeds('- ![[Notiz]]\n\nEnde')).toEqual([{ text: '![[Notiz]]', inline: true, block: false }]);
    expect(noteEmbeds('Text\n\n![[Notiz]]\n\nEnde')).toEqual([{ text: '![[Notiz]]', inline: false, block: true }]);
    expect(noteEmbeds('Text\n\n  ![[Notiz]]\n\nEnde')).toEqual([{ text: '  ![[Notiz]]', inline: false, block: true }]);
  });
});
