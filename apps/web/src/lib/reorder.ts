import { useCallback, useRef } from 'react';

/**
 * Shared reordering by pointer (2.24, variant A of the preview "Tabs verschieben"): the dragged item lifts as a ghost
 * with a shadow and follows the pointer (a row only sideways), its slot stays as a gap with an accent border and moves
 * along, the other items slide aside in 0.2 s. On drop the ghost glides into the gap, the list is reordered and the
 * moved items play a FLIP animation (measured rects), the dropped item lights up briefly. Used by the workspace tabs, the
 * vault cards on the start page and "Meine Apps"; rows (one line, items of any width) and grids (wrapping, equal cells)
 * both work. Since 2.25.1 also columns (`y`: one item per line, any height – groups of the start page, AI folders,
 * presets, the queue, groups in Administration); `handle` limits where a press starts a drag.
 *
 * Touch needs a 250 ms hold first (a quick swipe scrolls), the bar or page scrolls along at its edges, Escape cancels,
 * and with reduced motion nothing animates (the gap and the order still follow at once). Items are the container's
 * direct children with `data-reorder-key`; everything is done on the DOM (data attributes and inline transforms), so a
 * render of the list during a drag does not disturb it.
 *
 * The pure helpers below hold the index and shift computations (tested in apps/web/test/reorder-2240.test.ts).
 */

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}
export type ReorderAxis = 'x' | 'y' | 'grid';

/** The positions item `i` may take: the run of neighbours with the same group (pinned tabs stay in front). */
export function reorderRange(groups: readonly unknown[], i: number): [number, number] {
  if (!groups.length) return [0, 0];
  let lo = i;
  let hi = i;
  while (lo > 0 && groups[lo - 1] === groups[i]) lo--;
  while (hi < groups.length - 1 && groups[hi + 1] === groups[i]) hi++;
  return [lo, hi];
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/**
 * Row: where the dragged item lands, from the horizontal centre of its ghost – the first index of the range plus the
 * number of other items in the range whose middle lies left of it.
 */
export function rowTarget(boxes: readonly Box[], from: number, center: number, range: [number, number]): number {
  let n = range[0];
  for (let j = range[0]; j <= range[1]; j++) if (j !== from && boxes[j] && boxes[j].left + boxes[j].width / 2 < center) n++;
  return clamp(n, range[0], range[1]);
}

/**
 * Column (2.25.1): items of any height. An item above stays above while the top of the ghost is below its middle, an
 * item below moves above once the bottom of the ghost passes its middle – so a tall item (a group with many vaults)
 * swaps with a short neighbour as soon as it overlaps half of it, not only when its own middle got there.
 */
export function columnTarget(boxes: readonly Box[], from: number, top: number, range: [number, number]): number {
  const b = boxes[from];
  if (!b) return from;
  const bottom = top + b.height;
  let n = range[0];
  for (let j = range[0]; j <= range[1]; j++) {
    if (j === from || !boxes[j]) continue;
    const mid = boxes[j].top + boxes[j].height / 2;
    if (j < from ? mid < top : mid < bottom) n++;
  }
  return clamp(n, range[0], range[1]);
}

/** Grid: the slot (within the range) whose centre is nearest to the centre of the ghost. */
export function gridTarget(boxes: readonly Box[], from: number, cx: number, cy: number, range: [number, number]): number {
  let best = from;
  let dist = Infinity;
  for (let j = range[0]; j <= range[1]; j++) {
    const b = boxes[j];
    if (!b) continue;
    const d = Math.hypot(b.left + b.width / 2 - cx, b.top + b.height / 2 - cy);
    if (d < dist) {
      dist = d;
      best = j;
    }
  }
  return best;
}

/**
 * The offsets of every item while `from` is shown at `to` (index `from` is the gap). Row: the items in between move by
 * the width of the dragged item plus the gap between items, the gap by theirs. Grid: each item in between takes its
 * neighbour's slot, the gap takes the slot `to`.
 */
export function reorderShifts(boxes: readonly Box[], from: number, to: number, axis: ReorderAxis): { x: number; y: number }[] {
  const out = boxes.map(() => ({ x: 0, y: 0 }));
  if (from === to || !boxes[from] || !boxes[to]) return out;
  const dir = to > from ? 1 : -1;
  if (axis === 'x') {
    const gapAt = (j: number) => (boxes[j + 1] ? Math.max(0, boxes[j + 1].left - (boxes[j].left + boxes[j].width)) : 0);
    const space = gapAt(Math.min(from, boxes.length - 2));
    const advance = boxes[from].width + space;
    let gap = 0;
    for (let j = from + dir; dir > 0 ? j <= to : j >= to; j += dir) {
      out[j] = { x: -dir * advance, y: 0 };
      gap += dir * (boxes[j].width + space);
    }
    out[from] = { x: gap, y: 0 };
    return out;
  }
  if (axis === 'y') {
    const gapAt = (j: number) => (boxes[j + 1] ? Math.max(0, boxes[j + 1].top - (boxes[j].top + boxes[j].height)) : 0);
    const space = gapAt(Math.min(from, boxes.length - 2));
    const advance = boxes[from].height + space;
    let gap = 0;
    for (let j = from + dir; dir > 0 ? j <= to : j >= to; j += dir) {
      out[j] = { x: 0, y: -dir * advance };
      gap += dir * (boxes[j].height + space);
    }
    out[from] = { x: 0, y: gap };
    return out;
  }
  for (let j = from + dir; dir > 0 ? j <= to : j >= to; j += dir) {
    const into = boxes[j - dir];
    out[j] = { x: into.left - boxes[j].left, y: into.top - boxes[j].top };
  }
  out[from] = { x: boxes[to].left - boxes[from].left, y: boxes[to].top - boxes[from].top };
  return out;
}

/** The list with the item at `from` moved to `to`. */
export function moveIndex<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  const [item] = next.splice(from, 1);
  if (item !== undefined) next.splice(clamp(to, 0, next.length), 0, item);
  return next;
}

