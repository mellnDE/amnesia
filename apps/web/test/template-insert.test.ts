import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { applyEdits, endOfNote, planTemplateInsert, templateTransaction, whenSynced } from '../src/workspace/template-insert';

const insertAt = (note: string, tpl: string, at: number) => applyEdits(note, planTemplateInsert(note, tpl, { from: at, to: at }));

describe('Q-35: insert template merges its properties', () => {
  const TPL = '---\ntags: [projekt]\nstatus: offen\n---\n## Aufgaben\n- [ ] \n';

  it('no second frontmatter block in the text: properties merge, the rest goes to the cursor', () => {
    const note = '---\ntags:\n  - alt\nstatus: fertig\n---\nEinleitung\n';
    const out = insertAt(note, TPL, note.length);
    expect(out.match(/^---$/gm)!.length).toBe(2);
    expect(out).toContain('  - alt\n  - projekt');
    // An existing value stays.
    expect(out).toContain('status: fertig');
    expect(out.endsWith('Einleitung\n## Aufgaben\n- [ ] \n')).toBe(true);
  });

  it('a note without properties gets them at the top; the text at the cursor', () => {
    const out = insertAt('Hallo Welt', TPL, 5);
    expect(out.startsWith('---\ntags:\n  - projekt\nstatus: offen\n---\nHallo')).toBe(true);
    expect(out).toContain('Hallo## Aufgaben');
    expect(insertAt('', TPL, 0)).toBe('---\ntags:\n  - projekt\nstatus: offen\n---\n## Aufgaben\n- [ ] \n');
  });

  it('cursor inside the frontmatter: the text goes after it; templates without properties stay as they are', () => {
    const note = '---\na: 1\n---\nText';
    expect(insertAt(note, 'Neu ', 4)).toBe('---\na: 1\n---\nNeu Text');
    expect(insertAt('x', 'nur Text', 1)).toBe('xnur Text');
  });

  it('reading view: appended at the end on a line of its own', () => {
    const note = 'Zeile';
    const end = endOfNote(note);
    expect(applyEdits(note, planTemplateInsert(note, end.prefix + 'Neu', end))).toBe('Zeile\nNeu');
  });

  it('reading view, note without a final line break: the template’s properties still merge (no "\\n---")', () => {
    const note = '---\na: 1\n---\nZeile';
    const end = endOfNote(note);
    const out = applyEdits(note, planTemplateInsert(note, '---\nb: 2\n---\nNeu', end, end.prefix));
    expect(out).toBe('---\na: 1\nb: 2\n---\nZeile\nNeu');
    expect(out.match(/^---$/gm)!.length).toBe(2);
  });

  it('editor: the cursor lands behind the inserted text, also when the frontmatter shrinks', () => {
    // Loosely written properties are written anew (shorter) when the template's properties merge in.
    const note = '---\na:                    1\n---\nText hier';
    let state = EditorState.create({ doc: note, selection: { anchor: note.length } });
    state = state.update(templateTransaction(state, '---\nb: 2\n---\n ENDE')).state;
    expect(state.doc.toString()).toBe('---\na: 1\nb: 2\n---\nText hier ENDE');
    expect(state.doc.length).toBeLessThan(note.length + ' ENDE'.length);
    expect(state.selection.main.head).toBe(state.doc.length);
    // At the start of the body with a growing frontmatter.
    const n2 = '---\na: 1\n---\nX';
    let s2 = EditorState.create({ doc: n2, selection: { anchor: n2.length - 1 } });
    s2 = s2.update(templateTransaction(s2, '---\nb: 2\nc: 3\n---\nT')).state;
    expect(s2.doc.toString()).toBe('---\na: 1\nb: 2\nc: 3\n---\nTX');
    expect(s2.doc.sliceString(s2.selection.main.head - 1, s2.selection.main.head + 1)).toBe('TX');
  });

  it('waits for the live document before writing', async () => {
    const subs = new Set<() => void>();
    const h = { synced: false, subscribe: (f: () => void) => (subs.add(f), () => void subs.delete(f)) };
    const p = whenSynced(h, 1000);
    h.synced = true;
    subs.forEach((f) => f());
    expect(await p).toBe(true);
    expect(await whenSynced({ synced: false, subscribe: () => () => {} }, 5)).toBe(false);
  });
});
