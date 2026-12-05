/**
 * Keyboard helpers (2.18.1, U-6): focus trap of dialogs, arrow keys in menus and segmented controls.
 */

/** Elements that can take keyboard focus, in DOM order (hidden and disabled ones left out). */
export const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

/**
 * The Tab stops inside `root`. Elements with a negative tabindex (the inactive options of a segmented control, menu
 * entries, roving grids) are reachable by arrow keys only, so they are left out, as are hidden and inert ones.
 */
export function focusables(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (el) => !el.hidden && Number(el.getAttribute('tabindex') ?? 0) >= 0 && el.getClientRects().length > 0 && !el.closest('[inert]'),
  );
}

/**
 * Next index for a roving focus: ArrowDown/ArrowRight forward, ArrowUp/ArrowLeft back (wrapping), Home/End to the
 * ends; null for other keys or an empty list. `axis` limits the arrows to one direction.
 */
export function stepIndex(current: number, key: string, count: number, axis: 'vertical' | 'horizontal' | 'both' = 'both'): number | null {
  if (count <= 0) return null;
  const fwd = (axis !== 'horizontal' && key === 'ArrowDown') || (axis !== 'vertical' && key === 'ArrowRight');
  const back = (axis !== 'horizontal' && key === 'ArrowUp') || (axis !== 'vertical' && key === 'ArrowLeft');
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  if (fwd) return current < 0 ? 0 : (current + 1) % count;
  if (back) return current < 0 ? count - 1 : (current - 1 + count) % count;
  return null;
}

/**
 * Where Tab goes inside a trap: from the last element Tab wraps to the first, from the first Shift+Tab to the last;
 * focus outside the trap (or on its frame) enters at the start/end. null = let the browser move on.
 */
export function trapTarget(index: number, count: number, shift: boolean): number | null {
  if (count === 0) return null;
  if (index < 0) return shift ? count - 1 : 0;
  if (!shift && index === count - 1) return 0;
  if (shift && index === 0) return count - 1;
  return null;
}
