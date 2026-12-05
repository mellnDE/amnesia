/**
 * When the parts of the AI's voice play (times on the AudioContext clock, in seconds; beta.4, L-10). While audio
 * plays, a part that arrives is appended at once. When nothing plays (the start of an answer, or a speech output
 * that fell behind), parts are held until `prebuffer` seconds are there or the piece is complete – then they play in
 * one go instead of in short bursts with holes. Each time the voice ran dry within an answer, the buffer grows.
 */
export interface PlayoutPart<T> {
  item: T;
  /** Seconds. */
  dur: number;
}

export interface PlayoutStart<T> {
  item: T;
  start: number;
  /** It starts after a silence (a fade-in avoids a click). */
  afterGap: boolean;
}

/** Lead time before a part starts (scheduling in the past cuts its start). */
const LEAD = 0.04;

export class Playout<T> {
  /** End of the last scheduled part. */
  next = 0;
  /** Times the voice ran dry within the current answer. */
  underruns = 0;
  prebuffer: number;
  /** Held while the user is still speaking (R-16): nothing starts until `hold(false)`. */
  holding = false;
  private held: PlayoutPart<T>[] = [];
  /** A flush came while holding: what is held plays at once when the hold ends. */
  private flushWanted = false;
  /** Audio of the current answer was played (a later silence is a dropout, not the start). */
  private started = false;

  constructor(
    private readonly min = 0.25,
    private readonly max = 1.5,
  ) {
    this.prebuffer = min;
  }

  /** Audio is playing or waiting to play (not while it is held for the user, R-16). */
  busy(now: number): boolean {
    return this.next > now + 0.01 || (this.held.length > 0 && !this.holding);
  }

  /** A new answer: its first silence is not a dropout. The grown buffer stays (the speech output is still slow). */
  begin() {
    this.started = false;
    this.underruns = 0;
  }

  /** A part arrived; returns what starts now. */
  push(item: T, dur: number, now: number): PlayoutStart<T>[] {
    if (this.holding) {
      this.held.push({ item, dur });
      return [];
    }
    const playing = this.next > now + 0.02;
    if (playing && !this.held.length) return [this.place(item, dur, now, false)];
    if (!this.held.length && this.started) {
      // Ran dry within the answer: hold more next time.
      this.underruns++;
      this.prebuffer = Math.min(this.max, this.prebuffer * 1.5);
    }
    this.held.push({ item, dur });
    const total = this.held.reduce((s, p) => s + p.dur, 0);
    return total >= this.prebuffer ? this.flush(now) : [];
  }

  /** The piece (or answer) is complete: what is held plays now. */
  flush(now: number): PlayoutStart<T>[] {
    if (this.holding) {
      this.flushWanted = true;
      return [];
    }
    const out: PlayoutStart<T>[] = [];
    const gap = this.next <= now + 0.02;
    for (const [i, p] of this.held.splice(0).entries()) out.push(this.place(p.item, p.dur, now, gap && i === 0));
    return out;
  }

  /**
   * Holds what arrives (the user is still speaking, R-16), or lets it go again: then it plays at once if a flush came
   * meanwhile or enough is there; returns what starts now.
   */
  hold(on: boolean, now: number): PlayoutStart<T>[] {
    if (on || !this.holding) {
      this.holding = on;
      return [];
    }
    this.holding = false;
    const total = this.held.reduce((s, p) => s + p.dur, 0);
    if (!this.flushWanted && total < this.prebuffer) return [];
    this.flushWanted = false;
    return this.flush(now);
  }

  /** Everything stops (barge-in). */
  reset(now: number) {
    this.held = [];
    this.next = now;
    this.holding = false;
    this.flushWanted = false;
  }

  /** Something else plays first until `until` (a filler): the answer starts after it. */
  after(until: number) {
    this.next = Math.max(this.next, until);
  }

  private place(item: T, dur: number, now: number, afterGap: boolean): PlayoutStart<T> {
    const start = Math.max(now + LEAD, this.next);
    this.next = start + dur;
    this.started = true;
    return { item, start, afterGap };
  }
}
