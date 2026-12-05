import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { parseUiSpec } from '@vault/shared';
import { fencedBodyAt } from '@vault/editor';
import { VIEW_STATE_ORIGIN, writeViewState } from '../src/workspace/note-view-state';
import { blockNoteMarkdown, blockNoteName, nthNotePath } from '../src/screens/ai/ui/note-markdown';

// 2.20 extra 1: views in notes – the state write-back through the Y.Text and "Als Notiz speichern".

const NOTE = '# Rechner\n\n```vault-ui\n{\n  "title": "Sparen",\n  "state": {"rate": 100},\n  "body": [{"type": "slider", "var": "rate", "min": 0, "max": 500}]\n}\n```\n\nText danach.\n';

describe('writeViewState', () => {
  it('replaces only the state in the Y.Text, as one change the editor undo does not track', () => {
    const doc = new Y.Doc();
    const text = doc.getText('t');
    text.insert(0, NOTE);
    const undo = new Y.UndoManager(text);
    const origins: unknown[] = [];
    doc.on('afterTransaction', (tr: Y.Transaction) => origins.push(tr.origin));
    expect(writeViewState(text, 2, { rate: 320 })).toBe(true);
    expect(text.toString()).toBe(NOTE.replace('{"rate": 100}', '{"rate":320}'));
    expect(origins).toEqual([VIEW_STATE_ORIGIN]);
    expect(undo.undoStack.length).toBe(0);
  });

  it('keeps concurrent typing elsewhere and writes nothing for a wrong line or a broken block', () => {
    const doc = new Y.Doc();
    const text = doc.getText('t');
    text.insert(0, NOTE);
    // Someone types above the block: the block moved one line down.
    text.insert(0, 'Neu\n');
    expect(writeViewState(text, 2, { rate: 1 })).toBe(false);
    expect(writeViewState(text, 3, { rate: 1 })).toBe(true);
    expect(text.toString().startsWith('Neu\n# Rechner')).toBe(true);
    expect(text.toString()).toContain('"state": {"rate":1}');
    const broken = text.toString().replace('"body": [', '"body": [[');
    text.delete(0, text.length);
    text.insert(0, broken);
    expect(writeViewState(text, 3, { rate: 2 })).toBe(false);
  });
});

describe('blockNoteMarkdown', () => {
  const source = '{"title":"Sparen","state":{"rate":100},"body":[{"type":"slider","var":"rate","min":0,"max":500}]}';

  it('heading, origin line and the block with the current state', () => {
    const md = blockNoteMarkdown({ kind: 'ui', source, title: 'Sparen', state: { rate: 250 }, chat: 'Finanzen', date: '3.11.2026' });
    expect(md.split('\n').slice(0, 4)).toEqual(['# Sparen', '', 'Gespeichert aus dem Chat „Finanzen“ am 3.11.2026.', '']);
    const body = fencedBodyAt(md, 4)!;
    const spec = parseUiSpec(md.slice(body.from, body.to));
    expect(spec.ok && spec.spec.state).toEqual({ rate: 250 });
  });

  it('mini apps go as they are; without a chat title the origin line has none', () => {
    const md = blockNoteMarkdown({ kind: 'app', source: '<h1>Spiel</h1>', title: 'Spiel', state: { app: { x: 1 } } as never, chat: '', date: '3.11.2026' });
    expect(md).toBe('# Spiel\n\nGespeichert aus dem Chat am 3.11.2026.\n\n```vault-app\n<h1>Spiel</h1>\n```\n');
  });

  it('file names without path characters, numbered when taken', () => {
    expect(blockNoteName('Kosten / Monat: #1', 'Ansicht')).toBe('Kosten Monat 1');
    expect(blockNoteName('  ', 'Ansicht')).toBe('Ansicht');
    expect(nthNotePath('KI/Sparen.md', 1)).toBe('KI/Sparen.md');
    expect(nthNotePath('KI/Sparen.md', 3)).toBe('KI/Sparen 3.md');
  });
});
