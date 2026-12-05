import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { EditorSelection, EditorState, type TransactionSpec } from '@codemirror/state';
import { setLanguage, USER_SETTINGS_DEFAULTS, type AiChatDTO, type AiMessageDTO } from '@vault/shared';

// 2.18.2 package QK: an answer into the note (Q-76), the notice about older messages out of the context (Q-82).
const toast = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/connection', () => ({ api: {}, IS_NATIVE: false }));
vi.mock('../src/lib/router', () => ({ navigate: vi.fn(), routeHref: () => '#' }));
vi.mock('../src/lib/store', () => ({ toast, toastError: vi.fn(), useApp: Object.assign((sel: (s: unknown) => unknown) => sel({ info: null, user: null }), { getState: () => ({ info: null }) }) }));
vi.mock('../src/lib/ai', () => ({ refreshInfo: vi.fn() }));
// Rendered on the "server" (no DOM here): stores read through useSyncExternalStore need a server snapshot.
vi.mock('react', async (orig) => {
  const react = await orig<typeof import('react')>();
  return { ...react, useSyncExternalStore: <T,>(sub: (l: () => void) => () => void, get: () => T, server?: () => T) => react.useSyncExternalStore(sub, get, server ?? get) };
});
vi.mock('../src/lib/settings', () => ({ settingsNow: () => USER_SETTINGS_DEFAULTS, useSettings: (sel: (s: unknown) => unknown) => sel({ settings: USER_SETTINGS_DEFAULTS }) }));

const { answerInsertion, answerInsertProblem, insertAnswerIntoNote, noteHasSelection, openNoteProblem } = await import('../src/workspace/ai-panel');
const { editorViews } = await import('../src/workspace/editors');
const { AssistantMessage } = await import('../src/screens/ai/Message');
const { WorkspaceContext } = await import('../src/workspace/store');

/** A stand-in for the editor: applies dispatched changes to its state. */
function fakeView(doc: string, sel: { anchor: number; head?: number }, readOnly = false) {
  const v = {
    state: EditorState.create({ doc, selection: EditorSelection.single(sel.anchor, sel.head ?? sel.anchor), extensions: readOnly ? [EditorState.readOnly.of(true)] : [] }),
    dispatched: 0,
    dispatch(spec: TransactionSpec) {
      v.state = v.state.update(spec).state;
      v.dispatched++;
    },
    focus: vi.fn(),
  };
  return v;
}
const ws = (o: { path?: string | null; write?: boolean; locked?: boolean; read?: boolean } = {}) => ({
  activePath: () => (o.path === undefined ? 'Notiz.md' : o.path),
  perms: { write: o.write ?? true },
  lockOf: () => ({ write: !!o.locked }),
  isReadMode: () => !!o.read,
});

beforeEach(() => {
  editorViews.clear();
  toast.mockClear();
  setLanguage('de');
});

describe('where an answer goes in the note (Q-76)', () => {
  const put = (doc: string, from: number, to: number, mode: 'cursor' | 'append' | 'replace', text: string) => {
    const c = answerInsertion(doc, { from, to }, mode, text);
    return { doc: doc.slice(0, c.from) + c.insert + doc.slice(c.to), anchor: c.anchor };
  };

  it('a single line goes in at the cursor as it is; several lines stand as their own paragraph', () => {
    expect(put('Hallo Welt', 6, 6, 'cursor', ' schöne ').doc).toBe('Hallo schöneWelt');
    expect(put('Eins\nZwei', 4, 4, 'cursor', 'A\nB').doc).toBe('Eins\n\nA\nB\n\nZwei');
    expect(put('Eins\n\n', 6, 6, 'cursor', 'A\nB').doc).toBe('Eins\n\nA\nB');
    // The cursor ends after the inserted text, not after the blank line.
    const r = put('Eins\nZwei', 4, 4, 'cursor', 'A\nB');
    expect(r.doc.slice(0, r.anchor)).toBe('Eins\n\nA\nB');
    // A selection stays; the text goes after it.
    expect(put('ab', 0, 1, 'cursor', 'X').doc).toBe('aXb');
  });

  it('appends at the end on a paragraph of its own and replaces only the selection', () => {
    expect(put('Text', 0, 0, 'append', '  Antwort \n').doc).toBe('Text\n\nAntwort\n');
    expect(put('Text\n', 0, 0, 'append', 'Antwort').doc).toBe('Text\n\nAntwort\n');
    expect(put('', 0, 0, 'append', 'Antwort').doc).toBe('Antwort\n');
    expect(put('ein altes Wort', 4, 9, 'replace', 'neues').doc).toBe('ein neues Wort');
  });
});

