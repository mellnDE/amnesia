import { useEffect } from 'react';
import { Undo2, X } from 'lucide-react';
import { t } from '@vault/shared';
import { BACK_MS, dismissBack, goBack, placeOf, useBackTo } from '../lib/back-to';
import { parseRoute } from '../lib/router';

/** "Back to …" at the top centre after a jump to another place; its bar runs down, hovering holds it. */
export function BackToast() {
  const back = useBackTo((s) => s.back);

  // Back at the page left by other means (browser back): nothing to offer any more.
  useEffect(() => {
    if (!back) return;
    const onHash = () => {
      if (placeOf(parseRoute(location.hash)) === back.from) dismissBack();
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [back]);

  if (!back) return null;
  return (
    <div className="back-toast" role="status" key={back.id}>
      <button type="button" className="back-toast-go" onClick={goBack}>
        <Undo2 size={15} /> <span>{t('Zurück zu {name}', { name: back.label })}</span>
      </button>
      <button type="button" className="icon-btn back-toast-close" onClick={dismissBack} title={t('Meldung schließen')} aria-label={t('Meldung schließen')}>
        <X size={14} />
      </button>
      <span className="back-toast-bar" style={{ animationDuration: `${BACK_MS}ms` }} onAnimationEnd={dismissBack} />
    </div>
  );
}
