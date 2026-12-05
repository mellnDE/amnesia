import { flipReorder, makeGhost, reducedMotion } from './reorder';

/**
 * The look of `lib/reorder.ts` for native drag and drop (2.25.1, Paket A): notes and folders of the file tree,
 * bookmarks and AI chats keep HTML5 drag and drop – their drags also go into the editor (link), tabs, the AI panel and
 * other windows, and files come in from the desktop, which pointer events cannot do. Only the picture changes: the
 * browser's semi-transparent image is replaced by an empty one, and a lifted copy of the row with a shadow follows the
 * pointer (`.drag-ghost`, like `.reorder-ghost`); the row itself becomes the gap with the accent border. On a drop onto
 * an element with `data-drop-target` the copy glides into it and the target lights up; a drop elsewhere (editor, AI
 * panel) fades it out where it is; a cancelled drag glides it back. With reduced motion nothing moves.
 *
 * The copy carries no classes, roles or data of the row (computed styles are copied inline), so locators like
 * `.tree-item` or `getByRole('treeitem')` never find it twice.
 */

export const DROP_TARGET = 'data-drop-target';

const EMPTY_GIF = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
let empty: HTMLImageElement | null = null;
/** Created early: an image that is not decoded yet at `dragstart` falls back to the browser's picture. */
export function preloadDragImage() {
  if (!empty && typeof Image !== 'undefined') {
    empty = new Image();
    empty.src = EMPTY_GIF;
  }
  return empty;
}
preloadDragImage();

/** Styles copied from the row and its parts onto the copy (it lives in <body>, away from the rules of its list). */
const COPY = [
  'display',
  'flex-direction',
  'align-items',
  'justify-content',
  'gap',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'line-height',
  'letter-spacing',
  'color',
  'background-color',
  'border-radius',
  'white-space',
  'overflow',
  'text-overflow',
  'flex',
  'min-width',
  'width',
  'height',
  'opacity',
  'visibility',
  'transform',
  'margin-left',
  'margin-right',
  'text-align',
  'fill',
  'stroke',
] as const;

/** The copy for the pointer: computed styles inline, no classes (see above), at most 60 parts copied. */
export function dragSnapshot(el: HTMLElement): HTMLElement {
  const ghost = makeGhost(el);
  ghost.classList.remove('reorder-ghost');
  const src = [el, ...el.querySelectorAll<HTMLElement>('*')];
  const dst = [ghost, ...ghost.querySelectorAll<HTMLElement>('*')];
  src.slice(0, 60).forEach((s, i) => {
    const d = dst[i];
    if (!d) return;
    const cs = getComputedStyle(s);
    for (const p of COPY) {
      // The row's own size comes from its box (set by the caller); its parts keep theirs.
      if (i === 0 && (p === 'width' || p === 'height' || p === 'transform' || p === 'opacity' || p === 'visibility')) continue;
      d.style.setProperty(p, cs.getPropertyValue(p));
    }
  });
  // Lucide icons size themselves by attributes and take currentColor: no class needed.
  for (const d of dst) d.removeAttribute('class');
  ghost.className = 'drag-ghost';
  return ghost;
}

interface Active {
  ghost: HTMLElement;
  source: HTMLElement;
  /** Where the row was and where in it the pointer took it. */
  origin: DOMRect;
  ox: number;
  oy: number;
  /** The element with `data-drop-target` the drop went to. */
  target: Element | null;
  dropped: boolean;
  cleanup: () => void;
}

let active: Active | null = null;

/** Whether a drag with the copy is running (tests, menus). */
export const dragGhostActive = () => !!active;

/**
 * Call in `dragstart` of the row (after `setData`). `count` > 1 shows a badge (several selected entries). Rows larger
 * than 640 × 240 keep the browser's picture.
 */
