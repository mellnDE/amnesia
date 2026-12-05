// Ratings of answers (2.19, K12) and the choice in a comparison of two models (K11). One rating per answer; the
// statistics count them per model and never show the texts (reasons are fixed chips, the comment stays private).
import { AI_FEEDBACK_REASONS, arenaSecond, newestLeaf, planlessName, type AiFeedback, type AiFeedbackInput, type AiFeedbackReason, type AiFeedbackStats, type AiMessageExtra } from '@vault/shared';
import { now, type Database, type Row } from '../../db.js';
import { badRequest, conflict, notFound } from '../../errors.js';
import { newId } from '../users.js';
import { parseJson } from './ai-util.js';

/** An answer of the user (its chat is theirs), else 404. */
function ownAnswer(db: Database, userId: string, messageId: string): Row {
  const m = db.get('SELECT m.*, c.user_id AS owner FROM ai_messages m JOIN ai_chats c ON c.id = m.chat_id WHERE m.id = ?', messageId);
  if (!m || m.owner !== userId) throw notFound('Nachricht nicht gefunden');
  if (m.role !== 'assistant') throw badRequest('Nur Antworten können bewertet werden');
  return m;
}

/** The rating as the client sees it (from a row of ai_feedback or the columns `fb_*` of a joined message row). */
export function feedbackOf(rating: unknown, reasonsJson: unknown, comment: unknown, source: unknown): AiFeedback | undefined {
  if (rating !== 1 && rating !== -1) return undefined;
  const reasons = parseJson<string[]>(typeof reasonsJson === 'string' ? reasonsJson : null, []).filter((r): r is AiFeedbackReason => (AI_FEEDBACK_REASONS as readonly string[]).includes(r));
  return { rating, reasons, ...(typeof comment === 'string' && comment ? { comment } : {}), ...(source === 'arena' ? { source: 'arena' as const } : {}) };
}

/** Rates an answer (replaces an earlier rating). Reasons and comment only go with "down". */
export function setFeedback(db: Database, userId: string, messageId: string, input: AiFeedbackInput, source: 'arena' | null = null): AiFeedback {
  const m = ownAnswer(db, userId, messageId);
  if (m.status === 'streaming') throw conflict('Die Antwort läuft noch');
  const down = input.rating === -1;
  const reasons = down ? [...new Set(input.reasons ?? [])] : [];
  const comment = down ? (input.comment ?? '').trim().slice(0, 1000) || null : null;
  const t = now();
  db.run(
    `INSERT INTO ai_feedback (id, message_id, user_id, model_id, model_name, rating, reasons_json, comment, source, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(message_id) DO UPDATE SET rating = excluded.rating, reasons_json = excluded.reasons_json, comment = excluded.comment, source = excluded.source, updated_at = excluded.updated_at`,
    newId(),
    messageId,
    userId,
    m.model_id,
    m.model_name ?? '',
    input.rating,
    JSON.stringify(reasons),
    comment,
    source,
    t,
    t,
  );
  return feedbackOf(input.rating, JSON.stringify(reasons), comment, source)!;
}

/** Takes a rating back (nothing to do when there is none). */
export function deleteFeedback(db: Database, userId: string, messageId: string) {
  ownAnswer(db, userId, messageId);
  db.run('DELETE FROM ai_feedback WHERE message_id = ?', messageId);
}

/**
 * The choice in a comparison (K11): `this` keeps `messageId` as the answer of the conversation (the other stays a
 * variant), `tie` and `bad` keep the one shown. Rates as the choice says, unless the user rated an answer already.
 * Returns the chat's new visible leaf.
 */
