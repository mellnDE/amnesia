import { it, expect } from 'vitest';

/*
 * 2.19, review of U-E (taken over from the reviewer): the incremental block field equals a full scan also for remote
 * edits over several ranges, undo/redo, the background parser, embed and live-preview refreshes and fold clicks.
 */
import { EditorState, StateEffect, type Extension } from '@codemirror/state';
import { EditorView, type DecorationSet } from '@codemirror/view';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { history, undo, redo } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { createLinkResolver, renderMarkdown } from '@vault/markdown';
import { isMarkdown } from '@vault/shared';
import { blockWidgets, type BlockWidgetOptions } from '../src/blocks';
import { toggleCalloutFold, refreshLivePreview } from '../src/live-preview';
import { refreshEmbeds } from '../src/blocks';

const FILES = ['Notiz.md', 'x.base'];
const resolve = createLinkResolver(FILES);
const opts: BlockWidgetOptions = {
  renderEmbed: (md) => renderMarkdown(md, { path: 'H.md', resolve, readNote: () => 'T' }),
  isNote: (t) => { const p = resolve(t, 'H.md'); return !!p && isMarkdown(p); },
  mountBase: () => () => {},
  mountProperties: () => () => {},
};
const ext = (): Extension => [markdown({ base: markdownLanguage }), history(), blockWidgets(opts)];
function decos(state: EditorState) {
  const out: string[] = [];
  for (const d of state.facet(EditorView.decorations)) {
    if (typeof d === 'function') continue;
    (d as DecorationSet).between(0, state.doc.length, (from, to, v) => {
      const w: any = v.spec.widget;
      out.push(`${from}-${to} ${w ? w.constructor.name + JSON.stringify(w.source ?? w.spec ?? null) : v.spec.class ?? (v.spec.block ? 'hideblock' : 'hide')}`);
    });
  }
  return out;
}
const ref = (s: EditorState) => decos(s.update({ effects: StateEffect.appendConfig.of([]) }).state);
const PIECES = ['Text', '', '![[Notiz]]', '  ![[Notiz#Teil]]  ', '![](Notiz.md)', '%%', 'a %%b%% c', '`%%`', 'x %% y', '> [!note]- Titel', '> body', '> > tief', '> [!tip]+', '>', '- > [!note]- in Liste', '- ![[Notiz]]', '  3. ![](Notiz.md#T)', '- [ ] ![[Notiz]]', '| a | b |', '|---|---|', '| 1 | 2 |', '```', '~~~', '    eingerückt ![[Notiz]]', '![[x.base]]', '# Kopf', 'Setext', '===', '- punkt', '---', 'a: 1', '<div>', '</div>', '$$', 'Text ![[Notiz]]', '[^1]: fn', '[ref]: Notiz.md'];
const INS = ['- ', '1. ', 'x', '\n', '%%', '%', '![[Notiz]]\n', '\n> [!note]-\n> a\n', '>', '> ', '-', '+', '```', '\n```\n', '\n\n', ' ', '![', '|', '|---|\n', '---\n', '\t', '~~~\n', '<!--', '-->'];

it('incremental block field equals full scan: multi-range (remote) edits, undo/redo, background parse, refresh, folds', () => {
  let seed = Number(process.env.SEED ?? 7);
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)];
  let checks = 0;
  const fails: string[] = [];
  for (let round = 0; round < 40 && fails.length < 3; round++) {
    const lines: string[] = round % 3 === 0 ? ['---', 'a: 1', '---'] : [];
    const n = round % 6 === 5 ? 8000 : 60;
    for (let i = 0; i < n; i++) lines.push(n > 1000 && rnd() < 0.85 ? `Zeile ${i} mit etwas Text.` : pick(PIECES));
    let state = EditorState.create({ doc: lines.join('\n'), extensions: ext() });
    if (n < 1000) { ensureSyntaxTree(state, state.doc.length, 1e9); state = state.update({}).state; }
    for (let step = 0; step < 60; step++) {
      const len = state.doc.length;
      const r = rnd();
      // background parser without a transaction
      if (rnd() < 0.25) ensureSyntaxTree(state, Math.floor(rnd() * (len + 1)), 1e9);
      if (r < 0.1) state = state.update({ selection: { anchor: Math.floor(rnd() * (len + 1)) } }).state;
      else if (r < 0.15) state = state.update({ effects: toggleCalloutFold.of(state.doc.lineAt(Math.floor(rnd() * (len + 1))).from) }).state;
      else if (r < 0.17) state = state.update({ effects: refreshLivePreview.of(null) }).state;
      else if (r < 0.18) state = state.update({ effects: refreshEmbeds.of({ purge: rnd() < 0.3 }) }).state;
      else if (r < 0.28) {
        const cmd = rnd() < 0.7 ? undo : redo;
        cmd({ state, dispatch: (tr) => (state = tr.state) } as any);
      } else if (r < 0.45) {
        // remote: several ranges in one transaction, no selection
        const k = 1 + Math.floor(rnd() * 4);
        const pts = Array.from({ length: k * 2 }, () => Math.floor(rnd() * (len + 1))).sort((a, b) => a - b);
        const changes = [];
        for (let i = 0; i < k; i++) {
          const from = pts[2 * i], to = rnd() < 0.5 ? from : Math.min(pts[2 * i + 1], from + 40);
          if (i > 0 && from < (changes[i - 1] as any).to) continue;
          changes.push({ from, to, insert: rnd() < 0.8 ? pick(INS) : pick(PIECES) + '\n' });
        }
        state = state.update({ changes, annotations: [] }).state;
      } else {
        const from = Math.floor(rnd() * (len + 1));
        const to = r < 0.6 ? Math.min(len, from + Math.floor(rnd() * 60)) : from;
        const insert = r < 0.9 ? pick(INS) : '';
        state = state.update({ changes: { from, to, insert }, selection: { anchor: Math.min(from + insert.length, len - (to - from) + insert.length) }, userEvent: 'input' }).state;
      }
      const full = syntaxTree(state).length >= state.doc.length;
      if (full || rnd() < 0.4) {
        if (!full) { ensureSyntaxTree(state, state.doc.length, 1e9); state = state.update({}).state; }
        checks++;
        const a = decos(state), b = ref(state);
        if (JSON.stringify(a) !== JSON.stringify(b)) {
          const diffA = a.filter((x) => !b.includes(x)), diffB = b.filter((x) => !a.includes(x));
          fails.push(`round ${round} step ${step}: incr-only ${JSON.stringify(diffA.slice(0, 4))} full-only ${JSON.stringify(diffB.slice(0, 4))}`);
          break;
        }
      }
    }
  }
  expect(checks).toBeGreaterThan(500);
  expect(fails).toEqual([]);
});
