import { useEffect, useId, useRef, useState } from 'react';
import { Brain, ChevronDown, Wrench } from 'lucide-react';
import { locale, t } from '@vault/shared';
import { Timeline } from '../Message';
import { Reveal } from '../Reveal';
import { openExternal } from '../../../lib/util';
import { toggleDetails, type LiveTurnView } from './live-client';
import { routeLabel } from './live-ui';
import { LiveSheetHead, useLiveSheet } from './LiveControls';

/** Seconds with one decimal in the language of the interface. */
const secs = (ms: number) => `${(ms / 1000).toLocaleString(locale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s`;

/**
 * The details of the live mode (beta.3): per turn the question, who answered, the thoughts and tool steps as in the
 * chat (`Timeline`), the answer, the sources, the tokens and the times. A sheet from below, above the buttons (chosen by
 * the user from the preview over a column on the right); a modal dialog opened only from the bar (2.18.1, L-58).
 */
export function LiveDetails({ turns }: { turns: LiveTurnView[] }) {
  const list = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLElement>(null);
  const id = useId();
  const close = () => toggleDetails(false);
  useLiveSheet(box, 'details', close, true);
  // Follows the newest turn unless the user scrolled up.
  const stick = useRef(true);
  useEffect(() => {
    const el = list.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [turns]);
  return (
    <section ref={box} className="live-details" role="dialog" aria-modal="true" aria-labelledby={id} tabIndex={-1}>
      <LiveSheetHead id={id} title={t('Details')} closeLabel={t('Details schließen')} onClose={close} />
      <div
        className="live-details-list"
        ref={list}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {!turns.length && <p className="live-details-empty">{t('Sobald du etwas sagst, steht hier, was im Hintergrund passiert: Denkprozess, Werkzeuge, Tokens und Zeiten.')}</p>}
        {turns.map((turn) => (
          <LiveTurn key={turn.key} turn={turn} />
        ))}
      </div>
    </section>
  );
}

function LiveTurn({ turn }: { turn: LiveTurnView }) {
  const tools = turn.items.filter((i) => i.kind === 'tool').length;
  const thoughts = turn.items.some((i) => i.kind === 'thought');
  // Open while it runs, closed when done (as in the chat), unless the user chose.
  const [chosen, setChosen] = useState<boolean | null>(null);
  const open = chosen ?? turn.running;
  const m = turn.meta;
  const tokensPerSec = m?.tokensOut && m.durationMs ? (m.tokensOut / (m.durationMs / 1000)).toLocaleString(locale(), { maximumFractionDigits: 1 }) : null;
  const tm = turn.timing;
  const model = turn.route?.modelName || m?.modelName;
  return (
    <section className={`live-turn ${turn.running ? 'is-running' : ''}`}>
      <div className="live-turn-q">
        <span className="live-who">{t('Du')}</span>
        {turn.question}
      </div>
      {(model || turn.route) && (
        <div className="live-turn-model">
          {turn.route && <span className={`live-chip is-${turn.route.decision}`}>{t(routeLabel(turn.route))}</span>}
          {model && <span>{model}</span>}
        </div>
      )}
      {turn.items.length > 0 && (
        <div className={`ai-reasoning ${open ? 'is-open' : ''}`}>
          <button type="button" className="ai-reasoning-toggle" aria-expanded={open} onClick={() => setChosen(!open)}>
            {tools ? <Wrench size={14} /> : <Brain size={14} />}
            <span>
              {[
                turn.running ? t('Denkprozess') : m?.reasoningMs ? t('Hat {n} s nachgedacht', { n: Math.max(1, Math.round(m.reasoningMs / 1000)) }) : thoughts ? t('Gedanken') : t('Arbeitsschritte'),
                tools ? (tools === 1 ? t('1 Werkzeug') : t('{n} Werkzeuge', { n: tools })) : null,
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
            <ChevronDown size={14} className="ai-reasoning-chevron" />
          </button>
          <Reveal show={open}>
            <div className="ai-reasoning-body">
              <Timeline items={turn.items} live={turn.running} />
            </div>
          </Reveal>
        </div>
      )}
      {turn.answer && (
        <div className="live-turn-a">
          <span className="live-who">{t('KI')}</span>
          {turn.answer}
          {turn.interrupted && <span className="live-cut"> {t('(unterbrochen)')}</span>}
        </div>
      )}
      {turn.sources.length > 0 && (
        <div className="live-turn-sources">
          {turn.sources.map((s) => (
            <button key={s.n} type="button" className="live-source" title={s.url} onClick={() => openExternal(s.url)}>
              [{s.n}] {s.title || s.url}
            </button>
          ))}
        </div>
      )}
      {turn.unbacked && <p className="live-turn-unbacked">{t('Keine Aktion ausgeführt: Die Antwort sagt, es sei etwas erledigt, aber kein Werkzeug wurde aufgerufen.')}</p>}
      {(m || tm || turn.heard) && (
        <div className="live-turn-stats">
          {m?.tokensIn != null && <span title={t('Tokens hin')}>↑ {m.tokensIn}</span>}
          {m?.tokensOut != null && <span title={t('Tokens zurück')}>↓ {m.tokensOut}</span>}
          {tokensPerSec && <span>{t('{n} Tokens/s', { n: tokensPerSec })}</span>}
          {tm && <span>{t('Erkennung {s}', { s: secs(tm.sttMs) })}</span>}
          {tm?.routeMs != null && <span>{t('Entscheidung {s}', { s: secs(tm.routeMs) })}</span>}
          {tm?.thinkMs != null && <span>{t('Denken {s}', { s: secs(tm.thinkMs) })}</span>}
          {tm?.firstTokenMs != null && <span>{t('erstes Wort {s}', { s: secs(tm.firstTokenMs) })}</span>}
          {tm?.firstAudioMs != null && <span>{t('erster Ton {s}', { s: secs(tm.firstAudioMs) })}</span>}
          {tm && <span>{t('gesamt {s}', { s: secs(tm.totalMs) })}</span>}
          {turn.heard && (
            <span title={t('Vom letzten gesprochenen Wort bis zur ersten gehörten Silbe der Antwort; davon {p} Pause bis zum Turn-Ende', { p: secs(turn.heard.endMs) }) + (turn.heard.turnProb !== undefined ? ` · Smart Turn ${Math.round(turn.heard.turnProb * 100)} %` : '')}>
              {t('Stimme zu Stimme {s}', { s: secs(turn.heard.voiceMs) })}
            </span>
          )}
          {tm?.ttsFactor != null && (
            <span className={tm.ttsFactor > 1 ? 'live-stat-warn' : undefined} title={t('Rechenzeit der Sprachausgabe je Sekunde Ton; über 1 ist sie langsamer als Echtzeit')}>
              {t('Sprachausgabe {n}× Echtzeit', { n: tm.ttsFactor.toLocaleString(undefined, { maximumFractionDigits: 2 }) })}
            </span>
          )}
          {!!turn.dropouts && <span className="live-stat-warn">{t('{n} Aussetzer', { n: turn.dropouts })}</span>}
        </div>
      )}
    </section>
  );
}
