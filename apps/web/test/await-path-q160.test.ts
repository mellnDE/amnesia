import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PATH_WAIT_MS, whenKnown } from '../src/workspace/await-path';

/** Q-160: an address of a note the tree does not know yet is followed once the note shows up in the tree. */

function fakeStore(known: string[] = []) {
  const paths = new Set(known);
  const listeners = new Set<() => void>();
  return {
    getState: () => ({ urlTarget: (p: string) => (paths.has(p) ? p : null) }),
    subscribe(l: () => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    add(p: string) {
      paths.add(p);
      for (const l of [...listeners]) l();
    },
    change() {
      for (const l of [...listeners]) l();
    },
    listeners,
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('whenKnown', () => {
  it('a known note: at once', () => {
    const s = fakeStore(['A.md']);
    const seen: string[] = [];
    whenKnown(s, 'A.md', () => seen.push('A'));
    expect(seen).toEqual(['A']);
    expect(s.listeners.size).toBe(0);
  });

  it('an unknown note: followed once the tree has it (once), not on other changes', () => {
    const s = fakeStore();
    const seen: string[] = [];
    whenKnown(s, 'Neu.md', () => seen.push('Neu'));
    s.change();
    s.add('Andere.md');
    expect(seen).toEqual([]);
    s.add('Neu.md');
    s.change();
    expect(seen).toEqual(['Neu']);
    expect(s.listeners.size).toBe(0);
  });

  it('gives up after the wait (a deleted note stays ignored) and when cancelled', () => {
    const s = fakeStore();
    const seen: string[] = [];
    whenKnown(s, 'Weg.md', () => seen.push('Weg'));
    vi.advanceTimersByTime(PATH_WAIT_MS);
    s.add('Weg.md');
    expect(seen).toEqual([]);
    expect(s.listeners.size).toBe(0);
    const cancel = whenKnown(s, 'Später.md', () => seen.push('Später'));
    cancel();
    s.add('Später.md');
    expect(seen).toEqual([]);
  });
});
