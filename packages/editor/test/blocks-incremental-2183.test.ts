import { describe, expect, it } from 'vitest';
import { EditorState, StateEffect, Text, type Extension } from '@codemirror/state';
import { EditorView, type DecorationSet } from '@codemirror/view';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { blockWidgets, editTableSource, setFrontmatterSource } from '../src/blocks';

/*
 * 2.18.3, Q-206: the block widgets (properties, tables, bases) no longer read the whole note on every key and cursor
 * move – an edit rescans only what it can change, a selection change scans nothing. The result must stay exactly what a
 * full scan gives.
 */

const opts = { mountBase: () => () => {}, mountProperties: () => () => {}, renderTable: (s: string) => s };
const ext = (): Extension => [markdown({ base: markdownLanguage }), blockWidgets(opts)];

/** The widgets as [from, to, what] – what a full scan of the same state shows is the reference. */
function widgets(state: EditorState): string[] {
  const out: string[] = [];
  for (const d of state.facet(EditorView.decorations)) {
    if (typeof d === 'function') continue;
    (d as DecorationSet).between(0, state.doc.length, (from, to, v) => {
      const w = v.spec.widget as { source?: string; spec?: unknown; from?: number } | undefined;
      out.push(`${from}-${to} ${w ? (w.constructor.name + ' ' + JSON.stringify(w.source ?? w.spec ?? null)) : 'hidden'}`);
    });
  }
  return out;
}

/** The state parsed to the end (as the background parser does in the app). */
function parsed(state: EditorState): EditorState {
  ensureSyntaxTree(state, state.doc.length, 1e9);
  return state.update({}).state;
}

/**
 * A full scan of the same state (same syntax tree – an incremental parse may read an odd text otherwise than a fresh
 * one): a reconfiguration scans everything anew.
 */
function reference(state: EditorState): string[] {
  return widgets(state.update({ effects: StateEffect.appendConfig.of([]) }).state);
}

/** Widgets and reference compared with the cursor where it is and at the start (a cursor inside hides a block). */
function same(state: EditorState, label: string) {
  for (const s of [state, state.update({ selection: { anchor: 0 } }).state]) {
    const strip = (l: string[]) => l.filter((w) => !w.startsWith('0-'));
    expect(strip(widgets(s)), label).toEqual(strip(reference(s)));
  }
}

const PIECES = ['Text', '', '| a | b |', '|---|---|', '| 1 | 2 |', '```base', 'views: []', '```', '```js', 'x', '![[x.base]]', '![](y%20z.base#V)', '# Kopf', '> zitat', '- punkt', 'Text ![[x.base]]'];

