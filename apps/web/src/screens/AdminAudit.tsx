import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  Clock,
  Database,
  Download,
  FileText,
  History,
  KeyRound,
  Lock,
  Pause,
  Play,
  Search,
  Server,
  Sparkles,
  Square,
  Users,
  XCircle,
  Zap,
} from 'lucide-react';
import { AUDIT_AREAS, locale, t, tn, type AdminScheduleDTO, type AdminScheduleRunDTO, type AdminScheduleStatus, type AuditArea, type AuditEntryDTO, type AuditFilter } from '@vault/shared';
import { api } from '../lib/connection';
import { navigate } from '../lib/router';
import { toast, toastError, useApp } from '../lib/store';
import { download, relativeTime } from '../lib/util';
import { timeZone } from '../lib/time';
import { Avatar, EmptyState, Modal, SkeletonTableRows } from '../components/ui';
import { auditAreaName, auditAreaShort, auditDetailNode, auditDetails, auditLabel, type AuditDetailNode } from './audit-labels';
import { scopeText, triggerText, whenText } from './ai/schedules/schedule-text';

/**
 * Administration → Protokoll (2.25, E7, preview 2.25 section 8, variant A): sub tab "Ereignisse" (filters on the server,
 * search, area badge, details to unfold, "Ältere laden", CSV) and "Geplante Aufgaben" (every user's tasks with state,
 * run history, pause/resume and stop). At 375 px the rows become cards (CSS).
 */

export type AuditSub = 'events' | 'tasks';

