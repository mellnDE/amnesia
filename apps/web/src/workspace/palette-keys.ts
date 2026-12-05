/**
 * Keyboard selection in the palettes (command palette, quick switcher, search, "Verschieben nach …", templates;
 * 2.18.2, Q-21): the chosen row stays in view, and screen readers learn which option is active.
 */

/** The selection after an arrow key, null for any other key (Home/End stay with the text field). */
export function paletteMove(sel: number, count: number, key: string): number | null {
  if (key === 'ArrowDown') return Math.min(count - 1, sel + 1);
  if (key === 'ArrowUp') return Math.max(0, sel - 1);
  return null;
}

/** Id of a palette option, for aria-activedescendant. */
export const paletteOptionId = (listId: string, i: number) => `${listId}-opt-${i}`;

type Scrollable = { scrollIntoView(opts: { block: 'nearest' }): void };
type Root = {
  getElementById(id: string): { querySelector(sel: string): unknown } | null;
  activeElement: { closest?(sel: string): { querySelector(sel: string): unknown } | null } | null;
};

/**
 * Scrolls the selected row of the list `listId` just into view (`block: 'nearest'`: no jump while it is visible).
 * Lists without that id (older palettes) are found through the modal around the focused input.
 */
export function keepRowInView(root: Root, listId: string): boolean {
  const selected = '[aria-selected="true"]';
  const row = (root.getElementById(listId)?.querySelector(selected) ?? root.activeElement?.closest?.('.modal')?.querySelector(`.palette-list ${selected}`) ?? null) as Scrollable | null;
  if (!row || typeof row.scrollIntoView !== 'function') return false;
  row.scrollIntoView({ block: 'nearest' });
  return true;
}
