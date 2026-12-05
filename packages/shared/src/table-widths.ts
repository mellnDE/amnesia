import { z } from 'zod';

/**
 * Column widths of Markdown tables (2.32). Markdown has no place for them, so they live in the vault's own folder
 * (`.vault/tables.json`) and are the same for every member, like the custom file order:
 *
 *   { "<note path>": { "<table key>": [px | null, …] } }
 *
 * A table is known by its header (the rendered text of the header cells), not by its position in the note: a table
 * added above another keeps the widths of both, columns renamed or reordered start out automatic again (a new key).
 * Two tables with the same header in one note share their widths. `null` = the column sizes itself.
 */
export const VAULT_TABLES_FILE = '.vault/tables.json';

/** Width limits of one column in px (a column dragged smaller stops at the minimum). */
export const TABLE_COL_MIN = 40;
export const TABLE_COL_MAX = 2400;
/** Bounds of the file: notes, tables per note, columns per table. */
export const TABLES_MAX_NOTES = 5000;
export const TABLES_PER_NOTE = 50;
export const TABLE_MAX_COLS = 100;

export type TableWidths = (number | null)[];
/** note path → table key → widths. */
export type VaultTables = Record<string, Record<string, TableWidths>>;

const KEY_RE = /^h[0-9a-z]{1,8}:\d{1,3}$/;

/** FNV-1a (32 bit): short, stable, no crypto needed – the key only has to tell headers apart within one note. */
function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** The key of a table from the text of its header cells (as shown, whitespace collapsed). */
export function tableKey(headers: string[]): string {
  const norm = headers.map((h) => h.replace(/\s+/g, ' ').trim());
  return `h${fnv1a(norm.join('␟')).toString(36)}:${norm.length}`;
}

export function isTableKey(key: string): boolean {
  return KEY_RE.test(key);
}

const widthSchema = z.number().int().min(TABLE_COL_MIN).max(TABLE_COL_MAX).nullable();

/** PUT /vaults/:id/tables – one table's widths; `null` or only automatic columns removes the entry. */
export const tableWidthsSchema = z
  .object({
    path: z.string().min(1).max(1000),
    key: z.string().regex(KEY_RE),
    widths: z.array(widthSchema).max(TABLE_MAX_COLS).nullable(),
  })
  .strict();

/** The widths to store: trailing automatic columns dropped, nothing at all when every column is automatic. */
export function compactWidths(widths: TableWidths | null | undefined): TableWidths | null {
  if (!widths) return null;
  const out = widths.slice(0, TABLE_MAX_COLS).map((w) => (typeof w === 'number' && Number.isFinite(w) ? Math.min(TABLE_COL_MAX, Math.max(TABLE_COL_MIN, Math.round(w))) : null));
  while (out.length && out[out.length - 1] === null) out.pop();
  return out.length ? out : null;
}

/** A read `.vault/tables.json` (hand-edited, synced, broken): only well-formed entries within the bounds survive. */
export function cleanVaultTables(raw: unknown): VaultTables {
  const out: VaultTables = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  let notes = 0;
  for (const [path, tables] of Object.entries(raw as Record<string, unknown>)) {
    if (notes >= TABLES_MAX_NOTES) break;
    if (!path || path.length > 1000 || !tables || typeof tables !== 'object' || Array.isArray(tables)) continue;
    const entry: Record<string, TableWidths> = {};
    let n = 0;
    for (const [key, widths] of Object.entries(tables as Record<string, unknown>)) {
      if (n >= TABLES_PER_NOTE) break;
      if (!isTableKey(key) || !Array.isArray(widths)) continue;
      const w = compactWidths(widths as TableWidths);
      if (!w) continue;
      entry[key] = w;
      n++;
    }
    if (n) {
      out[path] = entry;
      notes++;
    }
  }
  return out;
}
