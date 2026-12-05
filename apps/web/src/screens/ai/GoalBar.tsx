import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronRight, CircleAlert, CircleCheck, CircleX, Gauge, Hand, ListOrdered, Pause, Play, Plus, ShieldCheck, Target, X } from 'lucide-react';
import { t, type AiGoalDTO } from '@vault/shared';
import { clearGoal, updateGoal } from './store';
import { GOAL_MORE_TURNS, goalAnnouncement, goalDuration, goalPlanView, goalProgressView, goalStepsView, goalToolsLabel, goalUsageView, goalView, type GoalPlanRow, type GoalStepsView } from './queue-goal';
import { GoalToolPicker, useGoalToolCatalog } from './GoalStart';

/**
 * The goal of a chat (2.22, /goal) over the input: the goal, its state, the turns, and pause / resume / end (more turns
 * when the budget is used up, hide once reached). Changes of the state are read out by a live region. 2.24: the
 * model's progress note (opens to its lists), what the server does now (retry, check), a round waiting for an approval
 * (`approval`) and the tools allowed beforehand for this goal.
 */
export function GoalBar({ goal, approval = false }: { goal: AiGoalDTO | null | undefined; approval?: boolean }) {
  const said = useAnnounce(goal?.status ?? null, goal?.status === 'active' && approval);
  const [all, setAll] = useState(false);
  const [tools, setTools] = useState(false);
  if (!goal) return <span className="sr-only" aria-live="polite">{said}</span>;
  const v = goalView(goal, { approval });
  const p = goalProgressView(goal.progress, goal.status);
  const allowed = goal.allowedTools ?? [];
  const usage = goalUsageView(goal.usage);
  const s = goalStepsView(goal, p);
  const Icon = goal.status === 'done' ? CircleCheck : goal.status === 'blocked' ? CircleAlert : goal.status === 'budget' ? Gauge : Target;
  return (
    <div className={`ai-goal ${v.className}`} role="group" aria-label={t('Ziel des Chats')}>
      <Icon size={16} aria-hidden />
      <div className="ai-goal-main">
        <div className="ai-goal-text" title={goal.goal}>
          <b>{t('Ziel:')}</b> {goal.goal}
        </div>
        <div className="ai-goal-meta">
          <span className={`badge ${v.badge}`}>
            {goal.status === 'active' && <span className="ai-goal-pulse" aria-hidden />}
            {v.label}
          </span>
          {s?.count && <span className="ai-goal-stepcount">{s.count}</span>}
          <span title={t('Eine Runde ist eine selbstständige Antwort der KI; nach jeder prüft ein Prüfer, ob das Ziel erreicht ist.')}>{v.progress}</span>
          {usage && (
            <span className="ai-goal-usage faint" title={usage.title}>
              {usage.label}
            </span>
          )}
        </div>
        {v.reason && <div className="ai-goal-reason">{v.reason}</div>}
        {v.waiting && (
          <div className="ai-goal-wait">
            <Hand size={13} aria-hidden />
            <span>{v.waiting}</span>
          </div>
        )}
        {v.notice && <div className="ai-goal-notice">{v.notice}</div>}
        {goal.status === 'paused' && goal.checkDue && <div className="ai-goal-notice">{t('Beim Fortsetzen wird zuerst die letzte Runde geprüft.')}</div>}
        <GoalNow goal={goal} s={s} />
        {(s?.rows.length || p?.more || goal.status !== 'done') && (
          <div className="ai-goal-links">
            {(!!s?.rows.length || !!p?.more) && (
              <button type="button" className="link-btn" aria-expanded={all} onClick={() => setAll(!all)}>
                <ListOrdered size={13} aria-hidden />
                <span>{t('Alle Schritte')}</span>
                {all ? <ChevronDown size={12} aria-hidden /> : <ChevronRight size={12} aria-hidden />}
              </button>
            )}
            {goal.status !== 'done' && (
              <button type="button" className="link-btn" aria-expanded={tools} onClick={() => setTools(!tools)}>
                <ShieldCheck size={13} aria-hidden />
                <span>{goalToolsLabel(allowed.length)}</span>
                {tools ? <ChevronDown size={12} aria-hidden /> : <ChevronRight size={12} aria-hidden />}
              </button>
            )}
          </div>
        )}
        {all && <GoalAllSteps s={s} p={p} />}
        {tools && goal.status !== 'done' && <GoalTools allowed={allowed} />}
      </div>
      <div className="ai-goal-acts">
        {v.pause && (
          <button type="button" className="btn small ghost" title={t('Pausieren')} aria-label={t('Ziel pausieren')} onClick={() => void updateGoal({ status: 'paused' })}>
            <Pause size={14} />
            <span>{t('Pausieren')}</span>
          </button>
        )}
        {v.resume && (
          <button type="button" className="btn small ghost" title={t('Fortsetzen')} aria-label={t('Ziel fortsetzen')} onClick={() => void updateGoal({ status: 'active' })}>
            <Play size={14} />
            <span>{t('Fortsetzen')}</span>
          </button>
        )}
        {v.more && (
          <button type="button" className="btn small ghost ai-goal-more" title={t('{n} Runden mehr', { n: GOAL_MORE_TURNS })} aria-label={t('{n} Runden mehr', { n: GOAL_MORE_TURNS })} onClick={() => void updateGoal('more')}>
            <Plus size={14} />
            <span>{t('{n} Runden', { n: GOAL_MORE_TURNS })}</span>
          </button>
        )}
        {v.hide ? (
          <button type="button" className="btn small ghost" title={t('Ausblenden')} aria-label={t('Ziel ausblenden')} onClick={() => void clearGoal()}>
            <X size={14} />
            <span>{t('Ausblenden')}</span>
          </button>
        ) : (
          <button type="button" className="btn small ghost" title={t('Ziel beenden')} aria-label={t('Ziel beenden')} onClick={() => void clearGoal()}>
            <X size={14} />
            <span>{t('Beenden')}</span>
          </button>
        )}
      </div>
      <span className="sr-only" aria-live="polite">
        {said}
      </span>
    </div>
  );
}

