import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { ArrowLeft, BookOpen, Check, Flag, GraduationCap, LayoutGrid, Maximize2, Minus, Pencil, Plus, Sparkles, Trash2, X } from 'lucide-react';
import { COURSE_AREA_COLORS, courseNodeKey, t, type CourseLinkDTO, type CourseMapDTO, type CourseMapEnd } from '@vault/shared';
import { api } from '../../lib/connection';
import { navigate } from '../../lib/router';
import { toastError } from '../../lib/store';
import { confirm, EmptyState, LoadFailed, prompt, Skeleton } from '../../components/ui';
import { COURSE_MAP_CHANGED, useAi } from '../ai/store';
import { askCourse, useTargetToggle, useTrackSteps } from './LearnScreen';
import { courseMapNow, reloadCourseMap, useCourseMapStore } from './course-map-store';
import { layoutCourseMap, mapNodes, NODE_H, NODE_W, nodeW, ROW_H, type MapArea, type MapBase, type MapFocus, type MapLayout, type MapNode } from './course-map-layout';

/**
 * The central course map (2.28, C): all courses the reader can open in areas, linked like roadmap.sh. From the start
 * page it shows everything; from a course ("Lernpfad") it is zoomed to that course and its direct foundations and
 * follow-ups, the rest dimmed but there. Panned by dragging, zoomed with the wheel (Ctrl/pinch), the buttons or keys.
 */

type View = { x: number; y: number; k: number };
const MIN_K = 0.2;
const MAX_K = 2;
const clampK = (k: number) => Math.min(MAX_K, Math.max(MIN_K, k));
/** Below this the cards cannot be read: zoomed to a course, the view stays at least this close. */
const READABLE_K = 0.65;
/** 2.29 (C-15): how long a change of focus glides – camera, cards, areas alike (CSS `--cm-glide`). */
export const GLIDE_MS = 650;
const reducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * 2.29 (C-18): the elements of the map in a stable order in the DOM – each keeps its place from when it first showed,
 * new ones come last. React moved the nodes into the order of each new arrangement, and a moved node loses its running
 * transition (it jumped to its new place and only the camera glided).
 */
function useStableOrder() {
  const seen = useRef(new Map<string, number>());
  return useCallback(<T,>(items: T[], key: (x: T, i: number) => string): T[] => {
    const at = seen.current;
    const keyed = items.map((x, i) => ({ x, k: key(x, i) }));
    for (const { k } of keyed) if (!at.has(k)) at.set(k, at.size);
    return keyed.sort((a, b) => at.get(a.k)! - at.get(b.k)!).map((e) => e.x);
  }, []);
}

/** The map from the shared copy of "Lernen" (2.31, B): shown at once when it was loaded before, refreshed behind. */
export function useCourseMap(): { map: CourseMapDTO | null; error: string | null; reload: () => Promise<void> } {
  return useCourseMapStore();
}

/** Asks for the name of a new area and adds it (the bar of "Lernen" and the map's toolbar). */
export async function addCourseAreaPrompt(map: CourseMapDTO | null) {
  const name = await prompt({
    title: t('Neuer Bereich'),
    label: t('Name'),
    placeholder: t('z. B. IT, Mathematik, Sport'),
    okLabel: t('Anlegen'),
  });
  if (!name?.trim()) return;
  try {
    await api.addCourseArea(name.trim(), COURSE_AREA_COLORS[(map?.areas.length ?? 0) % COURSE_AREA_COLORS.length]);
    await reloadCourseMap();
  } catch (e) {
    toastError(e);
  }
}

/** "Neuer Bereich" in the bar of "Lernen" (tab "Karte"); only for who may change the areas. */
export function NewAreaButton() {
  const { map } = useCourseMapStore();
  if (!map?.canEditAreas) return null;
  return (
    <button type="button" className="btn small" onClick={() => void addCourseAreaPrompt(map)}>
      <Plus size={14} /> {t('Neuer Bereich')}
    </button>
  );
}

/**
 * 2.31 (B): where the overview's camera stood when the map was left (tab "Kurse" or "Üben") – back on "Karte" it stands
 * there again, with the same focus, instead of fitting anew.
 */
type Camera = { focus: MapFocus; history: MapFocus[]; view: View; narrow: boolean };
let camera: Camera | null = null;
/** Forgets the remembered camera (tests). */
export const resetCourseMapCamera = () => {
  camera = null;
};

/** The width below which a focus stacks its sides (a phone). */
const NARROW = 600;
const widthNow = () => (typeof window !== 'undefined' ? window.innerWidth : 1200);

