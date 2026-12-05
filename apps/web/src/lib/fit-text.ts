import { useLayoutEffect, type RefObject } from 'react';

/**
 * Font size (px) that lets a one-line text fit: `max` while it fits, else smaller in proportion (rounded down, never
 * below `min`). `client` is the room, `scroll` the text's width at `current`.
 */
export function fitSize(max: number, min: number, current: number, client: number, scroll: number): number {
  if (scroll <= client || client <= 0 || scroll <= 0) return current;
  return Math.max(min, Math.min(max, Math.floor(current * (client / scroll) * 10) / 10));
}

/**
 * Keeps a one-line text (white-space: nowrap) within its box: starts at the size its CSS gives it and shrinks it until
 * it fits; when the box gets wider (or the text changes) it starts over. Below `min` px the CSS cuts it off.
 */
export function useFitText(ref: RefObject<HTMLElement | null>, key: unknown, min = 16) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let width = -1;
    const fit = () => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      el.style.fontSize = '';
      const max = parseFloat(getComputedStyle(el).fontSize);
      let size = max;
      // Two rounds: glyph widths do not scale quite linearly (hinting, the icon's em box).
      for (let i = 0; i < 3 && el.scrollWidth > el.clientWidth; i++) {
        const next = fitSize(max, min, size, el.clientWidth, el.scrollWidth);
        if (next >= size) break;
        size = next;
        el.style.fontSize = `${size}px`;
      }
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    // Fonts arriving later change the width.
    void document.fonts?.ready.then(() => {
      width = -1;
      fit();
    });
    return () => {
      ro.disconnect();
      el.style.fontSize = '';
    };
  }, [ref, key, min]);
}
