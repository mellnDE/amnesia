import { useState } from 'react';
import { CircleAlert, CirclePause, MessageSquare, RefreshCw, ShieldAlert, ShieldCheck, Square, Goal } from 'lucide-react';
import { locale, t, tn, type AiScheduleDTO, type AiScheduleRunDTO, type VaultDTO } from '@vault/shared';
import { api } from '../../../lib/connection';
import { navigate } from '../../../lib/router';
import { timeZone } from '../../../lib/time';
import { toast, toastError } from '../../../lib/store';
import { EmptyState } from '../../../components/ui';
import { fillNodes } from '../../../components/fill-nodes';
import { refreshScheduleBadge } from './badge';
import { isAllowed, runDuration, runStatusText, runTriggerText, statusTone, toolKeyLabel, whenText } from './schedule-text';

/**
 * The tab "Verlauf" of a task (2.22, preview section 6): each run with time, trigger and outcome; "Chat öffnen"; tools a
 * run turned down with "Für diese Aufgabe erlauben"; "Gesehen" for a run that needs the user; "Erneut ausführen" after
 * an error.
 */
export function RunHistory({
  task,
  runs,
  vaults,
  onSaved,
  onRuns,
  reload,
  runNow,
  busy,
}: {
  task: AiScheduleDTO;
  runs: AiScheduleRunDTO[] | null;
  vaults: VaultDTO[];
  onSaved: (t: AiScheduleDTO) => void;
  onRuns: (runs: AiScheduleRunDTO[]) => void;
  reload: () => Promise<void>;
  runNow: () => Promise<void>;
  busy: boolean;
}) {
  const [working, setWorking] = useState<string | null>(null);
  const vaultName = (id: string) => vaults.find((v) => v.id === id)?.name;
  if (!runs) return <div className="ai-runs-loading" aria-busy="true" />;
  if (!runs.length) return <EmptyState compact icon={<CirclePause size={20} />} title={t('Noch keine Läufe.')} hint={t('„Jetzt ausführen“ startet einen Lauf außer der Reihe.')} />;

  const count = (s: AiScheduleRunDTO['status']) => runs.filter((r) => r.status === s).length;
  const oldest = runs[runs.length - 1];
  const tz = timeZone();
  const since = new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'numeric', ...(tz ? { timeZone: tz } : {}) }).format(new Date(oldest.startedAt));

  const allow = async (run: AiScheduleRunDTO) => {
    const keys = [...new Set(run.denied.map((d) => d.key))].filter((k) => !isAllowed(task.allowedTools, k));
    setWorking(run.id);
    try {
      const saved = await api.allowAiScheduleTools(task.id, keys.length ? keys : [run.denied[0].key], run.id);
      // Other runs that only waited for these tools are dealt with too.
      const settled = runs.filter((r) => r.id !== run.id && r.needsAttention && r.status === 'attention' && r.denied.length && r.denied.every((d) => isAllowed(saved.allowedTools, d.key)));
      for (const r of settled) await api.seenAiScheduleRun(task.id, r.id).catch(() => undefined);
      const done = new Set([run.id, ...settled.map((r) => r.id)]);
      onSaved({ ...saved, attention: Math.max(0, saved.attention - settled.length) });
      onRuns(runs.map((r) => (done.has(r.id) ? { ...r, needsAttention: false } : r)));
      toast(tn(keys.length || 1, 'Für diese Aufgabe erlaubt.', '{n} Werkzeuge für diese Aufgabe erlaubt.'), 'success');
      void refreshScheduleBadge();
    } catch (e) {
      toastError(e);
    } finally {
      setWorking(null);
    }
  };
  const seen = async (run: AiScheduleRunDTO) => {
    setWorking(run.id);
    try {
      await api.seenAiScheduleRun(task.id, run.id);
      onRuns(runs.map((r) => (r.id === run.id ? { ...r, needsAttention: false } : r)));
      onSaved({ ...task, attention: Math.max(0, task.attention - 1) });
      void refreshScheduleBadge();
    } catch (e) {
      toastError(e);
    } finally {
      setWorking(null);
    }
  };
  /** "Lauf stoppen" (2.24): the answer stops now, no further turn; the history shows it as „Gestoppt“. */
  const stop = async (run: AiScheduleRunDTO) => {
    setWorking(run.id);
    try {
      await api.stopAiScheduleRun(task.id, run.id);
      await reload();
    } catch (e) {
      toastError(e);
    } finally {
      setWorking(null);
    }
  };

  return (
    <>
      <div className="ai-runs-sum">
        <span>{tn(runs.length, '1 Lauf seit {date}', '{n} Läufe seit {date}', { date: since })}</span>
        {count('done') > 0 && <span className="badge badge-ok">{tn(count('done'), '1 erfolgreich', '{n} erfolgreich')}</span>}
        {count('attention') > 0 && <span className="badge badge-warn">{tn(count('attention'), '1 braucht dich', '{n} brauchen dich')}</span>}
        {count('error') > 0 && <span className="badge danger">{tn(count('error'), '1 Fehler', '{n} Fehler')}</span>}
        {count('skipped') > 0 && <span className="badge">{tn(count('skipped'), '1 übersprungen', '{n} übersprungen')}</span>}
        <span className="spacer" />
        <button type="button" className="icon-btn small" title={t('Aktualisieren')} aria-label={t('Verlauf aktualisieren')} onClick={() => void reload()}>
          <RefreshCw size={14} />
        </button>
      </div>
      <div className="ai-runs" role="list" aria-label={t('Läufe')}>
        {runs.map((run) => {
          const tone = statusTone(run.status);
          const dur = runDuration(run);
          const open = run.denied.filter((d, i, all) => all.findIndex((x) => x.key === d.key) === i && !isAllowed(task.allowedTools, d.key));
          return (
            <div key={run.id} className={`ai-run ${run.needsAttention ? 'needs-you' : ''}`} role="listitem" data-run={run.id} data-status={run.status}>
              <div className="ai-run-when">
                <b>{whenText(run.startedAt, new Date(), { capital: true })}</b>
                <span>{[runTriggerText(run.trigger), dur].filter(Boolean).join(' · ')}</span>
              </div>
              <span className={`badge ${tone.badge}`}>{runStatusText(run.status)}</span>
              {run.chatId && (
                <button type="button" className="link-btn" onClick={() => navigate({ name: 'ai', chatId: run.chatId })}>
                  <MessageSquare size={13} aria-hidden="true" /> {t('Chat öffnen')}
                </button>
              )}
              {run.status === 'running' && (
                <button type="button" className="btn small ghost ai-run-stop" disabled={working === run.id} onClick={() => void stop(run)}>
                  <Square size={12} /> {t('Lauf stoppen')}
                </button>
              )}
              {run.denied.length > 0 && (
                <div className="ai-run-detail">
                  <span>
                    <ShieldAlert size={14} />
                    <span>
                      {fillNodes(t('Nicht vorab erlaubt: {tools}.'), {
                        tools: run.denied
                          .filter((d, i, all) => all.findIndex((x) => x.key === d.key) === i)
                          .map((d, i) => (
                            <span key={d.key}>
                              {i > 0 && ', '}
                              <b>{toolKeyLabel(d.key, vaultName, d.sourceName)}</b>
                            </span>
                          )),
                      })}
                    </span>
                  </span>
                  {open.length > 0 ? (
                    <button type="button" className="btn small" disabled={working === run.id} onClick={() => void allow(run)}>
                      <ShieldCheck size={13} /> {t('Für diese Aufgabe erlauben')}
                    </button>
                  ) : (
                    <span className="ai-run-ok">{t('Inzwischen erlaubt')}</span>
                  )}
                  {run.needsAttention && (
                    <button type="button" className="btn small ghost" disabled={working === run.id} onClick={() => void seen(run)}>
                      {t('Gesehen')}
                    </button>
                  )}
                </div>
              )}
              {/* 2.26 (T3): a run like a goal that needs the user – blocked, paused by its check, rounds used up. */}
              {run.status === 'attention' && run.error && (
                <div className="ai-run-detail">
                  <span>
                    <Goal size={14} />
                    <span>{run.error}</span>
                  </span>
                  {run.needsAttention && run.denied.length === 0 && (
                    <button type="button" className="btn small ghost" disabled={working === run.id} onClick={() => void seen(run)}>
                      {t('Gesehen')}
                    </button>
                  )}
                </div>
              )}
              {run.status === 'error' && (
                <div className="ai-run-detail is-error">
                  <span>
                    <CircleAlert size={14} />
                    <span>{run.error || t('Der Lauf ist fehlgeschlagen.')}</span>
                  </span>
                  <button type="button" className="btn small" disabled={busy} onClick={() => void runNow()}>
                    <RefreshCw size={13} /> {t('Erneut ausführen')}
                  </button>
                  {run.needsAttention && (
                    <button type="button" className="btn small ghost" disabled={working === run.id} onClick={() => void seen(run)}>
                      {t('Gesehen')}
                    </button>
                  )}
                </div>
              )}
              {run.status === 'skipped' && run.error && (
                <div className="ai-run-detail is-skip">
                  <span>
                    <CirclePause size={14} />
                    <span>{run.error}</span>
                  </span>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}
