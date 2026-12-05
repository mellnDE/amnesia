import { z } from 'zod';
import { contrastRatio } from './color-contrast.js';

/** Keys that must never be copied into plain objects during merges or imports (Prototype Pollution defense). */
export const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function isSafeKey(key: string): boolean {
  return !FORBIDDEN_KEYS.has(key);
}

/** Recursively strips forbidden prototype keys from arbitrary parsed JSON while enforcing a max depth. */
export function sanitizeJsonValue(value: unknown, maxDepth = 10, depth = 0): unknown {
  if (depth > maxDepth) throw new Error('JSON-Struktur zu tief verschachtelt');
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => sanitizeJsonValue(item, maxDepth, depth + 1));
  const out: Record<string, unknown> = Object.create(null);
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (!isSafeKey(k)) continue;
    out[k] = sanitizeJsonValue(v, maxDepth, depth + 1);
  }
  return out;
}

/** Parses JSON safely with max byte size, max nesting depth and prototype-key stripping. */
export function safeParseJson(raw: string, maxBytes = 256 * 1024, maxDepth = 10): unknown {
  if (new TextEncoder().encode(raw).length > maxBytes) {
    throw new Error(`Datei zu groß (max. ${Math.round(maxBytes / 1024)} KB)`);
  }
  return sanitizeJsonValue(JSON.parse(raw), maxDepth);
}

/* ---------------- Theme schemas & WCAG contrast validation ---------------- */

/** 2.35: the single list of built-in theme families (zod enums, server parsing, pickers and CSS derive from it). */
export const BASE_THEMES = ['space', 'honey', 'leaf', 'classic', 'aero', 'channels'] as const;
export type BaseTheme = (typeof BASE_THEMES)[number];

export const APP_THEMES = [...BASE_THEMES, 'custom'] as const;
export type AppTheme = (typeof APP_THEMES)[number];

export const GRAPH_ADAPTERS = ['galaxy', 'honey', 'leaf', 'classic', 'aero'] as const;
export type GraphAdapter = (typeof GRAPH_ADAPTERS)[number];

export function isBaseTheme(v: unknown): v is BaseTheme {
  return typeof v === 'string' && (BASE_THEMES as readonly string[]).includes(v);
}

/** Built-in family of a theme value: custom → its base, legacy 'nature' → honey, anything unknown → space. */
export function baseThemeOf(appTheme: unknown, customBase?: unknown): BaseTheme {
  const v = appTheme === 'custom' ? customBase : appTheme === 'nature' ? 'honey' : appTheme;
  return isBaseTheme(v) ? v : 'space';
}

const migrateLegacyNatureToHoney = (v: unknown) => (v === 'nature' ? 'honey' : v);

/** Zod enum of the built-in families; legacy 'nature' reads as honey. */
export const baseThemeSchema = z.preprocess(migrateLegacyNatureToHoney, z.enum(BASE_THEMES));

const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Farbe als #RRGGBB');

export const customThemePaletteSchema = z
  .object({
    bg: hexColor,
    bgSecondary: hexColor,
    bgElevated: hexColor,
    border: hexColor,
    text: hexColor,
    accent: hexColor,
  })
  .strict();

export type CustomThemePalette = z.infer<typeof customThemePaletteSchema>;

export const customThemeConfigSchema = z
  .object({
    name: z.string().trim().min(1).max(60).optional(),
    base: z.preprocess(migrateLegacyNatureToHoney, z.enum(BASE_THEMES)),
    graphAdapter: z.preprocess(migrateLegacyNatureToHoney, z.enum(GRAPH_ADAPTERS)),
    dark: customThemePaletteSchema,
    light: customThemePaletteSchema,
  })
  .strict();

export type CustomThemeConfig = z.infer<typeof customThemeConfigSchema>;

/** Checks WCAG AA (>= 4.5:1) contrast of text on bg and bgElevated for both dark and light palettes. */
export function validateThemeContrast(cfg: CustomThemeConfig): { ok: boolean; issues: string[] } {
  const issues: string[] = [];
  for (const mode of ['dark', 'light'] as const) {
    const p = cfg[mode];
    const rBg = contrastRatio(p.text, p.bg);
    if (rBg < 4.5) issues.push(`${mode}: Text auf Hintergrund hat nur ${rBg.toFixed(2)}:1 (min. 4.5:1)`);
    const rEl = contrastRatio(p.text, p.bgElevated);
    if (rEl < 4.5) issues.push(`${mode}: Text auf Karten hat nur ${rEl.toFixed(2)}:1 (min. 4.5:1)`);
  }
  return { ok: issues.length === 0, issues };
}

