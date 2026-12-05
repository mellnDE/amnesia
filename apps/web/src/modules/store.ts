/**
 * 2.36 A1: which modules the signed-in user may see – the server's answer (`GET /api/v1/modules`), kept here so the
 * pill, the start target and the add menus all read one list instead of guessing on their own (Sonnet R4-01).
 *
 * Stale-while-revalidate: the last answer (memory, then sessionStorage per user) is shown at once and asked again when
 * a top bar mounts, the tab comes back into focus, Ask AI is switched on or off, or a course is made or removed.
 * Before the very first answer `knownModules()` is null – callers then use their own cheap guess (no flicker, no
 * "Lernen" button popping away), and `moduleVisible()` waits for the answer instead of saying no.
 */
import { useSyncExternalStore } from 'react';
import type { ModuleInfo } from '@vault/shared';
import { api } from '../lib/connection';
import { useApp } from '../lib/store';

let list: readonly ModuleInfo[] | null = null;
let listUser: string | null = null;
let inflight: Promise<readonly ModuleInfo[] | null> | null = null;
/** When the list was last answered (ms); a mounting pill asks again only when it is older than MAX_AGE (Sonnet A-02). */
let answeredAt = 0;
const MAX_AGE = 30_000;
const listeners = new Set<() => void>();

const storeKey = (userId: string) => `vault.modules.${userId}`;

function emit() {
  for (const l of listeners) l();
}

/** Drops what belongs to another user (sign-out, switch) and takes the stored answer of this one. */
function syncUser(): string | null {
  const id = useApp.getState().user?.id ?? null;
  if (id === listUser) return id;
  // Signed out: the stored list of the one before goes with them (Sonnet A-08).
  if (!id && listUser) {
    try {
      sessionStorage.removeItem(storeKey(listUser));
    } catch {
      /* blocked: gone with the tab */
    }
  }
  listUser = id;
  answeredAt = 0;
  list = null;
  inflight = null;
  if (id) {
    try {
      const raw = sessionStorage.getItem(storeKey(id));
      const parsed = raw ? JSON.parse(raw) : null;
      if (Array.isArray(parsed)) list = parsed as ModuleInfo[];
    } catch {
      /* private mode or broken: ask the server */
    }
  }
  return id;
}

/** The last known list, or null before the first answer. */
export function knownModules(): readonly ModuleInfo[] | null {
  syncUser();
  return list;
}

/** Whether a module is known to be visible: true/false from the last answer, null when not asked yet. */
export function moduleKnown(id: string): boolean | null {
  const l = knownModules();
  return l ? l.some((m) => m.id === id) : null;
}

/**
 * Asks the server again (one request at a time). Keeps the old list when offline. `ifOlder`: only when the last answer
 * is older than 30 s (a pill mounting on every screen change). An unchanged answer keeps the same list (no re-render).
 */
export function refreshModules(opts: { ifOlder?: boolean } = {}): Promise<readonly ModuleInfo[] | null> {
  const userId = syncUser();
  if (!userId) return Promise.resolve(null);
  if (inflight) return inflight;
  if (opts.ifOlder && list && Date.now() - answeredAt < MAX_AGE) return Promise.resolve(list);
  const p = api.modules().then(
    (r) => {
      if (listUser !== userId) return list;
      answeredAt = Date.now();
      if (list && JSON.stringify(list) === JSON.stringify(r.modules)) return list;
      list = r.modules;
      try {
        sessionStorage.setItem(storeKey(userId), JSON.stringify(r.modules));
      } catch {
        /* storage full or blocked: memory is enough */
      }
      emit();
      return list;
    },
    () => list,
  );
  inflight = p;
  void p.finally(() => {
    if (inflight === p) inflight = null;
  });
  return p;
}

/** For the start target and `#/m/<id>`: the known answer, or the server's when nothing is known yet. */
export async function moduleVisible(id: string): Promise<boolean> {
  const known = moduleKnown(id);
  if (known !== null) return known;
  let l = await refreshModules();
  // A failed first answer (a short network hiccup at the start) is tried once more before saying no (Sonnet A-03).
  if (!l) {
    await new Promise((r) => setTimeout(r, 2000));
    l = await refreshModules();
  }
  return !!l?.some((m) => m.id === id);
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

/** The list as a hook (null before the first answer). */
export function useModuleList(): readonly ModuleInfo[] | null {
  return useSyncExternalStore(subscribe, knownModules, knownModules);
}

// Ask again when the tab comes back (a course made on another device) and when Ask AI is switched on or off.
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && useApp.getState().user) void refreshModules();
  });
  // Opening a course while "Lernen" is not offered (a course just made or shared, the list up to 30 s old): ask now, so
  // the area appears with its count right away (E2E pack2290-learn).
  window.addEventListener('hashchange', () => {
    if (/^#\/(kurs|lernpfad)\//.test(location.hash) && moduleKnown('learn') === false && useApp.getState().user) void refreshModules();
  });
  let aiWas = useApp.getState().info?.aiEnabled;
  let userWas = useApp.getState().user?.id;
  useApp.subscribe((st) => {
    const ai = st.info?.aiEnabled;
    const uid = st.user?.id;
    if (uid !== userWas) {
      userWas = uid;
      aiWas = ai;
      syncUser();
      emit();
      if (uid) void refreshModules();
      return;
    }
    if (ai !== aiWas) {
      aiWas = ai;
      if (uid) void refreshModules();
    }
  });
}
