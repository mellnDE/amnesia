import { isMarkdown } from '@vault/shared';
import type { WorkspaceStore } from './store';
import { GRAPH_VIEW, isViewPath } from './view-tabs';

/*
 * 2.20: opening the graph view (tab ":graph") from the ribbon, the commands and bookmarks. A request (local mode for a
 * note) waits here until the view takes it: when the tab mounts, or right away when it is open already.
 */

export interface GraphRequest {
  mode?: 'global' | 'local';
  /** Note the local graph is about (null: the last note opened). */
  center?: string | null;
}

let pending: GraphRequest | null = null;
const listeners = new Set<(r: GraphRequest) => void>();

/** The request waiting for the view (taken once). */
export function takeGraphRequest(): GraphRequest | null {
  const r = pending;
  pending = null;
  return r;
}

/** The mounted view listens for requests while it is open. */
export function onGraphRequest(fn: (r: GraphRequest) => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

/** Opens the graph tab (the one open already, if any); `local`: in the local mode for the open note. */
export function openGraphView(store: WorkspaceStore, opts: { local?: boolean } = {}) {
  const st = store.getState();
  if (opts.local) {
    const p = st.activePath();
    const center = p && !isViewPath(p) && isMarkdown(p) ? p : null;
    pending = { mode: 'local', center };
    if (listeners.size) {
      const r = takeGraphRequest()!;
      for (const l of listeners) l(r);
    }
  }
  st.openFile(GRAPH_VIEW, { newTab: true });
}
