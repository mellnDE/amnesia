import { joinPath } from '@vault/shared';
import { newNameProblem } from './tree-rename';

/**
 * "Neue Notiz „X“ erstellen" in the quick switcher (2.18.2, Q-22/Q-28): where the note goes and which names are
 * refused before asking the server.
 */

/**
 * Path of the new note. Like Obsidian: a name with a path ("Projekte/Plan") counts from the vault root, a plain name
 * goes to the folder for new notes (vault settings → "Speicherort für neue Notizen").
 */
export function switcherNotePath(input: string, newNoteFolder: string): string {
  const name = input
    .trim()
    .replace(/^\/+|\/+$/g, '')
    .split('/')
    .map((p) => p.trim())
    .filter(Boolean)
    .join('/');
  // A typed extension in any case becomes ".md" (no "Plan.MD.md").
  const file = /\.md$/i.test(name) ? `${name.slice(0, -3)}.md` : `${name}.md`;
  return name.includes('/') ? file : joinPath(newNoteFolder, file);
}

/**
 * Why the note `path` cannot be created (a hint for the switcher), or null when it can. The rules are those of the
 * file tree (tree-rename `newNameProblem`): each folder part of a typed path as a folder name (existing folders are
 * fine), then the note's name in its folder.
 */
export function newNoteProblem(path: string, existing: Iterable<string>): string | null {
  const parts = path.split('/');
  const file = parts.pop() ?? '';
  let folder = '';
  for (const part of parts) {
    const problem = newNameProblem(folder, part, 'folder', []);
    if (problem) return problem;
    folder = joinPath(folder, part);
  }
  return newNameProblem(folder, file.toLowerCase().endsWith('.md') ? file.slice(0, -3) : file, 'note', existing);
}
