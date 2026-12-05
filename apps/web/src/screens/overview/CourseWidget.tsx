import { Check, Flag, Flame, GraduationCap, Play, Repeat, Star, Target } from 'lucide-react';
import { t, type CourseTrackStep, type WidgetConfig, type WidgetSize } from '@vault/shared';
import { api } from '../../lib/connection';
import { navigate } from '../../lib/router';
import { EmptyState, Skeleton } from '../../components/ui';
import { currentStep, useCourseTarget } from '../course/course-target';
import { useGame, useLearnStats } from '../course/learn-stats';
import { useCachedLoad } from './Widgets';
import { pickCourse } from './widget-logic';

/**
 * Start page widget "Kurs" (2.32, B): the fixed path (`path`) or the progress of one course (`course`). Chosen after the
 * preview: a progress ring as the main display. Placeholders have the final size, so nothing below moves (PROJECT.md
 * "Kein Springen beim Nachladen").
 */

/** Progress ring with the share in percent in its middle. */
export function ProgressRing({ share, size = 52 }: { share: number; size?: number }) {
  const r = (size - 6) / 2;
  const c = 2 * Math.PI * r;
  const p = Math.max(0, Math.min(1, share));
  return (
    <svg className="cw-ring" width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={t('{n} % erledigt', { n: Math.round(p * 100) })}>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--border)" strokeWidth="5" />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke={p >= 1 ? 'var(--success)' : 'var(--accent)'}
        strokeWidth="5"
        strokeLinecap="round"
        strokeDasharray={`${c * p} ${c}`}
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
      />
      <text x="50%" y="50%" dominantBaseline="central" textAnchor="middle" className="cw-ring-text">
        {Math.round(p * 100)}%
      </text>
    </svg>
  );
}

function openStep(s: CourseTrackStep) {
  if (s.vaultId) navigate({ name: 'course', vaultId: s.vaultId, path: null });
  else navigate({ name: 'learn', view: 'track' });
}

/** The placeholder in the widget's own layout (ring, two lines, the button row): the same height as when loaded. */
function Loading({ size, title }: { size: WidgetSize; title: string }) {
  const main = (
    <div className="cw-main">
      <Skeleton width={52} height={52} label={false} className="cw-ring-skel" />
      <div className="cw-text">
        <Skeleton width="62%" height={15} label={false} />
        <Skeleton width="42%" height={11} label={false} />
      </div>
    </div>
  );
  const foot = (
    <div className="cw-foot">
      <span className="cw-spacer" />
      <Skeleton width={96} height={28} />
    </div>
  );
  return (
    <div className={`course-widget size-${size}`} aria-busy="true">
      <h3 className="widget-title">
        <GraduationCap size={14} /> {title}
      </h3>
      {size === 'large' ? (
        <div className="cw-large">
          <div className="cw-large-main">
            {main}
            <div className="cw-steps" aria-hidden>
              <i />
            </div>
            {foot}
          </div>
          <div />
        </div>
      ) : (
        <>
          {main}
          {foot}
        </>
      )}
    </div>
  );
}

export function CourseWidget({ cfg, size }: { cfg: WidgetConfig<'course'>; size: WidgetSize }) {
  return cfg.mode === 'course' ? <OneCourse cfg={cfg} size={size} /> : <PathWidget size={size} />;
}

