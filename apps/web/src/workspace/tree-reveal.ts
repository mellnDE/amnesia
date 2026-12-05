import { useSyncExternalStore } from 'react';
import type { WorkspaceStore } from './store';

/**
 * Requests to the file tree from elsewhere (2.18.2): "Im Dateibaum zeigen" (Q-19) opens the parent folders, scrolls
 * to the entry, marks and focuses it; "Alle einklappen" (Q-27) closes every folder, "Alle aufklappen" (2.24) opens
 * them all. A request made before the tree is there (vault still loading) waits for it.
 */
export type TreeCommand = { kind: 'reveal'; path: string } | { kind: 'collapse' } | { kind: 'expand' };

const listeners = new Set<(c: TreeCommand) => void>();
let pending: TreeCommand | null = null;

export function sendTreeCommand(c: TreeCommand) {
  if (!listeners.size) pending = c;
  for (const l of listeners) l(c);
}

/** The tree listens (one at a time in practice); a request that waited is handed over at once. */
export function onTreeCommand(fn: (c: TreeCommand) => void): () => void {
  listeners.add(fn);
  if (pending) {
    const c = pending;
    pending = null;
    fn(c);
  }
  return () => void listeners.delete(fn);
}

/** Called before the tree shows an entry (2.19: the sidebar's "Dateien" tab comes to the front). */
export const beforeReveal = new Set<() => void>();

/** "Im Dateibaum zeigen": the left sidebar opens and the tree shows the entry. */
export function revealInTree(store: WorkspaceStore, path: string) {
  store.getState().setLeft(true);
  for (const fn of beforeReveal) fn();
  sendTreeCommand({ kind: 'reveal', path });
}

export const collapseTree = () => sendTreeCommand({ kind: 'collapse' });
export const expandTree = () => sendTreeCommand({ kind: 'expand' });

/**
 * Whether a folder of the tree shows open (2.24): the tree reports it, the header's button follows it ("Alle
 * einklappen" while one is open, else "Alle aufklappen").
 */
let anyOpen = false;
const openListeners = new Set<() => void>();
export function setTreeAnyOpen(open: boolean) {
  if (open === anyOpen) return;
  anyOpen = open;
  for (const l of openListeners) l();
}
const subscribeOpen = (fn: () => void) => (openListeners.add(fn), () => void openListeners.delete(fn));
export const useTreeAnyOpen = () => useSyncExternalStore(subscribeOpen, () => anyOpen, () => anyOpen);
