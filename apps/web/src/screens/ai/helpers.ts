import { create } from 'zustand';
import type { AiHelperDTO } from '@vault/shared';
import { api } from '../../lib/connection';
import { useApp } from '../../lib/store';

/**
 * The user's helper profiles (2.32, F) for the settings page, the "@" menu of the input and the folder settings. Loaded
 * once per session and again after every change made here.
 */
export const useAiHelpers = create<{ helpers: AiHelperDTO[]; loaded: boolean }>(() => ({ helpers: [], loaded: false }));

let loading: Promise<void> | null = null;

export function loadAiHelpers(force = false): Promise<void> {
  if (!force && (useAiHelpers.getState().loaded || loading)) return loading ?? Promise.resolve();
  loading = api
    .aiHelpers()
    .then((helpers) => useAiHelpers.setState({ helpers, loaded: true }))
    .catch(() => useAiHelpers.setState({ loaded: true }))
    .finally(() => {
      loading = null;
    });
  return loading;
}

/** Forgets the list (sign-out, another user). */
export function resetAiHelpers() {
  useAiHelpers.setState({ helpers: [], loaded: false });
}

/** One "@Name" of a known helper in a text: where it is (the "@" included) and which helper it names. */
export interface HelperMention {
  from: number;
  to: number;
  helper: AiHelperDTO;
}

/**
 * The "@Name" mentions of known helpers in a text (2.32, F-16): "@" at the start or after a blank or an opening sign,
 * the whole name (any case), then the end or a sign that is no part of a name. For the highlight in the input and the
 * chip in the sent question; unknown names stay text.
 */
export function helperMentions(text: string, helpers: readonly AiHelperDTO[]): HelperMention[] {
  if (!helpers.length || !text.includes('@')) return [];
  const byName = new Map(helpers.map((h) => [h.name.toLocaleLowerCase(), h]));
  const out: HelperMention[] = [];
  for (const m of text.matchAll(/(^|[\s([{"'„“«])@([\p{L}\p{N}_-]{1,32})(?![\p{L}\p{N}_-])/gu)) {
    const helper = byName.get(m[2].toLocaleLowerCase());
    if (!helper) continue;
    const from = m.index! + m[1].length;
    out.push({ from, to: from + 1 + m[2].length, helper });
  }
  return out;
}

/** Helpers whose name starts with (or holds) the query, those starting with it first. */
export function matchHelpers(helpers: AiHelperDTO[], query: string): AiHelperDTO[] {
  const q = query.toLocaleLowerCase();
  const usable = helpers.filter((h) => h.usable);
  return [...usable.filter((h) => h.name.toLocaleLowerCase().startsWith(q)), ...usable.filter((h) => !h.name.toLocaleLowerCase().startsWith(q) && h.name.toLocaleLowerCase().includes(q))];
}

// Another user (sign-out, switching profiles): their list is loaded anew, nothing of the one before stays.
// (`?.`: unit tests rebuild `useApp` with `getState` only, S-206.)
useApp.subscribe?.((s, prev) => {
  if (s.user?.id !== prev.user?.id) resetAiHelpers();
});
