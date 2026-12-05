/**
 * Turn-taking of the live mode, frame by frame (32 ms frames from the voice activity detector):
 *  - speech starts after a few voiced frames; the frames before it (pre-roll) go along;
 *  - while the AI speaks, the user's voice ducks it at once and stops it after `bargeInMs` of speech; a shorter
 *    utterance (`soft_end`, beta.5) goes to the server, which decides: real words cut the answer, an echo of the
 *    AI's own voice, a "mhm" or a stray word let it go on (L-32: every sound of 320 ms cut it); a click is dropped;
 *  - a pause asks the end-of-turn model (if loaded); without it, or when it is unsure, a longer pause ends the turn;
 *  - in a pause of a long utterance that is not over, a quiet backchannel ("mhm") now and then;
 *  - the model says "over" before the least pause has passed: `pause` lets the server recognize the speech ahead,
 *    speaking on sends `resume`, and `turn_end` says `early` when nothing was said since (2.34, LL-6).
 * Pure: the caller feeds probabilities and times and carries out the actions.
 */

export type TurnAction =
  | { type: 'speech_start'; preroll: number }
  | { type: 'duck' }
  | { type: 'unduck' }
  | { type: 'barge_in' }
  | { type: 'discard' }
  | { type: 'soft_end' }
  | { type: 'check_turn' }
  | { type: 'turn_end'; early?: boolean }
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'backchannel' };

export interface TurnOptions {
  frameMs: number;
  /** Probability above which a frame is speech, and below which it is silence again. */
  on: number;
  off: number;
  startFrames: number;
  prerollFrames: number;
  /** Silence that counts as a pause (end-of-turn check). */
  pauseMs: number;
  /** Without an end-of-turn model (or while it is unsure): silence that ends the turn. */
  fallbackEndMs: number;
  /** Silence that ends a turn at the least, even when the end-of-turn model says it is over (beta.5, L-36). */
  minEndMs: number;
  /** With the model saying "not done": the turn ends anyway after this much silence. */
  maxWaitMs: number;
  /** Speech while the AI talks before it is interrupted at once (shorter: the server decides, beta.5). */
  bargeInMs: number;
  /** Shorter utterances are dropped. */
  minSpeechMs: number;
  maxUtteranceMs: number;
  backchannelAfterMs: number;
  backchannelGapMs: number;
}

export const TURN_DEFAULTS: TurnOptions = {
  frameMs: 32,
  on: 0.5,
  off: 0.35,
  startFrames: 3,
  prerollFrames: 10,
  pauseMs: 224,
  fallbackEndMs: 1200,
  minEndMs: 650,
  maxWaitMs: 2400,
  bargeInMs: 1200,
  minSpeechMs: 250,
  maxUtteranceMs: 58_000,
  backchannelAfterMs: 4000,
  backchannelGapMs: 8000,
};

/** "Wartezeit nach dem Sprechen" (beta.5, L-36): the least pause and the one without (or with an unsure) model. */
export const END_PAUSES: Record<'short' | 'normal' | 'long', Pick<TurnOptions, 'minEndMs' | 'fallbackEndMs'>> = {
  short: { minEndMs: 400, fallbackEndMs: 800 },
  normal: { minEndMs: 650, fallbackEndMs: 1200 },
  long: { minEndMs: 1000, fallbackEndMs: 1700 },
};

export class TurnTaker {
  /** The user is speaking (an utterance is open). */
  active = false;
  private voiced = 0;
  private silentMs = 0;
  private speechMs = 0;
  private utteranceMs = 0;
  private checked = false;
  private unsure = false;
  private bargePending = false;
  /** The end-of-turn model said "over", but the minimum pause has not passed yet. */
  private over = false;
  /** `pause` was sent and the user has not spoken since (2.34, LL-6). */
  private paused = false;
  /** Added to the pauses after the user went on speaking after a turn had ended (beta.5, L-36). */
  private extraMs = 0;
  private backchanneled = false;
  private lastBackchannel = -Infinity;
  private o: TurnOptions;

  constructor(
    private readonly hasTurnModel: () => boolean,
    opts: Partial<TurnOptions> = {},
  ) {
    this.o = { ...TURN_DEFAULTS, ...opts };
  }

