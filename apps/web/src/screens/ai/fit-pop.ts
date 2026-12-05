import { useLayoutEffect, type RefObject } from 'react';

/** Space kept to the edge of the window (px). */
const GAP = 12;

/**
 * Keeps a popover that opens at its chip inside the window: on a phone the chips sit in the middle, and a popover
 * aligned to their left edge ran out on the right. Shifts it left (never past the left edge) when it opens.
 * Too tall for the room above the chip (the input in the middle of a new chat, 2.15.0): it opens below when there
 * is more room there, else it scrolls within the room above.
 */
export function useFitInView(ref: RefObject<HTMLElement | null>, open: boolean) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!open || !el) return;
    el.style.left = '';
    el.style.top = '';
    el.style.bottom = '';
    el.style.maxHeight = '';
    el.style.overflowY = '';
    const r = el.getBoundingClientRect();
    // The room is the window, or less where an ancestor clips (the AI panel of a vault inside the editor column,
    // 2.19: with the chips added to its input the tools chip sits further right, and the popover ran under the
    // right sidebar).
    const room = clipBox(el);
    const over = r.right - (room.right - GAP);
    if (over > 0) el.style.left = `${-Math.min(over, Math.max(0, r.left - (room.left + GAP)))}px`;
    const anchor = el.parentElement?.getBoundingClientRect();
    if (r.top >= GAP || !anchor) return;
    const above = anchor.top - 8 - GAP;
    const below = window.innerHeight - anchor.bottom - 8 - GAP;
    el.style.overflowY = 'auto';
    if (below > above) {
      el.style.bottom = 'auto';
      el.style.top = 'calc(100% + 8px)';
      if (r.height > below) el.style.maxHeight = `${below}px`;
    } else el.style.maxHeight = `${above}px`;
  }, [ref, open]);
}

/** The horizontal room left by the nearest ancestor that clips its content (overflow other than visible), within the window. */
function clipBox(el: HTMLElement): { left: number; right: number } {
  let left = 0;
  let right = document.documentElement.clientWidth;
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    if (getComputedStyle(p).overflowX === 'visible') continue;
    const b = p.getBoundingClientRect();
    left = Math.max(left, b.left);
    right = Math.min(right, b.right);
    break;
  }
  return { left, right };
}
