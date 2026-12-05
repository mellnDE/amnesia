import { describe, expect, it, vi } from 'vitest';
import { installPointerDownFallback, missingPointerDown } from '../src/lib/pointer-fallback';

// ABN-W1 (Abnahme 2.25.1): WebKit sends no `pointerdown` for the first press after a native drag and drop.

const mouse = (timeStamp: number, x = 10, y = 20) => ({ timeStamp, clientX: x, clientY: y });

describe('pointerdown fallback', () => {
  it('a mousedown with its own pointerdown (same moment and place) needs nothing', () => {
    expect(missingPointerDown(mouse(1000), { at: 1000, x: 10, y: 20 }, { type: 'mouse', id: 1, at: 1000 })).toBe(false);
    expect(missingPointerDown(mouse(1030), { at: 1000, x: 11, y: 21 }, { type: 'mouse', id: 1, at: 1000 })).toBe(false);
  });

  it('a mousedown without one (only a pointermove before it, as in WebKit) gets one', () => {
    expect(missingPointerDown(mouse(5000), { at: 1000, x: 10, y: 20 }, { type: 'mouse', id: 1, at: 5000 })).toBe(true);
    expect(missingPointerDown(mouse(1000, 300, 20), { at: 1000, x: 10, y: 20 }, { type: 'mouse', id: 1, at: 1000 })).toBe(true);
    expect(missingPointerDown(mouse(5000), null, null)).toBe(true);
  });

  it('the late mouse events of a touch or pen press are left alone', () => {
    expect(missingPointerDown(mouse(5300), { at: 5000, x: 10, y: 20 }, { type: 'touch', id: 7, at: 5100 })).toBe(false);
    expect(missingPointerDown(mouse(5300), null, { type: 'pen', id: 3, at: 5200 })).toBe(false);
    // A mouse press long after the touch is a mouse press again.
    expect(missingPointerDown(mouse(9000), { at: 5000, x: 10, y: 20 }, { type: 'touch', id: 7, at: 5100 })).toBe(true);
  });

  it('install: dispatches one synthetic pointerdown, cancels the mousedown if it was cancelled, never a second start', () => {
    const listeners = new Map<string, ((e: unknown) => void)[]>();
    class FakePointerEvent {
      defaultPrevented = false;
      constructor(
        public type: string,
        public init: Record<string, unknown>,
      ) {}
    }
    const win = {
      PointerEvent: FakePointerEvent,
      addEventListener: (type: string, fn: (e: unknown) => void) => listeners.set(type, [...(listeners.get(type) ?? []), fn]),
    } as unknown as Window & typeof globalThis;
    installPointerDownFallback(win);
    installPointerDownFallback(win);
    expect(listeners.get('mousedown')).toHaveLength(1);
    const fire = (type: string, e: Record<string, unknown>) => listeners.get(type)!.forEach((fn) => fn({ type, ...e }));
    let cancel = false;
    const got: FakePointerEvent[] = [];
    const target = { dispatchEvent: vi.fn((ev: FakePointerEvent) => (got.push(ev), !cancel)) };
    const down = (timeStamp: number, extra: Record<string, unknown> = {}) => {
      const e = { isTrusted: true, button: 0, buttons: 1, target, timeStamp, clientX: 10, clientY: 20, preventDefault: vi.fn(), ...extra };
      fire('mousedown', e);
      return e;
    };

    // Healthy: pointerdown, then mousedown – nothing extra.
    fire('pointerdown', { pointerType: 'mouse', pointerId: 1, timeStamp: 100, clientX: 10, clientY: 20 });
    down(100);
    expect(target.dispatchEvent).not.toHaveBeenCalled();

    // WebKit after a native drag: pointermove with the button, then mousedown – one synthetic pointerdown.
    fire('pointermove', { pointerType: 'mouse', pointerId: 1, timeStamp: 2000, clientX: 10, clientY: 20 });
    const e = down(2000);
    expect(got).toHaveLength(1);
    expect(got[0].type).toBe('pointerdown');
    expect(got[0].init).toMatchObject({ pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, clientX: 10, clientY: 20, bubbles: true, cancelable: true });
    expect(e.preventDefault).not.toHaveBeenCalled();

    // A handler cancels it (e.g. the widgets): the mousedown is cancelled too – no text selection.
    cancel = true;
    const c = down(4000);
    expect(got).toHaveLength(2);
    expect(c.preventDefault).toHaveBeenCalled();

    // Untrusted, other buttons, or a second button while one is held: nothing.
    down(6000, { isTrusted: false });
    down(6100, { button: 2, buttons: 2 });
    down(6200, { button: 0, buttons: 3 });
    expect(got).toHaveLength(2);
  });
});