/**
 * The goal bar's steps (2.28, B3, variant B): a timeline of the model's plan (one step per round), then one card with
 * the step running now, the last check and what comes next. Everything else opens under "Alle Schritte".
 */
function GoalNow({ goal, s }: { goal: AiGoalDTO; s: GoalStepsView | null }) {
  if (!s) return null;
  return (
    <>
      {s.rows.length > 1 && (
        <ol className="ai-goal-timeline" aria-label={t('Schritte')}>
          {s.rows.map((r, i) => (
            <li key={`${i}-${r.turn ?? 'o'}`} className={`is-${r.state}`} title={r.focus} aria-current={r.state === 'current' ? 'step' : undefined}>
              <span className="ai-goal-tl-dot">{r.state === 'done' ? <Check size={11} aria-hidden /> : i + 1}</span>
              <span className="sr-only">
                {r.state === 'done' ? t('erledigt:') : r.state === 'current' ? t('laufend:') : t('offen:')} {r.focus}
              </span>
            </li>
          ))}
        </ol>
      )}
      {s.card && goal.status !== 'done' && (
        <div className="ai-goal-now">
          {s.now && (
            <div className="ai-goal-now-focus">
              <b>{t('Jetzt:')}</b> {s.now}
            </div>
          )}
          {s.last && <div className="ai-goal-now-sub">{s.last}</div>}
          {s.next && <div className="ai-goal-now-sub">{t('Als Nächstes: {next}', { next: s.next })}</div>}
        </div>
      )}
    </>
  );
}

