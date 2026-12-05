import { describe, expect, it, vi } from 'vitest';
import { retryJump, type JumpSource } from '../src/workspace/retry-jump';
import { findSubpathLine } from '@vault/markdown';

/** A note handle whose text arrives later (sync), like a freshly opened note. */
function lateNote() {
  const observers = new Set<() => void>();
  const subs = new Set<() => void>();
  const note = { text: '', synced: false };
  const handle: JumpSource = {
    text: { observe: (f) => observers.add(f), unobserve: (f) => observers.delete(f) },
    subscribe: (f) => (subs.add(f), () => subs.delete(f)),
  };
  return {
    note,
    handle,
    observers,
    subs,
    arrive(text: string) {
      note.text = text;
      note.synced = true;
      observers.forEach((f) => f());
      subs.forEach((f) => f());
    },
  };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('Q-33: jumping to a heading or block of a note that is still syncing', () => {
  it('waits for the text, then jumps to the heading / ^block line once and stops listening', async () => {
    for (const [sub, want] of [['Teil B', 3], ['^b1', 5]] as const) {
      const n = lateNote();
      const jumps: number[] = [];
      retryJump(n.handle, () => {
        const line = findSubpathLine(n.note.text, sub);
        if (line === null && !n.note.synced) return false;
        if (line !== null) jumps.push(line);
        return true;
      });
      // Before the sync: no jump to line 1.
      expect(jumps).toEqual([]);
      n.arrive('# A\n\nText\n## Teil B\n\nAbsatz ^b1\n');
      await tick();
      expect(jumps).toEqual([want]);
      expect(n.observers.size + n.subs.size).toBe(0);
    }
  });

  it('jumps right away when the text is there; cleanup stops waiting', () => {
    const n = lateNote();
    const attempt = vi.fn(() => true);
    retryJump(n.handle, attempt);
    expect(attempt).toHaveBeenCalledTimes(1);
    expect(n.observers.size).toBe(0);
    const waiting = lateNote();
    const stop = retryJump(waiting.handle, () => false);
    expect(waiting.observers.size).toBe(1);
    stop();
    expect(waiting.observers.size + waiting.subs.size).toBe(0);
  });
});