/** The fixed path: the step to go on with, how far along, what is due. */
function PathWidget({ size }: { size: WidgetSize }) {
  const target = useCourseTarget();
  const { stats } = useLearnStats();
  const game = useGame();
  if (target === null) return <Loading size={size} title={t('Dein Pfad')} />;
  if (!target.target || target.lost)
    return (
      <div className="course-widget">
        <h3 className="widget-title">
          <Flag size={14} /> {t('Dein Pfad')}
        </h3>
        <EmptyState
          compact
          icon={<Target size={22} />}
          title={target.lost ? t('Dein Ziel ist nicht mehr erreichbar') : t('Noch kein Ziel festgelegt')}
          hint={t('Wähle einen Kurs als Ziel, dann zeigt das Widget den Weg dorthin.')}
          action={
            <button type="button" className="btn small" onClick={() => navigate({ name: 'courses' })}>
              {t('Ziel festlegen')}
            </button>
          }
        />
      </div>
    );
  const total = target.steps.length;
  const share = total ? target.passed / total : 0;
  const step = currentStep(target);
  const head = (
    <h3 className="widget-title">
      <button type="button" className="widget-title link-title" onClick={() => navigate({ name: 'learn', view: 'track' })}>
        <Flag size={14} /> {t('Dein Pfad zu {name}', { name: target.target.title })}
      </button>
    </h3>
  );
  const name = target.finished ? t('Pfad geschafft') : step ? (size === 'small' ? step.title : step.kind === 'missing' ? t('Als Nächstes fehlt: {name}', { name: step.title }) : t('Jetzt: {name}', { name: step.title })) : '';
  const sub = target.finished
    ? t('Alle {n} Schritte erledigt', { n: total })
    : [t('Schritt {n} von {m}', { n: target.current + 1, m: total }), size !== 'small' && step?.kind === 'course' && step.lessons > 0 ? t('Lektion {n} von {m}', { n: Math.min(step.done + 1, step.lessons), m: step.lessons }) : null].filter(Boolean).join(' · ');
  const due = stats && stats.due > 0 && (
    <button type="button" className="chip-btn" onClick={() => navigate({ name: 'practice' })} title={t('Zum Üben')}>
      <Repeat size={13} /> {size === 'small' ? stats.due : t('{n} fällig', { n: stats.due })}
    </button>
  );
  const game1 = game && stats && (
    <>
      <span className="chip-flat is-warn" title={t('Serie')}>
        <Flame size={13} /> {size === 'small' ? stats.streak.days : stats.streak.days === 1 ? t('1 Tag') : t('{n} Tage', { n: stats.streak.days })}
      </span>
      {size !== 'small' && (
        <span className="chip-flat is-accent">
          <Star size={13} /> {t('{n} XP', { n: stats.xp })}
        </span>
      )}
    </>
  );
  const go = step && !target.finished && (
    <button type="button" className="btn small primary" onClick={() => openStep(step)}>
      {size !== 'small' && <Play size={13} />} {t('Weiter')}
    </button>
  );
  const main = (
    <div className="cw-main">
      <ProgressRing share={target.finished ? 1 : share} />
      <div className="cw-text">
        <div className="cw-step">{target.finished ? <><Check size={15} /> {name}</> : name}</div>
        <div className="cw-sub">{sub}</div>
      </div>
    </div>
  );
  const foot = (
    <div className="cw-foot">
      {game1}
      {due}
      <span className="cw-spacer" />
      {size === 'large' && (
        <button type="button" className="btn small" onClick={() => navigate({ name: 'practice' })}>
          {t('Üben')}
        </button>
      )}
      {go}
    </div>
  );
  if (size !== 'large')
    return (
      <div className={`course-widget size-${size}`} data-testid="course-widget">
        {head}
        {main}
        {foot}
      </div>
    );
  // At most five steps: the list never makes the widget taller than its placeholder (min-height of .cw-large).
  const shown = target.steps.slice(0, 5);
  return (
    <div className="course-widget size-large" data-testid="course-widget">
      {head}
      <div className="cw-large">
        <div className="cw-large-main">
          {main}
          <div className="cw-steps" aria-hidden>
            {target.steps.map((s, i) => (
              <i key={s.key} className={s.status === 'done' ? 'is-done' : s.skipped ? 'is-skipped' : i === target.current ? 'is-now' : ''} />
            ))}
          </div>
          {foot}
        </div>
        <ol className="cw-list">
          {shown.map((s, i) => (
            <li key={s.key} className={s.status === 'done' ? 'is-done' : s.skipped ? 'is-skipped' : i === target.current ? 'is-now' : ''}>
              <span className="cw-n">{s.status === 'done' ? <Check size={11} /> : i + 1}</span>
              <span className="cw-name">{s.title}</span>
            </li>
          ))}
          {target.steps.length > shown.length && <li className="cw-more">{t('+ {n} weitere', { n: target.steps.length - shown.length })}</li>}
        </ol>
      </div>
    </div>
  );
}

/** One course: lessons done, quiz share, XP and practice due of this course. */
function OneCourse({ cfg, size }: { cfg: WidgetConfig<'course'>; size: WidgetSize }) {
  const { data } = useCachedLoad('course-widget', () => Promise.all([api.courses(), api.vaults()]), 60_000);
  const { stats } = useLearnStats();
  const game = useGame();
  if (!data) return <Loading size={size} title={t('Kurs')} />;
  const course = pickCourse(data[0], data[1], cfg.courseId);
  if (!course)
    return (
      <div className="course-widget">
        <h3 className="widget-title">
          <GraduationCap size={14} /> {t('Kurs')}
        </h3>
        <EmptyState compact icon={<GraduationCap size={22} />} title={cfg.courseId ? t('Dieser Kurs ist nicht mehr da') : t('Noch kein Kurs')} hint={t('Kurse findest du unter „Lernen“.')} />
      </div>
    );
  const per = stats?.courses?.find((c) => c.vaultId === course.vaultId);
  const finished = course.lessons > 0 && course.done >= course.lessons;
  const share = course.lessons ? course.done / course.lessons : 0;
  const quiz = per?.quizShare != null ? t('Quiz {n} %', { n: Math.round(per.quizShare * 100) }) : null;
  return (
    <div className={`course-widget size-${size}`} data-testid="course-widget">
      <h3 className="widget-title">
        <GraduationCap size={14} /> {course.name}
      </h3>
      <div className="cw-main">
        <ProgressRing share={share} />
        <div className="cw-text">
          <div className="cw-step">{finished ? t('Abgeschlossen') : course.done ? t('Lektion {n}', { n: course.done + 1 }) : t('Noch nicht begonnen')}</div>
          <div className="cw-sub">{[size === 'small' ? `${course.done}/${course.lessons}` : t('{done} von {n} Lektionen', { done: course.done, n: course.lessons }), quiz].filter(Boolean).join(' · ')}</div>
        </div>
      </div>
      <div className="cw-foot">
        {game && per && per.xp > 0 && size !== 'small' && (
          <span className="chip-flat is-accent">
            <Star size={13} /> {t('{n} XP', { n: per.xp })}
          </span>
        )}
        {per && per.due > 0 && (
          <button type="button" className="chip-btn" onClick={() => navigate({ name: 'practice' })} title={t('Zum Üben')}>
            <Repeat size={13} /> {size === 'small' ? per.due : t('{n} fällig', { n: per.due })}
          </button>
        )}
        <span className="cw-spacer" />
        <button type="button" className="btn small primary" onClick={() => navigate({ name: 'course', vaultId: course.vaultId, path: null })}>
          {size !== 'small' && <Play size={13} />} {finished ? t('Öffnen') : size === 'small' ? t('Weiter') : t('Weitermachen')}
        </button>
      </div>
    </div>
  );
}
