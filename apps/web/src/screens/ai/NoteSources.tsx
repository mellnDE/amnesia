import { FileText, Folder, Library, Lock } from 'lucide-react';
import { t, tn, type AiMessageDTO, type AiNoteContext, type AiSource } from '@vault/shared';
import { navigate } from '../../lib/router';
import { openSearchHit } from '../../lib/search-jump';
import { quotedList } from './chat-ui';

/**
 * Knowledge of the vaults in a conversation (2.19): the notes and folders a question carried (K1, chips under the
 * question), the notes the vault search found for an answer ("Aus dem Vault", numbered like web sources, K2) and what a
 * folder's knowledge left out (K3). A click opens the note – at the found place for a source.
 */

/** Opens a note of a source at its place (like a search hit). */
export function openNoteSource(s: AiSource) {
  if (!s.note) return;
  openSearchHit(s.note.vaultId, s.note.path, s.note.snippet ?? null);
}

const folderOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

/** What a question carried: note and folder chips; left-out ones say so and do not open. */
export function QuestionNotes({ contexts }: { contexts: AiNoteContext[] | undefined }) {
  if (!contexts?.length) return null;
  return (
    <div className="ai-tl-notes ai-msg-context ai-msg-notes">
      {contexts.map((c) => {
        const out = c.leftOut;
        const why = out === 'protected' ? t('geschützt · ausgelassen') : out === 'budget' ? t('passte nicht mehr · ausgelassen') : out === 'missing' ? t('nicht gefunden') : null;
        const sub = why ?? (c.kind === 'folder' ? `${c.notes?.length ?? 0}${c.moreNotes ? `+${c.moreNotes}` : ''}` : c.cut ? t('gekürzt') : c.vaultName);
        const tip =
          out === 'protected'
            ? t('Geschützt – ging nicht an die KI')
            : c.kind === 'folder'
              ? [
                  t('{path} in „{vault}“', { path: c.path, vault: c.vaultName }),
                  ...(c.notes ?? []).map((n) => `· ${n.title}`),
                  c.protectedNotes ? tn(c.protectedNotes, '1 geschützte Notiz ausgelassen', '{n} geschützte Notizen ausgelassen') : '',
                  c.moreNotes ? tn(c.moreNotes, '1 weitere Notiz passte nicht mehr', '{n} weitere Notizen passten nicht mehr') : '',
                ]
                  .filter(Boolean)
                  .join('\n')
              : t('{path} in „{vault}“ öffnen', { path: c.path, vault: c.vaultName });
        return (
          <button
            key={`${c.vaultId}|${c.kind ?? 'note'}|${c.path}`}
            type="button"
            className={`ai-tl-note ${out ? 'is-left-out' : ''}`}
            title={tip}
            disabled={out === 'protected' || out === 'missing'}
            onClick={() => navigate({ name: 'vault', vaultId: c.vaultId, path: c.kind === 'folder' ? null : c.path })}
          >
            {out === 'protected' ? <Lock size={12} /> : c.kind === 'folder' ? <Folder size={12} /> : <FileText size={12} />}
            <span>{c.title}</span>
            <span className="faint">· {sub}</span>
          </button>
        );
      })}
    </div>
  );
}

/** The notes of an answer: found by the vault search (numbered, "Aus dem Vault") and what the folder's knowledge left out. */
export function NoteSources({ message }: { message: AiMessageDTO }) {
  const notes = (message.extra.sources ?? []).filter((s) => s.note);
  const search = message.extra.vaultSearch;
  const left = message.extra.knowledge?.skipped ?? [];
  const lockedInFolders = message.extra.knowledge?.protectedNotes ?? 0;
  const moreKnown = message.extra.knowledge?.moreNotes ?? 0;
  // Whose knowledge (2.24): the folder's (as before), the chat's own, or both.
  const from = message.extra.knowledge?.from;
  if (!notes.length && !search && !left.length && !lockedInFolders && !moreKnown) return null;
  const queries = search?.queries ?? [];
  return (
    <div className="ai-sources ai-vault-sources">
      {(notes.length > 0 || search) && (
        <div className="ai-sources-note">
          <Library size={13} />
          {notes.length
            ? queries.length
              ? tn(search?.vaults ?? 1, 'Aus dem Vault · gesucht nach {q}', 'Aus {n} Vaults · gesucht nach {q}', { q: quotedList(queries) })
              : t('Aus dem Vault')
            : t('Vault-Wissen: {message}', { message: t(search?.error ?? 'Keine passenden Notizen gefunden') })}
        </div>
      )}
      {notes.length > 0 && (
        <div className="ai-source-list">
          {notes.map((s) => (
            <button key={s.n} type="button" className="ai-source is-note" title={`${s.note!.vaultName}/${s.note!.path}${s.snippet ? `\n\n${s.snippet}` : ''}`} onClick={() => openNoteSource(s)}>
              <span className="ai-source-n">{s.n}</span>
              <span className="ai-source-text">
                <span className="ai-source-title">{s.title}</span>
                <span className="ai-source-host">{[s.note!.vaultName, folderOf(s.note!.path)].filter(Boolean).join(' · ')}</span>
              </span>
            </button>
          ))}
        </div>
      )}
      {/* A fixed hint, the same for every question (S-71: a count of matches told what protected notes hold). */}
      {search?.protectedAreas && (
        <div className="ai-vault-hint faint">
          <Lock size={12} /> {t('Geschützte Bereiche werden nie durchsucht.')}
        </div>
      )}
      {lockedInFolders > 0 && (
        <div className="ai-vault-hint faint">
          <Lock size={12} />{' '}
          {from === 'chat'
            ? tn(lockedInFolders, '1 geschützte Notiz im Wissen des Chats wurde nicht genutzt.', '{n} geschützte Notizen im Wissen des Chats wurden nicht genutzt.')
            : from === 'both'
              ? tn(lockedInFolders, '1 geschützte Notiz im Wissen von Ordner und Chat wurde nicht genutzt.', '{n} geschützte Notizen im Wissen von Ordner und Chat wurden nicht genutzt.')
              : tn(lockedInFolders, '1 geschützte Notiz im Wissen des Ordners wurde nicht genutzt.', '{n} geschützte Notizen im Wissen des Ordners wurden nicht genutzt.')}
        </div>
      )}
      {moreKnown > 0 && (
        <div className="ai-vault-hint faint">
          <Library size={12} />{' '}
          {from
            ? tn(moreKnown, '1 Notiz aus dem Wissen des Chats passte nicht mehr in diese Frage; genommen wurden die passendsten.', '{n} Notizen aus dem Wissen des Chats passten nicht mehr in diese Frage; genommen wurden die passendsten.')
            : tn(moreKnown, '1 Notiz aus dem Wissen des Ordners passte nicht mehr in diese Frage; genommen wurden die passendsten.', '{n} Notizen aus dem Wissen des Ordners passten nicht mehr in diese Frage; genommen wurden die passendsten.')}
        </div>
      )}
      {left.length > 0 && (
        <div className="ai-vault-hint faint" title={left.join('\n')}>
          <Lock size={12} /> {from ? t('Aus dem Wissen des Chats ausgelassen (geschützt oder nicht mehr da): {names}', { names: left.join(', ') }) : t('Aus dem Wissen des Ordners ausgelassen (geschützt oder nicht mehr da): {names}', { names: left.join(', ') })}
        </div>
      )}
    </div>
  );
}
