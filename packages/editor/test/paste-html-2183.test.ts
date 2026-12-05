import { describe, expect, it, vi } from 'vitest';
import { parse } from 'parse5';
import { EditorState, type TransactionSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { DEFAULT_EDITOR_PREFS, editorPrefs, markdownEditor, pasteClipboard, prefsExtension, type ClipboardLike } from '../src/index';

/**
 * 2.18.3, Q-169: "Eingefügtes HTML in Markdown umwandeln" (Obsidian's "Convert pasted HTML to Markdown"). On (the
 * default) a web page's HTML becomes Markdown; off the HTML is ignored and `text/plain` pasted; files still upload.
 */

/* The browser's DOMParser, from parse5 (Node has no DOM): just what paste.ts reads of the nodes. */
type P5 = { nodeName: string; tagName?: string; value?: string; attrs?: { name: string; value: string }[]; childNodes?: P5[] };
const asDom = (n: P5): unknown => ({
  nodeType: n.nodeName === '#text' ? 3 : n.tagName ? 1 : 8,
  nodeValue: n.value ?? null,
  tagName: n.tagName?.toUpperCase(),
  attributes: n.attrs ?? [],
  childNodes: (n.childNodes ?? []).map(asDom),
});
const findBody = (n: P5): P5 | undefined => (n.tagName === 'body' ? n : (n.childNodes ?? []).map(findBody).find(Boolean));
vi.stubGlobal(
  'DOMParser',
  class {
    parseFromString(html: string) {
      return { body: asDom(findBody(parse(html) as unknown as P5)!) };
    }
  },
);

/** Just enough of an EditorView for the paste path (no DOM in the tests). */
function editor(pasteHtmlToMarkdown?: boolean, onFiles?: (files: File[]) => Promise<string[]>) {
  const prefs = pasteHtmlToMarkdown === undefined ? undefined : { ...DEFAULT_EDITOR_PREFS, pasteHtmlToMarkdown };
  const view = {
    state: EditorState.create({ doc: '', extensions: markdownEditor({ getFiles: () => [], prefs, onFiles }) }),
    dispatch(...specs: TransactionSpec[]) {
      view.state = view.state.update(...specs).state;
    },
  };
  return view;
}

const web = (html: string, text: string, files: File[] = []): ClipboardLike => ({
  types: ['text/html', 'text/plain', ...(files.length ? ['Files'] : [])],
  files,
  getData: (f) => (f === 'text/html' ? html : f === 'text/plain' ? text : ''),
});

const PAGE = web('<h2>Titel</h2><ul><li>Eins</li><li><a href="https://example.com/">Zwei</a></li></ul>', 'Titel\nEins\nZwei');

describe('Q-169: pasted HTML as Markdown can be switched off', () => {
  it('on (default): headings, lists and links become Markdown', () => {
    for (const v of [editor(), editor(true)]) {
      pasteClipboard(v as unknown as EditorView, PAGE);
      expect(v.state.doc.toString()).toBe('## Titel\n\n- Eins\n- [Zwei](https://example.com/)');
    }
  });

  it('off: the plain text of the clipboard, the HTML is ignored', () => {
    const v = editor(false);
    pasteClipboard(v as unknown as EditorView, PAGE);
    expect(v.state.doc.toString()).toBe('Titel\nEins\nZwei');
  });

  it('off: pictures and files on the clipboard are still uploaded', async () => {
    const onFiles = vi.fn(async () => []);
    const v = editor(false, onFiles);
    const png = new File([new Uint8Array([1])], 'shot.png', { type: 'image/png' });
    pasteClipboard(v as unknown as EditorView, web('', '', [png]));
    await vi.waitFor(() => expect(onFiles).toHaveBeenCalled());
    expect(v.state.doc.toString()).toBe('');
  });

  it('switches at runtime with the editor prefs (settings change without reopening the note)', () => {
    const v = editor(true);
    v.dispatch({ effects: editorPrefs.reconfigure(prefsExtension({ ...DEFAULT_EDITOR_PREFS, pasteHtmlToMarkdown: false })) });
    pasteClipboard(v as unknown as EditorView, PAGE);
    expect(v.state.doc.toString()).toBe('Titel\nEins\nZwei');
  });
});
