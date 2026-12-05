import { sortAiApps, t, tx, type AiAppCategoryDTO, type AiAppDTO, type Widget, type WidgetConfig } from '@vault/shared';

/** Pure helpers of the gallery "Meine Apps" (2.20, extra 3). */

const foldSearch = (s: string) => s.toLocaleLowerCase().normalize('NFD').replace(/\p{M}/gu, '');

/** How long inputs rest before the state of an app is saved. */
export const APP_STATE_DELAY = 600;

/** The badge of an app (2.23: "Karte" everywhere, like the filter "Karten"). */
export const kindLabel = (kind: AiAppDTO['kind']) => (kind === 'ui' ? tx('KI-App', 'Karte') : t('Mini-App'));

/** 2.23: the sort orders of the gallery; pinned apps come first only in the own order (within their section). */
export type AppSort = 'custom' | 'updated' | 'name' | 'created';
export const APP_SORTS: AppSort[] = ['custom', 'updated', 'name', 'created'];
export const appSortLabel = (s: AppSort) => ({ custom: t('Eigene Reihenfolge'), updated: t('Zuletzt geändert'), name: t('Name'), created: t('Erstellt') })[s];

/** Filter by kind ("Karten", "Mini-Apps") and category ('none': "Ohne Kategorie"). */
export type AppKindFilter = 'all' | 'ui' | 'app';
export type AppCategoryFilter = 'all' | 'none' | string;

/** Sorts the apps; pinning counts only in the own order (there pinned first), not by date or name. */
export function sortApps(apps: AiAppDTO[], sort: AppSort = 'custom'): AiAppDTO[] {
  if (sort === 'custom') return sortAiApps(apps);
  const by: Record<Exclude<AppSort, 'custom'>, (a: AiAppDTO, b: AiAppDTO) => number> = {
    updated: (a, b) => b.updatedAt.localeCompare(a.updatedAt),
    created: (a, b) => b.createdAt.localeCompare(a.createdAt),
    name: (a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true }),
  };
  return [...apps].sort(by[sort]);
}

/** Apps matching the search (title, chat, kind) and the filters, in the given order. */
export function filterApps(apps: AiAppDTO[], q: string, opts: { kind?: AppKindFilter; category?: AppCategoryFilter; sort?: AppSort } = {}): AiAppDTO[] {
  const words = foldSearch(q).split(/\s+/).filter(Boolean);
  const kind = opts.kind ?? 'all';
  const cat = opts.category ?? 'all';
  const hits = apps.filter(
    (a) =>
      (kind === 'all' || a.kind === kind) &&
      (cat === 'all' || (cat === 'none' ? !a.categoryId : a.categoryId === cat)) &&
      (!words.length || words.every((w) => foldSearch(`${a.title} ${a.chatTitle ?? ''} ${kindLabel(a.kind)}`).includes(w))),
  );
  return sortApps(hits, opts.sort);
}

/** How many apps each category chip counts ('all', 'none' and the category ids). */
export function categoryCounts(apps: AiAppDTO[], categories: AiAppCategoryDTO[]): Record<string, number> {
  const known = new Set(categories.map((c) => c.id));
  const out: Record<string, number> = { all: apps.length, none: 0 };
  for (const c of categories) out[c.id] = 0;
  for (const a of apps) {
    if (a.categoryId && known.has(a.categoryId)) out[a.categoryId]++;
    else out.none++;
  }
  return out;
}

/** One section of the own order: a category (null: "Ohne Kategorie") with its apps. */
export interface AppSection {
  category: AiAppCategoryDTO | null;
  apps: AiAppDTO[];
}

/**
 * The sections of the own order: the categories in their order, then "Ohne Kategorie". Only those with apps, unless
 * `withEmpty` (no search or filter active): then empty categories stay as a section with a drop area ("Ohne
 * Kategorie" only when it has apps).
 */
export function appSections(apps: AiAppDTO[], categories: AiAppCategoryDTO[], withEmpty = false): AppSection[] {
  const known = new Set(categories.map((c) => c.id));
  const out: AppSection[] = categories.map((c) => ({ category: c, apps: apps.filter((a) => a.categoryId === c.id) }));
  out.push({ category: null, apps: apps.filter((a) => !a.categoryId || !known.has(a.categoryId)) });
  return out.filter((s) => s.apps.length || (withEmpty && s.category));
}

