import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { clampWidth, findImageEmbedAt, imageLabel, isUndoRedoKey, nextStepWidth, resizeUndoBoundary, withImageWidth, MIN_IMAGE_WIDTH, RESIZE_EVENT } from '../src/image-resize';
import { EditorView } from '@codemirror/view';
import { buildDecorations, ImageWidget, type LivePreviewOptions } from '../src/live-preview';

const resize = (text: string, w: number | null) => {
  const state = EditorState.create({ doc: text, extensions: [markdown({ base: markdownLanguage })] });
  const e = findImageEmbedAt(state, 0)!;
  return withImageWidth(e, w);
};

/** The image widgets the live preview builds for `doc` (cursor at `cursor`). */
function images(doc: string, cursor = doc.length, opts: LivePreviewOptions = { resolveImage: (t) => `/raw/${t}` }) {
  const state = EditorState.create({ doc, selection: { anchor: cursor }, extensions: [markdown({ base: markdownLanguage })] });
  const out: { from: number; to: number; w: ImageWidget }[] = [];
  buildDecorations({ state, visibleRanges: [{ from: 0, to: doc.length }] }, opts).between(0, doc.length, (from, to, v) => {
    const w = (v.spec as { widget?: unknown }).widget;
    if (w instanceof ImageWidget) out.push({ from, to, w });
  });
  return out;
}

describe('A-2: writing the size', () => {
  it('wikilink embeds: |width, alias kept, explicit height scales along', () => {
    expect(resize('![[x.png]]', 320)).toBe('![[x.png|320]]');
    expect(resize('![[x.png|300]]', 451.6)).toBe('![[x.png|452]]');
    expect(resize('![[x.png|Alt|300]]', 200)).toBe('![[x.png|Alt|200]]');
    expect(resize('![[x.png|Ein Bild]]', 200)).toBe('![[x.png|Ein Bild|200]]');
    expect(resize('![[x.png|300x200]]', 150)).toBe('![[x.png|150x100]]');
    expect(resize('![[Ordner/x y.png#frag|300]]', 120)).toBe('![[Ordner/x y.png#frag|120]]');
  });

  it('double click (null) removes only the size', () => {
    expect(resize('![[x.png|300]]', null)).toBe('![[x.png]]');
    expect(resize('![[x.png|Alt|300x200]]', null)).toBe('![[x.png|Alt]]');
    expect(resize('![Alt|300](x.png)', null)).toBe('![Alt](x.png)');
  });

  it('Markdown images: size inside the alt text', () => {
    expect(resize('![](x%20y.png)', 240)).toBe('![|240](x%20y.png)');
    expect(resize('![Alt|300](<x y.png> "Titel")', 100)).toBe('![Alt|100](<x y.png> "Titel")');
    expect(resize('![Alt](x.png)', 100)).toBe('![Alt|100](x.png)');
  });

  it('finds the embed at the widget position (start, or end for the widget behind an active link)', () => {
    const state = EditorState.create({ doc: 'a ![[x.png|10]] b ![y](z.png) c' });
    expect(findImageEmbedAt(state, 2)?.text).toBe('![[x.png|10]]');
    expect(findImageEmbedAt(state, 15)?.text).toBe('![[x.png|10]]');
    expect(findImageEmbedAt(state, 18)).toMatchObject({ kind: 'markdown', text: '![y](z.png)' });
    expect(findImageEmbedAt(state, 0)).toBeNull();
  });

  it('limits: at least 48 px, at most the editor width', () => {
    expect(clampWidth(10, 700)).toBe(MIN_IMAGE_WIDTH);
    expect(clampWidth(900, 700)).toBe(700);
    expect(clampWidth(300.4, 700)).toBe(300);
  });
});

describe('A-2: reading the size in the live preview', () => {
  it('|300, |300x200 and |Alt|300', () => {
    const [a] = images('![[x.png|300]]\n');
    expect([a.w.width, a.w.height, a.w.alt]).toEqual([300, null, 'x.png']);
    const [b] = images('![[x.png|300x200]]\n');
    expect([b.w.width, b.w.height]).toEqual([300, 200]);
    const [c] = images('![[x.png|Alt|300]]\n');
    expect([c.w.width, c.w.alt]).toEqual([300, 'Alt']);
  });
});

describe('A-1: Markdown images in the live preview', () => {
  it('![](pfad.png) shows the vault image (decoded path), ![Alt|300](…) with its width', () => {
    const [a] = images('![](Anh%C3%A4nge/x%20y.png)\n');
    expect(a.w.src).toBe('/raw/Anhänge/x y.png');
    expect([a.from, a.to]).toEqual([0, 27]);
    const [b] = images('![Alt|300](<x y.png>)\n');
    expect([b.w.src, b.w.width, b.w.alt]).toEqual(['/raw/x y.png', 300, 'Alt']);
  });

  it('with the cursor inside, the source stays and the picture follows it', () => {
    const [a] = images('![](x.png)', 3);
    expect([a.from, a.to]).toEqual([10, 10]);
  });

  it('unknown files and non-images are not shown', () => {
    expect(images('![](x.png)\n', undefined, { resolveImage: () => null })).toHaveLength(0);
    expect(images('![](doc.pdf)\n')).toHaveLength(0);
  });
});

