import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { completionStatus, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { EditorState, type Transaction, type TransactionSpec } from '@codemirror/state';
import { runScopeHandlers, type EditorView } from '@codemirror/view';
import { enterTakesSuggestion, firstCompletion, markdownEditor } from '../src/index';

/*
 * 2.19.1 B-10: Enter while [[ suggestions are on screen took a line break now and then ("[[Alias⏎]]"): every typed key
 * set the sources without a result (tags, highlight colours) pending for the typing delay, which disables the list on
 * screen, and a list opened just then ignored Enter for 75 ms. The tests run without a DOM: a stand-in view with a
 * real state and the editor's real key bindings.
 */

const g = globalThis as { KeyboardEvent?: unknown };
const hadKeyboardEvent = 'KeyboardEvent' in g;
beforeAll(() => {
  if (!hadKeyboardEvent)
    g.KeyboardEvent = class {
      type: string;
      key: string;
      keyCode = 13;
      altKey = false;
      ctrlKey = false;
      metaKey = false;
      shiftKey = false;
      constructor(type: string, init: { key: string }) {
        this.type = type;
        this.key = init.key;
      }
    };
});
afterAll(() => {
  if (!hadKeyboardEvent) delete g.KeyboardEvent;
});

function fakeView(doc: string, at = doc.length, listShown = false) {
  let state = EditorState.create({ doc, selection: { anchor: at }, extensions: markdownEditor({ getFiles: () => ['Ziel.md', 'Start.md'], getTags: () => ['tag'] }) });
  // The editor element: listeners like the browser (capture first), a list on screen or not.
  const dom = Object.assign(new EventTarget(), { querySelector: () => (listShown ? {} : null), isConnected: true });
  const view = {
    get state() {
      return state;
    },
    dispatch(...specs: (Transaction | TransactionSpec)[]) {
      const tr = specs.length === 1 && 'startState' in (specs[0] as object) ? (specs[0] as Transaction) : state.update(...(specs as TransactionSpec[]));
      state = tr.state;
    },
    dom,
  };
  const ev = view as unknown as EditorView;
  /** A key as the browser delivers it: keydown on the editor first, then the text goes in. */
  const type = (text: string) => {
    for (const ch of text) {
      dom.dispatchEvent(new Event('keydown'));
      view.dispatch({ changes: { from: state.selection.main.head, insert: ch }, selection: { anchor: state.selection.main.head + 1 }, userEvent: 'input.type' });
    }
  };
  const enter = () => {
    dom.dispatchEvent(new Event('keydown'));
    return runScopeHandlers(ev, new (g.KeyboardEvent as typeof KeyboardEvent)('keydown', { key: 'Enter' }), 'editor');
  };
  /** An edit from elsewhere (Yjs): no key, no user event. */
  const remote = (insert: string) => view.dispatch({ changes: { from: 0, insert } });
  return { view: ev, type, enter, remote, doc: () => state.doc.toString() };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('B-10: Enter takes the [[ suggestion', () => {
  it('right after a key in a link target (sources pending): no line break into the link at once', () => {
    const v = fakeView('[[Alia]]', 6);
    v.type('s');
    expect(completionStatus(v.view.state)).toBe('pending');
    expect(v.enter()).toBe(true);
    // Before the fix the Enter of lists made "[[Alias\n]]" here.
    expect(v.doc()).toBe('[[Alias]]');
  });

  it('no suggestion comes (still pending after the wait): the Enter happens as without a list – once', async () => {
    const v = fakeView('[[Alia]]', 6);
    v.type('s');
    expect(enterTakesSuggestion(v.view, 30)).toBe(true);
    await wait(150);
    expect(v.doc()).toBe('[[Alias\n]]');
  });

  it('typing on while it waits: the Enter comes first, then the key (never lost)', async () => {
    const v = fakeView('[[Alia]]', 6);
    v.type('s');
    expect(v.enter()).toBe(true);
    v.type('x');
    expect(v.doc()).toBe('[[Alias\nx]]');
    await wait(100);
    expect(v.doc()).toBe('[[Alias\nx]]');
  });

  it('a second Enter while the first waits: two line breaks', () => {
    const v = fakeView('[[Alia]]', 6);
    v.type('s');
    v.enter();
    v.enter();
    expect(v.doc()).toBe('[[Alias\n\n]]');
  });

  it('an edit from elsewhere while it waits does not drop the Enter', async () => {
    const v = fakeView('[[Alia]]', 6);
    v.type('s');
    v.enter();
    v.remote('R ');
    await wait(100);
    expect(v.doc()).toBe('R [[Alias\n]]');
  });
});

describe('B-10: other lists being refreshed let Enter through as before', () => {
  it('tag list on screen, " bar" typed fast, Enter, "next": line break, nothing lost', () => {
    const v = fakeView('foo #tag', undefined, true);
    v.type(' bar');
    expect(completionStatus(v.view.state)).toBe('pending');
    expect(v.enter()).toBe(true);
    v.type('next');
    expect(v.doc()).toBe('foo #tag bar\nnext');
  });

  it('"==" colours on screen: line break', () => {
    const v = fakeView('a ==', undefined, true);
    v.type('rot== b');
    v.enter();
    v.type('weiter');
    expect(v.doc()).toBe('a ==rot== b\nweiter');
  });

  it('a list item with a tag: the list goes on; plain text: a line break', () => {
    const list = fakeView('- Punkt #proj', undefined, true);
    list.type(' ok');
    list.enter();
    list.type('zwei');
    expect(list.doc()).toBe('- Punkt #proj ok\n- zwei');
    const v = fakeView('Hallo');
    v.type('!');
    v.enter();
    v.enter();
    expect(v.doc()).toBe('Hallo!\n\n');
  });
});

describe('B-10: one source for all suggestions', () => {
  const ctx = {} as CompletionContext;
  const result = (label: string): CompletionResult => ({ from: 0, options: [{ label }] });
  it('the first source with a result answers, later ones are not asked', async () => {
    const asked: string[] = [];
    const src = (name: string, r: CompletionResult | null, async = false) => (_: CompletionContext) => (asked.push(name), async ? Promise.resolve(r) : r);
    expect(await firstCompletion(src('link', null, true), src('color', result('rot')), src('tag', result('tag')))(ctx)).toEqual(result('rot'));
    expect(asked).toEqual(['link', 'color']);
    expect(await firstCompletion(src('a', null), src('b', null, true))(ctx)).toBeNull();
  });
});
