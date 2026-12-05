import { AlertTriangle } from 'lucide-react';
import { t } from '@vault/shared';
import { toast } from '../lib/store';

/** Shows the full text of a failed save as a notice; `toast()` merges it with the same one still on screen (Q-180). */
export function showSaveError(message: string) {
  toast(message, 'error', 10_000);
}

/**
 * Short hint "Nicht gespeichert" for a failed save (2.18.3, Q-180/Q-189): in the note header (on phones the symbol
 * only) and in the status bar. The long sentence is its tooltip and opens as a notice on a click or tap, so the note
 * name stays visible and the sentence stands in one place only.
 */
export function SaveErrorBadge({ message, iconOnlyOnPhones }: { message: string; iconOnlyOnPhones?: boolean }) {
  return (
    <button type="button" className="save-error-badge" title={message} aria-label={t('Nicht gespeichert')} onClick={() => showSaveError(message)}>
      <AlertTriangle size={12} aria-hidden="true" />
      <span className={iconOnlyOnPhones ? 'hide-mobile' : undefined}>{t('Nicht gespeichert')}</span>
    </button>
  );
}
