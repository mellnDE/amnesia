import { flushSync } from 'react-dom';
import { motionMs } from './presence';

/**
 * Soft change between the app's screens (start page, Ask AI, a vault, administration): the old screen fades out
 * while the new one fades in (View Transitions API, CSS in styles.css under `::view-transition-*`). Without the API
 * or with reduced motion the change is immediate; the AI page keeps its own entry animation then.
 */

type ViewTransition = { finished: Promise<void>; ready: Promise<void>; updateCallbackDone: Promise<void> };
type ViewTransitionDoc = Document & { startViewTransition?: (cb: () => void) => ViewTransition };

let blockers: (() => boolean)[] = [];
/** Something animates the change itself (the Spotlight → chat hand-over): no page transition then. */
export function addTransitionBlocker(fn: () => boolean) {
  blockers = [...blockers, fn];
}

export function canTransition(): boolean {
  const doc = typeof document === 'undefined' ? null : (document as ViewTransitionDoc);
  if (!doc?.startViewTransition || !motionMs(1)) return false;
  if (doc.visibilityState === 'hidden') return false;
  return !blockers.some((b) => b());
}

/**
 * Runs `update` (which re-renders the screen synchronously) inside a view transition when possible. `sibling`: two
 * screens of one family (overview, archive, administration) – only their content cross-fades, quickly and without any zoom, their
 * shared top bar stands still.
 */
export function screenTransition(update: () => void, kind: 'screen' | 'sibling' = 'screen') {
  if (!canTransition()) return update();
  const root = document.documentElement;
  root.classList.add('screen-transition');
  root.classList.toggle('screen-sibling', kind === 'sibling');
  try {
    const vt = (document as ViewTransitionDoc).startViewTransition!(() => flushSync(update));
    // A quick second change skips this transition: its promises reject ("Transition was skipped") – expected, not an
    // error (the update itself still runs).
    const ignore = () => undefined;
    vt.ready.catch(ignore);
    vt.updateCallbackDone.catch(ignore);
    vt.finished.catch(ignore).finally(() => root.classList.remove('screen-transition', 'screen-sibling'));
  } catch {
    root.classList.remove('screen-transition', 'screen-sibling');
    update();
  }
}
