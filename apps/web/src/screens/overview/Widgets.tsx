import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { saveSpaceWidgets, patchSpaceWidgets } from './space-save';
import { create } from 'zustand';
import {
  ArrowRight,
  Cake,
  Check,
  Egg,
  Flower2,
  Ghost,
  Gift,
  Heart,
  Columns2,
  Layers,
  PartyPopper,
  Star,
  TreePine,
  Cloud,
  CloudDrizzle,
  CloudFog,
  CloudLightning,
  CloudRain,
  CloudSnow,
  CloudSun,
  Eye,
  EyeOff,
  FileText,
  GripVertical,
  Lock,
  Moon,
  Pencil,
  Plus,
  Settings2,
  Sun,
  Sunrise,
  Sunset,
  Trash2,
} from 'lucide-react';
import { ApiError } from '@vault/api-client';
import { aiAvailable } from '../../lib/ai';
import { makeGhost, reducedMotion } from '../../lib/reorder';

const SLIDE = 'transform .2s cubic-bezier(.2, .8, .2, 1)';
import { CourseBadge } from '../../components/CourseBadge';
import { getLanguage, noteTitle, t, type RecentFileDTO, type WeatherDTO, type Widget, type WidgetConfig, type WidgetSize } from '@vault/shared';
import { renderMarkdown } from '@vault/markdown';
import { api, isRemoteMode } from '../../lib/connection';
import { navigate } from '../../lib/router';
import { useApp } from '../../lib/store';
import { openExternal, relativeTime } from '../../lib/util';
import { formatDate } from '../../lib/date-format';
import { settingsNow, updateSettings, useSettings } from '../../lib/settings';
import { choose, Modal, openMenu, Skeleton } from '../../components/ui';
import { motionMs } from '../../lib/presence';
import { useFitText } from '../../lib/fit-text';
import { CustomWidget } from './CustomWidget';
const LazyReviewWidget = lazy(() => import('./ReviewWidget').then((m) => ({ default: m.ReviewWidget })));
const LazyAiAppWidget = lazy(() => import('./AiAppWidget').then((m) => ({ default: m.AiAppWidget })));
const LazyWidgetConfigForm = lazy(() => import('./WidgetSettings').then((m) => ({ default: m.WidgetConfigForm })));
const LazySpaceEditDialog = lazy(() => import('../../components/SpaceEditDialog').then((m) => ({ default: m.SpaceEditDialog })));
import { CourseWidget } from './CourseWidget';
import { AiQuickWidget, BookmarksWidget, VaultGroupEditor, VaultsWidget } from './SpaceWidgets';
import { ModuleFrame } from '../../modules/ModuleFrame';
import { moduleIcon } from '../../modules/icons';
import { knownModules, moduleKnown, refreshModules, useModuleList } from '../../modules/store';
import { useIconComponent, VaultIcon } from '../../components/VaultIcon';
import {
  addableWidgetTypes,
  buildCells,
  cellSpan,
  clampModuleWidgetHeight,
  fillPlaceholders,
  findModuleWidget,
  moduleWidgetLabel,
  moduleWidgetOptions,
  moveWidget,
  newModuleWidget,
  newWidget,
  pickGreeting,
  SIZE_LABELS,
  SIZE_SPAN,
  slideSpan,
  weatherInfo,
  WIDGET_LABELS,
  type WeatherKind,
  type WidgetSlide,
} from './widget-logic';

type SpaceWidgetOpener = (id?: string) => boolean;
let activeSpaceOpener: SpaceWidgetOpener | null = null;

/** Opens the settings for a widget (in custom spaces: its direct editor modal instead of the default start page settings). */
export function openWidgetSettings(id?: string) {
  if (activeSpaceOpener?.(id)) return;
  pendingWidget = id ?? null;
  useApp.getState().openSettings('home');
}
let pendingWidget: string | null = null;
export const takePendingWidget = () => {
  const id = pendingWidget;
  pendingWidget = null;
  return id;
};


/** Current time, re-rendered every `stepMs` (aligned to the step, paused while tab is hidden). */
function useNow(stepMs: number): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    const tick = () => {
      if (!document.hidden) setNow(new Date());
      t = setTimeout(tick, stepMs - (Date.now() % stepMs) + 5);
    };
    const onVis = () => {
      if (!document.hidden) setNow(new Date());
    };
    t = setTimeout(tick, stepMs - (Date.now() % stepMs) + 5);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      clearTimeout(t);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [stepMs]);
  return now;
}

/**
 * Pointer-based reordering (mouse, pen and touch): the item follows the pointer live; the result is
 * committed on release. Items carry `data-reorder-id`.
 *
 * Looks like `lib/reorder.ts` since 2.25.1 (Gegenprüfung A, AV-01): a lifted copy with a shadow follows the pointer
 * (`.reorder-ghost`), the item itself is the gap with the accent border, the others slide to their new places in
 * 0.2 s (FLIP on every live change), on release the copy glides into the gap and the item lights up; Escape cancels.
 * The widgets keep their own logic for the target (sizes and stacked widgets differ – no equal cells for `useReorder`).
 */
