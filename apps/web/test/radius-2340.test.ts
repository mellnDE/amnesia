import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { radiusVars } from '../src/lib/settings';

/** 2.34 (Runde 4/5): the corner radius setting reaches every frame – no fixed radius of 4 px or more in style sheet or editor. */
const CSS = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
const EDITOR = readFileSync(new URL('../../../packages/editor/src/index.ts', import.meta.url), 'utf8');

describe('corner radius follows the setting', () => {
  it('fixed radii ≥ 4 px are written as calc(Npx * var(--rs)); pills and hairline radii stay', () => {
    const fixed: string[] = [];
    for (const m of CSS.matchAll(/(?:border(?:-[a-z]+)*-radius|--cm-r-[a-z]+)\s*:\s*([^;{}]+)/g)) {
      // Drop the scaled parts, then look for a bare px value of 4 or more (pills: 99px and up).
      const rest = m[1].replace(/min\(calc\([^)]*var\(--rs\)\),\s*28px\)/g, '').replace(/calc\([^)]*var\(--rs\)\)/g, '');
      for (const px of rest.matchAll(/(?<![\w.-])(\d+(?:\.\d+)?)px/g)) if (+px[1] >= 4 && +px[1] < 99) fixed.push(m[0].trim());
    }
    expect(fixed).toEqual([]);
  });

  it('editor code blocks and callouts scale with --rs', () => {
    const fixed: string[] = [];
    for (const m of EDITOR.matchAll(/border(?:Top|Bottom)?(?:Left|Right)?Radius\s*:\s*'([^']+)'/g)) {
      const rest = m[1].replace(/calc\([^)]*var\(--rs[^)]*\)\)/g, '');
      for (const px of rest.matchAll(/(?<![\w.-])(\d+(?:\.\d+)?)px/g)) if (+px[1] >= 4 && +px[1] < 99) fixed.push(m[0]);
    }
    expect(fixed).toEqual([]);
  });

  it('caps large radii at 28 px and scales down to 0 px cleanly', () => {
    expect(radiusVars(0)['--radius']).toBe('0px');
    expect(radiusVars(0)['--rs']).toBe('0');
    expect(radiusVars(8)['--rs']).toBe('1');
    expect(radiusVars(24)['--radius-lg']).toBe('28px');
    expect(radiusVars(24)['--radius-xl']).toBe('28px');
  });

  it('the factor has a default of 1', () => {
    expect(CSS).toMatch(/:root \{[^}]*--rs: 1;/);
  });
});
