import type { LiveProsody } from '@vault/shared';

/**
 * The tone of the voice, measured in the browser on 16 kHz frames: pitch (YIN), loudness (RMS), pace (syllable
 * nuclei as peaks of the energy envelope), pauses and jitter. Compared with the speaker's own baseline of this
 * conversation (the first seconds of speech), so a deep or quiet voice is not "sad" by itself.
 */

const RATE = 16_000;
const MIN_HZ = 70;
const MAX_HZ = 420;

/** Fundamental frequency of a frame with YIN (0 = unvoiced). `buf` should hold at least 2 × RATE / MIN_HZ samples. */
export function yinPitch(buf: Float32Array, threshold = 0.15): number {
  const maxTau = Math.min(Math.floor(RATE / MIN_HZ), Math.floor(buf.length / 2));
  const minTau = Math.floor(RATE / MAX_HZ);
  const w = buf.length - maxTau;
  const d = new Float32Array(maxTau + 1);
  for (let tau = 1; tau <= maxTau; tau++) {
    let s = 0;
    for (let i = 0; i < w; i++) {
      const diff = buf[i] - buf[i + tau];
      s += diff * diff;
    }
    d[tau] = s;
  }
  // Cumulative mean normalized difference.
  let running = 0;
  const cmnd = new Float32Array(maxTau + 1);
  cmnd[0] = 1;
  for (let tau = 1; tau <= maxTau; tau++) {
    running += d[tau];
    cmnd[tau] = running > 0 ? (d[tau] * tau) / running : 1;
  }
  for (let tau = minTau; tau <= maxTau; tau++) {
    if (cmnd[tau] < threshold) {
      while (tau + 1 <= maxTau && cmnd[tau + 1] < cmnd[tau]) tau++;
      // Parabolic interpolation around the minimum.
      const a = cmnd[tau - 1] ?? cmnd[tau];
      const b = cmnd[tau];
      const c = cmnd[tau + 1] ?? cmnd[tau];
      const shift = (a - c) / (2 * (a - 2 * b + c) || 1);
      return RATE / (tau + (Number.isFinite(shift) ? shift : 0));
    }
  }
  return 0;
}

export const rms = (buf: Float32Array) => {
  let s = 0;
  for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
  return Math.sqrt(s / Math.max(1, buf.length));
};

const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const quantile = (xs: number[], q: number) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))))];
};

interface Baseline {
  pitch: number;
  loud: number;
  rate: number;
  seconds: number;
}

/** Collects one utterance after the other; `finish()` gives the tone of the current one. */
export class ProsodyMeter {
  private pitches: number[] = [];
  private loud: number[] = [];
  private envelope: number[] = [];
  private speechFrames = 0;
  private frames = 0;
  private prev = new Float32Array(0);
  private base: Baseline | null = null;
  private learn = { pitch: [] as number[], loud: [] as number[], rate: [] as number[], seconds: 0 };
  /** Seconds of speech before the baseline is fixed. */
  constructor(private readonly learnSeconds = 8) {}

  /** A frame of the utterance (512 samples), and whether the VAD heard speech in it. */
  frame(samples: Float32Array, speech: boolean) {
    this.frames++;
    const e = rms(samples);
    this.envelope.push(e);
    if (!speech) return;
    this.speechFrames++;
    this.loud.push(e);
    const joined = new Float32Array(this.prev.length + samples.length);
    joined.set(this.prev);
    joined.set(samples, this.prev.length);
    this.prev = samples.slice();
    if (joined.length >= 1024) {
      const f0 = yinPitch(joined);
      if (f0 > 0) this.pitches.push(f0);
    }
  }

  reset() {
    this.pitches = [];
    this.loud = [];
    this.envelope = [];
    this.speechFrames = 0;
    this.frames = 0;
    this.prev = new Float32Array(0);
  }

  /** The tone of the utterance (null when too short or unvoiced); updates the baseline while it is learned. */
  finish(frameSec = 512 / RATE): LiveProsody | null {
    const seconds = this.speechFrames * frameSec;
    if (seconds < 0.5 || this.pitches.length < 4) {
      this.reset();
      return null;
    }
    const pitch = median(this.pitches);
    const range = 12 * Math.log2(Math.max(1, quantile(this.pitches, 0.9)) / Math.max(1, quantile(this.pitches, 0.1)));
    // Jitter: the typical change of the period between neighbouring frames, without jumps (octave errors, new syllables).
    const steps: number[] = [];
    for (let i = 1; i < this.pitches.length; i++) {
      const ratio = this.pitches[i] / this.pitches[i - 1];
      if (ratio > 0.85 && ratio < 1.18) steps.push(Math.abs(1 / this.pitches[i] - 1 / this.pitches[i - 1]) * this.pitches[i - 1]);
    }
    const jitter = steps.length >= 3 ? median(steps) : 0;
    const loud = median(this.loud);
    // Syllable nuclei: peaks of the smoothed envelope above a floor, at least 100 ms apart.
    const env = this.envelope.map((_, i, a) => (a[i - 1] ?? a[i]) * 0.25 + a[i] * 0.5 + (a[i + 1] ?? a[i]) * 0.25);
    const floor = Math.max(quantile(env, 0.3) * 1.5, loud * 0.35);
    let peaks = 0;
    let lastPeak = -10;
    for (let i = 1; i < env.length - 1; i++)
      if (env[i] > floor && env[i] >= env[i - 1] && env[i] > env[i + 1] && i - lastPeak >= 3) {
        peaks++;
        lastPeak = i;
      }
    const rate = peaks / seconds;
    const pauses = this.frames ? 1 - this.speechFrames / this.frames : 0;
    const learning = !this.base;
    if (!this.base) {
      this.learn.pitch.push(pitch);
      this.learn.loud.push(loud);
      this.learn.rate.push(rate);
      this.learn.seconds += seconds;
      if (this.learn.seconds >= this.learnSeconds) this.base = { pitch: median(this.learn.pitch), loud: median(this.learn.loud), rate: median(this.learn.rate), seconds: this.learn.seconds };
    }
    const ref = this.base ?? { pitch: median(this.learn.pitch), loud: median(this.learn.loud), rate: median(this.learn.rate) };
    // The baseline follows the speaker slowly (beta.5, L-34): a lively start no longer makes everything after it
    // "lower" for the rest of the conversation. Compared before it moves.
    const base = this.base;
    const follow = () => {
      if (!base || learning) return;
      const k = 0.15;
      base.pitch = base.pitch * (1 - k) + pitch * k;
      base.loud = base.loud * (1 - k) + loud * k;
      base.rate = base.rate * (1 - k) + rate * k;
    };
    const clamp = (v: number, max: number) => (Number.isFinite(v) ? Math.min(max, Math.max(0, v)) : 1);
    const out: LiveProsody = {
      pitchHz: clamp(pitch, 1000),
      pitchRel: clamp(pitch / (ref.pitch || pitch), 10),
      pitchRange: clamp(range, 48),
      loudRel: clamp(loud / (ref.loud || loud), 20),
      rate: clamp(rate, 20),
      rateRel: clamp(rate / (ref.rate || rate || 1), 10),
      pauses: clamp(pauses, 1),
      jitter: clamp(jitter, 1),
      seconds: clamp(seconds, 600),
      learning,
    };
    follow();
    this.reset();
    return out;
  }
}
