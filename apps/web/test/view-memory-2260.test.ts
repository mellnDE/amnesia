import { afterEach, describe, expect, it, vi } from 'vitest';
import { jumpMade, jumpPending, markJumpMade, recallSpot, rememberSpot } from '../src/workspace/view-memory';

afterEach(() => {
  vi.unstubAllGlobals();
});

/** 2.26 (T2): a jump is made once – an editor made again for the note ("Zurück") continues at the remembered spot. */
describe('jumps are made once (T2)', () => {
  it('a fresh jump is pending until it was made', () => {
    const target = { path: 'A.md', nonce: Date.now() };
    expect(jumpPending(target, 'A.md')).toBe(true);
    expect(jumpPending(target, 'B.md')).toBe(false);
    expect(jumpMade(target.nonce)).toBe(false);
    markJumpMade(target.nonce);
    expect(jumpMade(target.nonce)).toBe(true);
    expect(jumpPending(target, 'A.md')).toBe(false);
  });

  it('an old jump never holds the remembered spot back', () => {
    expect(jumpPending({ path: 'A.md', nonce: Date.now() - 5000 }, 'A.md')).toBe(false);
  });

  it('keeps a bounded number of made jumps', () => {
    for (let i = 0; i < 300; i++) markJumpMade(1_000_000 + i);
    expect(jumpMade(1_000_000)).toBe(false);
    expect(jumpMade(1_000_299)).toBe(true);
  });
});

describe('rememberSpot mode cleanup (R7-N05)', () => {
  it('clears stale editor pixel/selection anchors when saving from reading view, and vice versa', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });

    rememberSpot('v1', 'Notiz.md', { line: 42, px: 14, anchor: 900, head: 900, read: false });
    expect(recallSpot('v1', 'Notiz.md')).toMatchObject({ line: 42, px: 14, anchor: 900, head: 900, read: false });

    // Switch to reading view and scroll: old px/anchor/head are dropped while `read` can stay intact.
    rememberSpot('v1', 'Notiz.md', { share: 0.55, line: 80, read: true });
    const afterRead = recallSpot('v1', 'Notiz.md')!;
    expect(afterRead.share).toBe(0.55);
    expect(afterRead.line).toBe(80);
    expect(afterRead.read).toBe(true);
    expect(afterRead.px).toBeUndefined();
    expect(afterRead.anchor).toBeUndefined();
    expect(afterRead.head).toBeUndefined();

    // Switch back to editor and scroll: old share is dropped.
    rememberSpot('v1', 'Notiz.md', { line: 12, px: 6, anchor: 120, head: 120, read: false });
    const afterEdit = recallSpot('v1', 'Notiz.md')!;
    expect(afterEdit.px).toBe(6);
    expect(afterEdit.share).toBeUndefined();
  });
});
