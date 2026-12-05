import { useEffect, useMemo, useRef } from 'react';
import { TriangleAlert } from 'lucide-react';
import { parseUiSpec, t, type AiAppDTO } from '@vault/shared';
import { api } from '../../../lib/connection';
import { toastError } from '../../../lib/store';
import { UiView } from '../ui/UiView';
import { AppView } from '../ui/AppView';
import { keptState } from '../ui/kept-state';
import { stateSaver } from './apps-logic';

/**
 * An app of "Meine Apps" (2.20, extra 3) with its own kept state – the gallery's large view and the start page widget.
 * The state is saved a moment after the last change (PATCH), a pending one when leaving. Mini apps run only in the
 * sandbox (AppView); nothing goes to a chat from here (`vault.ai.ask` asks the AI after the user's consent, 2.20). A higher `generation` resets it.
 */
export default function AiAppBody({ app, big = false, onSaved, generation = 0 }: { app: AiAppDTO; big?: boolean; onSaved?: (app: AiAppDTO) => void; generation?: number }) {
  // Another version (2.23 "Bearbeiten lassen") builds the view anew with the kept values it still has variables for.
  const version = `${app.versions?.current ?? 0}:${app.versions?.count ?? 1}:${app.source.length}`;
  const parsed = useMemo(() => (app.kind === 'ui' ? parseUiSpec(app.source) : null), [app.kind, app.source]);
  const cb = useRef(onSaved);
  cb.current = onSaved;
  const saver = useMemo(
    () =>
      stateSaver((state) => {
        api.updateAiApp(app.id, { state }).then((a) => cb.current?.(a), toastError);
      }),
    [app.id],
  );
  useEffect(() => () => saver.flush(), [saver]);
  // "Zurücksetzen" (a new generation): nothing pending may overwrite the cleared state.
  const first = useRef(generation);
  useEffect(() => {
    if (generation === first.current) return;
    saver.cancel();
    latest.current = null;
    api.updateAiApp(app.id, { state: null }).then((a) => cb.current?.(a), toastError);
  }, [generation, saver, app.id]);
  // The state it started with (none after a reset); later saves must not restart the view.
  // The newest state on this page (a save may still be pending when a new version arrives).
  const latest = useRef(app.state);
  const initial = useMemo(() => (generation === first.current ? latest.current : null), [app.id, generation, version]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = (st: Record<string, unknown> | null) => {
    latest.current = st;
    saver.save(st);
  };

  if (app.off)
    return (
      <div className="iu-error ai-app-off" role="status">
        {app.kind === 'ui' ? t('Interaktive Ansichten sind von der Administration abgeschaltet.') : t('Mini-Apps sind von der Administration abgeschaltet.')}
      </div>
    );
  if (parsed && !parsed.ok)
    return (
      <div className="iu-error" role="status">
        <TriangleAlert size={14} /> {t('Ansicht konnte nicht aufgebaut werden')}: {parsed.error}
      </div>
    );
  if (parsed?.ok) return <UiView key={`${app.id}-${generation}-${version}`} spec={parsed.spec} saved={keptState(initial ?? undefined, parsed.spec)} onState={(st) => save(st)} />;
  return <AppView key={`${app.id}-${generation}-${version}`} html={app.source} saved={initial?.app} big={big} ask={{ target: { appId: app.id } }} onState={(st) => save({ app: st })} />;
}
