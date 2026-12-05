import { describe, expect, it } from 'vitest';
import { EditorState, type TransactionSpec } from '@codemirror/state';
import { CompletionContext, type Completion } from '@codemirror/autocomplete';
import type { EditorView } from '@codemirror/view';
import { fileLink, type LinkFormat } from '@vault/markdown';
import { linkCompletion } from '../src/index';

/** 2.18.2 (Q-7): the [[ completion writes links in the vault's link format, Markdown links too (like Obsidian). */
const FILES = ['Notizen/Heute.md', 'Projekte/Plan.md', 'Anhänge/Bild 1.png', 'Anhänge/Tanz.gif', 'Anhänge/Bericht.docx'];

async function complete(doc: string, label: string, o: { useWikilinks: boolean; linkFormat?: LinkFormat }) {
  const linkFor = (p: string, embed: boolean) => fileLink(p, { fromPath: 'Notizen/Heute.md', allPaths: FILES, linkFormat: o.linkFormat ?? 'shortest', useWikilinks: o.useWikilinks, embed });
  const cursor = doc.indexOf('|');
  const text = doc.replace('|', '');
  const view = {
    state: EditorState.create({ doc: text, selection: { anchor: cursor } }),
    dispatch(...specs: TransactionSpec[]) {
      view.state = view.state.update(...specs).state;
    },
  };
  const result = (await linkCompletion(() => FILES, undefined, undefined, linkFor)(new CompletionContext(view.state, cursor, true)))!;
  const option = result.options.find((c) => c.label === label)!;
  const to = cursor;
  if (typeof option.apply === 'function') option.apply(view as unknown as EditorView, option as Completion, result.from, to);
  else view.dispatch({ changes: { from: result.from, to, insert: option.apply ?? option.label } });
  const doc2 = view.state.doc.toString();
  const head = view.state.selection.main.head;
  // The document with the cursor as "|" (for the cursor tests).
  last = doc2.slice(0, head) + '|' + doc2.slice(head);
  return doc2;
}
let last = '';

describe('[[ completion and the link format', () => {
  it('Markdown links: [[Pla → [Plan](../Projekte/Plan.md) (relative), also with a closing ]]', async () => {
    expect(await complete('Siehe [[Pla|', 'Plan', { useWikilinks: false, linkFormat: 'relative' })).toBe('Siehe [Plan](../Projekte/Plan.md)');
    expect(await complete('Siehe [[Pla|]] mehr', 'Plan', { useWikilinks: false })).toBe('Siehe [Plan](Plan.md) mehr');
  });

  it('Markdown links: an embed ![[Bi → ![](Bild%201.png)', async () => {
    expect(await complete('![[Bi|]]', 'Bild 1.png', { useWikilinks: false })).toBe('![](Bild%201.png)');
  });

  it('wikilinks follow the link format too', async () => {
    expect(await complete('[[Pla|', 'Plan', { useWikilinks: true })).toBe('[[Plan]]');
    expect(await complete('[[Pla|]]', 'Plan', { useWikilinks: true, linkFormat: 'absolute' })).toBe('[[Projekte/Plan]]');
  });
});

describe('2.30: pictures from the [[ suggestions are embedded; the cursor goes after the link', () => {
  it('[[Tan → ![[Tanz.gif]] (GIF, PNG …), also when ![[ was typed; notes and other files stay links', async () => {
    expect(await complete('Hier [[Tan|]] mehr', 'Tanz.gif', { useWikilinks: true })).toBe('Hier ![[Tanz.gif]] mehr');
    expect(await complete('[[Tan|', 'Tanz.gif', { useWikilinks: true })).toBe('![[Tanz.gif]]');
    expect(await complete('![[Tan|]]', 'Tanz.gif', { useWikilinks: true })).toBe('![[Tanz.gif]]');
    expect(await complete('[[Bil|]]', 'Bild 1.png', { useWikilinks: true })).toBe('![[Bild 1.png]]');
    expect(await complete('[[Pla|]]', 'Plan', { useWikilinks: true })).toBe('[[Plan]]');
    expect(await complete('[[Ber|]]', 'Bericht.docx', { useWikilinks: true })).toBe('[[Bericht.docx]]');
  });

  it('Markdown links: [[Tan → ![](Tanz.gif)', async () => {
    expect(await complete('[[Tan|]]', 'Tanz.gif', { useWikilinks: false })).toBe('![](Tanz.gif)');
  });

  it('the cursor ends after a closing ]] that was there already (auto-closed), not inside the link', async () => {
    await complete('[[Pla|]] und', 'Plan', { useWikilinks: true });
    expect(last).toBe('[[Plan]]| und');
    await complete('[[Tan|]]', 'Tanz.gif', { useWikilinks: true });
    expect(last).toBe('![[Tanz.gif]]|');
    await complete('[[Pla|', 'Plan', { useWikilinks: true });
    expect(last).toBe('[[Plan]]|');
  });
});
