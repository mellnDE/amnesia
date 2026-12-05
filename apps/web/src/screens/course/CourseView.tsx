import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { AlertTriangle, ArrowLeft, ArrowRight, Check, ChevronDown, ChevronRight, CircleCheck, Circle, GraduationCap, HelpCircle, Home, Lightbulb, Settings, Sparkles, ListTree, MoreHorizontal, Pencil, RotateCcw, Route, X } from 'lucide-react';
import { t } from '@vault/shared';
import { navigate } from '../../lib/router';
import { AppTopbar } from '../../components/AppTopbar';
import { NotificationBell } from '../../components/Notifications';
import { navigateHome } from '../../lib/navigation';
import { useSettings } from '../../lib/settings';
import { useApp } from '../../lib/store';
import { confirm, openMenu } from '../../components/ui';
import { useWorkspace, useWorkspaceStore } from '../../workspace/store';
import { ReadingView } from '../../workspace/ViewArea';
import { LockedView, usePathLock } from '../../workspace/Protection';
import { chapterDone, courseDone, courseOutline, lessonPlace, nextLesson, type CourseChapter, type CourseNode } from './course-model';
import { CourseReaderContext, courseReader, useCourseProgress } from './course-progress';
import { CourseNavSkeleton, LessonSkeleton } from './CourseSkeleton';
import { CourseMap } from './CourseMap';
import { LearnChip, TutorPanel, useGame, useLearnStats } from './Learn';
import { TrackNext } from './LearnScreen';
import { TUTOR_EVENT } from '../ai/ui/UiExercise';

/**
 * The course view of a vault (2.26, T5; idea: Moodle's learning paths): chapters and lessons on the left with each
 * reader's progress, the lesson in the middle as a clean reading page (no editor tools), quizzes keep the reader's own
 * answers, "Erledigt, weiter" leads through. The vault's store drives it (its own, without the workspace's tabs).
 * 2.27: one calm loading frame (no "Lädt …" one after the other, no bar running up from 0), an error with a retry,
 * keyboard (arrows in the list, Alt+←/→), the phone drawer closes with Escape and is out of reach when closed, the
 * reading place of each lesson is kept, and the learning path ("Lernpfad") as a second view.
 */
