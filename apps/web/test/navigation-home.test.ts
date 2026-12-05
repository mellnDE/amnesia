import { describe, expect, it } from 'vitest';
import { contrastRatio, resolveUserSettings } from '@vault/shared';
import { parseRoute, routeHref } from '../src/lib/router';

describe('2.33 Navigation, Custom Spaces & Multi-Theme Contrast', () => {
  it('parses and formats custom space & settings routes cleanly', () => {
    expect(parseRoute('#/space/studium')).toEqual({ name: 'home', spaceId: 'studium' });
    expect(routeHref({ name: 'home', spaceId: 'studium' })).toBe('#/space/studium');
    expect(routeHref({ name: 'home', spaceId: 'default' })).toBe('#/');
    expect(parseRoute('#/einstellungen/transfer')).toEqual({ name: 'settings', section: 'transfer' });
    expect(routeHref({ name: 'settings', section: 'appearance' })).toBe('#/einstellungen/appearance');
  });

  it('migrates legacy overview.startPage and home.widgets into navigation & default space', () => {
    const s = resolveUserSettings({
      overview: { startPage: 'lastVault' },
      home: {
        widgets: [{ id: 'w1', type: 'clock', enabled: true, size: 'small', config: {} }],
      },
    });
    expect(s.navigation.startTarget).toEqual({ kind: 'lastVault' });
    expect(s.navigation.homeTarget).toEqual({ kind: 'home' });
    expect(s.home.spaces).toHaveLength(1);
    expect(s.home.spaces[0].id).toBe('default');
    expect(s.home.spaces[0].widgets).toHaveLength(1);
    expect(s.home.spaces[0].widgets[0].id).toBe('w1');
  });

  it('guarantees WCAG AA (>= 4.5:1) contrast across built-in Nature and Classic palettes (Dark & Light)', () => {
    const palettes = [
      { name: 'nature-dark', bg: '#131915', elevated: '#1b241d', text: '#e5efe6', muted: '#9eb0a1', accentStrong: '#15803d', accentContrast: '#ffffff' },
      { name: 'nature-light', bg: '#faf7f0', elevated: '#ffffff', text: '#1e2820', muted: '#4b5c4f', accentStrong: '#1b4332', accentContrast: '#ffffff' },
      { name: 'classic-dark', bg: '#19191b', elevated: '#212124', text: '#e8e8ed', muted: '#9c9ca6', accentStrong: '#4f46e5', accentContrast: '#ffffff' },
      { name: 'classic-light', bg: '#ffffff', elevated: '#ffffff', text: '#18181b', muted: '#52525b', accentStrong: '#4338ca', accentContrast: '#ffffff' },
    ];
    for (const p of palettes) {
      expect(contrastRatio(p.text, p.bg), `${p.name} text/bg`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(p.text, p.elevated), `${p.name} text/elevated`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(p.muted, p.bg), `${p.name} muted/bg`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(p.accentContrast, p.accentStrong), `${p.name} accent btn`).toBeGreaterThanOrEqual(4.5);
    }
  });
});