export function CourseMap({ focus: focusCourse, toolbar, addArea: canAddArea = true }: { focus?: string | null; toolbar?: ReactNode; addArea?: boolean }) {
  // Whether the map was there already when this view came up: then it shows as it is, without the entry fade (2.31, B).
  const [warm, setWarm] = useState(() => courseMapNow() !== null);
  const { map, error, reload } = useCourseMap();
  // The overview comes back where it was left (not a course's own map, which is always on its course).
  const [restored] = useState(() => (!focusCourse && camera && camera.narrow === widthNow() < NARROW ? camera : null));
  const focusKey = focusCourse ? courseNodeKey({ vaultId: focusCourse, title: '' }) : null;
  // 2.28 (C-11): one thing at a time – the overview, a course with its neighbours, or an area with what leads in and out.
  const [focus, setFocus] = useState<MapFocus>(() => restored?.focus ?? (focusKey ? { kind: 'course', key: focusKey } : { kind: 'all' }));
  const [width, setWidth] = useState(widthNow);
  useEffect(() => {
    const on = () => setWidth(widthNow());
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  const narrow = width < NARROW;
  // 2.28 (C-13) curved arrows in the areas' colours; since 2.31 (B) the only style ("Eckig" was dropped).
  const layout = useMemo(() => (map ? layoutCourseMap(map, focus, { narrow }) : null), [map, focus, narrow]);
  /** The card under the mouse: its arrows stand out. */
  const [hotCard, setHotCard] = useState<string | null>(null);
  // 2.28 (C-12): where Esc leads – each focus remembers the one it came from.
  const [history, setHistory] = useState<MapFocus[]>(() => restored?.history ?? []);
  // The area the pointer is over in the overview: its path stands out.
  const [hot, setHot] = useState<string | null | undefined>(undefined);
  const all = useMemo(() => (map ? mapNodes(map) : new Map<string, MapBase>()), [map]);
  // On a phone the panel covers half the map: there it opens only when the course in the middle is tapped.
  const [selected, setSelected] = useState<string | null>(() => (focusKey && widthNow() > 720 ? focusKey : null));
  const box = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>(() => restored?.view ?? { x: 0, y: 0, k: 1 });
  const [glide, setGlide] = useState(false);

  /** Shows a box of the world fitted into the viewport (animated unless reduced motion); never smaller than readable when `readable`. */
  // `inset`: room kept free at the top (the learning path's bar lies over the map).
  const fit = useCallback((b: { x: number; y: number; w: number; h: number } | null, animate = true, maxK = 1.1, readable = false, inset = 0) => {
    const el = box.current;
    if (!el || !b) return;
    const pad = 32;
    const high = el.clientHeight - inset;
    let k = clampK(Math.min((el.clientWidth - pad * 2) / Math.max(b.w, 1), (high - pad * 2) / Math.max(b.h, 1), maxK));
    const top = readable && k < READABLE_K;
    if (top) k = Math.min(READABLE_K, (el.clientWidth - pad) / Math.max(b.w, 1), maxK);
    setGlide(animate && !reducedMotion());
    // Too tall to read as a whole: from the top, centred across.
    setView({
      k,
      x: el.clientWidth / 2 - (b.x + b.w / 2) * k,
      y: top ? inset + pad - b.y * k : inset + high / 2 - (b.y + b.h / 2) * k,
    });
  }, []);
  const fitAll = useCallback((animate = true) => layout && fit({ x: 0, y: 0, w: layout.width, h: layout.height }, animate, 1, true), [layout, fit]);
  /** A course in focus (C-15): the camera on the course and its direct neighbours, not the whole arrangement. */
  const fitFocus = useCallback(
    (animate = true) => {
      if (!layout) return;
      const near = layout.nodes.filter((n) => n.fade === 0 || n.fade === 1);
      if (layout.focus.kind !== 'course' || !near.length) return fitAll(animate);
      const x = Math.min(...near.map((n) => n.x));
      const y = Math.min(...near.map((n) => n.y));
      const r = Math.max(...near.map((n) => n.x + nodeW(n)));
      const b = Math.max(...near.map((n) => n.y + (n.compact ? ROW_H : NODE_H)));
      fit({ x, y, w: r - x, h: b - y }, animate, 1, true, layout.chain.length > 1 ? 40 : 0);
    },
    [layout, fit, fitAll],
  );

  // Each new arrangement (focus, width) is fitted once; a reload of the same one keeps the view.
  const shown = useRef<string | null>(restored ? `${JSON.stringify(restored.focus)}|${restored.narrow}` : null);
  // Remember the camera for the next visit (only the overview of "Lernen").
  const now = useRef<Camera | null>(null);
  now.current = { focus, history, view, narrow };
  useEffect(
    () => () => {
      if (!focusCourse && now.current) camera = now.current;
    },
    [focusCourse],
  );
  // Before paint: the camera starts in the same frame as the cards (else one frame of the new arrangement at the old view).
  useLayoutEffect(() => {
    if (!layout) return;
    const sig = `${JSON.stringify(focus)}|${narrow}`;
    if (shown.current === sig) return;
    const first = shown.current === null;
    shown.current = sig;
    fitFocus(!first);
  }, [layout, focus, narrow, fitFocus]);

  // 2.29 (C-15): while the cards glide to a new arrangement the arrows are hidden (they would already stand at the
  // end), then fade in; cards that go away fade out where they were instead of vanishing.
  const arrangement = layout ? `${JSON.stringify(layout.focus)}|${narrow}` : '';
  const [moving, setMoving] = useState(false);
  const [leaving, setLeaving] = useState<MapNode[]>([]);
  const [leavingAreas, setLeavingAreas] = useState<MapArea[]>([]);
  const before = useRef<{ sig: string; nodes: MapNode[]; areas: MapArea[] }>({ sig: '', nodes: [], areas: [] });
  useLayoutEffect(() => {
    if (!layout) return;
    const prev = before.current;
    before.current = { sig: arrangement, nodes: layout.nodes, areas: layout.areas };
    if (!prev.sig || prev.sig === arrangement || reducedMotion()) return;
    const now = new Set(layout.nodes.map((n) => n.key));
    setLeaving(prev.nodes.filter((n) => !now.has(n.key)));
    // An area gone from the new arrangement (another area in focus) fades where it was, like the cards.
    const nowAreas = new Set(layout.areas.map((a) => a.id));
    setLeavingAreas(prev.areas.filter((a) => !nowAreas.has(a.id)));
    setMoving(true);
    const done = setTimeout(() => {
      setMoving(false);
      setLeaving([]);
      setLeavingAreas([]);
    }, GLIDE_MS);
    return () => clearTimeout(done);
  }, [layout, arrangement]);

  const go = (f: MapFocus) => {
    setWarm(false);
    setHistory((h) => [...h, focus]);
    setFocus(f);
    setHot(undefined);
    setHotCard(null);
  };
  const goCourse = (key: string) => {
    if (focus.kind === 'course' && focus.key === key) {
      setSelected((s) => (s === key ? null : key));
      return;
    }
    go({ kind: 'course', key });
    setSelected(widthNow() > 720 ? key : null);
  };
  const goArea = (id: string | null) => {
    if (focus.kind === 'area' && focus.id === id) return;
    go({ kind: 'area', id });
    setSelected(null);
  };
  const goAll = () => {
    setWarm(false);
    setHistory([]);
    setFocus({ kind: 'all' });
    setSelected(null);
    setHot(undefined);
    setHotCard(null);
  };
  /** One step back (Esc): to the focus this one was opened from. */
  const back = () => {
    const prev = history[history.length - 1];
    if (!prev) return focus.kind !== 'all' ? (goAll(), true) : false;
    setWarm(false);
    setHistory((h) => h.slice(0, -1));
    setFocus(prev);
    setHot(undefined);
    setHotCard(null);
    setSelected(prev.kind === 'course' && widthNow() > 720 ? prev.key : null);
    return true;
  };
  const focusName = (f: MapFocus) => (f.kind === 'all' ? t('Übersicht') : f.kind === 'area' ? areaName(f.id) : (all.get(f.key)?.title ?? ''));

  const zoomBy = (f: number, cx?: number, cy?: number) => {
    const el = box.current;
    if (!el) return;
    const px = cx ?? el.clientWidth / 2;
    const py = cy ?? el.clientHeight / 2;
    setGlide(cx === undefined);
    setView((v) => {
      const k = clampK(v.k * f);
      return {
        k,
        x: px - ((px - v.x) * k) / v.k,
        y: py - ((py - v.y) * k) / v.k,
      };
    });
  };

  // Wheel: Ctrl (trackpad pinch) zooms at the pointer, else pans. Not passive: the page must not scroll. Added once
  // (it read `zoomBy` of the render it was added in; a ref keeps it current).
  const zoomRef = useRef(zoomBy);
  zoomRef.current = zoomBy;
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) {
        // A wheel notch says ~100 (lines: ×16), a pinch a few: each step at most ~12 % (2.29; a notch was ×2.7).
        const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
        zoomRef.current(Math.exp(-Math.sign(dy) * Math.min(Math.abs(dy), 12) * 0.01), e.clientX - r.left, e.clientY - r.top);
      }
      else {
        setGlide(false);
        setView((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }));
      }
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, []);

  // Drag to pan; two pointers pinch.
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const moved = useRef(false);
  const down = (e: ReactPointerEvent) => {
    // Reset before the early return: else a drag left `moved` set and the next click on a card was swallowed (C-13).
    moved.current = false;
    if ((e.target as HTMLElement).closest('button, a, input, select, textarea')) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
  };
  const move = (e: ReactPointerEvent) => {
    const p = pointers.current.get(e.pointerId);
    if (!p) return;
    const ptrs = [...pointers.current.entries()];
    if (ptrs.length === 2) {
      const [a, b] = ptrs.map(([, q]) => q);
      const before = Math.hypot(a.x - b.x, a.y - b.y);
      pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const [c, d] = [...pointers.current.values()];
      const after = Math.hypot(c.x - d.x, c.y - d.y);
      const r = box.current!.getBoundingClientRect();
      if (before > 0) zoomBy(after / before, (c.x + d.x) / 2 - r.left, (c.y + d.y) / 2 - r.top);
      moved.current = true;
      return;
    }
    const dx = e.clientX - p.x;
    const dy = e.clientY - p.y;
    // Captured only once it is a drag: a plain click still reaches the area under it (2.28, C-12).
    if (Math.abs(dx) + Math.abs(dy) > 3 && !moved.current) {
      moved.current = true;
      (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    }
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    setGlide(false);
    setView((v) => ({ ...v, x: v.x + dx, y: v.y + dy }));
  };
  const up = (e: ReactPointerEvent) => {
    pointers.current.delete(e.pointerId);
  };

  const key = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input, textarea, select')) return;
    const step = 60;
    if (e.key === '+' || e.key === '=') zoomBy(1.25);
    else if (e.key === '-') zoomBy(0.8);
    else if (e.key === '0') fitAll();
    else if (e.key.startsWith('Arrow')) {
      // Keys move in steps: animated like the buttons (a drag or the wheel follows the hand, without).
      setGlide(!reducedMotion());
      const [dx, dy] = e.key === 'ArrowLeft' ? [step, 0] : e.key === 'ArrowRight' ? [-step, 0] : e.key === 'ArrowUp' ? [0, step] : e.key === 'ArrowDown' ? [0, -step] : [0, 0];
      setView((v) => ({ ...v, x: v.x + dx, y: v.y + dy }));
    } else return;
    e.preventDefault();
  };
  // Esc on the whole page, not only on the viewport: a clicked button that goes away with the step (the area name)
  // left the focus on <body>, and Esc did nothing (C-13).
  const escape = useRef<() => boolean>(() => false);
  escape.current = () => {
    if (selected && focus.kind !== 'course') {
      setSelected(null);
      return true;
    }
    return back();
  };
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest?.('input, textarea, select, [contenteditable="true"], [role="dialog"]') || document.querySelector('.modal-backdrop')) return;
      if (escape.current()) {
        e.preventDefault();
        box.current?.focus({ preventScroll: true });
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const addArea = () => addCourseAreaPrompt(map);

  const base = selected ? (all.get(selected) ?? null) : null;
  // 2.28 (C-5): foundations done of each course ("2/3" on its card).
  const prereqs = useMemo(() => {
    const out = new Map<string, { n: number; m: number }>();
    for (const l of map?.links ?? []) {
      const k = courseNodeKey(l.to);
      const p = out.get(k) ?? { n: 0, m: 0 };
      out.set(k, {
        n: p.n + (map && endDone(l.from, map) ? 1 : 0),
        m: p.m + 1,
      });
    }
    return out;
  }, [map]);
  const areaName = (id: string | null) => (id ? (map?.areas.find((a) => a.id === id)?.name ?? t('Ohne Bereich')) : t('Ohne Bereich'));
  const centre = focus.kind === 'course' ? all.get(focus.key) : null;
  const chain = layout?.chain ?? [];
  // 2.30 (C): the reader's fixed track – its row replaces the longest path, its courses carry their number.
  const track = useTrackSteps();
  const stable = useStableOrder();
  const groupKey = (g: { areaId: string | null }, i: number) => `g-${g.areaId ?? 'none'}-${(layout?.groups ?? []).slice(0, i).filter((o) => o.areaId === g.areaId).length}`;
  const nodes = layout ? stable(layout.nodes, (n) => `n:${n.key}`) : [];
  const areas = layout ? stable(layout.areas, (a) => `a:${a.id ?? 'none'}`) : [];
  const groups = layout ? stable(layout.groups.map((g, i) => ({ g, k: groupKey(g, i) })), (x) => x.k) : [];
  /** The colour of the area a card is in (curved arrows are drawn in the colour of the card they come from). */
  const colorOf = (key: string) => {
    const id = all.get(key)?.areaId;
    return map?.areas.find((a) => a.id === id)?.color ?? 'none';
  };
  return (
    <div className={`cm is-curved ${warm ? 'is-warm' : ''}`}>
      <div className="cm-toolbar">
        {toolbar}
        {focus.kind !== 'all' && (
          <>
            <button type="button" className="btn small ghost" onClick={goAll}>
              <LayoutGrid size={14} /> {t('Übersicht')}
            </button>
            {history.length > 0 && (
              <button
                type="button"
                className="btn small ghost"
                onClick={() => back()}
                title={t('Zurück zu {name} (Esc)', {
                  name: focusName(history[history.length - 1]),
                })}
              >
                <ArrowLeft size={14} /> {t('Zurück')}
              </button>
            )}
            <nav className="cm-crumb" aria-label={t('Ausschnitt')}>
              {focus.kind === 'area' ? (
                <b>{areaName(focus.id)}</b>
              ) : centre ? (
                <>
                  <button type="button" className="link-btn" onClick={() => goArea(centre.areaId && map?.areas.some((a) => a.id === centre.areaId) ? centre.areaId : null)}>
                    {areaName(centre.areaId)}
                  </button>
                  <span aria-hidden> › </span>
                  <b>{centre.title}</b>
                </>
              ) : null}
            </nav>
          </>
        )}
        <span className="spacer" />
        {canAddArea && map?.canEditAreas && focus.kind === 'all' && (
          <button type="button" className="btn small ghost" onClick={() => void addArea()}>
            <Plus size={14} /> {t('Bereich')}
          </button>
        )}
        <div className="cm-zoom" role="group" aria-label={t('Zoom')}>
          <button type="button" className="icon-btn small" aria-label={t('Verkleinern')} title={t('Verkleinern (−)')} onClick={() => zoomBy(0.8)}>
            <Minus size={15} />
          </button>
          <span className="cm-zoom-level" aria-live="polite">
            {Math.round(view.k * 100)} %
          </span>
          <button type="button" className="icon-btn small" aria-label={t('Vergrößern')} title={t('Vergrößern (+)')} onClick={() => zoomBy(1.25)}>
            <Plus size={15} />
          </button>
          <button type="button" className="icon-btn small" aria-label={t('Alles zeigen')} title={t('Alles zeigen (0)')} onClick={() => fitAll()}>
            <Maximize2 size={15} />
          </button>
        </div>
      </div>
      <div className="cm-body">
        <div
          ref={box}
          className="cm-viewport"
          tabIndex={0}
          role="application"
          aria-label={t('Kurskarte – ziehen zum Verschieben, Strg+Mausrad oder +/− zum Zoomen')}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
          onKeyDown={key}
          onClick={(e) => {
            if (!moved.current && e.target === e.currentTarget) setSelected(null);
          }}
        >
          {/* Over the map, not above it: appearing, it moved the whole map down at once (C-18). */}
          {track && (
            <div className="cm-chain is-track" key="track">
              <span className="faint">{t('Dein Pfad')}:</span>
              {[...track.values()].map(({ n, step, target }) => (
                <span key={step.key} className="cm-chain-step">
                  {n > 1 && <span aria-hidden>›</span>}
                  {all.has(step.key) ? (
                    <button type="button" className={`cm-track-chip ${step.status === 'done' ? 'is-done' : ''} ${step.kind === 'missing' ? 'is-missing' : ''} ${target ? 'is-target' : ''}`} onClick={() => goCourse(step.key)}>
                      {step.status === 'done' ? '✓' : n} {step.title}
                    </button>
                  ) : (
                    <span className={`cm-track-chip ${step.kind === 'missing' ? 'is-missing' : ''}`}>
                      {n} {step.title}
                    </span>
                  )}
                </span>
              ))}
            </div>
          )}
          {!track && focus.kind === 'course' && chain.length > 1 && (
            // The longest learning path to the course: each step opens its own focus.
            <div className="cm-chain" key="chain">
              <span className="faint">{t('Längster Lernweg')}:</span>
              {chain.map((k, i) => (
                <span key={k} className="cm-chain-step">
                  {i > 0 && <span aria-hidden>→</span>}
                  {k === focus.key ? (
                    <b>{all.get(k)?.title}</b>
                  ) : (
                    <button type="button" className="link-btn" onClick={() => goCourse(k)}>
                      {all.get(k)?.title}
                    </button>
                  )}
                </span>
              ))}
            </div>
          )}
          {!map && !error && (
            <div className="cm-empty">
              <Skeleton width={180} height={12} />
            </div>
          )}
          {error && !map && (
            <div className="cm-empty">
              <LoadFailed onRetry={() => void reload()} compact={false} />
            </div>
          )}
          {layout && map && !all.size && (
            <div className="cm-empty">
              <EmptyState
                icon={<GraduationCap size={22} />}
                title={t('Noch keine Kurse.')}
                hint={t('Lass die KI mit „/kurs Thema“ einen Kurs anlegen – er erscheint dann hier.')}
                action={
                  <button type="button" className="btn small" onClick={() => askCourse('')}>
                    <Sparkles size={14} /> {t('Mit KI erstellen')}
                  </button>
                }
              />
            </div>
          )}
          {layout && (
            <div
              className={`cm-world ${glide ? 'is-gliding' : ''} ${moving ? 'is-moving' : ''}`}
              style={{
                transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})`,
                width: layout.width,
                height: layout.height,
              }}
              // The area under the pointer (overview): from whatever is under it – its field, its head or one of its
              // courses – so moving onto a course of the area keeps it lit (C-16).
              onPointerOver={(e) => {
                if (focus.kind !== 'all' || e.pointerType !== 'mouse') return;
                const el = (e.target as HTMLElement).closest<HTMLElement>('[data-area]');
                setHot(el ? el.dataset.area || null : undefined);
              }}
              onPointerLeave={() => setHot(undefined)}
            >
              {/* 2.29 (C-15): the areas as boxes that glide (an SVG rect's size cannot be animated). */}
              {areas.map((a) => (
                <div
                  key={a.id ?? 'none'}
                  className={`cm-area tone-${a.area?.color ?? 'none'} ${nearArea(layout, hot, a.id) ? '' : 'is-dim'}`}
                  style={{ left: a.x, top: a.y, width: a.w, height: a.h }}
                  data-id={a.id ?? ''}
                />
              ))}
              {leavingAreas.map((a) => (
                <div key={`gone-${a.id ?? 'none'}`} className={`cm-area tone-${a.area?.color ?? 'none'} is-leaving`} style={{ left: a.x, top: a.y, width: a.w, height: a.h }} aria-hidden />
              ))}
              <MapSvg layout={layout} selected={selected} hot={hot} hotCard={hotCard} colorOf={colorOf} />
              {/* 2.28 (C-12): a click anywhere in an area opens its focus (a drag still pans). */}
              {areas.map((a) => (
                <div
                  key={`hit-${a.id ?? 'none'}`}
                  className={`cm-area-hit ${focus.kind === 'area' ? 'is-here' : ''}`}
                  style={{ left: a.x, top: a.y, width: a.w, height: a.h }}
                  data-area={a.id ?? ''}
                  title={focus.kind === 'area' ? undefined : t('Bereich im Fokus zeigen')}
                  onClick={() => !moved.current && goArea(a.id)}
                />
              ))}
              {areas.map((a) => (
                <AreaHead
                  key={a.id ?? 'none'}
                  a={a}
                  canEdit={!!map?.canEditAreas && focus.kind === 'all'}
                  count={map?.areas.length ?? 0}
                  reload={reload}
                  onOpen={focus.kind !== 'area' ? () => goArea(a.id) : undefined}
                />
              ))}
              {layout.areaEdges.map((e) => (
                <span
                  key={`b-${e.id}`}
                  className={`cm-area-badge tone-${e.color ?? 'none'} ${hot !== undefined && e.from !== hot && e.to !== hot ? 'is-dim' : ''} ${focus.kind === 'course' ? 'is-faint' : ''}`}
                  style={{ left: e.bx, top: e.by }}
                  title={t('{n} Verbindungen von „{from}“ zu „{to}“', {
                    n: e.n,
                    from: areaName(e.from),
                    to: areaName(e.to),
                  })}
                >
                  {e.n}
                </span>
              ))}
              {groups.map(({ g, k }) => (
                // Keyed by area and its count so far (not by place), so a label glides with its group (C-15).
                <button
                  key={k}
                  type="button"
                  className={`cm-group-label tone-${g.area?.color ?? 'none'} fade-${g.fade ?? 'x'}`}
                  style={{ left: g.x, top: g.y, width: NODE_W }}
                  onClick={() => goArea(g.areaId)}
                  title={g.area?.name ?? t('Ohne Bereich')}
                >
                  <i className={`cm-swatch tone-${g.area?.color ?? 'none'}`} aria-hidden /> <span>{g.area?.name ?? t('Ohne Bereich')}</span>
                </button>
              ))}
              {nodes.map((n) => (
                <MapCard
                  key={n.key}
                  n={n}
                  tone={colorOf(n.key)}
                  prereq={prereqs.get(n.key)}
                  on={selected === n.key}
                  self={focus.kind === 'course' && focus.key === n.key}
                  dim={(hot !== undefined && n.areaId !== hot && !layout.areaEdges.some((e) => (e.from === hot && e.to === n.areaId) || (e.to === hot && e.from === n.areaId))) || (!!track && !track.has(n.key))}
                  trackNo={track?.get(n.key)}
                  onSelect={() => !moved.current && goCourse(n.key)}
                  onHover={(on) => setHotCard(on ? n.key : null)}
                />
              ))}
              {leaving.map((n) => (
                <MapCard key={`gone-${n.key}`} n={n} on={false} self={false} dim={false} leaving onSelect={() => undefined} onHover={() => undefined} />
              ))}
            </div>
          )}
        </div>
        {base && map && <MapPanel node={base} map={map} all={all} onClose={() => setSelected(null)} reload={reload} />}
      </div>
    </div>
  );
}

/** Overview: the pointer over an area – its arrows and the areas they join stand out. */
const nearArea = (layout: MapLayout, hot: string | null | undefined, id: string | null) => hot === undefined || id === hot || layout.areaEdges.some((e) => (e.from === hot && e.to === id) || (e.to === hot && e.from === id));

function MapSvg({ layout, selected, hot, hotCard, colorOf }: { layout: MapLayout; selected: string | null; hot: string | null | undefined; hotCard: string | null; colorOf: (key: string) => string }) {
  const near = (id: string | null) => nearArea(layout, hot, id);
  return (
    <svg className="cm-svg" width={layout.width} height={layout.height} aria-hidden>
      <defs>
        <marker id="cm-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0,0 L10,5 L0,10 z" className="cm-arrow" />
        </marker>
        <marker id="cm-arrow-area" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="4" markerHeight="4" orient="auto-start-reverse">
          <path d="M0,0 L10,5 L0,10 z" className="cm-arrow" />
        </marker>
        <marker id="cm-arrow-hot" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0,0 L10,5 L0,10 z" className="cm-arrow is-hot" />
        </marker>
        {/* Curved arrows (C-13): the head in the colour of the area the arrow comes from. */}
        {[...COURSE_AREA_COLORS, 'none'].map((c) => (
          <marker key={c} id={`cm-arrow-${c}`} className={`tone-${c}`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="4" markerHeight="4" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" className="cm-arrow-tone" />
          </marker>
        ))}
      </defs>
      {layout.areaEdges.map((e) => (
        <path
          key={e.id}
          d={e.d}
          className={`cm-area-edge tone-${e.color ?? 'none'} ${hot !== undefined && e.from !== hot && e.to !== hot ? 'is-dim' : ''} ${layout.focus.kind === 'course' ? 'is-faint' : ''}`}
          markerEnd={layout.curved ? `url(#cm-arrow-${e.color ?? 'none'})` : 'url(#cm-arrow-area)'}
        />
      ))}
      {layout.edges.map((e) => {
        const on = selected === e.from || selected === e.to || hotCard === e.from || hotCard === e.to;
        const away = (hotCard !== null && !on) || (hot !== undefined && !near(layout.nodes.find((n) => n.key === e.from)?.areaId ?? null));
        // Curved (C-16): in the colour of the area it comes from, its head too; square stays grey.
        const tone = colorOf(e.from);
        return (
          <path
            key={e.id}
            d={e.d}
            className={`cm-edge ${layout.curved ? `tone-${tone}` : ''} ${e.across ? 'is-across' : ''} ${e.kind ? `is-${e.kind}` : ''} ${e.latent ? 'is-latent' : ''} ${on ? 'is-hot' : ''} ${e.focus ? 'is-focus' : ''} fade-${e.fade ?? 'x'} ${away ? 'is-dim' : ''}`}
            markerEnd={e.latent && !on ? undefined : on ? 'url(#cm-arrow-hot)' : layout.curved && !e.focus ? `url(#cm-arrow-${tone})` : 'url(#cm-arrow)'}
          />
        );
      })}
    </svg>
  );
}

