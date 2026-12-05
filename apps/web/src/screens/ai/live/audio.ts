import { LIVE_OUT_RATE } from '@vault/shared';
import workletUrl from './capture.worklet.ts?worker&url';
import { Playout } from './playout';

/**
 * Audio of the live mode: the microphone (with the browser's echo cancellation, so the user can talk into the AI's
 * voice) as 16 kHz frames, and the AI's speech as a queue of PCM pieces that can be ducked and cut off at once.
 */

interface Scheduled {
  seq: number;
  node: AudioBufferSourceNode;
  start: number;
  end: number;
}

export class AudioEngine {
  ctx!: AudioContext;
  private stream: MediaStream | null = null;
  private src: MediaStreamAudioSourceNode | null = null;
  private node: AudioWorkletNode | null = null;
  private out!: GainNode;
  private clipOut!: GainNode;
  private inLevel!: AnalyserNode;
  private outLevel!: AnalyserNode;
  private queue: Scheduled[] = [];
  /** When the parts of an answer play: held at the start and after a dropout until enough is there (L-10). */
  readonly playout = new Playout<{ seq: number; buf: AudioBuffer }>();
  private segStart = new Map<number, number>();
  private clipNode: AudioBufferSourceNode | null = null;
  /** Context time at which the pieces scheduled so far, and the last clip, stop sounding (or were cut off). */
  private pieceEnd = -Infinity;
  private clipEnd = -Infinity;
  private levelBuf = new Float32Array(512);
  private smoothMic = 0;
  private smoothAi = 0;
  private lastLevelAt = 0;
  private closing = false;
  muted = false;
  /**
   * Called once, for the next piece of an answer that is scheduled (not a clip): when it will be heard, in
   * performance.now() ms (2.34, LL-1: the time from the user's voice to the AI's).
   */
  onVoice: ((at: number) => void) | null = null;
  /** The microphone went away (unplugged, taken by another app or a call; R-19). */
  onMicLost: (() => void) | null = null;

  async start(onFrame: (samples: Float32Array) => void) {
    this.ctx = new AudioContext({ latencyHint: 'interactive' });
    // iOS suspends ("interrupted") the context for a call, Siri or another app's audio: back on as soon as it may (R-19).
    this.ctx.onstatechange = () => this.wake();
    await this.ctx.resume();
    const stream = await this.openMic();
    await this.ctx.audioWorklet.addModule(workletUrl);
    this.node = new AudioWorkletNode(this.ctx, 'vault-capture', { numberOfInputs: 1, numberOfOutputs: 0 });
    this.node.port.onmessage = (e: MessageEvent<Float32Array>) => {
      if (!this.muted) onFrame(e.data);
    };
    this.inLevel = this.ctx.createAnalyser();
    this.inLevel.fftSize = 512;
    this.connectMic(stream);
    this.out = this.ctx.createGain();
    this.clipOut = this.ctx.createGain();
    this.outLevel = this.ctx.createAnalyser();
    this.outLevel.fftSize = 512;
    this.out.connect(this.outLevel);
    this.clipOut.connect(this.outLevel);
    this.outLevel.connect(this.ctx.destination);
  }

  private async openMic(): Promise<MediaStream> {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    if (this.closing) stream.getTracks().forEach((tr) => tr.stop());
    this.stream = stream;
    return stream;
  }

  private connectMic(stream: MediaStream) {
    const src = this.ctx.createMediaStreamSource(stream);
    if (this.node) src.connect(this.node);
    src.connect(this.inLevel);
    this.src = src;
    for (const tr of stream.getAudioTracks())
      tr.onended = () => {
        if (!this.closing && this.stream === stream) this.onMicLost?.();
      };
  }

  /** The microphone again after it went away (R-19). */
  async restartMic() {
    const old = this.stream;
    old?.getTracks().forEach((tr) => {
      tr.onended = null;
      tr.stop();
    });
    this.src?.disconnect();
    this.src = null;
    const stream = await this.openMic();
    if (this.closing) return;
    this.connectMic(stream);
    this.wake();
  }

  /** Resumes a suspended or interrupted context (iOS; R-19); a refusal (no user gesture yet) is tried again later. */
  wake() {
    const state = this.ctx?.state as string | undefined;
    if (this.closing || !state || state === 'running' || state === 'closed') return;
    void this.ctx.resume().catch(() => {});
  }

