/**
 * 2.35: names and graph hints of the built-in theme families, derived from the single list BASE_THEMES
 * (packages/shared/src/theme-sanitize.ts). Pickers in the settings and the admin page read from here, so a new
 * family needs one entry, not edits in every picker (a test checks every family has a name, CSS and a surface).
 */
import { BASE_THEMES, t, type BaseTheme } from '@vault/shared';

const NAMES: Record<BaseTheme, string> = {
  space: 'Space',
  honey: 'Honig',
  leaf: 'Laub',
  classic: 'Classic',
  aero: 'Frutiger Aero',
  channels: 'Kanäle',
};

const GRAPH_HINTS: Record<BaseTheme, string> = {
  space: '',
  honey: 'Honig zeigt verbundene Honigwaben mit Bienen.',
  leaf: 'Laub zeigt den Wissensbaum mit Krone und Wurzeln.',
  classic: 'Classic zeigt einen schlichten Graphen ohne weitere Formen.',
  aero: 'Frutiger Aero zeigt die Vaults als schwebende Glasblasen, größer mit mehr Notizen.',
  channels: 'Kanäle zeigt einen schlichten Graphen in den Farben der Kanäle.',
};

/** Display name of a family (translated). */
export function themeName(theme: BaseTheme): string {
  return t(NAMES[theme]);
}

/** Hint under "Graph-Ansicht" for the family's graph ('' for Space, which has its own galaxy settings). */
export function themeGraphHint(theme: BaseTheme): string {
  return GRAPH_HINTS[theme] ? t(GRAPH_HINTS[theme]) : '';
}

/** Options for a segmented picker of the families, in the order of BASE_THEMES. */
export function themeOptions(): { value: BaseTheme; label: string }[] {
  return BASE_THEMES.map((value) => ({ value, label: themeName(value) }));
}
