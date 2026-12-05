import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import * as Y from 'yjs';
import { applyTextOps, normalizeEol, textDiffOps } from '@vault/shared';
import { applyEdits, planTemplateInsert } from '../src/workspace/template-insert';
import { historyDiff } from '../src/workspace/history-diff';
import { resyncChanges } from '../src/workspace/ytext-guard';

/** Q-156 (2.18.2): the editor and the live document hold "\n" only; CRLF stays a matter of the file on disk. */

describe('Q-156: templates bring no "\\r" into the note', () => {
  const insertAt = (note: string, tpl: string, at: number) => applyEdits(note, planTemplateInsert(note, tpl, { from: at, to: at }));

  it('a CRLF template (read from its file) into a note without a line break', () => {
    expect(insertAt('Eins', 'Hallo\r\nWelt\r\n', 4)).toBe('EinsHallo\nWelt\n');
    expect(insertAt('', '---\r\ntags: a\r\n---\r\nB\r\n', 0)).not.toContain('\r');
  });

  it('a template with old Mac line breaks into an LF note', () => {
    expect(insertAt('Text\n', 'A\rB\r', 5)).toBe('Text\nA\nB\n');
  });
});

describe('Q-156: version history against the open editor', () => {
  it('a version with CRLF (as on disk) shows no change against the same text with "\\n"', () => {
    expect(historyDiff('Eins\r\nZwei\r\n', 'Eins\nZwei\n').changes).toBe(0);
    expect(historyDiff('Eins\r\nZwei\r\n', 'Eins\nZwei X\n').changes).toBe(1);
  });
});

describe('Q-156: editor guard for a Y.Text with "\\r" (offline copy from before 2.18.2)', () => {
  /** The editor bound like y-codemirror.next: Yjs positions taken 1:1 as editor positions. */
  function bound(initial: string) {
    const ydoc = new Y.Doc();
    const ytext = ydoc.getText('content');
    ytext.insert(0, initial);
    const ed = { state: EditorState.create({ doc: ytext.toString() }), failed: false };
    ytext.observe((event) => {
      const changes: { from: number; to?: number; insert?: string }[] = [];
      let pos = 0;
      for (const d of event.delta) {
        if (d.insert != null) changes.push({ from: pos, to: pos, insert: d.insert as string });
        else if (d.delete != null) {
          changes.push({ from: pos, to: pos + d.delete, insert: '' });
          pos += d.delete;
        } else pos += d.retain!;
      }
      try {
        ed.state = ed.state.update({ changes }).state;
      } catch {
        ed.failed = true;
      }
    });
    return { ydoc, ytext, ed };
  }

  it('the server removing the "\\r" leaves the editor off; the guard brings it back to the Y.Text', () => {
    const { ydoc, ytext, ed } = bound('Eins\r\nZwei\r\nDrei und noch mehr Text');
    // CodeMirror reads "\r\n" as one line break: same text, but fewer characters than the Y.Text.
    expect(ed.state.doc.toString()).toBe('Eins\nZwei\nDrei und noch mehr Text');
    expect(resyncChanges(ed.state.doc.toString(), ytext.toString())).toBeNull();
    // The server's load takes the "\r" out (CRDT deletions) and syncs that to the client.
    const server = new Y.Doc();
    Y.applyUpdate(server, Y.encodeStateAsUpdate(ydoc));
    const st = server.getText('content');
    const before = Y.encodeStateVector(server);
    server.transact(() => applyTextOps(st, textDiffOps(st.toString(), normalizeEol(st.toString()))));
    Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(server, before));
    expect(ytext.toString()).toBe('Eins\nZwei\nDrei und noch mehr Text');
    // The binding applied the deletions one character off per line: the line breaks went instead of the "\r".
    expect(ed.failed).toBe(false);
    expect(ed.state.doc.toString()).toBe('EinsZwei\nrei und noch mehr Text');
    const changes = resyncChanges(ed.state.doc.toString(), ytext.toString());
    expect(changes).not.toBeNull();
    ed.state = ed.state.update({ changes: changes! }).state;
    expect(ed.state.doc.toString()).toBe('Eins\nZwei\nDrei und noch mehr Text');
    expect(ed.state.doc.length).toBe(ytext.length);
  });
});
