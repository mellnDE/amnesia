import { buildToc, withToc } from '@vault/markdown';
import { isMarkdown, textDiffOps, t } from '@vault/shared';
import { api } from '../lib/connection';
import { toast, toastError } from '../lib/store';
import { editorViews, opsToChanges } from './editors';
import type { WorkspaceStore } from './store';

/** Command "Inhaltsverzeichnis einfügen/aktualisieren" (format from the vault settings). */
export async function insertToc(store: WorkspaceStore) {
  const s = store.getState();
  const path = s.activePath();
  if (!path || !isMarkdown(path)) return toast(t('Keine Notiz geöffnet'));
  if (!s.perms.write || s.lockOf(path).write) return toast(t('Keine Schreibrechte'));
  const toc = s.vaultSettings.toc;
  const view = editorViews.get(path);
  try {
    const text = view ? view.state.doc.toString() : await api.readText(s.vault.id, path);
    const entries = buildToc(text, toc);
    if (!entries.length) return toast(t('Keine Überschriften (Ebene {minLevel}–{maxLevel}) gefunden', { minLevel: toc.minLevel, maxLevel: toc.maxLevel }));
    const next = withToc(text, toc, true);
    if (next !== null) {
      if (view) view.dispatch({ changes: opsToChanges(textDiffOps(text, next)), userEvent: 'input.toc' });
      else await api.writeText(s.vault.id, path, next);
    }
    toast(t('Inhaltsverzeichnis mit {length} Einträgen aktualisiert', { length: entries.length }), 'success');
  } catch (e) {
    toastError(e);
  }
}
