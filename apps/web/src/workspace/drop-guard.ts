/**
 * Files dragged from the desktop onto the workspace (2.18.2, Q-18). Without a handler the browser opens a dropped
 * file itself and the vault is gone. The file tree and the editor take drops themselves; everywhere else (tab bar,
 * ribbon, status bar, sidebar headers, the tree for readers) the drop is refused, and on the empty view
 * ("Keine Datei geöffnet") it uploads the files.
 */

export type DropGuard = 'leave' | 'block' | 'upload';

type Target = { closest?: (selector: string) => unknown; parentElement?: unknown } | null | undefined;

const asElement = (t: Target): { closest: (selector: string) => unknown } | null => {
  if (t && typeof t.closest === 'function') return t as { closest: (selector: string) => unknown };
  const parent = t?.parentElement as Target;
  return parent && typeof parent.closest === 'function' ? (parent as { closest: (selector: string) => unknown }) : null;
};

/** What the window does with a drag over / a drop on `target` that nobody handled before (`defaultPrevented`). */
export function fileDropGuard(o: { types: readonly string[]; defaultPrevented: boolean; target: Target; canWrite: boolean }): DropGuard {
  // Drags inside the app (tree entries, tabs, chats) carry no files and are none of this guard's business.
  if (!o.types.includes('Files') || o.defaultPrevented) return 'leave';
  const el = asElement(o.target);
  // The editor (CodeMirror) handles drops itself, also without calling preventDefault on dragover.
  if (el?.closest('[contenteditable="true"]')) return 'leave';
  // Only the empty view (Welcome) takes uploads, not "Datei wird geladen", locked or unviewable files (same CSS class).
  if (o.canWrite && el?.closest('[data-drop-upload]')) return 'upload';
  return 'block';
}
