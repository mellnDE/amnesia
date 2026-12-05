import { useEffect, useMemo, useState, type MouseEvent, type ReactNode } from 'react';
import 'katex/dist/katex.min.css';
import { ArrowLeft, BookOpen, Check, Flag, Flame, GraduationCap, Map as MapIcon, Play, Plus, Repeat, Search, Sparkles } from 'lucide-react';
import { t, tn, type CourseMapCourse, type CourseTargetDTO, type CourseTrackStep, type LearnCourseStats, type LearnStatsDTO, type VaultDTO } from '@vault/shared';
import { api } from '../../lib/connection';
import { navigate } from '../../lib/router';
import { toastError, useApp } from '../../lib/store';
import { EmptyState, LoadFailed, openMenu, Skeleton, type MenuEntry } from '../../components/ui';
import { Segmented } from '../../components/settings-ui';
import { useAi } from '../ai/store';
import { OverviewTopbar } from '../VaultListScreen';
import { CourseMap, NewAreaButton } from './CourseMap';
import { PracticeBody, PracticeToggle, useGame, useLearnStats } from './Learn';
import { useCourseMapStore } from './course-map-store';
import { courseState, foundations, groupCourses, isFiltered, NO_FILTER } from './learn-filter';
import { LearnSection, levelText, useCourseFilter } from './learn-ui';
import { clearCourseTarget, currentStep, setCourseTarget, skipCourseStep, useCourseTarget } from './course-target';
import { ThemeBubbles } from '../../components/ThemeBubbles';

/**
 * The area "Lernen" (2.30, B): one page with the tabs "Kurse" (tiles of all courses by area), "Karte" (the course map)
 * and "Üben" (practice). 2.31: one fixed bar for all three (A), on "Kurse" the band "Heute", search and filters, every
 * area with its planned topics (C), progress per course (D). The track is a page of its own (`#/learn/track`).
 * Courses no longer show on the start page.
 */

export type LearnTab = 'kurse' | 'karte' | 'ueben';

/** Opens Ask AI with "/kurs …" ready to send (nothing starts by itself; the user's choice 2026-11-15). */
export function askCourse(title: string, forCourse?: string) {
  const text = `/kurs ${title}${forCourse ? ` (${t('als Vorkenntnis für den Kurs „{name}“', { name: forCourse })})` : ''}`;
  useAi.setState({ draftText: text });
  navigate({ name: 'ai', chatId: null });
}

/** Opens the step of a track: a course where the reader left it, a missing topic on the track page. */
export function openStep(s: CourseTrackStep) {
  if (s.vaultId) navigate({ name: 'course', vaultId: s.vaultId, path: null });
  else navigate({ name: 'learn', view: 'track' });
}

const share = (c: { done: number; lessons: number }) => (c.lessons ? Math.round((c.done / c.lessons) * 100) : 0);

/** The vaults (descriptions, last opened) for the tiles: kept between visits like the map (2.31, B/C). */
let vaultCache: Map<string, VaultDTO> | null = null;
let vaultUser: string | null = null;
function useVaultInfo(): Map<string, VaultDTO> | null {
  const user = useApp((s) => s.user?.id ?? null);
  const [vaults, setVaults] = useState(() => (vaultUser === user ? vaultCache : null));
  useEffect(() => {
    let live = true;
    api.vaults().then(
      (list) => {
        vaultCache = new Map(list.map((v) => [v.id, v]));
        vaultUser = user;
        if (live) setVaults(vaultCache);
      },
      () => {
        if (live) setVaults((v) => v ?? new Map());
      },
    );
    return () => {
      live = false;
    };
  }, [user]);
  return vaults;
}

/**
 * The band "Heute" over the tiles (2.31, C; replaces the track band there): the next step of the track with one button,
 * the practice due and – with game elements – streak and XP. A fixed height, a placeholder of the same size while it
 * loads: nothing under it moves.
 */
