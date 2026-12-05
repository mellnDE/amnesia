import { useEffect, useMemo, useState } from 'react';
import { BarChart3, ExternalLink, RefreshCw, ThumbsDown, ThumbsUp } from 'lucide-react';
import { CHATGPT_USAGE_URL, ANTIGRAVITY_USAGE_URL, CLAUDE_USAGE_URL, locale, t, type AiConnectionDTO, type AiPlanWindow, type AiFeedbackStats, type AiRateLimits, type AiUsageKind, type AiUsageRow, type AiUsageStats } from '@vault/shared';
import { FEEDBACK_REASON_LABELS } from './ai/feedback-labels';
import { api } from '../lib/connection';
import { toastError } from '../lib/store';
import { openExternal } from '../lib/util';
import { EmptyState } from '../components/ui';
import { Segmented, SettingsHeading } from '../components/settings-ui';

const RANGES: [number, string][] = [
  [7, '7 Tage'],
  [30, '30 Tage'],
  [90, '90 Tage'],
  [365, '12 Monate'],
  [0, 'Gesamt'],
];

const KIND_LABELS: Record<AiUsageKind, string> = {
  chat: 'Antworten',
  title: 'Chat-Titel',
  followups: 'Folgefragen',
  memory: 'Gedächtnis',
  websearch: 'Suchanfragen der Websuche',
  inline: 'Text-Aktionen',
  image: 'Bilder',
  prompt: 'Prompt verbessern',
  ghost: 'Schreibvorschläge',
  app: 'KI-Fragen von Mini-Apps',
  goal: 'Ziel-Prüfungen',
  ocr: 'Texterkennung in Bildern',
  subagent: 'Helfer',
};

type Breakdown = 'user' | 'model' | 'connection' | 'kind';
const BREAKDOWNS: [Breakdown, string][] = [
  ['user', 'Benutzer'],
  ['model', 'Modell'],
  ['connection', 'Verbindung'],
  ['kind', 'Art'],
];

const num = (n: number) => n.toLocaleString(locale());
const compact = (n: number) => (n < 10_000 ? num(n) : new Intl.NumberFormat(locale(), { notation: 'compact', maximumFractionDigits: 1 }).format(n));
const seconds = (ms: number) => (ms ? `${(ms / 1000).toLocaleString(locale(), { maximumFractionDigits: 1 })} s` : '–');
const dayLabel = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString(locale(), { day: 'numeric', month: 'short' });

/**
 * Administration → KI → Statistik: requests and tokens per user, model, connection and kind over a period.
 * Only counts are stored (no contents), and they stay when chats are deleted.
 */
