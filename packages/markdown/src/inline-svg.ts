import { visit } from './tree-walk.js';

/**
 * Inline `<svg>` written in a note (2.30): drawings only. The tags and attributes below pass the sanitizer; this step
 * then checks the values the sanitizer cannot (references). Nothing here can run script or load anything:
 * - no `script`, `foreignObject`, `image`, `a`, `style`, `animate*`, `set`, `filter`/`fe*` and no `style` attribute
 *   (unknown tags and every `on*` attribute are dropped by the sanitizer, it knows only this list);
 * - `href` only as `#id` (on `use` and gradients), paint only as a color, `none`, `currentColor` or `url(#id)`.
 */
export const SVG_TAGS = [
  'svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'text', 'tspan',
  'defs', 'linearGradient', 'radialGradient', 'stop', 'clipPath', 'mask', 'marker', 'pattern', 'symbol', 'use',
] as const;

const GEOMETRY = [
  'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'dx', 'dy', 'd', 'points', 'width', 'height', 'transform', 'viewBox',
  'preserveAspectRatio', 'pathLength', 'rotate', 'textLength', 'lengthAdjust',
];
const PRESENTATION = [
  'fill', 'fillOpacity', 'fillRule', 'stroke', 'strokeWidth', 'strokeOpacity', 'strokeLinecap', 'strokeLinejoin', 'strokeDasharray',
  'strokeDashoffset', 'strokeMiterlimit', 'opacity', 'clipPath', 'clipRule', 'mask', 'markerStart', 'markerMid', 'markerEnd',
  'fontSize', 'fontFamily', 'fontWeight', 'fontStyle', 'textAnchor', 'dominantBaseline', 'letterSpacing', 'vectorEffect', 'visibility',
  'stopColor', 'stopOpacity',
];
const SPECIFIC: Record<string, string[]> = {
  svg: ['xmlns', 'role', 'ariaLabel', 'ariaHidden'],
  linearGradient: ['gradientUnits', 'gradientTransform', 'spreadMethod', 'href', 'xLinkHref'],
  radialGradient: ['gradientUnits', 'gradientTransform', 'spreadMethod', 'fx', 'fy', 'fr', 'href', 'xLinkHref'],
  stop: ['offset'],
  clipPath: ['clipPathUnits'],
  mask: ['maskUnits', 'maskContentUnits'],
  marker: ['markerWidth', 'markerHeight', 'markerUnits', 'refX', 'refY', 'orient'],
  pattern: ['patternUnits', 'patternContentUnits', 'patternTransform'],
  use: ['href', 'xLinkHref'],
};

/** Attributes per SVG tag, for the sanitizer schema. */
export const SVG_ATTRIBUTES: Record<string, string[]> = Object.fromEntries(SVG_TAGS.map((tag) => [tag, [...GEOMETRY, ...PRESENTATION, ...(SPECIFIC[tag] ?? [])]]));

const ID_REF = /^#([\w.-]{1,100})$/;
const URL_REF = /^url\(\s*#([\w.-]{1,100})\s*\)$/;
const PAINT = /^(none|currentColor|#[0-9a-f]{3,8}|(?:rgb|hsl)a?\(\s*[\d.]+%?(?:deg)?\s*(?:[,\s/]\s*[\d.]+%?\s*){2,3}\)|[a-z]{3,20})$/i;
/** Attributes that may name another element; every other one takes no address. */
const REFERENCE = new Set(['clipPath', 'mask', 'markerStart', 'markerMid', 'markerEnd']);
const PAINTS = new Set(['fill', 'stroke', 'stopColor']);
const SVG_TAG_SET = new Set<string>(SVG_TAGS);
/** Largest drawing in px (attributes; CSS keeps it inside the text width anyway). */
const MAX_SIZE = 4000;

/**
 * Runs after the sanitizer. `idPrefix`: what the sanitizer put in front of every `id` ("user-content-" in the note
 * itself, nothing inside an embed that is sanitized again with the note) – references follow it, or gradients, clip
 * paths and `use` would miss their targets.
 */
export function cleanInlineSvg(tree: unknown, idPrefix: string): void {
  visit(tree as any, 'element', (node: any) => {
    if (!SVG_TAG_SET.has(node.tagName)) return;
    const p: Record<string, unknown> = node.properties ?? {};
    for (const [key, raw] of Object.entries(p)) {
      const value = (Array.isArray(raw) ? raw.join(' ') : String(raw ?? '')).trim();
      if (key === 'href' || key === 'xLinkHref') {
        const m = ID_REF.exec(value);
        if (m) p[key] = `#${idPrefix}${m[1]}`;
        else delete p[key];
      } else if (REFERENCE.has(key) || PAINTS.has(key)) {
        const m = URL_REF.exec(value);
        if (m) p[key] = `url(#${idPrefix}${m[1]})`;
        else if (REFERENCE.has(key) ? value !== 'none' : !PAINT.test(value)) delete p[key];
      } else if (/url\s*\(|[\\<>]|&#|expression/i.test(value) && key !== 'className' && key !== 'id') {
        // No other attribute takes an address; escapes could hide one.
        delete p[key];
      }
    }
    if (node.tagName === 'svg') {
      for (const key of ['width', 'height']) {
        const n = Number.parseFloat(String(p[key] ?? ''));
        if (p[key] !== undefined && !/^\d+(\.\d+)?(px|em|rem|%)?$/.test(String(p[key]).trim())) delete p[key];
        else if (Number.isFinite(n) && n > MAX_SIZE && !String(p[key]).trim().endsWith('%')) p[key] = String(MAX_SIZE);
      }
      // Marks the drawing for the stylesheet (size limits); app icons are not affected.
      const cls = Array.isArray(p.className) ? p.className : [];
      p.className = [...cls.filter((c: unknown) => c !== 'inline-svg'), 'inline-svg'];
      p.role ??= 'img';
    }
    node.properties = p;
  });
}
