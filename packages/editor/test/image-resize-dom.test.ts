import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EditorState, type TransactionSpec } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { attachResize } from '../src/image-resize';

/** A tiny stand-in for the DOM parts attachResize uses (the tests run without jsdom). */
class FakeEl extends EventTarget {
  className = '';
  title = '';
  tabIndex = 0;
  textContent = '';
  alt = '';
  isConnected = true;
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  attrs: Record<string, string> = {};
  classList = { set: new Set<string>(), add: (c: string) => this.classList.set.add(c), remove: (c: string) => this.classList.set.delete(c) };
  captured = new Set<number>();
  width = 200;
  setAttribute(k: string, v: string) {
    this.attrs[k] = v;
  }
  append() {}
  closest() {
    return { clientWidth: 600 };
  }
  getBoundingClientRect() {
    return { width: this.width };
  }
  setPointerCapture(id: number) {
    this.captured.add(id);
  }
  hasPointerCapture(id: number) {
    return this.captured.has(id);
  }
  releasePointerCapture(id: number) {
    this.captured.delete(id);
  }
}

const g = globalThis as any;
let created: FakeEl[];
let windowListeners: number;

beforeEach(() => {
  created = [];
  windowListeners = 0;
  g.document = { createElement: () => created[created.push(new FakeEl()) - 1] };
  const win = new EventTarget();
  const add = win.addEventListener.bind(win);
  const remove = win.removeEventListener.bind(win);
  g.window = Object.assign(win, {
    addEventListener: (...a: Parameters<EventTarget['addEventListener']>) => (windowListeners++, add(...a)),
    removeEventListener: (...a: Parameters<EventTarget['removeEventListener']>) => (windowListeners--, remove(...a)),
  });
});
afterEach(() => {
  delete g.document;
  delete g.window;
});

const ev = (type: string, props: Record<string, unknown> = {}) => Object.assign(new Event(type, { cancelable: true }), { button: 0, pointerId: 1, clientX: 0, ...props });

function setup() {
  const dispatched: TransactionSpec[] = [];
  const state = EditorState.create({ doc: '![[x.png]]', extensions: [EditorView.editable.of(true)] });
  const view = { state, posAtDOM: () => 0, dispatch: (t: TransactionSpec) => dispatched.push(t), contentDOM: { clientWidth: 600 }, focus() {} } as unknown as EditorView;
  const wrap = new FakeEl();
  const img = new FakeEl();
  attachResize(view, wrap as unknown as HTMLElement, img as unknown as HTMLImageElement);
  const handle = created[0];
  return { dispatched, img, handle };
}

describe('A-2: dragging the handle (pointer events)', () => {
  it('one transaction on release, with |width', () => {
    const { dispatched, img, handle } = setup();
    handle.dispatchEvent(ev('pointerdown'));
    handle.dispatchEvent(ev('pointermove', { clientX: 100 }));
    expect(img.style.width).toBe('300px');
    expect(dispatched).toHaveLength(0);
    handle.dispatchEvent(ev('pointerup', { clientX: 100 }));
    expect(dispatched).toHaveLength(1);
    expect((dispatched[0].changes as { insert: string }).insert).toBe('![[x.png|300]]');
    expect(windowListeners).toBe(0);
  });

  it('Escape during the drag restores the width and the release writes nothing', () => {
    const { dispatched, img, handle } = setup();
    handle.dispatchEvent(ev('pointerdown'));
    handle.dispatchEvent(ev('pointermove', { clientX: 100 }));
    window.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' }));
    expect(img.style.width).toBe('');
    handle.dispatchEvent(ev('pointerup', { clientX: 100 }));
    expect(dispatched).toHaveLength(0);
    expect(windowListeners).toBe(0);
  });

  it('lost capture (widget redrawn) ends the drag without writing and drops the window listener', () => {
    const { dispatched, handle } = setup();
    handle.dispatchEvent(ev('pointerdown'));
    handle.dispatchEvent(ev('pointermove', { clientX: 50 }));
    expect(windowListeners).toBe(1);
    handle.dispatchEvent(ev('lostpointercapture'));
    expect(windowListeners).toBe(0);
    handle.dispatchEvent(ev('pointerup', { clientX: 50 }));
    expect(dispatched).toHaveLength(0);
  });
});

describe('A-2: keys on the focused image (Q-5)', () => {
  function keySetup(width: string) {
    let undone = 0;
    let focused = 0;
    const view = {
      state: EditorState.create({ doc: `![[x.png|${width}]]`, extensions: [EditorView.editable.of(true), keymap.of([{ key: 'Mod-z', run: () => (undone++, true) }])] }),
      posAtDOM: () => 0,
      dispatch(spec: TransactionSpec) {
        view.state = view.state.update(spec).state;
      },
      contentDOM: { clientWidth: 600 },
      focus: () => focused++,
    };
    const wrap = new FakeEl();
    wrap.dataset.width = width;
    attachResize(view as unknown as EditorView, wrap as unknown as HTMLElement, new FakeEl() as unknown as HTMLImageElement);
    const key = (props: Record<string, unknown>) => wrap.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...props }));
    return { view, wrap, key, undone: () => undone, focused: () => focused };
  }

  it('right ×1.1, left ÷1.1: 300 → 330 → 300', () => {
    const k = keySetup('300');
    k.key({ key: 'ArrowRight' });
    expect(k.view.state.doc.toString()).toBe('![[x.png|330]]');
    k.wrap.dataset.width = '330';
    k.key({ key: 'ArrowLeft' });
    expect(k.view.state.doc.toString()).toBe('![[x.png|300]]');
  });

  it('arrow keys with Cmd, Alt or Shift do not resize; an undo key nobody handles is left alone', () => {
    const k = keySetup('300');
    for (const mod of ['metaKey', 'altKey', 'shiftKey', 'ctrlKey']) k.key({ key: 'ArrowRight', [mod]: true });
    expect(k.view.state.doc.toString()).toBe('![[x.png|300]]');
    const e = Object.assign(new Event('keydown', { cancelable: true }), { key: 'y', keyCode: 89, ctrlKey: true, metaKey: true, altKey: false, shiftKey: false });
    k.wrap.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(false);
  });

  it('Mod-z goes to the editor (focus back, its undo keymap runs)', () => {
    const k = keySetup('300');
    // Mod is Cmd where CodeMirror sees a Mac (navigator.platform), else Ctrl.
    const mac = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform);
    k.key({ key: 'z', keyCode: 90, ctrlKey: !mac, metaKey: mac });
    expect(k.focused()).toBe(1);
    expect(k.undone()).toBe(1);
  });
});

