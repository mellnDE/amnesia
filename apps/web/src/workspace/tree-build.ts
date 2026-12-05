import { useMemo, useSyncExternalStore } from 'react';
import { basename, type TreeEntry } from '@vault/shared';
import { useWorkspace } from './store';
import { loadTreeSort, saveTreeSort, treeComparator, type TreeSort } from './tree-select';

/*
 * The vault's entries as a sorted tree, shared by the file tree and the index view (2.21) so both show the same
 * order: the vault's custom order (Organize MD), the "Struktur" settings and the personal sort order (2.19).
 */

export interface TreeBuildNode {
  entry: TreeEntry;
  name: string;
  children: TreeBuildNode[];
}

const byName = (a: TreeBuildNode, b: TreeBuildNode) => (a.entry.type === b.entry.type ? a.name.localeCompare(b.name, 'de', { numeric: true, sensitivity: 'base' }) : a.entry.type === 'folder' ? -1 : 1);

/**
 * File tree. With Organize MD, folders listed in `order` use that order (shared by all members);
 * entries not in the list follow alphabetically (folders first).
 */
export interface OrderOptions {
  /** Folders before files even in a custom order. */
  foldersFirst: boolean;
  /** Entries without a position: alphabetically at the end or at the start. */
  unsorted: 'end' | 'start';
  /** A personal sort order (2.19): replaces the vault's order. */
  compare?: ((a: TreeBuildNode, b: TreeBuildNode) => number) | null;
}

export function buildTree(entries: Map<string, TreeEntry>, order: Record<string, string[]> | null, opts: OrderOptions = { foldersFirst: false, unsorted: 'end' }): TreeBuildNode[] {
  const root: TreeBuildNode[] = [];
  const folders = new Map<string, TreeBuildNode>();
  const sorted = [...entries.values()].sort((a, b) => a.path.localeCompare(b.path));
  for (const e of sorted) {
    const node: TreeBuildNode = { entry: e, name: basename(e.path), children: [] };
    if (e.type === 'folder') folders.set(e.path, node);
    const parent = e.path.includes('/') ? folders.get(e.path.slice(0, e.path.lastIndexOf('/'))) : null;
    (parent ? parent.children : root).push(node);
  }
  const sortRec = (list: TreeBuildNode[], folder: string) => {
    const custom = order?.[folder];
    if (opts.compare) list.sort(opts.compare);
    else if (custom?.length) {
      const rank = new Map(custom.map((n, i) => [n, i]));
      const unsortedFirst = opts.unsorted === 'start' ? 1 : -1;
      list.sort((a, b) => {
        if (opts.foldersFirst && a.entry.type !== b.entry.type) return a.entry.type === 'folder' ? -1 : 1;
        const ra = rank.get(a.name);
        const rb = rank.get(b.name);
        if (ra !== undefined && rb !== undefined) return ra - rb;
        if (ra !== undefined) return unsortedFirst;
        if (rb !== undefined) return -unsortedFirst;
        return byName(a, b);
      });
    } else list.sort(byName);
    list.forEach((n) => sortRec(n.children, n.entry.path));
  };
  sortRec(root, '');
  return root;
}

/* Personal sort order of the tree (2.19): stored per user and vault, header and tree follow every change. */
const sortListeners = new Set<() => void>();
let sortTick = 0;
const subscribeSort = (fn: () => void) => (sortListeners.add(fn), () => void sortListeners.delete(fn));

/** The sort order this user chose for the vault ('vault' = the vault's own order). */
export function useTreeSort(vaultId: string): TreeSort {
  useSyncExternalStore(subscribeSort, () => sortTick, () => sortTick);
  return loadTreeSort(vaultId);
}

export function setTreeSort(vaultId: string, sort: TreeSort) {
  saveTreeSort(vaultId, sort);
  sortTick++;
  for (const fn of sortListeners) fn();
}

/**
 * The open vault's tree in display order. `organize`: the vault's custom order applies (no personal sort order), so
 * entries can be reordered by dragging.
 */
export function useVaultTree(): { tree: TreeBuildNode[]; organize: boolean } {
  const entries = useWorkspace((s) => s.entries);
  const vaultId = useWorkspace((s) => s.vault.id);
  // Vault setting "Struktur": alphabetical or the custom order (.vault/order.json).
  const structure = useWorkspace((s) => s.vaultSettings.structure);
  // A personal sort order (2.19) replaces the vault's: no reordering by dragging then.
  const sort = useTreeSort(vaultId);
  const compare = useMemo(() => treeComparator(sort), [sort]);
  const organize = structure.sort === 'custom' && !compare;
  const order = useWorkspace((s) => s.order);
  const { foldersFirst, unsorted } = structure;
  const tree = useMemo(
    () => buildTree(entries, organize ? order : null, { foldersFirst, unsorted, compare }),
    [entries, organize, order, foldersFirst, unsorted, compare],
  );
  return { tree, organize };
}