function AreaHead({ a, canEdit, count, reload, onOpen }: { a: MapArea; canEdit: boolean; count: number; reload: () => Promise<void>; onOpen?: () => void }) {
  const area = a.area;
  const rename = async () => {
    if (!area) return;
    const name = await prompt({
      title: t('Bereich umbenennen'),
      label: t('Name'),
      value: area.name,
      okLabel: t('Speichern'),
    });
    if (!name?.trim() || name.trim() === area.name) return;
    await api.patchCourseArea(area.id, { name: name.trim() }).then(reload, toastError);
  };
  const recolor = async () => {
    if (!area) return;
    const next = COURSE_AREA_COLORS[(COURSE_AREA_COLORS.indexOf(area.color) + 1) % COURSE_AREA_COLORS.length];
    await api.patchCourseArea(area.id, { color: next }).then(reload, toastError);
  };
  const move = async (by: number) => {
    if (!area) return;
    await api
      .patchCourseArea(area.id, {
        position: Math.max(0, Math.min(count - 1, area.position + by)),
      })
      .then(reload, toastError);
  };
  const remove = async () => {
    if (!area) return;
    if (
      !(await confirm({
        title: t('Bereich löschen?'),
        message: t('Die Kurse in „{name}“ bleiben mit ihren Verknüpfungen erhalten und stehen danach unter „Ohne Bereich“.', { name: area.name }),
        okLabel: t('Löschen'),
        danger: true,
      }))
    )
      return;
    await api.deleteCourseArea(area.id).then(reload, toastError);
  };
  return (
    <div className={`cm-area-head tone-${area?.color ?? 'none'}`} style={{ left: a.x + 18, top: a.y + 10, width: a.w - 36 }} data-area={a.id ?? ''}>
      {onOpen ? (
        <button type="button" className="cm-area-name" onClick={onOpen} title={t('Bereich im Fokus zeigen')}>
          {area?.name ?? t('Ohne Bereich')}
        </button>
      ) : (
        <b>{area?.name ?? t('Ohne Bereich')}</b>
      )}
      {canEdit && area && (
        <span className="cm-area-tools">
          <button type="button" className="link-btn" onClick={() => void rename()} aria-label={t('Umbenennen')} title={t('Umbenennen')}>
            <Pencil size={13} />
          </button>
          <button type="button" className="link-btn" onClick={() => void recolor()} aria-label={t('Farbe wechseln')} title={t('Farbe wechseln')}>
            <i className={`cm-swatch tone-${area.color}`} />
          </button>
          <button type="button" className="link-btn" onClick={() => void move(-1)} aria-label={t('Nach vorne')} title={t('Nach vorne')} disabled={area.position === 0}>
            ←
          </button>
          <button type="button" className="link-btn" onClick={() => void move(1)} aria-label={t('Nach hinten')} title={t('Nach hinten')} disabled={area.position >= count - 1}>
            →
          </button>
          <button type="button" className="link-btn" onClick={() => void remove()} aria-label={t('Bereich löschen')} title={t('Bereich löschen')}>
            <Trash2 size={13} />
          </button>
        </span>
      )}
    </div>
  );
}

