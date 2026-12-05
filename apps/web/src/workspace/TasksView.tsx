import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, ListChecks, Lock, LockOpen } from 'lucide-react';
import type * as Y from 'yjs';
import { isTaskDone, toggledStatus } from '@vault/markdown';
import { t, tn, type TaskDTO, type TaskListDTO, type TaskSort, type TaskStatusFilter } from '@vault/shared';
import { api } from '../lib/connection';
import { toast } from '../lib/store';
import { readUserItem, writeUserItem } from '../lib/user-storage';
import { EmptyState } from '../components/ui';
import { Segmented } from '../components/settings-ui';
import { fillNodes } from '../components/fill-nodes';
import type { DocHandle } from '../lib/sync';
import { NavButtons } from './NavButtons';
import { useWorkspace, useWorkspaceStore, type WorkspaceStore } from './store';
import { dueLabel, groupTasks, isOverdue, lockedProtections, noteLabel, overlayPending, PENDING_MS, PENDING_RELOAD_MS, pendingKey, statusLabel, taskToggleChange, todayIso, withStatus, type PendingTask } from './tasks-view';

/* Task overview (2.19, U-T): the tasks of all notes as a tab of its own, grouped by note or by due date. */

const PAGE = 500;
/** Saved notes reach the index after the store debounce: reload a moment after a change (like bases). */
const RELOAD_MS = 2500;

interface Prefs {
  status: TaskStatusFilter;
  sort: TaskSort;
}

function loadPrefs(vaultId: string): Prefs {
  try {
    const p = JSON.parse(readUserItem(`vault.tasks.${vaultId}`) ?? 'null') as Partial<Prefs> | null;
    return { status: p?.status === 'done' || p?.status === 'all' ? p.status : 'open', sort: p?.sort === 'due' ? 'due' : 'note' };
  } catch {
    return { status: 'open', sort: 'note' };
  }
}

/** Resolves once the realtime document is loaded (or failed, or after `ms`). */
function whenSynced(h: DocHandle, ms = 10_000): Promise<void> {
  if (h.synced || h.error) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      off();
      resolve();
    };
    const timer = setTimeout(done, ms);
    const off = h.subscribe(() => (h.synced || h.error) && done());
  });
}

/**
 * Ticks or unticks a task in its note: through the note's realtime document like the checkbox in the reading view –
 * one transaction, so it is one undo step in an open editor of the note, live for everyone, offline copies included.
 * The server checks rights and protections on that connection (read-only connections cannot write). Returns the new
 * status, or null when nothing was written.
 */
export async function toggleTaskInNote(store: WorkspaceStore, task: TaskDTO): Promise<string | null> {
  const st = store.getState();
  const id = st.entries.get(task.path)?.id;
  if (!id) return null;
  if (!st.perms.write) return toast(t('Du hast in diesem Vault nur Lesezugriff'), 'info'), null;
  if (st.lockOf(task.path).write) return toast(t('Datei ist kennwortgeschützt – zum Bearbeiten entsperren'), 'info'), null;
  const h = st.sync.acquire(id);
  try {
    await whenSynced(h);
    if (h.error || h.readOnly || h.unavailable || !h.synced) {
      toast(h.error ?? t('Die Notiz ist gerade nicht erreichbar.'), 'error');
      return null;
    }
    const change = taskToggleChange(h.text.toString(), task);
    if (!change) {
      toast(t('Die Aufgabe hat sich in der Notiz geändert.'), 'info');
      return null;
    }
    const undo = (h as unknown as { undoManager?: Y.UndoManager }).undoManager;
    undo?.stopCapturing();
    h.text.doc!.transact(() => {
      h.text.delete(change.offset, 1);
      h.text.insert(change.offset, change.insert);
    });
    undo?.stopCapturing();
    store.getState().bumpContent();
    return change.insert;
  } finally {
    st.sync.release(id);
  }
}

