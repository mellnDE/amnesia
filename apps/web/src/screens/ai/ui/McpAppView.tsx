import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AppWindow, Send, X } from 'lucide-react';
import {
  locale,
  MCP_APP_LIMITS,
  MCP_APP_PROTOCOL,
  t,
  type AiMcpApp,
  type AiMcpAppResult,
  type AiMessageDTO,
  type AiPendingApproval,
  type AiThoughtItem,
  type AiToolDecision,
  type AiToolStep,
} from '@vault/shared';
import { api } from '../../../lib/connection';
import { confirm } from '../../../components/ui';
import { toast } from '../../../lib/store';
import { ask, setMcpAppContext, useAi } from '../store';

/**
 * Host side of MCP Apps (2.20, SEP-1865 / spec 2026-01-26): the view of an MCP tool call as a card under the round of
 * steps. It runs in the sandbox page `/api/v1/ai/mcp-app-sandbox` (opaque origin, CSP built by the server; no network
 * unless the admin allowed the declared domains). The view speaks JSON-RPC over postMessage with this component:
 * - `ui/initialize` → host info, capabilities and context (theme, CSS variables, locale, time zone, display mode);
 *   after `ui/notifications/initialized` the tool's arguments (`tool-input`) and result (`tool-result`) follow.
 * - `ui/notifications/size-changed` → height of the frame.
 * - `tools/call` → only tools of the same server, through the server with the usual approval (card here, never in the
 *   frame); `ui/message` → shown as a chip, sent only after a click; `ui/update-model-context` → kept with the answer
 *   for the next question; `ui/open-link` → new tab after a confirmation; `ui/request-display-mode` → stays inline.
 * Every message must come from this very frame; answers go only to it.
 */

type Rpc = { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };

const CSS_VARS: Record<string, string> = {
  '--color-background-primary': '--bg',
  '--color-background-secondary': '--bg-secondary',
  '--color-background-tertiary': '--bg-hover',
  '--color-text-primary': '--text',
  '--color-text-secondary': '--text-muted',
  '--color-text-tertiary': '--text-faint',
  '--color-text-danger': '--danger',
  '--color-text-success': '--success',
  '--color-text-warning': '--warning',
  '--color-border-primary': '--border',
  '--color-ring-primary': '--accent',
  '--font-sans': '--font-ui',
  '--font-mono': '--font-mono',
  '--border-radius-md': '--radius',
};

function hostTheme(): { theme: 'light' | 'dark'; styles: { variables: Record<string, string> } } {
  const cs = getComputedStyle(document.documentElement);
  const variables = Object.fromEntries(
    Object.entries(CSS_VARS)
      .map(([k, v]) => [k, cs.getPropertyValue(v).trim()])
      .filter(([, v]) => v),
  );
  return { theme: cs.colorScheme.includes('dark') ? 'dark' : 'light', styles: { variables } };
}

/** Text of a `ui/message` (the spec shows one content block; the SDK sends a list). */
function messageText(params: unknown): string | null {
  const p = (params && typeof params === 'object' ? params : {}) as { role?: unknown; content?: unknown };
  if (p.role !== undefined && p.role !== 'user') return null;
  const blocks = Array.isArray(p.content) ? p.content : [p.content];
  const text = blocks
    .map((b) => (b && typeof b === 'object' && (b as { type?: unknown }).type === 'text' && typeof (b as { text?: unknown }).text === 'string' ? (b as { text: string }).text : ''))
    .join('\n')
    .trim();
  return text ? text.slice(0, MCP_APP_LIMITS.message) : null;
}

const viewResult = (r: AiMcpAppResult) => {
  const { truncated: _t, ...rest } = r;
  return rest;
};

/** The views of the MCP tool calls of a round of steps (shown below it, also while the steps are folded). */
export function McpAppCards({
  message,
  items,
  approval,
}: {
  message: AiMessageDTO;
  items: AiThoughtItem[];
  approval: (pending: AiPendingApproval, decide: (d: AiToolDecision) => Promise<void>) => ReactNode;
}) {
  const on = useAi((s) => s.config?.mcp.apps !== false);
  const steps = items.flatMap((i) => (i.kind === 'tool' && i.step.app && i.step.state !== 'running' ? [i.step] : []));
  if (!steps.length) return null;
  if (!on)
    return (
      <div className="iu-card mcp-app-card is-off faint" role="note">
        {t('Interaktive Ansichten von MCP-Servern sind abgeschaltet.')}
      </div>
    );
  return (
    <>
      {steps.map((s) => (
        <McpAppCard key={s.id} message={message} step={s as AiToolStep & { app: AiMcpApp }} approval={approval} />
      ))}
    </>
  );
}

