import { AlertTriangle } from 'lucide-react';
import { t } from '@vault/shared';
import type { visionWarning } from './chat-ui';

/**
 * A picture for a model that does not see pictures (2.18.2, Q-46): the line under the attachments with a model that
 * would see it. The live region is always there (screen readers only announce changes of a region they know); it is
 * filled when there is something to say.
 */
export function VisionWarning({ warning, onSwitch }: { warning: ReturnType<typeof visionWarning>; onSwitch: (modelId: string) => void }) {
  return (
    <div className="ai-vision-warning" role="status">
      {warning && (
        <>
          {/* The sign and the text as one piece: the sign stays with the first line, the text wraps (Q-60). */}
          <span className="ai-vision-text">
            <AlertTriangle size={13} aria-hidden="true" />
            <span>{t('{model} sieht keine Bilder – das Bild wird nicht beachtet.', { model: warning.model.name })}</span>
          </span>
          {warning.alternative && (
            <button type="button" className="btn small" onClick={() => onSwitch(warning.alternative!.id)}>
              {t('Zu {model} wechseln', { model: warning.alternative.name })}
            </button>
          )}
        </>
      )}
    </div>
  );
}