describe('inserting goes through the editor and respects write rights and protection (Q-76, Q-12)', () => {
  it('one change at the cursor, in place of the selection or at the end', () => {
    const v = fakeView('Eins Zwei', { anchor: 5, head: 9 });
    editorViews.set('Notiz.md', v as never);
    expect(noteHasSelection(ws())).toBe(true);
    expect(insertAnswerIntoNote(ws(), 'Drei', 'replace')).toBe(true);
    expect(v.state.doc.toString()).toBe('Eins Drei');
    // One dispatch: one undo step.
    expect(v.dispatched).toBe(1);
    expect(v.focus).toHaveBeenCalled();
    insertAnswerIntoNote(ws(), 'Ende', 'append');
    expect(v.state.doc.toString()).toBe('Eins Drei\n\nEnde\n');
    // The selection went meanwhile: "Auswahl ersetzen" inserts at the cursor.
    expect(noteHasSelection(ws())).toBe(false);
    insertAnswerIntoNote(ws(), '!', 'replace');
    expect(v.state.doc.toString()).toBe('Eins Drei\n\nEnde\n!');
  });

  it('writes nothing into a protected, read-only or not opened note and says why', () => {
    const v = fakeView('Text', { anchor: 0 });
    editorViews.set('Notiz.md', v as never);
    for (const target of [ws({ write: false }), ws({ locked: true })]) {
      expect(insertAnswerIntoNote(target, 'X', 'cursor')).toBe(false);
      expect(toast).toHaveBeenLastCalledWith('Die Notiz ist schreibgeschützt – Antwort nicht eingefügt.', 'error');
    }
    expect(insertAnswerIntoNote(ws({ read: true }), 'X', 'cursor')).toBe(false);
    expect(toast).toHaveBeenLastCalledWith('Wechsle in den Bearbeiten-Modus, um die Antwort einzufügen.', 'error');
    expect(answerInsertProblem(ws({ path: null }), undefined)).toBe('Öffne zuerst eine Notiz.');
    expect(answerInsertProblem(ws({ path: 'Bild.png' }), undefined)).toBe('Öffne zuerst eine Notiz.');
    expect(answerInsertProblem(ws(), undefined)).toBe('Wechsle in den Bearbeiten-Modus, um die Antwort einzufügen.');
    // The editor itself is read-only (e.g. the server turned a change down).
    const ro = fakeView('Text', { anchor: 0 }, true);
    editorViews.set('Notiz.md', ro as never);
    expect(insertAnswerIntoNote(ws(), 'X', 'cursor')).toBe(false);
    expect(v.dispatched + ro.dispatched).toBe(0);
    expect(v.state.doc.toString()).toBe('Text');
  });
});

describe('review of Q-76: target note, undo boundary, offline', () => {
  /** A workspace whose note has a live document (DocHandle stand-in) with an undo manager. */
  const withDoc = (doc: { readOnly?: boolean; unavailable?: boolean }, calls: string[], path = { now: 'Notiz.md' }) => ({
    ...ws(),
    activePath: () => path.now,
    entries: new Map([['Notiz.md', { id: 'f1' }]]),
    sync: {
      acquire: () => ({ readOnly: !!doc.readOnly, unavailable: !!doc.unavailable, undoManager: { stopCapturing: () => calls.push('stop') } }),
      release: () => calls.push('release'),
    },
  });

  it('writes into the note the menu was opened for only; another note open by then: nothing, with a hint', () => {
    const v = fakeView('Text', { anchor: 4 });
    editorViews.set('Notiz.md', v as never);
    editorViews.set('Andere.md', fakeView('', { anchor: 0 }) as never);
    const path = { now: 'Andere.md' };
    expect(insertAnswerIntoNote(withDoc({}, [], path), 'X', 'cursor', 'Notiz.md')).toBe(false);
    expect(toast).toHaveBeenLastCalledWith('Inzwischen ist eine andere Notiz offen – Antwort nicht eingefügt.', 'error');
    expect(v.dispatched).toBe(0);
    path.now = 'Notiz.md';
    expect(insertAnswerIntoNote(withDoc({}, [], path), 'X', 'cursor', 'Notiz.md')).toBe(true);
  });

  it('keeps the insertion its own undo step: capturing stops before and after it', () => {
    const calls: string[] = [];
    const v = fakeView('Text', { anchor: 4 });
    const dispatch = v.dispatch.bind(v);
    v.dispatch = (spec) => {
      calls.push('dispatch');
      dispatch(spec);
    };
    editorViews.set('Notiz.md', v as never);
    insertAnswerIntoNote(withDoc({}, calls), 'X', 'append');
    expect(calls).toEqual(['stop', 'dispatch', 'stop', 'release']);
  });

  it('a note offline and not loaded yet gets its own hint, not "schreibgeschützt"', () => {
    const calls: string[] = [];
    editorViews.set('Notiz.md', fakeView('', { anchor: 0 }, true) as never);
    expect(openNoteProblem(withDoc({ unavailable: true }, calls))).toBe('Die Notiz ist offline noch nicht geladen – Antwort nicht eingefügt.');
    expect(openNoteProblem(withDoc({ readOnly: true }, calls))).toBe('Die Notiz ist schreibgeschützt – Antwort nicht eingefügt.');
    expect(answerInsertProblem(ws(), undefined, { readOnly: false, unavailable: true })).toBe('Die Notiz ist offline noch nicht geladen – Antwort nicht eingefügt.');
    // Write rights come first.
    expect(answerInsertProblem(ws({ locked: true }), undefined, { readOnly: false, unavailable: true })).toBe('Die Notiz ist schreibgeschützt – Antwort nicht eingefügt.');
    // Each look at the live document gives it back.
    expect(calls.filter((c) => c === 'release')).toHaveLength(2);
  });
});

