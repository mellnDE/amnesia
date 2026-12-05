import { useEffect, useRef, useState } from 'react';
import { t } from '@vault/shared';
import { api } from '../../../lib/connection';
import { useBlockData } from './useBlockData';
import { useAppAsk, type AppAskHost } from './app-ask';
import { appSendMode } from './app-send';
import { Send, X } from 'lucide-react';

/**
 * A mini app of an answer (2.20, ```vault-app) in the sandbox page `/api/ai/app-sandbox`: opaque origin, no network,
 * no popups. The app talks to us only by postMessage: its height, its title, its kept state (`vault.state.set`) and
 * results for the model (`vault.send`) and questions to the AI (`vault.ai.ask`, 2.20; only with `ask`, after the user's
 * consent – see app-ask.tsx). Every message is checked to come from this very frame.
 */

const THEME_VARS = ['--accent', '--accent-strong', '--accent-contrast', '--text', '--text-muted', '--text-faint', '--bg', '--bg-secondary', '--bg-elevated', '--bg-hover', '--border', '--danger', '--success', '--warning', '--font-ui', '--font-mono', '--radius'];

function themeVars(): Record<string, string> {
  const cs = getComputedStyle(document.documentElement);
  const out: Record<string, string> = Object.fromEntries(THEME_VARS.map((v) => [v, cs.getPropertyValue(v).trim()]));
  out.scheme = cs.colorScheme.includes('dark') ? 'dark' : 'light';
  return out;
}

export function AppView({
  html,
  saved,
  data,
  onState,
  onSend,
  onTitle,
  ask,
  big = false,
}: {
  html: string;
  saved?: unknown;
  /** Values of the vault declared by the block (2.20 extra "Daten aus dem Vault"). */
  data?: Record<string, unknown>;
  onState?: (state: unknown) => void;
  onSend?: (data: unknown, text: string) => void;
  onTitle?: (title: string) => void;
  /** Who asks the AI for `vault.ai.ask`; absent: it rejects (HTML pages of an answer). */
  ask?: AppAskHost;
  big?: boolean;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(160);
  const [error, setError] = useState<string | null>(null);
  // The latest callbacks without restarting the app.
  // Data the app declares in its HTML (2.20 extra): loaded with the viewer's rights; the app starts once it is there.
  const declared = useBlockData(html);
  const all = declared.data || data ? { ...declared.data, ...data } : undefined;
  const asker = useAppAsk(ask);
  const cb = useRef({ onState, onSend, onTitle, saved, data: all, pending: declared.pending, ask: asker.handle });
  cb.current = { onState, onSend, onTitle, saved, data: all, pending: declared.pending, ask: asker.handle };
  const waiting = useRef(false);
  // `vault.send` without the user's hand in this frame waits here for a click on "Senden" (W1-01, S-97).
  const [outbox, setOutbox] = useState<{ data: unknown; text: string } | null>(null);
  const lastDirect = useRef(0);
  const init = (win: Window) => win.postMessage({ type: 'init', html, theme: themeVars(), state: cb.current.saved ?? null, data: cb.current.data ?? {} }, '*');
  useEffect(() => {
    const win = frame.current?.contentWindow;
    if (!declared.pending && waiting.current && win) {
      waiting.current = false;
      init(win);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [declared.pending]);
  useEffect(() => {
    const on = (e: MessageEvent) => {
      const win = frame.current?.contentWindow;
      if (!win || e.source !== win) return;
      const m = (e.data ?? {}) as { type?: string; height?: unknown; title?: unknown; state?: unknown; data?: unknown; text?: unknown; message?: unknown; id?: unknown; prompt?: unknown; opts?: unknown };
      if (m.type === 'vault-app-ready') {
        if (cb.current.pending) waiting.current = true;
        else init(win);
      }
      else if (m.type === 'vault-app-height' && typeof m.height === 'number') setHeight(Math.max(80, Math.min(2000, Math.ceil(m.height))));
      else if (m.type === 'vault-app-title' && typeof m.title === 'string') cb.current.onTitle?.(m.title.slice(0, 200));
      else if (m.type === 'vault-app-state') {
        // A state that would not fit is dropped (the server limits it as well).
        if (JSON.stringify(m.state ?? null).length <= 48_000) cb.current.onState?.(m.state ?? null);
      } else if (m.type === 'vault-app-send') {
        const data = m.data ?? null;
        const text = typeof m.text === 'string' ? m.text.slice(0, 2000) : '';
        const mode = appSendMode({
          focused: !!frame.current && document.activeElement === frame.current,
          active: !!navigator.userActivation?.isActive,
          sinceLastDirect: Date.now() - lastDirect.current,
        });
        if (mode === 'direct') {
          lastDirect.current = Date.now();
          cb.current.onSend?.(data, text);
        } else setOutbox({ data, text });
      }
      else if (m.type === 'vault-app-error' && typeof m.message === 'string') setError(m.message.slice(0, 300));
      else if (m.type === 'vault-app-ask' && typeof m.id === 'number' && typeof m.prompt === 'string') {
        const id = m.id;
        const o = (m.opts && typeof m.opts === 'object' ? m.opts : {}) as Record<string, unknown>;
        const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
        cb.current.ask({
          prompt: m.prompt,
          opts: { json: o.json, model: str(o.model), system: str(o.system), data: str(o.data) },
          // Only to the frame that asked (and only while it is still there).
          reply: (r) => (frame.current?.contentWindow === win ? win.postMessage({ type: 'vault-ask-result', id, ...r }, '*') : undefined),
        });
      }
    };
    waiting.current = false;
    setOutbox(null);
    window.addEventListener('message', on);
    // Light/dark follows the app.
    const obs = new MutationObserver(() => frame.current?.contentWindow?.postMessage({ type: 'theme', theme: themeVars() }, '*'));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style', 'class'] });
    return () => {
      window.removeEventListener('message', on);
      obs.disconnect();
    };
  }, [html]);
  return (
    <>
      <iframe
        key={html}
        ref={frame}
        className="iu-frame"
        title={t('Mini-App')}
        src={api.url('/ai/app-sandbox')}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        // Long apps grow with their content up to `max-height` in the CSS (min(1200px, 85vh)); beyond it the frame scrolls.
        style={big ? undefined : { height }}
      />
      {asker.ui}
      {outbox && (
        <div className="mcp-app-outbox" role="group" aria-label={t('Nachricht der Mini-App')}>
          <span className="mcp-app-outbox-label">{t('Die Mini-App möchte senden:')}</span>
          <span className="mcp-app-outbox-text">{outbox.text || t('Eingaben der Mini-App')}</span>
          <span className="mcp-app-outbox-actions">
            <button
              className="btn primary small"
              onClick={() => {
                const { data, text } = outbox;
                setOutbox(null);
                cb.current.onSend?.(data, text);
              }}
            >
              <Send size={13} /> {t('Senden')}
            </button>
            <button className="btn small" onClick={() => setOutbox(null)}>
              <X size={13} /> {t('Verwerfen')}
            </button>
          </span>
        </div>
      )}
      {error && (
        <div className="iu-error" role="status">
          ⚠ {t('Fehler in der Mini-App: {message}', { message: error })}
        </div>
      )}
    </>
  );
}
