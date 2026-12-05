import { ApiError, isOffline } from '@vault/api-client';
import { t, tn } from '@vault/shared';
import { confirm } from '../components/ui';
import { api, currentProfile, isRemoteMode, saveProfile, useProfile } from './connection';
import { useApp } from './store';
import { clearOfflineCache, forgetUnsynced, unsyncedNotes } from './sync';
import { announceUser } from './auth-channel';

/**
 * Logging out (account dialog, "Abmelden und registrieren"). The offline copies of the notes are deleted (Q-10), so
 * local changes the server has not confirmed would be lost: asked first. Also asked when the server cannot be
 * reached, because then the list may not tell everything (and the server session stays). False = not logged out.
 */
export async function signOut(): Promise<boolean> {
  const user = useApp.getState().user;
  const pending = user ? unsyncedNotes(user.id) : 0;
  const ask = (message: string) => confirm({ title: t('Abmelden?'), message, okLabel: t('Trotzdem abmelden'), danger: true });
  if (pending > 0 && !(await ask(tn(pending, 'Offline-Änderungen in einer Notiz gehen verloren – trotzdem abmelden?', 'Offline-Änderungen in {n} Notizen gehen verloren – trotzdem abmelden?')))) return false;
  try {
    await api.logout();
    // At once (2.25.1): the cookie is gone now, and every request of another window ends its session with a bare 401.
    announceUser(null);
  } catch (e) {
    // HTTP errors (e.g. the session had already ended) need no question; no answer at all does.
    if ((!(e instanceof ApiError) || isOffline(e)) && pending === 0 && !(await ask(t('Der Server ist nicht erreichbar. Noch nicht übertragene Änderungen gehen verloren – trotzdem abmelden?')))) return false;
  }
  if (isRemoteMode()) {
    const p = currentProfile();
    if (p) {
      const cleared = { ...p, token: null };
      saveProfile(cleared);
      useProfile(cleared);
    }
  }
  // No note contents stay in this browser for the next user (Q-10); the copies are per user (Q-66).
  if (user) {
    void clearOfflineCache(user.id);
    forgetUnsynced(user.id);
  }
  useApp.getState().setUser(null);
  // The other windows of this browser are signed out too (shared cookie).
  announceUser(null);
  return true;
}
