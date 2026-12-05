import { compactWidths, tableKey, type TableWidths } from '@vault/shared';
import { api } from '../lib/connection';
import { toastError } from '../lib/store';
import type { WorkspaceStore } from './store';

/**
 * Column widths of Markdown tables (2.32): stored per vault in `.vault/tables.json` (the same for every member), live
 * through the vault's tree document (store `tables`). A width just dragged shows at once (a local value until the
 * store has it); readers may size columns too, but only for themselves and only until the page is left.
 */
const local = new Map<string, TableWidths | null>();
const localKey = (vaultId: string, path: string, key: string) => `${vaultId}\0${path}\0${key}`;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((fn) => fn());

function same(a: TableWidths | null | undefined, b: TableWidths | null | undefined) {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/** The editor's `tableWidths` option for the note at `path()`. */
export function noteTableWidths(store: WorkspaceStore, path: () => string) {
  const stored = (key: string) => store.getState().tables[path()]?.[key] ?? null;
  return {
    get(key: string): TableWidths | null {
      const k = localKey(store.getState().vault.id, path(), key);
      return local.has(k) ? local.get(k)! : stored(key);
    },
    set(key: string, widths: TableWidths | null) {
      const { vault, perms } = store.getState();
      const note = path();
      const k = localKey(vault.id, note, key);
      const w = compactWidths(widths);
      local.set(k, w);
      notify();
      if (!perms.write) return;
      api.setTableWidths(vault.id, note, key, w).catch((e) => {
        // Not stored (no right after all, note gone, too many tables): back to what the vault has.
        local.delete(k);
        notify();
        toastError(e);
      });
    },
    subscribe(fn: () => void): () => void {
      listeners.add(fn);
      const unsub = store.subscribe((s, prev) => {
        if (s.tables === prev.tables) return;
        // The vault has the dragged width now (or another one from someone else): the local value goes.
        const prefix = `${s.vault.id}\0`;
        for (const [k, w] of local) {
          if (!k.startsWith(prefix)) continue;
          const [, note, key] = k.split('\0');
          if (same(s.tables[note]?.[key], w) || !same(prev.tables[note]?.[key], s.tables[note]?.[key])) local.delete(k);
        }
        fn();
      });
      return () => {
        listeners.delete(fn);
        unsub();
      };
    },
  };
}

/**
 * The reading view's tables (2.32, N-1): each in a scrolling box, at the width their cells want (not squeezed to the
 * line), with the stored column widths of this note – tables of embedded notes keep sizing themselves.
 */
export function layoutReadingTables(root: HTMLElement, widths: (key: string) => TableWidths | null) {
  for (const table of root.querySelectorAll<HTMLTableElement>('table')) {
    if (!table.parentElement?.classList.contains('md-table-scroll')) {
      const box = document.createElement('div');
      box.className = 'md-table-scroll';
      table.replaceWith(box);
      box.appendChild(table);
    }
    if (table.closest('.embed-note')) continue;
    const head = table.tHead?.rows[0] ?? table.rows[0];
    if (!head) continue;
    const w = widths(tableKey([...head.cells].map((c) => c.textContent ?? '')));
    for (const row of table.rows) {
      [...row.cells].forEach((cell, c) => {
        const px = w?.[c] ?? null;
        const v = px ? `${px}px` : '';
        cell.style.width = v;
        cell.style.minWidth = v;
        cell.style.maxWidth = v;
      });
    }
  }
}
