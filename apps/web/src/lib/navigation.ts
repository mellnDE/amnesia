import type { NavTarget } from '@vault/shared';
import { api } from './connection';
import { navigate, parseRoute, routeHref, type Route } from './router';
import { settingsNow } from './settings';
import { useApp } from './store';
import { lastOpenedVault } from '../workspace/app-shortcuts';

/** Resolves a configurable NavTarget into a concrete Route, falling back gracefully when unavailable. */
export async function resolveNavTarget(target: NavTarget): Promise<Route> {
  switch (target.kind) {
    case 'home':
      return { name: 'home', spaceId: null };
    case 'space': {
      const exists = settingsNow().home.spaces.some((s) => s.id === target.spaceId);
      return exists ? { name: 'home', spaceId: target.spaceId === 'default' ? null : target.spaceId } : { name: 'home', spaceId: null };
    }
    // 2.36 A2: Ask AI and Lernen are modules; the old kinds stay readable (stored by older clients).
    case 'ai':
    case 'learn':
    case 'module': {
      // Imported lazily: the register pulls in lucide icons the router itself does not need.
      const { moduleById } = await import('../modules/registry');
      const id = target.kind === 'module' ? target.id : target.kind;
      const m = moduleById(id);
      if (m) return (await m.available(useApp.getState().user)) ? m.route : { name: 'home', spaceId: null };
      // 2.36 C: an installed module not in the last known list yet (first start of the tab): ask the server.
      // The stored list may predate a module shared a moment ago: ask the server once before falling back.
      const { refreshModules } = await import('../modules/store');
      const list = await refreshModules();
      return list?.some((x) => x.id === id) ? { name: 'module', id, path: null } : { name: 'home', spaceId: null };
    }
    case 'lastVault': {
      try {
        const last = lastOpenedVault(await api.vaults());
        if (last) {
          return last.course
            ? { name: 'course', vaultId: last.id, path: null }
            : { name: 'vault', vaultId: last.id, path: null };
        }
      } catch {
        /* fallback to home */
      }
      return { name: 'home', spaceId: null };
    }
  }
}

function sameDestination(a: Route, b: Route): boolean {
  if (a.name !== b.name) return false;
  if (a.name === 'home' && b.name === 'home') return (a.spaceId ?? null) === (b.spaceId ?? null);
  if ((a.name === 'vault' && b.name === 'vault') || (a.name === 'course' && b.name === 'course')) return a.vaultId === b.vaultId;
  return true;
}

/**
 * Unified handler for clicking the Home anchor / "Zur Startseite" in every module.
 * Includes loop protection: if the user is already on their configured home target (e.g. inside `lastVault`
 * or `Ask AI`), a second click cleanly returns to the default Startseite overview.
 */
export async function navigateHome(replace = false): Promise<void> {
  const nav = settingsNow().navigation;
  const target = nav.homeMatchesStart ? nav.startTarget : nav.homeTarget;
  const current = parseRoute(typeof location === 'undefined' ? '#/' : location.hash);
  let next = await resolveNavTarget(target);
  if (sameDestination(current, next)) {
    next = { name: 'home', spaceId: null };
  }
  navigate(next, replace);
}

/** Runs once after login / boot when the user lands on `#/`. */
export async function navigateStart(): Promise<void> {
  if (typeof location !== 'undefined' && !/^#?\/?$/.test(location.hash)) return;
  const next = await resolveNavTarget(settingsNow().navigation.startTarget);
  if (routeHref(next) !== '#/') navigate(next, true);
}

/** Opens a specific Custom Space (or the default Startseite). */
export function openSpace(spaceId: string) {
  navigate({ name: 'home', spaceId: spaceId === 'default' ? null : spaceId });
}
