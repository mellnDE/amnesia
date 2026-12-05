import { describe, expect, it } from 'vitest';
import { pickAccent } from '../src/lib/settings';

describe('accent before the settings are loaded', () => {
  it('keeps the own colour, also the theme default, once the account is known', () => {
    expect(pickAccent('#ff0000', false, '#00ff00')).toBe('#ff0000');
    // Own colour "Standard" (''): no flash of the server colour on reload.
    expect(pickAccent('', true, '#00ff00')).toBe('');
  });
  it('shows the server colour to new visitors', () => {
    expect(pickAccent('', false, '#00ff00')).toBe('#00ff00');
  });
});
