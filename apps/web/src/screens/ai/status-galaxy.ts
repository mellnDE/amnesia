/**
 * The small galaxy in front of the AI's status line (2.13.1, instead of Claude Code's glyphs): every phase has a
 * figure of its own, made of the same STARS particles (0 is the core), so a change of phase lets the stars fly from
 * one figure into the next. Positions lie in -1…1 (the canvas maps 1 to just under half its size), radii are in
 * sixteenths of the canvas, `o` is the opacity. Pure functions: StatusGalaxy.tsx draws them.
 */

export type StatusMode = 'wait' | 'think' | 'search' | 'read' | 'tool' | 'run' | 'listen' | 'speak' | 'muted';
export const STATUS_MODES: StatusMode[] = ['wait', 'think', 'search', 'read', 'tool', 'run', 'listen', 'speak', 'muted'];

/** Loudness of the voice the live figures follow (0–1; the live mode sets it every frame). */
let voice = 0;
export function setVoiceLevel(level: number) {
  voice = Math.max(0, Math.min(1, level));
}
/** The loudness last set (the live figures of the other themes follow it too). */
export const voiceLevel = () => voice;

export interface Star {
  x: number;
  y: number;
  r: number;
  o: number;
}

/** Drawing surface for the lines some figures add (a beam, the lines of a constellation). */
export interface Lines {
  line(x1: number, y1: number, x2: number, y2: number, alpha: number): void;
}

export const STARS = 28;
/** How long the stars fly from one figure into the next (s). */
export const MORPH_S = 0.5;
const TAU = Math.PI * 2;

const hash = (i: number) => {
  const v = Math.sin(i * 127.1 + 311.7) * 43758.5453;
  return v - Math.floor(v);
};
/** Fixed scattered spots (the sky the beam sweeps). */
const FIELD = Array.from({ length: STARS }, (_, i) => {
  const a = hash(i) * TAU;
  const r = 0.3 + 0.65 * Math.sqrt(hash(i + 50));
  return [r * Math.cos(a), r * Math.sin(a) * 0.8] as const;
});
const star = (x: number, y: number, r: number, o: number): Star => ({ x, y, r, o });
/** The constellation the comet joins. */
const CONSTELLATION = [
  [-0.8, -0.25],
  [-0.38, -0.72],
  [0.18, -0.42],
  [0.72, -0.68],
  [0.52, 0.08],
  [0.82, 0.62],
  [0.05, 0.58],
] as const;

/** Waiting for the answer ("Werkelt …"): a spiral galaxy turns, waves run out along its arms. */
function spiral(t: number): Star[] {
  const out = [star(0, 0, 1.3, 1)];
  for (let arm = 0; arm < 2; arm++)
    for (let i = 0; i < 13; i++) {
      const f = i / 12;
      const r = 0.12 + 0.85 * f;
      const th = t * 3.4 + arm * Math.PI + f * 3.6;
      const pulse = 0.5 + 0.5 * Math.sin(t * 7 - f * 8);
      out.push(star(r * Math.cos(th), r * Math.sin(th) * 0.75, 0.8 - 0.42 * f, (1 - 0.55 * f) * (0.45 + 0.55 * pulse)));
    }
  out.push(star(0, 0, 0.2, 0));
  return out;
}

/** Thinking: three stars with short tails circle the core on tilted orbits; behind it they are dimmer. */
function orbits(t: number): Star[] {
  const out = [star(0, 0, 1.5, 1)];
  const paths = [
    [0.88, 0.5, -0.5, 3.4, 0],
    [0.62, 0.86, 0.9, 4.6, 2],
    [0.96, 0.42, 0.2, 2.8, 4],
  ];
  for (const [rx, ry, tilt, speed, phase] of paths)
    for (let k = 0; k < 5; k++) {
      const th = t * speed + phase - k * 0.17;
      const ex = rx * Math.cos(th);
      const ey = ry * 0.6 * Math.sin(th);
      const front = Math.sin(th) > 0;
      out.push(star(ex * Math.cos(tilt) - ey * Math.sin(tilt), ex * Math.sin(tilt) + ey * Math.cos(tilt), (0.85 - k * 0.13) * (front ? 1 : 0.8), (1 - k * 0.17) * (front ? 1 : 0.5)));
    }
  while (out.length < STARS) {
    const i = out.length;
    out.push(star(FIELD[i][0], FIELD[i][1], 0.3, 0.12 + 0.1 * Math.sin(t * 3 + i)));
  }
  return out;
}