export function CourseLayout({ view = 'lessons' }: { view?: 'lessons' | 'path' }) {
  const store = useWorkspaceStore();
  const vault = useWorkspace((s) => s.vault);
  const perms = useWorkspace((s) => s.perms);
  const entries = useWorkspace((s) => s.entries);
  const order = useWorkspace((s) => s.order);
  const autoDone = useWorkspace((s) => s.vaultSettings.course.autoDone);
  const treeReady = useWorkspace((s) => s.sync.treeSynced);
  const active = useWorkspace((s) => s.tabs[s.active]?.path ?? null);
  const outline = useMemo(() => courseOutline(entries.values(), order), [entries, order]);
  const progress = useCourseProgress();
  const loaded = progress.loaded && progress.vaultId === vault.id;
  const done = useMemo(() => courseDone(outline, Object.values(progress.items)), [outline, progress.items]);
  // 2.29 (L-2, L-3): XP and streak in the header (fresh after each change of progress), the tutor of a lesson.
  const game = useGame();
  const { stats, reload: reloadStats } = useLearnStats(vault.id);
  useEffect(() => {
    const timer = setTimeout(reloadStats, 600);
    return () => clearTimeout(timer);
  }, [progress.items, reloadStats]);
  const [tutor, setTutor] = useState(false);
  useEffect(() => {
    const on = () => setTutor(true);
    window.addEventListener(TUTOR_EVENT, on);
    return () => window.removeEventListener(TUTOR_EVENT, on);
  }, []);
  const [navOpen, setNavOpen] = useState(false);
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const narrow = useNarrow();
  const ready = treeReady && loaded;
  // The bar moves only after it showed the loaded share once (no run from 0 % on opening).
  const [barLive, setBarLive] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const places = useRef(new Map<string, number>());
  const shown = useRef<string | null>(null);

  useEffect(() => {
    void useCourseProgress.getState().load(vault.id);
  }, [vault.id]);

  useEffect(() => {
    useCourseProgress.setState({ autoDone });
  }, [autoDone]);

  useEffect(() => {
    if (!ready) return;
    const id = requestAnimationFrame(() => setBarLive(true));
    return () => cancelAnimationFrame(id);
  }, [ready]);

  // Without a lesson in the address: where the reader left off (the first lesson not done).
  useEffect(() => {
    if (!ready || active || view !== 'lessons') return;
    const next = nextLesson(outline, done);
    if (next) store.getState().openFile(next.path);
  }, [ready, active, outline, done, store, view]);

  // The address follows the lesson shown (links inside a lesson open other notes here as well).
  useEffect(() => {
    if (!active || view !== 'lessons') return;
    navigate({ name: 'course', vaultId: vault.id, path: active }, !location.hash.includes('/', `#/kurs/${vault.id}`.length));
    setNavOpen(false);
    // A closed chapter holding the lesson opens.
    setClosed((c) => (![...c].some((p) => active.startsWith(`${p}/`)) ? c : new Set([...c].filter((p) => !active.startsWith(`${p}/`)))));
  }, [active, vault.id, view]);

  // Each lesson's reading place: kept when leaving it, back when it shows again (else the top).
  useLayoutEffect(() => {
    const main = mainRef.current;
    if (!main) return;
    if (shown.current && shown.current !== active) places.current.set(shown.current, main.scrollTop);
    shown.current = active;
    const want = active ? (places.current.get(active) ?? 0) : 0;
    main.scrollTo({ top: 0 });
    if (!want) return;
    // The text arrives a moment later: scroll once it is long enough (at most 1.5 s).
    const until = performance.now() + 1500;
    let id = 0;
    const tryScroll = () => {
      if (main.scrollHeight - main.clientHeight >= want - 4) main.scrollTo({ top: want });
      else if (performance.now() < until) id = requestAnimationFrame(tryScroll);
    };
    id = requestAnimationFrame(tryScroll);
    return () => cancelAnimationFrame(id);
  }, [active]);

  useEffect(() => {
    document.title = `${vault.name} – ${t('Kurs')}`;
    return () => {
      document.title = 'Vault';
    };
  }, [vault.name]);

  const index = active ? outline.lessons.findIndex((l) => l.path === active) : -1;
  const lesson = index >= 0 ? outline.lessons[index] : null;
  const prev = index > 0 ? outline.lessons[index - 1] : null;
  const next = index >= 0 && index < outline.lessons.length - 1 ? outline.lessons[index + 1] : null;
  const firstOpen = outline.lessons.find((l) => !done.has(l.path) && l.path !== active) ?? null;
  const place = active ? lessonPlace(outline, active) : null;
  const total = outline.lessons.length;
  const share = total ? Math.round((done.size / total) * 100) : 0;
  const open = (path: string) => {
    if (view !== 'lessons') navigate({ name: 'course', vaultId: vault.id, path });
    store.getState().openFile(path);
  };
  const editHere = () => navigate({ name: 'vault', vaultId: vault.id, path: active });
  const showPath = () => navigate({ name: 'course', vaultId: vault.id, path: null, view: 'path' });
  const showLessons = () => navigate({ name: 'course', vaultId: vault.id, path: active });

  // Alt+←/→: previous / next lesson; Escape closes the drawer (back to its button).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && navOpen) {
        setNavOpen(false);
        toggleRef.current?.focus();
        return;
      }
      if (!e.altKey || e.ctrlKey || e.metaKey || view !== 'lessons') return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (e.key === 'ArrowLeft' && prev) {
        e.preventDefault();
        open(prev.path);
      } else if (e.key === 'ArrowRight' && next) {
        e.preventDefault();
        open(next.path);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // The drawer opens with the focus on the lesson shown (or its first entry).
  useEffect(() => {
    if (!navOpen) return;
    const el = navRef.current?.querySelector<HTMLElement>('.course-nav-item.is-active') ?? navRef.current?.querySelector<HTMLElement>('.course-nav-item, .course-nav-chapter');
    el?.focus({ preventScroll: false });
  }, [navOpen]);

  const menu = (e: React.MouseEvent) =>
    openMenu(e, [
      perms.write && { label: t('Im Editor bearbeiten'), icon: <Pencil size={15} />, onClick: editHere },
      // Without the app bar the settings are reachable from here as everywhere else.
      !showShell && { label: t('Einstellungen'), icon: <Settings size={15} />, onClick: () => useApp.getState().openSettings() },
      {
        label: t('Fortschritt zurücksetzen …'),
        icon: <RotateCcw size={15} />,
        danger: true,
        onClick: async () => {
          if (await confirm({ title: t('Fortschritt zurücksetzen?'), message: t('Erledigte Lektionen und deine Antworten in den Quizzen dieses Kurses werden gelöscht. Die Notizen bleiben unverändert.'), okLabel: t('Zurücksetzen'), danger: true })) {
            if (!(await useCourseProgress.getState().reset())) return;
            const first = outline.lessons[0];
            if (first) open(first.path);
          }
        },
      },
    ]);

  const drawerHidden = narrow && !navOpen;
  const showShell = useSettings((s) => s.settings.appearance.showShellInWorkspace);
  return (
    <CourseReaderContext.Provider value={courseReader}>
      <div className={showShell ? 'shell-page' : 'shell-page is-bare'}>
        {showShell && <AppTopbar contextTitle={vault.name} quiet />}
        <div className={`course ${navOpen ? 'nav-open' : ''}`}>
          <header className="course-top">
            {!showShell && (
              <button className="icon-btn" title={t('Zur Startseite')} aria-label={t('Zur Startseite')} onClick={() => void navigateHome()}>
                <Home size={18} />
              </button>
            )}
          <button ref={toggleRef} className="icon-btn course-nav-toggle" aria-label={t('Kapitel')} aria-expanded={navOpen} aria-controls="course-nav" onClick={() => setNavOpen(!navOpen)}>
            <ListTree size={18} />
          </button>
          <GraduationCap size={18} className="course-top-icon" aria-hidden />
          <h1 className="course-title">{vault.name}</h1>
          <div className="segmented course-views" role="group" aria-label={t('Ansicht')}>
            <button type="button" className={view === 'lessons' ? 'active' : ''} aria-pressed={view === 'lessons'} onClick={showLessons}>
              <ListTree size={14} /> <span>{t('Lektionen')}</span>
            </button>
            <button type="button" className={view === 'path' ? 'active' : ''} aria-pressed={view === 'path'} onClick={showPath}>
              <Route size={14} /> <span>{t('Lernpfad')}</span>
            </button>
          </div>
          <div className={`course-top-progress ${ready ? '' : 'is-pending'}`} aria-label={t('{done} von {total} Lektionen erledigt', { done: done.size, total })}>
            <span className="course-top-count">{t('{done} von {total} · {share} %', { done: done.size, total, share })}</span>
            <span className={`course-bar ${barLive ? 'is-live' : ''}`} aria-hidden>
              <i style={{ width: `${ready ? share : 0}%` }} />
            </span>
          </div>
          <LearnChip stats={stats} />
          {perms.write && (
            <button className="btn small course-edit" onClick={editHere}>
              <Pencil size={14} /> <span>{t('Bearbeiten')}</span>
            </button>
          )}
          {!showShell && <NotificationBell />}
          <button className="icon-btn" aria-label={t('Weitere Aktionen')} onClick={menu}>
            <MoreHorizontal size={18} />
          </button>
        </header>
        <div className="course-body">
          <nav ref={navRef} id="course-nav" className="course-nav" aria-label={t('Kapitel und Lektionen')} inert={drawerHidden || undefined}>
            <div className="course-nav-head">
              <span>
                {t('Inhalt')}
                {ready && total > 0 && <span className="course-nav-count"> · {t('{done} von {total}', { done: done.size, total })}</span>}
              </span>
              <button className="icon-btn small course-nav-close" aria-label={t('Schließen')} onClick={() => (setNavOpen(false), toggleRef.current?.focus())}>
                <X size={16} />
              </button>
            </div>
            {!treeReady || (!loaded && !progress.error) ? (
              <CourseNavSkeleton />
            ) : total === 0 ? (
              <div className="course-nav-empty faint">{t('Dieser Kurs hat noch keine Lektionen.')}</div>
            ) : (
              <NavTree
                nodes={outline.nodes}
                active={active}
                done={done}
                closed={closed}
                quizzes={progress.items}
                toggle={(p) => setClosed((c) => new Set(c.has(p) ? [...c].filter((x) => x !== p) : [...c, p]))}
                open={open}
              />
            )}
          </nav>
          <div className="course-backdrop" onClick={() => setNavOpen(false)} />
          <main ref={mainRef} className="course-main">
            {progress.error && !loaded ? (
              <div className="course-lesson">
                <div className="course-error" role="alert">
                  <AlertTriangle size={18} />
                  <div>
                    <b>{t('Dein Fortschritt konnte nicht geladen werden.')}</b>
                    <p className="faint">{progress.error}</p>
                    <button className="btn small primary" onClick={() => void useCourseProgress.getState().load(vault.id)}>
                      {t('Erneut versuchen')}
                    </button>
                  </div>
                </div>
              </div>
            ) : view === 'path' ? (
              ready ? (
                <div className="course-map-wrap course-reveal">
                  <CourseMap focus={vault.id} />
                </div>
              ) : (
                <LessonSkeleton />
              )
            ) : lesson && ready ? (
              <article className="course-lesson" key={lesson.path}>
                {/* Where the lesson is; a lesson outside the chapters (overview) needs no place. */}
                {place && place.chapters.length > 0 && (
                  <div className="course-crumb">
                    {place.chapters.map((c) => c.name).join(' › ')} · {t('Lektion {n} von {count}', { n: place.index, count: place.count })}
                  </div>
                )}
                <div className="course-lesson-head">
                <h1 className="course-lesson-title">
                  {lesson.quiz && <HelpCircle size={22} aria-hidden />}
                  {lesson.name}
                  {done.has(lesson.path) && (
                    <span className="course-done-badge">
                      <Check size={13} /> {t('Erledigt')}
                    </span>
                  )}
                </h1>
                <button type="button" className="btn small ghost course-help" onClick={() => setTutor((v) => !v)} aria-expanded={tutor} title={t('Hinweise von der KI, ohne die Lösung vorzusagen')}>
                  <Lightbulb size={14} /> {t('Hilfe')}
                </button>
                </div>
                <Lesson path={lesson.path} epoch={progress.epoch} />
                <footer className="course-foot">
                  {prev ? (
                    <button className="btn" onClick={() => open(prev.path)} title={t('Vorige Lektion (Alt+←)')}>
                      <ArrowLeft size={15} /> <span className="course-foot-label">{prev.name}</span>
                    </button>
                  ) : (
                    <span />
                  )}
                  {done.has(lesson.path) ? (
                    next ? (
                      <button className="btn primary" onClick={() => open(next.path)} title={t('Nächste Lektion (Alt+→)')}>
                        <span className="course-foot-label">{t('Weiter zu {name}', { name: next.name })}</span> <ArrowRight size={15} />
                      </button>
                    ) : done.size === total ? (
                      <button className="btn primary" onClick={showPath}>
                        <CircleCheck size={15} /> <span className="course-foot-label">{t('Kurs abgeschlossen – wie geht es weiter?')}</span>
                      </button>
                    ) : firstOpen ? (
                      <button className="btn primary" onClick={() => open(firstOpen.path)}>
                        <span className="course-foot-label">{t('Zur ersten offenen Lektion: {name}', { name: firstOpen.name })}</span> <ArrowRight size={15} />
                      </button>
                    ) : (
                      <span />
                    )
                  ) : (
                    <button
                      className="btn primary"
                      onClick={() => {
                        useCourseProgress.getState().setDone(lesson.path, true);
                        if (next) open(next.path);
                      }}
                    >
                      <Check size={15} /> <span className="course-foot-label">{next ? t('Erledigt, weiter zu {name}', { name: next.name }) : t('Als erledigt markieren')}</span>
                    </button>
                  )}
                </footer>
                {game && total > 0 && done.size === total && stats?.course && (
                  // 2.29 (L-3): the course's balance once it is done.
                  <div className="course-finish">
                    <Sparkles size={16} aria-hidden />
                    <span>
                      {stats.course.quizShare === null
                        ? t('Kurs abgeschlossen · {xp} XP gesammelt', { xp: stats.course.xp })
                        : t('Kurs abgeschlossen · {xp} XP gesammelt · Quizze zu {share} % richtig', { xp: stats.course.xp, share: Math.round(stats.course.quizShare * 100) })}
                    </span>
                  </div>
                )}
                {total > 0 && done.size === total && <TrackNext vaultId={vault.id} name={vault.name} />}
                {done.has(lesson.path) && (
                  <button className="btn ghost small course-undone" onClick={() => useCourseProgress.getState().setDone(lesson.path, false)}>
                    {t('Als nicht erledigt markieren')}
                  </button>
                )}
              </article>
            ) : active && !lesson && ready ? (
              <article className="course-lesson" key={active}>
                <div className="course-outside">
                  <span className="faint">{t('Diese Notiz gehört nicht zum Kurs.')}</span>
                  {total > 0 && (
                    <button className="btn small" onClick={() => open((nextLesson(outline, done) ?? outline.lessons[0]).path)}>
                      <ArrowLeft size={14} /> {t('Zurück zum Kurs')}
                    </button>
                  )}
                </div>
                <Lesson path={active} epoch={progress.epoch} />
              </article>
            ) : ready && total === 0 ? (
              <div className="course-lesson faint">{t('Dieser Kurs hat noch keine Lektionen.')}</div>
            ) : (
              <LessonSkeleton />
            )}
          </main>
          {lesson && <TutorPanel vaultId={vault.id} path={lesson.path} open={tutor} onClose={() => setTutor(false)} />}
        </div>
      </div>
      </div>
    </CourseReaderContext.Provider>
  );
}

