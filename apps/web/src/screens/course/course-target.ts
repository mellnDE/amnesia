import { useEffect, useSyncExternalStore } from 'react';
import type { CourseTargetDTO, CourseTargetInput, CourseTrackStep } from '@vault/shared';
import { api } from '../../lib/connection';
import { toastError, useApp } from '../../lib/store';

/**
 * The reader's fixed track (2.30, C) as the server computes it – one copy for the band on "Lernen", the track page,
 * the map and the end of a course. Loaded on first use and again whenever one of them shows up (progress made in a
 * course moves the track on).
 */
let state: CourseTargetDTO | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();
const set = (next: CourseTargetDTO | null) => {
  state = next;
  listeners.forEach((l) => l());
};

export function reloadCourseTarget(): Promise<void> {
  loading ??= api
    .courseTarget()
    .then(set, () => undefined)
    .finally(() => {
      loading = null;
    });
  return loading;
}

/** Another user signed in: nothing of the last one stays. */
export function resetCourseTarget() {
  set(null);
}

// Another account in this tab (like BV-01): nothing of the previous one's track stays.
let targetUser = useApp.getState?.().user?.id ?? null;
// `?.`: unit tests mock the store with `getState` only.
useApp.subscribe?.((s) => {
  const id = s.user?.id ?? null;
  if (id !== targetUser) set(null);
  targetUser = id;
});

export const setCourseTarget = (input: CourseTargetInput) => api.setCourseTarget(input).then(set, toastError);
export const clearCourseTarget = () => api.clearCourseTarget().then(() => reloadCourseTarget(), toastError);
export const skipCourseStep = (key: string, skipped = true) => api.skipCourseTargetStep(key, skipped).then(set, toastError);

/** The track; null while the first answer is on its way. */
export function useCourseTarget(): CourseTargetDTO | null {
  const value = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );
  useEffect(() => {
    void reloadCourseTarget();
  }, []);
  return value;
}

/** The step to go on with (none: no target, or the track is finished). */
export const currentStep = (t: CourseTargetDTO | null): CourseTrackStep | null => (t?.target ? (t.steps[t.current] ?? null) : null);
