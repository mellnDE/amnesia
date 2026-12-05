/**
 * Whether a freshly built editor may take the focus (Tester W4-B): the document loads asynchronously, and meanwhile
 * the palette or another dialog may be open or the user may type elsewhere – the next keys must not land in the note.
 * Rows of the file tree, tabs and buttons give it up (opening a note from there moves on into its text, like Obsidian).
 */
export function mayAutofocus(doc: Pick<Document, 'activeElement' | 'querySelector'>): boolean {
  if (doc.querySelector('.modal-backdrop')) return false;
  const el = doc.activeElement as (Element & { isContentEditable?: boolean }) | null;
  if (!el) return true;
  return !(el.matches('input, textarea, select') || el.isContentEditable);
}
