import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import * as Y from 'yjs';
import { YSyncConfig, ySyncAnnotation } from 'y-codemirror.next';
import { markdownEditor, readOnlyBypass, taskToggle } from '../src/index';

/** Q-12 (2.18.2): a read-only editor (write protection, reader) must not change the text from a dispatch either. */
describe('read-only editor (Q-12)', () => {
  const make = (readOnly: boolean, doc = '- [ ] Aufgabe') => EditorState.create({ doc, extensions: [markdownEditor({ getFiles: () => [] }), EditorState.readOnly.of(readOnly)] });

  it('drops programmatic changes while read-only', () => {
    const s = make(true);
    expect(s.update({ changes: { from: 3, to: 4, insert: 'x' } }).state.doc.toString()).toBe('- [ ] Aufgabe');
    expect(s.update({ changes: { from: 0, insert: 'neu ' }, userEvent: 'input.paste' }).state.doc.toString()).toBe('- [ ] Aufgabe');
  });

  it('lets remote changes from Yjs through (sync must not break) and explicitly allowed program changes', () => {
    const s = make(true);
    const conf = new YSyncConfig(new Y.Doc().getText('content'), null);
    expect(s.update({ changes: { from: 3, to: 4, insert: 'x' }, annotations: ySyncAnnotation.of(conf) }).state.doc.toString()).toBe('- [x] Aufgabe');
    expect(s.update({ changes: { from: 0, insert: 'A ' }, annotations: readOnlyBypass.of(true) }).state.doc.toString()).toBe('A - [ ] Aufgabe');
  });

  it('writable editors are unaffected', () => {
    expect(make(false).update({ changes: { from: 3, to: 4, insert: 'x' } }).state.doc.toString()).toBe('- [x] Aufgabe');
  });

  it('a task checkbox does not toggle in a read-only note', () => {
    expect(taskToggle(make(true), 2)).toBeNull();
    expect(taskToggle(make(false), 2)).toEqual({ changes: { from: 3, to: 4, insert: 'x' } });
    expect(taskToggle(make(false, '- [x] Erledigt'), 2)).toEqual({ changes: { from: 3, to: 4, insert: ' ' } });
    expect(taskToggle(make(false, '- Text'), 2)).toBeNull();
  });
});
