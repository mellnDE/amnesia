import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { EditorView, type DecorationSet } from '@codemirror/view';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { fileLink } from '@vault/markdown';
import { blockWidgets } from '../src/blocks';

/** 2.18.2: with "Markdown links" (useWikilinks off) a base is embedded as ![](x.base): shown live like ![[x.base]]. */
function bases(doc: string) {
  const state = EditorState.create({ doc: doc + '\n\nEnde', selection: { anchor: doc.length + 6 }, extensions: [markdown({ base: markdownLanguage }), blockWidgets({ mountBase: () => () => {} })] });
  const out: { path?: string; view?: string }[] = [];
  for (const d of state.facet(EditorView.decorations)) {
    if (typeof d === 'function') continue;
    (d as DecorationSet).between(0, state.doc.length, (_f, _t, v) => {
      const spec = (v.spec.widget as { spec?: { path?: string; view?: string } } | undefined)?.spec;
      if (spec?.path) out.push({ path: spec.path, view: spec.view });
    });
  }
  return out;
}

describe('embedded bases as Markdown embeds (live preview)', () => {
  it('the link the vault writes with useWikilinks off is a base widget', () => {
    const link = fileLink('Bases/Unbenannt 1.base', { fromPath: 'Notizen/Heute.md', allPaths: ['Bases/Unbenannt 1.base'], linkFormat: 'relative', useWikilinks: false, embed: true });
    expect(link).toBe('![](../Bases/Unbenannt%201.base)');
    expect(bases(link)).toEqual([{ path: '../Bases/Unbenannt 1.base', view: undefined }]);
  });

  it('<…>, %20 and a view after #', () => {
    expect(bases('![](<Projekte Liste.base>)')).toEqual([{ path: 'Projekte Liste.base', view: undefined }]);
    expect(bases('![](Projekte%20Liste.base#Offene%20Punkte)')).toEqual([{ path: 'Projekte Liste.base', view: 'Offene Punkte' }]);
    expect(bases('![[Projekte.base#Tabelle]]')).toEqual([{ path: 'Projekte.base', view: 'Tabelle' }]);
    expect(bases('![](bild.png)')).toEqual([]);
    expect(bases('Text ![](x.base)')).toEqual([]);
  });
});