export function TodayBand({ target, stats, game }: { target: CourseTargetDTO | null; stats: LearnStatsDTO | null; game: boolean }) {
  if (target === null)
    return (
      <div className="learn-today is-loading" aria-busy="true">
        <Skeleton width={34} height={34} label={false} className="learn-today-icon-skel" />
        <div className="learn-today-text">
          <Skeleton width="42%" height={11} label={false} />
          <Skeleton width="64%" height={15} label={false} />
        </div>
        <Skeleton width={180} height={28} />
      </div>
    );
  const step = currentStep(target);
  const due =
    stats && stats.due > 0 ? (
      <button type="button" className="learn-today-chip" onClick={() => navigate({ name: 'practice' })} title={t('Zum Üben')}>
        <Repeat size={14} aria-hidden /> <b>{stats.due}</b> {t('fällig')}
      </button>
    ) : null;
  const streak =
    game && stats ? (
      <span className="learn-today-chip is-flat" title={t('Stufe {n}', { n: stats.level })}>
        <Flame size={14} aria-hidden className="learn-flame" /> <b>{stats.streak.days}</b> {stats.streak.days === 1 ? t('Tag') : t('Tage')} · {t('{n} XP', { n: stats.xp })}
      </span>
    ) : null;
  let icon = <Flag size={16} />;
  let sub: ReactNode;
  let title: ReactNode;
  let dots: ReactNode = null;
  let action: ReactNode;
  if (target.lost) {
    sub = t('Heute');
    title = t('Dein Ziel ist nicht mehr erreichbar');
    action = (
      <button type="button" className="btn small" onClick={() => void clearCourseTarget()}>
        {t('Ziel entfernen')}
      </button>
    );
  } else if (!target.target) {
    sub = t('Heute');
    title = (
      <>
        {t('Noch kein Ziel')} <span className="learn-today-soft">· {t('lege eins fest, dann führt dich ein fester Pfad dorthin')}</span>
      </>
    );
    action = (
      <button type="button" className="btn small" onClick={() => navigate({ name: 'courses' })}>
        {t('Ziel festlegen')}
      </button>
    );
  } else {
    const total = target.steps.length;
    icon = target.finished ? <Check size={16} /> : icon;
    sub = (
      <>
        {target.finished ? t('Ziel erreicht: {name}', { name: target.target.title }) : t('Heute · Dein Pfad zu {name} · Schritt {n} von {m}', { name: target.target.title, n: target.current + 1, m: total })}
        {' · '}
        <button type="button" className="link-btn" onClick={() => navigate({ name: 'learn', view: 'track' })}>
          {t('Pfad ansehen')}
        </button>
      </>
    );
    title = target.finished ? (
      t('Pfad geschafft – alle Schritte erledigt')
    ) : step ? (
      <>
        {step.kind === 'missing' ? t('Als Nächstes fehlt noch: {name}', { name: step.title }) : t('Weiter mit: {name}', { name: step.title })}
        {step.kind === 'course' && step.lessons > 0 && <span className="learn-today-soft"> · {t('{done} von {n} Lektionen', { done: step.done, n: step.lessons })}</span>}
      </>
    ) : (
      ''
    );
    dots = (
      <div className="learn-track-dots" aria-hidden>
        {target.steps.map((s, i) => (
          <i key={s.key} className={s.status === 'done' ? 'is-done' : s.skipped ? 'is-skipped' : i === target.current ? 'is-current' : s.kind === 'missing' ? 'is-missing' : ''} />
        ))}
      </div>
    );
    action = step ? (
      <button type="button" className="btn primary small" onClick={() => openStep(step)}>
        <Play size={14} /> {t('Weiter')}
      </button>
    ) : null;
  }
  return (
    <div className={`learn-today ${target.finished ? 'is-done' : ''}`} data-testid="learn-today">
      <span className="learn-today-icon" aria-hidden>
        {icon}
      </span>
      <div className="learn-today-text">
        <div className="learn-today-sub">{sub}</div>
        <div className="learn-today-title">{title}</div>
        {dots}
      </div>
      <div className="learn-today-actions">
        {due}
        {streak}
        {action}
      </div>
    </div>
  );
}

