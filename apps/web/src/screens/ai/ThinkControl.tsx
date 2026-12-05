import { useEffect, useRef, useState } from 'react';
import { usePopover } from '../../lib/use-popover';
import { useFitInView } from './fit-pop';
import { Brain, ChevronDown, ChevronUp } from 'lucide-react';
import { AI_DEFAULT_EFFORTS, clampEffort, t, type AiModelInfo, type AiEffort } from '@vault/shared';
import { useSettings } from '../../lib/settings';
import { useAi } from './store';
import { EFFORT_NAMES } from './effort';
import { EffortSparkles } from './EffortSparkles';
import { drawPillIcon, isDarkColorScheme, isThemeMotionStill, mountFigureCanvas, rootVar, useAiAnim } from './theme-figures';

const PILL_ICON_SIZE = 16;

/** Draws the theme-specific pill icon (honeycomb, swaying leaf, classic ring) or Space's Lucide Brain unchanged. */
function ThinkPillIcon({ on }: { on: boolean }) {
  const style = useAiAnim();
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (style === 'space' || !ref.current) return;
    return mountFigureCanvas(
      ref.current,
      PILL_ICON_SIZE,
      () => style === 'leaf' && on && !isThemeMotionStill(style),
      (ctx, t) => {
        drawPillIcon(ctx, style, on, rootVar('--accent', '#888'), t, rootVar('--text-muted', '#888'), PILL_ICON_SIZE, isDarkColorScheme());
      },
      33,
    );
  }, [style, on]);

  if (style === 'space') return <Brain size={14} />;
  return <canvas ref={ref} className="ai-think-pill-icon" aria-hidden="true" style={{ width: PILL_ICON_SIZE, height: PILL_ICON_SIZE }} />;
}

/**
 * Thinking in the input, like ChatGPT: a button switches it on and off, the arrow next to it opens a small
 * window above with a slider for how hard the model thinks (the model's levels; per question, the personal
 * setting is the default).
 */
export function ThinkControl({ model }: { model: AiModelInfo }) {
  const thinkPref = useSettings((s) => s.settings.ai.think);
  const effortPref = useSettings((s) => s.settings.ai.effort);
  const thinkChoice = useAi((s) => s.think);
  const effortChoice = useAi((s) => s.effort);
  const [open, setOpen] = useState(false);
  const pop = useRef<HTMLDivElement>(null);
  useFitInView(pop, open);
  const box = useRef<HTMLDivElement>(null);
  const slider = useRef<HTMLInputElement>(null);
  const think = thinkChoice ?? thinkPref;
  const levels: AiEffort[] = model.efforts?.length ? model.efforts : AI_DEFAULT_EFFORTS;
  const wanted = effortChoice ?? effortPref;
  // The wanted level falls back to the next lower one the model has – as the server picks it (2.35, `clampEffort`).
  const index = Math.max(0, levels.indexOf(clampEffort(wanted, levels) ?? levels[0]));
  const name = t(EFFORT_NAMES[levels[index]]);
  const atMax = levels.length > 1 && index === levels.length - 1;
  const pick = (i: number) => useAi.setState({ think: true, effort: levels[i] });
  /** Position of a level on the track (0…1). */
  const share = (i: number) => (levels.length > 1 ? i / (levels.length - 1) : 1);

  usePopover(box, open, () => setOpen(false));
  useEffect(() => {
    if (open) slider.current?.focus();
  }, [open]);

  return (
    <div ref={box} className={`ai-think ${think ? 'is-on' : ''} ${think && atMax ? 'is-max' : ''}`}>
      {/* The highest level shows on the button too: a flowing gradient ring and a few stars. */}
      <EffortSparkles on={think && atMax} pill />
      <button
        type="button"
        className="ai-think-main"
        aria-pressed={think}
        aria-label={think ? t('Nachdenken: {level}', { level: name }) : t('Nachdenken')}
        title={think ? `${t('Das Modell denkt vor der Antwort nach')} · ${name}` : t('Antwortet ohne Nachdenken (schneller)')}
        onClick={() => useAi.setState({ think: !think })}
      >
        <ThinkPillIcon on={think} />
        <span>{t('Nachdenken')}</span>
        {think && <span className="ai-think-level">{name}</span>}
      </button>
      <button
        type="button"
        className="ai-think-more"
        aria-label={t('Stufe wählen')}
        title={t('Stufe wählen')}
        aria-expanded={open}
        onClick={() => {
          if (!think) useAi.setState({ think: true });
          setOpen(!open);
        }}
      >
        {open ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
      </button>
      {open && (
        <div ref={pop} className="ai-think-pop" role="dialog" aria-label={t('Gründlichkeit')}>
          <div className="ai-think-head">
            <span>{t('Gründlichkeit')}</span>
            <strong>{name}</strong>
          </div>
          <div className={`ai-effort-track ${atMax ? 'is-max' : ''}`} style={{ '--fill-n': share(index) } as React.CSSProperties}>
            {levels.map((l, i) => (
              <span key={l} className={`ai-effort-dot ${i <= index ? 'is-on' : ''}`} style={{ '--at': share(i) } as React.CSSProperties} />
            ))}
            {/* The highest level glitters like a small galaxy: it fades in (with a burst) and out again. */}
            <EffortSparkles on={atMax} thumb={share(index)} count={levels.length} />
            <input
              ref={slider}
              type="range"
              className="ai-effort-slider"
              min={0}
              max={levels.length - 1}
              step={1}
              value={index}
              aria-label={t('Nachdenken')}
              aria-valuetext={name}
              onChange={(e) => pick(Number(e.target.value))}
            />
            {/* Drawn thumb: glides with --fill-n (the native one only takes the input). */}
            <span className="ai-effort-thumb" aria-hidden="true" />
          </div>
          <div className="ai-think-names">
            {levels.map((l, i) => (
              <button
                key={l}
                type="button"
                className={i === index ? 'is-active' : ''}
                onClick={() => {
                  pick(i);
                  setOpen(false);
                }}
              >
                {t(EFFORT_NAMES[l])}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
