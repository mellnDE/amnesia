import { foldText, type TaskDTO, type TaskListDTO, type TaskSort, type TaskStatusFilter } from '@vault/shared';
import type { Database } from '../db.js';
import type { Hidden } from './indexer.js';

/** Most tasks one answer lists (the counts are complete). */
export const MAX_TASKS = 5000;

export interface TaskQuery {
  status: TaskStatusFilter;
  sort: TaskSort;
  /** Words that must all appear in the task's text, its note's path or its tags (folded like the search). */
  q?: string;
  limit?: number;
}

type Row = { path: string; line: number; status: string; done: number; text: string; due: string | null; tags: string };

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/**
 * The task rows of a vault in note order (path collated like the file tree, numbers by value; then line), cached per
 * index version: a list asked for again (filter, search, polling) reads nothing; after a change the rows are read
 * again, the path order is reused while the notes with tasks stay the same (typing changes no path).
 */
interface Cached {
  version: number;
  rows: Row[];
  /** Notes with tasks in order (reused as long as the set of paths does not change). */
  order: Map<string, number>;
}
/** Per owner (the indexer whose versions they are: two indexers never share rows), per vault. */
const caches = new WeakMap<object, Map<string, Cached>>();
const CACHED_VAULTS = 8;

/** Where cached rows belong: the indexer that counts the versions, and its version of the vault. */
export interface TaskCacheKey {
  owner: object;
  version: number;
}

function rowsOf(db: Database, vaultId: string, key: TaskCacheKey | undefined): Row[] {
  let cache = key ? caches.get(key.owner) : undefined;
  if (key && !cache) caches.set(key.owner, (cache = new Map()));
  const hit = cache?.get(vaultId);
  if (key && hit?.version === key.version) return hit.rows;
  // In the order of the primary key (path, line): each note's tasks come as one run, in line order.
  const read = db.all<Row>('SELECT path, line, status, done, text, due, tags FROM note_tasks WHERE vault_id = ? ORDER BY path, line', vaultId);
  const runs = new Map<string, Row[]>();
  for (const r of read) {
    const run = runs.get(r.path);
    if (run) run.push(r);
    else runs.set(r.path, [r]);
  }
  let order = hit?.order;
  if (!order || order.size !== runs.size || [...runs.keys()].some((p) => !order!.has(p))) {
    order = new Map([...runs.keys()].sort(collator.compare).map((p, i) => [p, i]));
  }
  const rows: Row[] = [];
  for (const p of order.keys()) for (const r of runs.get(p)!) rows.push(r);
  if (key && cache) {
    cache.delete(vaultId);
    cache.set(vaultId, { version: key.version, rows, order });
    if (cache.size > CACHED_VAULTS) cache.delete(cache.keys().next().value!);
  }
  return rows;
}

/**
 * The tasks of a vault from the index (2.19, U-T): read-locked notes left out, filtered by state and search, sorted by
 * note (path, then line) or by due date (dated ones first, earliest first; then by note). `cache`: the indexer and its
 * version of the vault (rows cached while it stays the same); without it the rows are read every time.
 */
export function queryTasks(db: Database, vaultId: string, query: TaskQuery, hidden: Hidden, cache?: TaskCacheKey): TaskListDTO {
  const limit = Math.max(1, Math.min(query.limit ?? 1000, MAX_TASKS));
  const words = query.q ? foldText(query.q).split(/\s+/).map((w) => w.replace(/^#/, '')).filter(Boolean).slice(0, 20) : [];
  // Hidden decided once per note, not per task.
  let lastPath = '';
  let lastHidden = false;
  const counts = { open: 0, done: 0 };
  const kept: Row[] = [];
  for (const r of rowsOf(db, vaultId, cache)) {
    if (r.path !== lastPath) {
      lastPath = r.path;
      lastHidden = hidden(r.path);
    }
    if (lastHidden) continue;
    if (words.length) {
      const hay = foldText(r.text + '\n' + r.path + '\n' + r.tags);
      if (!words.every((w) => hay.includes(w))) continue;
    }
    if (r.done) counts.done++;
    else counts.open++;
    if (query.status === 'all' || (query.status === 'done') === !!r.done) kept.push(r);
  }
  // Stable: tasks on the same day (and those without one) stay in note order.
  if (query.sort === 'due') kept.sort((a, b) => (a.due === b.due ? 0 : !a.due ? 1 : !b.due ? -1 : a.due < b.due ? -1 : 1));
  const tasks: TaskDTO[] = kept.slice(0, limit).map((r) => ({ path: r.path, line: r.line, status: r.status, text: r.text, due: r.due, tags: parseTags(r.tags) }));
  return { tasks, counts, total: kept.length };
}

function parseTags(json: string): string[] {
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
