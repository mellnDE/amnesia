import { createContext } from 'react';
import { create } from 'zustand';
import { courseBlockPassed, t, type CourseProgressItem } from '@vault/shared';
import { api } from '../../lib/connection';
import { toast, toastError } from '../../lib/store';

/**
 * The reader's progress in the course open now (2.26, T5): loaded once, changed here at once and sent to the server.
 * 2.27: a failed load shows an error with "Erneut versuchen" (never "nothing done"), a failed save is rolled back, a
 * reset re-mounts the lessons' blocks (`epoch`), a passed quiz marks its lesson as done (`autoDone`).
 */
interface CourseProgressState {
  vaultId: string | null;
  items: Record<string, CourseProgressItem>;
  loaded: boolean;
  /** Loading failed: the message (the view offers a retry). */
  error: string | null;
  /** Counts resets and loads: the lessons' blocks read their state anew. */
  epoch: number;
  /** A passed quiz marks the lesson as done (vault setting `course.autoDone`). */
  autoDone: boolean;
  load(vaultId: string): Promise<void>;
  setDone(path: string, done: boolean): void;
  saveBlock(path: string, block: string, state: Record<string, unknown>): void;
  reset(): Promise<boolean>;
}

const blank = (path: string): CourseProgressItem => ({ path, doneAt: null, state: {}, updatedAt: '' });

export const useCourseProgress = create<CourseProgressState>((set, get) => ({
  vaultId: null,
  items: {},
  loaded: false,
  error: null,
  epoch: 0,
  autoDone: true,
  async load(vaultId) {
    if (get().vaultId !== vaultId) set({ vaultId, items: {}, loaded: false, error: null });
    else set({ error: null });
    try {
      const list = await api.courseProgress(vaultId);
      if (get().vaultId !== vaultId) return;
      const items = Object.fromEntries(list.map((x) => [x.path, x]));
      // The blocks read their state anew only when it changed (opening the course again shows the kept one first).
      const same = get().loaded && JSON.stringify(items) === JSON.stringify(get().items);
      set({ items, loaded: true, error: null, epoch: get().epoch + (same ? 0 : 1) });
    } catch (e) {
      if (get().vaultId === vaultId && !get().loaded) set({ error: (e as Error).message || t('Fortschritt konnte nicht geladen werden') });
      else toastError(e);
    }
  },
  setDone(path, done) {
    const vaultId = get().vaultId;
    if (!vaultId) return;
    const before = get().items[path];
    const cur = before ?? blank(path);
    set({ items: { ...get().items, [path]: { ...cur, doneAt: done ? (cur.doneAt ?? new Date().toISOString()) : null } } });
    api.putCourseProgress(vaultId, { path, done }).then(
      (item) => get().vaultId === vaultId && set({ items: { ...get().items, [path]: item } }),
      (e) => {
        // Not saved: the view shows what the server has.
        if (get().vaultId === vaultId) set({ items: { ...get().items, [path]: before ?? blank(path) } });
        toastError(e);
      },
    );
  },
  saveBlock(path, block, state) {
    const vaultId = get().vaultId;
    if (!vaultId) return;
    const cur = get().items[path] ?? blank(path);
    const wasPassed = courseBlockPassed(cur.state[block] as Record<string, unknown> | undefined);
    set({ items: { ...get().items, [path]: { ...cur, state: { ...cur.state, [block]: state } } } });
    api.putCourseProgress(vaultId, { path, block, state }).catch(toastError);
    // Passed just now: the lesson is done (once; "Als nicht erledigt markieren" stays the reader's choice).
    if (get().autoDone && !wasPassed && courseBlockPassed(state) && !cur.doneAt) {
      get().setDone(path, true);
      toast(t('Bestanden – Lektion als erledigt markiert'), 'success');
    }
  },
  async reset() {
    const vaultId = get().vaultId;
    if (!vaultId) return false;
    try {
      await api.resetCourseProgress(vaultId);
    } catch (e) {
      toastError(e);
      return false;
    }
    set({ items: {}, epoch: get().epoch + 1 });
    return true;
  },
}));

/**
 * In the course view the notes' view blocks (quizzes, cards, mini apps) keep the reader's own state instead of writing
 * into the note (`useNoteViews`): `stateOf` gives it, `save` keeps it.
 */
export interface CourseReader {
  stateOf(path: string, block: string): Record<string, unknown> | undefined;
  save(path: string, block: string, state: Record<string, unknown>): void;
}

export const CourseReaderContext = createContext<CourseReader | null>(null);

export const courseReader: CourseReader = {
  stateOf: (path, block) => useCourseProgress.getState().items[path]?.state[block],
  save: (path, block, state) => useCourseProgress.getState().saveBlock(path, block, state),
};
