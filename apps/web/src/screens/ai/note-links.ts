import { noteTitle, type AiSourceNote } from '@vault/shared';

/**
 * The note a wikilink of an answer names (2.19, K2/K3), among the notes the answer knows (its sources, the folder's
 * knowledge): the path with or without `.md`, else – like Obsidian – the name (shortest path wins). Case-insensitive;
 * `#Überschrift` and `|Alias` are ignored. Null when none fits (the link stays plain text).
 */
export function resolveNoteLink(target: string, known: AiSourceNote[]): AiSourceNote | null {
  const raw = target.split('|')[0].split('#')[0].trim().replace(/^\/+/, '');
  if (!raw) return null;
  const fold = (s: string) => s.toLocaleLowerCase().normalize('NFC');
  const want = fold(raw.replace(/\.md$/i, ''));
  const byPath = known.find((n) => fold(n.path.replace(/\.md$/i, '')) === want);
  if (byPath) return byPath;
  const name = want.split('/').pop() ?? want;
  return [...known].filter((n) => fold(noteTitle(n.path)) === name).sort((a, b) => a.path.split('/').length - b.path.split('/').length)[0] ?? null;
}
