/// <reference types="node" />
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { Bold, Sparkles } from 'lucide-react';
import { accentStrong, contrastRatio, readableOn, textOn, ON_ACCENT_DARK, ON_ACCENT_LIGHT, TEXT_SURFACE } from '../src/lib/color-contrast';
import { stepIndex, trapTarget } from '../src/lib/a11y';
import { iconNode, lucideSvg } from '../src/lib/lucide-dom';
import { isOutside } from '../src/lib/use-popover';

const CSS = fs.readFileSync(path.resolve(new URL('.', import.meta.url).pathname, '../src/styles.css'), 'utf8');

/** Declarations of the first rule with exactly this selector (after `from`), normalised and in order. */
function block(selector: string, from = 0): string[] {
  const at = CSS.indexOf(`${selector} {`, from);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  const open = CSS.indexOf('{', at);
  const body = CSS.slice(open + 1, CSS.indexOf('}', open));
  return body
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split(';')
    .map((d) => d.trim().replace(/\s+/g, ' '))
    .filter(Boolean);
}

function tokens(decls: string[]): Record<string, string> {
  return Object.fromEntries(decls.filter((d) => d.startsWith('--')).map((d) => [d.slice(0, d.indexOf(':')).trim(), d.slice(d.indexOf(':') + 1).trim()]));
}

const dark = tokens(block(':root'));
const lightExplicit = block(":root[data-theme='light']");
const lightSystem = block(":root:not([data-theme='dark'])", CSS.indexOf('@media (prefers-color-scheme: light)'));
const light = { ...dark, ...tokens(lightExplicit) };