describe('A-2 review fixes', () => {
  const md = (doc: string) => EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] });

  it('neighbouring embeds: the widget side decides, only images count', () => {
    const s1 = md('![[a.png|100]]![[b.png|200]]');
    // b's replacing widget starts where a ends; the widget behind an active a sits at the same place.
    expect(findImageEmbedAt(s1, 14, 'start')?.text).toBe('![[b.png|200]]');
    expect(findImageEmbedAt(s1, 14, 'end')?.text).toBe('![[a.png|100]]');
    const s2 = md('![[Notiz]]![[x.png]]');
    expect(findImageEmbedAt(s2, 10, 'start')?.text).toBe('![[x.png]]');
    expect(findImageEmbedAt(s2, 10, 'end')).toBeNull();
    expect(findImageEmbedAt(s2, 0, 'start')).toBeNull();
  });

  it('Markdown image URL with one pair of parentheses', () => {
    const e = findImageEmbedAt(md('![Alt](x(1).png) Text'), 0, 'start')!;
    expect(e.text).toBe('![Alt](x(1).png)');
    expect(withImageWidth(e, 90)).toBe('![Alt|90](x(1).png)');
  });

  it('tables: the size is written and read with an escaped pipe', () => {
    const doc = '| Bild | Text |\n| --- | --- |\n| ![[x.png\\|300]] | a |\n| ![[y.png]] | ![Alt](z.png) |';
    const state = md(doc);
    const at = (s: string) => doc.indexOf(s);
    const a = findImageEmbedAt(state, at('![[x.png'), 'start')!;
    expect(a.table).toBe(true);
    expect(withImageWidth(a, 120)).toBe('![[x.png\\|120]]');
    expect(withImageWidth(a, null)).toBe('![[x.png]]');
    expect(withImageWidth(findImageEmbedAt(state, at('![[y.png'), 'start')!, 80)).toBe('![[y.png\\|80]]');
    expect(withImageWidth(findImageEmbedAt(state, at('![Alt]'), 'start')!, 80)).toBe('![Alt\\|80](z.png)');
    expect(resize('![[x.png|Alt\\|300]]', 50)).toBe('![[x.png|Alt|50]]');
    // The live preview shows the image of an escaped table embed with its width.
    const [w] = images('| ![[x.png\\|300]] |\n');
    expect([w.w.src, w.w.width]).toEqual(['/raw/x.png', 300]);
  });

  it('a resize is its own undo step: the boundary runs before it and before the next change', () => {
    let stops = 0;
    let state = EditorState.create({ doc: 'abc', extensions: [resizeUndoBoundary(() => stops++)] });
    const type = (userEvent: string) => (state = state.update({ changes: { from: 0, insert: 'x' }, userEvent }).state);
    type('input.type');
    expect(stops).toBe(0);
    type(RESIZE_EVENT);
    expect(stops).toBe(1);
    type('input.type');
    expect(stops).toBe(2);
    type('input.type');
    expect(stops).toBe(2);
  });

  it('the keyboard hint only where the image can be resized', () => {
    const view = (readOnly: boolean) => ({ state: EditorState.create({ extensions: [EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)] }) }) as unknown as EditorView;
    expect(imageLabel(view(false), 'Strand')).toBe('Strand – Pfeiltasten ändern die Größe');
    expect(imageLabel(view(true), 'Strand')).toBe('Strand');
    expect(imageLabel(view(true), '')).toBe('Bild');
  });
});

describe('A-2: arrow key steps (Q-5 review)', () => {
  /** Runs arrow steps (+1/-1) from `start`, writing each result back like the widget does. */
  const walk = (start: number, dirs: number[], max = 700) => {
    const steps: { from: number; to: number; dir: number }[] = [];
    let w = start;
    for (const d of dirs) w = nextStepWidth(steps, w, d, max) ?? w;
    return w;
  };

  it('no drift: left then right, and 5× left then 5× right, end where they started', () => {
    for (let w = 60; w <= 640; w++) {
      expect(walk(w, [-1, 1])).toBe(w);
      expect(walk(w, [1, -1])).toBe(w);
    }
    for (const w of [100, 257, 333, 499]) expect(walk(w, [-1, -1, -1, -1, -1, 1, 1, 1, 1, 1])).toBe(w);
    expect(walk(300, [1])).toBe(330);
    expect(walk(300, [1, -1])).toBe(300);
  });

  it('a width beyond the line: right does nothing, left starts from the line width', () => {
    expect(nextStepWidth([], 1200, 1, 700)).toBeNull();
    expect(nextStepWidth([], 700, 1, 700)).toBeNull();
    expect(nextStepWidth([], 1200, -1, 700)).toBe(636);
    expect(nextStepWidth([], 48, -1, 700)).toBeNull();
  });

  it('undo/redo keys, also without latin letters (keyCode), never with Alt', () => {
    const k = (key: string, keyCode: number, mods: Partial<KeyboardEvent> = { metaKey: true }) => isUndoRedoKey({ key, keyCode, ctrlKey: false, metaKey: false, altKey: false, ...mods } as KeyboardEvent);
    expect(k('z', 90)).toBe(true);
    expect(k('Z', 90, { ctrlKey: true, shiftKey: true } as Partial<KeyboardEvent>)).toBe(true);
    expect(k('y', 89, { ctrlKey: true })).toBe(true);
    expect(k('я', 90)).toBe(true);
    expect(k('н', 89)).toBe(true);
    expect(k('z', 90, { metaKey: true, altKey: true })).toBe(false);
    expect(k('z', 90, {})).toBe(false);
    // A latin layout where Z sits elsewhere: the letter counts, not the key position.
    expect(k('w', 90)).toBe(false);
  });
});

