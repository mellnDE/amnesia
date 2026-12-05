import type { Widget } from '@vault/shared';
import { settingsNow, updateSettings } from '../../lib/settings';

/** Saves the widgets of one space; `home.widgets` is derived from the default space on resolve (no legacy mirror). */
export function saveSpaceWidgets(spaceId: string, widgets: Widget[]) {
  const spaces = settingsNow().home.spaces;
  // Legacy settings without spaces write to home.widgets; a deleted space never falls back onto the start page (R7-S01).
  if (spaces.length === 0) {
    updateSettings({ home: { widgets: widgets as any } });
    return;
  }
  if (!spaces.some((sp) => sp.id === spaceId)) return;
  const next = spaces.map((sp) => (sp.id === spaceId ? { ...sp, widgets } : sp));
  updateSettings({ home: { spaces: next as any } });
}

/**
 * Changes the widgets of one space from the freshest settings (R5-R31): a menu opened a while ago, or a change that
 * came in from another tab since, must not be overwritten with the widget list seen at render time.
 */
export function patchSpaceWidgets(spaceId: string, change: (widgets: Widget[]) => Widget[] | null) {
  const home = settingsNow().home;
  const space = home.spaces.find((sp) => sp.id === spaceId);
  if (home.spaces.length > 0 && !space) return;
  const next = change(((space?.widgets ?? home.widgets) as Widget[]) ?? []);
  if (next) saveSpaceWidgets(spaceId, next);
}
