/**
 * Widths of the side columns (vault: file tree left, panel right; Ask AI: the chat column), dragged at their inner
 * edge like in Obsidian. Kept per device (a laptop and a big screen want different widths), as a CSS variable on
 * <html>, set before the first render so nothing jumps.
 */

export interface WidthSpec {
  key: string;
  cssVar: string;
  min: number;
  max: number;
  fallback: number;
}

export const SIDEBAR_WIDTHS = {
  left: { key: 'vault.width.left', cssVar: '--sidebar-width', min: 200, max: 480, fallback: 270 },
  right: { key: 'vault.width.right', cssVar: '--right-width', min: 220, max: 560, fallback: 290 },
  ai: { key: 'ai.sidebar.width', cssVar: '--ai-sidebar-width', min: 220, max: 420, fallback: 268 },
  /** Ask AI in the vault (2.16.0): dragged at its left edge, 300–720 px (choice of the user). */
  aiPanel: { key: 'vault.width.aiPanel', cssVar: '--ai-panel-width', min: 300, max: 720, fallback: 380 },
  /** The file preview beside the chat (2.23): unset = 46 % of the page (CSS), dragged = px. */
  aiPreview: { key: 'ai.width.preview', cssVar: '--ai-preview-width', min: 380, max: 1600, fallback: 640 },
} satisfies Record<string, WidthSpec>;

/** Dragged narrower than this, the column folds away on letting go. */
export const COLLAPSE_BELOW = 140;

/** The width a drag to `raw` px gives, and whether the column folds away. */
export function dragWidth(raw: number, spec: WidthSpec): { width: number; collapse: boolean } {
  return { width: Math.round(Math.min(spec.max, Math.max(spec.min, raw))), collapse: raw < COLLAPSE_BELOW };
}

export function storedWidth(spec: WidthSpec): number {
  try {
    const v = Number(localStorage.getItem(spec.key));
    return v ? dragWidth(v, spec).width : spec.fallback;
  } catch {
    return spec.fallback;
  }
}

export function applyWidth(spec: WidthSpec, width: number | null) {
  const root = document.documentElement;
  if (width === null) root.style.removeProperty(spec.cssVar);
  else root.style.setProperty(spec.cssVar, `${width}px`);
}

export function saveWidth(spec: WidthSpec, width: number | null) {
  try {
    if (width === null) localStorage.removeItem(spec.key);
    else localStorage.setItem(spec.key, String(width));
  } catch {
    /* ignore */
  }
}

/** On start: the widths of this device. */
export function restoreWidths() {
  for (const spec of Object.values(SIDEBAR_WIDTHS)) {
    const w = storedWidth(spec);
    if (w !== spec.fallback) applyWidth(spec, w);
  }
}
