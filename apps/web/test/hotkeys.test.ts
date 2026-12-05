import { describe, expect, it } from 'vitest';
import { effectiveHotkey, eventToSpec, matchesSpec, normalizeSpec, setKeyboardLayout } from '../src/lib/hotkeys';

const ev = (init: Partial<KeyboardEvent>) => ({ key: 'a', code: 'KeyA', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...init }) as KeyboardEvent;

describe('hotkeys', () => {
  it('turns key events into specs per platform', () => {
    expect(eventToSpec(ev({ metaKey: true, shiftKey: true, key: 'K', code: 'KeyK' }), true)).toBe('Mod+Shift+K');
    expect(eventToSpec(ev({ ctrlKey: true, key: 'k', code: 'KeyK' }), false)).toBe('Mod+K');
    expect(eventToSpec(ev({ altKey: true, metaKey: true, key: '∂', code: 'KeyD' }), true)).toBe('Mod+Alt+D');
    expect(eventToSpec(ev({ key: 'k', code: 'KeyK' }), false)).toBeNull();
    expect(eventToSpec(ev({ key: 'Shift', code: 'ShiftLeft', shiftKey: true }), false)).toBeNull();
    expect(eventToSpec(ev({ key: 'F5', code: 'F5' }), false)).toBe('F5');
  });
  it('matches regardless of modifier order and letter case', () => {
    expect(normalizeSpec('Shift+Mod+k')).toBe('Mod+Shift+K');
    expect(matchesSpec(ev({ ctrlKey: true, shiftKey: true, key: 'F', code: 'KeyF' }), 'Mod+Shift+F', false)).toBe(true);
    expect(matchesSpec(ev({ ctrlKey: true, key: 'f', code: 'KeyF' }), 'Mod+Shift+F', false)).toBe(false);
  });
  it('takes a key alone for the vault graph, the space bar as Space', () => {
    expect(eventToSpec(ev({ key: ' ', code: 'Space' }), false)).toBeNull();
    expect(eventToSpec(ev({ key: ' ', code: 'Space' }), false, true)).toBe('Space');
    expect(eventToSpec(ev({ key: 'p', code: 'KeyP' }), true, true)).toBe('P');
    expect(eventToSpec(ev({ key: ' ', code: 'Space', shiftKey: true }), false, true)).toBe('Shift+Space');
    expect(matchesSpec(ev({ key: ' ', code: 'Space' }), 'Space', false, true)).toBe(true);
    expect(matchesSpec(ev({ key: ' ', code: 'Space', ctrlKey: true }), 'Space', false, true)).toBe(false);
  });
  it('takes the letter of the layout, not the QWERTY position (QWERTZ: Y and Z swapped)', () => {
    // German keyboard: the key labelled Z sits where QWERTY has Y.
    expect(eventToSpec(ev({ metaKey: true, key: 'z', code: 'KeyY' }), true)).toBe('Mod+Z');
    expect(eventToSpec(ev({ ctrlKey: true, key: 'y', code: 'KeyZ' }), false)).toBe('Mod+Y');
    expect(eventToSpec(ev({ ctrlKey: true, shiftKey: true, key: 'Z', code: 'KeyY' }), false)).toBe('Mod+Shift+Z');
    expect(matchesSpec(ev({ metaKey: true, key: 'z', code: 'KeyY' }), 'Mod+Z', true)).toBe(true);
    expect(matchesSpec(ev({ metaKey: true, key: 'z', code: 'KeyY' }), 'Mod+Y', true)).toBe(false);
    // Shift on a digit (German: Shift+1 = "!") still names the digit.
    expect(eventToSpec(ev({ ctrlKey: true, shiftKey: true, key: '!', code: 'Digit1' }), false)).toBe('Mod+Shift+1');
  });
  it('maps Alt special characters through the keyboard layout', () => {
    // macOS Option+Z on QWERTZ gives "Ω" with code KeyY.
    expect(eventToSpec(ev({ metaKey: true, altKey: true, key: 'Ω', code: 'KeyY' }), true)).toBe('Mod+Alt+Y');
    setKeyboardLayout(new Map([['KeyY', 'z'], ['KeyZ', 'y']]));
    try {
      expect(eventToSpec(ev({ metaKey: true, altKey: true, key: 'Ω', code: 'KeyY' }), true)).toBe('Mod+Alt+Z');
      expect(eventToSpec(ev({ metaKey: true, altKey: true, key: '¥', code: 'KeyZ' }), true)).toBe('Mod+Alt+Y');
    } finally {
      setKeyboardLayout(null);
    }
  });
  it('uses overrides before defaults', () => {
    expect(effectiveHotkey('a', 'Mod+N', {})).toBe('Mod+N');
    expect(effectiveHotkey('a', 'Mod+N', { a: 'Mod+J' })).toBe('Mod+J');
    expect(effectiveHotkey('a', 'Mod+N', { a: null })).toBeNull();
  });
});