export function pickArena(db: Database, userId: string, messageId: string, verdict: 'this' | 'tie' | 'bad'): { leafId: string; second: string; picked: string } {
  const m = ownAnswer(db, userId, messageId);
  const rows = db.all('SELECT * FROM ai_messages WHERE chat_id = ? ORDER BY created_at, rowid', m.chat_id);
  const extraOf = (r: Row) => parseJson<AiMessageExtra>(r.extra_json, {});
  // The second answer carries the comparison; `messageId` is either of the two. In a chain (A|B, B picked, then
  // B|C) the open comparison wins (`arenaSecond`, the same rule as the chat view).
  const dto = (r: Row) => ({ id: r.id as string, parentId: r.parent_id as string | null, extra: extraOf(r), row: r });
  const second = arenaSecond(rows.map(dto), dto(m))?.row;
  const arena = second && extraOf(second).arena;
  const first = arena && rows.find((r) => r.id === arena.pair && r.parent_id === second.parent_id);
  if (!second || !arena || !first) throw badRequest('Diese Antwort gehört zu keinem Vergleich');
  if (first.status === 'streaming' || second.status === 'streaming') throw conflict('Die Antwort läuft noch');
  const picked = verdict === 'this' ? (m.id as string) : verdict;
  const chat = db.get<{ current_leaf_id: string | null }>('SELECT current_leaf_id FROM ai_chats WHERE id = ?', m.chat_id);
  const messages = rows.map((r) => ({ id: r.id as string, parentId: r.parent_id as string | null, createdAt: r.created_at as string }));
  return db.transaction(() => {
    db.run('UPDATE ai_messages SET extra_json = ? WHERE id = ?', JSON.stringify({ ...extraOf(second), arena: { ...arena, picked } }), second.id);
    const rated = (id: string) => !!db.get('SELECT 1 FROM ai_feedback WHERE message_id = ?', id);
    const rate = (id: string, rating: 1 | -1) => {
      if (!rated(id)) setFeedback(db, userId, id, { rating }, 'arena');
    };
    if (verdict === 'this') rate(m.id, 1);
    else for (const id of [first.id, second.id]) rate(id, verdict === 'tie' ? 1 : -1);
    // "Diese nehmen": the chosen answer (and the newest messages below it) is what the chat shows and continues.
    const leafId = verdict === 'this' ? newestLeaf(messages, m.id) : (chat?.current_leaf_id ?? newestLeaf(messages, second.id));
    db.run('UPDATE ai_chats SET current_leaf_id = ? WHERE id = ?', leafId, m.chat_id);
    return { leafId, second: second.id as string, picked };
  });
}

/** Ratings per model in the period (since: ISO time or everything). */
export function feedbackStats(db: Database, since: string | null): AiFeedbackStats {
  const where = since ? 'WHERE updated_at >= ?' : '';
  const args = since ? [since] : [];
  const byModel = db
    .all(
      `SELECT COALESCE(model_id, '') AS key, MAX(model_name) AS label, SUM(CASE WHEN rating > 0 THEN 1 ELSE 0 END) AS up, SUM(CASE WHEN rating < 0 THEN 1 ELSE 0 END) AS down,
       SUM(CASE WHEN source = 'arena' THEN 1 ELSE 0 END) AS arena FROM ai_feedback ${where} GROUP BY model_id ORDER BY COUNT(*) DESC LIMIT 100`,
      ...args,
    )
    .map((r) => ({ key: String(r.key), label: planlessName(String(r.label || r.key || '–')), up: Number(r.up ?? 0), down: Number(r.down ?? 0), arena: Number(r.arena ?? 0) }));
  const counts = new Map<AiFeedbackReason, number>();
  for (const r of db.all<{ reasons_json: string }>(`SELECT reasons_json FROM ai_feedback ${where ? `${where} AND` : 'WHERE'} rating < 0 AND reasons_json <> '[]'`, ...args))
    for (const reason of feedbackOf(-1, r.reasons_json, null, null)?.reasons ?? []) counts.set(reason, (counts.get(reason) ?? 0) + 1);
  const reasons = [...counts].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count);
  return { byModel, reasons, total: byModel.reduce((n, r) => n + r.up + r.down, 0) };
}
