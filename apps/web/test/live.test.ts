import { describe, expect, it } from 'vitest';
import { N_FRAMES, N_MELS, smartTurnFeatures } from '../src/screens/ai/live/mel';
import { ProsodyMeter, yinPitch } from '../src/screens/ai/live/prosody';
import { TurnTaker, type TurnAction } from '../src/screens/ai/live/turn';

/** 2.18 beta: the client side of the live mode. */

const signal = (n: number) => Float32Array.from({ length: n }, (_, i) => 0.3 * Math.sin((2 * Math.PI * (180 + 40 * Math.sin(i / 4000)) * i) / 16000) + 0.05 * Math.sin(i * 0.37) * Math.sin(i * 0.011));

describe('Smart Turn features', () => {
  // Reference: transformers 4.57.1 WhisperFeatureExtractor(chunk_length=8), as in pipecat-ai/smart-turn inference.py
  // (zero padding at the start, do_normalize=True); max difference over all 64 000 values was 1.9e-5.
  const REF: Record<number, [number, number][]> = {
    36800: [[0, 0.57841], [799, 0.88816], [800, 0.30428], [11052, -0.1767], [32400, -0.18779], [63999, -0.18779]],
    140000: [[0, 1.62493], [799, 0.70038], [800, 1.64956], [11052, 0.76093], [20000, 0.95702], [63999, -0.31055]],
  };
  for (const n of [36800, 140000])
    it(`matches the reference for ${n / 16000} s of audio`, () => {
      const f = smartTurnFeatures(signal(n));
      expect(f.length).toBe(N_MELS * N_FRAMES);
      for (const [i, v] of REF[n]) expect(f[i]).toBeCloseTo(v, 3);
    });
});

describe('tone of the voice', () => {
  const tone = (hz: number, n = 1024, amp = 0.4) => Float32Array.from({ length: n }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / 16000));

  it('finds the pitch of a voiced frame and none in noise', () => {
    expect(yinPitch(tone(120))).toBeCloseTo(120, 0);
    expect(yinPitch(tone(220))).toBeCloseTo(220, 0);
    let seed = 1;
    const noise = Float32Array.from({ length: 1024 }, () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.4);
    expect(yinPitch(noise)).toBe(0);
  });

  it('learns the baseline first, then compares with it', () => {
    const m = new ProsodyMeter(2);
    const utter = (hz: number, amp: number, frames = 50) => {
      for (let f = 0; f < frames; f++) {
        // Syllables: the loudness rises and falls every 6 frames.
        const env = 0.3 + 0.7 * Math.abs(Math.sin((f / 6) * Math.PI));
        m.frame(tone(hz, 512, amp * env), true);
      }
      return m.finish()!;
    };
    const first = utter(120, 0.3);
    expect(first.learning).toBe(true);
    expect(first.pitchHz).toBeGreaterThan(100);
    utter(120, 0.3);
    const higher = utter(160, 0.6);
    expect(higher.learning).toBe(false);
    expect(higher.pitchRel).toBeGreaterThan(1.25);
    expect(higher.loudRel).toBeGreaterThan(1.5);
    // Too short: nothing.
    m.frame(tone(120, 512), true);
    expect(m.finish()).toBeNull();
    // The baseline follows the speaker slowly (beta.5, L-34): a lower voice from now on is "lower" less and less.
    const low = [0, 1, 2, 3, 4, 5].map(() => utter(100, 0.3).pitchRel);
    expect(low[0]).toBeLessThan(0.9);
    expect(low[5]).toBeGreaterThan(low[0]);
  });
});

