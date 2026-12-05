import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, Sparkles } from 'lucide-react';
import { APP_ASK_LIMITS, APP_ASK_TIERS, t, tn, type AiAppAskInfo, type AiAppAskTarget, type AppAskTier } from '@vault/shared';
import { api } from '../../../lib/connection';
import { parseRoute } from '../../../lib/router';
import { useSettings } from '../../../lib/settings';
import { useAi } from '../store';

/**
 * Mini apps ask the AI (2.20, `vault.ai.ask`): the page's side of the bridge. The frame posts a question with an id;
 * the first one shows a bar in the card („Diese App möchte die KI fragen …“) and waits for the user's consent, then
 * each question goes to `POST /ai/app-ask` with the app's identity and the answer (or the error) goes back to the frame.
 * Without a host (HTML pages of an answer, the export) `vault.ai.ask` rejects. Questions show as a small log below.
 */

/** Who asks: the app's identity for the server and its stored consent, if the page knows it (answers: message extra). */
export interface AppAskHost {
  target: AiAppAskTarget;
  consent?: boolean | null;
  /** Shown in the bar: the consent of a note's block lasts only for this session. */
  sessionOnly?: boolean;
}

export interface AppAskRequest {
  prompt: string;
  opts: { json?: unknown; model?: string; system?: string; data?: string };
  reply: (r: { answer: unknown } | { error: string }) => void;
}

interface LogEntry {
  id: number;
  prompt: string;
  tier: AppAskTier;
  state: 'waiting' | 'running' | 'ok' | 'error';
  text?: string;
}

const LOG_MAX = 50;

/** The vault open in the browser: the default of data sources without "vault". */
function vaultHint(): string | undefined {
  const r = parseRoute(location.hash);
  return r.name === 'vault' || r.name === 'course' ? r.vaultId : undefined;
}

/** Whether mini apps may ask the AI at all (admin and the user's setting). */
export function useAppAskOn(): boolean {
  const on = useAi((s) => s.config?.tools?.appsAi);
  const mine = useSettings((s) => s.settings.ai.toolsAppsAi);
  return on === true && mine !== false;
}

const preview = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v)).replace(/\s+/g, ' ').slice(0, 160);

