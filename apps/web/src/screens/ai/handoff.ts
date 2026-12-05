import { addTransitionBlocker } from '../../lib/screen-transition';

/** Position of the field the chat input takes over (Spotlight → chat, centre → bottom), for a smooth move. */
let handoff: { rect: DOMRect; at: number } | null = null;

export function startHandoff(rect: DOMRect) {
  handoff = { rect, at: Date.now() };
}

export function takeHandoff(): DOMRect | null {
  const h = handoff;
  handoff = null;
  return h && Date.now() - h.at < 2500 ? h.rect : null;
}

/** A hand-over is under way (the chat input glides in itself: no page transition on top). */
export function handoffPending(): boolean {
  return !!handoff && Date.now() - handoff.at < 2500;
}

addTransitionBlocker(handoffPending);
