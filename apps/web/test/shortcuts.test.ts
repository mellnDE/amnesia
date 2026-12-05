import { describe, expect, it } from 'vitest';
import { ariaShortcut, formatShortcut } from '../src/lib/util';

describe('platform shortcuts', () => {
  it('uses macOS symbols in the standard order without plus signs', () => {
    expect(formatShortcut('Mod+F', true)).toBe('⌘F');
    expect(formatShortcut('Mod+Shift+F', true)).toBe('⇧⌘F');
    expect(formatShortcut('Shift+Mod+Z', true)).toBe('⇧⌘Z');
    expect(formatShortcut('Alt+Ctrl+Mod+K', true)).toBe('⌃⌥⌘K');
    expect(formatShortcut('Mod+Enter', true)).toBe('⌘↩');
  });

  it('uses Strg/Umschalt names on Windows and Linux', () => {
    expect(formatShortcut('Mod+F', false)).toBe('Strg+F');
    expect(formatShortcut('Mod+Shift+F', false)).toBe('Strg+Umschalt+F');
    expect(formatShortcut('Alt+z', false)).toBe('Alt+Z');
    expect(formatShortcut('Mod+Enter', false)).toBe('Strg+Enter');
  });

  it('builds aria-keyshortcuts values', () => {
    expect(ariaShortcut('Mod+F', true)).toBe('Meta+F');
    expect(ariaShortcut('Mod+Shift+F', false)).toBe('Control+Shift+F');
  });
});
