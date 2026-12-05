import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { APP_SANDBOX_CSP, APP_SANDBOX_SHIMS } from '../src/routes/app-sandbox.js';

/** 2.20 (S-72): the shims of the mini app sandbox, run against a minimal stand-in of an opaque-origin window. */
function sandboxWindow() {
  const listeners: Record<string, ((e: unknown) => void)[]> = {};
  const focused: string[] = [];
  class HTMLElement {
    constructor(public name = 'el') {}
    focus() {
      focused.push(this.name);
    }
  }
  const body = { children: [] as unknown[], appendChild(n: unknown) { this.children.push(n); } };
  const win: Record<string, unknown> = {
    HTMLElement,
    addEventListener: (type: string, fn: (e: unknown) => void) => (listeners[type] ??= []).push(fn),
    focus: () => focused.push('window'),
    setTimeout: () => 0,
    clearTimeout: () => undefined,
    document: { body, createElement: () => ({ style: {}, setAttribute() {}, textContent: '' }) },
  };
  // Like Chrome in a sandbox without allow-same-origin: reading the storages throws.
  for (const k of ['localStorage', 'sessionStorage'])
    Object.defineProperty(win, k, {
      configurable: true,
      get() {
        throw new Error('SecurityError');
      },
    });
  win.window = win;
  const ctx = vm.createContext(win);
  vm.runInContext(APP_SANDBOX_SHIMS, ctx);
  const fire = (type: string, e: Record<string, unknown>) => {
    for (const fn of listeners[type] ?? []) fn(e);
  };
  return { win, ctx, fire, focused, body, HTMLElement };
}

describe('mini app sandbox shims', () => {
  it('replaces the storages that throw with an in-memory store', () => {
    const { ctx } = sandboxWindow();
    expect(vm.runInContext(`localStorage.setItem('hi', 42); [localStorage.getItem('hi'), localStorage.length, localStorage.key(0), localStorage.getItem('nope')]`, ctx)).toEqual(['42', 1, 'hi', null]);
    expect(vm.runInContext(`sessionStorage.setItem('a', 'b'); sessionStorage.removeItem('a'); localStorage.clear(); [sessionStorage.length, localStorage.length]`, ctx)).toEqual([0, 0]);
    // Keys like "__proto__" are plain keys.
    expect(vm.runInContext(`localStorage.setItem('__proto__', 'x'); localStorage.getItem('__proto__')`, ctx)).toBe('x');
  });

  it('answers dialogs without blocking: alert as a notice, confirm yes, prompt its default', () => {
    const { ctx, body } = sandboxWindow();
    expect(vm.runInContext(`alert('Fertig'); [confirm('Sicher?'), prompt('Name?', 'Ada'), prompt('Name?')]`, ctx)).toEqual([true, 'Ada', '']);
    expect(body.children).toHaveLength(1);
    expect((body.children[0] as { textContent: string }).textContent).toBe('Fertig');
  });

  it('lets programmatic focus through only after the user touched the frame', () => {
    const { ctx, fire, focused } = sandboxWindow();
    vm.runInContext(`new HTMLElement('input').focus(); window.focus();`, ctx);
    expect(focused).toEqual([]);
    // A synthetic event does not count.
    fire('pointerdown', { isTrusted: false });
    vm.runInContext(`new HTMLElement('input').focus();`, ctx);
    expect(focused).toEqual([]);
    fire('pointerdown', { isTrusted: true });
    vm.runInContext(`new HTMLElement('input').focus(); window.focus();`, ctx);
    expect(focused).toEqual(['input', 'window']);
  });

  it('keeps Space and the arrow keys from scrolling the chat, except in fields', () => {
    const { fire } = sandboxWindow();
    const key = (key: string, field: boolean) => {
      let prevented = false;
      fire('keydown', { key, isTrusted: true, target: { closest: () => (field ? {} : null) }, preventDefault: () => (prevented = true) });
      return prevented;
    };
    expect(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' '].map((k) => key(k, false))).toEqual([true, true, true, true, true]);
    expect(key('ArrowLeft', true)).toBe(false);
    expect(key(' ', true)).toBe(false);
    expect(key('a', false)).toBe(false);
    expect(key('Enter', false)).toBe(false);
  });

  it('does not widen the sandbox', () => {
    expect(APP_SANDBOX_CSP).toMatch(/sandbox allow-scripts$/);
    expect(APP_SANDBOX_SHIMS).not.toMatch(/postMessage|fetch|XMLHttpRequest|allow-/);
  });
});