/** Phone and small tablet: the chapters are a drawer (as in the CSS). */
function useNarrow() {
  const query = '(max-width: 820px)';
  const [narrow, setNarrow] = useState(() => typeof matchMedia === 'function' && matchMedia(query).matches);
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const m = matchMedia(query);
    const on = () => setNarrow(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return narrow;
}

/** One lesson as a reading page (the vault's reading view with link cards, embeds, quizzes). */
function Lesson({ path, epoch }: { path: string; epoch: number }) {
  const entry = useWorkspace((s) => s.entries.get(path));
  const lock = usePathLock(path);
  if (!entry?.id) return <LessonSkeleton />;
  if (lock.read) return <LockedView path={path} />;
  return (
    <div className="course-page">
      {/* A reset or a fresh load re-mounts the blocks: they read the reader's state anew. */}
      <ReadingView key={`${entry.id}:${epoch}`} path={path} fileId={entry.id} />
    </div>
  );
}

interface TreeProps {
  nodes: CourseNode[];
  active: string | null;
  done: Set<string>;
  closed: Set<string>;
  /** The reader's progress: a lesson with a kept quiz is a quiz, whatever its name. */
  quizzes: Record<string, { state: Record<string, unknown> }>;
  toggle: (path: string) => void;
  open: (path: string) => void;
}

/**
 * The chapters and lessons. One tab stop (the lesson shown); arrows move, Home/End jump, ←/→ close and open a chapter
 * (← on a lesson: to its chapter), Enter/Space open.
 */
function NavTree(props: TreeProps) {
  const root = useRef<HTMLDivElement>(null);
  const items = () => [...(root.current?.querySelectorAll<HTMLButtonElement>('.course-nav-item, .course-nav-chapter') ?? [])];
  const onKey = (e: ReactKeyboardEvent) => {
    const list = items();
    const i = list.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    const el = list[i];
    const go = (to: number) => {
      e.preventDefault();
      list[Math.max(0, Math.min(list.length - 1, to))]?.focus();
    };
    if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(list.length - 1);
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const chapter = el.classList.contains('course-nav-chapter');
      const expanded = el.getAttribute('aria-expanded') === 'true';
      e.preventDefault();
      if (chapter && expanded === (e.key === 'ArrowLeft')) el.click();
      else if (e.key === 'ArrowLeft') el.closest('li')?.parentElement?.closest('li')?.querySelector<HTMLButtonElement>(':scope > .course-nav-chapter')?.focus();
      else if (chapter && expanded) go(i + 1);
    }
  };
  // The one tab stop: the lesson shown, else the first entry.
  useLayoutEffect(() => {
    const list = items();
    const current = list.find((b) => b.classList.contains('is-active')) ?? list[0];
    for (const b of list) b.tabIndex = b === current ? 0 : -1;
  });
  return (
    <div ref={root} className="course-nav-tree" onKeyDown={onKey}>
      <NavList {...props} depth={0} />
    </div>
  );
}

