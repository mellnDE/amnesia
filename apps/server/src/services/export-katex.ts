import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

/**
 * KaTeX styles and fonts for HTML/PDF exports with formulas (2.19). Read from the `katex` package at run time (the
 * container installs it next to the bundle, see docker/Dockerfile); only the woff2 fonts – every browser and the
 * export's Chromium know them. Without the package the export still works, the formulas just lack their fonts.
 */

interface KatexAssets {
  /** katex.min.css with `fonts/X.woff2` as the only font source. */
  css: string;
  fonts: Map<string, Buffer>;
}

/** Rules of our own around KaTeX (like the app: display math centred, errors as red source). */
export const MATH_EXPORT_CSS = `
.math-display { display: block; }
.katex-display { margin: .6em 0; overflow-x: auto; overflow-y: hidden; }
.math-pending { color: #59636e; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: .9em; }
.math-error { color: #cf222e; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: .9em; white-space: pre-wrap; }
`;

let loaded: KatexAssets | null | undefined;

export function katexAssets(): KatexAssets | null {
  if (loaded !== undefined) return loaded;
  try {
    const cssPath = createRequire(import.meta.url).resolve('katex/dist/katex.min.css');
    const raw = fs.readFileSync(cssPath, 'utf8');
    // Only the woff2 source of each @font-face.
    const css = raw.replace(/,\s*url\(fonts\/[^)]+\.(?:woff|ttf)\)\s*format\("(?:woff|truetype)"\)/g, '');
    const fonts = new Map<string, Buffer>();
    const dir = path.join(path.dirname(cssPath), 'fonts');
    for (const f of fs.readdirSync(dir)) if (f.endsWith('.woff2')) fonts.set(f, fs.readFileSync(path.join(dir, f)));
    loaded = { css, fonts };
  } catch {
    loaded = null;
  }
  return loaded;
}

/** Whether rendered HTML holds formulas. */
export function hasMath(html: string): boolean {
  return html.includes('class="katex') || html.includes('class="math-error');
}

/** The KaTeX styles with the fonts as data: URIs (one self-contained HTML file, PDF). */
export function katexInlineCss(): string {
  const a = katexAssets();
  if (!a) return MATH_EXPORT_CSS;
  return a.css.replace(/url\(fonts\/([^)]+\.woff2)\)/g, (m, f: string) => {
    const buf = a.fonts.get(f);
    return buf ? `url(data:font/woff2;base64,${buf.toString('base64')})` : m;
  }) + MATH_EXPORT_CSS;
}

/** Files for a website export (ZIP): `_katex/katex.css` and its fonts, once for all pages. */
export function katexSiteFiles(): Record<string, Uint8Array> {
  const a = katexAssets();
  const out: Record<string, Uint8Array> = {};
  out['_katex/katex.css'] = new TextEncoder().encode((a?.css ?? '') + MATH_EXPORT_CSS);
  if (a) for (const [f, buf] of a.fonts) out[`_katex/fonts/${f}`] = new Uint8Array(buf);
  return out;
}