  /** The AI's voice is held while the user is still speaking (R-16), or let go again. */
  hold(on: boolean) {
    if (this.ctx) this.play(this.playout.hold(on, this.ctx.currentTime));
  }

  get holding(): boolean {
    return this.playout.holding;
  }

  /** A piece of the answer (PCM16 at 24 kHz), played right after the ones before (or held for a moment). */
  enqueue(seq: number, pcm: Int16Array) {
    if (!pcm.length) return;
    const buf = this.ctx.createBuffer(1, pcm.length, LIVE_OUT_RATE);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 32768;
    this.play(this.playout.push({ seq, buf }, buf.duration, this.ctx.currentTime));
  }

  /** A piece is complete (or the answer): what is held plays now. */
  flush() {
    if (this.ctx) this.play(this.playout.flush(this.ctx.currentTime));
  }

  private play(starts: ReturnType<Playout<{ seq: number; buf: AudioBuffer }>['flush']>) {
    for (const { item, start, afterGap } of starts) {
      const { seq, buf } = item;
      // After a silence: a few ms of fade-in instead of a click.
      if (afterGap) {
        const ch = buf.getChannelData(0);
        const n = Math.min(ch.length, Math.round(LIVE_OUT_RATE * 0.005));
        for (let i = 0; i < n; i++) ch[i] *= i / n;
      }
      const node = this.ctx.createBufferSource();
      node.buffer = buf;
      node.connect(this.out);
      node.start(start);
      const end = start + buf.duration;
      this.pieceEnd = Math.max(this.pieceEnd, end);
      if (!this.segStart.has(seq)) this.segStart.set(seq, start);
      if (this.onVoice) {
        const cb = this.onVoice;
        this.onVoice = null;
        cb(this.heardAt(start));
      }
      this.queue.push({ seq, node, start, end });
      node.onended = () => {
        this.queue = this.queue.filter((q) => q.node !== node);
      };
    }
  }

  /**
   * When sound scheduled at context time `start` comes out of the speakers, on the clock of performance.now() (LL-1).
   * The output timestamp includes the output latency; without it (older browsers) `outputLatency` is added.
   */
  private heardAt(start: number): number {
    const ts = this.ctx.getOutputTimestamp?.();
    // A stale stamp (context suspended or just started) would shift the time: then the plain clock.
    if (ts?.performanceTime && this.ctx.currentTime - (ts.contextTime ?? 0) < 0.5) return ts.performanceTime + (start - (ts.contextTime ?? 0)) * 1000;
    return performance.now() + (start - this.ctx.currentTime + (this.ctx.outputLatency || 0)) * 1000;
  }

  /** The AI's voice is playing (or scheduled, or held back for a moment). */
  get speaking(): boolean {
    return !!this.ctx && this.playout.busy(this.ctx.currentTime);
  }

  /** Seq of the piece playing now (null = none). */
  get playingSeq(): number | null {
    const now = this.ctx?.currentTime ?? 0;
    return this.queue.find((q) => q.start <= now && now < q.end)?.seq ?? null;
  }

  duck(on: boolean) {
    if (!this.ctx || !this.out) return;
    const now = this.ctx.currentTime;
    this.out.gain.cancelScheduledValues(now);
    this.out.gain.setTargetAtTime(on ? 0.2 : 1, now, on ? 0.015 : 0.08);
    this.clipOut.gain.setTargetAtTime(on ? 0 : 1, now, 0.015);
  }

  /** How far the AI's voice was heard (seq of the piece and ms into it; -1 = nothing), without stopping it. */
  position(): { playedSeq: number; playedMs: number } {
    if (!this.ctx) return { playedSeq: -1, playedMs: 0 };
    const now = this.ctx.currentTime;
    const current = this.queue.find((q) => q.start <= now && now < q.end);
    const played = current ?? [...this.queue].reverse().find((q) => q.end <= now);
    if (played) return { playedSeq: played.seq, playedMs: Math.max(0, (now - (this.segStart.get(played.seq) ?? played.start)) * 1000) };
    // Everything scheduled before now is over: the last piece that started.
    const started = [...this.segStart.entries()].filter(([, t]) => t <= now).sort((a, b) => b[1] - a[1])[0];
    return started ? { playedSeq: started[0], playedMs: (now - started[1]) * 1000 } : { playedSeq: -1, playedMs: 0 };
  }

