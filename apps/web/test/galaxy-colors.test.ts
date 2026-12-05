import { describe, expect, it } from 'vitest';
import { fromHsl, galaxyTones, HUE_COOL, HUE_WARM, toHsl, type RGB } from '../src/components/galaxy-colors';
import { baseView, ZOOM_VIEW_K } from '../src/components/galaxy';

const hex = (h: string): RGB => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as RGB;
const hue = (c: RGB) => toHsl(c)[0];
const near = (a: number, b: number, d = 6) => Math.abs((((a - b) % 360) + 540) % 360 - 180) <= d;

describe('galaxy colours follow the accent', () => {
  it('converts between RGB and HSL', () => {
    for (const c of ['#7c3aed', '#16a34a', '#dc2626', '#64748b', '#ffffff']) {
      const [h, s, l] = toHsl(hex(c));
      fromHsl(h, s, l).forEach((x, i) => expect(x).toBeCloseTo(hex(c)[i], 5));
    }
  });

  it('keeps blue and magenta beside the default violet, and turns them with any other colour', () => {
    const violet = galaxyTones(hex('#a78bfa'), true);
    expect(near(hue(violet[1]), hue(hex('#a78bfa')))).toBe(true);
    expect(near(hue(violet[2]), 215, 10)).toBe(true); // blue
    expect(near(hue(violet[3]), 300, 10)).toBe(true); // magenta-pink

    // Green: no blue or pink any more, only its own hue and its neighbours (yellow-green, teal).
    const green = galaxyTones(hex('#16A34A'), false);
    const g = hue(hex('#16A34A'));
    expect(near(hue(green[1]), g)).toBe(true);
    expect(near(hue(green[2]), g + HUE_COOL)).toBe(true);
    expect(near(hue(green[3]), g + HUE_WARM)).toBe(true);
    for (const tone of green.slice(1)) expect(hue(tone)).toBeGreaterThan(80);
    for (const tone of green.slice(1)) expect(hue(tone)).toBeLessThan(200);
  });

  it('keeps a greyish accent greyish and makes the light tones vivid, the dark ones pastel', () => {
    for (const tone of galaxyTones(hex('#64748B'), true).slice(1)) expect(toHsl(tone)[1]).toBeLessThan(0.3);
    const light = galaxyTones(hex('#7c3aed'), false);
    const dark = galaxyTones(hex('#7c3aed'), true);
    expect(toHsl(light[1])[1]).toBeGreaterThan(0.8);
    expect(toHsl(light[1])[2]).toBeLessThan(0.6);
    expect(toHsl(dark[1])[2]).toBeGreaterThan(0.7);
  });
});

describe('galaxy views', () => {
  it('shows the whole galaxy or a zoomed section with the names of the hubs', () => {
    expect(baseView('full', 1400, 900)).toEqual({ x: 0, y: 0, k: 1 });
    const zoom = baseView('zoom', 1400, 900);
    expect(zoom.k).toBe(ZOOM_VIEW_K);
    expect(ZOOM_VIEW_K).toBeGreaterThan(1.5); // hub names fully shown from 1.5
    expect(ZOOM_VIEW_K).toBeLessThan(1.7); // not yet every name
    // The core sits top right (screen centre + offset), above the card on phones.
    expect(zoom.x).toBeGreaterThan(0);
    expect(zoom.y).toBeLessThan(0);
    const phone = baseView('zoom', 390, 844);
    expect(844 / 2 + phone.y).toBeLessThan(844 * 0.3);
  });
});
