/**
 * ABN-W1 (Abnahme 2.25.1): after a native drag and drop (a note dragged into a folder of the file tree) WebKit still
 * takes the mouse button as held. The next press then comes as a `pointermove` with `buttons: 1` and a `mousedown`, but
 * without `pointerdown` – everything that starts on `pointerdown` (useReorder, the Kanban cards, the widgets, splitters)
 * missed that first press and the browser selected text instead. The `pointermove`/`pointerup` of that press arrive
 * as usual, so only the `pointerdown` is missing.
 *
 * Fallback: a trusted `mousedown` with no `pointerdown` of the same press (same moment and place) gets a synthetic
 * `pointerdown` on its target, before the `mousedown` reaches anyone else; if a handler cancels it, the `mousedown` is
 * cancelled too (no text selection), as the browser does for a real one. Chrome and a healthy WebKit always send the
 * `pointerdown` first, so nothing starts twice; presses of touch and pen are left alone (their compatibility mouse
 * events come late on purpose).
 */

/** The `pointerdown` and the `mousedown` of one press share their time stamp; a little slack for slow event loops. */
const SAME_PRESS_MS = 50;

interface LastPointer {
  type: string;
  id: number;
  at: number;
}

/** Whether a `mousedown` lacks its `pointerdown` (pure, tested in apps/web/test/pointer-fallback-2251.test.ts). */
export function missingPointerDown(mouse: { timeStamp: number; clientX: number; clientY: number }, lastDown: { at: number; x: number; y: number } | null, last: LastPointer | null): boolean {
  // A touch or pen press: its mouse events follow later by design.
  if (last && last.type !== 'mouse' && mouse.timeStamp - last.at < 1000) return false;
  if (!lastDown) return true;
  const sameTime = Math.abs(mouse.timeStamp - lastDown.at) <= SAME_PRESS_MS;
  const samePlace = Math.abs(mouse.clientX - lastDown.x) <= 2 && Math.abs(mouse.clientY - lastDown.y) <= 2;
  return !(sameTime && samePlace);
}

const installed = new WeakSet<object>();

export function installPointerDownFallback(win: Window & typeof globalThis = window): void {
  if (installed.has(win) || typeof win.PointerEvent !== 'function') return;
  installed.add(win);
  let lastDown: { at: number; x: number; y: number } | null = null;
  let last: LastPointer | null = null;
  const seen = (e: PointerEvent) => {
    last = { type: e.pointerType, id: e.pointerId, at: e.timeStamp };
    if (e.type === 'pointerdown') lastDown = { at: e.timeStamp, x: e.clientX, y: e.clientY };
  };
  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) win.addEventListener(type, seen as EventListener, true);
  win.addEventListener(
    'mousedown',
    (e: MouseEvent) => {
      // Only the main button alone: a second button pressed while one is held is a `pointermove` in every browser.
      const target = e.target as EventTarget | null;
      if (!e.isTrusted || e.button !== 0 || e.buttons !== 1 || typeof target?.dispatchEvent !== 'function' || !missingPointerDown(e, lastDown, last)) return;
      const down = new win.PointerEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        composed: true,
        view: win,
        detail: e.detail,
        pointerId: last?.type === 'mouse' ? last.id : 1,
        pointerType: 'mouse',
        isPrimary: true,
        width: 1,
        height: 1,
        pressure: 0.5,
        button: 0,
        buttons: 1,
        clientX: e.clientX,
        clientY: e.clientY,
        screenX: e.screenX,
        screenY: e.screenY,
        ctrlKey: e.ctrlKey,
        shiftKey: e.shiftKey,
        altKey: e.altKey,
        metaKey: e.metaKey,
      });
      lastDown = { at: e.timeStamp, x: e.clientX, y: e.clientY };
      if (!target.dispatchEvent(down)) e.preventDefault();
    },
    true,
  );
}
