/**
 * Microphone → 16 kHz mono frames of 512 samples (32 ms) for the voice activity detector and the server.
 * Resampling: averaging over each output step (box filter) – enough for speech recognition and the VAD.
 */

declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, ctor: new () => AudioWorkletProcessor): void;

const OUT_RATE = 16_000;
const FRAME = 512;

class CaptureProcessor extends AudioWorkletProcessor {
  private step = sampleRate / OUT_RATE;
  private acc = 0;
  private accN = 0;
  private pos = 0;
  private frame = new Float32Array(FRAME);
  private n = 0;

  process(inputs: Float32Array[][]): boolean {
    const ch = inputs[0]?.[0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      this.acc += ch[i];
      this.accN++;
      this.pos += 1;
      if (this.pos >= this.step) {
        this.pos -= this.step;
        this.frame[this.n++] = this.acc / this.accN;
        this.acc = 0;
        this.accN = 0;
        if (this.n === FRAME) {
          this.port.postMessage(this.frame, [this.frame.buffer]);
          this.frame = new Float32Array(FRAME);
          this.n = 0;
        }
      }
    }
    return true;
  }
}

registerProcessor('vault-capture', CaptureProcessor);