/** "Alle Schritte": every step with its round and check (reason on demand), then the model's done / open notes. */
function GoalAllSteps({ s, p }: { s: GoalStepsView | null; p: ReturnType<typeof goalProgressView> }) {
  return (
    <div className="ai-goal-all">
      {!!s?.rows.length && (
        <ol className="ai-goal-rounds" aria-label={t('Alle Schritte')}>
          {s.rows.map((r, i) => (
            <PlanRow key={`${i}-${r.turn ?? 'o'}`} row={r} />
          ))}
          {s.loose.map((c) => (
            <PlanRow key={`c${c.turn}`} row={{ focus: c.focus ?? t('Runde {n}', { n: c.turn }), state: 'done', turn: c.turn, check: c, meta: t('Runde {n}', { n: c.turn }) }} />
          ))}
        </ol>
      )}
      {p?.more && <div className="ai-goal-all-head">{t('Notizen der KI')}</div>}
      {p?.more && (
        <ul className="ai-goal-list" aria-label={t('Notizen der KI')}>
          {p.done.map((x, i) => (
            <li key={`d${i}`} className="is-done">
              <CircleCheck size={12} aria-hidden />
              <span className="sr-only">{t('erledigt:')} </span>
              {x}
            </li>
          ))}
          {p.open.map((x, i) => (
            <li key={`o${i}`}>
              <span className="ai-goal-dot" aria-hidden />
              <span className="sr-only">{t('offen:')} </span>
              {x}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function PlanRow({ row }: { row: GoalPlanRow }) {
  const [why, setWhy] = useState(false);
  const c = row.check;
  const Icon = c ? (c.reached ? CircleCheck : c.blocked ? CircleAlert : CircleX) : null;
  const tone = c ? (c.reached ? 'is-ok' : c.blocked ? 'is-warn' : 'is-no') : '';
  const stateWord = row.state === 'done' ? t('erledigt:') : row.state === 'current' ? t('laufend:') : t('offen:');
  return (
    <li className={`ai-goal-round is-${row.state}`} aria-current={row.state === 'current' ? 'step' : undefined}>
      <span className="ai-goal-round-mark" aria-hidden>
        {row.state === 'done' ? <CircleCheck size={12} /> : <span className="ai-goal-dot" />}
      </span>
      <span className="ai-goal-round-body">
        <span className="ai-goal-round-focus">
          <span className="sr-only">{stateWord} </span>
          {row.focus}
        </span>
        <span className={`ai-goal-round-meta ${tone}`}>
          {Icon && <Icon size={11} aria-hidden />}
          {row.meta}
          {c?.reason && (
            <button type="button" className="link-btn ai-goal-why" aria-expanded={why} onClick={() => setWhy(!why)}>
              {t('Begründung')}
              {why ? <ChevronDown size={11} aria-hidden /> : <ChevronRight size={11} aria-hidden />}
            </button>
          )}
        </span>
        {why && c?.reason && (
          <span className="ai-goal-round-why">
            {c.reason}
            {c.next && <em> {t('Hinweis des Prüfers: {focus}', { focus: c.next })}</em>}
          </span>
        )}
      </span>
    </li>
  );
}

/** The tools of a running goal (2.24, V9): the same picker as before the start, saved at once. */
function GoalTools({ allowed }: { allowed: string[] }) {
  const catalog = useGoalToolCatalog();
  return <GoalToolPicker value={allowed} catalog={catalog} onChange={(keys) => void updateGoal({ allowedTools: keys })} />;
}

/** What the live region says: the last change of the goal's state (not the state it had when the chat opened). */
function useAnnounce(status: AiGoalDTO['status'] | null, waiting = false): string {
  const prev = useRef<AiGoalDTO['status'] | null | undefined>(undefined);
  const [said, setSaid] = useState('');
  useEffect(() => {
    if (prev.current !== undefined) {
      const text = goalAnnouncement(prev.current, status);
      if (text) setSaid(text);
    }
    prev.current = status;
  }, [status]);
  // 2.24: a round starts waiting for an approval.
  useEffect(() => {
    if (waiting) setSaid(t('Das Ziel wartet auf deine Freigabe'));
  }, [waiting]);
  return said;
}

/** The end of a reached goal under the last answer: "Ziel erreicht", the turns, the time and the model's summary. */
export function GoalDone({ goal }: { goal: AiGoalDTO }) {
  return (
    <div className="ai-goal-done" role="note">
      <div className="ai-goal-done-head">
        <CircleCheck size={16} aria-hidden />
        <span>{t('Ziel erreicht')}</span>
        <span className="faint">{t('{progress} · {time}', { progress: goalView(goal).progress, time: goalDuration(goal) })}</span>
      </div>
      {goal.summary.trim() && <p>{goal.summary.trim()}</p>}
    </div>
  );
}