/** Web search: a telescope's beam sweeps the sky, the stars it passes light up. */
function sweep(t: number): Star[] {
  const beam = t * 4.6;
  const out = [star(0, 0, 0.8, 0.9)];
  for (let i = 1; i < STARS; i++) {
    const [x, y] = FIELD[i];
    const behind = (((beam - Math.atan2(y, x)) % TAU) + TAU) % TAU;
    const glow = Math.exp(-behind * 1.4);
    out.push(star(x, y, 0.32 + 0.75 * glow, 0.14 + 0.86 * glow));
  }
  return out;
}
function sweepLines(t: number, weight: number, to: Lines) {
  const beam = t * 4.6;
  for (let k = 0; k < 8; k++) {
    const a = beam - k * 0.07;
    to.line(0, 0, Math.cos(a), Math.sin(a) * 0.8, weight * 0.5 * (1 - k / 8));
  }
}

/** Reading pages: knowledge streams into the core from every side. */
function inflow(t: number): Star[] {
  const out = [star(0, 0, 1.6, 1)];
  for (let i = 1; i < STARS; i++) {
    const ph = (t * 1.2 + hash(i + 9)) % 1;
    const r = 1 - ph;
    const a = hash(i) * TAU + ph * 2.4;
    out.push(star(r * Math.cos(a), r * Math.sin(a) * 0.8, 0.3 + 0.5 * ph, Math.min(1, ph * 2) * (1 - Math.max(0, ph - 0.85) * 6)));
  }
  return out;
}

/** Using a tool (later: vault tools): a comet joins stars into a constellation. */
function constellation(t: number): Star[] {
  const q = (t * 2.6) % 8;
  const k = Math.floor(q);
  const p = q - k;
  const out = CONSTELLATION.map(([x, y], i) => (i <= k ? star(x, y, 0.95, 1) : star(x, y, 0.45, 0.3)));
  const last = CONSTELLATION.length - 1;
  const tail = STARS - CONSTELLATION.length;
  for (let j = 0; j < tail; j++) {
    if (k >= last) {
      out.push(star(CONSTELLATION[last][0], CONSTELLATION[last][1], 0.2, 0));
      continue;
    }
    const at = Math.max(0, p - j * 0.035);
    const [ax, ay] = CONSTELLATION[k];
    const [bx, by] = CONSTELLATION[k + 1];
    out.push(star(ax + (bx - ax) * at, ay + (by - ay) * at, 0.75 - j * 0.03, (1 - j / tail) * (p - j * 0.035 > 0 ? 1 : 0)));
  }
  return out;
}
function constellationLines(t: number, weight: number, to: Lines) {
  const q = (t * 2.6) % 8;
  const k = Math.floor(q);
  const p = q - k;
  const last = CONSTELLATION.length - 1;
  // The finished figure fades before the comet starts again.
  const fade = k >= last ? 1 - p : 1;
  for (let i = 0; i < Math.min(k, last); i++) to.line(CONSTELLATION[i][0], CONSTELLATION[i][1], CONSTELLATION[i + 1][0], CONSTELLATION[i + 1][1], weight * 0.45 * fade);
  if (k < last) {
    const [ax, ay] = CONSTELLATION[k];
    const [bx, by] = CONSTELLATION[k + 1];
    to.line(ax, ay, ax + (bx - ax) * p, ay + (by - ay) * p, weight * 0.45);
  }
}

