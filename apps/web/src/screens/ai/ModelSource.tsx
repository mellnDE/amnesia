import { useId } from 'react';
import { Globe, KeyRound, Server, SquareTerminal } from 'lucide-react';
import { t, type AiModelSource } from '@vault/shared';
import { BRAND_CLAUDE, BRAND_GEMINI, BRAND_OPENAI } from './brand-marks';

/**
 * Where a model comes from (2.35, P2, preview A2): the mark of whose quota it draws from, with a small sign of how it
 * is reached at its corner – a plan through a client (terminal), an API key (key), a server of one's own (no corner).
 * Replaces "(Abo)" in the names; the full text is the tooltip and the accessible name.
 */

const CLIENTS: Record<NonNullable<AiModelSource['client']>, string> = { 'claude-code': 'Claude Code', antigravity: 'Antigravity', chatgpt: 'ChatGPT' };

/** "Kontingent: Google · Abo über Antigravity · Firma" – what the badge says in words. */
export function sourceText(src: AiModelSource, isOwn?: boolean): string {
  if (src.quota === 'local') return [t('Lokaler Server, kein Kontingent'), src.account, isOwn && t('Persönlich')].filter(Boolean).join(' · ');
  const quota = src.quota === 'anthropic' ? 'Anthropic (Claude)' : src.quota === 'google' ? 'Google' : src.quota === 'openai' ? 'OpenAI' : t('Anbieter des API-Schlüssels');
  const access = src.access === 'plan' && src.client ? t('Abo über {client}', { client: CLIENTS[src.client] }) : t('API-Schlüssel');
  return [t('Kontingent: {quota}', { quota }), access, src.account, isOwn && t('Persönlich')].filter(Boolean).join(' · ');
}

function Mark({ quota, size }: { quota: AiModelSource['quota']; size: number }) {
  const gradId = useId();
  const brand = quota === 'anthropic' ? BRAND_CLAUDE : quota === 'google' ? BRAND_GEMINI : quota === 'openai' ? BRAND_OPENAI : null;
  if (brand)
    return (
      <svg className="ai-src-mark" width={size} height={size} viewBox="0 0 24 24" aria-hidden focusable="false">
        {brand.gradient && (
          <defs>
            <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor={brand.gradient[0]} />
              <stop offset="100%" stopColor={brand.gradient[1]} />
            </linearGradient>
          </defs>
        )}
        <path d={brand.path} fill={brand.gradient ? `url(#${gradId})` : (brand.color ?? 'currentColor')} />
      </svg>
    );
  return quota === 'local' ? <Server size={size} className="ai-src-mark" aria-hidden /> : <Globe size={size} className="ai-src-mark" aria-hidden />;
}

/** The badge in front of a model's name; nothing for a model without source (an older server). */
export function ModelBadge({ source, size = 16, isOwn }: { source?: AiModelSource; size?: number; isOwn?: boolean }) {
  if (!source) return null;
  const text = sourceText(source, isOwn);
  const corner = Math.round(size * 0.62);
  return (
    <span className={`ai-src is-${source.quota}${isOwn ? ' is-own' : ''}`} role="img" aria-label={text} title={text} style={{ width: size, height: size }} data-source={`${source.quota}-${source.access}`}>
      <Mark quota={source.quota} size={size} />
      {source.access !== 'local' && (
        <span className="ai-src-access" style={{ width: corner, height: corner }}>
          {source.access === 'plan' ? <SquareTerminal size={corner - 2} aria-hidden /> : <KeyRound size={corner - 2} aria-hidden />}
        </span>
      )}
    </span>
  );
}