  /** Cuts the AI's voice off; says how far it was heard (seq of the piece and ms into it; -1 = nothing). */
  stop(): { playedSeq: number; playedMs: number } {
    const now = this.ctx.currentTime;
    const result = this.position();
    for (const q of this.queue) {
      try {
        q.node.stop();
      } catch {
        // not started
      }
    }
    this.queue = [];
    this.pieceEnd = Math.min(this.pieceEnd, now);
    this.playout.reset(now);
    this.out.gain.cancelScheduledValues(now);
    this.out.gain.setValueAtTime(1, now + 0.05);
    this.stopClip();
    return result;
  }

  /** A short sound (filler, backchannel) now, unless the AI is speaking. */
  playClip(buffer: AudioBuffer, gain = 1): boolean {
    if (this.speaking || this.clipNode) return false;
    const node = this.ctx.createBufferSource();
    node.buffer = buffer;
    const g = this.ctx.createGain();
    g.gain.value = gain;
    node.connect(g).connect(this.clipOut);
    this.clipOut.gain.setValueAtTime(1, this.ctx.currentTime);
    node.start();
    this.clipEnd = Math.max(this.clipEnd, this.ctx.currentTime + buffer.duration);
    this.clipNode = node;
    node.onended = () => {
      if (this.clipNode === node) this.clipNode = null;
    };
    // The answer starts after the filler.
    this.playout.after(this.ctx.currentTime + buffer.duration);
    return true;
  }

  get clipPlaying() {
    return !!this.clipNode;
  }

  stopClip() {
    try {
      this.clipNode?.stop();
    } catch {
      // over
    }
    if (this.clipNode && this.ctx) this.clipEnd = Math.min(this.clipEnd, this.ctx.currentTime);
    this.clipNode = null;
  }

  /**
   * How long nothing of the AI's voice (pieces, clips) has been coming out of the speakers, in ms (0 while it plays or
   * more of it is scheduled). The output latency counts as still playing (2.18.1: speech after the voice is no echo).
   */
  silentForMs(): number {
    if (!this.ctx) return Infinity;
    const heard = this.ctx.currentTime - (this.ctx.outputLatency || 0);
    return Math.max(0, (heard - Math.max(this.pieceEnd, this.clipEnd)) * 1000);
  }

  clipBuffer(pcm: Int16Array): AudioBuffer {
    const buf = this.ctx.createBuffer(1, Math.max(1, pcm.length), LIVE_OUT_RATE);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 32768;
    return buf;
  }

  /** Loudness of the microphone and of the AI's voice (0–1, for the galaxy). */
  levels(): { mic: number; ai: number } {
    const level = (a: AnalyserNode | undefined) => {
      if (!a) return 0;
      a.getFloatTimeDomainData(this.levelBuf);
      let s = 0;
      for (let i = 0; i < this.levelBuf.length; i++) s += this.levelBuf[i] * this.levelBuf[i];
      return Math.min(1, Math.sqrt(s / this.levelBuf.length) * 6);
    };
    const now = performance.now();
    const dt = this.lastLevelAt ? Math.min(0.1, Math.max(0.001, (now - this.lastLevelAt) / 1000)) : 1 / 60;
    this.lastLevelAt = now;
    const smooth = (cur: number, target: number) => {
      // Fast attack tracks speech onset immediately; slower release avoids visual jitter (R7-L03).
      const tau = target > cur ? 0.045 : 0.18;
      return cur + (target - cur) * (1 - Math.exp(-dt / tau));
    };
    const rawMic = this.muted ? 0 : level(this.inLevel);
    const rawAi = level(this.outLevel);
    this.smoothMic = this.muted ? 0 : smooth(this.smoothMic, rawMic);
    this.smoothAi = smooth(this.smoothAi, rawAi);
    return { mic: this.smoothMic, ai: this.smoothAi };
  }

  close() {
    this.closing = true;
    this.onMicLost = null;
    this.stream?.getTracks().forEach((tr) => {
      tr.onended = null;
      tr.stop();
    });
    this.node?.disconnect();
    void this.ctx?.close().catch(() => {});
  }
}
