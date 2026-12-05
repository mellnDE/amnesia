import { api } from './connection';

/**
 * Sign-in and sign-out between the windows of this browser (Q-66). With the session cookie all tabs share one session:
 * signing in as someone else in tab B changes the cookie under tab A. Tab A must not go on as the old user (its offline
 * edits would go out under the new one) – it ends its session like after a 401. Messages carry the server, so the
 * desktop app's profiles of other servers ignore them.
 */
interface AuthMessage {
  server: string;
  user: string | null;
}

const server = () => api.baseUrl || location.origin;

let channel: BroadcastChannel | null | undefined;
function open(): BroadcastChannel | null {
  if (channel !== undefined) return channel;
  try {
    channel = new BroadcastChannel('vault-auth');
  } catch {
    channel = null;
  }
  return channel;
}

/** Tells the other windows who is signed in now (null: signed out). */
export function announceUser(userId: string | null) {
  open()?.postMessage({ server: server(), user: userId } satisfies AuthMessage);
}

/** Runs `fn` when another window of this server announces a sign-in or sign-out. */
export function onUserAnnounced(fn: (userId: string | null) => void): () => void {
  const c = open();
  if (!c) return () => {};
  const listener = (e: MessageEvent<AuthMessage>) => {
    if (e.data && e.data.server === server() && (typeof e.data.user === 'string' || e.data.user === null)) fn(e.data.user);
  };
  c.addEventListener('message', listener);
  return () => c.removeEventListener('message', listener);
}

/** What a window does when it learns who is signed in now: nothing, end its session, or start (it was signed out). */
export function reactToUser(current: string | null, announced: string | null): 'none' | 'end' | 'boot' {
  if (current) return announced === current ? 'none' : 'end';
  return announced ? 'boot' : 'none';
}