export function usePointerReorder(items: Widget[], commit: (next: Widget[]) => void) {
  const [draft, setDraft] = useState<Widget[] | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const draftRef = useRef<Widget[] | null>(null);
  /** Where the items were before the last live change (FLIP after the render). */
  const before = useRef<{ root: HTMLElement; rects: Map<string, DOMRect> } | null>(null);
  useLayoutEffect(() => {
    const b = before.current;
    before.current = null;
    if (!b || reducedMotion()) return;
    const els = [...b.root.querySelectorAll<HTMLElement>(':scope > [data-reorder-id]')];
    const moved: HTMLElement[] = [];
    for (const el of els) {
      const was = b.rects.get(el.dataset.reorderId ?? '');
      if (!was) continue;
      const now = el.getBoundingClientRect();
      const dx = was.left - now.left;
      const dy = was.top - now.top;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
      el.style.transition = 'none';
      el.style.transform = `translate(${dx}px, ${dy}px)`;
      moved.push(el);
    }
    if (!moved.length) return;
    void b.root.offsetWidth;
    for (const el of moved) {
      el.style.transition = SLIDE;
      el.style.transform = '';
    }
    setTimeout(() => moved.forEach((el) => el.style.transition === SLIDE && (el.style.transition = '')), 230);
  }, [draft]);
  const start = (e: React.PointerEvent, id: string) => {
    if (e.button !== 0) return;
    e.preventDefault();
    // (A pointerdown from the WebKit fallback of lib/pointer-fallback.ts may name no capturable pointer.)
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      /* the moves still reach the window */
    }
    const item = (e.currentTarget as HTMLElement).closest<HTMLElement>('[data-reorder-id]');
    const root = item?.parentElement ?? null;
    draftRef.current = items;
    setDraft(items);
    setDragging(id);
    // The lifted copy (like the vault cards); the item stays as the gap.
    let ghost: HTMLElement | null = null;
    const x0 = e.clientX;
    const y0 = e.clientY;
    if (item && root) {
      const r = item.getBoundingClientRect();
      ghost = makeGhost(item);
      Object.assign(ghost.style, { position: 'fixed', left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`, margin: '0', boxSizing: 'border-box' });
      root.appendChild(ghost);
      item.setAttribute('data-reorder', 'placeholder');
      document.documentElement.setAttribute('data-reorder-active', '');
    }
    const placeOf = () => (root ? root.querySelector<HTMLElement>(`:scope > [data-reorder-id="${CSS.escape(id)}"]`) : null);
    // While the others slide, the element under the pointer is still moving: a new target only after the slide.
    let lockUntil = 0;
    let pending: PointerEvent | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const move = (ev: PointerEvent) => {
      if (ghost) ghost.style.transform = `translate(${ev.clientX - x0}px, ${ev.clientY - y0}px)`;
      if (Date.now() < lockUntil) {
        pending = ev;
        if (!retry) retry = setTimeout(() => ((retry = undefined), pending && move(pending)), lockUntil - Date.now() + 10);
        return;
      }
      pending = null;
      const el = (document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null)?.closest<HTMLElement>('[data-reorder-id]');
      const target = el?.dataset.reorderId;
      const list = draftRef.current;
      if (!list || !el || !target || target === id) return;
      const r = el.getBoundingClientRect();
      // Grid in reading order: the right / lower half of a target means "after it".
      const after = r.width > r.height * 1.5 ? ev.clientX > r.left + r.width / 2 : ev.clientY > r.top + r.height / 2;
      const idx = list.findIndex((w) => w.id === target);
      const beforeId = after ? (list.slice(idx + 1).find((w) => w.id !== id)?.id ?? null) : target;
      const next = moveWidget(list, id, beforeId);
      if (next.map((w) => w.id).join() !== list.map((w) => w.id).join()) {
        if (root) before.current = { root, rects: new Map([...root.querySelectorAll<HTMLElement>(':scope > [data-reorder-id]')].map((x) => [x.dataset.reorderId ?? '', x.getBoundingClientRect()])) };
        lockUntil = Date.now() + 200;
        draftRef.current = next;
        setDraft(next);
      }
    };
    const end = (ev?: Event) => {
      const cancel = ev?.type === 'keydown' || ev?.type === 'pointercancel';
      if (ev?.type === 'keydown') {
        if ((ev as KeyboardEvent).key !== 'Escape') return;
        ev.preventDefault();
        ev.stopPropagation();
      }
      clearTimeout(retry);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      window.removeEventListener('keydown', end, true);
      document.documentElement.removeAttribute('data-reorder-active');
      const next = cancel ? null : draftRef.current;
      // Cancelled: the items slide back.
      if (cancel && root) before.current = { root, rects: new Map([...root.querySelectorAll<HTMLElement>(':scope > [data-reorder-id]')].map((x) => [x.dataset.reorderId ?? '', x.getBoundingClientRect()])) };
      draftRef.current = null;
      setDraft(null);
      setDragging(null);
      if (next && next.map((w) => w.id).join() !== items.map((w) => w.id).join()) commit(next);
      // The copy glides into the gap, then the item lights up.
      const place = placeOf();
      const land = () => {
        ghost?.remove();
        const el = placeOf();
        if (el?.getAttribute('data-reorder') === 'placeholder') el.removeAttribute('data-reorder');
        if (el && !cancel && !reducedMotion()) {
          el.setAttribute('data-reorder', 'dropped');
          setTimeout(() => el.getAttribute('data-reorder') === 'dropped' && el.removeAttribute('data-reorder'), 800);
        }
      };
      if (!ghost || !place || reducedMotion()) return land();
      requestAnimationFrame(() => {
        const to = placeOf()?.getBoundingClientRect();
        const r0 = ghost!.style;
        if (to) {
          ghost!.classList.add('is-settling');
          r0.transform = `translate(${to.left - parseFloat(r0.left)}px, ${to.top - parseFloat(r0.top)}px)`;
        }
        setTimeout(land, 190);
      });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    window.addEventListener('keydown', end, true);
  };
  return { list: draft ?? items, dragging, start };
}

/** Edit mode of the start page widgets (also started from the context menu of the page). */
export const useWidgetEditor = create<{ customizing: boolean; snapshot: Widget[] | null; spaceId: string }>(() => ({
  customizing: false,
  snapshot: null,
  spaceId: 'default',
}));

export function startCustomizing(spaceId = 'default') {
  if (useWidgetEditor.getState().customizing) return;
  const sp = settingsNow().home.spaces.find((s) => s.id === spaceId) ?? settingsNow().home.spaces[0];
  useWidgetEditor.setState({ customizing: true, snapshot: sp?.widgets ?? settingsNow().home.widgets, spaceId: sp?.id ?? 'default' });
}

/** Leaves the edit mode; `discard` restores the widgets as they were when it started. */
export function finishCustomizing(discard = false) {
  const { snapshot, spaceId } = useWidgetEditor.getState();
  const spaces = settingsNow().home.spaces;
  if (discard && snapshot && (spaces.length === 0 || spaces.some((s) => s.id === spaceId))) saveSpaceWidgets(spaceId, snapshot);
  useWidgetEditor.setState({ customizing: false, snapshot: null });
  (document.activeElement as HTMLElement | null)?.blur?.();
}

const sameWidgets = (a: Widget[] | null, b: Widget[]) => !!a && JSON.stringify(a) === JSON.stringify(b);

/** Esc while editing: keep, discard or continue (no question when nothing changed). */
async function askFinish() {
  const { snapshot, spaceId } = useWidgetEditor.getState();
  const cur = settingsNow().home.spaces.find((s) => s.id === spaceId)?.widgets ?? settingsNow().home.widgets;
  if (sameWidgets(snapshot, cur)) return finishCustomizing();
  const choice = await choose({
    title: t('Änderungen an den Widgets speichern?'),
    message: t('Du hast die Widgets bearbeitet. Sollen die Änderungen gespeichert oder verworfen werden?'),
    choices: [
      { id: 'discard', label: t('Verwerfen'), danger: true },
      { id: 'save', label: t('Speichern'), primary: true },
    ],
  });
  if (choice === 'save') finishCustomizing();
  else if (choice === 'discard') finishCustomizing(true);
}

/** Customisable widgets on the start page (or a Custom Space). */
export function HomeWidgets({ spaceId = 'default' }: { spaceId?: string }) {
  const home = useSettings((s) => s.settings.home);
  const space = home.spaces.find((s) => s.id === spaceId) ?? home.spaces[0];
  const spaceWidgets = space?.widgets ?? home.widgets;
  const effectiveSpaceId = space?.id ?? 'default';
  const rotation = space?.rotation ?? home.rotation;
  const saveCurrent = (next: Widget[]) => saveSpaceWidgets(effectiveSpaceId, next);
  const customizing = useWidgetEditor((s) => s.customizing);
  const modules = useModuleList();
  useEffect(() => {
    void refreshModules({ ifOlder: true });
  }, []);
  const { list, dragging, start } = usePointerReorder(spaceWidgets, saveCurrent);
  const [vaultGroupId, setVaultGroupId] = useState<string | null>(null);
  const [editingWidgetId, setEditingWidgetId] = useState<string | null>(null);
  const [editingSpace, setEditingSpace] = useState(false);
  const widgetsRef = useRef(spaceWidgets);
  widgetsRef.current = spaceWidgets;
  useEffect(() => {
    if (effectiveSpaceId === 'default') return;
    activeSpaceOpener = (id) => {
      if (!id) {
        setEditingSpace(true);
        return true;
      }
      const w = widgetsRef.current.find((x) => x.id === id);
      if (!w) return false;
      if (w.type === 'vaults') setVaultGroupId(w.id);
      else setEditingWidgetId(w.id);
      return true;
    };
    return () => {
      activeSpaceOpener = null;
    };
  }, [effectiveSpaceId]);
  // Leaving the page ends the edit mode (changes are saved live anyway).
  useEffect(() => () => useWidgetEditor.setState({ customizing: false, snapshot: null }), []);
  useEffect(() => {
    if (!customizing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (document.querySelector('.modal-backdrop, .context-menu')) return;
      const el = e.target as HTMLElement | null;
      if (el?.closest('input, textarea, select, [contenteditable=true]')) return;
      e.preventDefault();
      void askFinish();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [customizing]);
  if (!home.enabled && effectiveSpaceId === 'default') return null;
  const visible = customizing ? list : list.filter((w) => w.enabled);
  // Patched by id on the freshest list (R5-R31), so a dialog kept open does not undo another tab's change.
  const patch = (id: string, p: Partial<Widget>) => patchSpaceWidgets(effectiveSpaceId, (cur) => cur.map((w) => (w.id === id ? ({ ...w, ...p } as Widget) : w)));
  const patchConfig = (id: string, c: Record<string, unknown>) =>
    patchSpaceWidgets(effectiveSpaceId, (cur) => cur.map((w) => (w.id === id ? ({ ...w, config: { ...w.config, ...c } } as Widget) : w)));
  const maxWidgets = effectiveSpaceId === 'default' ? 30 : 40;
  const addMenu = (e: React.MouseEvent) =>
    openMenu(
      e,
      // The daily review needs Ask AI (2.19, K6), like the list in the settings.
      addableWidgetTypes(aiAvailable(), moduleKnown('learn') ?? false).flatMap((type) => {
        if (type === 'module') {
          return moduleWidgetOptions(knownModules()).map((opt) => ({
            label: opt.label,
            icon: <Plus size={14} />,
            onClick: () => {
              patchSpaceWidgets(effectiveSpaceId, (cur) => (cur.length >= maxWidgets ? null : [...cur, newModuleWidget(opt, cur)]));
            },
          }));
        }
        return [
          {
            label: t(WIDGET_LABELS[type]),
            icon: <Plus size={14} />,
            onClick: () => {
              let created: Widget | null = null;
              patchSpaceWidgets(effectiveSpaceId, (cur) => {
                if (cur.length >= maxWidgets) return null;
                created = newWidget(type, cur);
                return [...cur, created];
              });
              if (!created) return;
              const w: Widget = created;
              if (type === 'vaults') setVaultGroupId(w.id);
              else if (type === 'weather' || type === 'note' || type === 'text' || type === 'custom' || type === 'aiQuick' || type === 'bookmarks') {
                if (effectiveSpaceId !== 'default') setEditingWidgetId(w.id);
                else openWidgetSettings(w.id);
              }
            },
          },
        ];
      }),
    );

  if (!visible.length && !customizing) {
    return (
      <div className="home-widgets empty-widgets">
        <button className="btn ghost small" onClick={() => startCustomizing(effectiveSpaceId)}>
          <Plus size={14} /> {t('Widgets hinzufügen')}
        </button>
      </div>
    );
  }

  const body = (w: Widget) => (
    <WidgetBody
      widget={w}
      customizing={customizing}
      onConfig={(c) => patchConfig(w.id, c as Record<string, unknown>)}
    />
  );

  const vaultGroupWidget = vaultGroupId ? spaceWidgets.find((w) => w.id === vaultGroupId && w.type === 'vaults') : undefined;
  const editingWidget = editingWidgetId ? spaceWidgets.find((w) => w.id === editingWidgetId) : undefined;

  return (
    <section className={`home-widgets ${customizing ? 'customizing' : ''}`} aria-label={t('Widgets')} tabIndex={-1}>
      <div className="home-widgets-bar">
        {customizing ? (
          <>
            <button className="btn small" disabled={spaceWidgets.length >= maxWidgets} onClick={addMenu}>
              <Plus size={14} /> {t('Widget')}
            </button>
            <button className="btn small" onClick={() => openWidgetSettings()}>
              <Settings2 size={14} /> {t('Einstellungen')}
            </button>
            <button className="btn small primary" onClick={() => finishCustomizing()}>
              <Check size={14} /> {t('Fertig')}
            </button>
          </>
        ) : (
          <button className="icon-btn widgets-edit" title={t('Widgets anpassen')} aria-label={t('Widgets anpassen')} onClick={() => startCustomizing(effectiveSpaceId)}>
            <Pencil size={15} />
          </button>
        )}
      </div>
      <div className="widget-grid">
        {customizing
          ? visible.map((w, i) => (
              <div
                key={w.id}
                className={`widget widget-${w.type} size-${w.size} ${w.enabled ? '' : 'is-hidden'} ${dragging === w.id ? 'dragging' : ''} ${w.stackWithPrev && i > 0 ? 'is-stacked' : ''} ${w.groupWithPrev && i > 0 ? 'is-grouped' : ''}`}
                data-reorder-id={w.id}
                data-widget={w.type}
              >
                <div className="widget-tools">
                  <button className="icon-btn drag-handle" title={t('Verschieben')} aria-label={t('{name} verschieben', { name: moduleWidgetLabel(w, modules) })} onPointerDown={(e) => start(e, w.id)}>
                    <GripVertical size={15} />
                  </button>
                  <span className="widget-tools-label">{moduleWidgetLabel(w, modules)}</span>
                  <div className="spacer" />
                  <select className="input small" aria-label={t('Breite')} value={w.size} onChange={(e) => patch(w.id, { size: e.target.value as WidgetSize })}>
                    {Object.entries(SIZE_LABELS).map(([v, l]) => (
                      <option key={v} value={v}>
                        {t(l)}
                      </option>
                    ))}
                  </select>
                  {i > 0 && <LinkToggles widget={w} onChange={(p) => patch(w.id, p)} />}
                  <button className="icon-btn" title={w.enabled ? t('Ausblenden') : t('Einblenden')} aria-label={w.enabled ? t('Ausblenden') : t('Einblenden')} onClick={() => patch(w.id, { enabled: !w.enabled })}>
                    {w.enabled ? <Eye size={15} /> : <EyeOff size={15} />}
                  </button>
                  <button
                    className="icon-btn"
                    title={t('Widget einstellen')}
                    aria-label={t('Widget einstellen')}
                    onClick={() => (w.type === 'vaults' ? setVaultGroupId(w.id) : openWidgetSettings(w.id))}
                  >
                    <Settings2 size={15} />
                  </button>
                  <button className="icon-btn" title={t('Entfernen')} aria-label={t('Widget entfernen')} onClick={() => patchSpaceWidgets(effectiveSpaceId, (cur) => cur.filter((x) => x.id !== w.id))}>
                    <Trash2 size={15} />
                  </button>
                </div>
                {body(w)}
              </div>
            ))
          : buildCells(visible, rotation.all).map((cell) => {
              const key = cell.map(slideKey).join('|');
              return cell.length === 1 ? (
                <Slide key={key} slide={cell[0]} span={slideSpan(cell[0])} render={body} />
              ) : (
                <RotatingCell key={key} id={key} slides={cell} interval={rotation.interval} span={cellSpan(cell, rotation.all)} render={body} />
              );
            })}
      </div>
      {vaultGroupWidget && (
        <VaultGroupEditor
          cfg={vaultGroupWidget.config as WidgetConfig<'vaults'>}
          onSave={(c) => patchConfig(vaultGroupWidget.id, c as Record<string, unknown>)}
          onClose={() => setVaultGroupId(null)}
        />
      )}
      {editingWidget && (
        <Modal
          title={moduleWidgetLabel(editingWidget, modules)}
          size="lg"
          onClose={() => setEditingWidgetId(null)}
          footer={
            <button type="button" className="btn primary" onClick={() => setEditingWidgetId(null)}>
              {t('Fertig')}
            </button>
          }
        >
          <div className="modal-body">
            <Suspense fallback={<Skeleton variant="settings" count={3} />}>
              <LazyWidgetConfigForm
                widget={editingWidget}
                onChange={(c) => patchConfig(editingWidget.id, c as Record<string, unknown>)}
              />
            </Suspense>
          </div>
        </Modal>
      )}
      {editingSpace && space && (
        <Suspense fallback={null}>
          <LazySpaceEditDialog space={space} onClose={() => setEditingSpace(false)} />
        </Suspense>
      )}
    </section>
  );
}

/**
 * Position of each rotating cell (key = widget ids), kept outside the component: hiding the widgets
 * (search, edit mode) remounts the cell, and the rotation continues where it was, with the remaining time.
 */
const rotationState = new Map<string, { index: number; since: number }>();

/**
 * Several widgets in one cell, shown one after another. All stay mounted (no reloading) and lie in the
 * same grid cell, so the cell is always as tall as the tallest widget; the change is a cross-fade.
 * Pauses while hovered, focused or hidden; arrow keys switch while the cell is focused or hovered.
 */
function RotatingCell({ id, slides, interval, span, render }: { id: string; slides: WidgetSlide[]; interval: number; span: number; render: (w: Widget) => ReactNode }) {
  const n = slides.length;
  const [pos, setPos] = useState(() => rotationState.get(id) ?? { index: 0, since: Date.now() });
  const [paused, setPaused] = useState(false);
  const hovered = useRef(false);
  const current = pos.index % n;
  const go = (index: number) => {
    const next = { index: ((index % n) + n) % n, since: Date.now() };
    rotationState.set(id, next);
    setPos(next);
  };
  const goRef = useRef(go);
  goRef.current = go;
  useEffect(() => {
    if (paused) return;
    const ms = interval * 1000;
    // Remaining time of the current widget (also after a remount), then the regular interval.
    const wait = Math.max(0, Math.min(ms, ms - (Date.now() - pos.since)));
    const t = setTimeout(() => {
      if (document.visibilityState === 'visible') goRef.current(current + 1);
      else setPos((p) => ({ ...p, since: Date.now() }));
    }, wait);
    return () => clearTimeout(t);
  }, [paused, interval, current, pos.since]);
  // A pause (hover, focus) keeps the position and the remaining time of the current widget.
  const pausedAt = useRef<number | null>(null);
  const pause = (on: boolean) => {
    if (on && pausedAt.current === null) pausedAt.current = Date.now();
    if (!on && pausedAt.current !== null) {
      const shift = Date.now() - pausedAt.current;
      pausedAt.current = null;
      setPos((p) => {
        const next = { ...p, since: p.since + shift };
        rotationState.set(id, next);
        return next;
      });
    }
    setPaused(on);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!hovered.current || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      const el = document.activeElement as HTMLElement | null;
      if (el?.closest('input, textarea, select, [contenteditable=true], .widget-rotating')) return;
      if (document.querySelector('.modal-backdrop, .context-menu, .spotlight-backdrop')) return;
      e.preventDefault();
      goRef.current(current + (e.key === 'ArrowRight' ? 1 : -1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [current]);
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.target !== e.currentTarget && (e.target as HTMLElement).closest('input, textarea, select')) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      go(current + (e.key === 'ArrowRight' ? 1 : -1));
    }
  };
  const active = slides[current];
  // With groups, every slide brings its own cards; the cell itself is only a frame.
  const framed = slides.some((x) => x.length > 1);
  const first = active[0];
  return (
    <div
      className={`widget widget-rotating spanned ${active.length === 1 ? `widget-${first.type}` : 'shows-group'} ${framed ? 'has-groups' : ''}`}
      style={{ ['--span' as string]: span }}
      data-widget="rotation"
      data-active={slideKey(active)}
      tabIndex={0}
      aria-roledescription={t('Rotation')}
      aria-label={t('{name} – mit den Pfeiltasten wechseln', { name: slideLabel(active) })}
      onKeyDown={onKeyDown}
      onPointerEnter={() => {
        hovered.current = true;
        pause(true);
      }}
      onPointerLeave={(e) => {
        hovered.current = false;
        if (!e.currentTarget.contains(document.activeElement)) pause(false);
      }}
      onFocus={() => pause(true)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && !hovered.current && pause(false)}
    >
      <div className="rotation-stage">
        {slides.map((x, i) => (
          <div key={slideKey(x)} className={`rotation-pane ${x.length === 1 ? `widget-${x[0].type}` : 'pane-group'} ${i === current ? 'active' : ''}`} aria-hidden={i !== current} inert={i !== current ? true : undefined} data-widget={x.length === 1 ? x[0].type : 'group'}>
            {framed ? <Slide slide={x} span={12} render={render} nested /> : render(x[0])}
          </div>
        ))}
      </div>
      <div className="rotation-dots" role="tablist" aria-label={t('Widgets wechseln')}>
        {slides.map((x, i) => (
          <button key={slideKey(x)} role="tab" tabIndex={-1} className={`rotation-dot ${i === current ? 'active' : ''}`} aria-selected={i === current} aria-label={slideLabel(x)} title={slideLabel(x)} onClick={() => go(i)} />
        ))}
      </div>
    </div>
  );
}

const slideKey = (slide: WidgetSlide) => slide.map((w) => w.id).join(',');
const slideLabel = (slide: WidgetSlide) => slide.map((w) => t(WIDGET_LABELS[w.type])).join(' + ');

/**
 * One slide outside the edit mode: a single widget card, or a group whose cards stand side by side and
 * share the slide's columns in proportion to their widths. Inside a rotation (`nested`) the slide fills the pane.
 */
function Slide({ slide, span, render, nested = false }: { slide: WidgetSlide; span: number; render: (w: Widget) => ReactNode; nested?: boolean }) {
  const card = (w: Widget, style?: React.CSSProperties) => (
    <div key={w.id} className={`widget widget-${w.type} size-${w.size}`} style={style} data-reorder-id={w.id} data-widget={w.type}>
      {render(w)}
    </div>
  );
  if (slide.length === 1 && !nested) return card(slide[0]);
  if (slide.length === 1) return card(slide[0], { height: '100%' });
  return (
    <div
      className={`widget-group ${nested ? 'nested' : 'spanned'}`}
      style={{ ['--span' as string]: span, gridTemplateColumns: slide.map((w) => `minmax(0, ${SIZE_SPAN[w.size]}fr)`).join(' ') }}
      data-widget="group"
      data-group={slideKey(slide)}
    >
      {slide.map((w) => card(w))}
    </div>
  );
}

/**
 * Edit tools that link a widget to the one before it: rotate with it (same cell, one after another) or group
 * with it (side by side, as one element). Only one of both at a time.
 */
export function LinkToggles({ widget: w, onChange }: { widget: Widget; onChange: (p: Partial<Widget>) => void }) {
  return (
    <>
      <button
        className={`icon-btn ${w.groupWithPrev ? 'active' : ''}`}
        title={t('Mit vorherigem Widget gruppieren')}
        aria-label={t('Mit vorherigem Widget gruppieren')}
        aria-pressed={w.groupWithPrev}
        onClick={() => onChange({ groupWithPrev: !w.groupWithPrev, stackWithPrev: false })}
      >
        <Columns2 size={15} />
      </button>
      <button
        className={`icon-btn ${w.stackWithPrev ? 'active' : ''}`}
        title={t('Mit vorherigem Widget rotieren')}
        aria-label={t('Mit vorherigem Widget rotieren')}
        aria-pressed={w.stackWithPrev}
        onClick={() => onChange({ stackWithPrev: !w.stackWithPrev, groupWithPrev: false })}
      >
        <Layers size={15} />
      </button>
    </>
  );
}

export function WidgetBody({ widget, customizing = false, onConfig }: { widget: Widget; customizing?: boolean; onConfig?: (c: Record<string, unknown>) => void }) {
  switch (widget.type) {
    case 'greeting':
      return <GreetingWidget id={widget.id} cfg={widget.config as WidgetConfig<'greeting'>} customizing={customizing} />;
    case 'spacer':
      return <SpacerWidget cfg={widget.config as WidgetConfig<'spacer'>} customizing={customizing} onConfig={onConfig} />;
    case 'clock':
      return <ClockWidget cfg={widget.config as WidgetConfig<'clock'>} />;
    case 'weather':
      return <WeatherWidget id={widget.id} cfg={widget.config as WidgetConfig<'weather'>} />;
    case 'text':
      return <TextWidget cfg={widget.config as WidgetConfig<'text'>} />;
    case 'recent':
      return <RecentWidget cfg={widget.config as WidgetConfig<'recent'>} />;
    case 'continue':
      return <ContinueWidget cfg={widget.config as WidgetConfig<'continue'>} />;
    case 'custom':
      return <CustomWidget id={widget.id} cfg={widget.config as WidgetConfig<'custom'>} />;
    case 'note':
      return <NoteWidget id={widget.id} cfg={widget.config as WidgetConfig<'note'>} />;
    case 'review':
      return (
        <Suspense fallback={null}>
          <LazyReviewWidget cfg={widget.config as WidgetConfig<'review'>} />
        </Suspense>
      );
    case 'aiApp':
      return (
        <Suspense fallback={null}>
          <LazyAiAppWidget cfg={widget.config as WidgetConfig<'aiApp'>} />
        </Suspense>
      );
    case 'module':
      return <ModuleWidget cfg={widget.config as WidgetConfig<'module'>} />;
    case 'course':
      return <CourseWidget cfg={widget.config as WidgetConfig<'course'>} size={widget.size} />;
    case 'vaults':
      return <VaultsWidget id={widget.id} cfg={widget.config as WidgetConfig<'vaults'>} customizing={customizing} onConfig={onConfig} />;
    case 'aiQuick':
      return <AiQuickWidget cfg={widget.config as WidgetConfig<'aiQuick'>} />;
    case 'bookmarks':
      return <BookmarksWidget cfg={widget.config as WidgetConfig<'bookmarks'>} />;
  }
}

function usePlaceholderContext(date: Date) {
  const user = useApp((s) => s.user);
  return {
    displayName: user?.displayName ?? '',
    username: user?.username ?? '',
    date,
  };
}

const PHASE_ICONS = {
  morning: Sunrise,
  day: Sun,
  evening: Sunset,
  night: Moon,
} as const;

/** Icons of special days (customDays[].icon and the built-in days). */
export const DAY_ICONS: Record<string, typeof Sun> = {
  cake: Cake,
  gift: Gift,
  tree: TreePine,
  egg: Egg,
  ghost: Ghost,
  party: PartyPopper,
  heart: Heart,
  star: Star,
  sun: Sun,
  flower: Flower2,
};

/** Icon of a special day: one of DAY_ICONS or any icon of the picker. */
export function DayIcon({ id, size = 16, className }: { id: string; size?: number; className?: string }) {
  const Builtin = DAY_ICONS[id];
  return Builtin ? <Builtin size={size} className={className} aria-hidden="true" /> : <VaultIcon id={id} size={size} className={className} />;
}

/**
 * Animated swap of the greeting icon: the old icon turns away while the new one turns in
 * (new time of day or special day).
 */
function SwapIcon({ iconKey, Icon }: { iconKey: string; Icon: typeof Sun }) {
  const [prev, setPrev] = useState<{ key: string; Icon: typeof Sun } | null>(null);
  const last = useRef({ key: iconKey, Icon });
  useEffect(() => {
    if (last.current.key === iconKey) return;
    setPrev(last.current);
    last.current = { key: iconKey, Icon };
    const t = setTimeout(() => setPrev(null), motionMs(450));
    return () => clearTimeout(t);
  }, [iconKey, Icon]);
  const Old = prev?.Icon;
  return (
    <span className="greeting-icon-wrap" aria-hidden="true">
      {Old && <Old key={`old-${prev.key}`} className="greeting-icon is-leaving" />}
      <Icon key={iconKey} className={`greeting-icon ${prev ? 'is-entering' : ''}`} data-phase={iconKey} />
    </span>
  );
}

/** Greeting in the style of a new Claude chat: centred, large, with an icon for the time of day and a small info line. */
export function GreetingWidget({ id, cfg, customizing }: { id: string; cfg: WidgetConfig<'greeting'>; customizing: boolean }) {
  const now = useNow(60_000);
  const ctx = usePlaceholderContext(now);
  const picked = pickGreeting(now, cfg);
  const iconKey = picked.special ? `day-${picked.special.icon}` : picked.phase;
  const picker = useIconComponent(picked.special && !DAY_ICONS[picked.special.icon] ? picked.special.icon : null);
  const Icon = picked.special ? (DAY_ICONS[picked.special.icon] ?? picker ?? PartyPopper) : PHASE_ICONS[picked.phase];
  const weatherOn = cfg.showWeather && cfg.lat !== null && cfg.lon !== null;
  const { data } = useWeather(weatherOn ? cfg.lat : null, cfg.lon, cfg.unit);
  const text = fillPlaceholders(picked.text, ctx);
  const heading = useRef<HTMLHeadingElement>(null);
  useFitText(heading, text);
  const parts: ReactNode[] = [];
  if (cfg.showTime)
    parts.push(
      <span key="t" className="greeting-time">
        {formatDate(now, 'HH:mm')}
      </span>,
    );
  if (cfg.showDate) parts.push(<span key="d">{formatDate(now, t(cfg.dateFormat || 'dddd, D. MMMM'))}</span>);
  if (weatherOn && data)
    parts.push(
      <span key="w" className="greeting-weather" title={cfg.place}>
        <WeatherIcon code={data.current.code} isDay={data.current.isDay} size={14} /> {Math.round(data.current.temperature)}° {weatherInfo(data.current.code).label}
      </span>,
    );
  return (
    <div className={`greeting-body ${picked.special ? `is-special special-${picked.special.id}` : ''}`}>
      {/* One line with its icon, the font a little smaller where the room is short (2.13.1). */}
      <h2 ref={heading} className="greeting-text">
        {cfg.icon && <SwapIcon iconKey={iconKey} Icon={Icon} />}
        <span key={text} className="greeting-line">
          {text}
        </span>
      </h2>
      {parts.length > 0 && (
        <div className="greeting-info">
          {parts.flatMap((p, i) =>
            i
              ? [
                  <span key={`s${i}`} className="greeting-sep" aria-hidden="true">
                    ·
                  </span>,
                  p,
                ]
              : [p],
          )}
        </div>
      )}
      {customizing && cfg.showWeather && !weatherOn && (
        <button className="link-btn small" onClick={() => openWidgetSettings(id)}>
          {t('Ort für das Wetter auswählen')}
        </button>
      )}
    </div>
  );
}

function SpacerWidget({ cfg, customizing, onConfig }: { cfg: WidgetConfig<'spacer'>; customizing: boolean; onConfig?: (c: Record<string, unknown>) => void }) {
  if (!customizing) return <div className="spacer-body" style={{ height: cfg.height }} />;
  return (
    <div className="spacer-body editing" style={{ minHeight: cfg.height }}>
      <label className="faint small row" style={{ gap: 6 }}>
        {t('Höhe')}
        <input
          className="input small number-input"
          type="number"
          min={4}
          max={400}
          aria-label={t('Höhe des Abstands')}
          defaultValue={cfg.height}
          onBlur={(e) => {
            const v = Math.min(400, Math.max(4, Math.round(Number(e.target.value)) || 32));
            e.target.value = String(v);
            if (v !== cfg.height) onConfig?.({ height: v });
          }}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        />
        {t('px')}
      </label>
    </div>
  );
}

function ClockWidget({ cfg }: { cfg: WidgetConfig<'clock'> }) {
  const now = useNow(cfg.seconds ? 1000 : 60_000);
  return (
    <div className="clock-body">
      {cfg.showTime && <div className="widget-time">{formatDate(now, cfg.seconds ? 'HH:mm:ss' : 'HH:mm')}</div>}
      {cfg.showDate && <div className="widget-date">{formatDate(now, t(cfg.dateFormat || 'dddd, D. MMMM YYYY'))}</div>}
    </div>
  );
}

const WEATHER_ICONS: Record<WeatherKind, typeof Sun> = {
  clear: Sun,
  partly: CloudSun,
  cloudy: Cloud,
  fog: CloudFog,
  drizzle: CloudDrizzle,
  rain: CloudRain,
  snow: CloudSnow,
  showers: CloudRain,
  thunder: CloudLightning,
};

function WeatherIcon({ code, isDay = true, size }: { code: number; isDay?: boolean; size: number }) {
  const { kind } = weatherInfo(code);
  const Icon = kind === 'clear' && !isDay ? Moon : WEATHER_ICONS[kind];
  return <Icon size={size} aria-hidden="true" />;
}

/**
 * Data loaded for widgets, kept per key while the app is open: a widget that mounts again (e.g. after
 * closing the search) shows the last data at once instead of "Lade …" and only reloads when it is stale.
 */
const widgetCache = new Map<string, { data: unknown; at: number }>();
// Another account in this tab: its recently edited notes, weather place … are not shown to the next one, not even
// until the reload (Gegenprüfung B, BV-01).
let cacheUser = useApp.getState().user?.id ?? null;
// `?.`: unit tests mock the store with `getState` only.
useApp.subscribe?.((s) => {
  const id = s.user?.id ?? null;
  if (id !== cacheUser) widgetCache.clear();
  cacheUser = id;
});

export function useCachedLoad<T>(key: string | null, load: () => Promise<T>, maxAgeMs: number, refreshMs?: number) {
  const [state, setState] = useState<{ key: string | null; data: T | null; error: string | null }>(() => ({ key, data: key ? ((widgetCache.get(key)?.data as T) ?? null) : null, error: null }));
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    const hit = widgetCache.get(key);
    setState((s) => (s.key === key ? s : { key, data: (hit?.data as T) ?? null, error: null }));
    const run = () =>
      loadRef
        .current()
        .then((data) => {
          widgetCache.set(key, { data, at: Date.now() });
          if (!cancelled) setState({ key, data, error: null });
        })
        .catch((e: Error) => !cancelled && setState((s) => ({ ...s, key, error: e.message || t('Nicht verfügbar') })));
    if (!hit || Date.now() - hit.at >= maxAgeMs) void run();
    const timer = refreshMs ? setInterval(run, refreshMs) : undefined;
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [key, maxAgeMs, refreshMs]);
  return state.key === key ? state : { key, data: null, error: null };
}

/** Weather for a place, reloaded every 15 minutes; `lat === null` = nothing to load. */
export function useWeather(lat: number | null, lon: number | null, unit: 'c' | 'f') {
  const enabled = useApp((s) => s.info?.weatherEnabled ?? true);
  const key = lat === null || lon === null || !enabled ? null : `weather:${lat},${lon},${unit}`;
  const { data, error } = useCachedLoad<WeatherDTO>(key, () => api.weather(lat!, lon!, unit), 15 * 60_000, 15 * 60_000);
  return { data, error, enabled };
}

function WeatherWidget({ id, cfg }: { id: string; cfg: WidgetConfig<'weather'> }) {
  const { lat, lon, unit } = cfg;
  const { data, error, enabled } = useWeather(lat, lon, unit);

  if (!enabled) return <WidgetNotice>{t('Das Wetter-Widget ist auf diesem Server deaktiviert.')}</WidgetNotice>;
  if (lat === null || lon === null)
    return (
      <WidgetNotice>
        <button className="link-btn" onClick={() => openWidgetSettings(id)}>
          {t('Ort für das Wetter auswählen')}
        </button>
      </WidgetNotice>
    );
  if (error && !data) return <WidgetNotice>{error}</WidgetNotice>;
  if (!data) return <Skeleton variant="rows" count={1} height={WEATHER_ROW} className="widget-skel" label={t('Wetter wird geladen …')} />;
  const deg = (n: number) => `${Math.round(n)}°${unit === 'f' ? 'F' : 'C'}`;
  const info = weatherInfo(data.current.code);
  return (
    <div className="weather-body">
      <div className="weather-now">
        <WeatherIcon code={data.current.code} isDay={data.current.isDay} size={34} />
        <div>
          <div className="weather-temp">{deg(data.current.temperature)}</div>
          <div className="faint small">
            {info.label} · {cfg.place}
          </div>
        </div>
      </div>
      {cfg.forecast && (
        <div className="weather-days">
          {data.daily.map((d, i) => (
            <div key={d.date} className="weather-day" title={weatherInfo(d.code).label}>
              <span className="faint small">{i === 0 ? t('Heute') : formatDate(new Date(`${d.date}T12:00:00`), 'ddd')}</span>
              <WeatherIcon code={d.code} size={18} />
              <span className="small">
                {Math.round(d.max)}° <span className="faint">{Math.round(d.min)}°</span>
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Links in the text and note widgets (W1-09): an address outside the app opens in a new tab like in the reading view
 * (`openExternal`: only web and mail, `noopener`), never in place of the app; `#` (an internal link) runs `internal`.
 */
function widgetLinkClick(e: ReactMouseEvent, internal?: () => void) {
  const a = (e.target as HTMLElement).closest('a');
  const href = a?.getAttribute('href');
  if (!a || href == null) return;
  if (href === '#') {
    e.preventDefault();
    internal?.();
  } else if (!href.startsWith('#')) {
    e.preventDefault();
    openExternal(href);
  }
}

function TextWidget({ cfg }: { cfg: WidgetConfig<'text'> }) {
  const now = useNow(60_000);
  const ctx = usePlaceholderContext(now);
  const filled = fillPlaceholders(cfg.text, ctx);
  // Rendered again only when the text changes (the clock ticks every minute).
  const html = useMemo(() => renderMarkdown(filled), [filled]);
  if (!cfg.title && !cfg.text) return <WidgetNotice>{t('Leerer Text – in den Einstellungen bearbeiten.')}</WidgetNotice>;
  return (
    <div className="text-body">
      {cfg.title && <h3 className="widget-title">{fillPlaceholders(cfg.title, ctx)}</h3>}
      <div className="markdown-body" onClick={(e) => widgetLinkClick(e)} dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  );
}

function useRecent(count: number, mode: 'opened' | 'edited') {
  // Shown from the cache at once, refreshed in the background on every mount.
  return useCachedLoad<RecentFileDTO[]>(`recent:${mode}:${count}`, () => api.recentFiles(count, mode).catch(() => []), 0);
}

/** Heights of the placeholders (2.25.1, B): a row of "Zuletzt bearbeitet", the "Weitermachen" button, the weather. */
const RECENT_ROW = 27;
const CONTINUE_ROW = 55;
const WEATHER_ROW = 52;

/** A note of a course opens as its lesson (2.30, B). */
const openRecent = (f: RecentFileDTO) => navigate(f.vaultCourse ? { name: 'course', vaultId: f.vaultId, path: f.path } : { name: 'vault', vaultId: f.vaultId, path: f.path });

function RecentWidget({ cfg }: { cfg: WidgetConfig<'recent'> }) {
  const { data: files } = useRecent(cfg.count, cfg.mode);
  const edited = cfg.mode === 'edited';
  return (
    <div className="recent-body">
      <h3 className="widget-title">{edited ? t('Zuletzt bearbeitet') : t('Zuletzt geöffnet')}</h3>
      {files === null ? (
        // 2.25.1 (B): as many rows as the widget will show, so the home page below does not jump.
        <Skeleton variant="rows" count={cfg.count} height={RECENT_ROW} className="widget-skel recent-skel" />
      ) : files.length === 0 ? (
        <div className="faint small">{edited ? t('Noch keine Notizen bearbeitet.') : t('Noch keine Notizen geöffnet.')}</div>
      ) : (
        <ul className="recent-list">
          {files.map((f) => (
            <li key={`${f.vaultId}:${f.path}`}>
              <button className="recent-item" onClick={() => openRecent(f)}>
                <FileText size={14} className="faint" />
                <span className="recent-name">{noteTitle(f.path)}</span>
                <span className="recent-meta faint small">
                  <VaultIcon id={f.vaultIcon as never} size={12} /> {f.vaultName}
                  {f.vaultCourse && <CourseBadge />} · {relativeTime((edited ? f.editedAt : null) ?? f.openedAt)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** "Continue where you left off": the last edited (or opened) note with a big button. */
function ContinueWidget({ cfg }: { cfg: WidgetConfig<'continue'> }) {
  const { data } = useRecent(1, cfg.mode);
  const f = data?.[0];
  return (
    <div className="continue-body">
      <h3 className="widget-title">{t('Mache weiter, wo du aufgehört hast')}</h3>
      {data === null ? (
        <Skeleton variant="rows" count={1} height={CONTINUE_ROW} className="widget-skel continue-skel" />
      ) : !f ? (
        <div className="faint small">{cfg.mode === 'edited' ? t('Noch keine Notizen bearbeitet.') : t('Noch keine Notizen geöffnet.')}</div>
      ) : (
        <button className="continue-item" onClick={() => openRecent(f)}>
          <FileText size={22} className="continue-icon" />
          <span className="continue-text">
            <span className="continue-name">{noteTitle(f.path)}</span>
            <span className="faint small">
              <VaultIcon id={f.vaultIcon as never} size={12} /> {f.vaultName}
              {f.vaultCourse && <CourseBadge />}
              {f.path.includes('/') ? ` · ${f.path.slice(0, f.path.lastIndexOf('/'))}` : ''} · {relativeTime((cfg.mode === 'edited' ? f.editedAt : null) ?? f.openedAt)}
            </span>
          </span>
          <span className="btn small primary continue-open">
            {t('Öffnen')} <ArrowRight size={14} />
          </span>
        </button>
      )}
    </div>
  );
}

type NoteWidgetState = { html: string } | { error: string; locked?: boolean };

function NoteWidget({ id, cfg }: { id: string; cfg: WidgetConfig<'note'> }) {
  const { vaultId, path } = cfg;
  // Cached like the other widgets: back on the start page the note stands there at once (no jump of the page below)
  // and is read again in the background.
  const { data: state } = useCachedLoad<NoteWidgetState>(
    vaultId && path ? `note:${vaultId}:${path}` : null,
    () =>
      api.readText(vaultId!, path!).then(
        (content): NoteWidgetState => ({ html: renderMarkdown(content, { path: path!, linkHref: () => '#' }) }),
        (e): NoteWidgetState => {
          if (e instanceof ApiError && e.status === 423) return { error: t('Gesperrt – im Vault entsperren'), locked: true };
          if (e instanceof ApiError && e.status === 404) return { error: t('Notiz nicht gefunden') };
          return { error: (e as Error).message };
        },
      ),
    0,
  );
  if (!vaultId || !path)
    return (
      <WidgetNotice>
        <button className="link-btn" onClick={() => openWidgetSettings(id)}>
          {t('Notiz auswählen')}
        </button>
      </WidgetNotice>
    );
  const open = () => navigate({ name: 'vault', vaultId, path });
  return (
    <div className="note-body">
      <button className="widget-title link-title" onClick={open} title={t('Im Vault öffnen')}>
        <FileText size={14} /> {noteTitle(path)}
      </button>
      {state === null ? (
        <div className="faint small">{t('Lädt …')}</div>
      ) : 'error' in state ? (
        <div className="faint small row" style={{ gap: 6 }}>
          {state.locked && <Lock size={14} />} {state.error}
        </div>
      ) : (
        <div
          className="markdown-body widget-note-body"
          style={{ maxHeight: cfg.maxHeight }}
          // Internal links have no target outside the vault: a click opens the note instead; web links a new tab.
          onClick={(e) => widgetLinkClick(e, open)}
          dangerouslySetInnerHTML={{ __html: state.html }}
        />
      )}
    </div>
  );
}

function WidgetNotice({ children }: { children: ReactNode }) {
  return <div className="widget-notice faint">{children}</div>;
}

/** 2.37: Start widget provided by an installed module, rendered inside the sandboxed ModuleFrame. */
export function ModuleWidget({ cfg }: { cfg: WidgetConfig<'module'> }) {
  const modules = useModuleList();
  useEffect(() => {
    void refreshModules({ ifOlder: true });
  }, []);
  if (isRemoteMode()) return <WidgetNotice>{t('Modul-Widgets sind vorerst nur im Browser verfügbar')}</WidgetNotice>;
  if (!cfg.moduleId || !cfg.widgetId) return <WidgetNotice>{t('Modul nicht mehr verfügbar')}</WidgetNotice>;
  if (modules === null) return <div className="faint small">{t('Lädt …')}</div>;
  const found = findModuleWidget(modules, cfg.moduleId, cfg.widgetId);
  if (!found) return <WidgetNotice>{t('Modul nicht mehr verfügbar')}</WidgetNotice>;
  const lang = getLanguage();
  const moduleName = found.module.i18n?.[lang]?.name ?? found.module.name;
  const widgetTitle = found.widget.i18n?.[lang]?.title ?? found.widget.title;
  const Icon = moduleIcon(found.module.icon);
  const height = clampModuleWidgetHeight(cfg.height, found.widget);
  return (
    <div className="module-widget">
      <button
        type="button"
        className="widget-title link-title"
        onClick={() => navigate({ name: 'module', id: found.module.id, path: null })}
        title={t('Modul öffnen')}
      >
        <Icon size={14} /> {widgetTitle} <span className="faint small">· {moduleName}</span>
      </button>
      <ModuleFrame
        key={`${found.module.id}:${found.widget.entry}`}
        info={found.module}
        path=""
        entryOverride={found.widget.entry}
        mode="widget"
        className="module-widget-frame"
        style={{ height }}
        title={widgetTitle}
      />
    </div>
  );
}
