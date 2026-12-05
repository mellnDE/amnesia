import { planlessName, type AiConnectionUsageSummary, type AiOwnUsageStats, type AiUsageRow, type AiUsageStats } from '@vault/shared';
import type { Database, Row } from '../../db.js';
import { feedbackStats } from './feedback.js';

/** Aggregates of `ai_usage` for the admin's statistics (no contents are stored there). */

const totals = (r: Row | undefined) => ({
  requests: Number(r?.requests ?? 0),
  tokensIn: Number(r?.tokens_in ?? 0),
  tokensOut: Number(r?.tokens_out ?? 0),
  errors: Number(r?.errors ?? 0),
  avgMs: Math.round(Number(r?.avg_ms ?? 0)),
});

const AGG = `COUNT(*) AS requests, COALESCE(SUM(tokens_in), 0) AS tokens_in, COALESCE(SUM(tokens_out), 0) AS tokens_out,
  SUM(CASE WHEN ok = 0 THEN 1 ELSE 0 END) AS errors, AVG(CASE WHEN kind = 'chat' AND ok = 1 THEN duration_ms END) AS avg_ms`;

export function usageStats(db: Database, days: number, nowMs = Date.now()): AiUsageStats {
  const span = Math.max(0, Math.min(3650, Math.floor(days)));
  const since = span ? new Date(nowMs - span * 86_400_000).toISOString() : null;
  const where = since ? 'WHERE ts >= ?' : '';
  const args = since ? [since] : [];
  const group = (key: string, label: string, sub?: string): AiUsageRow[] =>
    db
      .all(`SELECT ${key} AS key, MAX(${label}) AS label${sub ? `, MAX(${sub}) AS sub` : ''}, ${AGG} FROM ai_usage ${where} GROUP BY ${key} ORDER BY requests DESC LIMIT 100`, ...args)
      .map((r) => ({ key: String(r.key ?? ''), label: planlessName(String(r.label || r.key || '–')), ...(sub ? { sub: String(r.sub ?? '') } : {}), ...totals(r) }));

  const t = db.get(`SELECT ${AGG}, COUNT(DISTINCT user_id) AS users FROM ai_usage ${where}`, ...args);
  const chats = db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ai_usage ${where ? `${where} AND` : 'WHERE'} kind = 'chat'`, ...args)?.n ?? 0;

  // One bar per day: the period, or (everything) from the first recorded day, at most a year.
  const rows = db.all(`SELECT substr(ts, 1, 10) AS day, COUNT(*) AS requests, COALESCE(SUM(tokens_in), 0) + COALESCE(SUM(tokens_out), 0) AS tokens FROM ai_usage ${where} GROUP BY day`, ...args);
  const byDay = new Map(rows.map((r) => [String(r.day), r]));
  const first = since ?? (rows.length ? `${rows.map((r) => String(r.day)).sort()[0]}T00:00:00.000Z` : null);
  const perDay: AiUsageStats['perDay'] = [];
  if (first) {
    const end = new Date(nowMs);
    const start = new Date(Math.max(new Date(first).getTime(), nowMs - 365 * 86_400_000));
    for (let d = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate())); d <= end; d = new Date(d.getTime() + 86_400_000)) {
      const day = d.toISOString().slice(0, 10);
      const r = byDay.get(day);
      perDay.push({ day, requests: Number(r?.requests ?? 0), tokens: Number(r?.tokens ?? 0) });
    }
  }

  const matrix = db
    .all(
      `SELECT MAX(user_name) AS user, MAX(model_name) AS model, COUNT(*) AS requests, COALESCE(SUM(tokens_in), 0) + COALESCE(SUM(tokens_out), 0) AS tokens
       FROM ai_usage ${where} GROUP BY user_id, model_id ORDER BY requests DESC LIMIT 200`,
      ...args,
    )
    .map((r) => ({ user: String(r.user || '–'), model: planlessName(String(r.model || '–')), requests: Number(r.requests), tokens: Number(r.tokens) }));

  return {
    days: span,
    since,
    totals: { ...totals(t), users: Number(t?.users ?? 0), chats: Number(chats) },
    perDay,
    byUser: group('user_id', 'user_name'),
    byModel: group('model_id', 'model_name', 'connection_name'),
    byConnection: group('connection_id', 'connection_name', 'provider'),
    byKind: group('kind', 'kind'),
    matrix,
    // Ratings of answers per model (2.19, K12): numbers only.
    feedback: feedbackStats(db, since),
  };
}

/** Per-connection request & token totals for today (UTC day start), 7 days, and 30 days. */
export function connectionUsageSummaries(db: Database, connectionIds: string[], userId?: string, nowMs = Date.now()): Record<string, AiConnectionUsageSummary> {
  const out: Record<string, AiConnectionUsageSummary> = {};
  if (!connectionIds.length) return out;
  for (const id of connectionIds) {
    out[id] = { todayRequests: 0, todayTokens: 0, weekRequests: 0, weekTokens: 0, monthRequests: 0, monthTokens: 0 };
  }
  const d = new Date(nowMs);
  const todayStart = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())).toISOString();
  const weekStart = new Date(nowMs - 7 * 86_400_000).toISOString();
  const monthStart = new Date(nowMs - 30 * 86_400_000).toISOString();
  const placeholders = connectionIds.map(() => '?').join(', ');
  const rows = db.all<{
    connection_id: string;
    today_req: number;
    today_tok: number;
    week_req: number;
    week_tok: number;
    month_req: number;
    month_tok: number;
  }>(
    `SELECT connection_id,
       SUM(CASE WHEN ts >= ? THEN 1 ELSE 0 END) AS today_req,
       COALESCE(SUM(CASE WHEN ts >= ? THEN COALESCE(tokens_in, 0) + COALESCE(tokens_out, 0) ELSE 0 END), 0) AS today_tok,
       SUM(CASE WHEN ts >= ? THEN 1 ELSE 0 END) AS week_req,
       COALESCE(SUM(CASE WHEN ts >= ? THEN COALESCE(tokens_in, 0) + COALESCE(tokens_out, 0) ELSE 0 END), 0) AS week_tok,
       COUNT(*) AS month_req,
       COALESCE(SUM(COALESCE(tokens_in, 0) + COALESCE(tokens_out, 0)), 0) AS month_tok
     FROM ai_usage
     WHERE ts >= ? AND connection_id IN (${placeholders}) ${userId ? 'AND user_id = ?' : ''}
     GROUP BY connection_id`,
    todayStart,
    todayStart,
    weekStart,
    weekStart,
    monthStart,
    ...connectionIds,
    ...(userId ? [userId] : []),
  );
  for (const r of rows) {
    out[r.connection_id] = {
      todayRequests: Number(r.today_req ?? 0),
      todayTokens: Number(r.today_tok ?? 0),
      weekRequests: Number(r.week_req ?? 0),
      weekTokens: Number(r.week_tok ?? 0),
      monthRequests: Number(r.month_req ?? 0),
      monthTokens: Number(r.month_tok ?? 0),
    };
  }
  return out;
}

/** Personal AI usage statistics for one user (today / 7d / 30d + breakdown by connection and model). */
export function ownUsageStats(db: Database, userId: string, days: number, nowMs = Date.now()): AiOwnUsageStats {
  const span = Math.max(0, Math.min(3650, Math.floor(days)));
  const d = new Date(nowMs);
  const todayStart = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())).toISOString();
  const weekStart = new Date(nowMs - 7 * 86_400_000).toISOString();
  const monthStart = new Date(nowMs - 30 * 86_400_000).toISOString();
  const summary = db.get<{
    today_req: number;
    today_tok: number;
    week_req: number;
    week_tok: number;
    month_req: number;
    month_tok: number;
  }>(
    `SELECT
       SUM(CASE WHEN ts >= ? THEN 1 ELSE 0 END) AS today_req,
       COALESCE(SUM(CASE WHEN ts >= ? THEN COALESCE(tokens_in, 0) + COALESCE(tokens_out, 0) ELSE 0 END), 0) AS today_tok,
       SUM(CASE WHEN ts >= ? THEN 1 ELSE 0 END) AS week_req,
       COALESCE(SUM(CASE WHEN ts >= ? THEN COALESCE(tokens_in, 0) + COALESCE(tokens_out, 0) ELSE 0 END), 0) AS week_tok,
       COUNT(*) AS month_req,
       COALESCE(SUM(COALESCE(tokens_in, 0) + COALESCE(tokens_out, 0)), 0) AS month_tok
     FROM ai_usage
     WHERE user_id = ? AND ts >= ?`,
    todayStart,
    todayStart,
    weekStart,
    weekStart,
    userId,
    monthStart,
  );
  const since = span ? new Date(nowMs - span * 86_400_000).toISOString() : null;
  const where = since ? 'WHERE user_id = ? AND ts >= ?' : 'WHERE user_id = ?';
  const args = since ? [userId, since] : [userId];
  const t = db.get(`SELECT ${AGG} FROM ai_usage ${where}`, ...args);
  const group = (key: string, label: string, sub?: string): AiUsageRow[] =>
    db
      .all(`SELECT ${key} AS key, MAX(${label}) AS label${sub ? `, MAX(${sub}) AS sub` : ''}, ${AGG} FROM ai_usage ${where} GROUP BY ${key} ORDER BY requests DESC LIMIT 100`, ...args)
      .map((r) => ({ key: String(r.key ?? ''), label: planlessName(String(r.label || r.key || '–')), ...(sub ? { sub: String(r.sub ?? '') } : {}), ...totals(r) }));

  return {
    days: span,
    today: { requests: Number(summary?.today_req ?? 0), tokens: Number(summary?.today_tok ?? 0) },
    week: { requests: Number(summary?.week_req ?? 0), tokens: Number(summary?.week_tok ?? 0) },
    month: { requests: Number(summary?.month_req ?? 0), tokens: Number(summary?.month_tok ?? 0) },
    totals: totals(t),
    byConnection: group('connection_id', 'connection_name', 'provider'),
    byModel: group('model_id', 'model_name', 'connection_name'),
  };
}
