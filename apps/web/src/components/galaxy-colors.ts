/** Colours of the login galaxy, derived from the accent (the user's or the server's colour). Pure, for tests. */

export type RGB = [number, number, number];

/** [r, g, b] in 0…1 → [hue in degrees, saturation, lightness]. */
export function toHsl([r, g, b]: RGB): [number, number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}

export function fromHsl(h: number, s: number, l: number): RGB {
  const hue = (((h % 360) + 360) % 360) / 360;
  if (s === 0) return [l, l, l];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t: number) => {
    const x = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
    return x < 1 / 6 ? p + (q - p) * 6 * x : x < 1 / 2 ? q : x < 2 / 3 ? p + (q - p) * (2 / 3 - x) * 6 : p;
  };
  return [f(hue + 1 / 3), f(hue), f(hue - 1 / 3)];
}

export const mix = (a: RGB, b: RGB, k: number): RGB => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];

export const css = (c: RGB): string => `rgb(${c.map((x) => Math.round(Math.min(1, Math.max(0, x)) * 255)).join(', ')})`;

/** Neighbours of the accent on the colour wheel: the "blue" and "pink" of the default violet, for any accent. */
export const HUE_COOL = -40;
export const HUE_WARM = 45;

/**
 * The four tones of the galaxy: 0 the warm core, 1 the accent, 2 and 3 its neighbours on the colour wheel.
 * With the default violet they are blue and magenta like before; with green they become yellow-green and teal,
 * with red orange and pink. A greyish accent (slate) stays greyish. Pastels in the dark, vivid mid tones in the light.
 */
export function galaxyTones(accent: RGB, dark: boolean): [RGB, RGB, RGB, RGB] {
  const [h, s0] = toHsl(accent);
  const s = s0 < 0.3 ? s0 : Math.max(dark ? 0.85 : 0.82, s0);
  const l = dark ? 0.77 : 0.56;
  const core: RGB = dark ? [1, 0.91, 0.76] : [0.99, 0.62, 0.12];
  const tone = fromHsl(h, s, l);
  return [mix(core, tone, dark ? 0.15 : 0.12), tone, fromHsl(h + HUE_COOL, s, dark ? 0.78 : 0.56), fromHsl(h + HUE_WARM, s, dark ? 0.8 : 0.6)];
}
