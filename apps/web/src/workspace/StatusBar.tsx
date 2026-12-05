import { useSyncExternalStore } from 'react';
import { useSettings } from '../lib/settings';
import { Lock } from 'lucide-react';
import { isMarkdown, t } from '@vault/shared';
import { selectionStatLabel, wordStatLabel } from './word-stats';
import { useActiveDocInfo } from './ViewArea';
import { useWorkspace } from './store';
import { SaveErrorBadge } from './save-error';

const STATUS_LABEL = { get connected() {
    return t('Verbunden');
  }, get connecting() {
    return t('Verbinde …');
  }, get offline() {
    return t('Offline – Änderungen werden lokal gespeichert');
  } } as const;
const STATUS_COLOR = { connected: 'var(--success)', connecting: 'var(--warning)', offline: 'var(--danger)' } as const;

export function StatusBar() {
  const sync = useWorkspace((s) => s.sync);
  const perms = useWorkspace((s) => s.perms);
  const path = useWorkspace((s) => s.tabs[s.active]?.path ?? null);
  // A note over the size limit opens no editor: no counts of its own, not those of the note before (R2-U).
  const tooLarge = useWorkspace((s) => (path ? !!s.entries.get(path)?.tooLarge : false));
  const ws = useSettings((s) => s.settings.wordStats);
  const status = useSyncExternalStore((cb) => sync.subscribe(cb), () => sync.status);
  // The server could not store an open note (Q-65): "connected" alone would claim all is well.
  const saveError = useSyncExternalStore((cb) => sync.subscribe(cb), () => sync.saveError());
  const online = useSyncExternalStore(
    (cb) => sync.subscribe(cb),
    () => new Set(sync.presence().map((p) => p.userId)).size,
  );
  const { words, chars, selWords, pending } = useActiveDocInfo();
  // Word statistics (settings → Wortstatistik); with a selection its words of the note's (Q-78).
  const stat = selWords > 0 ? selectionStatLabel(selWords, words) : wordStatLabel(ws.statusBar, words, chars, ws.wordsPerMinute);

  return (
    <div className="statusbar" role="status">
      <span title={STATUS_LABEL[status]}>
        <span className="status-dot" style={{ background: STATUS_COLOR[status] }} />
        <span className="hide-mobile">{STATUS_LABEL[status]}</span>
        {/* Phones: a word next to the dot, not only its colour (Q-189). */}
        {status === 'offline' && <span className="mobile-only">{t('Offline')}</span>}
      </span>
      {/* Short, also on phones; the sentence is the tooltip and opens as a notice on a tap (Q-180/Q-189). */}
      {saveError && <SaveErrorBadge message={saveError} />}
      {online > 1 && <span>{online} {t('online')}</span>}
      {!perms.write && (
        <span className="row" style={{ gap: 4 }}>
          <Lock size={11} /> {t('Nur lesen')}
        </span>
      )}
      <span className="spacer" />
      {path && isMarkdown(path) && ws.statusBar !== 'off' &&
        (tooLarge ? (
          // Over the edit limit: a hint instead of counts (R2-U09).
          <span className="word-stats faint" data-too-large="">{t('Zu groß für die Statistik')}</span>
        ) : (
          // Hidden while the note loads (BV-06b): "0 Wörter" turning into its count moved it sideways.
          <span className="word-stats" style={pending ? { visibility: 'hidden' } : undefined}>
            {stat}
          </span>
        ))}
    </div>
  );
}
