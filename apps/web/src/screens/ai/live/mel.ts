/**
 * Whisper log-mel features as Smart Turn v3 expects them (`WhisperFeatureExtractor(chunk_length=8)` with
 * `do_normalize=True`, see pipecat-ai/smart-turn inference.py): the last 8 s of 16 kHz audio, zero-padded at the
 * start, normalized to zero mean and unit variance, STFT with a periodic Hann window of 400 samples and hop 160
 * (centered, reflect padding), power spectrum, 80 Slaney mel filters up to 8 kHz, log10, clamped to max − 8,
 * then (x + 4) / 4. Result: 80 × 800 values, mel-major (input "input_features", shape [1, 80, 800]).
 */

export const MEL_RATE = 16_000;
export const MEL_SECONDS = 8;
export const N_FFT = 400;
export const HOP = 160;
export const N_MELS = 80;
export const N_FRAMES = (MEL_SECONDS * MEL_RATE) / HOP; // 800
const N_BINS = N_FFT / 2 + 1; // 201

const hzToMel = (f: number) => (f < 1000 ? (3 * f) / 200 : 15 + (Math.log(f / 1000) * 27) / Math.log(6.4));
const melToHz = (m: number) => (m < 15 ? (200 * m) / 3 : 1000 * Math.exp(((m - 15) * Math.log(6.4)) / 27));

/** Slaney mel filter bank as in transformers' `mel_filter_bank(..., norm="slaney", mel_scale="slaney")`: [bin][mel]. */
export function melFilters(): Float32Array[] {
  const melMin = hzToMel(0);
  const melMax = hzToMel(MEL_RATE / 2);
  const filterFreqs = Array.from({ length: N_MELS + 2 }, (_, i) => melToHz(melMin + ((melMax - melMin) * i) / (N_MELS + 1)));
  const fftFreqs = Array.from({ length: N_BINS }, (_, i) => ((MEL_RATE / 2) * i) / (N_BINS - 1));
  const out: Float32Array[] = [];
  for (let b = 0; b < N_BINS; b++) {
    const row = new Float32Array(N_MELS);
    for (let m = 0; m < N_MELS; m++) {
      const down = (fftFreqs[b] - filterFreqs[m]) / (filterFreqs[m + 1] - filterFreqs[m]);
      const up = (filterFreqs[m + 2] - fftFreqs[b]) / (filterFreqs[m + 2] - filterFreqs[m + 1]);
      const enorm = 2 / (filterFreqs[m + 2] - filterFreqs[m]);
      row[m] = Math.max(0, Math.min(down, up)) * enorm;
    }
    out.push(row);
  }
  return out;
}

let tables: { cos: Float32Array; sin: Float32Array; win: Float32Array; filters: Float32Array[]; winPower: Float32Array } | null = null;
function setup() {
  if (tables) return tables;
  const win = new Float32Array(N_FFT);
  for (let n = 0; n < N_FFT; n++) win[n] = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / N_FFT);
  const cos = new Float32Array(N_BINS * N_FFT);
  const sin = new Float32Array(N_BINS * N_FFT);
  for (let k = 0; k < N_BINS; k++)
    for (let n = 0; n < N_FFT; n++) {
      const a = (2 * Math.PI * k * n) / N_FFT;
      cos[k * N_FFT + n] = Math.cos(a);
      sin[k * N_FFT + n] = Math.sin(a);
    }
  // Power spectrum of the window alone (a constant frame c has c² times this).
  const winPower = new Float32Array(N_BINS);
  for (let k = 0; k < N_BINS; k++) {
    let re = 0;
    let im = 0;
    for (let n = 0; n < N_FFT; n++) {
      re += win[n] * cos[k * N_FFT + n];
      im -= win[n] * sin[k * N_FFT + n];
    }
    winPower[k] = re * re + im * im;
  }
  tables = { cos, sin, win, filters: melFilters(), winPower };
  return tables;
}

/** The last 8 s of `audio` (16 kHz) as Smart Turn input. */
export function smartTurnFeatures(audio: Float32Array): Float32Array {
  const { cos, sin, win, filters, winPower } = setup();
  const total = MEL_SECONDS * MEL_RATE;
  const src = audio.length > total ? audio.subarray(audio.length - total) : audio;
  const pad = total - src.length;
  // Normalize the padded signal as a whole (the zeros of the padding become a constant).
  let sum = 0;
  for (let i = 0; i < src.length; i++) sum += src[i];
  const mean = sum / total;
  let sq = 0;
  for (let i = 0; i < src.length; i++) sq += (src[i] - mean) ** 2;
  sq += pad * mean * mean;
  const scale = 1 / Math.sqrt(sq / total + 1e-7);
  const x = new Float32Array(total);
  const padValue = (0 - mean) * scale;
  x.fill(padValue, 0, pad);
  for (let i = 0; i < src.length; i++) x[pad + i] = (src[i] - mean) * scale;
  // Centered frames with reflect padding of N_FFT/2.
  const half = N_FFT / 2;
  const at = (i: number) => (i < 0 ? x[-i] : i >= total ? x[2 * (total - 1) - i] : x[i]);
  const out = new Float32Array(N_MELS * N_FRAMES);
  const power = new Float32Array(N_BINS);
  const frame = new Float32Array(N_FFT);
  let maxLog = -Infinity;
  for (let f = 0; f < N_FRAMES; f++) {
    const start = f * HOP - half;
    // Frames entirely in the constant padding: the window's own spectrum.
    if (start + N_FFT <= pad && start >= -half) {
      const c2 = padValue * padValue;
      for (let k = 0; k < N_BINS; k++) power[k] = c2 * winPower[k];
    } else {
      for (let n = 0; n < N_FFT; n++) frame[n] = at(start + n) * win[n];
      for (let k = 0; k < N_BINS; k++) {
        let re = 0;
        let im = 0;
        const o = k * N_FFT;
        for (let n = 0; n < N_FFT; n++) {
          re += frame[n] * cos[o + n];
          im -= frame[n] * sin[o + n];
        }
        power[k] = re * re + im * im;
      }
    }
    for (let m = 0; m < N_MELS; m++) {
      let e = 0;
      for (let k = 0; k < N_BINS; k++) e += power[k] * filters[k][m];
      const v = Math.log10(Math.max(e, 1e-10));
      out[m * N_FRAMES + f] = v;
      if (v > maxLog) maxLog = v;
    }
  }
  const floor = maxLog - 8;
  for (let i = 0; i < out.length; i++) out[i] = (Math.max(out[i], floor) + 4) / 4;
  return out;
}
