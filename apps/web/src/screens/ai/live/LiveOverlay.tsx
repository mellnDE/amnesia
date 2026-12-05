import { useEffect, useRef, useState } from 'react';
import { aiAnim, cachedColor, drawLiveFigure, isDarkColorScheme, isThemeMotionStill, rootVar, subscribeAiTheme, type LiveFigureState } from '../theme-figures';
import { createPortal } from 'react-dom';
import { Captions, CaptionsOff, Maximize2, Mic, MicOff, Minimize2, ScrollText, SlidersHorizontal, Square, SwitchCamera, Video, VideoOff, X } from 'lucide-react';
import { t } from '@vault/shared';
import { focusables, trapTarget } from '../../../lib/a11y';
import { motionMs } from '../../../lib/presence';
import { frame, STARS, voiceLevel, type Lines, type StatusMode } from '../status-galaxy';
import { decideLiveApproval, endLive, flipCamera, liveTick, liveVideo, setLiveDock, stopSpeaking, toggleCamera, toggleCaptions, toggleDetails, toggleLivePanel, toggleMute, useLive, type LivePhase } from './live-client';
import { ApprovalCard } from '../Message';
import { useAi } from '../store';
import { LiveModels, LivePanel, LiveTools } from './LiveControls';
import { LiveDetails } from './LiveDetails';
import { LiveTranscript } from './LiveTranscript';
import { LiveCards } from './LiveCards';
import { liveEscape } from './live-ui';

/**
 * The live mode (2.18, variant B chosen from the preview): the status galaxy of the chat, large, in the
 * middle; under it the chat's status line (word with shimmer, the tone as grey note), the captions, the camera as
 * picture in picture and a bar of round buttons (camera, microphone, captions, settings of the conversation, details,
 * in the vault's panel full screen, end).
 */

const WORDS: Record<LivePhase, string> = {
  connecting: 'Verbindet …',
  listen: 'Hört zu …',
  read: 'Versteht …',
  think: 'Denkt nach …',
  look: 'Schaut hin …',
  search: 'Sucht im Web …',
  tool: 'Schaut nach …',
  run: 'Führt aus …',
  speak: 'Spricht …',
  muted: 'Stumm',
  wait: 'Verbindet …',
  error: 'Fehler',
};

/** The figure of a phase (the camera look borrows the search beam). */
const figureOf = (p: LivePhase): StatusMode => (p === 'look' ? 'search' : p === 'connecting' || p === 'error' ? 'wait' : p);

/**
 * Where the conversation shows: the AI view always full screen (`host` chat); the vault's AI panel (`host` panel,
 * beta.5) in the panel next to the note, or full screen when switched there.
 */
/** Isolated 1s timer so LiveStage & LiveGalaxy do not re-render every second. */
function LiveClock({ startedAt }: { startedAt: number }) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => {
      if (!document.hidden) setTick((n) => n + 1);
    }, 1000);
    return () => window.clearInterval(id);
  }, []);
  const secs = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  return <span className="live-clock">{`${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`}</span>;
}