function CourseTile({ c, vault, target, found, progress, game, onMenu }: { c: CourseMapCourse; vault?: VaultDTO; target: CourseTargetDTO | null; found?: { done: number; of: number }; progress?: LearnCourseStats; game: boolean; onMenu: (e: MouseEvent) => void }) {
  const p = share(c);
  const done = courseState(c) === 'fertig';
  const at = target?.target ? target.steps.findIndex((s) => s.vaultId === c.vaultId) : -1;
  const isTarget = target?.target?.vaultId === c.vaultId;
  const perf = [game && progress?.xp ? t('{n} XP', { n: progress.xp }) : '', progress?.quizShare != null ? t('Quiz {n} %', { n: Math.round(progress.quizShare * 100) }) : ''].filter(Boolean).join(' · ');
  return (
    <button type="button" className="vault-card learn-tile" onClick={() => navigate({ name: 'course', vaultId: c.vaultId, path: null })} onContextMenu={onMenu} data-course={c.vaultId}>
      <h3>
        <BookOpen size={16} aria-hidden /> <span>{c.name}</span>
      </h3>
      <span className="learn-tile-tags">
        {c.level && <span className="learn-tag is-level">{levelText(c.level)}</span>}
        {isTarget ? <span className="learn-tag is-target">{t('Ziel')}</span> : at >= 0 ? <span className="learn-tag">{t('Pfad · {n}', { n: at + 1 })}</span> : null}
      </span>
      <p>{vault?.description || c.topic || ' '}</p>
      <span className={`learn-bar ${done ? 'is-done' : ''}`} aria-hidden>
        <i style={{ width: `${done ? 100 : p}%` }} />
      </span>
      <span className="meta learn-tile-meta">
        <span>{done ? t('{done} / {n} · fertig', { done: c.done, n: c.lessons }) : t('{done} / {n} Lektionen', { done: c.done, n: c.lessons })}</span>
        <span>{perf}</span>
      </span>
      <span className="meta learn-tile-meta">
        {found?.of ? <span className={found.done >= found.of ? 'is-met' : ''}>{t('Grundlagen {n} von {m}', { n: found.done, m: found.of })}</span> : <span>{t('keine Grundlagen nötig')}</span>}
      </span>
    </button>
  );
}

function PlannedTile({ title, step }: { title: string; step: number | null }) {
  return (
    <div className="vault-card learn-tile is-planned" data-planned={title}>
      <h3>
        <Sparkles size={16} aria-hidden /> <span>{title}</span>
      </h3>
      <span className="learn-tile-tags">
        <span className="learn-tag is-plan">{t('geplant')}</span>
        {step !== null && <span className="learn-tag">{t('Pfad · {n}', { n: step })}</span>}
      </span>
      <p>{t('Thema aus der Karte – dafür gibt es noch keinen Kurs.')}</p>
      <span className="learn-tile-foot">
        <span className="faint">{t('noch kein Kurs')}</span>
        <button type="button" className="btn small" onClick={() => askCourse(title)}>
          <Sparkles size={14} /> {t('Mit KI erstellen')}
        </button>
      </span>
    </div>
  );
}

function TileSkeleton() {
  return (
    <div className="vault-card learn-tile is-skeleton" aria-hidden>
      <Skeleton width="70%" height={16} label={false} />
      <Skeleton width={80} height={14} label={false} />
      <Skeleton width="95%" height={11} label={false} />
      <Skeleton width="60%" height={11} label={false} />
      <span className="spacer" />
      <Skeleton width="100%" height={5} label={false} />
      <Skeleton width="45%" height={10} label={false} />
    </div>
  );
}

function FilterRow({ shown, total }: { shown: number; total: number }) {
  const [f, set] = useCourseFilter();
  return (
    <div className="learn-filters">
      <label className="learn-search">
        <Search size={14} aria-hidden />
        <input type="search" value={f.q} placeholder={t('Kurse durchsuchen …')} aria-label={t('Kurse durchsuchen')} onChange={(e) => set({ q: e.target.value })} />
      </label>
      <Segmented
        label={t('Stand')}
        value={f.state}
        onChange={(v) => set({ state: v })}
        options={[
          { value: 'alle', label: t('Alle') },
          { value: 'offen', label: t('Offen') },
          { value: 'begonnen', label: t('Begonnen') },
          { value: 'fertig', label: t('Fertig') },
        ]}
      />
      <Segmented
        label={t('Stufe')}
        value={f.level}
        onChange={(v) => set({ level: v })}
        options={[
          { value: 'alle', label: t('Alle Stufen') },
          { value: 'einsteiger', label: t('Einsteiger') },
          { value: 'fortgeschritten', label: t('Fortgeschritten') },
          { value: 'experte', label: t('Experte') },
        ]}
      />
      {isFiltered(f) && (
        <button type="button" className="btn ghost small" onClick={() => set(NO_FILTER)}>
          {t('Zurücksetzen')}
        </button>
      )}
      <span className="learn-filter-count">{t('{n} von {m} Kursen', { n: shown, m: total })}</span>
    </div>
  );
}

