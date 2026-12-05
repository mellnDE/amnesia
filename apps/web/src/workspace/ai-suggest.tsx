import { useEffect } from 'react';
import { create } from 'zustand';
import { Loader2, Plus, Sparkles } from 'lucide-react';
import type * as Y from 'yjs';
import { addTag, frontmatterTags } from '@vault/markdown';
import { AI_SUGGEST_TEXT_MAX, isMarkdown, isUntitledName, noteTitle, t, tn, type AiTagSuggestion } from '@vault/shared';
import { api } from '../lib/connection';
import { toast, toastError } from '../lib/store';
import { confirm, type MenuEntry } from '../components/ui';
import { aiActionsFor } from './ai-actions';
import { editorViews } from './editors';
import { editFrontmatter, useLiveText } from './Properties';
import { usePathLock } from './Protection';
import { useWorkspace, useWorkspaceStore, type WorkspaceStore } from './store';

/**
 * Tags and a title suggested for a note (2.19, K5; look K5 of the 2.19 preview): "Tags vorschlagen" in the
 * properties, the note menu and the command palette; the tags come as dashed chips (known ones from the vault,
 * new ones marked) to take one by one or all, the title as a card above the note. Nothing changes without a click;
 * a read-protected note is never offered (its text never goes to a model, the server refuses it too).
 */

export type SuggestKind = 'tags' | 'title';

interface NoteSuggest {
  vaultId: string;
  path: string;
  tags: AiTagSuggestion[] | null;
  title: string | null;
  busy: SuggestKind[];
}

interface SuggestState {
  /** Per file id (stays with a renamed note). */
  byFile: Record<string, NoteSuggest>;
  /** Mounted properties panels per file id: they show the tag chips; without one the card above the note does. */
  panels: Record<string, number>;
}

export const useNoteSuggest = create<SuggestState>(() => ({ byFile: {}, panels: {} }));

const running = new Map<string, AbortController>();

function patch(fileId: string, base: { vaultId: string; path: string }, p: Partial<NoteSuggest>) {
  useNoteSuggest.setState((s) => {
    const cur = s.byFile[fileId] ?? { ...base, tags: null, title: null, busy: [] };
    return { byFile: { ...s.byFile, [fileId]: { ...cur, ...p } } };
  });
}

/** Drops the tag or title suggestions of a note (and stops a running request for them). */
export function dismissSuggest(fileId: string, kind: SuggestKind) {
  running.get(`${fileId}:${kind}`)?.abort();
  useNoteSuggest.setState((s) => {
    const cur = s.byFile[fileId];
    if (!cur) return s;
    const next = { ...cur, [kind]: null, busy: cur.busy.filter((k) => k !== kind) };
    const byFile = { ...s.byFile };
    if (!next.tags && !next.title && !next.busy.length) delete byFile[fileId];
    else byFile[fileId] = next;
    return { byFile };
  });
}

/** Whether tags and a title can be suggested for this note: AI on, a note, may write, not protected. */
export function canSuggest(store: WorkspaceStore, path: string | null): path is string {
  const s = store.getState();
  return !!path && isMarkdown(path) && s.perms.write && !s.lockOf(path).write && aiActionsFor(s, path);
}

/** Asks the model for tags or a title of a note (its live text when open, else the stored one). */
export async function suggestFor(store: WorkspaceStore, path: string, kind: SuggestKind): Promise<void> {
  if (!canSuggest(store, path)) return;
  const s = store.getState();
  const fileId = s.entries.get(path)?.id;
  if (!fileId) return;
  const base = { vaultId: s.vault.id, path };
  let text: string;
  try {
    text = editorViews.get(path)?.state.doc.toString() ?? (await api.readText(base.vaultId, path));
  } catch (e) {
    toastError(e);
    return;
  }
  if (!text.trim()) return void toast(t('Die Notiz ist leer.'), 'info');
  const key = `${fileId}:${kind}`;
  running.get(key)?.abort();
  const ctrl = new AbortController();
  running.set(key, ctrl);
  const busy = (on: boolean) => {
    const cur = useNoteSuggest.getState().byFile[fileId]?.busy ?? [];
    patch(fileId, base, { path, busy: on ? [...new Set([...cur, kind])] : cur.filter((k) => k !== kind) });
  };
  busy(true);
  // An untitled note gets a title with its tags (as in the preview).
  if (kind === 'tags' && isUntitledName(noteTitle(path))) void suggestFor(store, path, 'title');
  try {
    for await (const ev of api.aiTransform({ action: kind, text: text.slice(0, AI_SUGGEST_TEXT_MAX), vaultId: base.vaultId, path }, ctrl.signal)) {
      if (ev.type === 'done') patch(fileId, base, kind === 'tags' ? { tags: ev.tags ?? [] } : { title: ev.text });
      // The server's message in the language of the interface.
      else if (ev.type === 'error') toast(t(ev.message), 'error');
    }
  } catch (e) {
    if (!ctrl.signal.aborted) toastError(e);
  } finally {
    if (running.get(key) === ctrl) {
      running.delete(key);
      busy(false);
    }
  }
}

