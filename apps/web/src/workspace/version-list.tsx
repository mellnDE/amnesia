import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import { stepIndex } from '../lib/a11y';

/**
 * Key handler of a listbox whose selection follows the focus: arrows, Home and End choose the row and move the focus
 * there. Returns false for other keys (they go on as usual).
 */
export function listboxKey(e: Pick<KeyboardEvent, 'key' | 'preventDefault'>, selected: number, count: number, select: (i: number) => void, focus: (i: number) => void): boolean {
  const next = stepIndex(selected, e.key, count, 'vertical');
  if (next === null) return false;
  e.preventDefault();
  select(next);
  focus(next);
  return true;
}

/**
 * The versions of a note, the deleted files (2.18.3, Q-187): a listbox with one tab stop – the chosen row – instead of
 * a button per row; arrows, Home and End choose (WAI-ARIA listbox, selection follows focus).
 */
export function VersionListbox<T>({ label, items, selected, onSelect, keyOf, children }: { label: string; items: T[]; selected: number; onSelect: (i: number) => void; keyOf: (item: T) => string | number; children: (item: T, i: number) => ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const stop = selected >= 0 && selected < items.length ? selected : 0;
  const focus = (i: number) => ref.current?.querySelectorAll<HTMLElement>('[role="option"]')[i]?.focus();
  return (
    <div ref={ref} className="version-listbox" role="listbox" aria-label={label} onKeyDown={(e) => listboxKey(e, selected, items.length, onSelect, focus)}>
      {items.map((item, i) => (
        <button key={keyOf(item)} type="button" role="option" aria-selected={i === selected} tabIndex={i === stop ? 0 : -1} className={`version-item ${i === selected ? 'selected' : ''}`} onClick={() => onSelect(i)}>
          {children(item, i)}
        </button>
      ))}
    </div>
  );
}

/**
 * Loads for the row just chosen and hands the answer on only while that row is still the chosen one (2.18.3): with the
 * arrow keys a slow answer for an earlier row must not show after the newer one. Returns the cleanup of an effect.
 */
export function loadLatest<T>(load: () => Promise<T>, apply: (value: T) => void, fail: (e: unknown) => void): () => void {
  let live = true;
  load().then(
    (v) => live && apply(v),
    (e) => live && fail(e),
  );
  return () => {
    live = false;
  };
}