export function AuditTab({ sub, onSub }: { sub: AuditSub; onSub: (s: AuditSub) => void }) {
  const [taskCount, setTaskCount] = useState<number | null>(null);
  useEffect(() => {
    api.adminSchedules().then((r) => setTaskCount(r.counts.all), () => undefined);
  }, []);
  return (
    <div className="pl-page">
      <div className="tabs grp-tabs pl-tabs" role="tablist" aria-label={t('Protokoll')}>
        <button type="button" role="tab" aria-selected={sub === 'events'} className={sub === 'events' ? 'active' : ''} onClick={() => onSub('events')}>
          {t('Ereignisse')}
        </button>
        <button type="button" role="tab" aria-selected={sub === 'tasks'} className={sub === 'tasks' ? 'active' : ''} onClick={() => onSub('tasks')}>
          {t('Geplante Aufgaben')}
          {!!taskCount && <span className="badge">{taskCount}</span>}
        </button>
      </div>
      {sub === 'events' ? <EventsPanel /> : <TasksPanel onCount={setTaskCount} />}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Ereignisse                                                          */

type Range = '24h' | '7d' | '30d' | 'custom';
const RANGE_MS: Record<Exclude<Range, 'custom'>, number> = { '24h': 86400_000, '7d': 7 * 86400_000, '30d': 30 * 86400_000 };
const PAGE = 50;

const AREA_ICON: Record<AuditArea, ReactNode> = {
  auth: <KeyRound size={11} />,
  users: <Users size={11} />,
  vaults: <Database size={11} />,
  ai: <Sparkles size={11} />,
  schedules: <CalendarClock size={11} />,
  server: <Server size={11} />,
};
const AREA_CLASS: Record<AuditArea, string> = { auth: 'auth', users: 'users', vaults: 'vaults', ai: 'ai', schedules: 'tasks', server: 'server' };

function AreaBadge({ area }: { area: AuditArea }) {
  return (
    <span className={`badge pl-area pl-area-${AREA_CLASS[area]}`} title={auditAreaName(area)}>
      {AREA_ICON[area]}
      {auditAreaShort(area)}
    </span>
  );
}

/** Full local time with seconds (title, details). */
const fullTime = (iso: string) =>
  new Date(iso).toLocaleString(locale(), { timeZone: timeZone(), year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** Local day (YYYY-MM-DD) to an ISO time at its start; `end`: the start of the next day. */
function dayIso(day: string, end = false): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return undefined;
  const d = new Date(`${day}T00:00:00`);
  if (end) d.setDate(d.getDate() + 1);
  return d.toISOString();
}

const isWarn = (action: string) => /\.failed$|\.blocked$/.test(action);
const asRecord = (d: unknown): Record<string, unknown> => (d && typeof d === 'object' && !Array.isArray(d) ? (d as Record<string, unknown>) : {});

/** The short line of a row: failed sign-ins in words, else the compact details. */
function summary(e: AuditEntryDTO): string {
  const d = asRecord(e.details);
  if (e.action === 'login.failed') {
    if (d.summary) {
      const n = Number(d.attempts) || 0;
      const names = Array.isArray(d.usernames) ? (d.usernames as string[]).map((x) => `@${x}`).join(', ') : '';
      const base = tn(n, '{n} weiterer Versuch in {s} s', '{n} weitere Versuche in {s} s', { s: Number(d.seconds) || 60 });
      return names ? `${base} · ${names}` : base;
    }
    return t('Benutzername: {name}', { name: `@${String(d.username ?? '')}` });
  }
  return auditDetails(e.details);
}

function Who({ e }: { e: AuditEntryDTO }) {
  if (e.userId && e.username) {
    return (
      <span className="row at-who">
        <Avatar id={e.userId} name={e.displayName ?? e.username} size={20} />
        <span>{e.displayName ?? e.username}</span>
      </span>
    );
  }
  const tried = asRecord(e.details).username;
  if (e.action === 'login.failed' && typeof tried === 'string' && tried) return <span className="faint">@{tried}</span>;
  return <span className="faint">{e.userId ? t('Gelöschter Benutzer') : t('System')}</span>;
}

/** An unfolded value: text, or an indented key/value list for nested objects (R3-U08, no JSON text). */
function DetailValue({ node }: { node: AuditDetailNode }): ReactNode {
  if (node.kind === 'text') return node.text;
  if (node.kind === 'list') {
    return (
      <ol className="pl-det-list">
        {node.items.map((item, i) => (
          <li key={i}>
            <DetailValue node={item} />
          </li>
        ))}
      </ol>
    );
  }
  return (
    <dl className="pl-det-sub">
      {node.rows.map(([k, v]) => (
        <FieldRow key={k} k={k} node={v} />
      ))}
    </dl>
  );
}

function Details({ e }: { e: AuditEntryDTO }) {
  const d = e.details;
  const fields = d && typeof d === 'object' && !Array.isArray(d) ? Object.entries(d as Record<string, unknown>).filter(([, v]) => v !== undefined && v !== '') : d !== null && d !== undefined ? [[t('Details'), d] as [string, unknown]] : [];
  return (
    <dl className="pl-det">
      {e.target && (
        <>
          <dt>{t('Ziel')}</dt>
          <dd>{e.targetName ? `${e.targetName} (${e.target})` : e.target}</dd>
        </>
      )}
      {fields.map(([k, v]) => (
        <FieldRow key={k} k={k} node={auditDetailNode(v)} />
      ))}
      <dt>{t('Code')}</dt>
      <dd>
        <code>{e.action}</code>
      </dd>
      <dt>{t('Zeit')}</dt>
      <dd>
        {fullTime(e.at)} <span className="faint">({e.at})</span>
      </dd>
    </dl>
  );
}

function FieldRow({ k, node }: { k: string; node: AuditDetailNode }) {
  return (
    <>
      <dt>{k}</dt>
      <dd>
        <DetailValue node={node} />
      </dd>
    </>
  );
}

function EventsPanel() {
  const [area, setArea] = useState<AuditArea | ''>('');
  const [user, setUser] = useState('');
  const [range, setRange] = useState<Range>('7d');
  const [fromDay, setFromDay] = useState('');
  const [toDay, setToDay] = useState('');
  const [query, setQuery] = useState('');
  const [q, setQ] = useState('');
  const [entries, setEntries] = useState<AuditEntryDTO[] | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [people, setPeople] = useState<{ id: string; username: string; displayName: string }[]>([]);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    api.auditUsers().then(setPeople, () => undefined);
  }, []);
  // Typing waits a moment before it asks the server.
  useEffect(() => {
    const id = window.setTimeout(() => setQ(query.trim()), 300);
    return () => window.clearTimeout(id);
  }, [query]);

  const filter = useMemo((): AuditFilter => {
    const f: AuditFilter = {};
    if (area) f.area = area;
    if (user) f.user = user;
    if (q) f.q = q;
    if (range === 'custom') {
      const from = dayIso(fromDay);
      const to = dayIso(toDay, true);
      if (from) f.from = from;
      if (to) f.to = to;
    } else f.from = new Date(Date.now() - RANGE_MS[range]).toISOString();
    return f;
  }, [area, user, q, range, fromDay, toDay]);

  const seq = useRef(0);
  useEffect(() => {
    const mine = ++seq.current;
    api
      .auditPage({ ...filter, limit: PAGE })
      .then((r) => {
        if (mine !== seq.current) return;
        setEntries(r.entries);
        setNext(r.next);
        setOpen(new Set());
      })
      .catch((e) => mine === seq.current && (setEntries([]), toastError(e)));
  }, [filter]);

  const more = async () => {
    if (next === null) return;
    setLoadingMore(true);
    try {
      const r = await api.auditPage({ ...filter, limit: PAGE, before: next });
      setEntries((cur) => [...(cur ?? []), ...r.entries]);
      setNext(r.next);
    } catch (e) {
      toastError(e);
    } finally {
      setLoadingMore(false);
    }
  };

  const exportCsv = async () => {
    setExporting(true);
    try {
      const p = new URLSearchParams();
      for (const [k, v] of Object.entries(filter)) if (v) p.set(k, String(v));
      const s = p.toString();
      await download(`/admin/audit.csv${s ? `?${s}` : ''}`, 'protokoll.csv');
    } catch (e) {
      toastError(e);
    } finally {
      setExporting(false);
    }
  };

  const reset = () => {
    setArea('');
    setUser('');
    setRange('7d');
    setFromDay('');
    setToDay('');
    setQuery('');
    setQ('');
  };
  const filtered = !!(area || user || q || range !== '7d');
  const toggle = (id: number) =>
    setOpen((cur) => {
      const n = new Set(cur);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const rangeOptions: { value: Range; label: string }[] = [
    { value: '24h', label: t('24 h') },
    { value: '7d', label: t('7 Tage') },
    { value: '30d', label: t('30 Tage') },
    { value: 'custom', label: t('Eigener …') },
  ];
  const userName = user === 'system' ? t('System') : people.find((p) => p.id === user)?.displayName;
  const emptyHint = [
    area ? t('Bereich „{name}“', { name: auditAreaName(area) }) : null,
    userName ? t('Benutzer „{name}“', { name: userName }) : null,
    range === '24h' ? t('letzte 24 Stunden') : range === '7d' ? t('letzte 7 Tage') : range === '30d' ? t('letzte 30 Tage') : t('eigener Zeitraum'),
    q ? t('Suche „{q}“', { q }) : null,
  ]
    .filter(Boolean)
    .join(', ');

  return (
    <div data-panel="events">
      <div className="pl-filter">
        <select className="input small pl-sel" aria-label={t('Bereich')} value={area} onChange={(e) => setArea(e.target.value as AuditArea | '')}>
          <option value="">{t('Alle Bereiche')}</option>
          {AUDIT_AREAS.map((a) => (
            <option key={a} value={a}>
              {auditAreaName(a)}
            </option>
          ))}
        </select>
        <select className="input small pl-sel pl-user-sel" aria-label={t('Benutzer')} value={user} onChange={(e) => setUser(e.target.value)}>
          <option value="">{t('Alle Benutzer')}</option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.displayName}
            </option>
          ))}
          <option value="system">{t('System')}</option>
        </select>
        <div className="segmented pl-range" role="radiogroup" aria-label={t('Zeitraum')}>
          {rangeOptions.map((o) => (
            <button key={o.value} type="button" role="radio" aria-checked={range === o.value} className={range === o.value ? 'active' : undefined} onClick={() => setRange(o.value)}>
              {o.label}
            </button>
          ))}
        </div>
        <label className="at-search pl-search">
          <Search size={14} aria-hidden="true" />
          <input value={query} placeholder={t('Aktion, Ziel oder Details …')} aria-label={t('Protokoll durchsuchen')} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <button type="button" className="btn small pl-csv" disabled={exporting} onClick={() => void exportCsv()} title={t('Alle Einträge der aktuellen Filter, nicht nur die sichtbaren')}>
          <Download size={14} /> {t('Als CSV exportieren')}
        </button>
        {range === 'custom' && (
          <div className="pl-custom">
            <label>
              {t('Von')} <input type="date" className="input small" value={fromDay} onChange={(e) => setFromDay(e.target.value)} />
            </label>
            <label>
              {t('Bis')} <input type="date" className="input small" value={toDay} onChange={(e) => setToDay(e.target.value)} />
            </label>
          </div>
        )}
      </div>
      {entries && entries.length === 0 ? (
        <div className="pl-empty">
          <EmptyState
            icon={<History size={22} />}
            title={filtered ? t('Keine Einträge für diese Filter.') : t('In den letzten 7 Tagen ist nichts passiert.')}
            hint={filtered ? emptyHint : undefined}
            action={
              filtered ? (
                <button type="button" className="btn small" onClick={reset}>
                  {t('Filter zurücksetzen')}
                </button>
              ) : undefined
            }
          />
        </div>
      ) : (
        <div className="table-scroll pl-scroll" aria-busy={!entries}>
          <table className="table pl-table">
            <thead>
              <tr>
                <th>{t('Zeit')}</th>
                <th>{t('Benutzer')}</th>
                <th>{t('Bereich')}</th>
                <th>{t('Aktion · Ziel')}</th>
                <th>{t('Details')}</th>
                <th>
                  <span className="sr-only">{t('Aufklappen')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {!entries && <SkeletonTableRows cols={6} rows={8} height={41} />}
              {(entries ?? []).flatMap((e) => {
                const isOpen = open.has(e.id);
                const rows = [
                  <tr key={e.id} className={`pl-row${isOpen ? ' is-open' : ''}`} data-entry={e.id} onClick={() => toggle(e.id)}>
                    <td className="pl-time" title={fullTime(e.at)}>
                      {relativeTime(e.at)}
                    </td>
                    <td className="pl-who">
                      <Who e={e} />
                    </td>
                    <td className="pl-area-td">
                      <AreaBadge area={e.area} />
                    </td>
                    <td className="pl-act">
                      <span className={isWarn(e.action) ? 'pl-warn' : undefined}>{auditLabel(e.action)}</span>
                      {e.target && <div className="hint pl-target">{e.targetName ?? e.target}</div>}
                    </td>
                    <td className="pl-sum faint">{summary(e)}</td>
                    <td className="pl-tog">
                      <button
                        type="button"
                        className="icon-btn small"
                        aria-expanded={isOpen}
                        aria-label={isOpen ? t('Details zuklappen') : t('Details aufklappen')}
                        onClick={(ev) => {
                          ev.stopPropagation();
                          toggle(e.id);
                        }}
                      >
                        <ChevronDown size={15} />
                      </button>
                    </td>
                  </tr>,
                ];
                if (isOpen)
                  rows.push(
                    <tr key={`${e.id}-d`} className="pl-det-row">
                      <td colSpan={6}>
                        <Details e={e} />
                      </td>
                    </tr>,
                  );
                return rows;
              })}
            </tbody>
          </table>
        </div>
      )}
      {entries && entries.length > 0 && (
        <div className="pl-more">
          <span className="hint">{tn(entries.length, '{n} Eintrag geladen', '{n} Einträge geladen')}</span>
          {next !== null && (
            <button type="button" className="btn small" disabled={loadingMore} onClick={() => void more()}>
              {t('Ältere laden')}
            </button>
          )}
        </div>
      )}
      {/* Under the list once it is there (2.25.1, B): otherwise the line shows below the empty table and jumps away. */}
      {entries && <Retention />}
    </div>
  );
}

