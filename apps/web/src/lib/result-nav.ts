import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';

/**
 * Keyboard navigation of search results (2.24, N-02): the start page's search, the archive's and Spotlight. A combobox
 * pattern – the focus stays in the input, the arrow keys move a highlighted option (`aria-activedescendant`), Enter
 * opens it. The results are no tab stops (Tab goes from the input to its buttons and on), so Tab never lands on a gap.
 *
 * Rule for the ends: the input is part of the ring. ↓ from the input takes the first option, ↓ on the last goes back to
 * the input (typing continues there), ↑ from the input takes the last one. Home/End jump to the first/last option
 * while one is highlighted (in the input they keep moving the caret). Hovering highlights the option under the pointer,
 * but only when the pointer really moved – a list scrolled by the keyboard under a resting pointer keeps its choice.
 */

/** The option highlighted after a key (-1 = none, the input). `null`: the key is not one of the list's. */
export function navStep(active: number, count: number, key: string): number | null {
  if (count <= 0) return key === 'ArrowDown' || key === 'ArrowUp' ? -1 : null;
  const at = active >= count ? count - 1 : active;
  switch (key) {
    case 'ArrowDown':
      return at < 0 ? 0 : at >= count - 1 ? -1 : at + 1;
    case 'ArrowUp':
      return at < 0 ? count - 1 : at - 1;
    case 'Home':
      return at < 0 ? null : 0;
    case 'End':
      return at < 0 ? null : count - 1;
    default:
      return null;
  }
}

/**
 * What Enter opens without a highlighted option: a vault whose name matched, else the first note hit – not the vault
 * heading above the hits (R2-F03: "Gamma" + Enter opened the vault instead of the note).
 */
export function firstResult(root: ParentNode | null | undefined): HTMLElement | null {
  return root?.querySelector<HTMLElement>('.vault-row') ?? root?.querySelector<HTMLElement>('.search-hit') ?? root?.querySelector<HTMLElement>('.search-vault-name') ?? null;
}

/** The actionable entries of a result list in visual (DOM) order. */
export const OPTION_SELECTOR = '[role="option"]:not([aria-disabled="true"])';

export interface ResultNav {
  /** Spread onto the element holding the results (it becomes the listbox). */
  listProps: { ref: (node: HTMLElement | null) => void; id: string; role: 'listbox'; 'aria-label': string; onMouseDown: (e: React.MouseEvent) => void; onMouseMove: (e: React.MouseEvent) => void };
  /** Spread onto the input (combobox attributes). */
  inputProps: { role: 'combobox'; 'aria-expanded': boolean; 'aria-controls': string | undefined; 'aria-activedescendant': string | undefined; 'aria-autocomplete': 'list' };
  /** Handles the list's keys in the input's keydown; true when the key was taken (it then is prevented). */
  onKey: (e: { key: string; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; nativeEvent?: { isComposing?: boolean }; preventDefault(): void }) => boolean;
  /** The highlighted option (-1 = none). */
  active: number;
}

/**
 * The highlighted result of a search. `reset` (the query) clears it; `open` tells whether the results are shown.
 */
export function useResultNav(label: string, open: boolean, reset: unknown): ResultNav {
  const base = `rn${useId().replace(/:/g, '')}`;
  const [node, setNode] = useState<HTMLElement | null>(null);
  const [active, setActive] = useState(-1);
  const [activeId, setActiveId] = useState<string | undefined>(undefined);
  const activeRef = useRef(-1);
  activeRef.current = active;
  const scroll = useRef(false);
  const pointer = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    setActive(-1);
  }, [reset, open]);

  const options = useCallback(() => (node ? Array.from(node.querySelectorAll<HTMLElement>(OPTION_SELECTOR)) : []), [node]);

  // Marks the options (ids, aria-selected, the highlight); again whenever the results change (they load, "weitere").
  const sync = useCallback(() => {
    const items = options();
    let at = activeRef.current;
    if (at >= items.length) {
      at = items.length - 1;
      activeRef.current = at;
      setActive(at);
    }
    items.forEach((el, i) => {
      el.id = `${base}-o${i}`;
      el.setAttribute('aria-selected', String(i === at));
      el.classList.toggle('is-active', i === at);
    });
    const id = at >= 0 ? items[at]?.id : undefined;
    setActiveId(id);
    if (at >= 0 && scroll.current) items[at]?.scrollIntoView?.({ block: 'nearest' });
    scroll.current = false;
  }, [options, base]);

  useLayoutEffect(sync, [sync, active]);
  useEffect(() => {
    if (!node || typeof MutationObserver === 'undefined') return;
    let queued = false;
    const mo = new MutationObserver((records) => {
      // Our own attribute changes do not count (only nodes coming and going).
      if (queued || !records.some((r) => r.type === 'childList')) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        sync();
      });
    });
    mo.observe(node, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, [node, sync]);

  const onKey: ResultNav['onKey'] = (e) => {
    if (!open || e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent?.isComposing) return false;
    const items = options();
    if (e.key === 'Enter') {
      const el = activeRef.current >= 0 ? items[activeRef.current] : undefined;
      if (!el) return false;
      e.preventDefault();
      el.click();
      return true;
    }
    if (e.shiftKey && (e.key === 'Home' || e.key === 'End')) return false;
    const next = navStep(activeRef.current, items.length, e.key);
    if (next === null) return false;
    e.preventDefault();
    scroll.current = true;
    pointer.current = null;
    setActive(next);
    return true;
  };

  return {
    listProps: {
      ref: setNode,
      id: `${base}-list`,
      role: 'listbox',
      'aria-label': label,
      // The focus stays in the input (a click on a result must not take it, nor close the start page's search).
      onMouseDown: (e) => {
        if ((e.target as HTMLElement).closest(OPTION_SELECTOR)) e.preventDefault();
      },
      onMouseMove: (e) => {
        const last = pointer.current;
        pointer.current = { x: e.clientX, y: e.clientY };
        if (!last || (last.x === e.clientX && last.y === e.clientY)) return;
        const el = (e.target as HTMLElement).closest<HTMLElement>(OPTION_SELECTOR);
        const i = el ? options().indexOf(el) : -1;
        if (i >= 0 && i !== activeRef.current) setActive(i);
      },
    },
    inputProps: {
      role: 'combobox',
      'aria-expanded': open && !!node,
      'aria-controls': open && node ? `${base}-list` : undefined,
      'aria-activedescendant': open && node ? activeId : undefined,
      'aria-autocomplete': 'list',
    },
    onKey,
    active,
  };
}
