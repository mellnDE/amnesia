import { t } from '@vault/shared';

/**
 * Tabs that show a view of the vault instead of a file (2.19: the task overview; 2.20: the graph view; 2.21: the index). Their path
 * starts with ":" – a character no file name may hold (FORBIDDEN_NAME_CHARS) –, so it can never meet a real file, and
 * the address (`#/vault/<id>/%3Atasks`), the tab list, its history and "Geschlossenen Tab wiederherstellen" work as for
 * files.
 */
export const TASKS_VIEW = ':tasks';
export const GRAPH_VIEW = ':graph';
/** 2.21: the index – the whole vault as a table of contents. */
export const INDEX_VIEW = ':index';

const VIEW_PATHS = new Set([TASKS_VIEW, GRAPH_VIEW, INDEX_VIEW]);

/** A tab path that is one of the views (unknown ":…" paths are not: an old address of a view that went away). */
export const isViewPath = (path: string | null | undefined): path is string => !!path && VIEW_PATHS.has(path);

/** Title of a view tab (tab bar, page title). */
export function viewTitle(path: string): string {
  if (path === TASKS_VIEW) return t('Aufgaben');
  if (path === GRAPH_VIEW) return t('Graph');
  if (path === INDEX_VIEW) return t('Index');
  return path.slice(1);
}