/** One line under the list: how long entries stay (Admin › Server). */
function Retention() {
  const [r, setR] = useState<{ setting: number; envDays: number | null; effectiveDays: number } | null>(null);
  useEffect(() => {
    api.auditRetention().then(setR, () => undefined);
  }, []);
  if (!r) return null;
  return (
    <p className="hint pl-retention">
      {r.effectiveDays ? t('Einträge bleiben {n} Tage (Admin › Server).', { n: r.effectiveDays }) : t('Einträge bleiben unbegrenzt (Admin › Server).')}
      {r.envDays !== null && r.envDays > 0 && r.setting !== r.effectiveDays && <> {t('Begrenzt durch AUDIT_RETENTION_DAYS={n}.', { n: r.envDays })}</>}
    </p>
  );
}

/* ------------------------------------------------------------------ */
/* Geplante Aufgaben                                                   */

type TaskFilter = 'all' | 'active' | 'paused' | 'problems';
/** The overview reloads this often while it is visible (the admin gets no live events of other users' tasks). */
const POLL_MS = 15_000;

function durationText(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return t('{n} s', { n: s });
  const m = Math.floor(s / 60);
  return s % 60 ? t('{m} min {s} s', { m, s: s % 60 }) : t('{m} min', { m });
}

function StatusBadge({ s }: { s: AdminScheduleDTO }) {
  const map: Record<AdminScheduleStatus, [string, string]> = {
    running: ['badge accent at-run', t('läuft')],
    active: ['badge badge-ok', t('Aktiv')],
    paused: ['badge', t('Pausiert')],
    'admin-paused': ['badge badge-warn', t('vom Admin pausiert')],
    error: ['badge danger', t('Fehler')],
    attention: ['badge badge-warn', t('braucht Besitzer')],
  };
  const [cls, label] = map[s.status];
  return (
    <span className={cls}>
      {s.status === 'running' && <span className="ai-chat-live" />}
      {label}
    </span>
  );
}