describe('the actions under an answer (Q-76, Q-82)', () => {
  const answer = (extra: AiMessageDTO['extra'] = {}) =>
    ({ id: 'a1', role: 'assistant', parentId: 'q1', content: 'Die Antwort', reasoning: '', reasoningMs: null, extra, modelId: null, modelName: 'Mock', attachments: [], status: 'done', error: null, tokensIn: null, tokensOut: 5, durationMs: 1000, createdAt: '2026-10-21T10:00:00Z' }) as AiMessageDTO;
  const chat = (m: AiMessageDTO) => ({ id: 'c1', title: 'Chat', messages: [m], currentLeafId: m.id, temporary: false, params: {}, systemPrompt: '' }) as unknown as AiChatDTO;
  const render = (m: AiMessageDTO, inVault: boolean) => {
    const node = createElement(AssistantMessage, { chat: chat(m), message: m, stream: undefined, isLast: true });
    return renderToStaticMarkup(inVault ? createElement(WorkspaceContext.Provider, { value: {} as never }, node) : node);
  };

  it('offers "In Notiz einfügen" in the vault panel and "Als Notiz speichern …" in the AI mode', () => {
    expect(render(answer(), true)).toContain('aria-label="Antwort in die Notiz einfügen"');
    expect(render(answer(), true)).not.toContain('Antwort als Notiz speichern');
    expect(render(answer(), false)).toContain('aria-label="Antwort als Notiz speichern"');
    expect(render(answer(), false)).not.toContain('Antwort in die Notiz einfügen');
    // A closed menu: not expanded.
    expect(render(answer(), true)).toContain('aria-expanded="false"');
  });

  it('shows no note button for an answer without text (only pictures)', () => {
    const empty = answer();
    empty.content = '  ';
    expect(render(empty, true)).not.toContain('Antwort in die Notiz einfügen');
    expect(render(empty, false)).not.toContain('Antwort als Notiz speichern');
  });

  it('says once under the newest answer when older messages were not sent, and how many in the info', () => {
    const html = render(answer({ contextTrimmed: 3 }), false);
    expect(html).toContain('Ältere Nachrichten passen nicht mehr in den Kontext.');
    expect(html).toContain('Neuen Chat beginnen');
    expect(html).toContain('3 ältere Nachrichten nicht mitgeschickt');
    expect(render(answer({ contextTrimmed: 1 }), false)).toContain('1 ältere Nachricht nicht mitgeschickt');
    expect(render(answer(), false)).not.toContain('Ältere Nachrichten passen');
    // Older answers keep only the info.
    const m = answer({ contextTrimmed: 2 });
    const older = renderToStaticMarkup(createElement(AssistantMessage, { chat: chat(m), message: m, stream: undefined, isLast: false }));
    expect(older).not.toContain('Ältere Nachrichten passen');
    expect(older).toContain('2 ältere Nachrichten nicht mitgeschickt');
  });
});
