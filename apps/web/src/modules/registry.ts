/**
 * 2.35 M1: the module register of the web app. The area pill (AppTopbar), the screen switch (App, via ./screens) and
 * the address `#/m/<id>` take the built-in modules from here instead of hard-wired lists. The manifests themselves
 * (id, name, icon, order, rights) come from `@vault/shared` (BUILTIN_MODULES) – the same list the server answers on
 * `GET /api/v1/modules`. This file holds only what the shell needs (no screens), so the router and the navigation can
 * import it without pulling in the screens (those are in ./screens.tsx).
 */
import { useEffect, useMemo, useState } from 'react';
import { GraduationCap, Home, MessageSquare, type LucideIcon } from 'lucide-react';
import { BUILTIN_MODULES, can, getLanguage, t, type ModuleCommandInfo, type ModuleInfo, type ModuleManifest, type UserDTO } from '@vault/shared';
import { useAiAvailable } from '../lib/ai';
import { api } from '../lib/connection';
import { navigate, type Route } from '../lib/router';
import { toast, toastError } from '../lib/store';
import { safeModulePath } from './frame-host';
import { moduleIcon } from './icons';
import { knownModules, moduleVisible, refreshModules, useModuleList } from './store';

export interface ModuleState {
  /** Shown in the pill and reachable at all. */
  available: boolean;
  /** A small count on the pill entry (e.g. cards due), 0 = none. */
  badge?: number;
  /** Tooltip / accessible name when it differs from the name (e.g. with the count). */
  title?: string;
}

export interface ModuleDef {
  manifest: ModuleManifest;
  icon: LucideIcon;
  /** Name in the current language. */
  label(): string;
  /** Where the pill entry leads. */
  route: Route;
  /** Hotkey id that opens the module (shown in the tooltip). */
  hotkey?: string;
  /** The entry is the active one for this route. */
  match(route: Route): boolean;
  /** Availability for the signed-in user without hooks (start target, `#/m/<id>`): the server's list (./store). */
  available(user: UserDTO | null): Promise<boolean>;
  /**
   * The same as a hook for the pill (refreshes counts). AppTopbar calls it for every module in the fixed order of
   * MODULES, so it must call the same hooks every time (rules of hooks – never return early before a hook).
   */
  useModuleState(user: UserDTO | null): ModuleState;
  /** 2.36 C: an installed module (its page runs in a sandboxed frame); its info from `GET /modules`. */
  installed?: ModuleInfo;
  /** Has an entry in the pill (installed modules only with `nav` in their manifest). */
  inPill: boolean;
}

/** Cached due count for the Lernen entry, so switching routes never flickers or shifts the layout. */
let cachedDue = 0;

