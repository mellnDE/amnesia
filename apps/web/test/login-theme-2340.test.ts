import { describe, expect, it } from 'vitest';
import { placeholderUniverse } from '../src/components/GalaxyBackground';
import { themeGraphModeFor } from '../src/components/NatureGraphCanvas';
import { GALAXY_CLUSTERS } from '../src/components/galaxy';

/** R5-W07: the login graph of Natur and Classic – placeholder vaults and notes, the theme's graph. */
describe('login backdrop per theme', () => {
  it('placeholder vaults from the Space easter eggs, with notes, a folder and links', () => {
    const u = placeholderUniverse('Mein Server', 'de');
    expect(u.serverName).toBe('Mein Server');
    // R6-W12: every cluster of the Space login galaxy, every one of its names.
    expect(u.vaults.length).toBe(GALAXY_CLUSTERS.length);
    expect(u.vaults.reduce((n, v) => n + 1 + v.entries.filter((e) => e.type === 'file').length, 0)).toBe(GALAXY_CLUSTERS.flat().length);
    expect(u.vaults[1].name).toBe('Star Wars');
    expect(u.vaults.every((v) => v.entries.some((e) => e.type === 'file'))).toBe(true);
    expect(u.vaults.some((v) => v.entries.some((e) => e.type === 'folder'))).toBe(true);
    expect(u.links.length).toBeGreaterThan(0);
    for (const l of u.links) expect(u.vaults.some((v) => v.id === l.toVault)).toBe(true);
    // English names on an English system.
    expect(placeholderUniverse('S', 'en').vaults[0].entries.some((e) => e.path === 'Ideas.md')).toBe(true);
  });

  it('Space keeps its galaxy; Honey, Leaf and Classic their graph; custom by adapter', () => {
    expect(themeGraphModeFor('space')).toBeNull();
    expect(themeGraphModeFor('honey')).toBe('honeycomb');
    expect(themeGraphModeFor('leaf')).toBe('tree');
    expect(themeGraphModeFor('classic')).toBe('classic');
    expect(themeGraphModeFor('custom', 'honey')).toBe('honeycomb');
    expect(themeGraphModeFor('custom', 'leaf')).toBe('tree');
    expect(themeGraphModeFor('custom', 'galaxy')).toBeNull();
  });
});