describe('turn-taking', () => {
  /** Feeds `ms` of frames with one probability; returns the actions. */
  const run = (tt: TurnTaker, prob: number, ms: number, opts: { ai?: boolean; at?: { t: number }; bc?: boolean } = {}) => {
    const out: TurnAction['type'][] = [];
    const at = opts.at ?? { t: 0 };
    for (let i = 0; i < ms / 32; i++) {
      at.t += 32;
      out.push(...tt.frame(prob, at.t, !!opts.ai, !!opts.bc).map((a) => a.type));
    }
    return out;
  };

  it('starts after a few voiced frames and ends after a pause without a turn model (1.2 s since beta.5)', () => {
    const tt = new TurnTaker(() => false);
    expect(run(tt, 0.9, 64)).toEqual([]);
    expect(run(tt, 0.9, 32)).toEqual(['speech_start']);
    run(tt, 0.9, 1000);
    expect(run(tt, 0.1, 1000)).toEqual([]);
    expect(run(tt, 0.1, 300)).toEqual(['turn_end']);
  });

  it('asks the turn model at a pause and waits longer when the speaker is not done', () => {
    const tt = new TurnTaker(() => true);
    run(tt, 0.9, 1200);
    expect(run(tt, 0.1, 256)).toEqual(['check_turn']);
    expect(tt.turnResult(false)).toEqual([]);
    expect(run(tt, 0.1, 1000)).toEqual([]);
    // Speaks on: a new pause asks again; this time it is over – but a breath is no end: at least 650 ms (L-36).
    run(tt, 0.9, 500);
    expect(run(tt, 0.1, 256)).toEqual(['check_turn']);
    expect(tt.turnResult(true)).toEqual([{ type: 'pause' }]);
    expect(run(tt, 0.1, 256)).toEqual([]);
    expect(run(tt, 0.1, 192)).toEqual(['turn_end']);
    // Speaking on within the pause: the turn goes on.
    const breath = new TurnTaker(() => true);
    run(breath, 0.9, 800);
    expect(run(breath, 0.1, 256)).toEqual(['check_turn']);
    expect(breath.turnResult(true)).toEqual([{ type: 'pause' }]);
    expect(run(breath, 0.1, 160)).toEqual([]);
    expect(run(breath, 0.9, 500)).toEqual(['resume']);
    expect(breath.active).toBe(true);
    // The user went on after a turn had ended: longer pauses from then on; "kurz"/"lang" as set.
    const adapt = new TurnTaker(() => false);
    adapt.longerPause();
    run(adapt, 0.9, 600);
    expect(run(adapt, 0.1, 1300)).toEqual([]);
    expect(run(adapt, 0.1, 200)).toEqual(['turn_end']);
    const quick = new TurnTaker(() => false);
    quick.setPause('short');
    run(quick, 0.9, 600);
    expect(run(quick, 0.1, 832)).toEqual(['turn_end']);
    // Unsure for too long: the turn ends anyway.
    const late = new TurnTaker(() => true);
    run(late, 0.9, 800);
    run(late, 0.1, 256);
    late.turnResult(false);
    expect(run(late, 0.1, 2400)).toContain('turn_end');
  });

  it('lets the server recognize ahead in the pause: pause, resume, and turn_end early only without new words (2.34, LL-6)', () => {
    const ends = (tt: TurnTaker, ms: number) => {
      const out: TurnAction[] = [];
      for (let i = 0; i < ms / 32; i++) out.push(...tt.frame(0.1, 0, false));
      return out.filter((a) => a.type === 'turn_end');
    };
    const tt = new TurnTaker(() => true);
    run(tt, 0.9, 800);
    expect(run(tt, 0.1, 256)).toEqual(['check_turn']);
    expect(tt.turnResult(true)).toEqual([{ type: 'pause' }]);
    expect(ends(tt, 448)).toEqual([{ type: 'turn_end', early: true }]);
    // Spoke on after the pause: resume, and the end is a normal one (the server recognizes the whole utterance).
    const on = new TurnTaker(() => true);
    run(on, 0.9, 800);
    run(on, 0.1, 256);
    on.turnResult(true);
    expect(run(on, 0.9, 300)).toEqual(['resume']);
    expect(run(on, 0.1, 256)).toEqual(['check_turn']);
    on.turnResult(false);
    expect(ends(on, 2400)).toEqual([{ type: 'turn_end' }]);
    // Already past the least pause when the model answers: no pause, the turn just ends.
    const late = new TurnTaker(() => true);
    run(late, 0.9, 800);
    run(late, 0.1, 700);
    expect(late.turnResult(true)).toEqual([{ type: 'turn_end' }]);
    // Without a turn model there is no pause at all.
    const none = new TurnTaker(() => false);
    run(none, 0.9, 800);
    expect(run(none, 0.1, 1300)).toEqual(['turn_end']);
  });

  it('ducks the AI at once, interrupts it on long speech, lets the server decide on a short one and drops a click (beta.5, L-32)', () => {
    const tt = new TurnTaker(() => false);
    expect(run(tt, 0.9, 96, { ai: true })).toEqual(['speech_start', 'duck']);
    // 320 ms used to cut it: now only after 1.2 s of speech.
    expect(run(tt, 0.9, 256, { ai: true })).toEqual([]);
    expect(run(tt, 0.9, 900, { ai: true })).toEqual(['barge_in']);
    run(tt, 0.1, 1000, { ai: true });
    // "Stopp", "mhm" or an echo (half a second): the server hears it and decides.
    const short = new TurnTaker(() => false);
    run(short, 0.9, 480, { ai: true });
    expect(run(short, 0.1, 256, { ai: true })).toEqual(['soft_end']);
    // A click into the voice: dropped.
    const click = new TurnTaker(() => false);
    run(click, 0.9, 160, { ai: true });
    expect(run(click, 0.1, 256, { ai: true })).toEqual(['unduck', 'discard']);
  });

  it('drops a click and backchannels in pauses of a long utterance, not too often', () => {
    const click = new TurnTaker(() => false);
    run(click, 0.9, 128);
    expect(run(click, 0.1, 256)).toEqual(['discard']);
    const tt = new TurnTaker(() => false);
    const at = { t: 0 };
    run(tt, 0.9, 4500, { at, bc: true });
    expect(run(tt, 0.1, 400, { at, bc: true })).toEqual(['backchannel']);
    run(tt, 0.9, 1000, { at, bc: true });
    expect(run(tt, 0.1, 400, { at, bc: true })).toEqual([]);
  });
});
