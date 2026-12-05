import { describe, expect, it, vi } from 'vitest';
import { EditorState, type TransactionSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { fileLink, markdownEditor } from '@vault/editor';

vi.mock('../src/lib/connection', () => ({ IS_NATIVE: false, api: { createEntry: async (_v: string, path: string) => ({ path }) } }));
const { insertBase } = await import('../src/workspace/FileTree');

/** 2.18.2 (Q-1): "Neue Base einfügen" writes the embed in the vault's link format; the cursor goes behind it. */
function setup(doc: string, cursor: number, useWikilinks: boolean) {
  const files = ['Notizen/Heute.md'];
  const linkFor = (p: string, embed: boolean) => fileLink(p, { fromPath: 'Notizen/Heute.md', allPaths: [...files, p], linkFormat: 'shortest', useWikilinks, embed });
  const view = {
    state: EditorState.create({ doc, selection: { anchor: cursor }, extensions: markdownEditor({ getFiles: () => files, linkFor }) }),
    dispatch(...specs: TransactionSpec[]) {
      view.state = view.state.update(...specs).state;
    },
    focus() {},
  };
  const store = { getState: () => ({ entries: new Map(), vault: { id: 'v' }, newNoteFolder: () => 'Bases' }) };
  return { view: view as typeof view & EditorView, store: store as any };
}

describe('insertBase', () => {
  it('Markdown links: ![](Unbenannt.base); cursor right behind the embed after a line break', async () => {
    const { view, store } = setup('Text', 4, false);
    await insertBase(store, view, 'Notizen/Heute.md');
    expect(view.state.doc.toString()).toBe('Text\n![](Unbenannt.base)\n');
    expect(view.state.selection.main.head).toBe('Text\n![](Unbenannt.base)'.length);
  });

  it('wikilinks at the start of a line', async () => {
    const { view, store } = setup('', 0, true);
    await insertBase(store, view, 'Notizen/Heute.md');
    expect(view.state.doc.toString()).toBe('![[Unbenannt.base]]\n');
    expect(view.state.selection.main.head).toBe('![[Unbenannt.base]]'.length);
  });
});