function CoursesTab({ target, stats, game }: { target: CourseTargetDTO | null; stats: LearnStatsDTO | null; game: boolean }) {
  const { map, error, reload } = useCourseMapStore();
  const vaults = useVaultInfo();
  const [f, setF] = useCourseFilter();
  const describe = (id: string) => vaults?.get(id)?.description ?? '';
  const groups = useMemo(() => (map ? groupCourses(map, f, describe) : []), [map, f, vaults]);
  const found = useMemo(() => (map ? foundations(map) : new Map<string, { done: number; of: number }>()), [map]);
  const menu = (c: CourseMapCourse) => (e: MouseEvent) => {
    e.preventDefault();
    const isTarget = target?.target?.vaultId === c.vaultId;
    const entries: MenuEntry[] = [
      { label: t('Kurs öffnen'), icon: <BookOpen size={14} />, onClick: () => navigate({ name: 'course', vaultId: c.vaultId, path: null }) },
      isTarget
        ? { label: t('Ziel entfernen'), icon: <Flag size={14} />, onClick: () => void clearCourseTarget() }
        : { label: t('Als Ziel festlegen'), icon: <Flag size={14} />, onClick: () => void setCourseTarget({ vaultId: c.vaultId }) },
      { label: t('Auf der Karte zeigen'), icon: <MapIcon size={14} />, onClick: () => navigate({ name: 'course', vaultId: c.vaultId, path: null, view: 'path' }) },
      ...(c.canEdit ? [{ label: t('Als Vault bearbeiten'), icon: <Sparkles size={14} />, onClick: () => navigate({ name: 'vault', vaultId: c.vaultId, path: null }) }] : []),
    ];
    openMenu(e, entries);
  };
  if (error && !map) return <LoadFailed onRetry={() => void reload()} compact={false} />;
  if (map && !map.courses.length && !map.links.length)
    return (
      <EmptyState
        icon={<GraduationCap size={22} />}
        title={t('Noch keine Kurse')}
        hint={t('Lass die KI mit „/kurs Thema“ einen Kurs anlegen – er erscheint dann hier, sortiert nach Bereichen.')}
        action={
          <button type="button" className="btn primary small" onClick={() => askCourse('')}>
            <Sparkles size={14} /> {t('Mit KI erstellen')}
          </button>
        }
      />
    );
  const band = <TodayBand target={target} stats={stats} game={game} />;
  if (!map || !vaults)
    return (
      <>
        {band}
        <FilterRow shown={0} total={0} />
        <div className="learn-section">
          <div className="vault-section-head">
            <Skeleton width={110} height={16} />
          </div>
          <div className="vault-grid learn-tiles">
            <TileSkeleton />
            <TileSkeleton />
            <TileSkeleton />
          </div>
        </div>
      </>
    );
  const filtered = isFiltered(f);
  const shown = groups.reduce((n, g) => n + g.courses.length, 0);
  const stepOf = (key: string) => {
    const i = target?.target ? target.steps.findIndex((s) => s.key === key) : -1;
    return i >= 0 ? i + 1 : null;
  };
  const started = filtered
    ? []
    : map.courses
        .filter((c) => courseState(c) === 'begonnen')
        .sort((a, b) => (vaults.get(b.vaultId)?.lastOpenedAt ?? '').localeCompare(vaults.get(a.vaultId)?.lastOpenedAt ?? ''))
        .slice(0, 3);
  const progressOf = (id: string) => stats?.courses?.find((c) => c.vaultId === id);
  return (
    <>
      {band}
      <FilterRow shown={shown} total={map.courses.length} />
      {filtered && !shown ? (
        <EmptyState
          icon={<Search size={22} />}
          title={t('Keine Kurse zu diesem Filter')}
          action={
            <button type="button" className="btn small" onClick={() => setF(NO_FILTER)}>
              {t('Filter zurücksetzen')}
            </button>
          }
        />
      ) : null}
      {started.length > 0 && (
        <LearnSection id="kurse-weiter" title={t('Weitermachen')}>
          <div className="learn-continue">
            {started.map((c) => (
              <button key={c.vaultId} type="button" className="learn-tile is-continue" onClick={() => navigate({ name: 'course', vaultId: c.vaultId, path: null })} onContextMenu={menu(c)}>
                <span className="learn-ring" style={{ ['--p' as string]: share(c) }} aria-hidden>
                  <span>{t('{n} %', { n: share(c) })}</span>
                </span>
                <span className="learn-continue-text">
                  <span className="learn-tile-name">{c.name}</span>
                  <span className="learn-tile-meta">{t('{done} von {n} Lektionen', { done: c.done, n: c.lessons })}</span>
                </span>
              </button>
            ))}
          </div>
        </LearnSection>
      )}
      {groups.map((g) => {
        const id = g.area?.id ?? 'none';
        const empty = !g.courses.length && !g.planned.length;
        return (
          <LearnSection
            key={id}
            id={`kurse-${id}`}
            className="learn-group"
            lead={<i className={`cm-swatch tone-${g.area?.color ?? 'none'}`} aria-hidden />}
            title={g.area?.name ?? t('Ohne Bereich')}
            count={
              <>
                {g.courses.length}
                {g.planned.length > 0 && <span className="learn-planned-count"> {t('+ {n} geplant', { n: g.planned.length })}</span>}
              </>
            }
            actions={
              !empty && (
                <button type="button" className="btn ghost small" onClick={() => askCourse('')} title={t('Neuer Kurs')}>
                  <Plus size={14} /> {t('Kurs')}
                </button>
              )
            }
          >
            <div className="vault-grid learn-tiles">
              {g.courses.map((c) => (
                <CourseTile key={c.vaultId} c={c} vault={vaults.get(c.vaultId)} target={target} found={found.get(c.vaultId)} progress={progressOf(c.vaultId)} game={game} onMenu={menu(c)} />
              ))}
              {g.planned.map((p) => (
                <PlannedTile key={p.key} title={p.title} step={stepOf(p.key)} />
              ))}
              {empty && (
                <div className="vault-card learn-tile is-empty-area">
                  <EmptyState
                    compact
                    title={t('Noch kein Kurs in diesem Bereich')}
                    action={
                      <button type="button" className="btn small" onClick={() => askCourse('')}>
                        <Sparkles size={14} /> {t('Neuer Kurs')}
                      </button>
                    }
                  />
                </div>
              )}
            </div>
          </LearnSection>
        );
      })}
    </>
  );
}

