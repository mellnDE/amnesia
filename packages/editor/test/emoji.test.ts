import { describe, expect, it } from 'vitest';
import { CompletionContext, currentCompletions, startCompletion } from '@codemirror/autocomplete';
import { undo } from '@codemirror/commands';
import { syntaxTree } from '@codemirror/language';
import { EditorState, type Transaction, type TransactionSpec } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { emojiCompletion, markdownEditor } from '../src/index.js';

function createTestView(doc: string, at = doc.length) {
  let state = EditorState.create({
    doc,
    selection: { anchor: at },
    extensions: markdownEditor({ getFiles: () => ['Notiz.md'], getTags: () => ['tag'] }),
  });
  const view = {
    get state() {
      return state;
    },
    dispatch(...specs: (Transaction | TransactionSpec)[]) {
      const tr =
        specs.length === 1 && 'startState' in (specs[0] as object)
          ? (specs[0] as Transaction)
          : state.update(...(specs as TransactionSpec[]));
      state = tr.state;
    },
  } as unknown as EditorView;

  const type = (text: string) => {
    for (const ch of text) {
      const pos = state.selection.main.head;
      const handlers = state.facet(EditorView.inputHandler);
      const handled = handlers.some((h) => h(view, pos, pos, ch, () => state.update({})));
      if (!handled) {
        view.dispatch({
          changes: { from: pos, to: pos, insert: ch },
          selection: { anchor: pos + ch.length },
          userEvent: 'input.type',
        });
      }
    }
  };

  return { view, type, doc: () => state.doc.toString(), cursor: () => state.selection.main.head };
}

describe('markdown editor emoji support', () => {
  it('disables @lezer/markdown Emoji node for :unknown_word:', () => {
    const doc = 'Hinweis :unknown_word: und :foo_123: im Text';
    const state = EditorState.create({
      doc,
      extensions: markdownEditor({ getFiles: () => [] }),
    });
    const tree = syntaxTree(state);
    const names: string[] = [];
    tree.iterate({
      enter(node) {
        names.push(node.name);
      },
    });
    expect(names).not.toContain('Emoji');
  });

  it('suggests emojis for :joy, German :lachen, and bare :', () => {
    const completeAt = (doc: string, pos = doc.length) => {
      const state = EditorState.create({
        doc,
        selection: { anchor: pos },
        extensions: markdownEditor({ getFiles: () => [] }),
      });
      return emojiCompletion(new CompletionContext(state, pos, false));
    };

    const joyRes = completeAt('Hallo :joy');
    expect(joyRes).not.toBeNull();
    expect(joyRes!.filter).toBe(false);
    expect(joyRes!.from).toBe(6);
    expect(joyRes!.options[0]).toMatchObject({ label: ':joy:', emoji: '😂', apply: '😂' });

    const deRes = completeAt('Das ist lustig :lachen');
    expect(deRes).not.toBeNull();
    expect(deRes!.options.some((o) => o.label === ':joy:' && o.emoji === '😂')).toBe(true);

    const bareRes = completeAt('Hallo :');
    expect(bareRes).not.toBeNull();
    expect(bareRes!.options.length).toBeGreaterThan(0);

    // Sentence colon ("Hinweis:") or trailing space (": ") must not trigger
    expect(completeAt('Hinweis:')).toBeNull();
    expect(completeAt('Hallo : ')).toBeNull();
  });

  it('suppresses emoji completion inside inline code, fenced code blocks, URLs, and frontmatter', () => {
    const completeAt = (doc: string, pos = doc.length) => {
      const state = EditorState.create({
        doc,
        selection: { anchor: pos },
        extensions: markdownEditor({ getFiles: () => [] }),
      });
      return emojiCompletion(new CompletionContext(state, pos, false));
    };

    expect(completeAt('`code :joy`', 10)).toBeNull();
    expect(completeAt('`unclosed :joy')).toBeNull();
    expect(completeAt('```\n:joy\n```', 8)).toBeNull();
    expect(completeAt('---\ntitle: :joy\n---\n', 15)).toBeNull();
    expect(completeAt('https://example.com/:joy')).toBeNull();

    // Prose right after closed inline code works
    expect(completeAt('`code` :joy')).not.toBeNull();
    // Prose after frontmatter works
    expect(completeAt('---\ntitle: Test\n---\n\nHallo :joy')).not.toBeNull();
  });

  it('directly auto-replaces :code: on closing colon and undo reverts cleanly', () => {
    const v = createTestView('Hallo ');
    v.type(':joy:');
    expect(v.doc()).toBe('Hallo 😂');
    expect(v.cursor()).toBe('Hallo 😂'.length);

    expect(undo(v.view)).toBe(true);
    expect(v.doc()).toBe('Hallo :joy');
  });

  it('does not auto-replace inside code blocks, inline code, or unknown codes', () => {
    const code = createTestView('```\n:joy\n```', 8);
    code.type(':');
    expect(code.doc()).toBe('```\n:joy:\n```');

    const inline = createTestView('`:joy`', 5);
    inline.type(':');
    expect(inline.doc()).toBe('`:joy:`');

    const unknown = createTestView('Hallo :unknown_emoji');
    unknown.type(':');
    expect(unknown.doc()).toBe('Hallo :unknown_emoji:');
  });

  it('dynamically re-queries emojiCompletion as user types :r -> :rak after opening colon', async () => {
    // Regression test: returning validFor with filter:false previously froze CodeMirror on the initial 15 bare-colon options.
    const state = EditorState.create({
      doc: 'Hallo ',
      selection: { anchor: 6 },
      extensions: markdownEditor({ getFiles: () => [] }),
    });
    const ctx1 = new CompletionContext(state.update({ changes: { from: 6, to: 6, insert: ':' }, selection: { anchor: 7 } }).state, 7, true);
    const bare = emojiCompletion(ctx1);
    expect(bare).not.toBeNull();
    expect(bare!.validFor).toBeUndefined();

    const stateRak = state.update({ changes: { from: 6, to: 6, insert: ':rak' }, selection: { anchor: 10 } }).state;
    const rak = emojiCompletion(new CompletionContext(stateRak, 10, false));
    expect(rak).not.toBeNull();
    expect(rak!.options.some((o) => o.label === ':rocket:' && o.emoji === '🚀')).toBe(true);
    expect(startCompletion).toBeTypeOf('function');
    expect(currentCompletions).toBeTypeOf('function');
  });
});
