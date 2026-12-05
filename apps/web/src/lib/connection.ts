import { VaultApi } from '@vault/api-client';

/**
 * Two connection modes:
 *  - "web":    the client is served by the Vault Server itself → same origin, httpOnly session cookie.
 *  - "remote": native apps (Tauri) or a client hosted elsewhere → user enters the server address,
 *              authentication with a bearer token stored on the device.
 */
export const IS_NATIVE = typeof window !== 'undefined' && ('__TAURI_INTERNALS__' in window || import.meta.env.VITE_NATIVE === '1');

export interface ServerProfile {
  url: string;
  serverName?: string;
  token: string | null;
  username?: string;
}

const PROFILES_KEY = 'vault.profiles';
const CURRENT_KEY = 'vault.currentProfile';

function readJson<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage unavailable (private mode) */
  }
}

export function loadProfiles(): ServerProfile[] {
  return readJson<ServerProfile[]>(PROFILES_KEY, []);
}

export function saveProfile(p: ServerProfile) {
  const list = loadProfiles().filter((x) => x.url !== p.url);
  list.unshift(p);
  writeJson(PROFILES_KEY, list);
  writeJson(CURRENT_KEY, p.url);
}

export function removeProfile(url: string) {
  writeJson(
    PROFILES_KEY,
    loadProfiles().filter((x) => x.url !== url),
  );
  if (readJson<string | null>(CURRENT_KEY, null) === url) writeJson(CURRENT_KEY, null);
}

export function currentProfile(): ServerProfile | null {
  const url = readJson<string | null>(CURRENT_KEY, null);
  return loadProfiles().find((p) => p.url === url) ?? null;
}

export function clearCurrentProfile() {
  writeJson(CURRENT_KEY, null);
}

/** Remote mode: native app or explicitly configured server different from the page origin. */
export function isRemoteMode(): boolean {
  return IS_NATIVE;
}

let unauthorizedHandler: (() => void) | null = null;
export function onUnauthorized(fn: () => void) {
  unauthorizedHandler = fn;
}

export function createApi(): VaultApi {
  if (!isRemoteMode()) return new VaultApi({ baseUrl: '', token: null, onUnauthorized: () => unauthorizedHandler?.() });
  const p = currentProfile();
  return new VaultApi({ baseUrl: p?.url ?? '', token: p?.token ?? null, onUnauthorized: () => unauthorizedHandler?.() });
}

export const api: VaultApi = createApi();

/** Re-points the shared api instance (remote mode, after choosing a server / logging in). */
export function useProfile(p: ServerProfile | null) {
  api.baseUrl = p?.url ?? '';
  api.token = p?.token ?? null;
}
