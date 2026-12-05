import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorState, Text, type TransactionSpec } from '@codemirror/state';
import { EditorView, keymap, type KeyBinding } from '@codemirror/view';
import * as Y from 'yjs';
import { yCollab, yUndoManagerKeymap } from 'y-codemirror.next';
import { readOnlySafeHistoryKeymap, routeVimHistory, type VimAdapter } from '../src/vim-history';
import { attachResize, findImageEmbedAt, withImageWidth } from '../src/image-resize';
import { renumberLists } from '../src/list-indent';
import { anyTaskList, insertFiles, markdownEditor, type MarkdownEditorOptions } from '../src/index';
import { spaceRuns } from '../src/space-runs';
import { markdownLanguage } from '@codemirror/lang-markdown';
import { ensureSyntaxTree } from '@codemirror/language';
import type { MarkdownParser } from '@lezer/markdown';

/** Wave 4, W4-E (2.18.2): editor fixes Q-131, Q-135, Q-136, Q-137. */

describe('Q-131: no undo/redo in a read-only editor', () => {
  /** A note typed into (one undo step), shown read-only or writable with the Yjs binding. */
  function yjsNote(readOnly: boolean) {
    const ydoc = new Y.Doc();
    const ytext = ydoc.getText('content');
    const undoManager = new Y.UndoManager(ytext);
    ytext.insert(0, 'abc');
    undoManager.stopCapturing();
    const state = EditorState.create({ doc: ytext.toString(), extensions: [yCollab(ytext, null, { undoManager }), EditorState.readOnly.of(readOnly)] });
    const view = { state, dispatch() {} } as unknown as EditorView;
    return { ytext, undoManager, view };
  }
  const run = (bindings: readonly KeyBinding[], key: string, view: EditorView) => bindings.find((b) => b.key === key)!.run!(view);

  it('Mod-z / Mod-Shift-z leave the Y.Text alone while read-only (the key is taken)', () => {
    const { ytext, undoManager, view } = yjsNote(true);
    const keys = readOnlySafeHistoryKeymap(yUndoManagerKeymap);
    expect(run(keys, 'Mod-z', view)).toBe(true);
    expect(ytext.toString()).toBe('abc');
    expect(undoManager.undoStack).toHaveLength(1);
    expect(run(keys, 'Mod-Shift-z', view)).toBe(true);
    expect(ytext.toString()).toBe('abc');
  });

  it('a writable editor still undoes and redoes through the Y.UndoManager', () => {
    const { ytext, view } = yjsNote(false);
    const keys = readOnlySafeHistoryKeymap(yUndoManagerKeymap);
    run(keys, 'Mod-z', view);
    expect(ytext.toString()).toBe('');
    run(keys, 'Mod-Shift-z', view);
    expect(ytext.toString()).toBe('abc');
  });

  it('Vim u / Ctrl-R / :undo do nothing while read-only', () => {
    const defaults = { undo: vi.fn(), redo: vi.fn() };
    const adapter: VimAdapter = { commands: { ...defaults } };
    const ex = new Map<string, (cm: { cm6: EditorView }) => void>();
    const um = { undo: vi.fn(), redo: vi.fn() };
    routeVimHistory(adapter, () => um, { defineEx: (name, prefix, fn) => void ex.set(name, fn) });
    const ro = { state: EditorState.create({ extensions: EditorState.readOnly.of(true) }) } as unknown as EditorView;
    adapter.commands.undo({ cm6: ro });
    adapter.commands.redo({ cm6: ro });
    ex.get('undo')!({ cm6: ro });
    expect(um.undo).not.toHaveBeenCalled();
    expect(um.redo).not.toHaveBeenCalled();
    expect(defaults.undo).not.toHaveBeenCalled();
    const rw = { state: EditorState.create({}) } as unknown as EditorView;
    adapter.commands.undo({ cm6: rw });
    expect(um.undo).toHaveBeenCalledTimes(1);
  });

  describe('undo key on a focused picture', () => {
    const g = globalThis as any;
    class FakeEl extends EventTarget {
      className = '';
      title = '';
      tabIndex = 0;
      alt = '';
      isConnected = true;
      style: Record<string, string> = {};
      dataset: Record<string, string> = {};
      classList = { add() {}, remove() {} };
      setAttribute() {}
      append() {}
      closest() {
        return { clientWidth: 600 };
      }
      getBoundingClientRect() {
        return { width: 200 };
      }
    }
    beforeEach(() => {
      g.document = { createElement: () => new FakeEl() };
      g.window = new EventTarget();
    });
    afterEach(() => {
      delete g.document;
      delete g.window;
    });

    it('is taken but does not reach the undo keymap in a read-only note', () => {
      let undone = 0;
      const view = {
        state: EditorState.create({ doc: '![[x.png]]', extensions: [EditorState.readOnly.of(true), keymap.of([{ key: 'Mod-z', run: () => (undone++, true) }])] }),
        posAtDOM: () => 0,
        dispatch() {},
        contentDOM: { clientWidth: 600 },
        focus() {},
      };
      const wrap = new FakeEl();
      attachResize(view as unknown as EditorView, wrap as unknown as HTMLElement, new FakeEl() as unknown as HTMLImageElement);
      const mac = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform);
      const e = Object.assign(new Event('keydown', { cancelable: true }), { key: 'z', keyCode: 90, ctrlKey: !mac, metaKey: mac, altKey: false, shiftKey: false });
      wrap.dispatchEvent(e);
      expect(undone).toBe(0);
      expect(e.defaultPrevented).toBe(true);
    });
  });
});

