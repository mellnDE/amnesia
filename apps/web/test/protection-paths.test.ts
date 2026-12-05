import { describe, expect, it } from 'vitest';
import { leavesReadProtection, lockFor } from '../src/workspace/protection-paths';

const prot = (path: string, isFolder: boolean, lockRead = true, unlocked = false) => ({ id: path, path, isFolder, lockRead, unlocked, unlockedUntil: null, createdAt: '' });

describe('lockOf compares paths like the server (Q-4)', () => {
  it('folds case and Unicode form', () => {
    const list = [prot('Tresor', true), prot('Ü.md', false, false)];
    expect(lockFor(list, 'tresor/Geheim.md').read).toBe(true);
    expect(lockFor(list, 'TRESOR').write).toBe(true);
    // "Ü" decomposed (U + combining diaeresis), as macOS file names may come.
    expect(lockFor(list, 'Ü.md')).toMatchObject({ write: true, read: false });
    expect(lockFor(list, 'Tresor2/x.md').write).toBe(false);
  });

  it('nearest protection first; unlocked ones do not lock', () => {
    const list = [prot('A', true, true, true), prot('A/B', true, false)];
    const lock = lockFor(list, 'a/b/n.md');
    expect(lock.applying.map((p) => p.path)).toEqual(['A/B', 'A']);
    expect(lock).toMatchObject({ write: true, read: false });
    expect(lock.next?.path).toBe('A/B');
  });
});

describe('moving out of a read protection (S-61, Q-11)', () => {
  const list = [prot('Tresor', true), prot('Tresor/Unter', true, false), prot('Vorlagen', true, false), prot('Datei.md', false)];
  it('refuses leaving a read-protected folder, also from nested folders and in another spelling', () => {
    expect(leavesReadProtection(list, 'Tresor/Geheim.md', 'Geheim.md')).toBe(true);
    expect(leavesReadProtection(list, 'tresor/Unter', 'Unter')).toBe(true);
    expect(leavesReadProtection(list, 'Tresor/Unter/X.md', 'Offen/X.md')).toBe(true);
  });
  it('allows moves within, into, of the protected entry itself and out of write-only protections', () => {
    expect(leavesReadProtection(list, 'Tresor/Geheim.md', 'Tresor/Unter/Geheim.md')).toBe(false);
    expect(leavesReadProtection(list, 'Frei.md', 'Tresor/Frei.md')).toBe(false);
    expect(leavesReadProtection(list, 'Tresor', 'Archiv/Tresor')).toBe(false);
    expect(leavesReadProtection(list, 'Datei.md', 'Woanders.md')).toBe(false);
    expect(leavesReadProtection(list, 'Vorlagen/V.md', 'V.md')).toBe(false);
  });
});
