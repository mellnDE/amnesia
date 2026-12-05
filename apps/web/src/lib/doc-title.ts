import { basename, isMarkdown, noteTitle } from '@vault/shared';

/** The browser tab's title (Q-77): the parts from specific to general, "Vault" last. */
export function pageTitle(...parts: (string | null | undefined)[]): string {
  return [...parts.map((p) => p?.trim()).filter(Boolean), 'Vault'].join(' – ');
}

/**
 * Title of the workspace: "<Notiz> – <Vault> – Vault". A note under a protection that is locked, or one that hides its
 * content at all (read lock, also while unlocked), only names the vault – the title lands in the browser's history.
 * `markers` are the protection markers of the tree on the note and its folders: they count before the list of
 * protections has loaded (a marked note without a known protection is treated as locked).
 */
export function workspaceTitle(
  vaultName: string,
  path: string | null,
  lock: { write: boolean; read: boolean; applying: { lockRead?: boolean }[] } | null,
  markers: readonly { lockRead?: boolean }[] = [],
): string {
  const hidden =
    !path || !lock || lock.write || lock.read || lock.applying.some((p) => p.lockRead) || markers.some((m) => m.lockRead) || (markers.length > 0 && lock.applying.length === 0);
  return pageTitle(hidden ? null : isMarkdown(path!) ? noteTitle(path!) : basename(path!), vaultName);
}

/** The tree's protection markers on `path` and the folders above it. */
export function protectionMarkers<M>(entries: ReadonlyMap<string, { protection?: M }>, path: string): M[] {
  const out: M[] = [];
  const parts = path.split('/');
  for (let i = parts.length; i > 0; i--) {
    const m = entries.get(parts.slice(0, i).join('/'))?.protection;
    if (m) out.push(m);
  }
  return out;
}
