import { describe, expect, it } from 'vitest';
import { ALL_ICONS, ICON_ALIASES, isIconComponent } from '../src/components/all-icons';

describe('icon set of the picker', () => {
  it('contains only renderable icons and no deprecated aliases', () => {
    expect(ALL_ICONS.size).toBeGreaterThan(1500);
    for (const [name, icon] of ALL_ICONS) expect(isIconComponent(icon), name).toBe(true);
    expect(ALL_ICONS.has('circle-x')).toBe(true);
    expect(ALL_ICONS.has('x-circle')).toBe(false);
    expect(ALL_ICONS.has('rocket')).toBe(true);
    expect(ALL_ICONS.has('gamepad-2')).toBe(true);
  });

  it('keeps aliases resolvable for icons saved under an old name', () => {
    for (const [name, icon] of ICON_ALIASES) {
      expect(isIconComponent(icon), name).toBe(true);
      expect(ALL_ICONS.has(name)).toBe(false);
    }
  });
});
