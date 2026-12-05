import { useEffect, useRef, useState } from 'react';
import { startDragGhost } from '../lib/drag-ghost';
import { Link2, Lock, Sparkles } from 'lucide-react';
import { fileLinkIn, placeFileLinks } from '@vault/editor';
import { isMarkdown, locale, t, type SimilarNote, type SimilarNotesDTO } from '@vault/shared';
import { api } from '../lib/connection';
import { toast } from '../lib/store';
import { EmptyState } from '../components/ui';
import { editorViews } from './editors';
import { useWorkspace, useWorkspaceStore } from './store';

/** Reloaded this long after an edit (the index embeds changed notes in the background). */
const REFRESH_MS = 4000;

/**
 * Scores up to this are not shown (B-9): the score is the cosine of two embeddings, ≤ 0.05 means no shared meaning
 * for any embedding model (it showed as "0,00"), while weakly related notes of models with a low baseline still stay.
 */
export const SIMILAR_MIN_SCORE = 0.05;

/** The rows shown: above the minimum score and not just linked ("Verlinken" hides a note at once, B-9). */
export const shownSimilar = (items: SimilarNote[], linked: ReadonlySet<string>) => items.filter((n) => n.score > SIMILAR_MIN_SCORE && !linked.has(n.path));

/** Notes linked from the panel and the answer of the index they were linked from. */
export interface LinkedHere {
  of: SimilarNotesDTO | null;
  paths: ReadonlySet<string>;
}

/**
 * The notes hidden as linked: only while the list is the one they were linked from – the next answer of the index
 * (or another note) shows them again, so a link taken back with Mod+Z does not hide its note for good (B-9 K4).
 */
export const linkedHidden = (linked: LinkedHere, data: SimilarNotesDTO | null): ReadonlySet<string> => (data && linked.of === data ? linked.paths : NO_PATHS);
const NO_PATHS: ReadonlySet<string> = new Set();

