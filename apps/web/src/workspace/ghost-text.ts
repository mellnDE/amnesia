import { ghostConsented, ghostContextEnough, type AiClientConfig } from '@vault/shared';
import { api } from '../lib/connection';
import { aiAvailable } from '../lib/ai';
import { settingsNow } from '../lib/settings';
import { readProtected, type AiLockSource } from './ai-panel';

/*
 * Writing suggestions in the editor (2.19, K9): the host side of `ghostText` (packages/editor/src/ghost-text.ts) –
 * whether they are on (admin and the personal setting), never for a protected note, and the request.
 */

let config: AiClientConfig['ghostText'] | undefined;
let loadedAt = 0;
let loading: Promise<AiClientConfig['ghostText']> | null = null;

/** The admin's switch and model (from /ai/config, kept five minutes). */
export async function ghostConfig(): Promise<AiClientConfig['ghostText']> {
  if (config !== undefined && Date.now() - loadedAt < 300_000) return config;
  loading ??= api
    .aiConfig()
    .then((c) => c.ghostText ?? null)
    .catch(() => null)
    .then((g) => {
      config = g;
      loadedAt = Date.now();
      loading = null;
      return g;
    });
  return loading;
}

/** For tests and after the admin changed the settings. */
export function forgetGhostConfig() {
  config = undefined;
  loadedAt = 0;
}

/** The user wants suggestions (personal setting, Ask AI usable). */
export const ghostWanted = () => aiAvailable() && settingsNow().editor.ghostText === true;

/** A note under any password protection (read or write, unlocked or not): its text never goes to the model. */
export function ghostBlocked(ws: AiLockSource, path: string | null): boolean {
  if (!path) return true;
  return readProtected(ws, path) || ws.lockOf(path).applying.length > 0;
}

/** Asks the server for a continuation of `before` (the note's text up to the cursor); '' on anything else. */
export async function fetchGhost(vaultId: string, path: string, before: string, signal: AbortSignal): Promise<string> {
  const ghost = await ghostConfig();
  if (!ghostContextEnough(before) || !ghost || signal.aborted) return '';
  // A service outside: only with consent to this recipient (the server checks it too, M1).
  if (!ghostConsented(ghost, settingsNow().editor.ghostCloudConsent)) return '';
  let text = '';
  try {
    for await (const ev of api.aiTransform({ action: 'continue', ghost: true, text: before, vaultId, path }, signal)) {
      if (ev.type === 'done') text = ev.text;
      else if (ev.type === 'error') return '';
    }
  } catch {
    // Rate limit, offline, switched off meanwhile: no suggestion, no message (it is only a suggestion).
    return '';
  }
  return text;
}