function useLearnDue(enabled: boolean): number {
  const [due, setDue] = useState(cachedDue);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    api.learnStats().then(
      (s) => {
        cachedDue = s.due;
        if (live) setDue(s.due);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [enabled]);
  return due;
}

/**
 * Visible per the server's list (2.36 A1). Before the first answer the module's own cheap guess holds, so the pill
 * neither flickers nor jumps. Asks the server again whenever a pill mounts (a course made meanwhile appears then).
 */
function useServerVisible(id: string, guess: boolean): boolean {
  const list = useModuleList();
  useEffect(() => {
    void refreshModules({ ifOlder: true });
  }, []);
  return list ? list.some((m) => m.id === id) : guess;
}

const manifest = (id: string): ModuleManifest => {
  const m = BUILTIN_MODULES.find((x) => x.id === id);
  if (!m) throw new Error(`unknown built-in module ${id}`);
  return m;
};

const BUILTIN: ModuleDef[] = [
  {
    manifest: manifest('home'),
    icon: Home,
    label: () => t('Start'),
    route: { name: 'home', spaceId: null },
    match: (r) => r.name === 'home',
    available: async () => true,
    useModuleState: () => ({ available: true, title: t('Startseite') }),
    inPill: true,
  },
  {
    manifest: manifest('ai'),
    icon: MessageSquare,
    label: () => t('Ask AI'),
    route: { name: 'ai', chatId: null },
    hotkey: 'ai.open',
    match: (r) => r.name === 'ai',
    available: () => moduleVisible('ai'),
    useModuleState(user) {
      const guess = useAiAvailable() && can(user, 'ai.use');
      return { available: useServerVisible('ai', guess) };
    },
    inPill: true,
  },
  {
    manifest: manifest('learn'),
    icon: GraduationCap,
    label: () => t('Lernen'),
    route: { name: 'learn' },
    match: (r) => r.name === 'learn' || r.name === 'courses' || r.name === 'practice' || r.name === 'course',
    // Unknown right after a reload: moduleVisible waits for the server instead of refusing (Sonnet M1-01).
    available: () => moduleVisible('learn'),
    useModuleState() {
      const has = useServerVisible('learn', false);
      const due = useLearnDue(has);
      return { available: has, badge: due, title: due ? t('Lernen – {n} zum Üben fällig', { n: due }) : undefined };
    },
    inPill: true,
  },
];

export const MODULES: readonly ModuleDef[] = [...BUILTIN].sort((a, b) => (a.manifest.nav?.order ?? 0) - (b.manifest.nav?.order ?? 0));

/* ---------------- 2.36 C4: installed modules (from the server's list) ---------------- */

const installedCache = new Map<string, { key: string; def: ModuleDef }>();

/** The register entry of an installed module; the same object while its info does not change (stable for React). */
export function installedDef(info: ModuleInfo): ModuleDef {
  const key = JSON.stringify(info);
  const hit = installedCache.get(info.id);
  if (hit?.key === key) return hit.def;
  const def: ModuleDef = {
    manifest: { id: info.id, version: info.version, apiVersion: 1, name: info.name, icon: info.icon, ...(info.order !== null ? { nav: { order: info.order } } : {}), ...(info.i18n ? { i18n: info.i18n } : {}) },
    icon: moduleIcon(info.icon),
    label: () => info.i18n?.[getLanguage()]?.name ?? info.name,
    route: { name: 'module', id: info.id, path: null },
    match: (r) => r.name === 'module' && r.id === info.id,
    available: () => moduleVisible(info.id),
    // Never called by the pill (its list changes at run time – no hooks there, Sonnet C-08): the server's list says it.
    useModuleState: () => ({ available: true }),
    installed: info,
    inPill: info.order !== null,
  };
  installedCache.set(info.id, { key, def });
  return def;
}

/** Built-in and installed modules in pill order (installed ones after built-ins of the same order). */
export function allModules(list: readonly ModuleInfo[] | null): ModuleDef[] {
  const installed = (list ?? []).filter((m) => !m.builtin && !moduleByIdBuiltin(m.id)).map(installedDef);
  return [...MODULES, ...installed].sort((a, b) => (a.manifest.nav?.order ?? 1000) - (b.manifest.nav?.order ?? 1000));
}

/** As a hook: follows the server's list. */
export function useModuleDefs(): readonly ModuleDef[] {
  const list = useModuleList();
  return useMemo(() => allModules(list), [list]);
}

function moduleByIdBuiltin(id: string): ModuleDef | undefined {
  return MODULES.find((m) => m.manifest.id === id);
}

/** A built-in module, or an installed one the last answer of the server lists. */
export function moduleById(id: string): ModuleDef | undefined {
  const b = moduleByIdBuiltin(id);
  if (b) return b;
  const info = knownModules()?.find((m) => m.id === id && !m.builtin);
  return info ? installedDef(info) : undefined;
}

/** The module whose pill entry is active for a route (null: a page outside the modules, e.g. a vault or the admin). */
export function moduleForRoute(route: Route): ModuleDef | null {
  if (route.name === 'module') return moduleById(route.id) ?? null;
  // Built-in ones only: an installed module matches `module` routes alone (above).
  return MODULES.find((m) => m.match(route)) ?? null;
}

/** The pill shows this many entries on phones; further ones go into a "Mehr" menu. */
export const PILL_MOBILE_MAX = 3;

/** Splits the available entries into those in the pill and those in the "Mehr" menu (phones only). */
export function pillEntries<T>(available: readonly T[]): { pill: readonly T[]; more: readonly T[] } {
  return available.length > PILL_MOBILE_MAX + 1 ? { pill: available.slice(0, PILL_MOBILE_MAX), more: available.slice(PILL_MOBILE_MAX) } : { pill: available, more: [] };
}

/**
 * 2.36 A4: the pill entries in the user's order, without the ones they hid. Ids missing from `order` keep their
 * manifest order after the listed ones; "home" can never be hidden (the way back), nor `keep` – the module the user is
 * on right now, so the pill still shows where they are (Sonnet A-05).
 */
export function arrangeModules<T>(items: readonly T[], idOf: (item: T) => string, order: readonly string[], hidden: readonly string[], keep: string | null = null): T[] {
  const rank = (id: string) => {
    const i = order.indexOf(id);
    return i < 0 ? order.length : i;
  };
  return items
    .map((item, i) => ({ item, i, id: idOf(item) }))
    .filter((x) => x.id === 'home' || x.id === keep || !hidden.includes(x.id))
    .sort((a, b) => rank(a.id) - rank(b.id) || a.i - b.i)
    .map((x) => x.item);
}

/**
 * 2.36 A4: moves a module one place up or down among the `visible` ones and writes the whole order, so ids that are
 * not visible right now (Lernen without a course) keep their place (Sonnet A-04).
 */
export function moveModule(order: readonly string[], visible: readonly string[], id: string, by: -1 | 1): string[] {
  const all = [...new Set(order)];
  for (const v of visible) if (!all.includes(v)) all.push(v);
  // The visible ones in their current (arranged) order, placed into the slots they hold in `all`.
  const slots = all.map((x, i) => (visible.includes(x) ? i : -1)).filter((i) => i >= 0);
  const vis = [...visible];
  const i = vis.indexOf(id);
  const j = i + by;
  if (i < 0 || j < 0 || j >= vis.length) return all;
  [vis[i], vis[j]] = [vis[j], vis[i]];
  slots.forEach((slot, k) => {
    all[slot] = vis[k];
  });
  return all;
}

/* ---------------- 2.37: module commands ---------------- */

export interface ModuleCommandEntry {
  id: string;
  moduleId: string;
  moduleName: string;
  title: string;
  /** Prefixed `<Module>: <Command>` to prevent spoofing built-in commands. */
  name: string;
  icon: string;
  scope: 'global' | 'vault';
  action: ModuleCommandInfo['action'];
  run: () => void;
}

export async function executeModuleCommand(moduleId: string, label: string, action: ModuleCommandInfo['action']): Promise<void> {
  if (action.type === 'route') {
    const safe = safeModulePath(action.path);
    navigate({ name: 'module', id: moduleId, path: safe || null });
    return;
  }
  try {
    const res = (await api.moduleHost(moduleId, 'backend.call', { method: action.method })) as { message?: string; navigate?: string } | null;
    if (res && typeof res === 'object') {
      if (typeof res.navigate === 'string') {
        const safe = safeModulePath(res.navigate);
        navigate({ name: 'module', id: moduleId, path: safe || null });
      }
      if (typeof res.message === 'string' && res.message) {
        toast(res.message, 'success');
        return;
      }
    }
    toast(t('„{name}“ ausgeführt', { name: label }), 'success');
  } catch (e) {
    toastError(e);
  }
}

/** Collects visible installed modules' commands with `<Module>: <Command>` anti-spoofing prefix. */
export function moduleCommands(
  modules: readonly ModuleInfo[] | null | undefined,
  opts: { scope?: 'global' | 'vault' | 'all'; lang?: string } = {},
): ModuleCommandEntry[] {
  if (!modules?.length) return [];
  const lang = opts.lang ?? getLanguage();
  const scope = opts.scope ?? 'all';
  const out: ModuleCommandEntry[] = [];
  for (const m of modules) {
    if (m.builtin || !m.commands?.length) continue;
    const moduleName = m.i18n?.[lang]?.name ?? m.name;
    for (const cmd of m.commands) {
      const cmdScope = cmd.scope ?? 'global';
      if (scope !== 'all' && cmdScope !== scope) continue;
      const title = cmd.i18n?.[lang]?.title ?? cmd.title;
      const name = `${moduleName}: ${title}`;
      out.push({
        id: `module.${m.id}.${cmd.id}`,
        moduleId: m.id,
        moduleName,
        title,
        name,
        icon: cmd.icon ?? m.icon,
        scope: cmdScope,
        action: cmd.action,
        run: () => void executeModuleCommand(m.id, name, cmd.action),
      });
    }
  }
  return out;
}
