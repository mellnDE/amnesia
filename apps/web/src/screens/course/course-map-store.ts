import { useEffect, useSyncExternalStore } from 'react';
import type { CourseMapDTO } from '@vault/shared';
import { api } from '../../lib/connection';
import { useApp } from '../../lib/store';
import { COURSE_MAP_CHANGED } from '../ai/store';

/**
 * The course map (`GET /courses/map`) once for all of "Lernen" (2.31, B): the map tab, the course tiles and the bar's
 * "Neuer Bereich" read the same copy. The last answer shows at once when a view comes back, a fresh one is fetched in
 * the background (the map no longer loads anew on every change to the tab "Karte"). A change by the AI
 * (`COURSE_MAP_CHANGED`) fetches again; another account in this tab empties it (like BV-01).
 */
export type CourseMapState = { map: CourseMapDTO | null; error: string | null };

let state: CourseMapState = { map: null, error: null };
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();
const set = (next: CourseMapState) => {
  state = next;
  listeners.forEach((l) => l());
};

export function reloadCourseMap(): Promise<void> {
  loading ??= api
    .courseMap()
    .then(
      (map) => set({ map, error: null }),
      // A failed refresh keeps the map that is shown; only without one the error counts.
      (e) => {
        if (!state.map) set({ map: null, error: e instanceof Error ? e.message : String(e) });
      },
    )
    .finally(() => {
      loading = null;
    });
  return loading;
}

/** Empties the copy (another user, tests). */
export function resetCourseMap() {
  loading = null;
  set({ map: null, error: null });
}

let mapUser = useApp.getState?.().user?.id ?? null;
// `?.`: unit tests mock the store with `getState` only.
useApp.subscribe?.((s) => {
  const id = s.user?.id ?? null;
  if (id !== mapUser) resetCourseMap();
  mapUser = id;
});

if (typeof window !== 'undefined') window.addEventListener(COURSE_MAP_CHANGED, () => void reloadCourseMap());

/** The map (null until the first answer) and the error of the first load; each use fetches a fresh copy. */
export function useCourseMapStore(): CourseMapState & { reload: () => Promise<void> } {
  const value = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );
  useEffect(() => {
    void reloadCourseMap();
  }, []);
  return { ...value, reload: reloadCourseMap };
}

/** The copy as it is now, without subscribing (the first render of the map: was it there already?). */
export const courseMapNow = () => state.map;
