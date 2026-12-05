import { Copy, Link2 } from 'lucide-react';
import { atxHeading, encodeHref, fileLink, type LinkFormat } from '@vault/markdown';
import { bodyOffset, isMarkdown, t } from '@vault/shared';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';
import { routeHref } from '../lib/router';
import { toast } from '../lib/store';
import type { MenuItem } from '../components/ui';
import type { WorkspaceStore } from './store';

/**
 * "Link kopieren" (Q-81): one submenu in the file tree, on tabs and in the note header – the path, the internal link
 * in the vault's link format and the app's address.
 */

const IMAGE_RE = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i;

/** Heading text as Obsidian links it: without the characters a link cannot hold. */
export function linkableHeading(text: string): string {
  return text
    .replace(/[#|^[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The heading of a Markdown line ("## Teil" → "Teil"), null for other lines. */
export function headingOfLine(line: string): string | null {
  // Without a regular expression (S-68: the former one took cubic time on long runs of spaces).
  const m = atxHeading(line);
  return m ? linkableHeading(m.text) || null : null;
}

/**
 * The heading at `pos` in the editor (Q-81: "Link zur Überschrift kopieren"): only a real heading of the parsed
 * Markdown – not a "#" line in a code block or in the frontmatter.
 */
export function headingAt(state: EditorState, pos: number): string | null {
  const line = state.doc.lineAt(pos);
  if (!line.text.trimStart().startsWith('#') || line.from < bodyOffset(state.doc.toString())) return null;
  let found = false;
  // Parsed up to this line also when the editor's background parser is behind (under load the menu missed headings).
  (ensureSyntaxTree(state, line.to, 200) ?? syntaxTree(state)).iterate({
    from: line.from,
    to: line.to,
    enter: (n) => {
      if (/^ATXHeading[1-6]$/.test(n.name) && n.from >= line.from && n.from <= line.to) found = true;
      return !found;
    },
  });
  return found ? headingOfLine(line.text.trimStart()) : null;
}

/**
 * Internal link to `path` (optionally to a heading in it) in the vault's link format: `[[Notiz]]`, `[[Notiz#Teil]]`,
 * images as embed `![[bild.png]]`; Markdown links when the vault does not use wikilinks. Relative links count from `from`.
 */
export function internalLink(path: string, o: { from: string; allPaths: readonly string[]; linkFormat: LinkFormat; useWikilinks: boolean; heading?: string | null }): string {
  const embed = IMAGE_RE.test(path) && !o.heading;
  const link = fileLink(path, { fromPath: o.from, allPaths: o.allPaths, linkFormat: o.linkFormat, useWikilinks: o.useWikilinks, embed });
  if (!o.heading) return link;
  // A wikilink – unless the name needs a Markdown link (`C# Grundlagen`, Q-132).
  if (link.endsWith(']]')) return link.replace(/\]\]$/, `#${o.heading}]]`);
  // [Notiz](Notiz.md) → [Notiz > Teil](Notiz.md#Teil)
  return link.replace(/^\[(.*)\]\((.*)\)$/, (_m, label: string, href: string) => `[${label} > ${o.heading!.replace(/([[\]])/g, '\\$1')}](${href}#${encodeHref(o.heading!)})`);
}

/** The app's address of a file (opens the vault at it). */
export function appLink(vaultId: string, path: string): string {
  return new URL(routeHref({ name: 'vault', vaultId, path }), location.href).href;
}

/** Internal link to `path` in the link format of the open vault (relative to the open note). */
export function internalLinkIn(store: WorkspaceStore, path: string, heading?: string | null): string {
  const st = store.getState();
  const active = st.activePath();
  const { linkFormat, useWikilinks } = st.vaultSettings.files;
  return internalLink(path, { from: active && isMarkdown(active) ? active : path, allPaths: st.files, linkFormat, useWikilinks, heading });
}

/** Text into the clipboard (fallback for browsers without async clipboard permission); true when it worked. */
export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Fallback for browsers without async clipboard permission.
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

const copy = (text: string, done: string) => void copyText(text).then((ok) => ok && toast(done, 'success'));

/** The "Link kopieren" submenu for a file; a folder has neither an internal link nor an app address: "Pfad kopieren". */
export function copyLinkMenu(store: WorkspaceStore, path: string, opts: { folder?: boolean } = {}): MenuItem {
  if (opts.folder) return { label: t('Pfad kopieren'), icon: <Copy size={15} />, onClick: () => copy(path, t('Pfad kopiert')) };
  const vaultId = store.getState().vault.id;
  return {
    label: t('Link kopieren'),
    icon: <Link2 size={15} />,
    items: [
      { label: t('Pfad'), icon: <Copy size={15} />, onClick: () => copy(path, t('Pfad kopiert')) },
      { label: t('Interner Link'), icon: <Link2 size={15} />, onClick: () => copy(internalLinkIn(store, path), t('Link kopiert')) },
      { label: t('App-Link'), icon: <Link2 size={15} />, onClick: () => copy(appLink(vaultId, path), t('Link kopiert')) },
    ],
  };
}
