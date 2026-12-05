import { describe, expect, it, vi } from 'vitest';
import { createLivePath } from '../src/workspace/live-path';

describe('Q-103: the path of an open note follows a rename without a new editor', () => {
  it('tells only real changes', () => {
    const p = createLivePath('Ordner/A.md');
    const fn = vi.fn();
    const off = p.subscribe(fn);
    p.set('Ordner/A.md');
    expect(fn).not.toHaveBeenCalled();
    p.set('Neu/A.md');
    expect(p.get()).toBe('Neu/A.md');
    expect(fn).toHaveBeenCalledTimes(1);
    off();
    p.set('Neu/B.md');
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
