import { useCallback, useEffect, useMemo, useState } from 'react';
import { CalendarCheck, CalendarClock, Clock, FileText, MoreHorizontal, Pencil, Play, Plus, Repeat, Sparkles, Trash2, Zap } from 'lucide-react';
import { t, tn, type AiScheduleDTO, type AiScheduleInput, type AiScheduleToolCatalog, type VaultDTO } from '@vault/shared';
import { api } from '../../../lib/connection';
import { navigate } from '../../../lib/router';
import { toast, toastError } from '../../../lib/store';
import { confirm, EmptyState, openMenu } from '../../../components/ui';
import { Segmented, Toggle } from '../../../components/settings-ui';
import { useScheduleBadge } from './badge';
import { effectiveTz, newTaskInput } from './schedule-logic';
import { runStatusText, statusTone, triggerText, whenText, scopeText } from './schedule-text';
import { TaskEditor } from './TaskEditor';

type Filter = 'all' | 'attention';

/** The icon of a task: clock (times), note (note events), calendar (due tasks). */
function TaskIcon({ task, size = 18 }: { task: AiScheduleDTO; size?: number }) {
  return task.trigger.kind === 'note' ? <FileText size={size} /> : task.trigger.kind === 'due' ? <CalendarCheck size={size} /> : <Clock size={size} />;
}

/** What comes next: the next run, waiting for an event, paused or done. */
function nextText(task: AiScheduleDTO): string {
  if (task.adminPaused) return t('Vom Admin pausiert');
  if (!task.enabled) return t('Pausiert');
  if (task.nextRunAt) return t('Nächster Lauf: {when}', { when: whenText(task.nextRunAt) });
  if (task.trigger.kind === 'note') return t('Wartet auf eine Notiz-Änderung');
  if (task.trigger.kind === 'due') return t('Wartet auf fällige Aufgaben');
  return t('Kein weiterer Lauf geplant');
}

/**
 * Ask AI → "Geplante Aufgaben" (2.22, preview section 4): the user's tasks with their trigger in words, next and last
 * run, "von der KI angelegt", "braucht dich" and a switch; a click opens the editor (`taskId`, #/ai/aufgaben/<id>).
 */