export function TasksView() {
  const store = useWorkspaceStore();
  const vaultId = useWorkspace((s) => s.vault.id);
  const canWrite = useWorkspace((s) => s.perms.write);
  const contentVersion = useWorkspace((s) => s.contentVersion);
  const entries = useWorkspace((s) => s.entries);
  const protections = useWorkspace((s) => s.protections);
  const [prefs, setPrefs] = useState<Prefs>(() => loadPrefs(vaultId));
  const [query, setQuery] = useState('');
  const [q, setQ] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [data, setData] = useState<TaskListDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState<Set<string>>(() => new Set());
  const seq = useRef(0);
  // Ticks the index does not show yet (B-3): laid over every list until it does; while it lags, one more request later.
  const pending = useRef(new Map<string, PendingTask>());
  const again = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(again.current), []);
  useEffect(() => pending.current.clear(), [vaultId]);

  useEffect(() => writeUserItem(`vault.tasks.${vaultId}`, JSON.stringify(prefs)), [vaultId, prefs]);
  // Typing in the filter: one request when it settles.
  useEffect(() => {
    const timer = setTimeout(() => setQ(query.trim()), 200);
    return () => clearTimeout(timer);
  }, [query]);
  useEffect(() => {
    const n = ++seq.current;
    api
      .tasks(vaultId, { status: prefs.status, sort: prefs.sort, q, limit })
      .then((r) => {
        if (n !== seq.current) return;
        const o = overlayPending(r, pending.current, { status: prefs.status, sort: prefs.sort, q }, Date.now());
        for (const k of o.settled) pending.current.delete(k);
        setData(o.data);
        setError(null);
        clearTimeout(again.current);
        if (o.stale) again.current = setTimeout(() => setTick((k) => k + 1), PENDING_RELOAD_MS);
      })
      .catch((e: Error) => n === seq.current && setError(e.message));
  }, [vaultId, prefs.status, prefs.sort, q, limit, tick]);
  // Edits (own and remote), new or deleted notes, unlocking: the list follows once the index has.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) return void (first.current = false);
    const timer = setTimeout(() => setTick((n) => n + 1), RELOAD_MS);
    return () => clearTimeout(timer);
  }, [contentVersion, entries, protections]);

  const today = todayIso();
  const groups = useMemo(() => (data ? groupTasks(data.tasks, prefs.sort, today) : []), [data, prefs.sort, today]);
  const locked = lockedProtections(protections, (p) => store.getState().lockOf(p).read);
  const key = (task: TaskDTO) => `${task.path}\0${task.line}`;

  const toggle = async (task: TaskDTO) => {
    const k = key(task);
    if (busy.has(k)) return;
    setBusy((b) => new Set(b).add(k));
    // Shown at once; the index follows a moment later (and the list with it).
    const want = toggledStatus(task.status);
    const show = (from: string, to: string) =>
      setData((d) => {
        if (!d) return d;
        const moved = isTaskDone(from) === isTaskDone(to) ? 0 : isTaskDone(to) ? 1 : -1;
        return { ...d, tasks: withStatus(d.tasks, task, to), counts: { open: d.counts.open - moved, done: d.counts.done + moved } };
      });
    show(task.status, want);
    const pk = pendingKey(task);
    pending.current.set(pk, { task: pending.current.get(pk)?.task ?? task, status: want, until: Date.now() + PENDING_MS });
    const written = await toggleTaskInNote(store, task).catch(() => null);
    if (written === null) {
      show(want, task.status);
      pending.current.delete(pk);
    }
    setBusy((b) => {
      const next = new Set(b);
      next.delete(k);
      return next;
    });
  };

  // The overview stays open: the note in its own tab (or the tab that shows it already), at the task's line.
  const open = (task: TaskDTO) => store.getState().openFile(task.path, { newTab: true, line: task.line });

  const setStatus = (status: TaskStatusFilter) => (setPrefs((p) => ({ ...p, status })), setLimit(PAGE));
  const setSort = (sort: TaskSort) => (setPrefs((p) => ({ ...p, sort })), setLimit(PAGE));
  const toggleGroup = (k: string) =>
    setCollapsed((c) => {
      const next = new Set(c);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });

  // One protection after the other (each asks for its own password); a cancelled dialog ends the row.
  const unlockAll = async () => {
    for (const p of locked) if (store.getState().lockOf(p.path).read && !(await store.getState().unlock(p.path))) break;
  };

  const counts = data?.counts;
  return (
    <div className="tasks-view">
      <div className="tasks-head">
        <NavButtons />
        <h3>{t('Aufgaben')}</h3>
        <Segmented
          label={t('Aufgaben zeigen')}
          value={prefs.status}
          onChange={setStatus}
          options={[
            // Until the counts come, a figure space keeps the width of one digit (the switch moved 23 px, BV-06).
            { value: 'open', label: t('Offen {n}', { n: counts ? counts.open : '\u2007' }) },
            { value: 'done', label: t('Erledigt {n}', { n: counts ? counts.done : '\u2007' }) },
            { value: 'all', label: t('Alle') },
          ]}
        />
      </div>
      <div className="tasks-head">
        <input className="input small tasks-filter" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('Filtern …')} aria-label={t('Aufgaben filtern')} />
        <Segmented
          label={t('Sortierung')}
          value={prefs.sort}
          onChange={setSort}
          options={[
            { value: 'note', label: t('nach Notiz') },
            { value: 'due', label: t('nach Datum') },
          ]}
        />
      </div>
      {locked.length > 0 && (
        <div className="tasks-locked" title={locked.map((p) => p.path).join('\n')}>
          <Lock size={13} aria-hidden />
          <span>{tn(locked.length, '{n} gesperrter Bereich', '{n} gesperrte Bereiche')}</span>
          <button className="btn small ghost" onClick={() => void unlockAll()}>
            <LockOpen size={13} aria-hidden /> {t('Entsperren')}
          </button>
        </div>
      )}
      {error && !data && <div className="error-text">{error}</div>}
      {!data && !error && <div className="faint tasks-loading">{t('Lade Aufgaben …')}</div>}
      {data && data.tasks.length === 0 && (
        <EmptyState
          compact
          icon={<ListChecks size={22} />}
          title={q ? t('Keine passenden Aufgaben') : prefs.status === 'open' && data.counts.done > 0 ? t('Keine offenen Aufgaben') : t('Keine Aufgaben')}
          hint={q ? undefined : fillNodes(t('Aufgaben schreibst du als Liste mit Kästchen, zum Beispiel {code}.'), { code: <code>- [ ] Einkaufen</code> })}
        />
      )}
      {groups.map((g) => {
        const isCollapsed = collapsed.has(g.key);
        return (
          <section key={g.key} className={`task-group${g.overdue ? ' overdue' : ''}`}>
            <button className="panel-link task-group-head" onClick={() => toggleGroup(g.key)} aria-expanded={!isCollapsed} title={g.path}>
              {isCollapsed ? <ChevronRight size={13} aria-hidden /> : <ChevronDown size={13} aria-hidden />}
              <span className="task-group-title">{g.title}</span>
              <span className="count">{g.tasks.length}</span>
            </button>
            {!isCollapsed && (
              <ul className="task-list">
                {g.tasks.map((task) => {
                  const done = isTaskDone(task.status);
                  const writeLocked = store.getState().lockOf(task.path).write;
                  const label = statusLabel(task.status);
                  return (
                    <li key={key(task)} className={`task-row${done ? ' done' : ''}${task.status === '/' ? ' progress' : ''}`} data-status={task.status}>
                      <input
                        type="checkbox"
                        checked={done}
                        disabled={!canWrite || writeLocked}
                        aria-label={task.text}
                        title={!canWrite ? t('Du hast in diesem Vault nur Lesezugriff') : writeLocked ? t('Datei ist kennwortgeschützt – zum Bearbeiten entsperren') : undefined}
                        onChange={() => void toggle(task)}
                      />
                      <button className="task-text" onClick={() => open(task)} title={t('In der Notiz zeigen')}>
                        <span className="t">{task.text}</span>
                        {label && <span className="task-status">{label}</span>}
                      </button>
                      {writeLocked && <Lock size={12} className="faint" aria-label={t('Geschützt')} />}
                      {prefs.sort === 'due' ? (
                        <span className="task-note" title={task.path}>
                          {task.due && g.key === 'over' ? `${dueLabel(task.due, today)} · ` : ''}
                          {noteLabel(task.path)}
                        </span>
                      ) : (
                        task.due &&
                        (isOverdue(task, today) ? (
                          <span className="due over" title={t('Überfällig')}>
                            {dueLabel(task.due, today)}
                            <span className="sr-only"> {t('überfällig')}</span>
                          </span>
                        ) : (
                          <span className="due">{dueLabel(task.due, today)}</span>
                        ))
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        );
      })}
      {data && data.total > data.tasks.length && (
        <button className="btn small ghost tasks-more" onClick={() => setLimit((n) => Math.min(n + 2 * PAGE, 5000))} disabled={limit >= 5000}>
          {t('{n} weitere anzeigen', { n: data.total - data.tasks.length })}
        </button>
      )}
    </div>
  );
}
