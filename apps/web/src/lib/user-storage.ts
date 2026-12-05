import { useApp } from './store';

/**
 * localStorage for state that names notes or folders (open tabs, reading positions, unfolded folders, base views):
 * kept per signed-in user, not per browser – on a shared browser the next user must not see the titles of the
 * previous one, protected notes included (Q-10). The key gets the user id: `<base>@<userId>`.
 */
export function userKey(base: string): string {
  return `${base}@${useApp.getState().user?.id ?? '-'}`;
}

/**
 * Reads a per-user value. The value stored per browser before 2.18.2 (key without user) belongs to nobody in
 * particular: it is deleted, not taken over (whoever reads first might not be the one who opened those notes).
 */
export function readUserItem(base: string): string | null {
  try {
    const value = localStorage.getItem(userKey(base));
    if (useApp.getState().user) localStorage.removeItem(base);
    return value;
  } catch {
    return null;
  }
}

/** Stores a per-user value (see readUserItem; an old per-browser value is dropped); storage full or blocked: not kept. */
export function writeUserItem(base: string, value: string): void {
  try {
    localStorage.setItem(userKey(base), value);
    if (useApp.getState().user) localStorage.removeItem(base);
  } catch {
    /* ignore */
  }
}