/** Plain-text score with two decimals in the UI language ("0,91" / "0.91"). */
export const scoreLabel = (score: number) => score.toLocaleString(locale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * The tab "Ähnliche Notizen" of the right panel (2.19, K4, like Smart Connections; look of the preview): notes close
 * in meaning to the active one, with their score and (for the best) the matching passage. A click opens, dragging into
 * the text puts a link in the vault's link format where it is dropped, "Verlinken" where the cursor is – or at the end
 * of the note when the user did not put it anywhere yet (`placeFileLinks`, B-9).
 */
export function SimilarNotesPanel({ path }: { path: string | null }) {
  const store = useWorkspaceStore();
  const vaultId = useWorkspace((s) => s.vault.id);
  const contentVersion = useWorkspace((s) => s.contentVersion);
  const canWrite = useWorkspace((s) => s.perms.write && !!path && !s.lockOf(path).write);
  const [data, setData] = useState<SimilarNotesDTO | null>(null);
  // Linked from here: hidden at once, until the next answer of the index (the reload after REFRESH_MS).
  const [linked, setLinked] = useState<LinkedHere>({ of: null, paths: new Set() });
  const loaded = useRef<string | null>(null);

  useEffect(() => {
    if (!path || !isMarkdown(path)) {
      setData(null);
      return;
    }
    const key = `${vaultId}\0${path}`;
    const again = loaded.current === key;
    if (!again) setData(null);
    // An answer counts while the panel still shows this note (an edit meanwhile does not drop it).
    const timer = setTimeout(
      () =>
        api
          .similarNotes(vaultId, path, 10)
          .then((r) => loaded.current === key && setData(r))
          .catch(() => loaded.current === key && setData((d) => d ?? { state: 'off', items: [] })),
      again ? REFRESH_MS : 120,
    );
    loaded.current = key;
    return () => clearTimeout(timer);
  }, [vaultId, path, contentVersion]);

  const link = (target: string) => {
    const view = path ? editorViews.get(path) : undefined;
    if (!view || view.state.readOnly) {
      toast(t('Öffne die Notiz im Editor, um einen Link einzufügen.'), 'info');
      return;
    }
    placeFileLinks(view, [fileLinkIn(view.state, target, false)]);
    view.focus();
    setLinked((l) => ({ of: data, paths: new Set([...linkedHidden(l, data), target]) }));
  };

  if (!path || !isMarkdown(path)) return <EmptyState compact icon={<Sparkles size={20} />} title={t('Keine Notiz geöffnet')} />;
  if (!data) return <div className="similar-loading faint">{t('Lädt …')}</div>;
  if (data.state === 'off')
    return <EmptyState compact icon={<Sparkles size={20} />} title={t('Ähnliche Notizen sind nicht eingeschaltet')} hint={t('Der Administrator schaltet sie unter Administration → KI → Ähnliche Notizen ein.')} />;
  if (data.state === 'protected') return <EmptyState compact icon={<Lock size={20} />} title={t('Geschützte Notizen werden nicht indexiert.')} />;
  if (data.state === 'pending') return <EmptyState compact icon={<Sparkles size={20} />} title={t('Diese Notiz ist noch nicht indexiert.')} hint={t('Das geschieht im Hintergrund, kurz nach dem Speichern.')} />;
  const items = shownSimilar(data.items, linkedHidden(linked, data));
  return (
    <>
      <div className="panel-section similar-notes">
        <h4>
          <Sparkles size={12} /> {t('Inhaltlich ähnlich')}
        </h4>
        {items.length === 0 && <div className="faint similar-none">{t('Keine ähnlichen Notizen gefunden.')}</div>}
        {items.map((n, i) => (
          <SimilarRow key={n.path} note={n} first={i === 0} vaultId={vaultId} canLink={canWrite} onOpen={(newTab) => void store.getState().openFile(n.path, { newTab })} onLink={() => link(n.path)} />
        ))}
      </div>
      <div className="hint similar-hint">{t('Bereits verlinkte Notizen sind ausgeblendet. Ziehen in den Text setzt einen Link.')}</div>
    </>
  );
}

function SimilarRow({ note, first, vaultId, canLink, onOpen, onLink }: { note: SimilarNote; first: boolean; vaultId: string; canLink: boolean; onOpen: (newTab: boolean) => void; onLink: () => void }) {
  const pct = Math.round(Math.max(0, Math.min(1, note.score)) * 100);
  const passage = note.heading ? `${note.heading}: ${note.snippet}` : note.snippet;
  return (
    <>
      <div className="similar-row">
        <button
          type="button"
          className="panel-link"
          draggable
          data-preview-path={note.path}
          title={passage ? `${note.path}\n${passage}` : note.path}
          onClick={(e) => onOpen(e.metaKey || e.ctrlKey)}
          onDragStart={(e) => {
            // Like a note dragged out of the file tree: the editor links it where it is dropped.
            e.dataTransfer.setData('application/x-vault-path', note.path);
            e.dataTransfer.setData('application/x-vault-type', 'file');
            e.dataTransfer.setData('application/x-vault-id', vaultId);
            e.dataTransfer.setData('text/plain', `[[${note.title}]]`);
            e.dataTransfer.effectAllowed = 'copyLink';
            startDragGhost(e, e.currentTarget);
          }}
        >
          <span className="t">{note.title}</span>
        </button>
        <span className="similar-bar" aria-hidden="true">
          <span style={{ width: `${pct}%` }} />
        </span>
        <span className="similar-val" aria-label={t('Ähnlichkeit {n}', { n: scoreLabel(note.score) })}>
          {scoreLabel(note.score)}
        </span>
        {canLink && (
          <button type="button" className="icon-btn similar-link" title={t('Verlinken')} aria-label={t('{title} verlinken', { title: note.title })} onClick={onLink}>
            <Link2 size={14} />
          </button>
        )}
      </div>
      {first && note.snippet && <div className="similar-snippet">{t('„{text}“', { text: note.snippet })}</div>}
    </>
  );
}