export function startDragGhost(e: { dataTransfer: DataTransfer | null; clientX: number; clientY: number }, source: HTMLElement, opts: { count?: number } = {}) {
  finishGhost(false, true);
  const dt = e.dataTransfer;
  const img = preloadDragImage();
  if (!dt || !img || typeof dt.setDragImage !== 'function' || !img.complete) return;
  const origin = source.getBoundingClientRect();
  if (origin.width > 640 || origin.height > 240 || !origin.width) return;
  dt.setDragImage(img, 0, 0);
  const ghost = dragSnapshot(source);
  Object.assign(ghost.style, {
    position: 'fixed',
    left: `${origin.left}px`,
    top: `${origin.top}px`,
    width: `${origin.width}px`,
    height: `${origin.height}px`,
    margin: '0',
    boxSizing: 'border-box',
  });
  if ((opts.count ?? 1) > 1) {
    const badge = document.createElement('span');
    badge.className = 'drag-ghost-count';
    badge.textContent = String(opts.count);
    ghost.appendChild(badge);
  }
  const a: Active = { ghost, source, origin, ox: e.clientX - origin.left, oy: e.clientY - origin.top, target: null, dropped: false, cleanup: () => {} };
  active = a;
  // Unlike a sorted item the copy hangs just below the pointer: the row under the pointer is the target, and its
  // accent must stay visible. It slides there from the row on the first move.
  const dx = Math.min(a.ox, 28);
  let first = true;
  const move = (x: number, y: number) => {
    if (!x && !y) return;
    ghost.style.opacity = '';
    if (first && !reducedMotion()) {
      first = false;
      ghost.style.transition = 'transform .12s cubic-bezier(.2, .8, .2, 1)';
      setTimeout(() => ghost.style.transition === 'transform .12s cubic-bezier(.2, .8, .2, 1)' && (ghost.style.transition = ''), 130);
    }
    ghost.style.transform = `translate(${x - dx - origin.left}px, ${y + 14 - origin.top}px)`;
  };
  const over = (ev: DragEvent) => active === a && move(ev.clientX, ev.clientY);
  // Outside the window (desktop, another app): no copy hanging at the edge.
  const leave = (ev: DragEvent) => {
    if (active === a && !ev.relatedTarget && (ev.clientX <= 0 || ev.clientY <= 0 || ev.clientX >= innerWidth || ev.clientY >= innerHeight)) ghost.style.opacity = '0';
  };
  const drop = (ev: DragEvent) => {
    if (active !== a) return;
    a.dropped = true;
    a.target = (ev.target instanceof Element ? ev.target : null)?.closest(`[${DROP_TARGET}]`) ?? null;
  };
  const end = (ev: DragEvent) => active === a && finishGhost(a.dropped || (ev.dataTransfer?.dropEffect ?? 'none') !== 'none');
  // `dragend` reaches the row even when it left the page meanwhile (listened to on the row itself); should it never
  // come, the next press ends it. Not on mouse moves: synthetic drags (Playwright) send some during the drag.
  const stale = () => active === a && Date.now() - started > 300 && finishGhost(false, true);
  const started = Date.now();
  document.addEventListener('dragover', over, true);
  document.addEventListener('dragleave', leave, true);
  document.addEventListener('drop', drop, true);
  window.addEventListener('dragend', end, true);
  source.addEventListener('dragend', end);
  window.addEventListener('pointerdown', stale, true);
  a.cleanup = () => {
    document.removeEventListener('dragover', over, true);
    document.removeEventListener('dragleave', leave, true);
    document.removeEventListener('drop', drop, true);
    window.removeEventListener('dragend', end, true);
    source.removeEventListener('dragend', end);
    window.removeEventListener('pointerdown', stale, true);
  };
  // Changing the page inside `dragstart` can end the drag at once in Chrome: a moment later.
  setTimeout(() => {
    if (active !== a) return;
    document.body.appendChild(ghost);
    source.setAttribute('data-reorder', 'placeholder');
    document.documentElement.setAttribute('data-drag-ghost', '');
  }, 0);
}

/**
 * Called in a `drop` handler: where the copy goes instead of the nearest `data-drop-target` (null: it fades where it
 * is – e.g. a drop between two rows, where the moved row lights up in its new place instead).
 */
export function landOn(el: Element | null) {
  if (active) active.target = el;
}

/** Lights up an element after a drop (the same as a reordered item). */
export function flashDropped(el: Element | null | undefined) {
  if (!el || reducedMotion()) return;
  el.setAttribute('data-reorder', 'dropped');
  setTimeout(() => el.getAttribute('data-reorder') === 'dropped' && el.removeAttribute('data-reorder'), 800);
}

function finishGhost(dropped: boolean, now = false) {
  const a = active;
  if (!a) return;
  active = null;
  a.cleanup();
  document.documentElement.removeAttribute('data-drag-ghost');
  if (a.source.getAttribute('data-reorder') === 'placeholder') a.source.removeAttribute('data-reorder');
  const { ghost } = a;
  if (now || reducedMotion() || !ghost.isConnected) {
    ghost.remove();
    if (dropped && a.target?.isConnected) flashDropped(a.target);
    return;
  }
  ghost.classList.add('is-settling');
  if (!dropped) {
    // Back into its row.
    ghost.style.transform = 'translate(0px, 0px)';
  } else if (a.target?.isConnected) {
    // Into the target: to its start, smaller, fading.
    const r = a.target.getBoundingClientRect();
    const x = r.left + 8 - a.origin.left;
    const y = r.top + Math.min(r.height, 32) / 2 - a.origin.height / 2 - a.origin.top;
    ghost.classList.add('is-landing');
    ghost.style.transformOrigin = 'left center';
    ghost.style.transform = `translate(${x}px, ${y}px) scale(.5)`;
    flashDropped(a.target);
  } else {
    ghost.classList.add('is-landing');
  }
  setTimeout(() => ghost.remove(), 200);
}

/**
 * A drop that changes a list: the items under `root` slide to their new places (FLIP) and `dropped` lights up – the
 * same as after a reorder by pointer. `deep`: items anywhere below `root` (rows inside folders).
 */
export function animateDrop(root: Element | null | undefined, change: () => void, opts: { dropped?: string; deep?: boolean } = {}) {
  if (!(root instanceof HTMLElement)) return change();
  flipReorder(root, change, opts);
}