/** A link end that is a finished course of the reader (2.28, C-5). */
const finished = (c: { done: number; lessons: number }) => c.lessons > 0 && c.done >= c.lessons;
const endDone = (e: CourseMapEnd, map: CourseMapDTO) => {
  const c = e.vaultId ? map.courses.find((x) => x.vaultId === e.vaultId) : null;
  return !!c && finished(c);
};

const share = (c: { done: number; lessons: number }) => (c.lessons ? Math.round((c.done / c.lessons) * 100) : 0);
const levelText = (l: string | null) => (l === 'einsteiger' ? t('Einsteiger') : l === 'fortgeschritten' ? t('Fortgeschritten') : l === 'experte' ? t('Experte') : '');

function MapCard({
  n,
  prereq,
  on,
  self,
  dim,
  onSelect,
  onHover,
  leaving,
  tone = 'none',
  trackNo,
}: {
  n: MapNode;
  /** Its step on the reader's track (2.30, C). */
  trackNo?: { n: number; step: { status: string }; target: boolean };
  /** The colour of its area (a card on the main path shows it on its left edge, 2.30). */
  tone?: string;
  prereq?: { n: number; m: number };
  on: boolean;
  self: boolean;
  dim: boolean;
  onSelect: () => void;
  onHover: (on: boolean) => void;
  /** Gone from the new arrangement: fades out where it was (C-15). */
  leaving?: boolean;
}) {
  const c = n.course;
  const p = c ? share(c) : 0;
  const state = !c ? 'is-planned' : c.lessons > 0 && c.done >= c.lessons ? 'is-done' : c.done > 0 ? 'is-started' : 'is-open';
  return (
    <button
      type="button"
      className={`cm-card ${state} ${on ? 'is-on' : ''} ${self ? 'is-self' : ''} ${n.compact ? 'is-compact' : ''} ${n.main ? `is-main tone-${tone}` : ''} ${n.depth ? 'is-branch' : ''} fade-${n.fade ?? 'x'} ${dim ? 'is-dim' : ''} ${leaving ? 'is-leaving' : ''}`}
      style={{
        left: n.x,
        top: n.y,
        width: nodeW(n),
        height: n.compact ? ROW_H : NODE_H,
      }}
      onClick={onSelect}
      onPointerEnter={(e) => e.pointerType === 'mouse' && onHover(true)}
      onPointerLeave={() => onHover(false)}
      aria-pressed={on}
      aria-hidden={leaving || undefined}
      tabIndex={leaving ? -1 : undefined}
      data-key={leaving ? undefined : n.key}
      data-area={n.areaId ?? ''}
    >
      {trackNo && (
        <span className={`cm-track-no ${trackNo.step.status === 'done' ? 'is-done' : ''} ${trackNo.target ? 'is-target' : ''}`} aria-label={trackNo.target ? t('Ziel') : t('Schritt {n} deines Pfads', { n: trackNo.n })}>
          {trackNo.target ? <Flag size={10} /> : trackNo.step.status === 'done' ? <Check size={10} /> : trackNo.n}
        </span>
      )}
      <span className="cm-card-title">{n.title}</span>
      {n.compact ? (
        // A row in the overview: the title, a dot for done or started, the foundations met.
        <i className="cm-row-dot" aria-label={!c ? t('geplant') : state === 'is-done' ? t('abgeschlossen') : t('{n} %', { n: p })} />
      ) : (
        <span className="cm-card-meta">
          {!c ? (
            <>
              <Sparkles size={12} /> {t('geplant')}
            </>
          ) : state === 'is-done' ? (
            <>
              <Check size={12} /> {t('abgeschlossen')}
            </>
          ) : (
            <>
              {levelText(c.level) && <span>{levelText(c.level)} · </span>}
              {t('{n} %', { n: p })}
            </>
          )}
        </span>
      )}
      {prereq && (
        <span className={`cm-prereq ${prereq.n === prereq.m ? 'is-met' : ''}`} title={t('Grundlagen: {n} von {m} erfüllt', prereq)}>
          {prereq.n}/{prereq.m}
        </span>
      )}
      {c && !n.compact && <span className="cm-card-bar" style={{ width: `${p}%` }} aria-hidden />}
    </button>
  );
}

