import { useEffect, useRef, type RefObject } from 'react';

export interface PopoverOptions {
  /** Clicks inside elements matching this selector keep the popover open (e.g. '.context-menu' opened from it). */
  ignore?: string;
  /** Escape typed in an input belongs to the input (it does not close the popover). */
  keepEscapeInInputs?: boolean;
  /**
   * Escape also reaches the page (listener in the bubble phase, no stopPropagation). By default the popover takes it
   * first, so a dialog or panel below stays open.
   */
  passEscape?: boolean;
}

/** True when a pointer-down at `target` lies outside the popover and outside every ignored element. */
export function isOutside(target: Element | null, box: Element | null, ignore?: string): boolean {
  if (!target || !box) return false;
  if (box.contains(target)) return false;
  return !(ignore && target.closest(ignore));
}

/**
 * Popover behaviour (2.18.1, U-5): while `open`, a pointer-down outside `ref` and Escape call `onClose`. One hook for
 * the chips of the AI input (think, tools, image settings), the live sheet and the new-item popover of bases.
 */
export function usePopover(ref: RefObject<HTMLElement | null>, open: boolean, onClose: () => void, opts: PopoverOptions = {}) {
  // The latest callback without re-subscribing on every render (callers often pass an inline function).
  const close = useRef(onClose);
  close.current = onClose;
  const { ignore, keepEscapeInInputs, passEscape } = opts;
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => isOutside(e.target as Element | null, ref.current, ignore) && close.current();
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (keepEscapeInInputs && (e.target as HTMLElement | null)?.closest?.('input, textarea, select')) return;
      if (!passEscape) e.stopPropagation();
      close.current();
    };
    document.addEventListener('pointerdown', away, true);
    document.addEventListener('keydown', key, !passEscape);
    return () => {
      document.removeEventListener('pointerdown', away, true);
      document.removeEventListener('keydown', key, !passEscape);
    };
  }, [open, ref, ignore, keepEscapeInInputs, passEscape]);
}
