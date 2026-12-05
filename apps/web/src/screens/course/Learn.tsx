import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { BookOpen, Check, Code2, Flame, GraduationCap, Lightbulb, Medal, Repeat, Sparkles, Star, Target, Trophy, X } from 'lucide-react';
import { t, type LearnBadgeId, type LearnStatsDTO, type PracticeItemDTO, type UiLeaf, type UiValue } from '@vault/shared';

type QuizLeaf = Extract<UiLeaf, { type: 'quiz' }>;
import { api } from '../../lib/connection';
import { navigate } from '../../lib/router';
import { updateSettings, useSettings } from '../../lib/settings';
import { toastError, useApp } from '../../lib/store';
import { EmptyState, LoadFailed, Skeleton } from '../../components/ui';
import { Toggle } from '../../components/settings-ui';
import { useCourseMapStore } from './course-map-store';
import { LearnSection } from './learn-ui';
import { AiMarkdown } from '../ai/Markdown';
import { UiQuiz } from '../ai/ui/UiLearn';
import { TUTOR_EVENT, type TutorRequest } from '../ai/ui/UiExercise';

/**
 * 2.29 (L-1 to L-3): learning across courses – the practice page (due quiz questions and cards, one at a time), XP,
 * level, streak and badges; the chip in a course's header; the tutor of a lesson (L-2). XP and the rest are worked
 * out on the server; here they are only shown. "Spielelemente" can be switched off (`appearance.courseGame`).
 */

export { reloadLearnStats, useGame, useLearnStats } from './learn-stats';
import { reloadLearnStats, useGame, useLearnStats } from './learn-stats';

// A function: `t` must run when shown (English loads later than this module).
const badges = (): Record<LearnBadgeId, { title: string; text: string; icon: ReactNode }> => ({
  'first-lesson': { title: t('Erste Lektion'), text: t('Eine Lektion abgeschlossen.'), icon: <BookOpen size={18} /> },
  'first-quiz': { title: t('Quiz bestanden'), text: t('Ein Quiz bestanden.'), icon: <Target size={18} /> },
  'quiz-perfect': { title: t('Fehlerfrei'), text: t('Ein Quiz ohne Fehler.'), icon: <Star size={18} /> },
  'first-exercise': { title: t('Erster Code'), text: t('Eine Code-Übung bestanden.'), icon: <Code2 size={18} /> },
  'first-course': { title: t('Kurs geschafft'), text: t('Einen Kurs abgeschlossen.'), icon: <GraduationCap size={18} /> },
  'streak-3': { title: t('Drei Tage'), text: t('Drei Tage in Folge gelernt.'), icon: <Flame size={18} /> },
  'streak-7': { title: t('Eine Woche'), text: t('Sieben Tage in Folge gelernt.'), icon: <Flame size={18} /> },
  'streak-30': { title: t('Ein Monat'), text: t('Dreißig Tage in Folge gelernt.'), icon: <Trophy size={18} /> },
  'xp-100': { title: t('100 XP'), text: t('100 XP gesammelt.'), icon: <Sparkles size={18} /> },
  'xp-1000': { title: t('1000 XP'), text: t('1000 XP gesammelt.'), icon: <Medal size={18} /> },
  'review-50': { title: t('Drangeblieben'), text: t('50 Wiederholungen richtig.'), icon: <Repeat size={18} /> },
});

/** XP and streak in a course's header (a link to the practice page). */
export function LearnChip({ stats }: { stats: LearnStatsDTO | null }) {
  const game = useGame();
  if (!game || !stats) return null;
  return (
    <button
      type="button"
      className={`learn-chip ${stats.streak.today ? 'is-today' : ''}`}
      onClick={() => navigate({ name: 'practice' })}
      title={
        stats.course
          ? t('{days} Tage in Folge · {xp} XP in diesem Kurs, {all} XP gesamt · Stufe {level} – zum Üben', { days: stats.streak.days, xp: stats.course.xp, all: stats.xp, level: stats.level })
          : t('{days} Tage in Folge · {xp} XP · Stufe {level} – zum Üben', { days: stats.streak.days, xp: stats.xp, level: stats.level })
      }
    >
      <Flame size={14} aria-hidden /> {stats.streak.days}
      {/* 2.31 (D, L-5): in a course its own XP, not the total. */}
      <span className="learn-chip-xp">{t('{n} XP', { n: stats.course?.xp ?? stats.xp })}</span>
    </button>
  );
}