describe('theme tokens (2.18.1, U-3/U-9)', () => {
  it('keeps the two light blocks identical (chosen theme and system preference)', () => {
    expect(lightSystem).toEqual(lightExplicit);
  });

  it('has readable faint and muted text in both themes (≥ 4.5:1 on every surface)', () => {
    for (const [name, th] of [['dark', dark], ['light', light]] as const)
      for (const fg of ['--text-faint', '--text-muted', '--text'])
        for (const bg of ['--bg', '--bg-secondary', '--bg-elevated']) {
          const ratio = contrastRatio(th[fg], th[bg]);
          expect(ratio, `${name} ${fg} on ${bg}: ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(4.5);
        }
  });

  it('uses the approved faint colours', () => {
    expect(dark['--text-faint']).toBe('#8e8e99');
    expect(light['--text-faint']).toBe('#6e6e7a');
  });

  it('reads the default accent as text and white on filled danger buttons', () => {
    expect(contrastRatio(dark['--accent'], dark['--bg-elevated'])).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(light['--accent'], light['--bg-secondary'])).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio('#ffffff', dark['--danger-solid'])).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio('#ffffff', light['--accent-strong'])).toBeGreaterThanOrEqual(4.5);
  });

  it('matches the surfaces used for the custom accent text', () => {
    expect(TEXT_SURFACE.dark).toBe(dark['--bg-elevated']);
    expect(TEXT_SURFACE.light).toBe(light['--bg-secondary']);
  });

  it('defines every variable used without a fallback', () => {
    const defined = new Set([...CSS.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]));
    const missing = [...CSS.matchAll(/var\((--[\w-]+)\s*\)/g)].map((m) => m[1]).filter((v) => !defined.has(v));
    expect([...new Set(missing)]).toEqual([]);
    expect(CSS).not.toMatch(/--on-accent|--font-interface|--bg-input|--shadow-sm|--text-on-accent/);
  });

  it('keeps contrast and semantic z-index layers consistent (2.32 hardening)', () => {
    expect(block('.tb-count')).toEqual(expect.arrayContaining(['background: var(--accent-strong)', 'color: var(--accent-contrast)']));
    expect(block('.bases-new-item-popover')).toContain('z-index: var(--z-floating)');
    expect(block('.live-overlay')).toContain('z-index: var(--z-live)');
    expect(block('.ai-hc-pop')).toContain('z-index: var(--z-preview)');
    expect(Number(dark['--z-floating'])).toBeLessThan(Number(dark['--z-context']));
    expect(Number(dark['--z-live'])).toBeLessThan(Number(dark['--z-context']));
    expect(Number(dark['--z-preview'])).toBeLessThan(Number(dark['--z-context']));
    expect(Number(dark['--z-context'])).toBeLessThan(Number(dark['--z-toast']));
  });

  it('dims everything behind dialogs and drawers with one scrim', () => {
    expect(CSS).toMatch(/--scrim:/);
    expect(CSS.match(/inset: 0;[^}]*background: rgba\(0, 0, 0/g) ?? []).toEqual([]);
  });

  it('gives .hint and .setting-desc one help-text look', () => {
    expect(block('.hint, .setting-desc')).toEqual(['font-size: 12.5px', 'line-height: 1.45', 'color: var(--text-faint)']);
  });
});

describe('custom accent (U-3)', () => {
  it('mixes the strong accent like the CSS (82 % accent, rest black)', () => {
    expect(accentStrong('#ffffff')).toBe('#d1d1d1');
    expect(accentStrong('#000000')).toBe('#000000');
  });

  it('chooses light or dark text on the filled accent by contrast', () => {
    expect(textOn(accentStrong('#5b21b6'))).toBe(ON_ACCENT_LIGHT);
    expect(textOn(accentStrong('#fde047'))).toBe(ON_ACCENT_DARK);
    expect(textOn(accentStrong('#a3e635'))).toBe(ON_ACCENT_DARK);
    for (const accent of ['#5b21b6', '#fde047', '#a3e635', '#0ea5e9', '#ef4444', '#7c3aed']) {
      const bg = accentStrong(accent);
      expect(contrastRatio(textOn(bg), bg), accent).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('lightens a dark accent for text in dark mode and darkens a bright one in light mode', () => {
    const blue = readableOn('#1e3a8a', TEXT_SURFACE.dark);
    expect(blue).not.toBe('#1e3a8a');
    expect(contrastRatio(blue, TEXT_SURFACE.dark)).toBeGreaterThanOrEqual(4.5);
    const yellow = readableOn('#fde047', TEXT_SURFACE.light);
    expect(contrastRatio(yellow, TEXT_SURFACE.light)).toBeGreaterThanOrEqual(4.5);
    // Readable colours stay as they are.
    expect(readableOn('#a78bfa', TEXT_SURFACE.dark)).toBe('#a78bfa');
    expect(readableOn('#7c3aed', TEXT_SURFACE.light)).toBe('#7c3aed');
  });

  it('computes WCAG ratios', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#fff', '#fff')).toBeCloseTo(1, 5);
    expect(contrastRatio('red', '#fff')).toBe(1);
  });
});

describe('keyboard helpers (U-6)', () => {
  it('moves a roving focus with arrows, Home and End (wrapping)', () => {
    expect(stepIndex(0, 'ArrowDown', 3)).toBe(1);
    expect(stepIndex(2, 'ArrowDown', 3)).toBe(0);
    expect(stepIndex(0, 'ArrowUp', 3)).toBe(2);
    expect(stepIndex(-1, 'ArrowDown', 3)).toBe(0);
    expect(stepIndex(-1, 'ArrowUp', 3)).toBe(2);
    expect(stepIndex(1, 'Home', 3)).toBe(0);
    expect(stepIndex(1, 'End', 3)).toBe(2);
    expect(stepIndex(1, 'Enter', 3)).toBeNull();
    expect(stepIndex(0, 'ArrowDown', 0)).toBeNull();
  });

  it('limits the arrows to the axis of the widget', () => {
    expect(stepIndex(0, 'ArrowRight', 3, 'vertical')).toBeNull();
    expect(stepIndex(0, 'ArrowDown', 3, 'horizontal')).toBeNull();
    expect(stepIndex(0, 'ArrowRight', 3, 'horizontal')).toBe(1);
    expect(stepIndex(0, 'ArrowLeft', 3)).toBe(2);
  });

  it('wraps Tab inside a dialog', () => {
    expect(trapTarget(2, 3, false)).toBe(0);
    expect(trapTarget(0, 3, true)).toBe(2);
    expect(trapTarget(1, 3, false)).toBeNull();
    expect(trapTarget(1, 3, true)).toBeNull();
    // Focus outside (or on the frame) enters at the start or the end.
    expect(trapTarget(-1, 3, false)).toBe(0);
    expect(trapTarget(-1, 3, true)).toBe(2);
    expect(trapTarget(-1, 0, false)).toBeNull();
  });
});

describe('popover (U-5)', () => {
  const el = (inside: boolean, ignored = false) => ({ closest: (sel: string) => (ignored && sel ? {} : null), inside }) as unknown as Element;
  const box = { contains: (n: { inside: boolean }) => n.inside } as unknown as Element;
  it('closes only for presses outside the popover and outside ignored elements', () => {
    expect(isOutside(el(false), box)).toBe(true);
    expect(isOutside(el(true), box)).toBe(false);
    expect(isOutside(el(false, true), box, '.context-menu')).toBe(false);
    expect(isOutside(el(false, true), box)).toBe(true);
    expect(isOutside(null, box)).toBe(false);
    expect(isOutside(el(false), null)).toBe(false);
  });
});

describe('lucide icons for plain DOM (U-9)', () => {
  it('builds the SVG of a lucide-react icon', () => {
    expect(iconNode(Bold).length).toBeGreaterThan(0);
    const svg = lucideSvg(Bold, { size: 15, strokeWidth: 2.4 });
    expect(svg).toContain('width="15"');
    expect(svg).toContain('stroke-width="2.4"');
    expect(svg).toContain('<path d="M6 12h9a4 4 0 0 1 0 8H7a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h7a4 4 0 0 1 0 8"/>');
    expect(svg).not.toContain('key=');
    expect(lucideSvg(Sparkles)).toMatch(/<path d="M11\.017 2\.814|<path d="M9\.937 15\.5/);
  });
});

describe('review fixes (U-5/U-6)', () => {
  /** Minimal stand-ins for DOM elements (the unit tests run without a DOM). */
  const fake = (attrs: Record<string, string> = {}, opts: { hidden?: boolean; visible?: boolean; inert?: boolean } = {}) =>
    ({
      hidden: !!opts.hidden,
      getAttribute: (k: string) => attrs[k] ?? null,
      getClientRects: () => (opts.visible === false ? [] : [{}]),
      closest: (sel: string) => (sel === '[inert]' && opts.inert ? {} : null),
    }) as unknown as HTMLElement;

  it('leaves elements with a negative tabindex out of the dialog Tab order', async () => {
    const { focusables } = await import('../src/lib/a11y');
    const a = fake();
    const roving = fake({ tabindex: '-1' });
    const b = fake({ tabindex: '0' });
    const hidden = fake({}, { hidden: true });
    const invisible = fake({}, { visible: false });
    const inert = fake({}, { inert: true });
    const root = { querySelectorAll: () => [a, roving, b, hidden, invisible, inert] } as unknown as HTMLElement;
    expect(focusables(root)).toEqual([a, b]);
  });

  it('keeps toasts that arrive while the notices are held', async () => {
    const { withNewToasts } = await import('../src/components/ui');
    const held = [{ id: 1 }, { id: 2 }];
    expect(withNewToasts(held, [{ id: 2 }])).toBe(held);
    expect(withNewToasts(held, [{ id: 2 }, { id: 3 }]).map((x) => x.id)).toEqual([1, 2, 3]);
  });
});

describe('theme families (Honey, Leaf, Classic) keep AA contrast', () => {
  const vars = (selector: string) => {
    const at = CSS.indexOf(selector);
    expect(at, selector).toBeGreaterThanOrEqual(0);
    const body = CSS.slice(CSS.indexOf('{', at) + 1, CSS.indexOf('}', at));
    // `--accent-text: var(--accent-text-dark, #hex)` (2.34): the theme's own colour is the fallback.
    return Object.fromEntries([...body.matchAll(/(--[\w-]+):\s*(?:var\(--[\w-]+,\s*)?(#[0-9a-f]{6})/gi)].map((m) => [m[1], m[2]]));
  };
  for (const theme of ['honey', 'leaf', 'classic'])
    for (const scheme of ['dark', 'light'])
      it(`${theme} ${scheme}`, () => {
        const v = vars(`:root[data-app-theme='${theme}'][data-color-scheme='${scheme}']`);
        for (const surface of ['--bg', '--bg-elevated', '--bg-secondary']) {
          expect(contrastRatio(v['--text'], v[surface]), `${theme} ${scheme} text on ${surface}`).toBeGreaterThanOrEqual(4.5);
          expect(contrastRatio(v['--text-muted'], v[surface]), `${theme} ${scheme} muted on ${surface}`).toBeGreaterThanOrEqual(4.5);
          expect(contrastRatio(v['--text-faint'], v[surface]), `${theme} ${scheme} faint on ${surface}`).toBeGreaterThanOrEqual(4.5);
          expect(contrastRatio(v['--accent-text'], v[surface]), `${theme} ${scheme} accent text on ${surface}`).toBeGreaterThanOrEqual(4.5);
        }
        // Filled buttons, badges and the send button: --accent-contrast on --accent-strong.
        expect(contrastRatio(v['--accent-contrast'], v['--accent-strong']), `${theme} ${scheme} on accent`).toBeGreaterThanOrEqual(4.5);
        // R5-R21: without an own value the theme inherits `var(--highlight-text)` of the base scheme – resolve that
        // chain instead of skipping the check.
        if (!v['--find-current-text']) {
          const base = scheme === 'dark' ? vars(':root {') : vars(":root[data-theme='light'] {");
          v['--find-current-text'] = v['--highlight-text'] ?? base['--highlight-text'];
        }
        expect(v['--find-current-text'], `${theme} ${scheme} find-current resolved`).toMatch(/^#/);
        expect(v['--accent'], `${theme} ${scheme} accent`).toMatch(/^#/);
        {
          // Search current-find text on 60% accent mix over bg stays >= 4.5:1.
          const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
          const [ar, ag, ab] = hex(v['--accent']);
          const [br, bg, bb] = hex(v['--bg']);
          const mix = `#${[0, 1, 2].map((i) => Math.round([ar, ag, ab][i] * 0.6 + [br, bg, bb][i] * 0.4).toString(16).padStart(2, '0')).join('')}`;
          expect(contrastRatio(v['--find-current-text'], mix), `${theme} ${scheme} find-current`).toBeGreaterThanOrEqual(4.5);
        }
      });
});

describe('an own accent tints Honey and Leaf through and through (2.34) and keeps AA contrast', () => {
  const block = (scheme: 'dark' | 'light') => {
    const at = CSS.indexOf(`:root[data-accent='custom']:is([data-app-theme='honey'], [data-app-theme='leaf'])[data-color-scheme='${scheme}']`);
    expect(at, scheme).toBeGreaterThanOrEqual(0);
    return CSS.slice(CSS.indexOf('{', at) + 1, CSS.indexOf('}', at));
  };
  const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const toHex = (c: number[]) => `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
  /** `color-mix(in srgb, var(--accent) N%, #base)` or a plain #hex, resolved for one accent. */
  const resolve = (body: string, name: string, accent: string) => {
    const m = body.match(new RegExp(`${name}:\\s*([^;]+);`));
    expect(m, name).not.toBeNull();
    const v = m![1].trim();
    if (v.startsWith('#')) return v;
    const mix = v.match(/color-mix\(in srgb, var\(--accent\) (\d+)%, (#[0-9a-f]{6})\)/i);
    expect(mix, `${name}: ${v}`).not.toBeNull();
    const t = Number(mix![1]) / 100;
    const [a, b] = [hex(accent), hex(mix![2])];
    return toHex(a.map((x, i) => x * t + b[i] * (1 - t)));
  };
  for (const scheme of ['dark', 'light'] as const)
    for (const accent of ['#e11d48', '#2563eb', '#7c3aed', '#ffff00', '#f97316', '#00ffff'])
      it(`${scheme} with ${accent}`, () => {
        const body = block(scheme);
        for (const surface of ['--bg', '--bg-elevated', '--bg-secondary'])
          for (const text of ['--text', '--text-muted', '--text-faint'])
            expect(contrastRatio(resolve(body, text, accent), resolve(body, surface, accent)), `${text} on ${surface}`).toBeGreaterThanOrEqual(4.5);
      });
});