/** Pixels per frame to scroll when the pointer is within `zone` of an edge (negative: towards the start). */
export function edgeSpeed(pos: number, start: number, end: number, zone = 40, max = 14): number {
  if (end - start < zone * 3) zone = Math.max(8, (end - start) / 3);
  if (pos < start + zone) return -Math.ceil(max * Math.min(1, (start + zone - pos) / zone));
  if (pos > end - zone) return Math.ceil(max * Math.min(1, (pos - (end - zone)) / zone));
  return 0;
}

/* ------------------------------------------------------------------------------------------------------------------ */

const SLIDE = 'transform .2s cubic-bezier(.2, .8, .2, 1)';
const SETTLE_MS = 190;
const TOUCH_HOLD_MS = 250;

export const reducedMotion = () =>
  (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches) || document.documentElement.classList.contains('reduce-motion');

const itemsOf = (root: HTMLElement, deep = false) => [...root.querySelectorAll<HTMLElement>(deep ? '[data-reorder-key]' : ':scope > [data-reorder-key]')];
const keyOf = (el: HTMLElement) => el.getAttribute('data-reorder-key') ?? '';
const boxOf = (el: HTMLElement): Box => {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height };
};

/**
 * FLIP for a change of order: remembers where the items under `root` are now, runs `change` and – as soon as their
 * order in the DOM differs (the next render) – lets them slide from there to their new places. `dropped` lights up.
 * Without a change of order within a moment the items glide back from wherever they were.
 */
