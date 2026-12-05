import { foldPath } from './paste-files';

/** What the client knows of a password protection (ProtectionDTO). */
type Protection = { path: string; isFolder: boolean; lockRead?: boolean; unlocked?: boolean };

/** Whether protection `p` applies to `path` – compared like the server does (NFC, case-insensitive, Q-4). */
export function protects(p: Protection, path: string): boolean {
  const a = foldPath(path);
  const b = foldPath(p.path);
  return a === b || (p.isFolder && a.startsWith(b + '/'));
}

/** Lock state of a path: protections that apply (nearest first), still locked for writing or reading, next to unlock. */
export function lockFor<P extends Protection>(protections: readonly P[], path: string) {
  const applying = protections.filter((p) => protects(p, path)).sort((a, b) => b.path.length - a.path.length);
  const locked = applying.filter((p) => !p.unlocked);
  return { applying, write: locked.length > 0, read: locked.some((p) => !!p.lockRead), next: locked[0] ?? null };
}

/**
 * Moving `from` to `to` would take read-protected content out of a folder protection (S-61, Q-11); the server refuses
 * it as well. Protections on `from` itself or below move along, write protections leak nothing.
 */
export function leavesReadProtection(protections: readonly Protection[], from: string, to: string): boolean {
  const f = foldPath(from);
  return protections.some((p) => !!p.lockRead && foldPath(p.path) !== f && protects(p, from) && !protects(p, to));
}
