import {
  ErrorValue,
  NULL,
  fromPropertyId,
  toText,
  type BaseConfig,
  type RowContext,
  type SortSpec,
  type Value,
  type ViewResult,
  type editBase,
} from '@vault/bases';
import type { ComponentType } from 'react';
import { t } from '@vault/shared';
import type { PropertyType } from '@vault/shared';
import type { GroupCollapse } from './groups';

/** Note editor for the "New" popover (registered by ViewArea to avoid an import cycle). */
export let NoteEditor: ComponentType<{ path: string; fileId: string }> | null = null;
export function registerNoteEditor(c: ComponentType<{ path: string; fileId: string }>) {
  NoteEditor = c;
}

/** Everything a layout needs from the base view. */
export interface LayoutProps {
  result: ViewResult;
  config: BaseConfig;
  label: (id: string) => string;
  /** The .base definition can be changed. */
  writable: boolean;
  /** Notes can be changed (write permission). */
  canWrite: boolean;
  types: Record<string, PropertyType>;
  /** Changes a property type (.obsidian/types.json). */
  setType: (name: string, type: PropertyType) => void;
  embedded: boolean;
  collapse: GroupCollapse;
  setView: (key: string, value: unknown) => void;
  edit: (fn: Parameters<typeof editBase>[1]) => void;
  /** Applies a text change (see edits.ts) on top of the newest text. */
  apply: (fn: (text: string) => string) => void;
  setCell: (row: RowContext, prop: string, value: unknown) => void;
  setSort: (prop: string, dir: 'ASC' | 'DESC' | 'NONE' | 'TOGGLE') => void;
  setGroupBy: (g: SortSpec | null) => void;
  setGroupOrder: (keys: Value[] | null) => void;
  newItem: (opts?: { props?: Record<string, unknown>; folder?: string; title?: string }) => void;
  openGroupEditor: () => void;
  /** Opens the properties panel with the formula editor (name: formula to focus). */
  editFormula: (name: string | null) => void;
}

/** Value and error of a property for a row (errors never escape into the UI). */
export function cell(row: RowContext, prop: string): { value: Value; error: string | null } {
  try {
    const value = row.getValue(prop) ?? NULL;
    return { value, error: value instanceof ErrorValue ? value.message : null };
  } catch (e) {
    return { value: NULL, error: (e as Error).message };
  }
}

/** View option as number (with default). */
export function numOption(view: Record<string, unknown>, key: string, def: number): number {
  const v = view[key];
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : def;
}

/** Sort list as written into the file. */
export const sortToYaml = (sorts: SortSpec[]) => sorts.map((s) => ({ property: fromPropertyId(s.property), direction: s.direction }));

/* ---------------- table export (copy / CSV) ---------------- */

export function exportTable(result: ViewResult, label: (id: string) => string): { header: string[]; rows: string[][] } {
  const header = result.properties.map(label);
  const rows = result.rows.map((r) =>
    result.properties.map((p) => {
      try {
        const v = r.getValue(p);
        return v === NULL ? '' : v.toString();
      } catch {
        return '';
      }
    }),
  );
  return { header, rows };
}

const csvCell = (s: string) => (/[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
export const toCSV = (t: { header: string[]; rows: string[][] }) => [t.header, ...t.rows].map((r) => r.map(csvCell).join(',')).join('\n');
export const toTSV = (t: { header: string[]; rows: string[][] }) => [t.header, ...t.rows].map((r) => r.map((c) => c.replace(/[\t\n]/g, ' ')).join('\t')).join('\n');
const mdCell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
export const toMarkdownTable = (t: { header: string[]; rows: string[][] }) =>
  [`| ${t.header.map(mdCell).join(' | ')} |`, `| ${t.header.map(() => '---').join(' | ')} |`, ...t.rows.map((r) => `| ${r.map(mdCell).join(' | ')} |`)].join('\n');
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const toHtmlTable = (t: { header: string[]; rows: string[][] }) =>
  `<table><thead><tr>${t.header.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${t.rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;

export { toText };

/** Layout names like Obsidian (German: "Galerie" for cards; the maps plugin is not translated). */
export const VIEW_LABELS: Record<string, () => string> = { table: () => t('Tabelle'), cards: () => t('Galerie'), list: () => t('Liste'), kanban: () => t('Kanban'), map: () => t('Map') };
