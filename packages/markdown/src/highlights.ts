import { t } from '@vault/shared';
/**
 * Coloured highlights as introduced in Obsidian 1.14: a colour emoji directly after the opening
 * `==` (no space) sets the colour, e.g. `==🔴Wichtig==`. Without an emoji the theme's default
 * highlight colour is used. The emoji is markup and is not shown when rendered.
 */
export const HIGHLIGHT_COLORS = [
  { id: 'red', emoji: '🔴', get label() {
    return t('Rot');
  } },
  { id: 'orange', emoji: '🟠', get label() {
    return t('Orange');
  } },
  { id: 'yellow', emoji: '🟡', get label() {
    return t('Gelb');
  } },
  { id: 'green', emoji: '🟢', get label() {
    return t('Grün');
  } },
  { id: 'blue', emoji: '🔵', get label() {
    return t('Blau');
  } },
  { id: 'purple', emoji: '🟣', get label() {
    return t('Lila');
  } },
] as const;

export type HighlightColor = (typeof HIGHLIGHT_COLORS)[number]['id'];

/** `==` + optional colour emoji + text + `==` (single line). Groups: 1 = emoji, 2 = text. */
export const HIGHLIGHT_RE = /==(🔴|🟠|🟡|🟢|🔵|🟣)?([^=\n]+)==/gu;

export function highlightColorOf(emoji: string | undefined | null): HighlightColor | null {
  return HIGHLIGHT_COLORS.find((c) => c.emoji === emoji)?.id ?? null;
}

export function highlightEmoji(color: HighlightColor | null): string {
  return color ? HIGHLIGHT_COLORS.find((c) => c.id === color)!.emoji : '';
}