  /**
   * One frame. `aiSpeaking`: the AI's voice is playing; `now` in ms; `backchannels`: they are on.
   */
  frame(prob: number, now: number, aiSpeaking: boolean, backchannels = false): TurnAction[] {
    const o = this.o;
    const out: TurnAction[] = [];
    // While the AI talks, its own voice may leak through the echo cancellation: a start needs more certainty.
    const speech = this.active ? prob >= o.off : prob >= (aiSpeaking ? Math.max(o.on, 0.7) : o.on);
    if (!this.active) {
      this.voiced = speech ? this.voiced + 1 : 0;
      if (this.voiced >= o.startFrames) {
        this.active = true;
        this.speechMs = this.voiced * o.frameMs;
        this.utteranceMs = this.speechMs;
        this.silentMs = 0;
        this.checked = false;
        this.unsure = false;
        this.backchanneled = false;
        out.push({ type: 'speech_start', preroll: o.prerollFrames });
        if (aiSpeaking) {
          this.bargePending = true;
          out.push({ type: 'duck' });
        }
      }
      return out;
    }
    this.utteranceMs += o.frameMs;
    if (speech) {
      this.speechMs += o.frameMs;
      this.silentMs = 0;
      this.checked = false;
      this.over = false;
      this.backchanneled = false;
      if (this.paused) {
        this.paused = false;
        out.push({ type: 'resume' });
      }
      if (this.bargePending && this.speechMs >= o.bargeInMs) {
        this.bargePending = false;
        out.push({ type: 'barge_in' });
      }
      if (this.utteranceMs >= o.maxUtteranceMs) out.push(...this.end());
      return out;
    }
    this.silentMs += o.frameMs;
    // A short utterance into the AI's voice: a click is dropped, words go to the server, which decides (beta.5).
    if (this.bargePending && this.silentMs >= o.pauseMs) {
      this.bargePending = false;
      this.active = false;
      this.voiced = 0;
      return this.speechMs < o.minSpeechMs ? [{ type: 'unduck' }, { type: 'discard' }] : [{ type: 'soft_end' }];
    }
    if (this.silentMs >= o.pauseMs && !this.checked) {
      this.checked = true;
      if (this.speechMs < o.minSpeechMs) {
        this.active = false;
        this.voiced = 0;
        return [{ type: 'discard' }];
      }
      if (this.hasTurnModel()) out.push({ type: 'check_turn' });
    }
    // Backchannel: a pause in a long utterance that is not over.
    if (backchannels && !this.backchanneled && this.utteranceMs >= o.backchannelAfterMs && this.silentMs >= o.pauseMs + 64 && (this.unsure || !this.hasTurnModel()) && now - this.lastBackchannel >= o.backchannelGapMs && this.silentMs < o.fallbackEndMs) {
      this.backchanneled = true;
      this.lastBackchannel = now;
      out.push({ type: 'backchannel' });
    }
    // The model said "over": after the minimum pause (a breath is not the end, L-36).
    if (this.over && this.silentMs >= o.minEndMs + this.extraMs) return [...out, ...this.end()];
    const limit = this.hasTurnModel() ? (this.unsure ? o.maxWaitMs : Infinity) : o.fallbackEndMs + this.extraMs;
    if (this.silentMs >= limit) out.push(...this.end());
    return out;
  }

  /** Answer of the end-of-turn model to `check_turn`. */
  turnResult(complete: boolean): TurnAction[] {
    if (!this.active || !this.checked || this.silentMs < this.o.pauseMs) return [];
    if (complete) {
      if (this.silentMs >= this.o.minEndMs + this.extraMs) return this.end();
      this.over = true;
      // The server may recognize it already; the turn ends after the least pause unless the user speaks on.
      if (this.paused) return [];
      this.paused = true;
      return [{ type: 'pause' }];
    }
    this.unsure = true;
    return [];
  }

  /** The model failed: decide by the pause. */
  turnModelFailed() {
    this.unsure = true;
  }

  /** The user went on speaking after a turn had ended (the server joined both halves): wait longer from now on. */
  longerPause() {
    this.extraMs = Math.min(750, this.extraMs + 250);
  }

  /** The pauses of the user's setting (beta.5): short, normal, long. */
  setPause(pause: 'short' | 'normal' | 'long') {
    const p = END_PAUSES[pause] ?? END_PAUSES.normal;
    this.o = { ...this.o, ...p };
  }

  private end(): TurnAction[] {
    const early = this.paused;
    this.over = false;
    this.paused = false;
    this.active = false;
    this.voiced = 0;
    this.bargePending = false;
    return [early ? { type: 'turn_end', early } : { type: 'turn_end' }];
  }

  /** The AI started or stopped speaking while the user speaks (not a barge-in then). */
  reset() {
    this.paused = false;
    this.active = false;
    this.voiced = 0;
    this.bargePending = false;
  }
}