export function flipReorder(root: HTMLElement, change: () => void, opts: { deep?: boolean; dropped?: string; captured?: Map<string, Box> } = {}) {
  const deep = !!opts.deep;
  const before = itemsOf(root, deep);
  const keys = before.map(keyOf).join('\n');
  const rects = opts.captured ?? new Map(before.map((el) => [keyOf(el), boxOf(el)]));
  let done = false;
  const play = () => {
    if (done) return;
    done = true;
    observer.disconnect();
    clearTimeout(timer);
    const els = itemsOf(root, deep);
    const animate = !reducedMotion();
    for (const el of els) {
      el.style.transition = 'none';
      el.style.transform = '';
      if (el.getAttribute('data-reorder') === 'placeholder') el.removeAttribute('data-reorder');
    }
    root.removeAttribute('data-reordering');
    const moved: HTMLElement[] = [];
    if (animate) {
      // All reads first, then the writes (AV-03: reading a rect after each written transform recalculated the styles
      // every time – 0.8–1.4 s for a drop in a file tree with 2 000 rows). Rows off screen before and after don't slide.
      const nows = els.map((el) => el.getBoundingClientRect());
      const vh = innerHeight;
      const off = (top: number, height: number) => top + height < 0 || top > vh;
      els.forEach((el, i) => {
        const was = rects.get(keyOf(el));
        if (!was) return;
        const now = nows[i];
        const dx = was.left - now.left;
        const dy = was.top - now.top;
        if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
        if (off(was.top, was.height) && off(now.top, now.height)) return;
        el.style.transform = `translate(${dx}px, ${dy}px)`;
        moved.push(el);
      });
    }
    void root.offsetWidth;
    const slides = new Set(moved);
    for (const el of els) {
      el.style.transition = slides.has(el) ? SLIDE : '';
      el.style.transform = '';
    }
    if (moved.length) setTimeout(() => moved.forEach((el) => el.style.transition === SLIDE && (el.style.transition = '')), 230);
    const hit = opts.dropped ? els.find((el) => keyOf(el) === opts.dropped) : null;
    if (hit && animate) {
      hit.setAttribute('data-reorder', 'dropped');
      setTimeout(() => hit.getAttribute('data-reorder') === 'dropped' && hit.removeAttribute('data-reorder'), 800);
    }
  };
  const observer = new MutationObserver(() => {
    if (itemsOf(root, deep).map(keyOf).join('\n') !== keys) play();
  });
  observer.observe(root, { childList: true, subtree: true });
  const timer = setTimeout(play, 600);
  change();
}

export interface ReorderOutside<T> {
  /** The target outside the list under the pointer (another section, a category chip), or null. */
  find(x: number, y: number, from: number): T | null;
  /** Marks the target (null: none). */
  mark(target: T | null): void;
  drop(from: number, target: T): void;
}

export interface ReorderOptions<T = unknown> {
  axis: ReorderAxis;
  /** Off: nothing can be dragged. */
  enabled?: boolean;
  /** False: the order within the list is fixed (only a drop outside, e.g. another sort order). */
  sortable?: boolean;
  /** Elements that never start a drag (default: buttons, fields, links). */
  ignore?: string;
  /** Only a press inside this part of an item starts a drag (e.g. the head of a group); default: the whole item. */
  handle?: string;
  /** Items only move within the run of neighbours with the same group (e.g. pinned in front). */
  group?: (i: number) => unknown;
  onReorder(from: number, to: number): void;
  outside?: ReorderOutside<T>;
}

interface Gesture {
  el: HTMLElement;
  from: number;
  pointer: number;
  x0: number;
  y0: number;
  touch: boolean;
  armed: boolean;
  started: boolean;
  timer?: ReturnType<typeof setTimeout>;
  // Set when the drag starts.
  items?: HTMLElement[];
  boxes?: Box[];
  range?: [number, number];
  ghost?: HTMLElement;
  /** Offset of the pointer in the item; the ghost's correction for its containing block. */
  ox?: number;
  oy?: number;
  fix?: { x: number; y: number };
  scroller?: Element | null;
  s0?: { x: number; y: number };
  last?: { x: number; y: number };
  to?: number;
  target?: unknown;
  raf?: number;
}

const scrollPos = (s: Element | null) => (s && s !== document.scrollingElement ? { x: s.scrollLeft, y: s.scrollTop } : { x: window.scrollX, y: window.scrollY });

/** The element that scrolls the list: along the row for `x`, else the nearest one that scrolls up and down. */
function findScroller(el: HTMLElement, axis: ReorderAxis): Element | null {
  for (let n: HTMLElement | null = axis === 'x' ? el : el.parentElement; n && n !== document.body; n = n.parentElement) {
    const s = getComputedStyle(n);
    if (axis === 'x' ? /auto|scroll/.test(s.overflowX) : /auto|scroll/.test(s.overflowY) && n.scrollHeight > n.clientHeight) return n;
  }
  return axis === 'x' ? null : document.scrollingElement;
}

/** A copy of the item for the pointer: no ids, roles, focus or data that tests and screen readers would find. */
export function makeGhost(el: HTMLElement): HTMLElement {
  const g = el.cloneNode(true) as HTMLElement;
  for (const n of [g, ...g.querySelectorAll<HTMLElement>('*')]) {
    for (const a of [...n.attributes]) if (a.name === 'id' || a.name === 'role' || a.name === 'tabindex' || a.name.startsWith('data-') || a.name.startsWith('aria-')) n.removeAttribute(a.name);
  }
  g.setAttribute('aria-hidden', 'true');
  g.setAttribute('inert', '');
  g.classList.add('reorder-ghost');
  return g;
}