function TriggerIcon({ s }: { s: AdminScheduleDTO }) {
  return s.trigger.kind === 'note' ? <FileText size={13} aria-hidden="true" /> : s.trigger.kind === 'due' ? <Zap size={13} aria-hidden="true" /> : <Clock size={13} aria-hidden="true" />;
}

function TasksPanel({ onCount }: { onCount: (n: number) => void }) {
  const { user: me } = useApp();
  const [filter, setFilter] = useState<TaskFilter>('all');
  const [query, setQuery] = useState('');
  const [q, setQ] = useState('');
  const [data, setData] = useState<{ schedules: AdminScheduleDTO[]; counts: Record<TaskFilter, number>; enabled: boolean } | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [stopping, setStopping] = useState<AdminScheduleDTO | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [runsTick, setRunsTick] = useState(0);
  // No answer: the placeholder rows go (Gegenprüfung B, BV-03).
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const id = window.setTimeout(() => setQ(query.trim()), 300);
    return () => window.clearTimeout(id);
  }, [query]);

  const load = useCallback(async () => {
    try {
      const r = await api.adminSchedules(filter, q);
      setData(r);
      setFailed(false);
      if (!q) onCount(r.counts.all);
    } catch (e) {
      toastError(e);
      setFailed(true);
    }
  }, [filter, q, onCount]);
  useEffect(() => {
    void load();
  }, [load]);
  // Fresh while visible; an event of the live channel (the admin's own tasks) reloads at once.
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void load();
        setRunsTick((n) => n + 1);
      }
    }, POLL_MS);
    const onLive = (e: Event) => (e as CustomEvent<{ type?: string }>).detail?.type === 'schedule.changed' && void load();
    window.addEventListener('vault:ai-live', onLive);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('vault:ai-live', onLive);
    };
  }, [load]);

  const act = async (s: AdminScheduleDTO, what: 'pause' | 'resume') => {
    setBusy(s.id);
    try {
      if (what === 'pause') {
        await api.adminPauseSchedule(s.id);
        toast(t('„{name}“ pausiert. {owner} kann sie nicht selbst wieder einschalten.', { name: s.name, owner: s.owner.displayName }));
      } else {
        const r = await api.adminResumeSchedule(s.id);
        toast(r.enabled ? t('„{name}“ läuft wieder.', { name: s.name }) : r.note ? t('Pause aufgehoben; die Aufgabe bleibt aus: {why}', { why: r.note }) : t('Pause aufgehoben; die Aufgabe war vorher schon aus.'));
      }
      await load();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(null);
    }
  };

  const toggle = (id: string) =>
    setOpen((cur) => {
      const n = new Set(cur);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const counts = data?.counts;
  const filters: { value: TaskFilter; label: string }[] = [
    { value: 'all', label: t('Alle') },
    { value: 'active', label: t('Aktiv') },
    { value: 'paused', label: t('Pausiert') },
    { value: 'problems', label: t('Probleme') },
  ];
  const vaultName = (s: AdminScheduleDTO) => (id: string) => s.vaults[id];

  return (
    <div data-panel="tasks">
      <p className="setting-desc pl-tasks-desc">
        {t('Aufgaben aller Benutzer. Inhalte und Ergebnisse siehst du nicht, nur ob sie laufen. Pausieren und Stoppen landen unter „Ereignisse“, und der Besitzer sieht es an der Aufgabe.')}{' '}
        {t('Einstellungen:')}{' '}
        <button type="button" className="link-btn" onClick={() => navigate({ name: 'admin', tab: 'ki', page: 'aufgaben' })}>
          {t('Ask AI › Geplante Aufgaben')}
        </button>
      </p>
      {data && !data.enabled && <p className="hint pl-off">{t('Geplante Aufgaben sind unter Ask AI abgeschaltet: Keine Aufgabe läuft, bis sie wieder an sind.')}</p>}
      <div className="row wrap at-filter">
        <div className="segmented" role="radiogroup" aria-label={t('Filter')}>
          {filters.map((f) => (
            <button key={f.value} type="button" role="radio" aria-checked={filter === f.value} className={filter === f.value ? 'active' : undefined} onClick={() => setFilter(f.value)}>
              {f.label}{' '}
              {/* Until the counts come, a hidden digit keeps the width (the search beside jumped 50 px, Gegenprüfung B). */}
              {counts ? (
                <span className="faint">{counts[f.value]}</span>
              ) : (
                <span className="faint" style={{ visibility: 'hidden' }} aria-hidden="true">
                  0
                </span>
              )}
            </button>
          ))}
        </div>
        <label className="at-search">
          <Search size={14} aria-hidden="true" />
          <input value={query} placeholder={t('Aufgabe oder Besitzer …')} aria-label={t('Aufgaben durchsuchen')} onChange={(e) => setQuery(e.target.value)} />
        </label>
      </div>
      {data && data.schedules.length === 0 ? (
        <div className="pl-empty">
          <EmptyState
            icon={<CalendarClock size={22} />}
            title={filter !== 'all' || q ? t('Keine Aufgaben für diesen Filter.') : t('Noch keine geplanten Aufgaben.')}
            action={
              filter !== 'all' || q ? (
                <button
                  type="button"
                  className="btn small"
                  onClick={() => {
                    setFilter('all');
                    setQuery('');
                    setQ('');
                  }}
                >
                  {t('Filter zurücksetzen')}
                </button>
              ) : undefined
            }
          />
        </div>
      ) : (
        <div className="table-scroll at-scroll" aria-busy={!data}>
          <table className="table at-table pl-at-table">
            <thead>
              <tr>
                <th>{t('Aufgabe')}</th>
                <th>{t('Besitzer')}</th>
                <th>{t('Auslöser · letzter Lauf')}</th>
                <th>{t('Status')}</th>
                <th>
                  <span className="sr-only">{t('Aktionen')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {!data && !failed && <SkeletonTableRows cols={5} rows={4} height={53} />}
              {(data?.schedules ?? []).flatMap((s) => {
                const isOpen = open.has(s.id);
                const err = s.status === 'error' && s.lastRun?.error;
                const paused = s.status === 'paused' || s.status === 'admin-paused';
                const rows = [
                  <tr key={s.id} data-task={s.id} data-st={paused ? 'pause' : s.status} className={`${err ? 'has-err' : ''} ${isOpen ? 'is-open' : ''}`}>
                    <td>
                      <div className="at-name">{s.name}</div>
                      <div className="hint">{t('Bereich: {where}', { where: s.scope.kind === 'all' ? t('alle Vaults') : scopeText(s.scope, vaultName(s)) })}</div>
                    </td>
                    <td>
                      <span className="row at-who">
                        <Avatar id={s.owner.id} name={s.owner.displayName} size={20} />
                        <span>{s.owner.displayName}</span>
                      </span>
                    </td>
                    <td>
                      <span className="at-trig">
                        <TriggerIcon s={s} /> {triggerText(s.trigger, vaultName(s))}
                      </span>
                      <div className="hint at-last">
                        {s.running
                          ? t('läuft seit {d}', { d: durationText(Date.now() - Date.parse(s.running.startedAt)) })
                          : s.lastRun
                            ? `${whenText(s.lastRun.startedAt, new Date(), { capital: true })}${s.lastRun.finishedAt ? ` · ${durationText(Date.parse(s.lastRun.finishedAt) - Date.parse(s.lastRun.startedAt))}` : ''}`
                            : t('Noch nicht gelaufen')}
                      </div>
                    </td>
                    <td className="at-st">
                      <StatusBadge s={s} />
                      {s.adminPaused?.by && <div className="hint">{t('von {name}', { name: s.adminPaused.by })}</div>}
                    </td>
                    <td className="at-act">
                      <span className="at-actions">
                        {s.adminPaused ? (
                          <button className="icon-btn" title={t('Fortsetzen')} aria-label={t('„{name}“ fortsetzen', { name: s.name })} disabled={busy === s.id} onClick={() => void act(s, 'resume')}>
                            <Play size={15} />
                          </button>
                        ) : (
                          <button className="icon-btn" title={t('Pausieren')} aria-label={t('„{name}“ pausieren', { name: s.name })} disabled={busy === s.id} onClick={() => void act(s, 'pause')}>
                            <Pause size={15} />
                          </button>
                        )}
                        {s.running && (
                          <button className="icon-btn at-stop" title={t('Laufenden Lauf stoppen')} aria-label={t('Lauf von „{name}“ stoppen', { name: s.name })} onClick={() => setStopping(s)}>
                            <Square size={14} />
                          </button>
                        )}
                        <button type="button" className={`btn ghost small pl-hist-btn${isOpen ? ' active' : ''}`} aria-expanded={isOpen} aria-label={t('Verlauf von „{name}“', { name: s.name })} onClick={() => toggle(s.id)}>
                          <History size={14} />
                          <span className="pl-hist-l">{t('Verlauf')}</span>
                        </button>
                      </span>
                    </td>
                  </tr>,
                ];
                if (err)
                  rows.push(
                    <tr key={`${s.id}-e`} className="at-err-row">
                      <td colSpan={5}>
                        <div className="at-err">
                          <AlertTriangle size={13} /> {s.lastRun!.error}
                        </div>
                      </td>
                    </tr>,
                  );
                if (isOpen)
                  rows.push(
                    <tr key={`${s.id}-r`} className="pl-det-row pl-runs-row">
                      <td colSpan={5}>
                        <RunList task={s} own={s.owner.id === me?.id} tick={runsTick} />
                      </td>
                    </tr>,
                  );
                return rows;
              })}
            </tbody>
          </table>
        </div>
      )}
      {stopping && (
        <StopDialog
          task={stopping}
          onClose={() => setStopping(null)}
          onDone={() => {
            setStopping(null);
            void load();
            setRunsTick((n) => n + 1);
          }}
        />
      )}
    </div>
  );
}

const TRIGGER_NAME: Record<AdminScheduleRunDTO['trigger'], () => string> = {
  time: () => t('Zeitplan'),
  manual: () => t('von Hand'),
  note: () => t('Notiz-Änderung'),
  due: () => t('fällige Aufgabe'),
};

function RunResult({ r }: { r: AdminScheduleRunDTO }) {
  if (r.status === 'running')
    return (
      <span className="pl-res is-run">
        <span className="ai-chat-live" /> {t('läuft')}
      </span>
    );
  if (r.status === 'error' && r.error === 'Vom Admin gestoppt')
    return (
      <span className="pl-res is-stop">
        <Square size={12} /> {t('vom Admin gestoppt')}
      </span>
    );
  if (r.status === 'error')
    return (
      <span className="pl-res is-err" title={r.error ?? undefined}>
        <XCircle size={13} /> {r.error ?? t('Fehler')}
      </span>
    );
  if (r.status === 'skipped')
    return (
      <span className="pl-res faint" title={r.error ?? undefined}>
        {t('übersprungen')}
        {r.error ? `: ${r.error}` : ''}
      </span>
    );
  if (r.status === 'attention' || r.needsAttention)
    return (
      <span className="pl-res is-stop">
        <AlertTriangle size={13} /> {t('braucht Besitzer')}
      </span>
    );
  return (
    <span className="pl-res is-ok">
      <CheckCircle2 size={13} /> {t('fertig')}
    </span>
  );
}

function RunList({ task, own, tick }: { task: AdminScheduleDTO; own: boolean; tick: number }) {
  const [limit, setLimit] = useState(5);
  const [data, setData] = useState<{ runs: AdminScheduleRunDTO[]; more: boolean } | null>(null);
  useEffect(() => {
    api.adminScheduleRuns(task.id, limit).then(setData, toastError);
  }, [task.id, limit, tick]);
  return (
    <div className="pl-runs">
      <div className="pl-runs-head">
        <b>{t('Letzte Läufe')}</b>
        <span className="hint">
          {own ? (
            t('Deine Aufgabe: der Chat des Laufs öffnet sich.')
          ) : (
            <>
              <Lock size={12} /> {t('Ergebnisse und Chat sieht nur {name}.', { name: task.owner.displayName })}
            </>
          )}
        </span>
      </div>
      <div className="pl-runs-list">
        {data && data.runs.length === 0 && <div className="hint pl-run-none">{t('Noch keine Läufe.')}</div>}
        {(data?.runs ?? []).map((r) => (
          <div key={r.id} className="pl-run">
            <span className="pl-run-time" title={fullTime(r.startedAt)}>
              {whenText(r.startedAt, new Date(), { capital: true })}
            </span>
            <span className="pl-run-trig faint">{TRIGGER_NAME[r.trigger]?.() ?? r.trigger}</span>
            <span className="pl-run-dur faint">{r.finishedAt ? durationText(Date.parse(r.finishedAt) - Date.parse(r.startedAt)) : r.status === 'running' ? t('läuft seit {d}', { d: durationText(Date.now() - Date.parse(r.startedAt)) }) : '–'}</span>
            <RunResult r={r} />
            <span className="pl-run-chat">
              {r.chatId ? (
                <button type="button" className="link-btn" onClick={() => navigate({ name: 'ai', chatId: r.chatId })}>
                  {t('Chat öffnen')}
                </button>
              ) : (
                <span className="faint" title={t('Nur der Besitzer sieht den Chat')}>
                  –
                </span>
              )}
            </span>
          </div>
        ))}
      </div>
      {data?.more && limit < 50 && (
        <button type="button" className="link-btn pl-runs-more" onClick={() => setLimit((n) => Math.min(50, n + 15))}>
          {t('Ältere Läufe')}
        </button>
      )}
    </div>
  );
}

function StopDialog({ task, onClose, onDone }: { task: AdminScheduleDTO; onClose: () => void; onDone: () => void }) {
  const [pause, setPause] = useState(true);
  const [busy, setBusy] = useState(false);
  const stop = async () => {
    setBusy(true);
    try {
      await api.adminStopSchedule(task.id, pause);
      toast(t('Lauf von „{name}“ gestoppt.', { name: task.name }));
      onDone();
    } catch (e) {
      toastError(e);
      setBusy(false);
    }
  };
  return (
    <Modal
      title={t('Lauf stoppen?')}
      onClose={onClose}
      size="sm"
      className="pl-stop-dialog"
      footer={
        <>
          <span className="spacer" />
          <button className="btn" onClick={onClose}>
            {t('Abbrechen')}
          </button>
          <button className="btn danger solid" disabled={busy} onClick={() => void stop()}>
            <Square size={13} /> {t('Stoppen')}
          </button>
        </>
      }
    >
      {/* R3-U: inside .modal-body like every dialog (the text touched the edges). */}
      <div className="modal-body">
        <p className="pl-stop-text">{t('Der laufende Lauf von „{name}“ ({owner}) wird abgebrochen. Was bis jetzt geändert wurde, bleibt.', { name: task.name, owner: task.owner.displayName })}</p>
        <label className="checkbox">
          <input type="checkbox" checked={pause} onChange={(e) => setPause(e.target.checked)} /> {t('Aufgabe danach pausieren')}
        </label>
        <p className="hint pl-stop-hint">{t('{owner} sieht im Verlauf „vom Admin gestoppt“. Der Eintrag steht unter Protokoll › Ereignisse.', { owner: task.owner.displayName })}</p>
      </div>
    </Modal>
  );
}