function LevelBar({ stats }: { stats: LearnStatsDTO }) {
  const share = Math.min(1, (stats.xp - stats.levelFrom) / Math.max(1, stats.levelTo - stats.levelFrom));
  return (
    <div className="learn-level">
      <div className="learn-level-head">
        <b>{t('Stufe {n}', { n: stats.level })}</b>
        <span className="faint">{t('{xp} von {to} XP', { xp: stats.xp, to: stats.levelTo })}</span>
      </div>
      <div className="learn-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)} aria-label={t('Fortschritt zur nächsten Stufe')}>
        <i style={{ width: `${share * 100}%` }} />
      </div>
    </div>
  );
}

export function LearnSummary({ stats }: { stats: LearnStatsDTO }) {
  return (
    <div className="learn-summary">
      <div className={`learn-stat ${stats.streak.today ? 'is-hot' : ''}`}>
        <Flame size={20} aria-hidden />
        <div>
          <b>{stats.streak.days === 1 ? t('1 Tag') : t('{n} Tage', { n: stats.streak.days })}</b>
          <span>{stats.streak.today ? t('Heute schon gelernt') : stats.streak.days ? t('Lern heute, damit die Serie hält') : t('Lern heute und starte eine Serie')}</span>
        </div>
      </div>
      <div className="learn-stat">
        <Sparkles size={20} aria-hidden />
        <div>
          <b>{t('{n} XP', { n: stats.xp })}</b>
          <span>{t('heute +{n}', { n: stats.today })}</span>
        </div>
      </div>
      <div className="learn-stat">
        <Trophy size={20} aria-hidden />
        <div>
          <b>{t('Bestwert {n}', { n: stats.streak.best })}</b>
          <span>{stats.streak.joker ? t('Joker frei: ein Tag Pause schadet nicht') : t('Joker diese Woche verbraucht')}</span>
        </div>
      </div>
      <LevelBar stats={stats} />
    </div>
  );
}

export function BadgeGrid({ stats }: { stats: LearnStatsDTO }) {
  const BADGES = badges();
  return (
    <ul className="learn-badges">
      {stats.badges.map((b) => (
        <li key={b.id} className={b.earned ? 'is-earned' : ''} title={b.earned && b.at ? t('Erreicht am {date}', { date: new Date(b.at).toLocaleDateString() }) : t('Noch nicht erreicht')}>
          <span className="learn-badge-icon" aria-hidden>
            {BADGES[b.id].icon}
          </span>
          <b>{BADGES[b.id].title}</b>
          <span>{BADGES[b.id].text}</span>
        </li>
      ))}
    </ul>
  );
}

/* ---------------- the practice page ---------------- */

/** "XP und Serie zeigen" – in the head of "Lernen" while the tab "Üben" is open. */
export function PracticeToggle() {
  const game = useGame();
  return (
    <span className="learn-toggle">
      <span className="learn-toggle-label">{t('XP und Serie zeigen')}</span>
      <Toggle label={t('XP und Serie zeigen')} checked={game} onChange={(v) => updateSettings({ appearance: { courseGame: v } })} />
    </span>
  );
}

/**
 * 2.31 (D): each course the reader learned in – XP (with game elements on), checked quizzes as a share, what is due.
 * Names and areas come from the map's copy; a course no longer on it is left out.
 */