function Tabs({ tab, due }: { tab: LearnTab; due: number | null }) {
  const go = (to: LearnTab) => navigate(to === 'kurse' ? { name: 'learn' } : to === 'karte' ? { name: 'courses' } : { name: 'practice' });
  const item = (id: LearnTab, label: string, icon: ReactNode, extra?: ReactNode) => (
    <button type="button" role="tab" aria-selected={tab === id} className={tab === id ? 'active' : ''} onClick={() => go(id)}>
      {icon} {label}
      {extra}
    </button>
  );
  // The count keeps its place while loading and at zero (2.31, A): the tabs never move.
  const count = due === null ? <span className="learn-tab-count is-loading" aria-hidden /> : <span className={`learn-tab-count ${due > 0 ? '' : 'is-empty'}`} aria-hidden={due > 0 ? undefined : true}>{due > 99 ? '99+' : due}</span>;
  return (
    <div className="segmented learn-tabs" role="tablist" aria-label={t('Lernen')}>
      {item('kurse', t('Kurse'), <BookOpen size={14} />)}
      {item('karte', t('Karte'), <MapIcon size={14} />)}
      {item('ueben', t('Üben'), <Repeat size={14} />, count)}
    </div>
  );
}

/** Compact progress, streak, level/XP, and due-practice summary chips rendered beside the tabs in `.learn-head`. */
function LearnHeadSummary({ target, stats, game, tab }: { target: CourseTargetDTO | null; stats: LearnStatsDTO | null; game: boolean; tab: LearnTab }) {
  const levelShare = stats ? Math.min(1, Math.max(0, (stats.xp - stats.levelFrom) / Math.max(1, stats.levelTo - stats.levelFrom))) : 0;
  return (
    <>
      {target?.target && (
        <button
          type="button"
          className={`learn-head-pill is-goal ${target.finished ? 'is-done' : ''}`}
          onClick={() => navigate({ name: 'learn', view: 'track' })}
          title={t('Pfad ansehen')}
        >
          <Flag size={13} aria-hidden />
          <span className="learn-head-goal-title">{target.target.title}</span>
          <span className="learn-head-pill-meta">
            {target.passed}/{target.steps.length}
          </span>
        </button>
      )}
      {game && stats && (
        <>
          <span
            className={`learn-head-pill is-streak ${stats.streak.today ? 'is-today' : ''}`}
            title={stats.streak.today ? t('Heute schon gelernt') : stats.streak.days ? t('Lern heute, damit die Serie hält') : t('Lern heute und starte eine Serie')}
          >
            <Flame size={13} aria-hidden />
            <span>{tn(stats.streak.days, '1 Tag', '{n} Tage')}</span>
          </span>
          <span className="learn-head-pill is-level" title={t('{xp} von {to} XP', { xp: stats.xp, to: stats.levelTo })}>
            <span>
              {t('Lvl {n}', { n: stats.level })} · {t('{n} XP', { n: stats.xp })}
            </span>
            <span className="learn-head-bar" aria-hidden>
              <i style={{ width: `${Math.round(levelShare * 100)}%` }} />
            </span>
          </span>
        </>
      )}
      {stats && stats.due > 0 && tab !== 'ueben' && (
        <button type="button" className="learn-head-pill is-due" onClick={() => navigate({ name: 'practice' })} title={t('Zum Üben')}>
          <Repeat size={13} aria-hidden />
          <span>{t('{n} fällig', { n: stats.due })}</span>
        </button>
      )}
    </>
  );
}