export function LiveOverlay({ host = 'chat' }: { host?: 'chat' | 'panel' }) {
  const open = useLive((s) => s.open);
  const dock = useLive((s) => s.dock);
  const full = host === 'chat' || dock === 'full';
  useEffect(() => {
    if (!open) return;
    // Escape in a full-screen conversation closes what is open first and only then ends it (L-52); in the panel it
    // belongs to the note. Both sheets take their own Escape first (useLiveSheet), this covers the rest. A held key
    // (repeat) does nothing, or it would close the details and end the call in one press.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.repeat || !full || e.defaultPrevented) return;
      const action = liveEscape(useLive.getState());
      if (action === 'close-details') toggleDetails(false);
      else if (action === 'close-panel') toggleLivePanel(null);
      else if (action === 'end') endLive();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [open, full]);
  if (!open) return null;
  if (!full) return <LiveStage layout="panel" host={host} />;
  return createPortal(<LiveStage layout="full" host={host} />, document.body);
}

/** The conversation: full screen, or in the vault's AI panel next to the note (beta.5, variant A chosen from the preview). */
function LiveStage({ layout, host }: { layout: 'full' | 'panel'; host: 'chat' | 'panel' }) {
  const view = useLive();
  const overlayRef = useRef<HTMLDivElement>(null);
  const word = t(WORDS[view.phase]);
  const full = layout === 'full';
  const speaking = view.phase === 'speak';
  const isError = view.phase === 'error';
  useEffect(() => {
    if (!full) return;
    const el = overlayRef.current;
    if (!el) return;
    const prev = document.activeElement as HTMLElement | null;
    if (!el.contains(prev)) {
      const list = focusables(el);
      (list[0] ?? el).focus({ preventScroll: true });
    }
    const onTab = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      if (document.querySelector('.modal-backdrop, .live-sheet, .live-details')) return;
      const list = focusables(el);
      if (!list.length) {
        e.preventDefault();
        el.focus();
        return;
      }
      const target = trapTarget(list.indexOf(document.activeElement as HTMLElement), list.length, e.shiftKey);
      if (target === null) return;
      e.preventDefault();
      list[target].focus();
    };
    document.addEventListener('keydown', onTab);
    return () => {
      document.removeEventListener('keydown', onTab);
      if (prev?.isConnected && (!document.activeElement || document.activeElement === document.body || el.contains(document.activeElement))) {
        prev.focus({ preventScroll: true });
      }
    };
  }, [full]);
  const status = (
    <div className="live-status">
      {/* The galaxy shows what happens; the line says it in words (the only live region, L-58). The details open
          from the bar only. */}
      <div className="ai-status live-status-line" role="status">
        <span key={word} className="ai-status-word ai-shimmer-text">
          {word}
        </span>
        {view.tone && <span className="ai-status-meta">{t('Stimme: {ton}', { ton: t(view.tone) })}</span>}
        {view.answerer && view.answerer.name && (
          <span className="ai-status-meta live-answerer">
            {view.answerer.decision === 'simple'
              ? t('Schnelles Modell: {name}', { name: view.answerer.name })
              : view.answerer.decision === 'tool'
                ? t('Ausführliches Modell (Auftrag): {name}', { name: view.answerer.name })
                : t('Ausführliches Modell: {name}', { name: view.answerer.name })}
          </span>
        )}
      </div>
      {/* Stops the AI's voice without saying anything (R-12); only while it speaks, the galaxy takes a tap too. */}
      {speaking && (
        <button type="button" className="live-stop" aria-label={t('Sprechen stoppen')} onClick={stopSpeaking}>
          <Square size={11} fill="currentColor" />
          {t('Stoppen')}
        </button>
      )}
    </div>
  );
  const body = (
    <>
      <div className="live-head">
        <span className="live-title">{view.title || t('Live-Gespräch')}</span>
        <LiveClock startedAt={view.startedAt} />
      </div>
      <LiveGalaxy phase={view.phase} onStop={speaking ? stopSpeaking : undefined} />
      <CameraPip on={view.camera} front={view.facing === 'user'} />
      <div className="live-status-wrap">
        {status}
        {view.note && (
          <div className={`live-note ${view.note.error ? 'is-error' : ''}`} role={view.note.error ? 'alert' : 'status'}>
            {view.note.text}
          </div>
        )}
        {view.captions && <LiveTranscript />}
        <LiveCards />
      </div>
      {view.approval && (
        <div className="live-approval">
          {/* The chat's card: what the tool would do, with its arguments; allow once, in this chat, always (beta.4). */}
          <ApprovalCard key={view.approval.approval.id} pending={view.approval.approval} onDecide={decideLiveApproval} />
          <div className="live-approval-hint">{t('Oder sag „ja“ bzw. „nein“. Ohne Antwort wird es nach {n} Minuten abgelehnt.', { n: useAi.getState().config?.live?.approvalMinutes ?? 10 })}</div>
        </div>
      )}
      <div className="live-dock">
        {/* Models, thinking and tools of this conversation (beta.4, variant B chosen from the preview: one sheet). */}
        {view.panel === 'settings' && (
          <LivePanel title={t('Einstellungen des Gesprächs')}>
            <p className="live-sheet-note">{t('Gilt für dieses Gespräch ab der nächsten Frage. Den Standard legst du in den Einstellungen fest.')}</p>
            <LiveModels />
            <LiveTools />
          </LivePanel>
        )}
        {view.details && <LiveDetails turns={view.turns} />}
        <div className="live-bar">
          <button type="button" className="live-btn" disabled={isError} aria-pressed={view.camera} title={view.camera ? t('Kamera aus') : t('Kamera an')} aria-label={view.camera ? t('Kamera aus') : t('Kamera an')} onClick={() => void toggleCamera()}>
            {view.camera ? <Video size={19} /> : <VideoOff size={19} />}
          </button>
          <button type="button" className="live-btn" disabled={isError} aria-pressed={view.muted} title={view.muted ? t('Mikrofon an') : t('Stumm schalten')} aria-label={view.muted ? t('Mikrofon an') : t('Stumm schalten')} onClick={toggleMute}>
            {view.muted ? <MicOff size={19} /> : <Mic size={19} />}
          </button>
          <button type="button" className="live-btn" disabled={isError} aria-pressed={view.captions} title={t('Untertitel')} aria-label={t('Untertitel')} onClick={toggleCaptions}>
            {view.captions ? <Captions size={19} /> : <CaptionsOff size={19} />}
          </button>
          <button type="button" className="live-btn" disabled={isError} data-live-sheet="settings" aria-haspopup="dialog" aria-pressed={view.panel === 'settings'} title={t('Einstellungen des Gesprächs')} aria-label={t('Einstellungen des Gesprächs')} onClick={() => toggleLivePanel('settings')}>
            <SlidersHorizontal size={18} />
          </button>
          <button type="button" className="live-btn" disabled={isError} data-live-sheet="details" aria-haspopup="dialog" aria-pressed={view.details} title={t('Details')} aria-label={t('Details')} onClick={() => toggleDetails()}>
            <ScrollText size={19} />
          </button>
          {host === 'panel' && (
            <button type="button" className="live-btn" disabled={isError} title={full ? t('Zurück ins Panel') : t('Vollbild')} aria-label={full ? t('Zurück ins Panel') : t('Vollbild')} onClick={() => setLiveDock(full ? 'panel' : 'full')}>
              {full ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
            </button>
          )}
          <button type="button" className="live-btn is-end" title={t('Beenden')} aria-label={t('Live-Modus beenden')} onClick={endLive}>
            <X size={20} />
          </button>
        </div>
      </div>
    </>
  );
  if (full)
    return (
      <div ref={overlayRef} tabIndex={-1} className={`live-overlay${isError ? ' is-error' : ''}`} role="dialog" aria-modal="true" aria-label={t('Live-Modus')}>
        {body}
      </div>
    );
  // Next to the note: no modal, the note stays usable.
  return (
    <section className={`live-overlay is-panel${isError ? ' is-error' : ''}`} aria-label={t('Live-Modus')}>
      {body}
    </section>
  );
}

function CameraPip({ on, front }: { on: boolean; front: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    const video = on ? liveVideo() : null;
    if (!el || !video) return;
    el.prepend(video);
    return () => video.remove();
  }, [on]);
  return (
    <div className={`live-cam ${on ? 'is-on' : ''} ${front ? 'is-front' : ''}`} ref={box} aria-hidden={!on}>
      {on && (
        <button type="button" className="live-cam-flip" title={t('Kamera wechseln')} aria-label={t('Kamera wechseln')} onClick={() => void flipCamera()}>
          <SwitchCamera size={14} />
        </button>
      )}
    </div>
  );
}