/* ---------------- Strict CSS sanitizer for imported themes & skins ---------------- */

/**
 * Canonicalizes CSS by stripping comments and resolving CSS hex/backslash escapes iteratively so obfuscated
 * directives (e.g. `u\72l(`, `@\69mport`, `</sty\6ce>`) cannot bypass downstream rules.
 */
function canonicalizeCss(css: string): string {
  let plain = css;
  for (let i = 0; i < 8; i++) {
    const next = plain
      .replace(/\/\*[\s\S]*?(\*\/|$)/g, '')
      .replace(/\\([0-9a-fA-F]{1,6})[ \t\n\r\f]?/g, (_, hex: string) => {
        const cp = parseInt(hex, 16);
        return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '\uFFFD';
      })
      .replace(/\\([^\n\r\f0-9a-fA-F])/g, '$1');
    if (next === plain) break;
    plain = next;
  }
  // Drop any remaining backslashes (deeper nesting attempts).
  return plain.replace(/\\/g, '');
}

/**
 * Strips potentially dangerous constructs from imported CSS (themes or skins):
 * - External/data resource loading (`@import`, `@font-face`, `@namespace`, `@charset`, ALL `url(...)`, `src(...)`,
 *   `image-set(...)`, `image(...)`, `cross-fade(...)`)
 * - Legacy script execution (`expression(...)`, `-moz-binding`, `behavior:`)
 * - Tag breakout (`</style`)
 * - CSS attribute-selector exfiltration (`[value`, `[type`, `[href`, `[src`, `[data-`)
 * - Security UI spoofing / clickjacking (`.ai-approval`, `.modal-backdrop`, `.notify`, `z-index` other than -99..90)
 */
export function sanitizeImportedThemeCss(css: string): string {
  let out = canonicalizeCss(css);

  // Block dangerous at-rules completely.
  out = out.replace(/@(?:import|namespace|charset)[^;{}]*(?:;|$)/gi, '/* Regel entfernt */');
  out = out.replace(/@font-face\s*\{[^}]*\}/gi, '/* font-face entfernt */');

  // Block ALL url(...), src(...), image-set(...), image(...), cross-fade(...), expression(...).
  out = out.replace(/(?<![\w-])url\s*\([^)]*(?:\)|$)/gi, 'none /* url entfernt */');
  out = out.replace(/(?<![\w-])src\s*\([^)]*(?:\)|$)/gi, 'none /* src entfernt */');
  out = out.replace(/(?<![\w-])(?:-webkit-)?(?:image-set|image|cross-fade|expression)\s*\([^)]*(?:\)|$)/gi, 'none /* entfernt */');
  out = out.replace(/(?:-moz-binding|behavior)\s*:[^;{}]*/gi, '/* entfernt */');

  // Neutralize style tag breakout.
  out = out.replace(/<\/style/gi, '/* style entfernt */');

  // Neutralize attribute selectors commonly used for CSS data exfiltration.
  // `class`/`id` too: `[class*="ai-approval"]` would otherwise reach the blocked UI below by substring. Namespace
  // prefixes (`[*|class…]`, `[|id…]`) count as well. Every `[class]`/`[id]` selector of an imported skin is lost.
  out = out.replace(/\[\s*(?:[\w*-]*\|)?\s*(?:value|type|href|src|class|id|data-[\w-]*)\b[^\]]*\]/gi, '[data-blocked]');

  // Neutralize rules targeting security-critical UI (approvals, modals, notifications).
  out = out.replace(/\.(?:ai-approval[\w-]*|modal-backdrop|notify[\w-]*|ai-foreign-folder[\w-]*)/gi, '.blocked-selector');

  // z-index: only plain integers up to 90 stay (below the graph, spotlight, popups and dialogs), anything else (1e3, +9999, calc(), var()) is
  // dropped whole. This keeps imported CSS under dialogs and toasts; it does not protect in-flow UI (blacklist).
  out = out.replace(/z-index\s*:\s*([^;}]*)/gi, (_, raw: string) => {
    const v = raw.replace(/\s*!important\s*$/i, '').trim();
    return /^-?\d{1,2}$/.test(v) && Number(v) <= 90 ? `z-index: ${v}` : '/* z-index entfernt */';
  });

  return out;
}