export function useAppAsk(host: AppAskHost | undefined): { handle: (r: AppAskRequest) => void; ui: ReactNode } {
  const on = useAppAskOn();
  const [consent, setConsent] = useState<boolean | null | undefined>(host?.consent ?? undefined);
  const [info, setInfo] = useState<AiAppAskInfo | null>(null);
  const [asking, setAsking] = useState(false);
  const [log, setLog] = useState<LogEntry[]>([]);
  const [open, setOpen] = useState(false);
  const queue = useRef<{ req: AppAskRequest; tier: AppAskTier; entry: number }[]>([]);
  const state = useRef({ host, consent, on, infoLoading: false });
  state.current.host = host;
  state.current.consent = consent;
  state.current.on = on;
  const seq = useRef(0);

  // A new app identity (another block shown in the same card) starts over.
  const targetKey = host ? JSON.stringify(host.target).slice(0, 300) : '';
  useEffect(() => {
    setConsent(host?.consent ?? undefined);
    setInfo(null);
    setLog([]);
    queue.current = [];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetKey]);

  const addLog = (e: Omit<LogEntry, 'id'>): number => {
    const id = seq.current++;
    setLog((l) => [...l, { ...e, id }].slice(-LOG_MAX));
    return id;
  };
  const patchLog = (id: number, patch: Partial<LogEntry>) => setLog((l) => l.map((e) => (e.id === id ? { ...e, ...patch } : e)));

  const run = (req: AppAskRequest, tier: AppAskTier, entry: number) => {
    const h = state.current.host;
    if (!h) return req.reply({ error: t('vault.ai ist hier nicht verfügbar') });
    patchLog(entry, { state: 'running' });
    api
      .aiAppAsk({ target: h.target, prompt: req.prompt, model: tier, ...(req.opts.json !== undefined ? { json: req.opts.json } : {}), ...(req.opts.system ? { system: req.opts.system } : {}), ...(req.opts.data ? { data: req.opts.data } : {}), vaultId: vaultHint() })
      .then(
        (r) => {
          patchLog(entry, { state: 'ok', text: preview(r.answer) });
          req.reply({ answer: r.answer });
        },
        (e: unknown) => {
          const msg = e instanceof Error ? e.message : String(e);
          patchLog(entry, { state: 'error', text: msg });
          req.reply({ error: msg });
        },
      );
  };

  const flush = (allowed: boolean) => {
    const waiting = queue.current;
    queue.current = [];
    for (const q of waiting) {
      if (allowed) run(q.req, q.tier, q.entry);
      else {
        patchLog(q.entry, { state: 'error', text: t('Nicht erlaubt') });
        q.req.reply({ error: t('Du hast dieser App KI-Fragen nicht erlaubt') });
      }
    }
  };

  const handle = (req: AppAskRequest) => {
    const { host: h, on: isOn } = state.current;
    if (!h) return req.reply({ error: t('vault.ai ist hier nicht verfügbar: Nur Mini-Apps in Antworten, in „Meine Apps“ und in Notizen dürfen die KI fragen') });
    if (!isOn) return req.reply({ error: t('KI-Fragen von Mini-Apps sind ausgeschaltet') });
    const prompt = req.prompt.trim();
    if (!prompt) return req.reply({ error: t('vault.ai.ask braucht eine Frage als Text') });
    if (prompt.length > APP_ASK_LIMITS.prompt) return req.reply({ error: t('Die Frage ist zu lang (höchstens {n} Zeichen)', { n: APP_ASK_LIMITS.prompt }) });
    const tier = (req.opts.model ?? 'standard') as AppAskTier;
    if (!APP_ASK_TIERS.includes(tier)) return req.reply({ error: t('„model“ muss „schnell“, „standard“ oder „stark“ sein') });
    const current = state.current.consent;
    if (current === false) return req.reply({ error: t('Du hast dieser App KI-Fragen nicht erlaubt') });
    const entry = addLog({ prompt: prompt.slice(0, 300), tier, state: current === true ? 'running' : 'waiting' });
    const r = { ...req, prompt };
    if (current === true) return run(r, tier, entry);
    queue.current.push({ req: r, tier, entry });
    if (queue.current.length > 20) {
      const dropped = queue.current.shift()!;
      patchLog(dropped.entry, { state: 'error', text: t('Zu viele offene Fragen') });
      dropped.req.reply({ error: t('Zu viele offene Fragen') });
    }
    // What the bar names: the model of the first question's tier and the stored consent.
    if (state.current.infoLoading) return;
    state.current.infoLoading = true;
    api.aiAppAskInfo(h.target, tier).then(
      (i) => {
        state.current.infoLoading = false;
        setInfo(i);
        if (i.consent !== null) {
          setConsent(i.consent);
          state.current.consent = i.consent;
          flush(i.consent);
        } else setConsent(null);
      },
      (e: unknown) => {
        state.current.infoLoading = false;
        const msg = e instanceof Error ? e.message : String(e);
        const waiting = queue.current;
        queue.current = [];
        for (const q of waiting) {
          patchLog(q.entry, { state: 'error', text: msg });
          q.req.reply({ error: msg });
        }
      },
    );
  };

  const decide = (allow: boolean) => {
    const h = state.current.host;
    if (!h) return;
    setAsking(true);
    api.aiAppAskConsent(h.target, allow).then(
      () => {
        setAsking(false);
        setConsent(allow);
        state.current.consent = allow;
        flush(allow);
      },
      (e: unknown) => {
        setAsking(false);
        const msg = e instanceof Error ? e.message : String(e);
        const waiting = queue.current;
        queue.current = [];
        for (const q of waiting) {
          patchLog(q.entry, { state: 'error', text: msg });
          q.req.reply({ error: msg });
        }
      },
    );
  };

  const waitingBar = consent === null && info && queue.current.length > 0;
  const ui = (
    <>
      {waitingBar && (
        <div className="iu-ask-consent" role="alertdialog" aria-label={t('KI-Fragen dieser App')}>
          <Sparkles size={14} />
          <div className="iu-ask-consent-text">
            <strong>{t('Diese App möchte die KI fragen ({model})', { model: info.model })}</strong>
            {info.sources.length > 0 && <span>{t('Mit Daten aus dem Vault: {sources}', { sources: info.sources.join(', ') })}</span>}
            {host?.sessionOnly && <span>{t('Gilt nur für diese Sitzung')}</span>}
          </div>
          <button type="button" className="btn small primary" disabled={asking} onClick={() => decide(true)}>
            {t('Erlauben')}
          </button>
          <button type="button" className="btn small ghost" disabled={asking} onClick={() => decide(false)}>
            {t('Nicht erlauben')}
          </button>
        </div>
      )}
      {(log.length > 0 || consent === false) && (
        <div className="iu-ask-log">
          <button type="button" className="iu-ask-log-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            {consent === false ? t('KI-Fragen nicht erlaubt') : tn(log.length, '{n} KI-Frage', '{n} KI-Fragen')}
          </button>
          {open && (
            <>
              <ol>
                {log.map((e) => (
                  <li key={e.id} className={`is-${e.state}`}>
                    <span className="iu-ask-q">{e.prompt}</span>
                    <span className="iu-ask-a">
                      {e.state === 'waiting' ? t('wartet auf Zustimmung') : e.state === 'running' ? t('läuft …') : e.state === 'error' ? `⚠ ${e.text ?? ''}` : `→ ${e.text ?? ''}`}
                    </span>
                  </li>
                ))}
              </ol>
              {consent !== undefined && consent !== null && (
                <button type="button" className="btn small ghost" disabled={asking} onClick={() => decide(!consent)}>
                  {consent ? t('KI-Fragen nicht mehr erlauben') : t('KI-Fragen doch erlauben')}
                </button>
              )}
            </>
          )}
        </div>
      )}
    </>
  );
  return { handle, ui };
}
