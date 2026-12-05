import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { APP_THEMES, BASE_THEMES, GRAPH_ADAPTERS, baseThemeOf, isBaseTheme, resolveUserSettings, serverSettingsSchema, USER_SETTINGS_DEFAULTS } from '@vault/shared';
import { bubbleRadius, buildLayout, themeGraphModeFor } from '../src/components/NatureGraphCanvas';
import { themeAccent } from '../src/lib/settings';
import { themeGraphHint, themeName, themeOptions } from '../src/lib/themes';
import { aiAnim, drawPillIcon, drawSliderFigure, drawStatusFigure, drawTool } from '../src/screens/ai/theme-figures';

const CSS = fs.readFileSync(path.resolve(new URL('.', import.meta.url).pathname, '../src/styles.css'), 'utf8');

function recorder() {
  const calls: string[] = [];
  const grad = { addColorStop: () => {} };
  const ctx = new Proxy({} as Record<string, unknown>, {
    get(target, key: string) {
      if (key in target) return target[key];
      return (..._args: unknown[]) => {
        calls.push(key);
        if (key === 'createLinearGradient' || key === 'createRadialGradient') return grad;
        return undefined;
      };
    },
    set(target, key, value) {
      if (typeof key === 'string') target[key] = value;
      return true;
    },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

/** 2.35 P4: theme families from one list, and the new Frutiger Aero theme. */
describe('theme families from one source (BASE_THEMES)', () => {
  it('APP_THEMES are the base families plus custom; aero is one of them and has a graph adapter', () => {
    expect([...APP_THEMES]).toEqual([...BASE_THEMES, 'custom']);
    expect(BASE_THEMES).toContain('aero');
    expect(GRAPH_ADAPTERS).toContain('aero');
  });

  it('every family has a name, picker entry, CSS token blocks (dark and light) and, besides Space, an accent', () => {
    expect(themeOptions().map((o) => o.value)).toEqual([...BASE_THEMES]);
    for (const th of BASE_THEMES) {
      expect(themeName(th)).toBeTruthy();
      if (th === 'space') continue;
      expect(CSS).toContain(`:root[data-app-theme='${th}'][data-color-scheme='dark'],`);
      expect(CSS).toContain(`:root[data-app-theme='${th}'][data-color-scheme='light'],`);
      expect(themeAccent(th, true)).toMatch(/^#[0-9A-F]{6}$/);
      expect(themeAccent(th, false)).toMatch(/^#[0-9A-F]{6}$/);
      expect(themeGraphHint(th)).toBeTruthy();
    }
  });

  it('baseThemeOf: custom → base, legacy nature → honey, unknown → space', () => {
    expect(baseThemeOf('aero')).toBe('aero');
    expect(baseThemeOf('custom', 'aero')).toBe('aero');
    expect(baseThemeOf('custom', undefined)).toBe('space');
    expect(baseThemeOf('nature')).toBe('honey');
    expect(baseThemeOf('bogus')).toBe('space');
    expect(isBaseTheme('aero')).toBe(true);
    expect(isBaseTheme('custom')).toBe(false);
  });

  it('server default theme and a space theme accept aero; the Aero glass defaults to soft', () => {
    expect(serverSettingsSchema.parse({ defaultAppTheme: 'aero' }).defaultAppTheme).toBe('aero');
    expect(serverSettingsSchema.parse({ defaultAppTheme: 'nature' }).defaultAppTheme).toBe('honey');
    expect(USER_SETTINGS_DEFAULTS.appearance.aeroGlass).toBe('soft');
    const s = resolveUserSettings({ appearance: { appTheme: 'aero', aeroGlass: 'strong' }, home: { spaces: [{ id: 'a', name: 'A', icon: 'home', accent: '', theme: 'aero', layout: {}, rotation: { all: false, interval: 12 }, widgets: [] }] } });
    expect(s.appearance.appTheme).toBe('aero');
    expect(s.appearance.aeroGlass).toBe('strong');
    expect(resolveUserSettings({ appearance: { aeroGlass: 'wild' } }).appearance.aeroGlass).toBe('soft');
  });
});

describe('Aero CSS (Sonnet P4-01/P4-02)', () => {
  const aero = CSS.slice(CSS.indexOf('2.35 — Frutiger Aero'));
  it('"Kräftig" beats the token blocks on <html> (important), light and dark; perf wins last', () => {
    expect(aero).toMatch(/:root\[data-aero-glass='strong'\] \{ --aero-glass: 38% !important; --aero-blur: 22px !important; \}/);
    expect(aero).toMatch(/:root\[data-aero-glass='strong'\]\[data-color-scheme='dark'\] \{ --aero-glass: 30% !important; \}/);
    expect(aero.indexOf(":root[data-perf='1'][data-app-theme='aero'] { --aero-glass")).toBeGreaterThan(aero.indexOf(":root[data-aero-glass='strong'][data-color-scheme='dark']"));
  });
  it('component rules are scoped from an Aero element down to the next element with another theme', () => {
    expect(aero).toContain("@scope ([data-app-theme='aero']) to ([data-app-theme]:not([data-app-theme='aero'])) {");
    // No component rule hangs on the root alone (it would reach into a space with another theme).
    expect(aero).not.toMatch(/:root\[data-app-theme='aero'\] :is\(\.vault-card/);
    expect(aero).not.toMatch(/:root\[data-app-theme='aero'\] \.btn/);
  });
  it('the preview values: light glass 55 %, dark glass base #14466e at 42 %, sky down to the meadow', () => {
    expect(aero).toContain('--aero-glass: 55%;');
    expect(aero).toContain('--aero-glass-base: #14466e;');
    expect(aero).toContain('--aero-glass: 42%;');
    expect(aero).toContain('#bfe7a8 100%');
  });
});

describe('Aero graph: bubbles', () => {
  it('aero and a custom theme with the aero adapter show bubbles', () => {
    expect(themeGraphModeFor('aero')).toBe('bubbles');
    expect(themeGraphModeFor('custom', 'aero')).toBe('bubbles');
    expect(themeGraphModeFor('space')).toBeNull();
  });

  it('a vault bubble grows with its notes and stays capped; the notes float outside the bubble', () => {
    expect(bubbleRadius(0)).toBeLessThan(bubbleRadius(10));
    expect(bubbleRadius(10)).toBeLessThan(bubbleRadius(100));
    expect(bubbleRadius(100_000)).toBe(46);
    const u = {
      serverName: 'S',
      vaults: [
        { id: 'a', name: 'A', icon: null, truncated: false, entries: Array.from({ length: 30 }, (_, i) => ({ path: `n${i}.md`, type: 'file' as const })) },
        { id: 'b', name: 'B', icon: null, truncated: false, entries: [{ path: 'x.md', type: 'file' as const }] },
      ],
      links: [],
    };
    const l = buildLayout(u, 'bubbles', 'S');
    const va = l.nodes.find((n) => n.key === 'v:a')!;
    const vb = l.nodes.find((n) => n.key === 'v:b')!;
    expect(va.r).toBeGreaterThan(vb.r);
    for (const n of l.nodes.filter((n) => n.kind === 'file' && n.vaultId === 'a')) {
      expect(Math.hypot(n.x - va.x, n.y - va.y)).toBeGreaterThan(va.r);
    }
  });
});

describe('Aero AI figures', () => {
  it('data-ai-anim="aero" is read as aero', () => {
    const g = globalThis as { document?: unknown };
    const before = g.document;
    g.document = { documentElement: { dataset: { aiAnim: 'aero' } } };
    try {
      expect(aiAnim()).toBe('aero');
    } finally {
      g.document = before;
    }
  });

  it('status (think), pill icon, tool and slider draw bubbles', () => {
    for (const draw of [
      (c: CanvasRenderingContext2D) => drawStatusFigure(c, 'aero', 'think', 34, 500, '#1b8fd8', '#888', false),
      (c: CanvasRenderingContext2D) => drawPillIcon(c, 'aero', true, '#1b8fd8', 500),
      (c: CanvasRenderingContext2D) => drawTool(c, 'aero', '#1b8fd8', 500),
    ]) {
      const r = recorder();
      draw(r.ctx);
      expect(r.calls.filter((c) => c === 'arc').length).toBeGreaterThan(0);
    }
    const r = recorder();
    drawSliderFigure(r.ctx, 'aero', { w: 220, h: 40, spill: 12, thumbX: 150, target: 1, count: 5, max: 1, burst: 2, t: 900, color: '#1b8fd8', pill: false });
    // Tube + fill + gloss strokes, dots, rising bubbles and the glass bead.
    expect(r.calls.filter((c) => c === 'stroke').length).toBeGreaterThan(3);
    expect(r.calls.filter((c) => c === 'arc').length).toBeGreaterThan(10);
  });
});