/**
 * The one bar of "Lernen" (2.31, A): full width under the top bar, outside every scrolling box, a fixed height – back,
 * the title, the tabs on the left, optional summary pills beside the tabs, the tab's action on the right (a place of
 * fixed least width). Only what is under it changes. The track page uses it too, without tabs.
 */
export function LearnHead({ title, back, tabs, summary, actions, extra }: { title: string; back?: { label: string; onClick: () => void }; tabs?: ReactNode; summary?: ReactNode; actions?: ReactNode; extra?: ReactNode }) {
  // Without `back` (the "Lernen" page itself, 2.34): the top bar shows "Lernen" and leads home; the title is only
  // for screen readers.
  return (
    <header className={`learn-head ${tabs ? 'has-tabs' : ''} ${back ? '' : 'is-plain'}`}>
      {back && (
        <button className="icon-btn learn-head-back" onClick={back.onClick} aria-label={back.label} title={back.label}>
          <ArrowLeft size={17} />
        </button>
      )}
      <h1 className={back ? 'learn-head-title' : 'sr-only'}>{title}</h1>
      {extra}
      {tabs}
      {summary && <div className="learn-head-summary">{summary}</div>}
      <span className="spacer" />
      <div className="learn-head-actions">{actions}</div>
    </header>
  );
}

/** "Lernen" with its three tabs; `tab` comes from the address (`#/learn`, `#/learn/map`, `#/learn/practice`). */
export function LearnScreen({ tab, onLogout }: { tab: LearnTab; onLogout: () => void }) {
  const target = useCourseTarget();
  const { stats } = useLearnStats();
  const game = useGame();
  const hasSummary = Boolean(target?.target || (game && stats) || (stats && stats.due > 0 && tab !== 'ueben'));
  const action =
    tab === 'ueben' ? (
      <PracticeToggle />
    ) : tab === 'karte' ? (
      <NewAreaButton />
    ) : (
      <button type="button" className="btn small" onClick={() => askCourse('')}>
        <Plus size={14} /> {t('Neuer Kurs')}
      </button>
    );
  return (
    <div className="page learn-page learn-screen theme-texture">
      <ThemeBubbles />
      <OverviewTopbar onLogout={onLogout} />
      <LearnHead
        title={t('Lernen')}
        tabs={<Tabs tab={tab} due={stats ? stats.due : null} />}
        summary={hasSummary ? <LearnHeadSummary target={target} stats={stats} game={game} tab={tab} /> : null}
        actions={action}
      />
      {tab === 'karte' ? (
        <main className="learn-body is-map">
          <CourseMap addArea={false} />
        </main>
      ) : (
        <main className="learn-body">
          <div className={`learn-content ${tab === 'ueben' ? 'is-narrow' : ''}`}>{tab === 'kurse' ? <CoursesTab target={target} stats={stats} game={game} /> : <PracticeBody />}</div>
        </main>
      )}
    </div>
  );
}

