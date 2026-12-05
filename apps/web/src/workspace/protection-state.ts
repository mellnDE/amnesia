import type { ProtectionDTO, TreeEntry } from '@vault/shared';
import { lockFor } from './protection-paths';

type Entries = ReadonlyMap<string, Pick<TreeEntry, 'type' | 'protection' | 'id'>>;

/**
 * Protections the tree marks on `path` and its folders that the session's list does not know (S-66, Q-110): all of
 * them before the list has loaded (`known` null: start, offline), else those set meanwhile elsewhere. They count as
 * locked – a note's content is never shown on the guess that it is not protected.
 */
export function markedProtections(entries: Entries, path: string, known: readonly ProtectionDTO[] | null): ProtectionDTO[] {
  const ids = known ? new Set(known.map((p) => p.id)) : null;
  const out: ProtectionDTO[] = [];
  const parts = path.split('/');
  for (let i = parts.length; i > 0; i--) {
    const at = parts.slice(0, i).join('/');
    const e = entries.get(at);
    const m = e?.protection;
    if (!m || ids?.has(m.id)) continue;
    out.push({ id: m.id, path: at, isFolder: e.type === 'folder', lockRead: !!m.lockRead, unlocked: false, unlockedUntil: null, createdAt: '' });
  }
  return out;
}

/** Lock state of `path`: the session's protections, and the tree's markers they do not cover (see markedProtections). */
export function lockState(protections: readonly ProtectionDTO[], loaded: boolean, entries: Entries, path: string) {
  const marked = markedProtections(entries, path, loaded ? protections : null);
  return lockFor(marked.length ? [...protections, ...marked] : protections, path);
}

/** Ids of the text files locked for reading now. */
export function readLockedIds(entries: Entries, readLocked: (path: string) => boolean): Set<string> {
  const out = new Set<string>();
  for (const [path, e] of entries) if (e.type === 'file' && e.id && readLocked(path)) out.add(e.id);
  return out;
}

/**
 * The list with unlocks past their time locked again (the server is not reachable: S-66, an unlock expires there as
 * well); the same list when none expired.
 */
export function expireUnlocks(protections: ProtectionDTO[], now: number): ProtectionDTO[] {
  const expired = (p: ProtectionDTO) => p.unlocked && !!p.unlockedUntil && Date.parse(p.unlockedUntil) <= now;
  if (!protections.some(expired)) return protections;
  return protections.map((p) => (expired(p) ? { ...p, unlocked: false, unlockedUntil: null } : p));
}

/**
 * Remembers which files were locked for reading at the last change of the protections and tells which ones are newly
 * locked (S-66): their offline copies go. The first call names all locked ones (copies left from before: locked while
 * the app was closed, or by an older version). `freed`: unlocked since – copies still held get their offline copy back.
 */
export function lockTracker() {
  let before = new Set<string>();
  return (now: Set<string>): { fresh: string[]; freed: string[] } => {
    const fresh = [...now].filter((id) => !before.has(id));
    const freed = [...before].filter((id) => !now.has(id));
    before = now;
    return { fresh, freed };
  };
}