/** Running something (later: code): a pulsar sends out shock waves. */
function pulsar(t: number): Star[] {
  const out = [star(0, 0, 1.4, 0.85 + 0.15 * Math.sin(t * 10))];
  for (let k = 0; k < 2; k++) {
    const ph = (t * 1.8 + k * 0.5) % 1;
    const r = 0.15 + 0.85 * ph;
    for (let j = 0; j < 13; j++) {
      const a = (j / 13) * TAU + k * 0.24 + t * 0.9;
      out.push(star(r * Math.cos(a), r * Math.sin(a) * 0.8, 0.62 * (1 - ph) + 0.2, 1 - ph));
    }
  }
  out.push(star(0, 0, 0.2, 0));
  return out;
}

/** Live mode, listening (2.18 beta): the spiral of waiting, calmer; the voice runs as waves into the core and widens the arms. */
function listen(t: number): Star[] {
  const lv = voice;
  const out = [star(0, 0, 1.3 + 0.35 * lv, 1)];
  for (let arm = 0; arm < 2; arm++)
    for (let i = 0; i < 13; i++) {
      const f = i / 12;
      const r = (0.12 + 0.85 * f) * (1 + 0.1 * lv);
      const th = t * 1.3 + arm * Math.PI + f * 3.6;
      const pulse = 0.5 + 0.5 * Math.sin(t * 7 + f * 8);
      out.push(star(r * Math.cos(th), r * Math.sin(th) * 0.75, (0.8 - 0.42 * f) * (1 + 0.3 * lv * pulse), (1 - 0.55 * f) * (0.35 + 0.35 * lv + 0.3 * pulse * (0.3 + lv))));
    }
  out.push(star(0, 0, 0.2, 0));
  return out;
}

/** Live mode, speaking: the pulsar of "run", its waves carried by the voice (louder = brighter, further). */
function speak(t: number): Star[] {
  const lv = voice;
  const out = [star(0, 0, 1.35 + 0.4 * lv, 0.85 + 0.15 * lv)];
  for (let k = 0; k < 2; k++) {
    const ph = (t * 1.1 + k * 0.5) % 1;
    const r = 0.15 + (0.6 + 0.3 * lv) * ph;
    for (let j = 0; j < 13; j++) {
      const a = (j / 13) * TAU + k * 0.24 + t * 0.5;
      out.push(star(r * Math.cos(a), r * Math.sin(a) * 0.8, 0.62 * (1 - ph) + 0.2, (1 - ph) * (0.35 + 0.65 * lv)));
    }
  }
  out.push(star(0, 0, 0.2, 0));
  return out;
}

/** Live mode, microphone off: the listening spiral at rest, dimmed. */
function muted(t: number): Star[] {
  const keep = voice;
  voice = 0;
  const out = listen(t * 0.25).map((s, i) => ({ ...s, o: s.o * (i ? 0.35 : 0.6) }));
  voice = keep;
  return out;
}

const FIGURES: Record<StatusMode, { stars: (t: number) => Star[]; lines?: (t: number, weight: number, to: Lines) => void }> = {
  wait: { stars: spiral },
  think: { stars: orbits },
  search: { stars: sweep, lines: sweepLines },
  read: { stars: inflow },
  tool: { stars: constellation, lines: constellationLines },
  run: { stars: pulsar },
  listen: { stars: listen },
  speak: { stars: speak },
  muted: { stars: muted },
};

export function figure(mode: StatusMode, t: number): Star[] {
  return FIGURES[mode].stars(t);
}

const ease = (k: number) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);

/**
 * The stars at time `t` (s) while `from` turns into `to` since `since` (s): every star flies from its place in the
 * one figure to its place in the other; the lines of both cross-fade.
 */
export function frame(from: StatusMode, to: StatusMode, since: number, t: number, lines?: Lines): Star[] {
  const k = from === to ? 1 : ease(Math.min(1, Math.max(0, (t - since) / MORPH_S)));
  const b = figure(to, t);
  if (lines) {
    if (k < 1) FIGURES[from].lines?.(t, 1 - k, lines);
    FIGURES[to].lines?.(t, k, lines);
  }
  if (k >= 1) return b;
  const a = figure(from, t);
  return b.map((q, i) => {
    const p = a[i];
    return { x: p.x + (q.x - p.x) * k, y: p.y + (q.y - p.y) * k, r: p.r + (q.r - p.r) * k, o: p.o + (q.o - p.o) * k };
  });
}
