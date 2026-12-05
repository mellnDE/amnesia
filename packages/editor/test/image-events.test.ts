import { describe, expect, it } from 'vitest';
import { ImageWidget } from '../src/live-preview';

/** Tester (Q-72): the editor's handlers must see Mod+click, double click and the context menu on a picture. */
describe('ImageWidget.ignoreEvent', () => {
  const w = new ImageWidget('http://x/raw?path=a.png', 'a', null);
  const on = (cls: 'img' | 'grip', type: string, mod: Partial<MouseEvent> = {}) =>
    ({ type, ...mod, target: { closest: (s: string) => (cls === 'img' && s === 'img.cm-embed-image' ? {} : null) } }) as unknown as Event;

  it('passes Mod+click, double click and context menu on the picture to the editor', () => {
    expect(w.ignoreEvent(on('img', 'mousedown', { metaKey: true }))).toBe(false);
    expect(w.ignoreEvent(on('img', 'mousedown', { ctrlKey: true }))).toBe(false);
    expect(w.ignoreEvent(on('img', 'dblclick'))).toBe(false);
    expect(w.ignoreEvent(on('img', 'contextmenu'))).toBe(false);
  });

  it('keeps a plain click, the keys and everything on the grip for the widget', () => {
    expect(w.ignoreEvent(on('img', 'mousedown'))).toBe(true);
    expect(w.ignoreEvent(on('img', 'keydown'))).toBe(true);
    // The grip: pointer events and its double click (reset the width) – never the large view.
    for (const type of ['pointerdown', 'mousedown', 'dblclick', 'contextmenu']) expect(w.ignoreEvent(on('grip', type, { metaKey: true }))).toBe(true);
  });
});
