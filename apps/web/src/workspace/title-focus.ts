/**
 * Where the focus goes around a note's title (2.15.0): a new note starts in its title, Tab or Enter there goes on
 * into the text – also when the rename gives the note a new editor.
 */

/** Notes whose inline title should start in rename mode when it appears (new notes and items of a base). */
const pendingTitleEdit = new Map<string, { until: number; taken: boolean }>();
export function requestTitleEdit(path: string) {
  pendingTitleEdit.set(path, { until: Date.now() + 10_000, taken: false });
}
/** A title edit waits for this note (or just began): its editor leaves the focus to the title. */
export function titleEditPending(path: string) {
  return treeRenaming.has(path) || (pendingTitleEdit.get(path)?.until ?? 0) > Date.now();
}

/**
 * Entries renamed right now in the file tree (2.18.2): the double click opened the note first, and its editor,
 * mounting a moment later, must not take the focus away from the rename field (that blur would end the rename).
 */
const treeRenaming = new Set<string>();
export function holdTreeRename(path: string, on: boolean) {
  if (on) treeRenaming.add(path);
  else treeRenaming.delete(path);
}
/** Taken by the title when it appears: whether it should start editing (once; the editor may mount around it). */
export function takeTitleEdit(path: string) {
  const p = pendingTitleEdit.get(path);
  if (!p || p.taken || p.until <= Date.now()) return false;
  pendingTitleEdit.set(path, { until: Date.now() + 1000, taken: true });
  return true;
}

/** Notes whose editor takes the focus when it (re)appears. */
const pendingBodyFocus = new Map<string, number>();
export function requestBodyFocus(path: string) {
  pendingBodyFocus.set(path, Date.now() + 5000);
}
export function takeBodyFocus(path: string) {
  const until = pendingBodyFocus.get(path);
  pendingBodyFocus.delete(path);
  return until !== undefined && until > Date.now();
}