/** "Tags vorschlagen" / "Titel vorschlagen" for the note menu (empty when not possible). */
export function suggestMenu(store: WorkspaceStore, path: string): MenuEntry[] {
  if (!canSuggest(store, path)) return [];
  return [
    { label: t('Tags vorschlagen'), icon: <Sparkles size={15} />, onClick: () => void suggestFor(store, path, 'tags') },
    { label: t('Titel vorschlagen'), icon: <Sparkles size={15} />, onClick: () => void suggestFor(store, path, 'title') },
  ];
}

/** Takes a suggested title: renames the note after asking (links to it follow, like any rename). */
async function takeTitle(store: WorkspaceStore, fileId: string, path: string, title: string) {
  const ok = await confirm({
    title: t('Notiz umbenennen?'),
    message: t('„{from}“ wird zu „{to}“. Links auf die Notiz werden angepasst.', { from: noteTitle(path), to: title }),
    okLabel: t('Umbenennen'),
  });
  if (!ok) return;
  const to = await store.getState().renameTo(path, title);
  if (to) dismissSuggest(fileId, 'title');
}

/** The note's tags now (live text), to leave out suggestions it has meanwhile. */
const ownTags = (live: string) => new Set(frontmatterTags(live).map((x) => x.toLowerCase()));

/** Dashed chips of the suggested tags; a click adds one to the frontmatter (one Yjs transaction, undo works). */
export function TagSuggestChips({ fileId, text, readOnly }: { fileId: string; text: Y.Text; readOnly: boolean }) {
  const tags = useNoteSuggest((s) => s.byFile[fileId]?.tags ?? null);
  const live = useLiveText(text);
  if (!tags) return null;
  const have = ownTags(live);
  const open = tags.filter((x) => !have.has(x.tag.toLowerCase()));
  if (!open.length) return null;
  return (
    <span className="ai-sugg-chips">
      {open.map((x) => (
        <button
          key={x.tag}
          type="button"
          className={`ai-sugg-chip ${x.known ? '' : 'is-new'}`}
          disabled={readOnly}
          title={x.known ? t('Schon im Vault benutzt – klicken zum Übernehmen') : t('Neuer Tag – klicken zum Übernehmen')}
          aria-label={t('Tag #{tag} übernehmen', { tag: x.tag })}
          onClick={() => editFrontmatter(text, (d) => addTag(d, x.tag))}
        >
          #{x.tag}
          {!x.known && <span className="ai-sugg-new">{t('neu')}</span>}
          <Plus size={13} aria-hidden="true" />
        </button>
      ))}
    </span>
  );
}

/** The line under the chips: how many, how many known, "Alle übernehmen", "Verwerfen" – or that it is working. */
export function TagSuggestBar({ fileId, text, readOnly }: { fileId: string; text: Y.Text; readOnly: boolean }) {
  const entry = useNoteSuggest((s) => s.byFile[fileId]);
  const live = useLiveText(text);
  const busy = !!entry?.busy.includes('tags');
  if (!entry || (!entry.tags && !busy)) return null;
  const have = ownTags(live);
  const open = (entry.tags ?? []).filter((x) => !have.has(x.tag.toLowerCase()));
  if (!busy && !open.length) return null;
  const known = open.filter((x) => x.known).length;
  return (
    <div className="ai-sugg-bar" role="status">
      {busy ? <Loader2 size={13} className="spin" aria-hidden="true" /> : <Sparkles size={13} aria-hidden="true" />}
      <span>{busy ? t('Tags werden vorgeschlagen …') : tn(open.length, '{n} Vorschlag', '{n} Vorschläge') + (known ? ` · ${tn(known, '{n} schon im Vault benutzt', '{n} schon im Vault benutzt')}` : '')}</span>
      <span className="spacer" />
      {!busy && (
        <button type="button" className="link-btn" disabled={readOnly} onClick={() => editFrontmatter(text, (d) => open.forEach((x) => addTag(d, x.tag)))}>
          {t('Alle übernehmen')}
        </button>
      )}
      <button type="button" className="link-btn ai-sugg-dismiss" onClick={() => dismissSuggest(fileId, 'tags')}>
        {busy ? t('Abbrechen') : t('Verwerfen')}
      </button>
    </div>
  );
}

