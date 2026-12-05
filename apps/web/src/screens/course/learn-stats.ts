import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { LearnStatsDTO } from '@vault/shared';
import { api } from '../../lib/connection';
import { useSettings } from '../../lib/settings';
import { useApp } from '../../lib/store';

export const useGame = () => useSettings((s) => s.settings.appearance.courseGame) !== false;

let shared: LearnStatsDTO | null = null;
let sharedFailed = false;
let sharedLoading: Promise<void> | null = null;
const sharedListeners = new Set<() => void>();
const setShared = (v: LearnStatsDTO | null, failed = false) => {
  shared = v;
  sharedFailed = failed;
  sharedListeners.forEach((l) => l());
};

export function reloadLearnStats(): Promise<void> {
  sharedLoading ??= api
    .learnStats()
    .then(
      (v) => setShared(v),
      () => {
        if (!shared) setShared(null, true);
      },
    )
    .finally(() => {
      sharedLoading = null;
    });
  return sharedLoading;
}

let statsUser = useApp.getState?.().user?.id ?? null;
useApp.subscribe?.((st) => {
  const id = st.user?.id ?? null;
  if (id !== statsUser) setShared(null);
  statsUser = id;
});

const sharedSnapshot = () => (sharedFailed ? 'failed' : shared);

/** The reader's XP, streak and what is due; `vault`: with that course's numbers (its own request). */
export function useLearnStats(vault?: string): { stats: LearnStatsDTO | null; failed: boolean; reload: () => void } {
  const [own, setOwn] = useState<LearnStatsDTO | null>(null);
  const all = useSyncExternalStore(
    (l) => {
      sharedListeners.add(l);
      return () => sharedListeners.delete(l);
    },
    sharedSnapshot,
  );
  const reload = useCallback(() => {
    if (vault) api.learnStats(vault).then(setOwn, () => undefined);
    else void reloadLearnStats();
  }, [vault]);
  useEffect(reload, [reload]);
  if (vault) return { stats: own, failed: false, reload };
  return { stats: all === 'failed' ? null : all, failed: all === 'failed', reload };
}
