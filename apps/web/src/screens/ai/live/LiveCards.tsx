import { useEffect, useMemo, useRef } from 'react';
import { fenced, parseUiSpec, splitUiBlocks, t, type AiMessageDTO } from '@vault/shared';
import { useAi } from '../store';
import { AnswerText } from '../ui/UiBlocks';
import { useLive } from './live-client';
import { noteLiveUiChange } from './live-ui-note';

/**
 * The cards of the current answer in the live sheet (2.20): views and mini apps are shown, never spoken. What the user
 * changes in them goes silently with the next spoken question (`live-ui-note.ts`).
 */

function titleOf(kind: 'ui' | 'app', source: string): string {
  if (kind === 'ui') {
    const p = parseUiSpec(source);
    return (p.ok && p.spec.title) || t('Ansicht');
  }
  const m = /<title[^>]*>([^<]{1,200})<\/title>/i.exec(source) ?? /<h[12][^>]*>([^<]{1,200})<\/h[12]>/i.exec(source);
  return m?.[1].trim() || t('Mini-App');
}

/** The newest finished answer of the conversation. */
function useCurrentAnswer(): AiMessageDTO | null {
  const chatId = useLive((s) => s.chatId);
  const messageId = useLive((s) => {
    for (let i = s.turns.length - 1; i >= 0; i--) if (s.turns[i].messageId && !s.turns[i].running) return s.turns[i].messageId;
    return null;
  });
  return useAi((s) => (messageId && s.chat?.id === chatId ? (s.chat.messages.find((m) => m.id === messageId) ?? null) : null));
}

export function LiveCards() {
  const message = useCurrentAnswer();
  const blocks = useMemo(() => (message ? splitUiBlocks(message.content).flatMap((b) => (b.kind !== 'md' && b.complete ? [b] : [])) : []), [message]);
  // Changed values: compared by content (a reload of the chat gives new objects with the same values).
  const seen = useRef<{ id: string; state: Record<string, string> } | null>(null);
  const uiState = message?.extra.uiState;
  useEffect(() => {
    if (!message) return;
    const now: Record<string, string> = {};
    for (const [k, v] of Object.entries(uiState ?? {})) now[k] = JSON.stringify(v ?? null);
    const before = seen.current?.id === message.id ? seen.current.state : null;
    seen.current = { id: message.id, state: now };
    if (!before) return;
    for (const [k, json] of Object.entries(now)) {
      if (before[k] === json) continue;
      const block = blocks.find((b) => String(b.index) === k);
      if (!block) continue;
      const raw = (uiState?.[k] ?? {}) as Record<string, unknown>;
      const values = block.kind === 'app' ? (raw.app && typeof raw.app === 'object' && !Array.isArray(raw.app) ? (raw.app as Record<string, unknown>) : { stand: raw.app ?? null }) : raw;
      if (Object.keys(values).length) noteLiveUiChange(`${message.id}:${k}`, titleOf(block.kind, block.source), values);
    }
  }, [message, uiState, blocks]);
  if (!message || !blocks.length) return null;
  const text = blocks.map((b) => fenced(b.kind, b.source)).join('\n\n');
  return (
    <div className="live-cards" aria-label={t('Ansichten der Antwort')}>
      <AnswerText message={message} text={text} streaming={false} />
    </div>
  );
}
