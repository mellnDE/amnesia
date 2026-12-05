import { describe, expect, it } from 'vitest';
import { logoColors, logoDataUrl, logoSvg } from '../src/lib/logo';

describe('logo', () => {
  it('keeps the original colours without accent', () => {
    expect(logoColors('')).toEqual({ light: '#a78bfa', dark: '#6d28d9' });
    expect(logoColors('nonsense')).toEqual({ light: '#a78bfa', dark: '#6d28d9' });
  });

  it('derives a lighter and a darker stop from the accent', () => {
    const c = logoColors('#2563eb');
    expect(c.light).toMatch(/^#[0-9a-f]{6}$/);
    expect(parseInt(c.light.slice(1), 16)).toBeGreaterThan(0x2563eb);
    expect(parseInt(c.dark.slice(1, 3), 16)).toBeLessThan(0x25);
    expect(logoSvg('#2563eb')).toContain(c.dark);
  });

  it('builds a data URL usable as favicon', () => {
    expect(logoDataUrl('#16a34a')).toMatch(/^data:image\/svg\+xml,%3Csvg/);
  });
});

describe('logo colour per theme family (2.35 P1a: favicon was violet in Honig/Laub)', () => {
  it('gives every non-Space family its own accent in light and dark', async () => {
    const { themeAccent, accentFamily } = await import('../src/lib/settings');
    expect(themeAccent('space', true)).toBe('');
    expect(themeAccent('honey', true)).toBe('#FCC419');
    expect(themeAccent('honey', false)).toBe('#FCC419');
    expect(themeAccent('leaf', true)).toBe('#2F9E44');
    expect(themeAccent('leaf', false)).toBe('#4ADE80');
    expect(themeAccent('classic', true)).toBe('#4F46E5');
    expect(themeAccent('classic', false)).toBe('#818CF8');
    expect(logoDataUrl(themeAccent('leaf', false))).toMatch(/^data:image\/svg\+xml,/);
    expect(accentFamily({ appTheme: 'custom', customTheme: { base: 'leaf' } as never })).toBe('leaf');
    expect(accentFamily({ appTheme: 'custom', customTheme: null })).toBe('space');
    expect(accentFamily({ appTheme: 'honey', customTheme: null })).toBe('honey');
  });
});