function McpAppCard({
  message,
  step,
  approval,
}: {
  message: AiMessageDTO;
  step: AiToolStep & { app: AiMcpApp };
  approval: (pending: AiPendingApproval, decide: (d: AiToolDecision) => Promise<void>) => ReactNode;
}) {
  const app = step.app;
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(140);
  const [pending, setPending] = useState<{ approval: AiPendingApproval; decide: (d: AiToolDecision) => Promise<void> } | null>(null);
  const [outbox, setOutbox] = useState<{ text: string; done: (ok: boolean) => void } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef({ approval: false, message: false });
  const title = app.tool.title || step.tool;
  // The latest values without restarting the frame.
  const cur = useRef({ message, step });
  cur.current = { message, step };

  useEffect(() => {
    let initialized = false;
    let lastContext = '';
    const win = () => frame.current?.contentWindow ?? null;
    const post = (m: unknown) => win()?.postMessage(m, '*');
    const reply = (id: unknown, result: unknown) => post({ jsonrpc: '2.0', id, result });
    const fail = (id: unknown, code: number, message: string) => post({ jsonrpc: '2.0', id, error: { code, message } });
    const base = `/ai/messages/${encodeURIComponent(cur.current.message.id)}/mcp-app/${encodeURIComponent(cur.current.step.id)}`;

    /** A tool of the same server, through the server; an approval card first where the rules ask for one. */
    const callTool = async (name: string, args: Record<string, unknown>): Promise<AiMcpAppResult> => {
      type Answer = { result?: AiMcpAppResult; approval?: AiPendingApproval & { nonce: string }; denied?: boolean };
      const first = await api.request<Answer>('POST', `${base}/tool`, { name, arguments: args });
      if (first.result) return first.result;
      if (!first.approval) throw new Error(t('Abgelehnt'));
      if (busy.current.approval) throw new Error(t('Eine andere Freigabe wartet noch'));
      busy.current.approval = true;
      const card = first.approval;
      try {
        const decision = await new Promise<AiToolDecision>((resolve) => setPending({ approval: card, decide: async (d) => resolve(d) }));
        const second = await api.request<Answer>('POST', `${base}/tool`, { name, arguments: args, approval: { nonce: card.nonce, decision } });
        if (second.result) return second.result;
        throw new Error(t('Vom Nutzer abgelehnt'));
      } finally {
        busy.current.approval = false;
        setPending(null);
      }
    };

    const onRequest = async (m: Rpc) => {
      const id = m.id;
      const params = (m.params && typeof m.params === 'object' ? m.params : {}) as Record<string, unknown>;
      const { step: s } = cur.current;
      switch (m.method) {
        case 'ui/initialize':
          return reply(id, {
            protocolVersion: MCP_APP_PROTOCOL,
            hostInfo: { name: 'vault-server', version: '2.20' },
            hostCapabilities: {
              openLinks: {},
              serverTools: {},
              logging: {},
              sandbox: { permissions: {}, csp: { connectDomains: s.app.csp?.connect ?? [], resourceDomains: s.app.csp?.resource ?? [] } },
            },
            hostContext: {
              ...hostTheme(),
              toolInfo: {
                tool: {
                  name: s.app.tool.name,
                  ...(s.app.tool.title ? { title: s.app.tool.title } : {}),
                  description: s.app.tool.description ?? '',
                  inputSchema: s.app.tool.inputSchema ?? { type: 'object' },
                },
              },
              displayMode: 'inline',
              availableDisplayModes: ['inline'],
              containerDimensions: { maxHeight: 1200 },
              locale: locale(),
              timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
              userAgent: 'vault-server',
              platform: 'web',
              deviceCapabilities: { touch: matchMedia('(pointer: coarse)').matches, hover: matchMedia('(hover: hover)').matches },
            },
          });
        case 'ping':
          return reply(id, {});
        case 'ui/request-display-mode':
          return reply(id, { mode: 'inline' });
        case 'tools/call': {
          const name = params.name;
          const args = params.arguments ?? {};
          if (typeof name !== 'string' || !args || typeof args !== 'object' || Array.isArray(args)) return fail(id, -32602, 'Invalid params');
          try {
            return reply(id, viewResult(await callTool(name, args as Record<string, unknown>)));
          } catch (e) {
            return fail(id, -32000, String((e as Error).message ?? e).slice(0, 300));
          }
        }
        case 'ui/message': {
          const text = messageText(params);
          if (!text) return fail(id, -32602, 'Invalid message format');
          if (busy.current.message) return fail(id, -32000, 'Message sending denied');
          busy.current.message = true;
          // Shown as a chip: only the user's click sends it (an app cannot write in the user's name on its own).
          const ok = await new Promise<boolean>((resolve) => setOutbox({ text, done: resolve }));
          busy.current.message = false;
          setOutbox(null);
          return ok ? reply(id, {}) : fail(id, -32000, 'Message sending denied');
        }
        case 'ui/update-model-context': {
          const value = {
            ...(Array.isArray(params.content) ? { content: params.content } : {}),
            ...(params.structuredContent && typeof params.structuredContent === 'object' ? { structuredContent: params.structuredContent as Record<string, unknown> } : {}),
          };
          const json = JSON.stringify(value);
          if (json.length > MCP_APP_LIMITS.context) return fail(id, -32000, 'Context update denied');
          if (json !== lastContext) {
            lastContext = json;
            try {
              await setMcpAppContext(cur.current.message, s.id, Object.keys(value).length ? value : null);
            } catch {
              return fail(id, -32000, 'Context update denied');
            }
          }
          return reply(id, {});
        }
        case 'ui/open-link': {
          let url: URL | null = null;
          try {
            url = typeof params.url === 'string' ? new URL(params.url) : null;
          } catch {
            url = null;
          }
          if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) return fail(id, -32000, 'Invalid URL');
          const ok = await confirm({
            title: t('Link öffnen?'),
            message: t('Die App „{name}“ möchte diese Adresse in einem neuen Tab öffnen: {url}', { name: title, url: url.href.slice(0, 500) }),
            okLabel: t('Öffnen'),
          });
          if (!ok) return fail(id, -32000, 'Link opening denied by user');
          window.open(url.href, '_blank', 'noopener,noreferrer');
          return reply(id, {});
        }
        default:
          return fail(id, -32601, 'Method not found');
      }
    };

    const onNotification = (m: Rpc) => {
      const params = (m.params && typeof m.params === 'object' ? m.params : {}) as Record<string, unknown>;
      if (m.method === 'ui/notifications/initialized') {
        if (initialized) return;
        initialized = true;
        const a = cur.current.step.app;
        post({ jsonrpc: '2.0', method: 'ui/notifications/tool-input', params: { arguments: a.input } });
        if (a.result) post({ jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: viewResult(a.result) });
        else if (cur.current.step.state !== 'done') post({ jsonrpc: '2.0', method: 'ui/notifications/tool-cancelled', params: { reason: cur.current.step.summary ?? 'error' } });
      } else if (m.method === 'ui/notifications/size-changed') {
        if (typeof params.height === 'number' && Number.isFinite(params.height)) setHeight(Math.max(60, Math.min(2000, Math.ceil(params.height))));
      }
      // `notifications/message` (logging) and anything else: nothing to do.
    };

    const on = (e: MessageEvent) => {
      const w = win();
      if (!w || e.source !== w) return;
      const m = (e.data ?? {}) as Rpc & { type?: unknown };
      if (m.type === 'vault-mcp-ready') return post({ type: 'vault-mcp-load', html: cur.current.step.app.html });
      if (m.jsonrpc !== '2.0' || typeof m.method !== 'string') return;
      if (m.id !== undefined && m.id !== null) void onRequest(m).catch((err) => setError(String((err as Error).message ?? err).slice(0, 300)));
      else onNotification(m);
    };
    window.addEventListener('message', on);
    const obs = new MutationObserver(() => {
      if (initialized) post({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: hostTheme() });
    });
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style', 'class'] });
    return () => {
      if (initialized) post({ jsonrpc: '2.0', id: 'teardown', method: 'ui/resource-teardown', params: { reason: 'unmount' } });
      window.removeEventListener('message', on);
      obs.disconnect();
    };
    // The frame starts once per view (a new step id is a new view).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step.id, app.html]);

  const src = api.url(`/ai/mcp-app-sandbox${app.cspToken ? `?t=${encodeURIComponent(app.cspToken)}` : ''}`);
  return (
    <div className={`iu-card mcp-app-card ${app.prefersBorder === false ? 'is-plain' : ''}`} data-mcp-app={step.id}>
      <div className="iu-head">
        <AppWindow size={16} />
        <span className="iu-title">{title}</span>
        <span className="grow" />
        <span className="faint mcp-app-source">{step.sourceName}</span>
      </div>
      <iframe
        key={`${step.id}:${app.cspToken ?? ''}`}
        ref={frame}
        className="iu-frame"
        title={t('App von {server}', { server: step.sourceName })}
        src={src}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        style={{ height }}
      />
      {pending && approval(pending.approval, pending.decide)}
      {outbox && (
        <div className="mcp-app-outbox" role="group" aria-label={t('Nachricht der App')}>
          <span className="mcp-app-outbox-label">{t('Die App möchte senden:')}</span>
          <span className="mcp-app-outbox-text">{outbox.text}</span>
          <span className="mcp-app-outbox-actions">
            <button
              className="btn primary small"
              onClick={() => {
                const text = outbox.text;
                outbox.done(true);
                void ask(text, []).catch(() => toast(t('Die Nachricht konnte nicht gesendet werden'), 'error'));
              }}
            >
              <Send size={13} /> {t('Senden')}
            </button>
            <button className="btn small" onClick={() => outbox.done(false)}>
              <X size={13} /> {t('Verwerfen')}
            </button>
          </span>
        </div>
      )}
      {error && (
        <div className="iu-error" role="status">
          ⚠ {error}
        </div>
      )}
      <div className="iu-foot">
        {app.csp && (app.csp.connect.length || app.csp.resource.length)
          ? t('Interaktive Ansicht von „{server}“, abgeschottet; darf nur {domains} erreichen', {
              server: step.sourceName,
              domains: [...new Set([...app.csp.connect, ...app.csp.resource])].join(', '),
            })
          : t('Interaktive Ansicht von „{server}“, läuft abgeschottet ohne Internet', { server: step.sourceName })}
        {app.blocked?.length ? <span title={app.blocked.join('\n')}> · {t('{n} Adressen gesperrt (nicht vom Admin freigegeben)', { n: app.blocked.length })}</span> : null}
      </div>
    </div>
  );
}
