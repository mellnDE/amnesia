import { afterEach, describe, expect, it, vi } from 'vitest';
import { longPress } from '../src/components/ui';

const touch = (x = 10, y = 10) => ({ touches: [{ clientX: x, clientY: y }], preventDefault: vi.fn() }) as unknown as React.TouchEvent & { preventDefault: ReturnType<typeof vi.fn> };

describe('Q-204: lifting the finger after a long press does not click', () => {
  afterEach(() => vi.useRealTimers());

  it('the menu opens after the delay and the touchend is prevented (no emulated mousedown/click)', () => {
    vi.useFakeTimers();
    const opened = vi.fn();
    const h = longPress(opened, 500);
    h.onTouchStart(touch());
    vi.advanceTimersByTime(600);
    expect(opened).toHaveBeenCalledWith({ clientX: 10, clientY: 10 });
    const end = touch();
    h.onTouchEnd(end);
    expect(end.preventDefault).toHaveBeenCalled();
  });

  it('a short tap stays a tap: no menu, the click goes through', () => {
    vi.useFakeTimers();
    const opened = vi.fn();
    const h = longPress(opened, 500);
    h.onTouchStart(touch());
    vi.advanceTimersByTime(200);
    const end = touch();
    h.onTouchEnd(end);
    vi.advanceTimersByTime(600);
    expect(opened).not.toHaveBeenCalled();
    expect(end.preventDefault).not.toHaveBeenCalled();
    // The next tap after a long press is a tap again.
    h.onTouchStart(touch());
    vi.advanceTimersByTime(600);
    h.onTouchEnd(touch());
    h.onTouchStart(touch());
    const tap = touch();
    h.onTouchEnd(tap);
    expect(tap.preventDefault).not.toHaveBeenCalled();
  });
});
