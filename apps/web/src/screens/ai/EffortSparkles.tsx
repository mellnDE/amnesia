import { useEffect, useRef } from 'react';
import { aiAnim, drawPillMax, drawSliderFigure, isThemeMotionStill, observeAiTheme, PILL_MAX_SPILL, type AiAnim } from './theme-figures';
import { css, galaxyTones } from '../../components/galaxy-colors';
import { rgb01 } from '../../components/GalaxyCanvas';

/** Stars over the slider; a few more spill over its edge. */
const STARS = 42;
/** Room around the track the sparkle may use (px). */
export const SPILL = 10;
/** Horizontal padding inside the slider track (`--pad: 15px` in styles.css). */
const PAD = 15;
const BURST = 16;
/** The burst when the level is reached: slow enough to be seen. */
const BURST_MS = 1600;
/** Time constant of fading in and out (ms): about a second until the sparkle is fully there or gone. */
const FADE_MS = 380;
/** How long the stars appear one after another when it comes on (ms). */
const STAGGER_MS = 900;

interface Star {
  x: number;
  y: number;
  size: number;
  speed: number;
  phase: number;
  tone: number;
  /** Share (0…1) of the stagger before this star appears. */
  delay: number;
  /** Over the filled track (white light) or beside it (the galaxy's tones). */
  inside: boolean;
}

/** A small generator so the stars stand in the same places every time the popover opens. */
function seeded(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const smooth = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));

/**
 * The highest reasoning level as a little galaxy (like the vault graph): stars appear one after another and twinkle
 * slowly over the slider with four-ray glints, the thumb glows, and reaching the level throws a slow burst of stars.
 * Leaving the level fades it all out again. Colours from the accent like the galaxy (`galaxyTones`); light and dark
 * look alike. Draws only while on or fading; with reduced motion it simply shows or hides.
 */
