import { useEffect, useState } from 'react';
import { Loader2, RefreshCw, Sparkles } from 'lucide-react';
import { can, locale, noteTitle, t, tn, type AiDailyReviewDTO, type AiDailyReviewState, type WidgetConfig } from '@vault/shared';
import { api } from '../../lib/connection';
import { navigate, routeHref } from '../../lib/router';
import { toast, toastError, useApp } from '../../lib/store';
import { useAiAvailable } from '../../lib/ai';
import { timeZone } from '../../lib/time';
import { applyTemplate } from '../../lib/date-format';
import { openMenu } from '../../components/ui';
import { todaysDailyNote } from '../../workspace/daily-nav';

/**
 * "Tagesrückblick" on the start page (2.19, K6, variant A): on request the AI sums up what changed in the user's
 * notes today (or since yesterday), with links; protected notes are only counted. The review is kept for the day
 * until notes change ("Neu" makes it again); "In Tagesnotiz" adds it as a section to the daily note of a vault.
 */

const browserZone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
};
const language = (): 'de' | 'en' => (locale().startsWith('en') ? 'en' : 'de');

export function ReviewWidget({ cfg }: { cfg: WidgetConfig<'review'> }) {
  const ai = useAiAvailable();
  const [state, setState] = useState<AiDailyReviewState | null>(null);
  const [making, setMaking] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const since = cfg.since;

  useEffect(() => {
    if (!ai) return;
    let alive = true;
    setState(null);
    api.aiDailyReview(since, browserZone()).then(
      (s) => alive && setState(s),
      (e) => alive && setFailed(t((e as Error).message)),
    );
    return () => {
      alive = false;
    };
  }, [ai, since]);

  if (!ai) return <div className="widget-notice faint">{t('Ask AI ist nicht verfügbar.')}</div>;

  const make = async () => {
    setMaking(true);
    setFailed(null);
    try {
      const review = await api.makeAiDailyReview({ since, timeZone: browserZone(), language: language() });
      setState({ review, changed: review.changed, protected: review.protected, stale: false });
    } catch (e) {
      setFailed(t((e as Error).message));
    } finally {
      setMaking(false);
    }
  };

  const review = state?.review ?? null;
  const day = new Date().toLocaleDateString(locale(), { weekday: 'short', day: 'numeric', month: 'short', timeZone: timeZone() });
  const changed = state?.changed ?? 0;
  const locked = state?.protected ?? 0;
  return (
    <div className="ai-review" aria-busy={making}>
      <div className="ai-review-head">
        <h3 className="widget-title">{since === 'today' ? t('Tagesrückblick · {day}', { day }) : t('Rückblick seit gestern')}</h3>
        <span className="spacer" />
        <span className="ai-badge">
          <Sparkles size={11} aria-hidden="true" /> {t('KI')}
        </span>
      </div>
      {state === null && !failed ? (
        <div className="faint small">{t('Lädt …')}</div>
      ) : making ? (
        <div className="faint small row" role="status">
          <Loader2 size={14} className="spin" /> {t('Fasse zusammen …')}
        </div>
      ) : review && review.items.length ? (
        <ul className="ai-review-list">
          {review.items.map((item, i) => (
            <li key={i}>
              {item.note && (
                <a
                  href={routeHref({ name: 'vault', vaultId: item.note.vaultId, path: item.note.path })}
                  className="internal-link"
                  title={item.note.vaultName}
                  onClick={(e) => {
                    // A plain click stays in the app; Mod/middle click opens a new tab with the real address (K7).
                    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                    e.preventDefault();
                    navigate({ name: 'vault', vaultId: item.note!.vaultId, path: item.note!.path });
                  }}
                >
                  {item.note.title}
                </a>
              )}
              {item.note && item.text ? ': ' : ''}
              {item.text}
            </li>
          ))}
        </ul>
      ) : (
        <div className="faint small ai-review-empty">
          {review ? t('Nichts zusammenzufassen.') : changed === 0 ? (since === 'today' ? t('Heute wurden noch keine Notizen geändert.') : t('Seit gestern wurden keine Notizen geändert.')) : t('Die KI fasst auf Knopfdruck zusammen, was sich in deinen Notizen geändert hat.')}
        </div>
      )}
      {failed && <div className="error-text small" role="alert">{failed}</div>}
      <div className="ai-review-foot">
        <span>
          {tn(changed, '{n} Notiz geändert', '{n} Notizen geändert')}
          {locked > 0 ? ` · ${tn(locked, '+{n} geschützte', '+{n} geschützte')}` : ''}
          {state?.stale ? ` · ${t('seitdem geändert')}` : ''}
        </span>
        <span className="spacer" />
        {review ? (
          <>
            <button type="button" className="btn small ghost" disabled={making || changed === 0} onClick={() => void make()} title={t('Neu zusammenfassen')}>
              <RefreshCw size={13} /> {t('Neu')}
            </button>
            {review.items.some((i) => i.note) && (
              <button type="button" className="btn small" disabled={making} onClick={(e) => void toDailyNote(e, since)}>
                {t('In Tagesnotiz')}
              </button>
            )}
          </>
        ) : (
          <button type="button" className="btn small primary" disabled={making || state === null || changed === 0} onClick={() => void make()}>
            <Sparkles size={13} /> {t('Zusammenfassen')}
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * "In Tagesnotiz": a vault of the review the user may write (asked when there are several), then the server puts
 * the section into today's daily note on its live text (what is typed meanwhile stays; M2 of the review).
 */
async function toDailyNote(e: React.MouseEvent, since: AiDailyReviewDTO['since']) {
  const at = { clientX: e.clientX, clientY: e.clientY };
  let writable: { id: string; name: string }[];
  try {
    const user = useApp.getState().user;
    writable = (await api.vaults()).filter((v) => !v.archived && can(user, 'vault.write', { role: v.role })).map((v) => ({ id: v.id, name: v.name }));
  } catch (err) {
    return void toastError(err);
  }
  if (!writable.length) return void toast(t('Du darfst in keinem Vault schreiben.'), 'info');
  if (writable.length === 1) return insertInto(writable[0].id, since);
  openMenu(
    at,
    writable.map((v) => ({ label: t('In die Tagesnotiz von „{name}“', { name: v.name }), onClick: () => void insertInto(v.id, since) })),
  );
}

/** The text of a new daily note: its template (like "Heutige Notiz öffnen"), else the date as heading. */
async function newDailyText(vaultId: string, paths: Set<string>, settings: Awaited<ReturnType<typeof api.vaultSettings>>, title: string): Promise<string> {
  const template = settings.dailyNotes.template;
  if (template) {
    const p = template.endsWith('.md') ? template : `${template}.md`;
    const found = paths.has(p) ? p : [...paths].find((x) => noteTitle(x).toLowerCase() === noteTitle(p).toLowerCase());
    if (found) {
      try {
        return applyTemplate(await api.readText(vaultId, found), { title, dateFormat: settings.templates.dateFormat, timeFormat: settings.templates.timeFormat });
      } catch {
        /* unreadable template: the heading */
      }
    }
  }
  return `# ${new Date().toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: timeZone() })}\n`;
}

async function insertInto(vaultId: string, since: AiDailyReviewDTO['since']) {
  try {
    const [settings, entries] = await Promise.all([api.vaultSettings(vaultId), api.tree(vaultId)]);
    const paths = new Set(entries.map((x) => x.path));
    const daily = todaysDailyNote(settings.dailyNotes, (p) => paths.has(p));
    const create = daily.exists ? undefined : await newDailyText(vaultId, paths, settings, noteTitle(daily.path));
    await api.insertAiDailyReview({ vaultId, path: daily.path, since, timeZone: browserZone(), language: language(), ...(create !== undefined ? { create } : {}) });
    toast(t('Rückblick in die Tagesnotiz eingefügt.'), 'success', 6000, { label: t('Öffnen'), run: () => navigate({ name: 'vault', vaultId, path: daily.path }) });
  } catch (err) {
    toastError(err);
  }
}
