import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { baseThemeOf } from '@vault/shared';
import { themeGraphModeFor } from '../src/components/NatureGraphCanvas';
import { themeAccent } from '../src/lib/settings';
import { themeName } from '../src/lib/themes';
import { channelGrooves, channelPageSize, channelPages } from '../src/screens/overview/sections';

const CSS = fs.readFileSync(path.resolve(new URL('.', import.meta.url).pathname, '../src/styles.css'), 'utf8');
const BLOCK = CSS.slice(CSS.indexOf('2.35 P4b — Kanäle'));

/** 2.35 P4b: the Kanäle theme (vaults as channel tiles, grooves, clock bar). */
describe('Kanäle', () => {
  it('v2: the main grid has pages of 3 rows of 4 (phones 4 rows of 2); the "+" place needs room', () => {
    expect(channelPageSize(4)).toBe(12);
    expect(channelPageSize(2)).toBe(8);
    expect(channelPages(0, 12, true)).toBe(1);
    expect(channelPages(11, 12, true)).toBe(1);
    expect(channelPages(12, 12, true)).toBe(2);
    expect(channelPages(12, 12, false)).toBe(1);
    expect(channelPages(25, 12, false)).toBe(3);
  });

  it('v2: full-height page – no width cap, a surface-less title row, the bar as the last child (not sticky)', () => {
    const v2 = BLOCK.slice(BLOCK.indexOf('P4b v2'));
    expect(v2).toMatch(/\.channel-home \{\s*height: 100dvh;/);
    expect(v2).toMatch(/\.channel-home > \.page-body \{[^}]*max-width: none;/);
    expect(v2).toMatch(/\.channel-home > \.app-shell-topbar \{[^}]*background: transparent;/);
    expect(BLOCK).not.toMatch(/\.channel-dock \{[^}]*position: sticky/);
    expect(v2).toContain('min-height: calc(var(--ch-avail) + 24px)');
    expect(v2).toMatch(/\.channel-dock \{[^}]*z-index: 4;/);
  });

  it('v2: the "+" place, arrows and the page slide calm down without motion', () => {
    expect(BLOCK).toMatch(/prefers-reduced-motion: reduce\) \{\s*\.channel-home :is\(\.channel-slot-plus, \.channel-arrow\)/);
    expect(BLOCK).toMatch(/html\.reduce-motion \.channel-home \.vault-grid\[data-page-in\]/);
  });

  it('groups below the main grid: free places fill the last row of four; none for an empty list (P4b-03)', () => {
    expect(channelGrooves(0)).toBe(0);
    expect(channelGrooves(1)).toBe(3);
    expect(channelGrooves(4)).toBe(0);
    expect(channelGrooves(5)).toBe(3);
    expect(channelGrooves(13)).toBe(3);
    // Full rows of four are also full rows of two (mobile).
    for (let n = 1; n < 30; n++) expect((n + channelGrooves(n)) % 2).toBe(0);
  });

  it('is a family with name, accent (= CSS), the Classic graph; custom bases stay unknown to the graph', () => {
    expect(themeName('channels')).toMatch(/^(Kanäle|Channels)$/);
    expect(themeAccent('channels', true)).toBe('#2BB6E8');
    expect(BLOCK).toContain('--accent: var(--user-accent, #2bb6e8);');
    expect(themeGraphModeFor('channels')).toBe('classic');
    expect(baseThemeOf('custom', 'channels')).toBe('channels');
  });

  it('the tile look never reaches the course tiles of Lernen (P4b-01) and grooves hide outside Kanäle (P4b-02)', () => {
    const scoped = BLOCK.slice(BLOCK.indexOf('@scope'), BLOCK.indexOf('/* Free places'));
    expect(scoped).not.toMatch(/\n  \.vault-card(?!:not\(\.learn-tile\))/);
    expect(scoped).toContain('.vault-grid:not(.learn-tiles)');
    expect(BLOCK).toMatch(/\n\.channel-slot \{ display: none; \}/);
  });

  it('without motion the focus keeps a still glow (P4b-05)', () => {
    expect(BLOCK).toMatch(/prefers-reduced-motion: reduce\) \{[^}]*box-shadow: 0 0 0 4px var\(--ch-glow\)/);
  });
});
