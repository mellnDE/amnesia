import { describe, expect, it } from 'vitest';
import { EditorState, type TransactionSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { encodeHref, fileLink, linkInsertText, type FileLinkOptions } from '../src/file-links';
import { fileLinkIn, handleDrop, insertFiles, markdownEditor, type MarkdownEditorOptions } from '../src/index';

const FILES = ['Notizen/Plan.md', 'Notizen/Anhänge/Bild 1.png', 'Archiv/Bild 1.png', 'Anhänge/Grüße.png', 'Doku.pdf', 'Plan.md'];
const base = (o: Partial<FileLinkOptions>): FileLinkOptions => ({ fromPath: 'Notizen/Heute.md', allPaths: FILES, linkFormat: 'shortest', useWikilinks: true, embed: true, ...o });

/** A stand-in for EditorView: enough for insertFiles/handleDrop (no DOM needed). */
function fakeView(doc: string, cursor: number | [number, number], o: { readOnly?: boolean; dropAt?: number } = {}) {
  const [anchor, head] = Array.isArray(cursor) ? cursor : [cursor, cursor];
  const view = {
    state: EditorState.create({ doc, selection: { anchor, head }, extensions: o.readOnly ? [EditorState.readOnly.of(true)] : [] }),
    dispatch(...specs: TransactionSpec[]) {
      view.state = view.state.update(...specs).state;
    },
    posAtCoords: () => o.dropAt ?? null,
    focus() {},
  };
  return view as typeof view & EditorView;
}

function dropEvent(data: Record<string, string>, files: File[] = []) {
  let prevented = false;
  const e = {
    clientX: 10,
    clientY: 10,
    dataTransfer: { getData: (k: string) => data[k] ?? '', files },
    preventDefault: () => (prevented = true),
  } as unknown as DragEvent;
  return { e, prevented: () => prevented };
}

const linkFor = (p: string, embed: boolean) => fileLink(p, base({ embed, allPaths: FILES.includes(p) ? FILES : [...FILES, p] }));

describe('A-1: links in the vault link format', () => {
  it('shortest: the name, the path only when the name is not unique (like Obsidian)', () => {
    expect(fileLink('Anhänge/Grüße.png', base({}))).toBe('![[Grüße.png]]');
    expect(fileLink('Notizen/Anhänge/Bild 1.png', base({}))).toBe('![[Notizen/Anhänge/Bild 1.png]]');
    // Notes without ".md"; two "Plan" notes → path.
    expect(fileLink('Notizen/Plan.md', base({ embed: false }))).toBe('[[Notizen/Plan]]');
    expect(fileLink('Doku.pdf', base({ embed: false }))).toBe('[[Doku.pdf]]');
  });

  it('relative and absolute', () => {
    expect(fileLink('Anhänge/Grüße.png', base({ linkFormat: 'relative' }))).toBe('![[../Anhänge/Grüße.png]]');
    expect(fileLink('Notizen/Anhänge/Bild 1.png', base({ linkFormat: 'relative' }))).toBe('![[Anhänge/Bild 1.png]]');
    expect(fileLink('Anhänge/Grüße.png', base({ linkFormat: 'absolute' }))).toBe('![[Anhänge/Grüße.png]]');
  });

  it('Markdown links: spaces encoded, umlauts readable, notes with ".md"', () => {
    expect(fileLink('Notizen/Anhänge/Bild 1.png', base({ useWikilinks: false }))).toBe('![](Notizen/Anhänge/Bild%201.png)');
    expect(fileLink('Anhänge/Grüße.png', base({ useWikilinks: false }))).toBe('![](Grüße.png)');
    expect(fileLink('Anhänge/Grüße.png', base({ useWikilinks: false, linkFormat: 'relative' }))).toBe('![](../Anhänge/Grüße.png)');
    expect(fileLink('Notizen/Plan.md', base({ useWikilinks: false, embed: false, linkFormat: 'relative' }))).toBe('[Plan](Plan.md)');
    expect(encodeHref('a (1)#x.png')).toBe('a%20%281%29%23x.png');
  });

  it('keeps a link off the word next to it; several links on their own lines', () => {
    expect(linkInsertText(['![[a.png]]'], 'x', 'y')).toBe(' ![[a.png]] ');
    expect(linkInsertText(['![[a.png]]'], ' ', '')).toBe('![[a.png]]');
    expect(linkInsertText(['![[a.png]]', '![[b.pdf]]'], '\n', '\n')).toBe('![[a.png]]\n![[b.pdf]]');
  });
});

describe('A-1: insertFiles', () => {
  const upload = (paths: string[]): MarkdownEditorOptions['onFiles'] => async () => paths;
  const opts = (paths: string[]): MarkdownEditorOptions => ({ getFiles: () => FILES, onFiles: upload(paths), linkFor });

  it('uses the vault link format, also for a name that exists in another folder', async () => {
    const view = fakeView('Text\n', 5);
    await insertFiles(view, [new File([''], 'Bild 1.png')], opts(['Notizen/Anhänge/Bild 1.png']));
    expect(view.state.doc.toString()).toBe('Text\n![[Notizen/Anhänge/Bild 1.png]]');
  });

  it('replaces the selection, separates from words, several files and a PDF', async () => {
    const view = fakeView('vorWORTnach', [3, 7]);
    await insertFiles(view, [new File([''], 'x'), new File([''], 'y')], opts(['Anhänge/Grüße.png', 'Doku.pdf']));
    expect(view.state.doc.toString()).toBe('vor ![[Grüße.png]]\n![[Doku.pdf]] nach');
    expect(view.state.selection.main.head).toBe('vor ![[Grüße.png]]\n![[Doku.pdf]] '.length);
  });

  it('other attachments are linked, not embedded', async () => {
    const view = fakeView('', 0);
    await insertFiles(view, [new File([''], 'a.zip')], opts(['Archiv/a.zip']));
    expect(view.state.doc.toString()).toBe('[[a.zip]]');
  });

  it('nothing in a read-only note', async () => {
    const view = fakeView('x', 1, { readOnly: true });
    await insertFiles(view, [new File([''], 'a.png')], opts(['a.png']));
    expect(view.state.doc.toString()).toBe('x');
  });
});

describe('A-1: drop from the file tree', () => {
  const opts: MarkdownEditorOptions = { getFiles: () => FILES, linkFor };

  it('image → embed at the drop position', () => {
    const view = fakeView('Eins\nZwei', 0, { dropAt: 5 });
    const { e, prevented } = dropEvent({ 'application/x-vault-path': 'Anhänge/Grüße.png' });
    expect(handleDrop(e, view, opts)).toBe(true);
    expect(prevented()).toBe(true);
    expect(view.state.doc.toString()).toBe('Eins\n![[Grüße.png]] Zwei');
  });

  it('note → [[link]] without ".md"; PDF, audio, video → embed like Obsidian; other files → [[link]]', () => {
    const drop = (path: string) => {
      const view = fakeView('', 0, { dropAt: 0 });
      handleDrop(dropEvent({ 'application/x-vault-path': path }).e, view, { ...opts, getFiles: () => [...FILES, 'Ton.mp3', 'a.zip'] });
      return view.state.doc.toString();
    };
    expect(drop('Notizen/Plan.md')).toBe('[[Notizen/Plan]]');
    expect(drop('Doku.pdf')).toBe('![[Doku.pdf]]');
    expect(drop('Ton.mp3')).toBe('![[Ton.mp3]]');
    expect(drop('a.zip')).toBe('[[a.zip]]');
  });

  it('a folder from the tree is not linked, but the drop is still taken', () => {
    const view = fakeView('x', 0, { dropAt: 0 });
    const { e, prevented } = dropEvent({ 'application/x-vault-path': 'Notizen' });
    expect(handleDrop(e, view, opts)).toBe(true);
    expect(prevented()).toBe(true);
    expect(view.state.doc.toString()).toBe('x');
  });

  it('read-only: swallowed, nothing inserted; plain text drops stay with CodeMirror', () => {
    const view = fakeView('x', 0, { readOnly: true, dropAt: 0 });
    expect(handleDrop(dropEvent({ 'application/x-vault-path': 'Doku.pdf' }).e, view, opts)).toBe(true);
    expect(view.state.doc.toString()).toBe('x');
    expect(handleDrop(dropEvent({ 'text/plain': 'hallo' }).e, fakeView('', 0), opts)).toBe(false);
  });
});

describe('Q-1: links inserted from outside the editor use its link format', () => {
  it('fileLinkIn reads linkFor of the editor, else ![[name]]', () => {
    const state = EditorState.create({ extensions: markdownEditor({ getFiles: () => FILES, linkFor }) });
    expect(fileLinkIn(state, 'Archiv/Bild 1.png', true)).toBe('![[Archiv/Bild 1.png]]');
    expect(fileLinkIn(EditorState.create({}), 'Archiv/Bild 1.png', true)).toBe('![[Bild 1.png]]');
  });
});