export function SchedulesPage({ taskId }: { taskId: string | null }) {
  const [tasks, setTasks] = useState<AiScheduleDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<AiScheduleToolCatalog | null>(null);
  const [vaults, setVaults] = useState<VaultDTO[]>([]);
  const [filter, setFilter] = useState<Filter>('all');
  const [creating, setCreating] = useState<AiScheduleInput | null>(null);

  const load = useCallback(async () => {
    try {
      const list = await api.aiSchedules();
      setTasks(list);
      setError(null);
      useScheduleBadge.setState({ count: list.filter((x) => x.attention > 0).length, enabled: true });
    } catch (e) {
      setTasks([]);
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load, taskId]);
  useEffect(() => {
    api.vaults().then((list) => setVaults(list.filter((v) => !v.archived)), () => undefined);
    api.aiScheduleTools().then(setCatalog, () => setCatalog({ tools: [], always: [] }));
  }, []);
  // The page stays fresh while it is open (runs end, the badge changes elsewhere).
  useEffect(() => {
    const timer = window.setInterval(() => document.visibilityState === 'visible' && void load(), 30_000);
    // 2.25 (E7): an admin paused, resumed or stopped a task – the live channel says so (schedule.changed).
    const onLive = (e: Event) => (e as CustomEvent<{ type?: string }>).detail?.type === 'schedule.changed' && void load();
    window.addEventListener('vault:ai-live', onLive);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('vault:ai-live', onLive);
    };
  }, [load]);

  const put = useCallback((s: AiScheduleDTO) => {
    setTasks((cur) => {
      const next = cur ? (cur.some((x) => x.id === s.id) ? cur.map((x) => (x.id === s.id ? s : x)) : [s, ...cur]) : [s];
      useScheduleBadge.setState({ count: next.filter((x) => x.attention > 0).length });
      return next;
    });
  }, []);
  const vaultName = (id: string) => vaults.find((v) => v.id === id)?.name;
  const needing = (tasks ?? []).filter((x) => x.attention > 0).length;
  const shown = useMemo(() => (filter === 'attention' ? (tasks ?? []).filter((x) => x.attention > 0) : (tasks ?? [])), [tasks, filter]);
  useEffect(() => {
    if (filter === 'attention' && !needing) setFilter('all');
  }, [filter, needing]);

  const open = (s: AiScheduleDTO) => navigate({ name: 'ai', chatId: null, tasks: true, taskId: s.id });
  const close = () => navigate({ name: 'ai', chatId: null, tasks: true });
  const startNew = () => setCreating(newTaskInput(catalog, effectiveTz()));
  const setEnabled = async (s: AiScheduleDTO, enabled: boolean) => {
    put({ ...s, enabled });
    try {
      put(await api.updateAiSchedule(s.id, { enabled }));
    } catch (e) {
      put(s);
      toastError(e);
    }
  };
  const runNow = async (s: AiScheduleDTO) => {
    try {
      const run = await api.runAiSchedule(s.id);
      if (run.status === 'skipped') toast(run.error ?? t('Der Lauf wurde übersprungen.'), 'error');
      else toast(t('„{name}“ läuft.', { name: s.name }), 'success', 6000, { label: t('Verlauf'), run: () => open(s) });
      void load();
    } catch (e) {
      toastError(e);
    }
  };
  const remove = async (s: AiScheduleDTO) => {
    const ok = await confirm({ title: t('Aufgabe löschen?'), message: t('„{name}“ wird mit ihrem Verlauf gelöscht. Die Chats der Läufe bleiben erhalten.', { name: s.name }), okLabel: t('Löschen'), danger: true });
    if (!ok) return;
    try {
      await api.deleteAiSchedule(s.id);
      setTasks((cur) => cur && cur.filter((x) => x.id !== s.id));
    } catch (e) {
      toastError(e);
    }
  };
  const menu = (e: React.MouseEvent, s: AiScheduleDTO) => {
    e.stopPropagation();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    openMenu({ clientX: r.right - 200, clientY: r.bottom + 4 }, [
      { label: t('Bearbeiten'), icon: <Pencil size={14} />, onClick: () => open(s) },
      { label: t('Jetzt ausführen'), icon: <Play size={14} />, onClick: () => void runNow(s) },
      'separator',
      { label: t('Löschen'), icon: <Trash2 size={14} />, danger: true, onClick: () => void remove(s) },
    ]);
  };

  const editing = taskId ? (tasks?.find((x) => x.id === taskId) ?? null) : null;
  const newButton = (
    <button className="btn primary" onClick={startNew} disabled={!!error}>
      <Plus size={15} /> {t('Neue Aufgabe')}
    </button>
  );

  return (
    <div className="ai-gallery ai-tasks">
      <div className="ai-gallery-head">
        <h1>
          <CalendarClock size={20} className="accent-icon" /> {t('Geplante Aufgaben')}
          {tasks && tasks.length > 0 && <span className="ai-apps-count">{tn(tasks.length, '1 Aufgabe', '{n} Aufgaben')}</span>}
        </h1>
        {tasks && tasks.length > 0 && (
          <div className="ai-gallery-tools">
            {needing > 0 && (
              <Segmented<Filter>
                label={t('Filter')}
                value={filter}
                options={[
                  { value: 'all', label: t('Alle') },
                  { value: 'attention', label: t('Braucht dich · {n}', { n: needing }) },
                ]}
                onChange={setFilter}
              />
            )}
            {newButton}
          </div>
        )}
      </div>
      {error ? (
        <EmptyState icon={<CalendarClock size={22} />} title={error} />
      ) : tasks && !tasks.length ? (
        <EmptyState
          icon={<CalendarClock size={22} />}
          title={t('Noch keine geplanten Aufgaben.')}
          hint={t('Lass die KI zu festen Zeiten oder bei Ereignissen arbeiten, z. B. jeden Morgen ein Briefing oder neue Notizen in /Inbox einsortieren. Du kannst sie auch im Chat darum bitten.')}
          action={newButton}
        />
      ) : (
        <div className="ai-tasks-list" aria-busy={!tasks} role="list" aria-label={t('Geplante Aufgaben')}>
          {shown.map((s) => {
            const tone = statusTone(s.lastStatus);
            return (
              <div
                key={s.id}
                role="listitem"
                className={`ai-task ${s.attention ? 'needs-you' : ''} ${s.enabled ? '' : 'is-off'}`}
                data-task={s.id}
                onClick={() => open(s)}
              >
                <span className="ai-task-icon" aria-hidden="true">
                  <TaskIcon task={s} />
                </span>
                <div className="ai-task-main">
                  <div className="ai-task-name">
                    <button type="button" className="ai-task-open" onClick={(e) => (e.stopPropagation(), open(s))} aria-label={t('„{name}“ bearbeiten', { name: s.name })}>
                      <b>{s.name}</b>
                    </button>
                    {s.attention > 0 && <span className="iu-badge tone-warning">{t('braucht dich')}</span>}
                    {s.adminPaused && (
                      <span className="iu-badge tone-warning" title={t('Ein Admin hat die Aufgabe pausiert. Nur ein Admin kann sie fortsetzen.')}>
                        {t('vom Admin pausiert')}
                      </span>
                    )}
                    {s.createdBy === 'ai' && (
                      <span className="iu-badge neutral">
                        <Sparkles size={11} aria-hidden="true" />
                        {t('von der KI angelegt')}
                      </span>
                    )}
                  </div>
                  <div className="ai-task-when">
                    {s.trigger.kind === 'time' ? s.trigger.repeat === 'once' ? <Clock size={13} aria-hidden="true" /> : <Repeat size={13} aria-hidden="true" /> : <Zap size={13} aria-hidden="true" />}
                    {triggerText(s.trigger, vaultName)}
                    {/* Another zone than the interface's: said, else "9:00" would read as local time next to "Nächster Lauf". */}
                    {s.trigger.kind !== 'note' && !(s.trigger.kind === 'time' && s.trigger.repeat === 'interval') && s.trigger.tz && s.trigger.tz !== effectiveTz() && <span className="faint"> ({s.trigger.tz})</span>}
                  </div>
                  <div className="ai-task-meta">
                    <span>{nextText(s)}</span>
                    {s.lastRunAt && s.lastStatus ? (
                      <span className={`ai-task-status ${tone.dot}`}>{t('{when} · {status}', { when: whenText(s.lastRunAt, new Date(), { capital: true }), status: runStatusText(s.lastStatus) })}</span>
                    ) : (
                      <span>{t('Noch nicht gelaufen')}</span>
                    )}
                    {s.scope && s.scope.kind !== 'all' && <span className="ai-task-scope">{t('Bereich: {where}', { where: scopeText(s.scope, vaultName) })}</span>}
                    {s.createdBy === 'ai' && !s.allowedTools.length && <span className="ai-task-noTools">{t('Noch keine Werkzeuge erlaubt')}</span>}
                  </div>
                </div>
                <div className="ai-task-side" onClick={(e) => e.stopPropagation()}>
                  <span title={s.adminPaused ? t('Ein Admin hat die Aufgabe pausiert. Nur ein Admin kann sie fortsetzen.') : undefined}>
                    <Toggle label={t('„{name}“ aktiv', { name: s.name })} checked={s.enabled} disabled={!!s.adminPaused} onChange={(on) => void setEnabled(s, on)} />
                  </span>
                  <button className="icon-btn small" title={t('Weitere Aktionen')} aria-label={t('Weitere Aktionen für „{name}“', { name: s.name })} aria-haspopup="menu" onClick={(e) => menu(e, s)}>
                    <MoreHorizontal size={15} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {tasks && tasks.length > 0 && <p className="hint ai-tasks-foot">{t('Läufe nutzen dein Konto und deine Rechte. Ohne Nachfrage dürfen sie nur die Werkzeuge, die du je Aufgabe erlaubt hast.')}</p>}
      {editing && (
        <TaskEditor
          key={editing.id}
          task={editing}
          catalog={catalog}
          vaults={vaults}
          onSaved={put}
          onCreated={put}
          onDeleted={(id) => {
            setTasks((cur) => cur && cur.filter((x) => x.id !== id));
            close();
          }}
          onClose={close}
        />
      )}
      {creating && !editing && (
        <TaskEditor
          task={null}
          draft={creating}
          catalog={catalog}
          vaults={vaults}
          onSaved={put}
          onCreated={(s) => {
            put(s);
            setCreating(null);
            navigate({ name: 'ai', chatId: null, tasks: true, taskId: s.id }, true);
          }}
          onDeleted={() => setCreating(null)}
          onClose={() => setCreating(null)}
        />
      )}
    </div>
  );
}
