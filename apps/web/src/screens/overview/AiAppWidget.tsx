import { lazy, Suspense, useEffect, useState } from 'react';
import { LayoutGrid } from 'lucide-react';
import { ApiError } from '@vault/api-client';
import { t, type AiAppDTO, type WidgetConfig } from '@vault/shared';
import { api } from '../../lib/connection';
import { navigate } from '../../lib/router';

// The renderers (views, sandbox frame) load only when such a widget is on the start page.
const AiAppBody = lazy(() => import('../ai/apps/AiAppView'));

type Load = { app: AiAppDTO } | { error: string; gone?: boolean } | null;

/**
 * A view or mini app of "Meine Apps" on the start page (2.20, extra 3). Same app and state as in the gallery; mini apps
 * run only in the sandbox. A deleted app leaves a small hint.
 */
export function AiAppWidget({ cfg }: { cfg: WidgetConfig<'aiApp'> }) {
  const id = cfg.appId;
  // Always read fresh: the gallery may have changed its state or title meanwhile (a view starts with its state once).
  const [state, setState] = useState<Load>(null);
  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    api.aiApp(id).then(
      (app) => !cancelled && setState({ app }),
      (e) => {
        if (cancelled) return;
        if (e instanceof ApiError && e.status === 404) setState({ error: t('App nicht mehr vorhanden'), gone: true });
        else setState({ error: (e as Error).message || t('Nicht verfügbar') });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [id]);
  if (!id || (state && 'gone' in state && state.gone)) return <div className="widget-notice faint">{t('App nicht mehr vorhanden')}</div>;
  if (state === null) return <div className="faint small">{t('Lädt …')}</div>;
  if ('error' in state) return <div className="widget-notice faint">{state.error}</div>;
  const app = state.app;
  return (
    <div className="ai-app-widget">
      <button className="widget-title link-title" onClick={() => navigate({ name: 'ai', chatId: null, apps: true, appId: app.id })} title={t('In „Meine Apps“ öffnen')}>
        <LayoutGrid size={14} /> {app.title}
      </button>
      <Suspense fallback={<div className="faint small">{t('Lädt …')}</div>}>
        <AiAppBody app={app} />
      </Suspense>
    </div>
  );
}