export function EffortSparkles({ on, thumb = 0.5, pill = false, count = 4 }: { on: boolean; thumb?: number; pill?: boolean; count?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const state = useRef({ on, thumb, count, wake: () => {} });
  state.current.on = on;
  state.current.thumb = thumb;
  state.current.count = count;

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const parent = canvas.parentElement!;
    let w = 0;
    let h = 0;
    let dpr = Math.min(2, window.devicePixelRatio || 1);
    let style: AiAnim = aiAnim();
    /** The pill's Natur figures (R5-W05) need more room than Space's stars; Space keeps its SPILL. */
    const spillNow = () => (pill && (style === 'honey' || style === 'leaf') ? PILL_MAX_SPILL : SPILL);
    let sp = spillNow();
    /** Sizes the canvas to its element (the pill grows with its label); true when that changed. */
    const measure = () => {
      const ndpr = Math.min(2, window.devicePixelRatio || 1);
      const nsp = spillNow();
      const nw = parent.clientWidth + 2 * nsp;
      const nh = parent.clientHeight + 2 * nsp;
      if (nw === w && nh === h && nsp === sp && ndpr === dpr) return false;
      dpr = ndpr;
      sp = nsp;
      w = nw;
      h = nh;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      canvas.style.left = `${-sp}px`;
      canvas.style.top = `${-sp}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      return true;
    };
    measure();

    let dark = true;
    let accent = '#a78bfa';
    let muted = '#888';
    let textMuted = '#888';
    let card = '#26262e';
    let tones: string[] = [];
    let still = isThemeMotionStill(style);
    const readTheme = () => {
      style = aiAnim();
      const cs = getComputedStyle(document.documentElement);
      const bg = rgb01(cs.getPropertyValue('--bg').trim() || '#1e1e24');
      dark = 0.2126 * bg[0] + 0.7152 * bg[1] + 0.0722 * bg[2] < 0.5;
      accent = cs.getPropertyValue('--accent').trim() || '#a78bfa';
      tones = galaxyTones(rgb01(accent), dark).map(css);
      muted = cs.getPropertyValue('--border').trim() || cs.getPropertyValue('--text-muted').trim() || '#888';
      textMuted = cs.getPropertyValue('--text-muted').trim() || '#888';
      card = cs.getPropertyValue('--bg-elevated').trim() || (dark ? '#212124' : '#ffffff');
      still = isThemeMotionStill(style);
    };
    readTheme();
    const glowOf = (a: number) => tones[1].replace('rgb(', 'rgba(').replace(')', `, ${a})`);
    let trackH = 0;
    // On the "Nachdenken" pill (a light tint, not the filled track): fewer stars, all in the galaxy's tones.
    const starCount = pill ? 22 : STARS;
    let stars: Star[] = [];
    const place = () => {
      const rnd = seeded(2130);
      trackH = h - 2 * SPILL;
      stars = Array.from({ length: starCount }, (_, i) => {
        const inside = !pill && i < starCount * 0.7;
        const x = inside || pill ? SPILL + 6 + rnd() * (w - 2 * SPILL - 12) : rnd() * w;
        // Outside: in the spill band above or below the track (on the pill, half of them sit on it).
        const y = inside || (pill && i % 2 === 0) ? SPILL + 4 + rnd() * (trackH - 8) : rnd() < 0.5 ? rnd() * (SPILL - 2) + 1 : h - SPILL + 1 + rnd() * (SPILL - 2);
        return { x, y, size: 0.5 + rnd() * (inside ? 1.1 : 0.8), speed: 0.55 + rnd() * 1.1, phase: rnd() * Math.PI * 2, tone: 1 + Math.floor(rnd() * 3), delay: rnd(), inside };
      });
    };
    if (style === 'space') place();
    let burst: { a: number; v: number; size: number; tone: number }[] = [];
    const t0 = performance.now();
    /** How much of the sparkle is there (0…1), eased towards on/off. */
    let level = 0;
    /** When it last came on (for the stagger and the burst). */
    let since = -Infinity;
    let wasOn = false;
    let firstFrame = true;
    let prevStyle: AiAnim = style;
    const initPad = pill || style === 'space' ? 0 : PAD;
    let glowX = SPILL + initPad + state.current.thumb * (w - 2 * (SPILL + initPad));
    let last = t0;
    let raf = 0;

    const glint = (x: number, y: number, r: number, color: string, alpha: number) => {
      if (alpha <= 0.01) return;
      ctx.globalAlpha = alpha;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
      if (r < 0.9 || alpha < 0.5) return;
      // Four-ray glint like the galaxy's twinkling stars.
      const len = r * 4.2;
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(0.5, r * 0.45);
      ctx.globalAlpha = alpha * 0.55;
      ctx.beginPath();
      ctx.moveTo(x - len, y);
      ctx.lineTo(x + len, y);
      ctx.moveTo(x, y - len);
      ctx.lineTo(x, y + len);
      ctx.stroke();
    };

    const frame = (now: number) => {
      raf = 0;
      if (document.hidden) return;
      // R5-R17: below the highest level the Natur/Classic slider figures only idle (bees, vine sway) – 30 fps is
      // plenty there; the level change, the glide and the burst keep the full frame rate.
      if (!pill && style !== 'space' && !state.current.on && level <= 0.005 && now - last < 33) {
        const pad = PAD;
        const tx = SPILL + pad + state.current.thumb * (w - 2 * (SPILL + pad));
        if (Math.abs(tx - glowX) < 0.3) {
          raf = requestAnimationFrame(frame);
          return;
        }
      }
      const dt = Math.min(64, now - last);
      last = now;
      const { on: isOn, thumb: target, count: lvlCount } = state.current;
      if (measure() && style === 'space') place();
      else if (style === 'space' && !stars.length) place();
      // On the pill, Classic keeps ThinkPillIcon + CSS ring only; Natur adds its highest-level figures around the pill
      // (R5-W05: bee and honey drop in light, vine and flowers in dark), fading in and out.
      if (pill && style !== 'space') {
        ctx.clearRect(0, 0, w, h);
        firstFrame = false;
        // Not "on" for Space's stars: a switch back to Space greets with its stagger and burst.
        wasOn = false;
        prevStyle = style;
        if (style === 'classic' || style === 'aero') {
          level = isOn ? 1 : 0;
          return;
        }
        level = still ? (isOn ? 1 : 0) : level + ((isOn ? 1 : 0) - level) * (1 - Math.exp(-dt / FADE_MS));
        drawPillMax(ctx, style, { w, h, spill: sp, t: now, level, color: accent, still, dark });
        if (!still && !document.hidden && (isOn || level > 0.005)) raf = requestAnimationFrame(frame);
        return;
      }
      if (isOn && !wasOn) {
        since = now;
        // The pill's burst greets a switch to the highest level, not a page that opens with it (it competed with
        // the page's entry); the stars still come in one by one.
        const b = seeded(Math.floor(now));
        burst = firstFrame && pill ? [] : Array.from({ length: BURST }, () => ({ a: b() * Math.PI * 2, v: 16 + b() * 30, size: 0.8 + b() * 1.2, tone: 1 + Math.floor(b() * 3) }));
      }
      firstFrame = false;
      wasOn = isOn;
      // Ease in and out instead of switching.
      level = still ? (isOn ? 1 : 0) : level + ((isOn ? 1 : 0) - level) * (1 - Math.exp(-dt / FADE_MS));
      // The glow / figure follows the gliding thumb (Space keeps its existing track span unchanged).
      const pad = pill || style === 'space' ? 0 : PAD;
      const tx = SPILL + pad + target * (w - 2 * (SPILL + pad));
      glowX = still || style !== prevStyle ? tx : Math.abs(tx - glowX) < 0.3 ? tx : glowX + (tx - glowX) * (1 - Math.exp(-dt / 90));
      prevStyle = style;
      const t = (now - t0) / 1000;
      ctx.clearRect(0, 0, w, h);
      // Natur and Classic (2.34, theme-figures.ts): bees and honeycombs, vine and fireflies, or minimal track/dots.
      if (style !== 'space') {
        drawSliderFigure(ctx, style, {
          w,
          h,
          spill: SPILL,
          pad,
          thumbX: glowX,
          target,
          count: lvlCount,
          max: level,
          burst: burst.length && !still ? (now - since) / BURST_MS : 2,
          t: still ? 1200 : now,
          color: accent,
          muted,
          textMuted,
          card,
          dark,
          pill,
        });
        const activeAnim = isOn || level > 0.005 || style !== 'classic' || Math.abs(tx - glowX) >= 0.3 || (level > 0.05 && burst.length > 0 && now - since < BURST_MS);
        if (!still && !document.hidden && activeAnim) raf = requestAnimationFrame(frame);
        return;
      }
      if (level > 0.005) {
        ctx.globalCompositeOperation = dark ? 'lighter' : 'source-over';
        const ty = h / 2;
        const glow = ctx.createRadialGradient(glowX, ty, 0, glowX, ty, trackH);
        glow.addColorStop(0, glowOf(0.55));
        glow.addColorStop(1, glowOf(0));
        ctx.globalAlpha = level * (pill ? 0.35 : 1) * (still ? 0.8 : 0.62 + 0.18 * Math.sin(t * 1.4));
        ctx.fillStyle = glow;
        ctx.fillRect(0, 0, w, h);
        const shown = still ? 1 : (now - since) / STAGGER_MS;
        for (const s of stars) {
          // Each star comes in on its own moment of the stagger, softly.
          const appear = smooth((shown - s.delay) * 3);
          const tw = still ? 0.8 : 0.5 + 0.5 * Math.sin(t * s.speed * 2 + s.phase);
          const color = s.inside ? '#ffffff' : tones[s.tone];
          glint(s.x, s.y, s.size * (0.75 + 0.35 * tw), color, level * appear * ((s.inside ? 0.35 : 0.25) + tw * 0.6));
        }
        const p = (now - since) / BURST_MS;
        if (!still && p < 1) {
          const ease = 1 - (1 - p) ** 3;
          const fade = p < 0.15 ? p / 0.15 : 1 - smooth((p - 0.15) / 0.85);
          for (const b of burst) glint(glowX + Math.cos(b.a) * b.v * ease, ty + Math.sin(b.a) * b.v * ease * 0.6, b.size * (1.3 - 0.5 * p), tones[b.tone], level * fade * 0.95);
        }
        ctx.globalAlpha = 1;
      }
      // Keeps drawing while on or still fading out; asleep once gone.
      if (!still && !document.hidden && (isOn || level > 0.005)) raf = requestAnimationFrame(frame);
      else if (still) ctx.globalAlpha = 1;
    };
    const wake = () => {
      if (!document.hidden && !raf) {
        last = performance.now();
        raf = requestAnimationFrame(frame);
      }
    };
    state.current.wake = wake;
    const stopObserve = observeAiTheme(() => {
      readTheme();
      if (document.hidden) {
        if (raf) {
          cancelAnimationFrame(raf);
          raf = 0;
        }
        return;
      }
      wake();
    });
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => wake()) : null;
    ro?.observe(parent);
    wake();
    return () => {
      stopObserve();
      ro?.disconnect();
      cancelAnimationFrame(raf);
      state.current.wake = () => {};
    };
  }, [pill]);

  // A change of level, position or level count wakes the drawing (it sleeps while nothing is shown).
  useEffect(() => {
    state.current.wake();
  }, [on, thumb, count]);

  return <canvas ref={ref} className={`ai-effort-sparkles${pill ? ' is-pill' : ''}`} aria-hidden="true" style={{ left: -SPILL, top: -SPILL }} />;
}