describe('Q-206: block widgets update incrementally', () => {
  it('after random edits and cursor moves the widgets are those of a full scan', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)];
    for (let round = 0; round < 12; round++) {
      const lines = round % 3 === 0 ? ['---', 'a: 1', '---'] : [];
      // Long notes start only partly parsed (as in the app); the parser goes on in steps, also without a transaction.
      const n = round % 6 === 5 ? 12_000 : round % 4 === 3 ? 1500 : 40;
      for (let i = 0; i < n; i++) lines.push(n > 5000 && rnd() < 0.8 ? `Zeile ${i} lorem ipsum Text mit etwas mehr Inhalt.` : pick(PIECES));
      let state = EditorState.create({ doc: lines.join('\n'), extensions: ext() });
      if (n < 1000) state = parsed(state);
      if (syntaxTree(state).length === state.doc.length) expect(widgets(state)).toEqual(reference(state));
      for (let step = 0; step < 40; step++) {
        const len = state.doc.length;
        const r = rnd();
        // The background parser takes a step without a transaction (the next one brings its tree along, Q-206 M1).
        if (rnd() < 0.2) ensureSyntaxTree(state, Math.floor(rnd() * (len + 1)), 1e9);
        if (r < 0.25) state = state.update({ selection: { anchor: Math.floor(rnd() * (len + 1)) } }).state;
        else if (r < 0.35) state = state.update({ effects: setFrontmatterSource.of(rnd() < 0.5) }).state;
        else {
          const from = Math.floor(rnd() * (len + 1));
          const to = r < 0.6 ? Math.min(len, from + Math.floor(rnd() * 30)) : from;
          const insert = r < 0.9 ? pick(['x', '\n', '|', '`', '```', '\n| a |\n|---|\n', '![[x.base]]\n', '---\n', '\n\n', '-', ' ']) : '';
          state = state.update({ changes: { from, to, insert }, selection: { anchor: Math.min(from + insert.length, len - (to - from) + insert.length) } }).state;
        }
        // Compared right after the change when its parse reached the end (else the part past the parse keeps its old
        // blocks on purpose), and after the parser finished. The frontmatter (at 0) is left out.
        if (syntaxTree(state).length === state.doc.length) same(state, `round ${round} step ${step}`);
        // Parsed to the end only now and then: steps on a partly parsed note follow one another.
        if (rnd() < 0.5) {
          state = parsed(state);
          same(state, `round ${round} step ${step} parsed`);
        }
      }
    }
  });

  it('edits that change blocks before or after them: a delimiter row, an opened and a closed fence, the cursor in and out', () => {
    const steps: ((s: EditorState) => EditorState)[] = [
      // The line above becomes the table header.
      (s) => s.update({ changes: { from: s.doc.line(4).from, insert: '|---|---|' } }).state,
      // An opened fence swallows the tables after it.
      (s) => s.update({ changes: { from: s.doc.line(1).to, insert: '\n```' } }).state,
      // Closed again at the end.
      (s) => s.update({ changes: { from: s.doc.length, insert: '\n```' } }).state,
      (s) => s.update({ changes: { from: s.doc.line(2).from, to: s.doc.line(2).to + 1 } }).state,
      // 2.24: the cursor alone no longer opens a table – "Tabelle als Markdown bearbeiten" does, until it leaves.
      (s) => {
        const at = s.doc.toString().indexOf('| a |');
        return s.update({ effects: editTableSource.of(at), selection: { anchor: at + 2 } }).state;
      },
      (s) => s.update({ selection: { anchor: 0 } }).state,
      // A base embed typed and taken away again.
      (s) => s.update({ changes: { from: s.doc.length, insert: '\n![[Neu.base#Sicht]]' } }).state,
      (s) => s.update({ changes: { from: s.doc.length - 5, to: s.doc.length } }).state,
    ];
    let state = parsed(EditorState.create({ doc: 'Einleitung\n\n| Kopf | x |\n\nText\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```base\nviews: []\n```\nEnde', extensions: ext() }));
    const seen: number[] = [];
    for (const step of steps) {
      state = parsed(step(state));
      expect(widgets(state)).toEqual(reference(state));
      seen.push(widgets(state).length);
    }
    // The steps really changed the widgets (header made a table, fence swallowed them, …).
    expect(new Set(seen).size).toBeGreaterThan(2);
  });

  it('M1: what the parser did between two transactions is scanned too (a key brings it along)', () => {
    const lines: string[] = [];
    for (let i = 1; i <= 20_000; i++) lines.push(i % 500 === 0 ? '| a | b |\n|---|---|\n| 1 | 2 |\n' : `Zeile ${i} lorem ipsum Text mit etwas Inhalt.\n`);
    let state = EditorState.create({ doc: lines.join('\n'), extensions: ext() });
    // The background parser got to the middle without a transaction, then a key at the top.
    ensureSyntaxTree(state, 400_000, 1e9);
    state = state.update({ changes: { from: 5, insert: 'x' }, selection: { anchor: 6 } }).state;
    state = parsed(state);
    expect(widgets(state).filter((w) => w.includes('TableWidget')).length).toBe(40);
    expect(widgets(state)).toEqual(reference(state));
  });

  it('a key or a cursor move reads neither the whole text nor every line', () => {
    const lines = ['---', 'a: 1', '---', '# Gross'];
    for (let i = 1; i <= 20_000; i++) lines.push(i % 500 === 0 ? '| a | b |\n|---|---|\n| 1 | 2 |\n' : i % 777 === 0 ? '![[x.base]]' : `Zeile ${i} lorem ipsum Text mit etwas Inhalt.`);
    let state = parsed(EditorState.create({ doc: lines.join('\n'), extensions: ext() }));
    const before = widgets(state);
    expect(before.filter((w) => w.includes('TableWidget')).length).toBe(40);
    const P = Text.prototype as unknown as { line(n: number): unknown; toString(): string };
    const line = P.line;
    const toString = P.toString;
    let lines_ = 0;
    let texts = 0;
    P.line = function (this: Text, n: number) {
      lines_++;
      return line.call(this, n);
    };
    P.toString = function (this: Text) {
      texts++;
      return toString.call(this);
    };
    try {
      let at = state.doc.line(12).to;
      for (let i = 0; i < 10; i++) {
        state = state.update({ changes: { from: at, insert: 'x' }, selection: { anchor: ++at } }).state;
        state = state.update({ selection: { anchor: state.doc.line(30 + i).from } }).state;
      }
    } finally {
      P.line = line;
      P.toString = toString;
    }
    // Before: the whole text 20 times and 20 000 lines per transaction.
    expect(texts).toBe(0);
    expect(lines_).toBeLessThan(200);
    // Also when a key's parse stopped before the end (under load): the blocks past it stay until the parser gets there.
    expect(widgets(state).length).toBe(before.length);
    state = parsed(state);
    expect(widgets(state)).toEqual(reference(state));
  });
});
