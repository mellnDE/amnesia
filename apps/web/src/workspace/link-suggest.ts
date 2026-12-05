import type { EditorView } from '@codemirror/view';
import { ownOutline, type LinkSuggestionSources } from '@vault/editor';
import { isMarkdown, noteTitle, t } from '@vault/shared';
import { api } from '../lib/connection';
import { toast, toastError } from '../lib/store';
import { replaceBlockRef } from './block-ref';
import { createLinkMeta } from './link-meta';
import type { WorkspaceStore } from './store';

/** Shared by all editors: aliases per vault, outlines per note version (2.19, Q-37). */
export const linkMeta = createLinkMeta({ aliases: (v) => api.aliases(v), outline: (v, p) => api.outline(v, p) });
/** Vaults whose aliases were loaded ahead (once each, K4). */
const aliasesPreloaded = new Set<string>();

/**
 * Where an editor's [[ suggestions get aliases, headings and blocks from: the server for other notes (read access and
 * read protection checked there and here), the editor text for the note itself. A new block id for another note is
 * written by the server into its live document (Yjs, versions, write protection – like any edit).
 */
export function linkSuggestions(store: WorkspaceStore, notePath: () => string, view: () => EditorView | null): LinkSuggestionSources {
  // Loaded with the first editor of a vault (B-10): the first "[[" finds them at hand instead of waiting for the
  // server. Once per vault (K4) – typing "[[" refreshes them as before.
  const vaultId = store.getState().vault.id;
  if (!aliasesPreloaded.has(vaultId)) {
    aliasesPreloaded.add(vaultId);
    void linkMeta.aliases(vaultId);
  }
  return {
    getAliases: () => linkMeta.aliases(store.getState().vault.id),
    async getOutline(target) {
      const st = store.getState();
      const path = st.resolver(target, notePath());
      if (!path || !isMarkdown(path)) return null;
      const lock = st.lockOf(path);
      if (lock.read) return null;
      const writable = st.perms.write && !lock.write;
      const own = view();
      // The note itself: from the editor (what is typed right now); a block id goes in with the link.
      // Once per document version: the suggestions ask on every key (a 10 MB note took 200–300 ms each time).
      if (path === notePath() && own) return { path: '', outline: ownOutline(own.state), writable };
      const e = st.entries.get(path);
      const outline = await linkMeta.outline(st.vault.id, path, `${e?.mtime ?? ''}|${e?.size ?? ''}`);
      return { path, outline, writable };
    },
    assignBlockId(path, block, id) {
      const vaultId = store.getState().vault.id;
      const name = noteTitle(path);
      api.setBlockId(vaultId, path, { line: block.line, text: block.text }, id).then(
        (got) => {
          linkMeta.forget(vaultId, path);
          if (got === id) return;
          // The block had an id by then (or this one was taken): the new link follows it – if it is still here.
          const v = view();
          if (v && replaceBlockRef(v, id, got)) toast(t('Der Block hatte schon eine ID – der Link verwendet ^{id}.', { id: got }), 'info');
          else toast(t('Der Block in „{name}“ hat die ID ^{id} – der eingefügte Link auf ^{old} führt ins Leere.', { name, id: got, old: id }), 'error', 8000);
        },
        (e) => {
          linkMeta.forget(vaultId, path);
          // Not written (block changed, note gone, protected): the link points to the note instead of a missing block.
          const v = view();
          const why = e instanceof Error ? e.message : String(e);
          if (v && replaceBlockRef(v, id, null)) toast(t('Block-ID nicht gespeichert ({why}) – der Link zeigt jetzt auf die Notiz „{name}“.', { why, name }), 'error', 8000);
          else toast(t('Block-ID nicht gespeichert ({why}) – der eingefügte Link auf ^{id} führt ins Leere.', { why, id }), 'error', 8000);
        },
      );
    },
  };
}