/**
 * The hook: `ref` goes on the list element. `isDragging()` (a long-press menu must not open during a drag), `cancel()`
 * (the menu opened: no drag from that press) and `animate(change)` (keyboard and menu moves slide the same way).
 */
export function useReorder<T = unknown>(options: ReorderOptions<T>) {
  const opts = useRef(options);
  opts.current = options;
  const container = useRef<HTMLElement | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const cleanup = useRef<(() => void) | null>(null);

  const finish = useCallback((commit: boolean) => {
    const g = gesture.current;
    const root = container.current;
    gesture.current = null;
    cleanup.current?.();
    cleanup.current = null;
    if (!g) return;
    if (g.timer) clearTimeout(g.timer);
    if (g.raf) cancelAnimationFrame(g.raf);
    if (!g.started || !root || !g.items || !g.boxes || !g.ghost) return;
    const o = opts.current;
    document.documentElement.removeAttribute('data-reorder-active');
    // The click that ends a drag must not also open the item below the pointer.
    const until = Date.now() + 400;
    const eat = (e: MouseEvent) => {
      if (Date.now() > until) return void window.removeEventListener('click', eat, true);
      e.preventDefault();
      e.stopPropagation();
      window.removeEventListener('click', eat, true);
    };
    window.addEventListener('click', eat, true);
    // A new press (or a moment later): its click is a real one.
    const release = () => window.removeEventListener('click', eat, true);
    window.addEventListener('pointerdown', release, { capture: true, once: true });
    setTimeout(() => {
      release();
      window.removeEventListener('pointerdown', release, true);
    }, 450);

    const target = commit ? (g.target as T | null | undefined) : null;
    const to = commit && target == null ? (g.to ?? g.from) : g.from;
    if (target != null) o.outside?.mark(null);
    const reduce = reducedMotion();
    const ghost = g.ghost;
    const items = g.items;
    const key = keyOf(g.el);
    const done = () => {
      ghost.remove();
      if (target != null && o.outside) {
        const out = o.outside;
        flipReorder(root, () => out.drop(g.from, target));
      } else if (to !== g.from) {
        const rects = new Map(items.map((el) => [keyOf(el), boxOf(el)]));
        flipReorder(root, () => o.onReorder(g.from, to), { dropped: key, captured: rects });
      } else {
        for (const el of items) {
          el.style.transform = '';
          if (el.getAttribute('data-reorder') === 'placeholder') el.removeAttribute('data-reorder');
        }
        setTimeout(() => !gesture.current && root.removeAttribute('data-reordering'), 220);
      }
    };
    if (reduce || target != null) return done();
    // The ghost glides into the gap (or back to its slot) and loses its lift.
    const sd = scrollPos(g.scroller ?? null);
    const shift = reorderShifts(g.boxes, g.from, to, o.axis)[g.from];
    const b = g.boxes[g.from];
    const dx = b.left + shift.x - (sd.x - g.s0!.x) - b.left;
    const dy = b.top + shift.y - (sd.y - g.s0!.y) - b.top;
    ghost.classList.add('is-settling');
    ghost.style.transform = `translate(${dx + g.fix!.x}px, ${dy + g.fix!.y}px)`;
    setTimeout(done, SETTLE_MS);
  }, []);

  const update = useCallback((x: number, y: number) => {
    const g = gesture.current;
    const root = container.current;
    if (!g || !g.started || !root || !g.boxes || !g.items || !g.ghost) return;
    const o = opts.current;
    g.last = { x, y };
    const now = scrollPos(g.scroller ?? null);
    const sdx = now.x - g.s0!.x;
    const sdy = now.y - g.s0!.y;
    const b = g.boxes[g.from];
    const [lo, hi] = g.range!;
    // The ghost in the coordinates of the start (scrolling moves the items, not the pointer).
    const free = x + sdx - g.ox!;
    let left = free;
    let top = y + sdy - g.oy!;
    if (o.axis === 'x') {
      left = clamp(left, g.boxes[lo].left, g.boxes[hi].left + g.boxes[hi].width - b.width);
      top = b.top;
    } else if (o.axis === 'y') {
      top = clamp(top, g.boxes[lo].top, g.boxes[hi].top + g.boxes[hi].height - b.height);
      left = b.left;
    }
    g.ghost.style.transform = `translate(${left - b.left - sdx + g.fix!.x}px, ${top - b.top - sdy + g.fix!.y}px)`;

    let to = g.from;
    let target: T | null = null;
    const r = root.getBoundingClientRect();
    const inside = o.axis === 'x' || (o.axis === 'y' && !o.outside) || (x >= r.left - 16 && x <= r.right + 16 && y >= r.top - 16 && y <= r.bottom + 16);
    if (inside) {
      if (o.sortable !== false)
        // The row's target follows the pointer even where the ghost stops at the end of the range.
        to =
          o.axis === 'x'
            ? rowTarget(g.boxes, g.from, free + b.width / 2, g.range!)
            : o.axis === 'y'
              ? columnTarget(g.boxes, g.from, y + sdy - g.oy!, g.range!)
              : gridTarget(g.boxes, g.from, left + b.width / 2, top + b.height / 2, g.range!);
    } else target = o.outside?.find(x, y, g.from) ?? null;
    if (target !== g.target && (target === null || g.target == null || JSON.stringify(target) !== JSON.stringify(g.target))) {
      g.target = target;
      o.outside?.mark(target);
    }
    if (to !== g.to) {
      g.to = to;
      const shifts = reorderShifts(g.boxes, g.from, to, o.axis);
      g.items.forEach((el, j) => {
        const s = shifts[j];
        el.style.transform = s.x || s.y ? `translate(${s.x}px, ${s.y}px)` : '';
      });
    }
  }, []);

  const start = useCallback(() => {
    const g = gesture.current;
    const root = container.current;
    if (!g || !root) return;
    const o = opts.current;
    const items = itemsOf(root);
    const from = items.indexOf(g.el);
    if (from < 0) return finish(false);
    g.started = true;
    g.from = from;
    // A FLIP still playing: its offsets would end up in the measured slots.
    for (const el of items) {
      el.style.transition = 'none';
      el.style.transform = '';
    }
    void root.offsetWidth;
    for (const el of items) el.style.transition = '';
    g.items = items;
    g.boxes = items.map(boxOf);
    const groups = o.group ? items.map((_, j) => o.group!(j)) : [];
    g.range = o.sortable === false ? [from, from] : o.group ? reorderRange(groups, from) : [0, items.length - 1];
    g.to = from;
    g.target = null;
    const b = g.boxes[from];
    g.ox = g.x0 - b.left;
    g.oy = g.y0 - b.top;
    g.scroller = findScroller(root, o.axis);
    g.s0 = scrollPos(g.scroller);
    // The ghost sits in the list (so its styles apply), fixed over the item; a transformed ancestor would shift it,
    // which the measured correction takes out.
    const ghost = makeGhost(g.el);
    Object.assign(ghost.style, { position: 'fixed', left: `${b.left}px`, top: `${b.top}px`, width: `${b.width}px`, height: `${b.height}px`, margin: '0', boxSizing: 'border-box' });
    root.appendChild(ghost);
    const gr = ghost.getBoundingClientRect();
    g.fix = { x: b.left + b.width / 2 - (gr.left + gr.width / 2), y: b.top + b.height / 2 - (gr.top + gr.height / 2) };
    ghost.style.transform = `translate(${g.fix.x}px, ${g.fix.y}px)`;
    g.ghost = ghost;
    g.el.setAttribute('data-reorder', 'placeholder');
    root.setAttribute('data-reordering', '');
    document.documentElement.setAttribute('data-reorder-active', '');
    window.getSelection()?.removeAllRanges();
    if (g.touch && navigator.vibrate) navigator.vibrate(10);
    // Scrolling along at the edges of the bar or page, every frame while the pointer stays there.
    const tick = () => {
      const cur = gesture.current;
      if (!cur || cur !== g || !cur.last) return;
      const s = cur.scroller;
      const isDoc = !s || s === document.scrollingElement;
      const rect = isDoc ? { left: 0, top: 0, right: innerWidth, bottom: innerHeight } : s.getBoundingClientRect();
      const v = o.axis === 'x' ? edgeSpeed(cur.last.x, rect.left, rect.right) : edgeSpeed(cur.last.y, rect.top, rect.bottom);
      if (v && s) {
        const before = scrollPos(s);
        if (isDoc) window.scrollBy(o.axis === 'x' ? v : 0, o.axis === 'x' ? 0 : v);
        else if (o.axis === 'x') s.scrollLeft += v;
        else s.scrollTop += v;
        const after = scrollPos(s);
        if (after.x !== before.x || after.y !== before.y) update(cur.last.x, cur.last.y);
      }
      cur.raf = requestAnimationFrame(tick);
    };
    g.raf = requestAnimationFrame(tick);
  }, [finish, update]);

  const onPointerDown = useCallback(
    (e: PointerEvent) => {
      const o = opts.current;
      const root = container.current;
      if (!root || o.enabled === false || gesture.current) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const t = e.target as HTMLElement;
      const el = t.closest<HTMLElement>('[data-reorder-key]');
      if (!el || el.parentElement !== root || el.classList.contains('reorder-ghost')) return;
      if (o.handle && !t.closest(o.handle)?.closest('[data-reorder-key]')?.isSameNode(el)) return;
      if (t.closest(o.ignore ?? 'button, input, textarea, select, a, [contenteditable="true"]')) return;
      const touch = e.pointerType !== 'mouse';
      const g: Gesture = { el, from: -1, pointer: e.pointerId, x0: e.clientX, y0: e.clientY, touch, armed: !touch, started: false };
      if (touch) g.timer = setTimeout(() => gesture.current === g && (g.armed = true), TOUCH_HOLD_MS);
      gesture.current = g;
      const move = (ev: PointerEvent) => {
        if (ev.pointerId !== g.pointer || gesture.current !== g) return;
        if (!g.started) {
          const d = Math.hypot(ev.clientX - g.x0, ev.clientY - g.y0);
          // Touch moved before the hold: the list scrolls, no drag.
          if (!g.armed) return void (d > 8 && finish(false));
          if (d < (g.touch ? 4 : 6)) return;
          start();
        }
        ev.preventDefault();
        update(ev.clientX, ev.clientY);
      };
      const up = (ev: PointerEvent) => ev.pointerId === g.pointer && finish(ev.type === 'pointerup');
      const key = (ev: KeyboardEvent) => {
        if (ev.key !== 'Escape' || !g.started) return;
        ev.preventDefault();
        ev.stopPropagation();
        finish(false);
      };
      // A dragged item opens no menu (long press) and the browser starts no drag of its own.
      const block = (ev: Event) => g.started && ev.preventDefault();
      // While dragging by touch the page must not scroll (only a non-passive listener can prevent that).
      const touchMove = (ev: TouchEvent) => g.armed && ev.cancelable && ev.preventDefault();
      window.addEventListener('pointermove', move, { passive: false });
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
      window.addEventListener('keydown', key, true);
      window.addEventListener('contextmenu', block, true);
      root.addEventListener('dragstart', block);
      window.addEventListener('touchmove', touchMove, { passive: false });
      cleanup.current = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
        window.removeEventListener('keydown', key, true);
        window.removeEventListener('contextmenu', block, true);
        root.removeEventListener('dragstart', block);
        window.removeEventListener('touchmove', touchMove);
      };
    },
    [finish, start, update],
  );

  const ref = useCallback(
    (el: HTMLElement | null) => {
      if (container.current === el) return;
      const prev = container.current;
      prev?.removeEventListener('pointerdown', onPointerDown);
      container.current = el;
      el?.addEventListener('pointerdown', onPointerDown);
      // An inline ref callback gets null and the same element again on every render (2.25.1, pack130 in the full run:
      // a live update of a card while a kanban column was held ended the drag). Only a list that is really gone ends it.
      if (prev && gesture.current) {
        const g = gesture.current;
        queueMicrotask(() => gesture.current === g && container.current !== prev && finish(false));
      }
    },
    [finish, onPointerDown],
  );

  return {
    ref,
    isDragging: useCallback(() => !!gesture.current?.started, []),
    cancel: useCallback(() => {
      if (gesture.current && !gesture.current.started) finish(false);
    }, [finish]),
    /** A keyboard or menu move: the items slide to their new places too. */
    animate: useCallback((change: () => void) => (container.current ? flipReorder(container.current, change) : change()), []),
  };
}
