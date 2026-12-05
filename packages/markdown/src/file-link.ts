import { basename, dirname, isMarkdown, noteTitle } from '@vault/shared';
import { SCHEME_LIKE, WIKILINK_UNSAFE, encodeHref, relativePath, wikilinkText, type LinkFormat } from './link-update.js';

// The shared encoder of Markdown link targets lives in link-update.ts (Q-172); exported from there through the index.

export interface FileLinkOptions {
  /** The linking note. */
  fromPath: string;
  /** All vault file paths (for the shortest unambiguous name). */
  allPaths: readonly string[];
  /** Vault setting "Format für neue Links". */
  linkFormat: LinkFormat;
  /** Vault setting "[[Wikilinks]] verwenden"; false writes Markdown links. */
  useWikilinks: boolean;
  embed: boolean;
}

/**
 * Link markup for a vault file in the vault's link format, like Obsidian's "New link format":
 * shortest = the name, plus the path only when the name is not unique; relative = path from the note's folder;
 * absolute = full vault path. Notes are linked without ".md" in wikilinks and with it in Markdown links.
 * A name a wikilink cannot carry ("#", "^", "[", "]", "|": `[[C# Grundlagen]]` would be the heading "Grundlagen" of
 * "C") gets a Markdown link with an encoded target instead, as when renaming (Q-69, Q-132).
 */
export function fileLink(path: string, o: FileLinkOptions): string {
  const bang = o.embed ? '!' : '';
  if (o.useWikilinks) {
    const text = wikilinkText(path, o.fromPath, o.allPaths, o.linkFormat);
    if (!WIKILINK_UNSAFE.test(text)) return `${bang}[[${text}]]`;
  }
  let href: string;
  if (o.linkFormat === 'relative') href = relativePath(dirname(o.fromPath), path);
  else if (o.linkFormat === 'absolute') href = path;
  else {
    const lower = basename(path).toLowerCase();
    href = o.allPaths.filter((p) => basename(p).toLowerCase() === lower).length <= 1 ? basename(path) : path;
  }
  const label = o.embed ? '' : isMarkdown(path) ? noteTitle(path) : basename(path);
  // A name that reads like a URL scheme (`Todo:Heute.md`) gets "./" or the vault path with "/" in front (Q-172).
  let target = encodeHref(href);
  if (SCHEME_LIKE.test(target)) target = o.linkFormat === 'relative' ? './' + target : '/' + encodeHref(path);
  return `${bang}[${label.replace(/([[\]])/g, '\\$1')}](${target})`;
}