/** Size of the stars relative to the small galaxy's proportions. */
const STAR_SCALE = 0.45;

/** One clock for the large galaxy (s). */
const start = performance.now();
const now = () => (performance.now() - start) / 1000;

/** The status galaxy, large: the same 28 stars, figures and morph as in the chat (status-galaxy.ts). */
function LiveGalaxy({ phase, onStop }: { phase: LivePhase; onStop?: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const redrawStatic = useRef<(() => void) | null>(null);
  const animState = useRef<LiveFigureState>({ lastAt: 0, angle: 0, amp: 0.25 });
  const mode = figureOf(phase);
  const morph = useRef({ from: mode, to: mode, since: now() });
  useEffect(() => {
    if (morph.current.to !== mode) morph.current = { from: morph.current.to, to: mode, since: now() };
    redrawStatic.current?.();
  }, [mode]);

  useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext('2d');
    if (!el || !ctx) return;
    let raf = 0;
    let tickTimer = 0;
    let boxW = 0;
    let boxH = 0;
    let dpr = Math.min(3, window.devicePixelRatio || 1);
    const updateSize = () => {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) return;
      boxW = r.width;
      boxH = r.height;
      dpr = Math.min(3, window.devicePixelRatio || 1);
      const pw = Math.round(boxW * dpr);
      const ph = Math.round(boxH * dpr);
      if (el.width !== pw || el.height !== ph) {
        el.width = pw;
        el.height = ph;
      }
    };
    updateSize();
    const colorMemo = { v: -1, color: '' };
    const draw = (t: number) => {
      liveTick();
      if (!boxW || !boxH) updateSize();
      if (!boxW || !boxH) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const w = boxW;
      const h = boxH;
      const size = Math.min(w, h * 1.05);
      const cx = w / 2;
      const cy = h / 2;
      const reach = size * 0.46;
      // Finer stars than the proportions of the small one: large, those would be discs (decided from the screenshots).
      const unit = (size / 16) * STAR_SCALE;
      const color = cachedColor(el, colorMemo); // once per theme change (R5-R18)
      ctx.clearRect(0, 0, w, h);

      // Natur and Classic have figures of their own (2.34, theme-figures.ts); Space stays the galaxy of main.
      const style = aiAnim();
      if (style !== 'space') {
        drawLiveFigure(ctx, style, morph.current.to, w, h, t * 1000, voiceLevel(), color, rootVar('--border', '#888'), isDarkColorScheme(), animState.current);
        return;
      }

      ctx.fillStyle = color;
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(0.6, reach / 40);
      const lines: Lines = {
        line(x1, y1, x2, y2, alpha) {
          if (alpha <= 0.01) return;
          ctx.globalAlpha = Math.min(1, alpha);
          ctx.beginPath();
          ctx.moveTo(cx + x1 * reach, cy + y1 * reach);
          ctx.lineTo(cx + x2 * reach, cy + y2 * reach);
          ctx.stroke();
        },
      };
      const { from, to, since } = morph.current;
      const stars = frame(from, to, since, t, lines);
      for (let i = 0; i < STARS; i++) {
        const s = stars[i];
        if (s.o <= 0.01) continue;
        const rad = Math.max(0.45, s.r * unit * 0.9);
        const x = cx + s.x * reach;
        const y = cy + s.y * reach;
        if (i === 0)
          for (let g = 3; g > 0; g--) {
            ctx.globalAlpha = Math.min(1, s.o) * 0.16;
            ctx.beginPath();
            ctx.arc(x, y, rad * g * 0.95, 0, Math.PI * 2);
            ctx.fill();
          }
        ctx.globalAlpha = Math.min(1, s.o);
        ctx.beginPath();
        ctx.arc(x, y, rad, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    };

    const stopAll = () => {
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
      if (tickTimer) {
        window.clearInterval(tickTimer);
        tickTimer = 0;
      }
    };
    const sync = () => {
      stopAll();
      // R5-R20: a hidden tab draws nothing, but the live phase (listening → thinking → speaking) still moves on.
      if (document.hidden) {
        tickTimer = window.setInterval(liveTick, 250);
        return;
      }
      const style = aiAnim();
      const still = isThemeMotionStill(style);
      // Reduced motion or low-perf in Natur/Classic: draw statically once on state changes without a 60 fps rAF loop; Space stays unchanged.
      if (still && style !== 'space') {
        redrawStatic.current = () => {
          if (!document.hidden) draw(1.2);
        };
        redrawStatic.current();
        tickTimer = window.setInterval(liveTick, 150);
        return;
      }
      redrawStatic.current = null;
      const loop = () => {
        raf = 0;
        if (document.hidden) return;
        draw(!motionMs(1) ? 1.2 : now());
        raf = requestAnimationFrame(loop);
      };
      raf = requestAnimationFrame(loop);
    };
    const stopObserve = subscribeAiTheme(sync);
    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            updateSize();
            redrawStatic.current?.();
          })
        : null;
    ro?.observe(el);
    sync();
    return () => {
      stopObserve();
      ro?.disconnect();
      stopAll();
      redrawStatic.current = null;
    };
  }, []);

  // A tap on the speaking galaxy stops the voice (R-12); the button under it is the accessible way.
  return <canvas ref={canvas} className={`live-galaxy${onStop ? ' is-stoppable' : ''}`} data-mode={mode} aria-hidden="true" onClick={onStop} />;
}
