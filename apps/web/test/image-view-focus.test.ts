import { describe, expect, it } from 'vitest';
import { closeImageView, useImageView, viewImageAt } from '../src/workspace/image-view';
import type { WorkspaceStore } from '../src/workspace/store';

/** Q-108 (2.18.2): Escape in the large view gave the focus to the picture focused before, not to the opened one. */
describe('large view gives the focus back to the opened picture (Q-108)', () => {
  const picture = (src: string) => {
    const el = { src, tabIndex: 0, isConnected: true, focused: 0, getAttribute: () => src, focus: () => void el.focused++ };
    return el;
  };
  const store = { getState: () => ({ assets: { pathOf: (src: string) => src.replace('blob:', ''), get: (p: string) => `blob:${p}` } }) } as unknown as WorkspaceStore;

  it('focuses the picture that was opened when the view closes', () => {
    const a = picture('blob:a.png');
    const b = picture('blob:b.png');
    const root = { querySelectorAll: () => [a, b] } as unknown as ParentNode;
    expect(viewImageAt(store, root, b as unknown as HTMLImageElement, 'img')).toBe(true);
    expect(useImageView.getState().view?.index).toBe(1);
    closeImageView();
    expect(b.focused).toBe(1);
    expect(a.focused).toBe(0);
  });
});