describe('Q-135: the note was switched during an upload', () => {
  const linkFor = (p: string) => `![[${p}]]`;
  function fakeView(doc: string, at: number) {
    const view = {
      state: EditorState.create({ doc, selection: { anchor: at } }),
      destroyed: false,
      dispatch(...specs: TransactionSpec[]) {
        view.state = view.state.update(...specs).state;
      },
    };
    return view;
  }

  it('hands the links to the host (onUploadStart) instead of a destroyed view', async () => {
    const view = fakeView('Hallo Welt', 5);
    let finish!: (paths: string[]) => void;
    const done = vi.fn();
    const start = vi.fn(() => done);
    const opts: MarkdownEditorOptions = { getFiles: () => [], linkFor, onFiles: () => new Promise((r) => (finish = r)), onUploadStart: start };
    const p = insertFiles(view as unknown as EditorView, [new File([''], 'a.png')], opts);
    expect(start).toHaveBeenCalledWith(view, 5, 5);
    // Another note opened: the editor was destroyed before the upload ended.
    view.destroyed = true;
    finish(['a.png']);
    await p;
    expect(done).toHaveBeenCalledTimes(1);
    expect(done).toHaveBeenCalledWith(['![[a.png]]']);
    expect(view.state.doc.toString()).toBe('Hallo Welt');
  });

  it('a live editor that became read-only meanwhile hands the links to the host (readOnlyGuard would drop them)', async () => {
    const view = fakeView('Hallo Welt', 5);
    let finish!: (paths: string[]) => void;
    const done = vi.fn();
    const p = insertFiles(view as unknown as EditorView, [new File([''], 'a.png')], { getFiles: () => [], linkFor, onFiles: () => new Promise((r) => (finish = r)), onUploadStart: () => done });
    view.state = EditorState.create({ doc: 'Hallo Welt', extensions: EditorState.readOnly.of(true) });
    finish(['a.png']);
    await p;
    expect(done).toHaveBeenCalledWith(['![[a.png]]']);
    expect(view.state.doc.toString()).toBe('Hallo Welt');
  });

  it('a live editor gets the links itself; the host only releases (empty list), also when nothing was uploaded', async () => {
    const view = fakeView('Hallo Welt', 5);
    const done = vi.fn();
    await insertFiles(view as unknown as EditorView, [new File([''], 'a.png')], { getFiles: () => [], linkFor, onFiles: async () => ['a.png'], onUploadStart: () => done });
    expect(view.state.doc.toString()).toBe('Hallo ![[a.png]] Welt');
    expect(done).toHaveBeenCalledWith([]);
    const none = vi.fn();
    await insertFiles(view as unknown as EditorView, [new File([''], 'b.png')], { getFiles: () => [], linkFor, onFiles: async () => [], onUploadStart: () => none });
    expect(none).toHaveBeenCalledWith([]);
  });
});

