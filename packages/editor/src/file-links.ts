import { extname } from '@vault/shared';
import { IMAGE_EXTENSIONS, fileLink } from '@vault/markdown';

// The link format itself lives in @vault/markdown (the server writes links too).
export { encodeHref, fileLink, type FileLinkOptions } from '@vault/markdown';

/** Files Obsidian shows inline when embedded (dropped/pasted attachments become `![[…]]`). */
const EMBED_EXTENSIONS = [...IMAGE_EXTENSIONS, 'pdf', 'mp3', 'wav', 'm4a', 'ogg', 'flac', 'webm', 'mp4', 'mov', 'mkv', 'ogv'];

export const isImagePath = (path: string) => IMAGE_EXTENSIONS.includes(extname(path));
/** Whether an attachment dropped or pasted from outside is embedded (like Obsidian) rather than linked. */
export const isEmbeddable = (path: string) => EMBED_EXTENSIONS.includes(extname(path));

/** Fallback without vault settings: `![[name]]` / `[[Note]]` (a Markdown link for names a wikilink cannot carry, Q-132). */
export function defaultFileLink(path: string, embed: boolean): string {
  return fileLink(path, { fromPath: '', allPaths: [], linkFormat: 'shortest', useWikilinks: true, embed });
}

/**
 * Text that inserts `links` between `before` and `after` (the characters next to the insertion): several links go
 * on their own lines, and a space keeps a link off a word it would otherwise stick to.
 */
export function linkInsertText(links: string[], before: string, after: string): string {
  let text = links.join('\n');
  if (before && !/\s/.test(before)) text = ' ' + text;
  if (after && !/\s/.test(after)) text += ' ';
  return text;
}
