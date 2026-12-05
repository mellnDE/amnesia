import type { LucideIcon } from 'lucide-react';
import { isIconComponent } from './icon-component';

/**
 * The complete lucide icon set (~1800 icons), imported per icon file so that this module becomes its
 * own lazily loaded chunk; icons used elsewhere in the app stay in the main bundle. Keys are the
 * kebab-case file names ("rocket", "gamepad-2").
 *
 * lucide also ships ~260 deprecated alias files ("x-circle" → "circle-x") that only re-export another
 * icon. Only real icon modules (with `__iconData`) are listed; aliases resolve to their target.
 */
type IconModule = { default?: unknown; __iconData?: unknown };
const modules = import.meta.glob<IconModule>(['../../../../node_modules/lucide-react/dist/esm/icons/*.mjs', '!**/index.mjs'], { eager: true });

// Re-exported for callers that load the set anyway; others import it from `./icon-component` (keeps this chunk lazy).
export { isIconComponent };

const nameOf = (file: string) => file.slice(file.lastIndexOf('/') + 1, -'.mjs'.length);

export const ALL_ICONS = new Map<string, LucideIcon>();
/** Deprecated alias name → icon (only for showing icons saved under an alias name). */
export const ICON_ALIASES = new Map<string, LucideIcon>();

for (const [file, m] of Object.entries(modules)) {
  if (!isIconComponent(m.default)) continue;
  (m.__iconData !== undefined ? ALL_ICONS : ICON_ALIASES).set(nameOf(file), m.default);
}
