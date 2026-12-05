/**
 * The default logo (public/favicon.svg) as markup, optionally tinted with the user's accent colour.
 * Colours are mixed here (not with CSS color-mix) so the result also works as a favicon data URL.
 */

const DEFAULT_COLORS = { light: '#a78bfa', dark: '#6d28d9' };

function mix(hex: string, other: [number, number, number], share: number): string {
  const n = parseInt(hex.slice(1), 16);
  const rgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return '#' + rgb.map((c, i) => Math.round(c * (1 - share) + other[i] * share).toString(16).padStart(2, '0')).join('');
}

/** Gradient stops for the logo: lighter and darker variant of the accent colour. */
export function logoColors(accent?: string): { light: string; dark: string } {
  if (!accent || !/^#[0-9a-fA-F]{6}$/.test(accent)) return DEFAULT_COLORS;
  return { light: mix(accent, [255, 255, 255], 0.35), dark: mix(accent, [0, 0, 0], 0.3) };
}

export function logoSvg(accent?: string, gradientId = 'g'): string {
  const { light, dark } = logoColors(accent);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="${gradientId}" x1="0" y1="0" x2="1" y2="1">` +
    `<stop offset="0" stop-color="${light}"/><stop offset="1" stop-color="${dark}"/></linearGradient></defs>` +
    `<rect width="64" height="64" rx="14" fill="url(#${gradientId})"/>` +
    `<path d="M32 10 49 20v24L32 54 15 44V20z" fill="none" stroke="#fff" stroke-width="4" stroke-linejoin="round"/>` +
    `<path d="M32 10v44M15 20l17 10 17-10" fill="none" stroke="#fff" stroke-width="3" stroke-linejoin="round" opacity=".7"/></svg>`
  );
}

export const logoDataUrl = (accent?: string) => `data:image/svg+xml,${encodeURIComponent(logoSvg(accent))}`;
