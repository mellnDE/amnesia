import { ApiError } from '@vault/api-client';

/**
 * Why an error of `GET /vaults/:id` ends the work in the vault: 'archive' when it lies in the user's archive that is
 * locked (again) – 423 archive_locked, the unlock expired or the archive was locked –, 'gone' when it is gone for this
 * user (403 removed, 404 vault deleted), null for anything else (network, server restart, 5xx: stay).
 */
export function lostReason(e: unknown): 'archive' | 'gone' | null {
  if (!(e instanceof ApiError)) return null;
  if (e.code === 'archive_locked' || e.status === 423) return 'archive';
  return e.status === 403 || e.status === 404 ? 'gone' : null;
}

/** True when the error ends the work in the vault (see lostReason). */
export const accessLost = (e: unknown): boolean => lostReason(e) !== null;

interface AccessSource {
  status: 'connecting' | 'connected' | 'offline';
  onAccessChanged(fn: () => void): () => void;
  subscribe(fn: () => void): () => void;
}

/**
 * Re-checks the access to a vault when the server closed its documents (Q-67). Only a 403/404 (or a locked archive, 423) leaves the vault: a
 * server restart (SIGTERM closes the documents, then the socket) or a network error is no withdrawal – the workspace
 * stays (offline) and checks again once the connection is back. `onLoaded` tells whether the permissions differ (only then a notice).
 * 401 is left to the global handler (login screen).
 */
export function watchAccess<T extends { permissions: unknown }>(
  sync: AccessSource,
  o: { load: () => Promise<T>; current: () => unknown; onLoaded: (r: T, changed: boolean) => void; onLost: (why: 'archive' | 'gone') => void },
): () => void {
  let again = false;
  let disposed = false;
  /** Retries while connected (a 5xx while the server starts), a few at most. */
  let tries = 0;
  const check = (retry = false) => {
    again = false;
    tries = retry ? tries + 1 : 0;
    o.load().then(
      (r) => {
        if (disposed) return;
        tries = 0;
        o.onLoaded(r, JSON.stringify(r.permissions) !== JSON.stringify(o.current()));
      },
      (e) => {
        if (disposed) return;
        const why = lostReason(e);
        if (why) o.onLost(why);
        else if (!(e instanceof ApiError && e.status === 401)) {
          again = true;
          // Already connected again (a 5xx while the server starts, a short network blip): a few more tries.
          if (sync.status === 'connected' && tries < 3) setTimeout(() => !disposed && again && sync.status === 'connected' && check(true), 3000);
        }
      },
    );
  };
  let wasConnected = sync.status === 'connected';
  const offAccess = sync.onAccessChanged(() => check());
  const offStatus = sync.subscribe(() => {
    const connected = sync.status === 'connected';
    if (connected && !wasConnected && again) check();
    wasConnected = connected;
  });
  return () => {
    disposed = true;
    offAccess();
    offStatus();
  };
}
