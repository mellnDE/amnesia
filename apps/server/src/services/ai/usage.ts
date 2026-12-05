// Usage statistics of the AI service: one row per request to a model (answers, small tasks, pictures). No contents.
import type { AiUsageKind, UserDTO } from '@vault/shared';
import { now, type Database, type Row } from '../../db.js';

export interface UsageRecord {
  user: UserDTO;
  model: Row;
  kind: AiUsageKind;
  tokensIn: number | null;
  tokensOut: number | null;
  durationMs: number;
  ok: boolean;
  errorCode?: string | null;
}

/** One request to a model (answers and small tasks). No contents. */
export function recordUsage(db: Database, u: UsageRecord) {
  try {
    const conn = db.get<{ name: string; type: string }>('SELECT name, type FROM ai_connections WHERE id = ?', u.model.connection_id);
    db.run(
      `INSERT INTO ai_usage (ts, user_id, user_name, connection_id, connection_name, provider, model_id, model_name, kind, tokens_in, tokens_out, duration_ms, ok, error_code)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      now(),
      u.user.id,
      u.user.displayName || u.user.username,
      u.model.connection_id,
      conn?.name ?? '',
      conn?.type ?? '',
      u.model.id,
      u.model.display_name || u.model.model_id,
      u.kind,
      u.tokensIn,
      u.tokensOut,
      u.durationMs,
      u.ok ? 1 : 0,
      u.errorCode ?? null,
    );
  } catch {
    // statistics never break an answer
  }
}