/** Where a dragged app lands: before/after another app, or at the end of a category (a chip or a section). */
export type AppDropTarget = { id: string; after: boolean } | { categoryId: string | null };

/**
 * The new own order after a drop (pure): `order` is all apps in the own order; the dragged one goes before/after the
 * target app (into its category) or behind the last app of the target category (an empty one: it keeps its place).
 * Null: nothing changes.
 */
export function dropOrder(order: AiAppDTO[], dragId: string, target: AppDropTarget): { ids: string[]; categoryId: string | null } | null {
  const dragged = order.find((a) => a.id === dragId);
  if (!dragged) return null;
  const rest = order.filter((a) => a.id !== dragId);
  let at: number;
  let categoryId: string | null;
  if ('id' in target) {
    if (target.id === dragId) return null;
    const i = rest.findIndex((a) => a.id === target.id);
    if (i < 0) return null;
    at = i + (target.after ? 1 : 0);
    categoryId = rest[i].categoryId ?? null;
  } else {
    categoryId = target.categoryId;
    const last = rest.map((a) => (a.categoryId ?? null) === categoryId).lastIndexOf(true);
    // Alone in its own category: it stays where it is.
    if (last < 0 && (dragged.categoryId ?? null) === categoryId) return null;
    // An empty category: the app keeps its place in the order, only its category changes.
    at = last < 0 ? order.indexOf(dragged) : last + 1;
  }
  const ids = rest.map((a) => a.id);
  ids.splice(at, 0, dragId);
  const same = ids.every((id, i) => id === order[i].id) && (dragged.categoryId ?? null) === categoryId;
  return same ? null : { ids, categoryId };
}

/**
 * Alt+↑/↓ (pure): moves an app one place within its section of the shown sections; at the edge into the neighbouring
 * section (to its end going up, its start going down; into an empty one as its only app). `order` is all apps in the
 * own order.
 */
export function keyMove(order: AiAppDTO[], sections: AppSection[], id: string, dir: -1 | 1): { ids: string[]; categoryId: string | null } | null {
  const s = sections.findIndex((x) => x.apps.some((a) => a.id === id));
  if (s < 0) return null;
  const list = sections[s].apps;
  const i = list.findIndex((a) => a.id === id);
  const next = list[i + dir];
  if (next) return dropOrder(order, id, { id: next.id, after: dir > 0 });
  const other = sections[s + dir];
  if (!other) return null;
  if (!other.apps.length) return dropOrder(order, id, { categoryId: other.category?.id ?? null });
  const edge = dir < 0 ? other.apps[other.apps.length - 1] : other.apps[0];
  return dropOrder(order, id, { id: edge.id, after: dir < 0 });
}

/** The icon a view names (`"icon": "calculator"`), without parsing the whole spec. */
export function appIcon(app: Pick<AiAppDTO, 'kind' | 'source'>): string | null {
  if (app.kind !== 'ui') return null;
  return /"icon"\s*:\s*"([a-z]+)"/.exec(app.source.slice(0, 4000))?.[1] ?? null;
}

/** Whether the start page shows a widget of the app. */
export const onHome = (widgets: Widget[], appId: string) => widgets.some((w) => w.type === 'aiApp' && (w.config as WidgetConfig<'aiApp'>).appId === appId);

/**
 * Saves a state a moment after the last change (`save`); `flush` sends a pending one at once (leaving the page),
 * `cancel` drops it.
 * Pure timer logic: `send` does the request.
 */
export function stateSaver(send: (state: Record<string, unknown> | null) => void, delay = APP_STATE_DELAY) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: { state: Record<string, unknown> | null } | null = null;
  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (pending) send(pending.state);
    pending = null;
  };
  return {
    save(state: Record<string, unknown> | null) {
      pending = { state };
      if (timer) clearTimeout(timer);
      timer = setTimeout(flush, delay);
    },
    flush,
    /** Drops a pending state (the app was reset). */
    cancel() {
      if (timer) clearTimeout(timer);
      timer = null;
      pending = null;
    },
  };
}
