// Hints in the chat list (2.25.1, D1): a chat whose answer waits for the user's OK, or whose last answer failed, shows a
// small mark next to its title (and a collapsed folder one for its chats). The server derives the hint
// (`AiChatSummary.attention`); this tab patches it itself for the answers it streams (their live events are skipped).
import { useEffect } from 'react';
import { create } from 'zustand';
import { Hand, MessageCircleQuestion, TriangleAlert } from 'lucide-react';
import { attentionKey, t, tn, type AiChatAttention, type AiChatSummary } from '@vault/shared';

const SEEN_KEY = 'vault.ai.seenAttention';
/** At most this many seen failures are remembered (the oldest go). */
const SEEN_MAX = 300;

function readSeen(): Record<string, string> {
  try {
    const raw = JSON.parse(localStorage.getItem(SEEN_KEY) ?? '{}');
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/**
 * Failures the user has looked at (chat opened): chat id → key of the failure. An error stays until the next good
 * answer (it is still the chat's state: "Erneut versuchen" is there), but once seen it is shown muted. Per device
 * (localStorage) – a hint, not data.
 */
export const useSeenAttention = create<{ seen: Record<string, string> }>(() => ({ seen: typeof localStorage === 'undefined' ? {} : readSeen() }));

export function markAttentionSeen(chatId: string, a: AiChatAttention | undefined) {
  if (!a || a.kind !== 'error') return;
  const key = attentionKey(a);
  const seen = useSeenAttention.getState().seen;
  if (seen[chatId] === key) return;
  const next = { ...seen, [chatId]: key };
  const ids = Object.keys(next);
  if (ids.length > SEEN_MAX) for (const id of ids.slice(0, ids.length - SEEN_MAX)) delete next[id];
  useSeenAttention.setState({ seen: next });
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify(next));
  } catch {
    // private mode, full: only for this session
  }
}

export const attentionSeen = (chatId: string, a: AiChatAttention | undefined, seen: Record<string, string>) => !!a && a.kind === 'error' && seen[chatId] === attentionKey(a);

/** The hint in words (tooltip and screen readers). */
export function attentionText(a: AiChatAttention): string {
  if (a.kind === 'approval') {
    if (a.ask) return t('Die KI hat eine Rückfrage an dich');
    return a.tool ? t('Wartet auf deine Zustimmung: {tool}', { tool: a.tool }) : t('Wartet auf eine Zustimmung');
  }
  const why =
    a.reason === 'unreachable'
      ? t('Fehler: Modell nicht erreichbar')
      : a.reason === 'quota'
        ? t('Fehler: Kontingent aufgebraucht')
        : a.reason === 'rate'
          ? t('Fehler: zu viele Anfragen (Rate-Limit)')
          : a.reason === 'model'
            ? t('Fehler: Modell nicht verfügbar oder gesperrt')
            : a.reason === 'interrupted'
              ? t('Antwort unterbrochen (Server-Neustart)')
              : t('Fehler bei der letzten Antwort');
  // A run of the server without an answer to show (queue, scheduled task) or a goal paused by failed checks (D2V-09).
  return a.messageId === null ? `${why}\n${t('Ein automatischer Lauf ist fehlgeschlagen.')}` : why;
}

/** The mark next to a chat's title. `active`: the chat is open – a failure counts as seen. */
export function AttentionMark({ chatId, attention, active }: { chatId: string; attention: AiChatAttention | undefined; active?: boolean }) {
  const seen = useSeenAttention((s) => attentionSeen(chatId, attention, s.seen));
  useEffect(() => {
    if (active) markAttentionSeen(chatId, attention);
  }, [active, chatId, attention]);
  if (!attention) return null;
  const text = attentionText(attention);
  const Icon = attention.kind === 'error' ? TriangleAlert : attention.ask ? MessageCircleQuestion : Hand;
  return (
    <span className={`ai-chat-attn is-${attention.kind}${seen ? ' is-seen' : ''}`} data-attention={attention.kind} title={text} role="img" aria-label={text}>
      <Icon size={12} aria-hidden="true" />
    </span>
  );
}

/** A collapsed folder: one mark for its chats (approval first), with how many. */
export function FolderAttention({ chats }: { chats: AiChatSummary[] }) {
  const seen = useSeenAttention((s) => s.seen);
  const approvals = chats.filter((c) => c.attention?.kind === 'approval').length;
  const errors = chats.filter((c) => c.attention?.kind === 'error' && !attentionSeen(c.id, c.attention, seen)).length;
  if (!approvals && !errors) return null;
  const parts = [approvals && tn(approvals, '1 Chat wartet auf Zustimmung', '{n} Chats warten auf Zustimmung'), errors && tn(errors, '1 Chat mit Fehler', '{n} Chats mit Fehler')].filter(Boolean).join(', ');
  const kind = approvals ? 'approval' : 'error';
  const Icon = approvals ? Hand : TriangleAlert;
  const n = approvals + errors;
  return (
    <span className={`ai-chat-attn ai-folder-attn is-${kind}`} data-attention={kind} title={parts} role="img" aria-label={parts}>
      <Icon size={11} aria-hidden="true" />
      {n > 1 && <span className="ai-folder-attn-n">{n}</span>}
    </span>
  );
}