export function CourseProgressTable({ stats }: { stats: LearnStatsDTO }) {
  const game = useGame();
  const { map } = useCourseMapStore();
  const rows = (stats.courses ?? [])
    .map((c) => ({ ...c, course: map?.courses.find((x) => x.vaultId === c.vaultId) }))
    .filter((r) => r.course)
    .sort((a, b) => b.due - a.due || b.xp - a.xp || a.course!.name.localeCompare(b.course!.name, 'de'));
  if (!map) return <Skeleton variant="rows" count={3} />;
  if (!rows.length) return <EmptyState compact title={t('Noch kein Fortschritt')} hint={t('Sobald du in einem Kurs Fragen beantwortest, steht er hier mit XP und Quizquote.')} />;
  const areaColor = (id: string | null) => map.areas.find((a) => a.id === id)?.color ?? 'none';
  return (
    <div className={`learn-progress ${game ? '' : 'no-game'}`} role="table" aria-label={t('Fortschritt je Kurs')}>
      <div className="learn-progress-row is-head" role="row">
        <span role="columnheader">{t('Kurs')}</span>
        {game && (
          <span role="columnheader" className="is-num">
            {t('XP')}
          </span>
        )}
        <span role="columnheader" className="is-quiz">
          {t('Quizquote')}
        </span>
        <span role="columnheader" className="is-num">
          {t('Fällig')}
        </span>
      </div>
      {rows.map((r) => (
        <div key={r.vaultId} className="learn-progress-row" role="row" data-course={r.vaultId}>
          <span role="cell" className="learn-progress-name">
            <i className={`cm-swatch tone-${areaColor(r.course!.areaId)}`} aria-hidden />
            <button type="button" className="link-btn" onClick={() => navigate({ name: 'course', vaultId: r.vaultId, path: null })}>
              {r.course!.name}
            </button>
          </span>
          {game && (
            <span role="cell" className="is-num">
              {r.xp}
            </span>
          )}
          <span role="cell" className="is-quiz">
            {r.quizShare === null ? (
              <span className="faint">–</span>
            ) : (
              <>
                <span className={`learn-bar ${r.quizShare >= 1 ? 'is-done' : ''}`} aria-hidden>
                  <i style={{ width: `${Math.round(r.quizShare * 100)}%` }} />
                </span>
                <span className="faint">{t('{n} %', { n: Math.round(r.quizShare * 100) })}</span>
              </>
            )}
          </span>
          <span role="cell" className="is-num">
            {r.due ? <b>{r.due}</b> : <span className="faint">–</span>}
          </span>
        </div>
      ))}
    </div>
  );
}

/**
 * The tab "Üben" of "Lernen" (2.29 its own page). 2.31 (D): the round first (its place keeps its size while loading and
 * when nothing is due), then "Fortschritt" (streak, XP, level, each course), then the badges.
 */
