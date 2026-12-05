import { Loader2, Sparkles } from 'lucide-react';
import { t } from '@vault/shared';
import { useAiAvailable } from '../../lib/ai';
import { useSettings } from '../../lib/settings';
import { startHandoff } from './handoff';
import { ask } from './store';

/** Ask AI in a search field (start page, Spotlight): offered at all, and whether Enter asks it. */
export function useSearchAi(): { offered: boolean; enterAsks: boolean } {
  const aiOn = useAiAvailable();
  const inSearch = useSettings((s) => s.settings.ai.inSearch);
  const enter = useSettings((s) => s.settings.ai.spotlightEnter);
  const offered = aiOn && inSearch;
  return { offered, enterAsks: offered && enter };
}

/**
 * Hands the query of a search field over to a new chat. The field's position is remembered, so the chat
 * input glides in from there. Resolves true once the chat has the question (the route has switched).
 */
export async function askFromSearch(query: string, field: HTMLElement | null, folderId?: string | null): Promise<boolean> {
  const q = query.trim();
  if (!q) return false;
  const rect = field?.getBoundingClientRect();
  try {
    if (rect) startHandoff(rect);
    await ask(q, [], null, { push: true, fresh: true, ...(folderId ? { folderId } : {}) });
    return true;
  } catch {
    return false;
  }
}

/** The "Ask AI: „…“" row above (or below) the search results. */
export function AskAiRow({ query, sending, enterHint, onAsk }: { query: string; sending: boolean; enterHint: boolean; onAsk: () => void }) {
  return (
    <button type="button" className="spotlight-ai" role="option" tabIndex={-1} aria-disabled={sending || undefined} onClick={onAsk} disabled={sending}>
      {sending ? <Loader2 size={16} className="spin" /> : <Sparkles size={16} />}
      <span className="spotlight-ai-text">
        {t('Ask AI:')} <strong>„{query.trim()}“</strong>
      </span>
      {enterHint && <kbd className="overview-search-kbd hide-mobile">{t('Enter')}</kbd>}
    </button>
  );
}
