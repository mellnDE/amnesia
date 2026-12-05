import { isTaskDone, locateTask, taskKind, toggledStatus } from '@vault/markdown';
import { foldText, locale, t, type TaskDTO, type TaskListDTO, type TaskSort, type TaskStatusFilter } from '@vault/shared';
import { zonedParts } from '../lib/time';

/* Logic of the task overview (2.19, U-T): groups, due labels, the change a click makes. No DOM. */

export interface TaskGroup {
  key: string;
  title: string;
  /** The note of a group by note (click opens it). */
  path?: string;
  /** Date group of tasks that are overdue. */
  overdue?: boolean;
  tasks: TaskDTO[];
}

/** Today as `YYYY-MM-DD` in the interface time zone. */
export function todayIso(now: Date = new Date()): string {
  const p = zonedParts(now);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/** `YYYY-MM-DD` shifted by `days` (calendar days, no time zone involved). */
export function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

/** Name of a note in the list: path without `.md`, folders as "Ordner / Notiz" (like the preview's breadcrumbs). */
export const noteLabel = (path: string) => path.replace(/\.md$/i, '').split('/').join(' / ');

const dateFormat = (opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale(), { ...opts, timeZone: 'UTC' });
const isoDate = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12));
};

/** Short label of a due date: today, tomorrow, yesterday, else "2. Nov." (with the year outside the current one). */
export function dueLabel(due: string, today: string): string {
  if (due === today) return t('heute');
  if (due === addDays(today, 1)) return t('morgen');
  if (due === addDays(today, -1)) return t('gestern');
  const sameYear = due.slice(0, 4) === today.slice(0, 4);
  return dateFormat(sameYear ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' }).format(isoDate(due));
}

/** Open and due before today. */
export const isOverdue = (task: Pick<TaskDTO, 'due' | 'status'>, today: string) => !!task.due && task.due < today && !isTaskDone(task.status);

/**
 * Groups of the list in the order the server sorted the tasks: by note (one group per note), or by due date
 * (overdue ones together, then each day – today and tomorrow by name –, then the tasks without a date).
 */
export function groupTasks(tasks: readonly TaskDTO[], sort: TaskSort, today: string): TaskGroup[] {
  const groups: TaskGroup[] = [];
  const byKey = new Map<string, TaskGroup>();
  const add = (key: string, make: () => Omit<TaskGroup, 'key' | 'tasks'>, task: TaskDTO) => {
    let g = byKey.get(key);
    if (!g) {
      g = { key, ...make(), tasks: [] };
      byKey.set(key, g);
      groups.push(g);
    }
    g.tasks.push(task);
  };
  for (const task of tasks) {
    if (sort === 'note') add('n:' + task.path, () => ({ title: noteLabel(task.path), path: task.path }), task);
    else if (!task.due) add('none', () => ({ title: t('Ohne Datum') }), task);
    else if (task.due < today) add('over', () => ({ title: t('Überfällig'), overdue: true }), task);
    else
      add('d:' + task.due, () => {
        const day = task.due!;
        const name = day === today ? t('Heute') : day === addDays(today, 1) ? t('Morgen') : dateFormat({ weekday: 'long', day: 'numeric', month: 'long', ...(day.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' }) }).format(isoDate(day));
        return { title: name };
      }, task);
  }
  // Without a date at the end (the server sorts them last already; overdue ones first).
  return groups.sort((a, b) => rank(a) - rank(b));
}
const rank = (g: TaskGroup) => (g.key === 'over' ? 0 : g.key === 'none' ? 2 : 1);

/** Label of a status other than open and done (shown next to the text). */
export function statusLabel(status: string): string | null {
  switch (taskKind(status)) {
    case 'progress':
      return t('In Arbeit');
    case 'cancelled':
      return t('Abgebrochen');
    case 'done':
      return null;
    default:
      return status === ' ' ? null : `[${status}]`;
  }
}

/**
 * The change a click on a task makes in the note's current text: the box found on its line (or where the task moved),
 * the character it gets. Null when the task is gone (changed meanwhile) or already in the wanted state (ticked
 * elsewhere at the same time) – then nothing is written.
 */
export function taskToggleChange(text: string, task: Pick<TaskDTO, 'line' | 'text' | 'status'>): { offset: number; insert: string } | null {
  const want = toggledStatus(task.status);
  const at = locateTask(text, task);
  if (!at) return null;
  if (isTaskDone(at.status) === isTaskDone(want)) return null;
  return { offset: at.offset, insert: want };
}

/** The list with one task's status changed (shown at once, before the index follows). */
export function withStatus(tasks: readonly TaskDTO[], task: Pick<TaskDTO, 'path' | 'line'>, status: string): TaskDTO[] {
  return tasks.map((x) => (x.path === task.path && x.line === task.line ? { ...x, status } : x));
}

/**
 * A tick (or untick) the server's index may not have yet (2.19.1, B-3): the note is written at once, the index follows a
 * few seconds later. Until then every list from the server (another filter, the reload after the change) still has the
 * old state; the change is laid over it until the server shows it or `until` has passed.
 */
export interface PendingTask {
  /** The task as listed when it was clicked. */
  task: TaskDTO;
  /** The status written into the note. */
  status: string;
  /** Time (ms) after which it is dropped, shown by the server or not. */
  until: number;
}

/** How long a tick waits for the index at most, and the pause before the list asks again while it has not. */
export const PENDING_MS = 12_000;
export const PENDING_RELOAD_MS = 2000;

export const pendingKey = (task: Pick<TaskDTO, 'path' | 'line'>) => `${task.path}\0${task.line}`;

const pathOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
/** The server's order (services/tasks.ts): note (path like the file tree, then line); by date the dated ones first. */
function taskOrder(sort: TaskSort, a: TaskDTO, b: TaskDTO): number {
  if (sort === 'due' && a.due !== b.due) return !a.due ? 1 : !b.due ? -1 : a.due < b.due ? -1 : 1;
  return pathOrder.compare(a.path, b.path) || a.line - b.line;
}

/** The server's search (services/tasks.ts): every word in the text, the note's path or the tags. */
function matchesSearch(task: TaskDTO, q: string): boolean {
  const words = q ? foldText(q).split(/\s+/).map((w) => w.replace(/^#/, '')).filter(Boolean).slice(0, 20) : [];
  if (!words.length) return true;
  const hay = foldText(task.text + '\n' + task.path + '\n' + JSON.stringify(task.tags));
  return words.every((w) => hay.includes(w));
}

/**
 * Lays the pending ticks over a list from the server (2.19.1, B-3). A tick the list already shows (or one past its
 * time) is `settled`; one the list still shows in the old state changes it (status, counts, and the row leaves or
 * joins the list of the filter) and makes the answer `stale` – the caller asks once more a moment later.
 */
export function overlayPending(
  data: TaskListDTO,
  pending: ReadonlyMap<string, PendingTask>,
  query: { status: TaskStatusFilter; sort: TaskSort; q: string },
  now: number,
): { data: TaskListDTO; stale: boolean; settled: string[] } {
  if (!pending.size) return { data, stale: false, settled: [] };
  const tasks = data.tasks.slice();
  const counts = { ...data.counts };
  let total = data.total;
  let stale = false;
  const settled: string[] = [];
  for (const [key, p] of pending) {
    if (p.until <= now) {
      settled.push(key);
      continue;
    }
    const done = isTaskDone(p.status);
    const fits = query.status === 'all' || (query.status === 'done') === done;
    const at = tasks.findIndex((x) => x.path === p.task.path && x.line === p.task.line && x.text === p.task.text);
    const move = () => {
      stale = true;
      counts.open += done ? -1 : 1;
      counts.done += done ? 1 : -1;
    };
    if (at >= 0) {
      if (isTaskDone(tasks[at].status) === done) {
        settled.push(key);
        continue;
      }
      move();
      if (fits) tasks[at] = { ...tasks[at], status: p.status };
      else {
        tasks.splice(at, 1);
        total--;
      }
      continue;
    }
    // Not in the list: shown by the server (it left this filter), hidden by the search – or not indexed yet.
    if (!fits || !matchesSearch(p.task, query.q)) continue;
    const row = { ...p.task, status: p.status };
    let i = tasks.findIndex((x) => taskOrder(query.sort, row, x) < 0);
    if (i < 0) i = tasks.length;
    // Past the end of a list cut at its limit: cannot tell, leave it.
    if (i === tasks.length && data.total > data.tasks.length) continue;
    move();
    tasks.splice(i, 0, row);
    total++;
  }
  return { data: stale ? { ...data, tasks, counts, total } : data, stale, settled };
}

/** Read-locked protections the tasks are hidden behind (shown as "n gesperrte Bereiche" with an unlock button). */
export function lockedProtections<P extends { path: string }>(protections: readonly P[], isReadLocked: (path: string) => boolean): P[] {
  return protections.filter((p) => isReadLocked(p.path));
}