/** The track as one numbered line (`#/learn/track`): fixed start and end, one button to go on. */
export function TrackScreen({ onLogout }: { onLogout: () => void }) {
  const target = useCourseTarget();
  const steps = target?.steps ?? [];
  const nextCourse = (i: number) => steps.slice(i + 1).find((s) => s.kind === 'course')?.title ?? (target?.target && steps[i]?.key !== target.target.key ? target.target.title : undefined);
  return (
    <div className="page learn-page learn-screen theme-texture">
      <ThemeBubbles />
      <OverviewTopbar onLogout={onLogout} />
      <LearnHead
        title={t('Dein Pfad')}
        back={{ label: t('Zurück zu Lernen'), onClick: () => navigate({ name: 'learn' }) }}
        extra={target?.target && <span className="learn-tag is-target learn-head-tag">{t('Ziel: {name}', { name: target.target.title })}</span>}
        actions={
          target?.target && (
            <>
              <button type="button" className="btn ghost small" onClick={() => navigate({ name: 'courses' })}>
                {t('Ziel ändern')}
              </button>
              <button type="button" className="btn ghost small" onClick={() => void clearCourseTarget().then(() => navigate({ name: 'learn' }))}>
                {t('Ziel entfernen')}
              </button>
            </>
          )
        }
      />
      <main className="learn-body">
        <div className="learn-content is-narrow">
        {target === null ? (
          <p className="faint learn-empty-line">{t('Lädt …')}</p>
        ) : !target.target ? (
          <div className="learn-empty">
            <Flag size={22} aria-hidden />
            <h2>{target.lost ? t('Dein Ziel ist nicht mehr erreichbar') : t('Noch kein Ziel')}</h2>
            <p className="faint">{t('Wähle auf der Karte oder an einer Kurs-Kachel „Als Ziel festlegen“ – der Server legt dann einen festen Weg dorthin fest.')}</p>
            <button type="button" className="btn small" onClick={() => navigate({ name: 'courses' })}>
              {t('Zur Karte')}
            </button>
          </div>
        ) : (
          <>
            {target.finished && (
              <div className="learn-track is-done" role="status">
                <span className="learn-track-icon" aria-hidden>
                  <Check size={16} />
                </span>
                <div className="learn-track-text">
                  <div className="learn-track-title">{t('Ziel erreicht: {name}', { name: target.target.title })}</div>
                </div>
              </div>
            )}
            <div className="learn-steps-mark">{t('Start')}</div>
            <ol className="learn-steps">
              {steps.map((s, i) => {
                const isTarget = s.key === target.target!.key;
                const cur = i === target.current;
                const cls = [s.status === 'done' ? 'is-done' : '', cur ? 'is-current' : '', s.kind === 'missing' ? 'is-missing' : '', s.skipped ? 'is-skipped' : '', isTarget ? 'is-target' : ''].join(' ');
                return (
                  <li key={s.key} className={`learn-step ${cls}`} aria-current={cur ? 'step' : undefined}>
                    <span className="learn-step-num" aria-hidden>
                      {s.status === 'done' ? <Check size={15} /> : isTarget ? <Flag size={14} /> : i + 1}
                    </span>
                    <div className="learn-step-body">
                      <span className="learn-step-title">
                        {s.vaultId ? (
                          <button type="button" className="link-btn" onClick={() => openStep(s)}>
                            {s.title}
                          </button>
                        ) : (
                          s.title
                        )}
                        {s.kind === 'missing' && <span className="faint"> · {s.skipped ? t('übersprungen') : t('fehlt noch')}</span>}
                      </span>
                      <span className="learn-step-sub">
                        {s.status === 'done' ? t('fertig') : s.kind === 'course' ? (isTarget ? t('Ziel · {done} / {n}', { done: s.done, n: s.lessons }) : t('{done} / {n} Lektionen', { done: s.done, n: s.lessons })) : ''}
                      </span>
                      {cur && s.kind === 'course' && (
                        <button type="button" className="btn primary small" onClick={() => openStep(s)}>
                          <Play size={14} /> {t('Weiter')}
                        </button>
                      )}
                      {s.kind === 'missing' && !s.skipped && (
                        <button type="button" className={`btn small ${cur ? '' : 'ghost'}`} onClick={() => askCourse(s.title, nextCourse(i))}>
                          <Sparkles size={14} /> {t('Mit KI erstellen')}
                        </button>
                      )}
                      {s.kind === 'missing' && !isTarget && (
                        <button type="button" className="btn ghost small" onClick={() => void skipCourseStep(s.key, !s.skipped)}>
                          {s.skipped ? t('Doch nicht überspringen') : t('Überspringen')}
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
            <div className="learn-steps-mark">{t('Ende')}</div>
          </>
        )}
        </div>
      </main>
    </div>
  );
}

/** Whether the target can be set to this node, and the call: for the map's side panel and the tiles. */
export function useTargetToggle(node: { vaultId: string | null; title: string; key: string }) {
  const target = useCourseTarget();
  const isTarget = target?.target?.key === node.key;
  const toggle = () => (isTarget ? clearCourseTarget() : setCourseTarget(node.vaultId ? { vaultId: node.vaultId } : { title: node.title }).catch(toastError));
  return { isTarget, toggle, target };
}

/** Steps of the track by node key: what the map numbers and dims (null without a target). */
export function useTrackSteps(): Map<string, { n: number; step: CourseTrackStep; target: boolean }> | null {
  const target = useCourseTarget();
  return useMemo(() => {
    if (!target?.target) return null;
    return new Map(target.steps.map((s, i) => [s.key, { n: i + 1, step: s, target: s.key === target.target!.key }]));
  }, [target]);
}

/**
 * Under the balance at the end of a course (2.30, C): the next step of the reader's track – a course to go on with, or
 * a missing topic to make with the AI or to skip. Nothing when the course is not on the track.
 */
export function TrackNext({ vaultId, name }: { vaultId: string; name: string }) {
  const target = useCourseTarget();
  if (!target?.target) return null;
  const at = target.steps.findIndex((s) => s.vaultId === vaultId);
  if (at < 0) return null;
  const next = target.steps.slice(at + 1).find((s) => s.status !== 'done' && !s.skipped) ?? null;
  const total = target.steps.length;
  const after = (s: CourseTrackStep) => target.steps.slice(target.steps.indexOf(s) + 1).find((x) => x.kind === 'course')?.title;
  return (
    <section className="learn-track-next" aria-label={t('Weiter im Pfad')}>
      <div className="learn-track-next-cap">{t('{name} · abgeschlossen', { name })}</div>
      <h3>{next ? t('Weiter im Pfad') : t('Ziel erreicht: {name}', { name: target.target.title })}</h3>
      {next ? (
        <>
          <p className="faint">
            {next.kind === 'course' ? t('Schritt {n} von {m} auf dem Weg zu {name}', { n: target.steps.indexOf(next) + 1, m: total, name: target.target.title }) : t('Der nächste Schritt hat noch keinen Kurs')}
          </p>
          <div className={`learn-track-next-card ${next.kind === 'missing' ? 'is-missing' : ''}`}>
            {next.kind === 'course' && (
              <span className="learn-ring" style={{ ['--p' as string]: share(next) }} aria-hidden>
                <span>{target.steps.indexOf(next) + 1}</span>
              </span>
            )}
            <span className="learn-continue-text">
              <span className="learn-tile-name">{next.title}</span>
              <span className="learn-tile-meta">{next.kind === 'missing' ? t('fehlt noch') : t('{n} Lektionen', { n: next.lessons })}</span>
            </span>
            {next.kind === 'course' && (
              <button type="button" className="btn primary small" onClick={() => openStep(next)}>
                <Play size={14} /> {t('Weiter')}
              </button>
            )}
          </div>
          {next.kind === 'missing' && (
            <div className="learn-track-next-actions">
              <button type="button" className="btn primary small" onClick={() => askCourse(next.title, after(next))}>
                <Sparkles size={14} /> {t('Mit KI erstellen')}
              </button>
              {next.key !== target.target.key && (
                <button type="button" className="btn small" onClick={() => void skipCourseStep(next.key)}>
                  {t('Überspringen')}
                </button>
              )}
            </div>
          )}
        </>
      ) : (
        <p className="faint">{t('Alle Schritte deines Pfads sind erledigt.')}</p>
      )}
      <button type="button" className="btn ghost small" onClick={() => navigate({ name: 'learn', view: 'track' })}>
        {t('Pfad ansehen')}
      </button>
    </section>
  );
}