/** Counts a mounted properties panel: while it is there, it shows the tag chips (not the card above the note). */
export function usePanelPresence(fileId: string | undefined) {
  useEffect(() => {
    if (!fileId) return;
    useNoteSuggest.setState((s) => ({ panels: { ...s.panels, [fileId]: (s.panels[fileId] ?? 0) + 1 } }));
    return () => useNoteSuggest.setState((s) => ({ panels: { ...s.panels, [fileId]: Math.max(0, (s.panels[fileId] ?? 1) - 1) } }));
  }, [fileId]);
}

/** The "Tags vorschlagen" button of the properties head. */
export function SuggestTagsButton({ path }: { path: string }) {
  const store = useWorkspaceStore();
  const fileId = useWorkspace((s) => s.entries.get(path)?.id);
  const busy = useNoteSuggest((s) => (fileId ? !!s.byFile[fileId]?.busy.includes('tags') : false));
  // Re-checked with the locks and permissions (they change while the note is open).
  useWorkspace((s) => s.protections);
  useWorkspace((s) => s.perms);
  if (!canSuggest(store, path)) return null;
  return (
    <button type="button" className="btn small ghost ai-sugg-btn" disabled={busy} onClick={() => void suggestFor(store, path, 'tags')}>
      {busy ? <Loader2 size={13} className="spin" /> : <Sparkles size={13} />} {t('Tags vorschlagen')}
    </button>
  );
}

/**
 * Above the note (editor and reading view): the suggested title as a card, and the tag suggestions when no
 * properties panel shows them (a note without frontmatter, properties hidden or as source).
 */
export function NoteSuggestTop({ fileId, path, text }: { fileId: string; path: string; text: Y.Text }) {
  const store = useWorkspaceStore();
  const entry = useNoteSuggest((s) => s.byFile[fileId]);
  const panel = useNoteSuggest((s) => (s.panels[fileId] ?? 0) > 0);
  const perms = useWorkspace((s) => s.perms);
  const lock = usePathLock(path);
  if (!entry) return null;
  const readOnly = !perms.write || lock.write;
  const titleBusy = entry.busy.includes('title');
  // A title the note has (taken, or named so meanwhile) is no suggestion any more.
  const title = entry.title && entry.title !== noteTitle(path) ? entry.title : null;
  const showTags = !panel && (!!entry.tags || entry.busy.includes('tags'));
  if (!title && !titleBusy && !showTags) return null;
  return (
    <div className="ai-sugg-top">
      {(title || titleBusy) && (
        <div className="ai-title-sugg" role="status">
          {titleBusy ? <Loader2 size={14} className="spin accent-icon" aria-hidden="true" /> : <Sparkles size={14} className="accent-icon" aria-hidden="true" />}
          {title ? (
            <span className="ai-title-sugg-text">
              {t('Titelvorschlag:')} <b>{title}</b>
            </span>
          ) : (
            <span className="ai-title-sugg-text">{t('Titel wird vorgeschlagen …')}</span>
          )}
          <span className="spacer" />
          {title && (
            <button type="button" className="btn small primary" disabled={readOnly} onClick={() => void takeTitle(store, fileId, path, title)}>
              {t('Übernehmen')}
            </button>
          )}
          <button type="button" className="btn small ghost" onClick={() => dismissSuggest(fileId, 'title')}>
            {title ? t('Verwerfen') : t('Abbrechen')}
          </button>
        </div>
      )}
      {showTags && (
        <div className="ai-sugg-tags">
          <TagSuggestChips fileId={fileId} text={text} readOnly={readOnly} />
          <TagSuggestBar fileId={fileId} text={text} readOnly={readOnly} />
        </div>
      )}
    </div>
  );
}
