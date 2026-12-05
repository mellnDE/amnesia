/**
 * The cells of a base table follow their column heads while a column is dragged (2.25.1, Gegenprüfung A, AV-05): one
 * stylesheet per table with an `nth-child` rule per shifted column – a long table costs one write, not one per cell.
 * Data and summary rows only (a group heading spans all columns). Pure, tested in apps/web/test/reorder-2251.test.ts.
 */

export const COLUMN_SLIDE = 'transform .2s cubic-bezier(.2, .8, .2, 1)';

/** The cells of column `n` (1-based) of the table with `data-cols="<scope>"`. */
export const columnCells = (scope: string, n: number, tail = '') =>
  `table[data-cols="${scope}"] > :is(tbody, tfoot) > :is(tr[data-path], tr.base-summary-row) > td${n ? `:nth-child(${n})` : ''}${tail}`;

const GAP =
  'background: color-mix(in srgb, var(--accent) 8%, var(--bg-secondary)) !important; color: transparent; box-shadow: inset 1.5px 0 0 color-mix(in srgb, var(--accent) 50%, transparent), inset -1.5px 0 0 color-mix(in srgb, var(--accent) 50%, transparent);';

/**
 * During a drag: each column's cells take the `transform` of its head, the dragged column (`gap`) looks like the gap
 * of its head; `slide` lets the cells glide like the heads (off with reduced motion).
 */
export function columnDragCss(scope: string, heads: readonly { transform: string; gap: boolean }[], slide: boolean): string {
  const rules: string[] = [];
  if (slide) rules.push(`${columnCells(scope, 0)} { transition: ${COLUMN_SLIDE}; }`);
  heads.forEach((h, i) => {
    if (h.transform) rules.push(`${columnCells(scope, i + 1)} { transform: ${h.transform}; }`);
    if (h.gap) rules.push(`${columnCells(scope, i + 1)} { ${GAP} }`, `${columnCells(scope, i + 1, ' > *')} { visibility: hidden; }`);
  });
  return rules.join('\n');
}

/** The first frame of the FLIP after a drop: each column's cells start `dx` away from their new place. */
export function columnFlipCss(scope: string, dxs: readonly number[]): string {
  return dxs
    .map((dx, i) => (Math.abs(dx) < 0.5 ? '' : `${columnCells(scope, i + 1)} { transform: translate(${dx}px, 0px); transition: none; }`))
    .filter(Boolean)
    .join('\n');
}