/** The selected course or planned topic: open it (or make it with the AI), its links, its area. */
function MapPanel({ node, map, all, onClose, reload }: { node: MapBase; map: CourseMapDTO; all: Map<string, MapBase>; onClose: () => void; reload: () => Promise<void> }) {
  const c = node.course;
  const before = map.links.filter((l) => courseNodeKey(l.to) === node.key);
  const after = map.links.filter((l) => courseNodeKey(l.from) === node.key);
  const titleOf = (k: string) => all.get(k)?.title ?? '';
  const mayLink = c ? c.canEdit : map.canEditAreas;
  const askAi = (text: string) => {
    useAi.setState({ draftText: text });
    navigate({ name: 'ai', chatId: null });
  };
  const target = useTargetToggle({ key: node.key, vaultId: c?.vaultId ?? null, title: node.title });
  const targetButton = (
    <button type="button" className="btn small" onClick={() => void target.toggle()} aria-pressed={target.isTarget}>
      <Flag size={14} /> {target.isTarget ? t('Ziel entfernen') : t('Als Ziel festlegen')}
    </button>
  );
  const create = () => {
    const base = after[0] ? titleOf(courseNodeKey(after[0].to)) : before[0] ? titleOf(courseNodeKey(before[0].from)) : '';
    askAi(`/kurs ${node.title}${base ? ` (${after[0] ? t('als Vorkenntnis für den Kurs „{name}“', { name: base }) : t('als Fortsetzung des Kurses „{name}“', { name: base })})` : ''}`);
  };
  const unlink = async (l: CourseLinkDTO) => {
    await api.deleteCourseLink(l.id).then(reload, toastError);
  };
  const link = async (role: 'before' | 'after') => {
    const others = map.courses.filter((x) => courseNodeKey({ vaultId: x.vaultId, title: x.name }) !== node.key).map((x) => x.name);
    const title = await prompt({
      title: role === 'before' ? t('Vorkenntnis hinzufügen') : t('Weiterführendes Thema hinzufügen'),
      label: t('Kurs oder Thema'),
      hint: t('Ein vorhandener Kurs wird verknüpft, sonst entsteht ein geplantes Thema.'),
      suggestions: others,
      okLabel: t('Hinzufügen'),
    });
    if (!title?.trim() || !mayLink) return;
    const hit = map.courses.find((x) => x.name.toLowerCase() === title.trim().toLowerCase());
    const other: { vaultId: string } | { title: string } = hit ? { vaultId: hit.vaultId } : { title: title.trim() };
    // 2.28 (C-12): a planned topic links to courses and other planned topics too.
    const self: { vaultId: string } | { title: string } = c ? { vaultId: c.vaultId } : { title: node.title };
    try {
      await api.addCourseLink(role === 'before' ? { from: other, to: self } : { from: self, to: other });
      await reload();
    } catch (e) {
      toastError(e);
    }
  };
  const setArea = async (areaId: string) => {
    if (!c) return;
    await api.setCourseArea(c.vaultId, areaId || null).then(reload, toastError);
  };
  const row = (l: CourseLinkDTO, end: CourseMapEnd) => (
    <li key={l.id}>
      <div className="cm-link-head">
        {endDone(end, map) && <Check size={13} className="cm-done-mark" aria-label={t('erfüllt')} />}
        <b>{end.title}</b>
        {!end.vaultId && <small className="faint">{t('geplant')}</small>}
        {l.canEdit && (
          <button type="button" className="icon-btn small" aria-label={t('Verknüpfung entfernen: {name}', { name: end.title })} title={t('Verknüpfung entfernen')} onClick={() => void unlink(l)}>
            <X size={13} />
          </button>
        )}
      </div>
      {l.why && <p className="cm-why">{l.why}</p>}
      {l.guide && (
        <details className="cm-guide">
          <summary>{t('Anleitung')}</summary>
          <p>{l.guide}</p>
        </details>
      )}
      {l.needs.length > 0 && <small className="faint">{t('Braucht außerdem: {list}', { list: l.needs.join(', ') })}</small>}
    </li>
  );
  return (
    <aside className="cm-panel" aria-label={node.title}>
      <div className="cm-panel-head">
        <h2>{node.title}</h2>
        <button type="button" className="icon-btn small" aria-label={t('Schließen')} onClick={onClose}>
          <X size={15} />
        </button>
      </div>
      {c ? (
        <>
          <p className="faint">{[levelText(c.level), t('{done} von {n} Lektionen', { done: c.done, n: c.lessons })].filter(Boolean).join(' · ')}</p>
          <button type="button" className="btn primary small" onClick={() => navigate({ name: 'course', vaultId: c.vaultId, path: null })}>
            <BookOpen size={14} /> {c.done >= c.lessons && c.lessons > 0 ? t('Wiederholen') : c.done > 0 ? t('Weiterlernen') : t('Kurs öffnen')}
          </button>
          {targetButton}
          {c.canEdit && (
            <label className="cm-area-pick">
              <span>{t('Bereich')}</span>
              <select value={c.areaId ?? ''} onChange={(e) => void setArea(e.target.value)}>
                <option value="">{t('Ohne Bereich')}</option>
                {map.areas.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </>
      ) : (
        <>
          <p className="faint">{t('Für dieses Thema gibt es noch keinen Kurs.')}</p>
          <button type="button" className="btn primary small" onClick={create}>
            <Sparkles size={14} /> {t('Mit KI erstellen')}
          </button>
          {targetButton}
          {map.canEditAreas && (
            // 2.28 (C-10): planned topics have an area of their own.
            <label className="cm-area-pick">
              <span>{t('Bereich')}</span>
              <select value={node.areaId ?? ''} onChange={(e) => void api.setTopicArea(node.title, e.target.value || null).then(reload, toastError)}>
                <option value="">{t('Ohne Bereich')}</option>
                {map.areas.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </>
      )}
      <section>
        <h3>{t('Vorkenntnisse')}</h3>
        {before.length > 0 && (
          // 2.28 (C-5): how many of the foundations are done (a course finished; a planned topic never).
          <p className="cm-prereq-sum">
            {t('Grundlagen: {n} von {m} erfüllt', {
              n: before.filter((l) => endDone(l.from, map)).length,
              m: before.length,
            })}
          </p>
        )}
        {before.length ? <ul className="cm-links">{before.map((l) => row(l, l.from))}</ul> : <p className="faint">{t('Keine.')}</p>}
        {mayLink && (
          <button type="button" className="btn ghost small" onClick={() => void link('before')}>
            <Plus size={13} /> {t('Vorkenntnis hinzufügen')}
          </button>
        )}
      </section>
      <section>
        <h3>{t('Danach')}</h3>
        {after.length ? <ul className="cm-links">{after.map((l) => row(l, l.to))}</ul> : <p className="faint">{t('Keine.')}</p>}
        {mayLink && (
          <button type="button" className="btn ghost small" onClick={() => void link('after')}>
            <Plus size={13} /> {t('Weiterführendes Thema hinzufügen')}
          </button>
        )}
      </section>
    </aside>
  );
}
