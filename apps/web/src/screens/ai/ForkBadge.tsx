import { GitFork } from 'lucide-react';
import { t, type AiChatSummary } from '@vault/shared';

/**
 * The fork symbol before a fork's title (2.25): from which chat, or that its original is gone. Own file so the vault's
 * AI panel can show it without pulling the AI sidebar into its chunk.
 */
export function ForkBadge({ chat }: { chat: Pick<AiChatSummary, 'forkOf'> }) {
  const f = chat.forkOf;
  if (!f) return null;
  const label = f.deleted || !f.chatId ? t('Fork, Original gelöscht') : f.title !== undefined ? t('Fork von „{title}“', { title: f.title || t('Neuer Chat') }) : t('Fork');
  return (
    <span className="ai-fork-badge" title={label} role="img" aria-label={label}>
      <GitFork size={12} aria-hidden />
    </span>
  );
}