function NavList(props: TreeProps & { depth: number }) {
  const { nodes, depth, active, done, quizzes, open } = props;
  return (
    <ul className={`course-nav-list ${depth ? '' : 'is-in'}`}>
      {nodes.map((n) =>
        n.kind === 'lesson' ? (
          <li key={n.path}>
            <button
              className={`course-nav-item ${n.path === active ? 'is-active' : ''} ${done.has(n.path) ? 'is-done' : ''}`}
              style={{ paddingLeft: 10 + depth * 14 }}
              aria-current={n.path === active ? 'page' : undefined}
              onClick={() => open(n.path)}
            >
              {done.has(n.path) ? <CircleCheck size={15} aria-label={t('Erledigt')} /> : n.quiz || Object.keys(quizzes[n.path]?.state ?? {}).length ? <HelpCircle size={15} aria-hidden /> : <Circle size={15} aria-hidden />}
              <span>{n.name}</span>
            </button>
          </li>
        ) : (
          <Chapter key={n.path} {...props} chapter={n} />
        ),
      )}
    </ul>
  );
}

function Chapter(props: TreeProps & { depth: number; chapter: CourseChapter }) {
  const { chapter, depth, done, closed, toggle } = props;
  const isOpen = !closed.has(chapter.path);
  const complete = chapterDone(chapter, done);
  return (
    <li>
      <button className={`course-nav-chapter ${complete ? 'is-done' : ''}`} style={{ paddingLeft: 6 + depth * 14 }} aria-expanded={isOpen} onClick={() => toggle(chapter.path)}>
        {isOpen ? <ChevronDown size={15} aria-hidden /> : <ChevronRight size={15} aria-hidden />}
        <span>{chapter.name}</span>
        {complete && <CircleCheck size={14} className="course-chapter-done" aria-label={t('Kapitel erledigt')} />}
      </button>
      {isOpen && <NavList {...props} nodes={chapter.children} depth={depth + 1} />}
    </li>
  );
}
