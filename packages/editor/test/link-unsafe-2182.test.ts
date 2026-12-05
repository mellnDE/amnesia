import { describe, expect, it } from 'vitest';
import { EditorState, type TransactionSpec } from '@codemirror/state';
import { CompletionContext, type Completion } from '@codemirror/autocomplete';
import type { EditorView } from '@codemirror/view';
import { fileLink } from '@vault/markdown';
import { defaultFileLink, linkCompletion } from '../src/index';

/** 2.18.2 Welle 4 (Q-132): new links to names a wikilink cannot carry ("#", "^", "[", "]", "|"). */
const FILES = ['Notizen/Heute.md', 'C# Grundlagen.md', 'Foto [1].png'];

async function complete(doc: string, label: string) {
  const linkFor = (p: string, embed: boolean) => fileLink(p, { fromPath: 'Notizen/Heute.md', allPaths: FILES, linkFormat: 'shortest', useWikilinks: true, embed });
  const cursor = doc.indexOf('|');
  const view = {
    state: EditorState.create({ doc: doc.replace('|', ''), selection: { anchor: cursor } }),
    dispatch(...specs: TransactionSpec[]) {
      view.state = view.state.update(...specs).state;
    },
  };
  const result = (await linkCompletion(() => FILES, undefined, undefined, linkFor)(new CompletionContext(view.state, cursor, true)))!;
  const option = result.options.find((c) => c.label === label)!;
  if (typeof option.apply === 'function') option.apply(view as unknown as EditorView, option as Completion, result.from, cursor);
  else view.dispatch({ changes: { from: result.from, to: cursor, insert: option.apply ?? option.label } });
  return view.state.doc.toString();
}

describe('Q-132: [[ completion and drop/paste with such names', () => {
  it('[[C → a Markdown link instead of [[C# Grundlagen]] (= heading "Grundlagen" of "C")', async () => {
    expect(await complete('Siehe [[C|', 'C# Grundlagen')).toBe('Siehe [C# Grundlagen](C%23%20Grundlagen.md)');
    expect(await complete('Siehe [[C|]] mehr', 'C# Grundlagen')).toBe('Siehe [C# Grundlagen](C%23%20Grundlagen.md) mehr');
    expect(await complete('![[Fo|]]', 'Foto [1].png')).toBe('![](Foto%20%5B1%5D.png)');
  });

  it('the fallback without vault settings too; other names stay wikilinks', () => {
    expect(defaultFileLink('Anhänge/Foto [1].png', true)).toBe('![](Foto%20%5B1%5D.png)');
    expect(defaultFileLink('C# Grundlagen.md', false)).toBe('[C# Grundlagen](C%23%20Grundlagen.md)');
    expect(defaultFileLink('Anhänge/Bild 1.png', true)).toBe('![[Bild 1.png]]');
    expect(defaultFileLink('Ordner/Plan.md', false)).toBe('[[Plan]]');
  });
});