export function PracticeBody() {
  const game = useGame();
  const { stats, failed, reload } = useLearnStats();
  const [items, setItems] = useState<PracticeItemDTO[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [at, setAt] = useState(0);
  const [tally, setTally] = useState({ right: 0, wrong: 0, xp: 0 });
  const load = useCallback(() => {
    setItems(null);
    setLoadError(false);
    setAt(0);
    setTally({ right: 0, wrong: 0, xp: 0 });
    api.practice().then(setItems, () => {
      setLoadError(true);
      setItems([]);
    });
  }, []);
  useEffect(load, [load]);
  const item = items?.[at] ?? null;
  const answered = (r: { right: boolean; xp: number }) => {
    setTally((s) => ({ right: s.right + (r.right ? 1 : 0), wrong: s.wrong + (r.right ? 0 : 1), xp: s.xp + r.xp }));
    reload();
  };
  return (
    <>
      <LearnSection id="ueben-runde" title={t('Runde')} count={items?.length ? t('{n} fällig', { n: items.length }) : undefined}>
        <section className="learn-card learn-round" aria-live="polite" aria-busy={items === null}>
          {items === null ? (
            <div className="learn-round-skel" aria-hidden>
              <Skeleton width="40%" label={false} />
              <Skeleton width="80%" height={18} label={false} />
              <Skeleton width="100%" height={38} label={false} />
              <Skeleton width="100%" height={38} label={false} />
              <Skeleton width="100%" height={38} label={false} />
            </div>
          ) : loadError ? (
            <LoadFailed onRetry={load} compact={false} />
          ) : !items.length ? (
            <EmptyState
              icon={<Check size={22} />}
              title={t('Nichts fällig')}
              hint={
                stats?.items
                  ? t('Alles wiederholt. Die nächsten Fragen kommen, sobald sie fällig sind.')
                  : t('Beantworte Quizfragen und Lernkarten in deinen Kursen – sie kommen hier zur Wiederholung, wenn sie fällig sind.')
              }
              action={
                <button type="button" className="btn small" onClick={() => navigate({ name: 'learn' })}>
                  {t('Zu den Kursen')}
                </button>
              }
            />
          ) : !item ? (
            <EmptyState
              icon={<Trophy size={22} />}
              title={t('Runde geschafft')}
              hint={
                <>
                  {t('{right} richtig, {wrong} noch nicht', tally)}
                  {game && tally.xp > 0 && <span className="learn-xp"> · {t('+{n} XP', { n: tally.xp })}</span>}
                </>
              }
              action={
                <button type="button" className="btn small" onClick={load}>
                  {t('Weiter üben')}
                </button>
              }
            />
          ) : (
            <PracticeItem key={`${item.vaultId}|${item.path}|${item.block}|${item.item}|${at}`} item={item} n={at + 1} of={items.length} onAnswered={answered} onNext={() => setAt((i) => i + 1)} />
          )}
        </section>
      </LearnSection>
      <LearnSection id="ueben-fortschritt" title={t('Fortschritt')}>
        {failed ? (
          <LoadFailed onRetry={reload} />
        ) : !stats ? (
          <Skeleton variant="rows" count={4} />
        ) : (
          <div className="learn-progress-wrap">
            {game && <LearnSummary stats={stats} />}
            <CourseProgressTable stats={stats} />
          </div>
        )}
      </LearnSection>
      {game && stats && (
        <LearnSection id="ueben-abzeichen" title={t('Abzeichen')} count={t('{n} von {m}', { n: stats.badges.filter((b) => b.earned).length, m: stats.badges.length })}>
          <BadgeGrid stats={stats} />
        </LearnSection>
      )}
    </>
  );
}

function PracticeItem({ item, n, of, onAnswered, onNext }: { item: PracticeItemDTO; n: number; of: number; onAnswered: (r: { right: boolean; xp: number }) => void; onNext: () => void }) {
  const [vars, setVars] = useState<Record<string, UiValue>>({});
  const [result, setResult] = useState<{ right: boolean; xp: number } | null>(null);
  const [flipped, setFlipped] = useState(false);
  const sent = useRef(false);
  const send = async (answer: { picked?: number[]; typed?: string[]; known?: boolean }) => {
    if (sent.current) return;
    sent.current = true;
    try {
      const r = await api.practiceAnswer({ vaultId: item.vaultId, path: item.path, block: item.block, item: item.item, ...answer });
      setResult(r);
      onAnswered(r);
    } catch (e) {
      sent.current = false;
      toastError(e);
    }
  };
  // The quiz checks itself; its answer goes to the server once it is checked.
  useEffect(() => {
    const st = vars.p as { checked?: boolean; answers?: number[][]; texts?: string[][] } | undefined;
    if (st?.checked && !sent.current) void send({ picked: st.answers?.[0] ?? [], typed: st.texts?.[0] ?? [] });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vars]);
  return (
    <div className={`learn-item ${result ? 'is-answered' : ''}`}>
      <div className="learn-item-head">
        <span className="faint">
          {item.course} › {item.lesson}
        </span>
        <span className="learn-boxes" title={t('Kasten {n} von {m}: je höher, desto seltener kommt die Frage', { n: item.box + 1, m: 7 })}>
          {Array.from({ length: 7 }, (_, i) => (
            <i key={i} className={i <= item.box ? 'on' : ''} />
          ))}
        </span>
        <span className="faint">
          {n}/{of}
        </span>
      </div>
      {item.question ? (
        <UiQuiz node={{ type: 'quiz', var: 'p', questions: [item.question] as QuizLeaf['questions'], mode: 'step' }} ctx={{ vars, set: (patch) => setVars((v) => ({ ...v, ...patch })), readOnly: false }} />
      ) : item.card ? (
        <div className={`learn-flash ${flipped ? 'is-flipped' : ''}`}>
          <div className="learn-flash-front">
            <AiMarkdown text={item.card.front} />
          </div>
          {flipped ? (
            <>
              <div className="learn-flash-back">
                <AiMarkdown text={item.card.back} />
              </div>
              {!result && (
                <div className="learn-actions">
                  <button type="button" className="btn small" onClick={() => void send({ known: false })}>
                    <X size={14} /> {t('Noch nicht')}
                  </button>
                  <button type="button" className="btn small primary" onClick={() => void send({ known: true })}>
                    <Check size={14} /> {t('Gewusst')}
                  </button>
                </div>
              )}
            </>
          ) : (
            <button type="button" className="btn small" onClick={() => setFlipped(true)}>
              {t('Antwort zeigen')}
            </button>
          )}
        </div>
      ) : null}
      {result && (
        <div className={`learn-result ${result.right ? 'is-ok' : 'is-bad'}`}>
          <span>{result.right ? t('Richtig – kommt später wieder') : t('Kommt bald noch einmal')}</span>
          {result.xp > 0 && <span className="learn-xp">{t('+{n} XP', { n: result.xp })}</span>}
          <span className="spacer" />
          <button type="button" className="btn small primary" onClick={onNext} autoFocus>
            {t('Weiter')}
          </button>
        </div>
      )}
    </div>
  );
}

/* ---------------- the tutor of a lesson (L-2) ---------------- */

/** "Hilfe" in a lesson: hints by level, the solution after two; also opened by a code exercise (with its code). */
export function TutorPanel({ vaultId, path, open, onClose }: { vaultId: string; path: string; open: boolean; onClose: () => void }) {
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [hints, setHints] = useState<string[]>([]);
  const [solution, setSolution] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setQuestion('');
    setAnswer('');
    setHints([]);
    setSolution(null);
  }, [path]);
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<TutorRequest>).detail ?? {};
      if (d.question !== undefined && d.question !== question) {
        setHints([]);
        setSolution(null);
      }
      setQuestion(d.question ?? '');
      setAnswer(d.answer ?? '');
    };
    window.addEventListener(TUTOR_EVENT, on);
    return () => window.removeEventListener(TUTOR_EVENT, on);
  }, [question]);
  const ask = async (level: 1 | 2 | 3) => {
    setBusy(true);
    try {
      const text = await api.courseHelp(vaultId, { path, level, ...(question.trim() ? { question: question.trim() } : {}), ...(answer.trim() ? { answer } : {}), hints });
      if (level === 3) setSolution(text);
      else setHints((h) => [...h, text]);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  if (!open) return null;
  return (
    <aside className="tutor-panel" aria-label={t('Lernhilfe')}>
      <div className="tutor-head">
        <Lightbulb size={16} aria-hidden />
        <h2>{t('Lernhilfe')}</h2>
        <span className="spacer" />
        <button type="button" className="icon-btn small" aria-label={t('Schließen')} onClick={onClose}>
          <X size={15} />
        </button>
      </div>
      <p className="faint">{t('Erst Denkanstöße, dann ein genauerer Hinweis – die Lösung gibt es nach zwei Hinweisen.')}</p>
      <label className="tutor-field">
        <span>{t('Wobei hängst du?')}</span>
        <textarea rows={3} value={question} placeholder={t('Frage oder Aufgabe, sonst geht es um die ganze Lektion')} onChange={(e) => setQuestion(e.target.value)} />
      </label>
      <label className="tutor-field">
        <span>{t('Dein Ansatz (freiwillig)')}</span>
        <textarea rows={answer.includes('\n') ? 6 : 2} value={answer} className={answer.includes('\n') ? 'is-code' : ''} onChange={(e) => setAnswer(e.target.value)} />
      </label>
      {hints.map((h, i) => (
        <div key={i} className="tutor-hint">
          <small>{t('Hinweis {n}', { n: i + 1 })}</small>
          <AiMarkdown text={h} />
        </div>
      ))}
      {solution && (
        <div className="tutor-hint is-solution">
          <small>{t('Lösung')}</small>
          <AiMarkdown text={solution} />
        </div>
      )}
      <div className="tutor-actions">
        {hints.length < 2 && (
          <button type="button" className="btn small primary" disabled={busy} onClick={() => void ask((hints.length + 1) as 1 | 2)}>
            {busy ? t('Denkt nach …') : hints.length ? t('Weiterer Hinweis') : t('Hinweis')}
          </button>
        )}
        <button type="button" className="btn small" disabled={busy || hints.length < 2 || !!solution} onClick={() => void ask(3)} title={hints.length < 2 ? t('Nach zwei Hinweisen') : undefined}>
          {t('Lösung zeigen')}
        </button>
      </div>
    </aside>
  );
}
