/**
 * WCAG contrast helpers (2.18.1, U-3; shared since 2.33): text on a custom accent colour and the accent used as text
 * colour stay readable (≥ 4.5:1) in light and dark mode across Web, Server and Theme Builder.
 */

export type Rgb = [number, number, number];

/** '#rgb' / '#rrggbb' → [r, g, b] (0–255); null for anything else. */
export function parseHex(hex: string): Rgb | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].replace(/./g, (c) => c + c) : m[1];
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb;
}

export function toHex([r, g, b]: Rgb): string {
  return `#${[r, g, b].map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('')}`;
}

/** Relative luminance (WCAG 2.x). */
export function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Contrast ratio of two colours (1–21); 1 when one of them cannot be parsed. */
export function contrastRatio(a: string, b: string): number {
  const x = parseHex(a);
  const y = parseHex(b);
  if (!x || !y) return 1;
  const [hi, lo] = [luminance(x), luminance(y)].sort((p, q) => q - p);
  return (hi + 0.05) / (lo + 0.05);
}

/** Mixes like CSS `color-mix(in srgb, a p%, b)`. */
export function mix(a: Rgb, b: Rgb, p: number): Rgb {
  return [0, 1, 2].map((i) => a[i] * p + b[i] * (1 - p)) as Rgb;
}

/** `--accent-strong` of a custom accent: the same mix as in applySettings (82 % accent, rest black). */
export function accentStrong(accent: string): string {
  const rgb = parseHex(accent);
  return rgb ? toHex(mix(rgb, [0, 0, 0], 0.82)) : accent;
}

/** Text colour for filled accent surfaces (buttons, badges): light or dark, whichever reads better. */
export const ON_ACCENT_LIGHT = '#ffffff';
// Pure black: with white it guarantees ≥ 4.58:1 on any colour (the worst case is a mid tone).
export const ON_ACCENT_DARK = '#000000';

export function textOn(background: string): string {
  return contrastRatio(ON_ACCENT_LIGHT, background) >= contrastRatio(ON_ACCENT_DARK, background) ? ON_ACCENT_LIGHT : ON_ACCENT_DARK;
}

/**
 * The accent as text colour on a background: unchanged when it already reaches `min`, otherwise mixed step by step
 * towards white (dark backgrounds) or black (light backgrounds) until it does.
 */
export function readableOn(accent: string, background: string, min = 4.5): string {
  const rgb = parseHex(accent);
  const bg = parseHex(background);
  if (!rgb || !bg) return accent;
  if (contrastRatio(accent, background) >= min) return toHex(rgb);
  const target: Rgb = luminance(bg) < 0.5 ? [255, 255, 255] : [0, 0, 0];
  for (let p = 0.05; p <= 1; p += 0.05) {
    const c = toHex(mix(target, rgb, p));
    if (contrastRatio(c, background) >= min) return c;
  }
  return toHex(target);
}

/** Backgrounds the accent text has to read on (the darkest/brightest common surface of each theme). */
export const TEXT_SURFACE = { dark: '#26262e', light: '#f6f6f8' } as const;

/** Page background under the find marks (reading view and editor), per theme – `--bg` of the theme blocks. */
export const FIND_SURFACE = { dark: '#1e1e24', light: '#ffffff' } as const;

/**
 * Text on the current find place (2.18.2): the mark is the accent at 60 % over the page, so a custom accent picks
 * light or dark text like the filled accent surfaces; null for colours that cannot be parsed.
 */
export function findCurrentText(accent: string, background: string): string | null {
  const a = parseHex(accent);
  const bg = parseHex(background);
  return a && bg ? textOn(toHex(mix(a, bg, 0.6))) : null;
}
