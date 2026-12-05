import { can } from '@vault/shared';
import { api } from './connection';
import { useApp } from './store';

/** Ask AI is switched on by the admin (with a model) and the user has the right to use it. */
export function aiAvailable(): boolean {
  const { user, info } = useApp.getState();
  return !!info?.aiEnabled && can(user, 'ai.use');
}

export function useAiAvailable(): boolean {
  const user = useApp((s) => s.user);
  const enabled = useApp((s) => !!s.info?.aiEnabled);
  return enabled && can(user, 'ai.use');
}

/** Loads the server info again (Ask AI switched on or off by the admin since the app started). */
export async function refreshInfo() {
  try {
    const info = await api.info();
    const cur = useApp.getState().info;
    if (!cur || cur.aiEnabled !== info.aiEnabled) useApp.getState().setInfo(info);
  } catch {
    // offline: keep what is known
  }
}
