import { useEffect, useRef } from 'react';
import { aiAnim, cachedColor, drawStatusFigure, isDarkColorScheme, isThemeMotionStill, rootVar, subscribeAiTheme, type StatusFigureMode } from './theme-figures';
import { frame, STARS, type StatusMode } from './status-galaxy';

/** Edge length on screen (px): clearly taller than the status line's letters (2.13.1: was 16). */
const SIZE = 26;

/** One clock for all of them (seconds since the first one appeared). */
const start = typeof performance === 'undefined' ? 0 : performance.now();
const now = () => (performance.now() - start) / 1000;

const spaceMode = (m: StatusFigureMode): StatusMode => (m === 'approval' ? 'wait' : m === 'image' ? 'tool' : m);

/**
 * The figure the last status galaxy showed when it went away: a new one (the next round of thinking, the wait after
 * it) that appears right after takes over from there, so the stars fly on instead of starting over.
 */
const lastSeenByScope = new Map<string, { mode: StatusMode; at: number }>();

/** The galaxy in front of the status line: each phase its own figure, a change of phase morphs (status-galaxy.ts). */
export function StatusGalaxy({ mode, scope = 'main' }: { mode: StatusFigureMode; scope?: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const stillDraw = useRef<(() => void) | null>(null);
  const morph = useRef<{ from: StatusMode; to: StatusFigureMode; since: number }>((() => {
    const prev = lastSeenByScope.get(scope);
    return {
      from: prev && now() - prev.at < 0.4 ? prev.mode : spaceMode(mode),
      to: mode,
      since: now(),
    };
  })());
  const figMorph = useRef<{ from: StatusFigureMode; to: StatusFigureMode; since: number }>({
    from: mode,
    to: mode,
    since: now(),
  });

  useEffect(() => {
    if (morph.current.to !== mode) {
      // From the figure as it is now (mid-morph: the one it was heading for).
      morph.current = { from: spaceMode(morph.current.to), to: mode, since: now() };
    }
    if (figMorph.current.to !== mode) {
      figMorph.current = { from: figMorph.current.to, to: mode, since: now() };
    }
    stillDraw.current?.();
  }, [mode]);

  useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext('2d');
    if (!el || !ctx) return;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    el.width = SIZE * dpr;
    el.height = SIZE * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const c = SIZE / 2;
    const reach = SIZE * 0.46;
    const unit = SIZE / 16;
    const lines = {
      line(x1: number, y1: number, x2: number, y2: number, alpha: number) {
        if (alpha <= 0.01) return;
        ctx.globalAlpha = Math.min(1, alpha);
        ctx.beginPath();
        ctx.moveTo(c + x1 * reach, c + y1 * reach);
        ctx.lineTo(c + x2 * reach, c + y2 * reach);
        ctx.stroke();
      },
    };
    const colorMemo = { v: -1, color: '' };
    const draw = (t: number) => {
      const style = aiAnim();
      ctx.clearRect(0, 0, SIZE, SIZE);
      // Natur and Classic have figures of their own (2.34, theme-figures.ts); Space stays the galaxy of main.
      if (style !== 'space') {
        const figColor = rootVar('--accent', style === 'honey' ? '#fcc419' : '#888');
        const border = rootVar('--border', '#888');
        const dark = isDarkColorScheme();
        const fm = figMorph.current;
        const p = fm.from !== fm.to && !isThemeMotionStill(style) ? Math.min(1, Math.max(0, (t - fm.since) / 0.2)) : 1;
        if (p < 1) {
          ctx.globalAlpha = 1 - p;
          drawStatusFigure(ctx, style, fm.from, SIZE, t * 1000, figColor, border, dark);
          ctx.globalAlpha = p;
          drawStatusFigure(ctx, style, fm.to, SIZE, t * 1000, figColor, border, dark);
        } else {
          ctx.globalAlpha = 1;
          drawStatusFigure(ctx, style, fm.to, SIZE, t * 1000, figColor, border, dark);
        }
        ctx.globalAlpha = 1;
        return;
      }
      const color = cachedColor(el, colorMemo);
      ctx.fillStyle = color;
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(0.6, reach / 40);
      const { from, to, since } = morph.current;
      const stars = frame(from, spaceMode(to), since, t, lines);
      for (let i = 0; i < STARS; i++) {
        const s = stars[i];
        if (s.o <= 0.01) continue;
        const r = Math.max(0.45, s.r * unit * 0.9);
        const x = c + s.x * reach;
        const y = c + s.y * reach;
        if (i === 0) {
          // The core glows.
          for (let g = 3; g > 0; g--) {
            ctx.globalAlpha = Math.min(1, s.o) * 0.16;
            ctx.beginPath();
            ctx.arc(x, y, r * g * 0.95, 0, Math.PI * 2);
            ctx.fill();
          }
        }
        ctx.globalAlpha = Math.min(1, s.o);
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    };

    let raf = 0;
    const sync = () => {
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
      const style = aiAnim();
      const still = isThemeMotionStill(style);
      if (still) {
        stillDraw.current = () => {
          morph.current.from = spaceMode(morph.current.to);
          figMorph.current.from = figMorph.current.to;
          draw(1.2);
        };
        if (!document.hidden) stillDraw.current();
        return;
      }
      stillDraw.current = null;
      if (document.hidden) return;
      const loop = () => {
        raf = 0;
        if (document.hidden) return;
        draw(now());
        raf = requestAnimationFrame(loop);
      };
      raf = requestAnimationFrame(loop);
    };
    const stopObserve = subscribeAiTheme(sync);
    sync();
    return () => {
      stopObserve();
      if (raf) cancelAnimationFrame(raf);
      stillDraw.current = null;
      lastSeenByScope.set(scope, { mode: spaceMode(morph.current.to), at: now() });
    };
  }, [scope]);

  return <canvas ref={canvas} className="ai-status-galaxy" data-mode={mode} style={{ width: SIZE, height: SIZE }} aria-hidden="true" />;
}
