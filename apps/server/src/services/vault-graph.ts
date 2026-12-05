import { isMarkdown, noteTitle, type TreeEntry, type VaultGraphDTO, type VaultGraphNodeDTO } from '@vault/shared';
import type { Database } from '../db.js';
import type { Hidden, Indexer } from './indexer.js';
import { ATTACHMENT_RE, GHOST, ghostName } from './note-links.js';

/*
 * 2.20: the vault graph of the graph view (tab ":graph"). Notes with their tags and creation time, the links between
 * them, attachments and links without a note. Only what the file tree shows anyway: notes and files of the tree; a
 * read-locked note is a node, but nothing it links to, embeds or is tagged with is revealed (like the backlinks and the
 * local graph).
 */

/** Attachments and ghosts listed at most each (linked ones first): the layout has to handle them in the browser. */
export const VAULT_GRAPH_MAX_FILES = 5000;
export const VAULT_GRAPH_MAX_GHOSTS = 5000;

export function vaultGraph(_db: Database, indexer: Indexer, vaultId: string, tree: ReadonlyMap<string, TreeEntry>, hidden: Hidden): VaultGraphDTO {
  // Notes, tags and resolved links from the indexer's cache per index version (R2-P07); `hidden` applies here.
  const tagsOf = indexer.noteTags(vaultId);
  const notes = new Map<string, VaultGraphNodeDTO>();
  for (const p of [...tagsOf.keys()].sort()) {
    const e = tree.get(p);
    if (!e || e.type !== 'file') continue;
    const node: VaultGraphNodeDTO = { path: p, title: noteTitle(p) };
    if (e.ctime) node.ctime = e.ctime;
    if (hidden(p)) node.locked = true;
    notes.set(p, node);
  }
  for (const [p, n] of notes) {
    if (n.locked) continue;
    for (const tag of tagsOf.get(p) ?? []) {
      const tags = (n.tags ??= []);
      const low = tag.toLowerCase();
      if (!tags.some((t) => t.toLowerCase() === low)) tags.push(tag);
    }
  }

  const edges: [string, string][] = [];
  const fileEdges: [string, string][] = [];
  const ghostEdges: [string, string][] = [];
  const ghosts = new Map<string, { id: string; title: string; target: string }>();
  const linkedFiles = new Set<string>();
  const seen = new Set<string>();
  let truncated = false;
  for (const row of indexer.resolvedLinks(vaultId)) {
    const src = notes.get(row.src);
    // Links *from* read-locked notes would reveal their content.
    if (!src || src.locked) continue;
    const t = row.resolved;
    if (t) {
      if (t === row.src) continue;
      const key = row.src + '\0' + t;
      if (seen.has(key)) continue;
      if (isMarkdown(t)) {
        if (!notes.has(t)) continue;
        seen.add(key);
        edges.push([row.src, t]);
      } else if (tree.get(t)?.type === 'file') {
        seen.add(key);
        fileEdges.push([row.src, t]);
        linkedFiles.add(t);
      }
      continue;
    }
    const name = ghostName(row.target);
    // A missing attachment is no note to create (like the local graph).
    if (!name || ATTACHMENT_RE.test(name)) continue;
    const id = GHOST + name.replace(/\.md$/i, '').toLowerCase();
    if (!ghosts.has(id)) {
      if (ghosts.size >= VAULT_GRAPH_MAX_GHOSTS) {
        truncated = true;
        continue;
      }
      ghosts.set(id, { id, title: name.split('/').pop()!.replace(/\.md$/i, ''), target: name });
    }
    const key = row.src + '\0' + id;
    if (seen.has(key)) continue;
    seen.add(key);
    ghostEdges.push([row.src, id]);
  }

  // Attachments: linked ones first, then the others of the tree (Obsidian shows unlinked attachments as well).
  const others: string[] = [];
  for (const e of tree.values()) if (e.type === 'file' && !isMarkdown(e.path) && !linkedFiles.has(e.path)) others.push(e.path);
  const filePaths = [...[...linkedFiles].sort(), ...others.sort()];
  if (filePaths.length > VAULT_GRAPH_MAX_FILES) truncated = true;
  const listed = new Set(filePaths.slice(0, VAULT_GRAPH_MAX_FILES));
  const files = [...listed].map((p) => {
    const ctime = tree.get(p)?.ctime;
    return ctime ? { path: p, title: p.slice(p.lastIndexOf('/') + 1), ctime } : { path: p, title: p.slice(p.lastIndexOf('/') + 1) };
  });
  return { nodes: [...notes.values()], edges, files, fileEdges: fileEdges.filter(([, f]) => listed.has(f)), ghosts: [...ghosts.values()], ghostEdges, truncated };
}
