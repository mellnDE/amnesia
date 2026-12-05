// Hints in the chat list (2.25.1, D1): a chat waits for the user's OK (tool approval, a question of `ask_user`) or its
// last answer failed (provider not reachable, quota used up, rate limit, model not allowed, cut off, other).

/** Why the last answer of a chat failed – a short, fixed set (the list shows a word, not the provider's text). */
export type AiChatErrorReason = 'unreachable' | 'quota' | 'rate' | 'model' | 'interrupted' | 'other';

export const AI_CHAT_ERROR_REASONS: readonly AiChatErrorReason[] = ['unreachable', 'quota', 'rate', 'model', 'interrupted', 'other'];

/**
 * What a chat of the list wants from the user. Readers of a shared chat get the kind only (no tool, no reason: those
 * would tell the owner's setup – which tools, which plan, which limits).
 */
export type AiChatAttention =
  | {
      kind: 'approval';
      /** The answer waiting (the card is there). */
      messageId: string;
      /** A question of the model (`ask_user`) instead of a tool call waiting for an OK. Owner only. */
      ask?: boolean;
      /** Name of the tool waiting (owner only). */
      tool?: string;
    }
  | {
      kind: 'error';
      /** The failed answer; null when a run of the server could not even start one (queue, goal, scheduled task). */
      messageId: string | null;
      /** When it failed (for "seen": a newer failure is not seen yet). */
      at: string;
      /** Owner only. */
      reason?: AiChatErrorReason;
    };

/** Key of a hint: the "seen" mark of an error belongs to this failure, not to the chat. */
export function attentionKey(a: AiChatAttention): string {
  return a.kind === 'approval' ? `a:${a.messageId}` : `e:${a.messageId ?? ''}:${a.at}`;
}

/**
 * Sorts an error into one of the reasons. `status`/`code`: of the provider's answer where known (stored with the
 * answer), else only the text (older answers, runs refused before an answer existed).
 */
export function chatErrorReason(o: { message: string | null | undefined; status?: number; code?: string; interrupted?: boolean }): AiChatErrorReason {
  if (o.interrupted) return 'interrupted';
  const text = String(o.message ?? '');
  const code = String(o.code ?? '');
  const status = o.status ?? (Number(/^(\d{3}):/.exec(text)?.[1]) || undefined);
  if (/usage_limit|insufficient_quota|quota|billing|credit/i.test(code) || status === 402 || /Nutzungslimit|Kontingent|hit your limit|usage limit|quota|credit balance|Guthaben|Tageslimit|Bilder pro Tag/i.test(text)) return 'quota';
  if (status === 429 || code === 'rate_limited' || /Zu viele Anfragen|rate.?limit|too many requests/i.test(text)) return 'rate';
  if (
    /model_not_found|not_eligible|model_not_allowed/i.test(code) ||
    /Modell\b.*(nicht (freigegeben|verfügbar|gefunden|erlaubt|mehr|zur Verfügung)|gesperrt)|model\b.*(not (found|supported|allowed|available)|does not exist)|darf sein Abo hier nicht nutzen/i.test(text)
  )
    return 'model';
  if (status === 502 || status === 503 || status === 504 || status === 408 || /^Verbindung fehlgeschlagen|nicht erreichbar|ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|fetch failed|Zeitüberschreitung|timed? ?out|nicht verfügbar|unavailable|Service Unavailable|Bad Gateway/i.test(text)) return 'unreachable';
  return 'other';
}
