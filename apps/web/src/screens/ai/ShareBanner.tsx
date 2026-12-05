import { ArrowUp, Eye, GitFork } from 'lucide-react';
import { t, type AiChatSummary, type UserSummary } from '@vault/shared';
import { Avatar } from '../../components/ui';
import { forkChat } from './store';

/**
 * The hint over someone else's chat (2.25, preview 5 variant A): "Geteilt von X · nur Ansicht" or "Chat von X im
 * geteilten Ordner „Y“ · nur Ansicht", the live mark (new answers come in by themselves) and "Forken" – the way to ask
 * on with a chat of one's own.
 */
export function ShareBanner({ chat, owner, folder, stay = false }: { chat: Pick<AiChatSummary, 'id'>; owner: UserSummary | null; folder: string | null; stay?: boolean }) {
  const name = owner?.displayName ?? t('Unbekannt');
  return (
    <div className="ai-share-banner" role="status">
      {owner && <Avatar id={owner.id} name={owner.displayName} size={22} version={owner.avatarVersion ?? 0} />}
      <span className="ai-share-text">
        {folder ? (
          <>
            {t('Chat von')} <b>{name}</b> {t('im geteilten Ordner')} <b>{t('„{text}“', { text: folder })}</b> · {t('nur Ansicht')}
          </>
        ) : (
          <>
            {t('Geteilt von')} <b>{name}</b> · {t('nur Ansicht')}
          </>
        )}
      </span>
      <span className="ai-share-live" title={t('Neue Antworten erscheinen von selbst.')}>
        <span className="ai-chat-live" aria-hidden />
        {t('live')}
      </span>
      <button type="button" className="btn small primary" onClick={() => void forkChat(chat.id, undefined, { stay })}>
        <GitFork size={13} /> {t('Forken')}
      </button>
    </div>
  );
}

/** The input of someone else's chat (2.25): greyed out, saying why and how to ask on. */
export function ReadOnlyComposer() {
  return (
    <div className="ai-composer is-readonly" aria-disabled="true">
      <textarea className="ai-input" rows={1} disabled aria-label={t('Nachricht an die KI')} placeholder={t('Nur Ansicht. Forke den Chat, um selbst weiterzufragen.')} />
      <div className="ai-composer-bar">
        <span className="hint">
          <Eye size={13} aria-hidden /> {t('Du liest mit. Neue Antworten erscheinen von selbst.')}
        </span>
        <div className="spacer" />
        <button type="button" className="ai-send" disabled title={t('Senden')} aria-label={t('Senden')}>
          <ArrowUp size={16} />
        </button>
      </div>
    </div>
  );
}
