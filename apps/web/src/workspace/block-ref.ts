import type { EditorView } from '@codemirror/view';

/**
 * Points the links to `#^from` (just inserted, a random id) at `#^to` instead – or, with `to` null, at the note itself
 * (`[[Ziel#^x]]` → `[[Ziel]]`, `[Ziel > ^x](Ziel.md#^x)` → `[Ziel](Ziel.md)`). Returns how many links it changed.
 */
export function replaceBlockRef(view: Pick<EditorView, 'state' | 'dispatch'>, from: string, to: string | null): number {
  const text = view.state.doc.toString();
  const id = from.replace(/[^A-Za-z0-9-]/g, '');
  if (!id) return 0;
  const changes: { from: number; to: number; insert: string }[] = [];
  let links = 0;
  for (const m of text.matchAll(new RegExp(`#\\^${id}(?![A-Za-z0-9-])`, 'g'))) {
    links++;
    if (to) changes.push({ from: m.index! + 2, to: m.index! + 2 + id.length, insert: to });
    else changes.push({ from: m.index!, to: m.index! + 2 + id.length, insert: '' });
  }
  // The label a Markdown link got ("Ziel > ^x").
  for (const m of text.matchAll(new RegExp(` > \\^${id}(?=\\])`, 'g'))) changes.push({ from: m.index!, to: m.index! + m[0].length, insert: to ? ` > ^${to}` : '' });
  if (changes.length) view.dispatch({ changes, userEvent: 'input.complete' });
  return links;
}