export function AiStatsSection({ connections }: { connections: AiConnectionDTO[] }) {
  const [days, setDays] = useState(30);
  const [data, setData] = useState<AiUsageStats | null>(null);
  const [by, setBy] = useState<Breakdown>('user');
  useEffect(() => {
    let live = true;
    api
      .aiStats(days)
      .then((d) => live && setData(d))
      .catch(toastError);
    return () => {
      live = false;
    };
  }, [days]);
  const plans = connections.filter((c) => c.oauth);
  const rows = data ? { user: data.byUser, model: data.byModel, connection: data.byConnection, kind: data.byKind }[by] : [];

  return (
    <section className="ai-stats" aria-label={t('Statistik')}>
      <div className="ai-stats-head">
        <SettingsHeading>{t('Statistik')}</SettingsHeading>
        <Segmented label={t('Zeitraum')} value={days} options={RANGES.map(([d, label]) => ({ value: d, label: t(label) }))} onChange={setDays} />
      </div>
      <p className="hint" style={{ marginTop: 0 }}>
        {t('Gezählt werden alle Anfragen an die Modelle – Antworten und kleine Aufgaben wie Titel oder Folgefragen. Inhalte werden dafür nicht gespeichert.')}
      </p>
      {!data ? (
        <p className="faint">{t('Lädt …')}</p>
      ) : (
        <>
          <div className="stat-tiles">
            <Tile label={t('Anfragen')} value={num(data.totals.requests)} sub={t('davon {n} Antworten', { n: num(data.totals.chats) })} />
            <Tile label={t('Tokens')} value={compact(data.totals.tokensIn + data.totals.tokensOut)} sub={t('{in} ein · {out} aus', { in: compact(data.totals.tokensIn), out: compact(data.totals.tokensOut) })} />
            <Tile label={t('Aktive Benutzer')} value={num(data.totals.users)} />
            <Tile label={t('Ø Antwortzeit')} value={seconds(data.totals.avgMs)} />
            <Tile label={t('Fehler')} value={num(data.totals.errors)} sub={data.totals.requests ? `${Math.round((data.totals.errors / data.totals.requests) * 100)} %` : undefined} />
          </div>

          {plans.length > 0 && (
            <div className="ai-stats-plans">
              {plans.map((c) => {
                const claude = c.type === 'claude-code';
                const agy = c.type === 'antigravity';
                const usage = claude ? CLAUDE_USAGE_URL : agy ? ANTIGRAVITY_USAGE_URL : CHATGPT_USAGE_URL;
                return (
                  <div key={c.id} className="ai-stats-plan">
                    <strong>{c.name}</strong>
                    <span className="faint">
                      {c.oauth?.limitHitAt
                        ? t('Limit erreicht seit {time}', { time: new Date(c.oauth.limitHitAt).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' }) })
                        : c.oauth?.status === 'connected'
                          ? (claude || agy) && c.oauth.limits
                            ? ''
                            : t('Kein Limit gemeldet')
                          : t('Nicht angemeldet')}
                    </span>
                    <a href={usage} target="_blank" rel="noreferrer noopener" onClick={(e) => (e.preventDefault(), openExternal(usage))}>
                      {claude ? t('Nutzung bei Claude ansehen') : agy ? t('Kontingente bei Google ansehen') : t('5-Stunden- und Wochenlimit bei ChatGPT ansehen')} <ExternalLink size={11} />
                    </a>
                    {(claude || agy) && c.oauth?.limits && <PlanLimits connection={c} />}
                    <ConnectionQuotaMeta connection={c} />
                  </div>
                );
              })}
            </div>
          )}

          <h4 className="ai-stats-title">{t('Anfragen pro Tag')}</h4>
          <DayChart days={data.perDay} />

          <div className="ai-stats-head sub">
            <h4 className="ai-stats-title">{t('Aufschlüsselung')}</h4>
            <Segmented label={t('Aufschlüsseln nach')} value={by} options={BREAKDOWNS.map(([key, label]) => ({ value: key, label: t(label) }))} onChange={setBy} />
          </div>
          <UsageTable rows={rows} total={data.totals.requests} kind={by === 'kind'} />

          <h4 className="ai-stats-title">{t('Bewertungen je Modell')}</h4>
          <FeedbackTable stats={data.feedback} />

          {data.matrix.length > 0 && (
            <>
              <h4 className="ai-stats-title">{t('Wer nutzt welches Modell')}</h4>
              <div className="table-scroll">
                <table className="table ai-stats-table">
                  <thead>
                    <tr>
                      <th>{t('Benutzer')}</th>
                      <th>{t('Modell')}</th>
                      <th className="num">{t('Anfragen')}</th>
                      <th className="num">{t('Tokens')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.matrix.slice(0, 50).map((m) => (
                      <tr key={`${m.user}|${m.model}`}>
                        <td>{m.user}</td>
                        <td>{m.model}</td>
                        <td className="num">{num(m.requests)}</td>
                        <td className="num">{compact(m.tokens)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}

function Tile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="stat-tile">
      <div className="stat-tile-label">{label}</div>
      <div className="stat-tile-value">{value}</div>
      {sub && <div className="stat-tile-sub">{sub}</div>}
    </div>
  );
}

/** Requests per day as thin bars (one series, accent colour); hover shows the day's numbers. */
function DayChart({ days }: { days: AiUsageStats['perDay'] }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = useMemo(() => Math.max(1, ...days.map((d) => d.requests)), [days]);
  if (!days.length) return <EmptyState compact icon={<BarChart3 size={20} />} title={t('Noch keine Anfragen')} />;
  const W = 720;
  const H = 140;
  const slot = W / days.length;
  const gap = Math.min(2, slot * 0.3);
  const bw = Math.max(1, slot - gap);
  const r = Math.min(4, bw / 2);
  const h = hover !== null ? days[hover] : null;
  return (
    <div className="day-chart" onPointerLeave={() => setHover(null)}>
      <div className="day-chart-max faint">{num(max)}</div>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={t('Anfragen pro Tag, höchstens {n}', { n: num(max) })}>
        <line x1={0} x2={W} y1={H - 0.5} y2={H - 0.5} className="day-chart-axis" />
        {days.map((d, i) => {
          const bh = d.requests ? Math.max(2, (d.requests / max) * (H - 6)) : 0;
          const x = i * slot + gap / 2;
          const y = H - bh;
          return (
            <g key={d.day} onPointerEnter={() => setHover(i)}>
              {/* Hit area: the whole column, larger than the bar. */}
              <rect x={i * slot} y={0} width={slot} height={H} fill="transparent" />
              {bh > 0 && <path className={`day-chart-bar ${hover === i ? 'active' : ''}`} d={`M${x},${H} V${y + r} Q${x},${y} ${x + r},${y} H${x + bw - r} Q${x + bw},${y} ${x + bw},${y + r} V${H} Z`} />}
            </g>
          );
        })}
      </svg>
      <div className="day-chart-x faint">
        <span>{dayLabel(days[0].day)}</span>
        <span>{dayLabel(days[days.length - 1].day)}</span>
      </div>
      {h && hover !== null && (
        <div className="day-chart-tip" style={{ left: `${((hover + 0.5) / days.length) * 100}%` }} role="status">
          <strong>{dayLabel(h.day)}</strong>
          <span>{t('{n} Anfragen', { n: num(h.requests) })}</span>
          <span className="faint">{t('{n} Tokens', { n: compact(h.tokens) })}</span>
        </div>
      )}
    </div>
  );
}

function UsageTable({ rows, total, kind }: { rows: AiUsageRow[]; total: number; kind: boolean }) {
  if (!rows.length) return <EmptyState compact title={t('Noch keine Anfragen')} hint={t('Im gewählten Zeitraum hat niemand die Modelle genutzt.')} />;
  return (
    <div className="table-scroll">
      <table className="table ai-stats-table">
        <thead>
          <tr>
            <th>{t('Name')}</th>
            <th className="num">{t('Anfragen')}</th>
            <th className="num hide-mobile">{t('Tokens ein')}</th>
            <th className="num hide-mobile">{t('Tokens aus')}</th>
            <th className="num">{t('Fehler')}</th>
            <th className="num hide-mobile">{t('Ø Zeit')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <td>
                <div className="ai-stats-name">
                  {kind ? t(KIND_LABELS[r.key as AiUsageKind] ?? r.label) : r.label}
                  {r.sub && <span className="faint"> · {r.sub}</span>}
                </div>
                <div className="share-bar" aria-hidden>
                  <span style={{ width: `${total ? (r.requests / total) * 100 : 0}%` }} />
                </div>
              </td>
              <td className="num">{num(r.requests)}</td>
              <td className="num hide-mobile">{compact(r.tokensIn)}</td>
              <td className="num hide-mobile">{compact(r.tokensOut)}</td>
              <td className="num">{r.errors ? num(r.errors) : '–'}</td>
              <td className="num hide-mobile">{seconds(r.avgMs)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Thumbs up/down per model (2.19, K12): numbers only, never what was asked or answered. Choices of comparisons count
 * as ratings too (named under the table); below the most frequent reason for "down".
 */
function FeedbackTable({ stats }: { stats: AiFeedbackStats | undefined }) {
  if (!stats?.total) return <EmptyState compact title={t('Noch keine Bewertungen')} hint={t('Bewertet wird mit den Daumen unter einer Antwort.')} />;
  const top = stats.reasons[0];
  const downs = stats.byModel.reduce((n, r) => n + r.down, 0);
  const arena = stats.byModel.reduce((n, r) => n + r.arena, 0);
  return (
    <>
      <div className="table-scroll">
        <table className="table ai-stats-table ai-feedback-table">
          <thead>
            <tr>
              <th>{t('Modell')}</th>
              <th className="num">
                <ThumbsUp size={12} aria-label={t('Gute Antwort')} />
              </th>
              <th className="num">
                <ThumbsDown size={12} aria-label={t('Schlechte Antwort')} />
              </th>
              <th aria-label={t('Anteil')} />
            </tr>
          </thead>
          <tbody>
            {stats.byModel.map((r) => {
              const all = Math.max(1, r.up + r.down);
              return (
                <tr key={r.key}>
                  <td>{r.label}</td>
                  <td className="num">{num(r.up)}</td>
                  <td className="num">{num(r.down)}</td>
                  <td>
                    <span className="ai-feedback-ratio" role="img" aria-label={t('{n} % gut', { n: Math.round((r.up / all) * 100) })}>
                      <span className="up" style={{ width: `${(r.up / all) * 100}%` }} />
                      <span className="dn" style={{ width: `${(r.down / all) * 100}%` }} />
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {(top || arena > 0) && (
        <p className="hint">
          {[
            top && t('Häufigster Grund für „schlecht“: „{reason}“ ({n} %).', { reason: FEEDBACK_REASON_LABELS[top.reason](), n: Math.round((top.count / Math.max(1, downs)) * 100) }),
            arena > 0 && t('{n} davon aus Vergleichen zweier Modelle.', { n: num(arena) }),
          ]
            .filter(Boolean)
            .join(' ')}
        </p>
      )}
    </>
  );
}

/** Older limits than this are fetched again when the AI tab opens. */
const STALE_MS = 10 * 60_000;

/**
 * How much of the limits of a plan is used: the 5-hour and the weekly window, further windows below (Claude: e.g.
 * Opus alone; Gemini through Antigravity, 2.32 G: Claude/GPT models). Claude reports them with every answer, both on
 * request ("Aktualisieren": claude.ai, `agy /usage`); a window whose reset has passed starts again at 0 %. With `onChange` it can refresh, with `auto` it does so on its
 * own when the values are old.
 */
export function PlanLimits({
  connection,
  onChange,
  auto,
  onRefreshCliUsage,
}: {
  connection: AiConnectionDTO;
  onChange?: (c: AiConnectionDTO) => void;
  auto?: boolean;
  onRefreshCliUsage?: (id: string) => Promise<AiConnectionDTO>;
}) {
  const limits = connection.oauth?.limits ?? null;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const refresh = async (quiet: boolean) => {
    setBusy(true);
    setError('');
    try {
      const next = await (onRefreshCliUsage ? onRefreshCliUsage(connection.id) : api.aiCliUsage(connection.id));
      onChange?.(next);
    } catch (e) {
      if (!quiet) toastError(e);
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (auto && onChange && (!limits || Date.now() - Date.parse(limits.updatedAt) > STALE_MS)) void refresh(true);
    // Once per connection when shown.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connection.id]);
  const rows: [string, string, AiPlanWindow | null][] = [
    // Gemini plan: the main windows are those of the Gemini models, Claude/GPT have their own below.
    ['fiveHour', connection.type === 'antigravity' ? t('Gemini: 5 Stunden') : t('5 Stunden'), limits?.fiveHour ?? null],
    ['sevenDay', connection.type === 'antigravity' ? t('Gemini: Woche') : t('Woche'), limits?.sevenDay ?? null],
    ...(limits?.extra ?? []).map((e): [string, string, AiPlanWindow | null] => [e.label, t(e.label), e.window]),
  ];
  if (!limits && !onChange) return null;
  return (
    <div className="plan-limits">
      {rows.map(([key, label, w]) => {
        // The window started again since the values were reported.
        const over = !!w?.resetsAt && Date.parse(w.resetsAt) <= Date.now();
        const pct = w ? (over ? 0 : w.utilization) : null;
        const status = w && !over ? w.status : 'allowed';
        const hot = status === 'rejected' || status === 'allowed_warning' || (pct !== null && pct >= 80);
        return (
          <div key={key} className={`plan-limit ${hot ? 'hot' : ''}`}>
            <span className="plan-limit-label">{label}</span>
            <div className="plan-limit-bar" role="meter" aria-label={t('Limit {name}', { name: label })} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined}>
              <span style={{ width: `${Math.min(100, pct ?? (status === 'rejected' ? 100 : 0))}%` }} />
            </div>
            <span className="plan-limit-value">
              {!w ? (
                <span className="faint">{t('noch kein Wert')}</span>
              ) : over ? (
                <>
                  0 % <span className="faint">· {t('neu begonnen')}</span>
                </>
              ) : (
                <>
                  {pct !== null ? `${Math.round(pct)} %` : status === 'rejected' ? t('erreicht') : '–'}
                  {w.resetsAt && <span className="faint"> · {t('zurückgesetzt {time}', { time: resetLabel(w.resetsAt) })}</span>}
                </>
              )}
            </span>
          </div>
        );
      })}
      <div className="plan-limits-foot faint">
        {limits ? t('Stand: {time}', { time: new Date(limits.updatedAt).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' }) }) : t('Noch keine Werte gemeldet')}
        {error && <span className="plan-limits-error"> · {t('Abruf fehlgeschlagen')}</span>}
        {onChange && (
          <button type="button" className="btn ghost small" disabled={busy} onClick={() => void refresh(false)}>
            <RefreshCw size={12} className={busy ? 'spin' : ''} /> {t('Aktualisieren')}
          </button>
        )}
      </div>
    </div>
  );
}

/** "um 18:00" today, otherwise day and time. */
function resetLabel(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const time = d.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === today.toDateString() ? t('um {time}', { time }) : d.toLocaleString(locale(), { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function rateRow(label: string, limit: number | undefined, remaining: number | undefined, resetAt: string | undefined, formatVal: (n: number) => string) {
  if (limit === undefined && remaining === undefined) return null;
  const over = !!resetAt && Date.parse(resetAt) <= Date.now();
  const rem = over && limit !== undefined ? limit : remaining;
  const usedPct = limit && limit > 0 && rem !== undefined ? Math.max(0, Math.min(100, ((limit - rem) / limit) * 100)) : 0;
  const hot = limit && limit > 0 && rem !== undefined && rem / limit <= 0.15;
  return (
    <div key={label} className={`plan-limit ${hot ? 'hot' : ''}`}>
      <span className="plan-limit-label">{label}</span>
      <div className="plan-limit-bar" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={limit && rem !== undefined ? Math.round(usedPct) : undefined}>
        <span style={{ width: `${usedPct}%` }} />
      </div>
      <span className="plan-limit-value">
        {rem !== undefined && limit !== undefined
          ? t('{rem} / {limit} frei', { rem: formatVal(rem), limit: formatVal(limit) })
          : rem !== undefined
            ? t('{rem} frei', { rem: formatVal(rem) })
            : formatVal(limit!)}
        {resetAt && !over && <span className="faint"> · {t('zurückgesetzt {time}', { time: resetLabel(resetAt) })}</span>}
      </span>
    </div>
  );
}

/** HTTP rate-limit bars + server-tracked usage summary for any connection. */
export function ConnectionQuotaMeta({ connection, showChatgptNotice = false }: { connection: AiConnectionDTO; showChatgptNotice?: boolean }) {
  const rl: AiRateLimits | null | undefined = connection.rateLimits ?? connection.oauth?.limits?.rateLimits;
  const u = connection.usage;
  const hasUsage = u && (u.todayRequests > 0 || u.weekRequests > 0 || u.monthRequests > 0);
  const showNotice = showChatgptNotice && connection.type === 'chatgpt' && connection.oauth?.status === 'connected';
  if (!rl && !hasUsage && !showNotice) return null;
  return (
    <div className="ai-conn-quota-meta">
      {rl && (
        <div className="plan-limits ai-rate-limits">
          {rateRow(t('Anfragen/Min'), rl.rpmLimit, rl.rpmRemaining, rl.rpmResetAt, num)}
          {rateRow(t('Tokens/Min'), rl.tpmLimit, rl.tpmRemaining, rl.tpmResetAt, compact)}
          <div className="plan-limits-foot faint">
            {t('Rate-Limit-Stand: {time}', { time: new Date(rl.checkedAt).toLocaleString(locale(), { dateStyle: 'medium', timeStyle: 'short' }) })}
          </div>
        </div>
      )}
      {hasUsage && u && (
        <div className="faint ai-conn-usage-line">
          {t('Heute: {req} Anfragen ({tok} Tokens) · 7 Tage: {wreq} ({wtok})', {
            req: num(u.todayRequests),
            tok: compact(u.todayTokens),
            wreq: num(u.weekRequests),
            wtok: compact(u.weekTokens),
          })}
        </div>
      )}
      {showNotice && (
        <div className="faint ai-conn-usage-line">
          {t('ChatGPT-Abo (5-Stunden-/Wochenlimit nicht per API abrufbar):')}{' '}
          <a href={CHATGPT_USAGE_URL} target="_blank" rel="noreferrer noopener" onClick={(e) => (e.preventDefault(), openExternal(CHATGPT_USAGE_URL))}>
            {t('Nutzung bei ChatGPT ansehen')} <ExternalLink size={11} />
          </a>
        </div>
      )}
    </div>
  );
}

/** Combined quota/rate-limit/usage block for a connection card (Admin & Personal). */
export function ConnectionQuotaView({
  connection,
  onChange,
  auto,
  onRefreshCliUsage,
  showChatgptNotice = false,
}: {
  connection: AiConnectionDTO;
  onChange?: (c: AiConnectionDTO) => void;
  auto?: boolean;
  onRefreshCliUsage?: (id: string) => Promise<AiConnectionDTO>;
  showChatgptNotice?: boolean;
}) {
  const isCli = connection.type === 'claude-code' || connection.type === 'antigravity';
  const showPlan = isCli && connection.oauth?.status === 'connected';
  return (
    <>
      {showPlan && <PlanLimits connection={connection} onChange={onChange} auto={auto} onRefreshCliUsage={onRefreshCliUsage} />}
      <ConnectionQuotaMeta connection={connection} showChatgptNotice={showChatgptNotice} />
    </>
  );
}