describe('Q-136: Tab/Shift+Tab never renumber code inside a list', () => {
  const apply = (s: string, from: number, to: number, moved: number[], more = true) => {
    const changes = renumberLists(Text.of(s.split('\n')), from, to, 4, new Set(moved), more) as { from: number; to: number; insert: string }[];
    let out = s;
    for (const c of [...changes].sort((a, b) => b.from - a.from)) out = out.slice(0, c.from) + c.insert + out.slice(c.to);
    return out;
  };

  it('a numbered line in an indented fence keeps its number', () => {
    expect(apply('1. a\n    ```\n    5. code\n    ```\n2. b', 1, 1, [1])).toBe('1. a\n    ```\n    5. code\n    ```\n2. b');
    expect(apply('1. a\n    ~~~\n    7. x\n    9. y\n    ~~~\n    3. sub', 6, 6, [6])).toBe('1. a\n    ~~~\n    7. x\n    9. y\n    ~~~\n    1. sub');
  });

  it('the list around the code is still numbered', () => {
    expect(apply('1. a\n    ```\n    1. code\n    ```\n5. b\n    2. c', 6, 6, [6])).toBe('1. a\n    ```\n    1. code\n    ```\n2. b\n    1. c');
  });
});

describe('Q-137: resizing Markdown images with a title or brackets in the alt text', () => {
  const state = (doc: string) => EditorState.create({ doc });

  it('finds the image and writes the width into the alt text like Obsidian (target and title as written)', () => {
    for (const [doc, sized] of [
      ["![alt](b.png 'Titel')", "![alt|300](b.png 'Titel')"],
      ['![a [1]](b.png)', '![a [1]|300](b.png)'],
      ['![x](<b c.png> (Titel))', '![x|300](<b c.png> (Titel))'],
      ['![a [1]|120](b.png "T")', '![a [1]|300](b.png "T")'],
    ]) {
      const embed = findImageEmbedAt(state(`vor ${doc} nach`), 4, 'start');
      expect(embed, doc).toMatchObject({ from: 4, to: 4 + doc.length, kind: 'markdown', text: doc });
      expect(withImageWidth(embed!, 300)).toBe(sized);
    }
    expect(withImageWidth({ kind: 'markdown', text: "![alt|300](b.png 'Titel')" }, null)).toBe("![alt](b.png 'Titel')");
  });

  it('the widget behind the embed (cursor inside) finds it by its end', () => {
    const doc = "![alt](b.png 'Titel')";
    expect(findImageEmbedAt(state(doc), doc.length, 'end')?.text).toBe(doc);
  });
});

describe('Q-157: long runs of spaces parse in linear time', () => {
  const base = markdownLanguage.parser as MarkdownParser;
  const plain = base.configure([anyTaskList]);
  const fast = base.configure([anyTaskList, spaceRuns]);

  it('the editor parses 50 000 spaces in a paragraph or heading in well under 300 ms', () => {
    for (const doc of ['x a' + ' '.repeat(50_000) + 'b', '# x a' + ' '.repeat(50_000) + 'b', 'a' + ' '.repeat(50_000) + '\nb', '- [ ] t' + ' '.repeat(50_000) + 'u']) {
      const state = EditorState.create({ doc, extensions: markdownEditor({ getFiles: () => [] }) });
      const t = performance.now();
      expect(ensureSyntaxTree(state, doc.length, 10_000)).not.toBeNull();
      expect(performance.now() - t, JSON.stringify(doc.slice(0, 8))).toBeLessThan(300);
    }
  });

  it('the syntax tree of ordinary text is unchanged (hard breaks, emphasis, code, links, tables, tasks)', () => {
    const corpus = [
      'a  \nb',
      'a \nb',
      'a\\\nb',
      'a     \nb  \n  c',
      'x  y   z',
      '   eingerückt  text',
      '*a* b *c *  d',
      '**a**   **b**   _c_  _ d_',
      'a  `c  d`  e',
      '[l](u  "x")  [m]  (n)',
      '![b](c.png  \'T\')  <a href="x">  </a>',
      '~~s~~   x  ==h==',
      '- [ ] t  \n  u\n- [/] v   w',
      '# H  \n## H2   x  ',
      '> zitat  \n> weiter',
      '| a  | b |\n|---|---|\n| c  | d  |',
      'ende   ',
      '    code  block\n\ntext',
      '```\nfence    x  \n```\n',
      'a\t \t  b \t\nc',
    ];
    for (const doc of corpus) expect(fast.parse(doc).toString(), JSON.stringify(doc)).toBe(plain.parse(doc).toString());
  });
});
