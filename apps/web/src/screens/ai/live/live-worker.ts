/// <reference lib="webworker" />
import * as ort from 'onnxruntime-web/wasm';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import sileroUrl from '@ricky0123/vad-web/dist/silero_vad_v5.onnx?url';
import { N_FRAMES, N_MELS, smartTurnFeatures } from './mel';

/**
 * The models of the live mode, off the main thread: Silero VAD v5 (MIT, via @ricky0123/vad-web) on every 32 ms frame
 * and Smart Turn v3.2 (BSD-2-Clause, loaded from the server when the admin fetched it) on the utterance at a pause.
 */

export type WorkerIn =
  | { type: 'init'; turnModelUrl: string | null; headers: Record<string, string> }
  | { type: 'frame'; samples: Float32Array }
  | { type: 'reset' }
  | { type: 'turn'; id: number; audio: Float32Array };
export type WorkerOut =
  | { type: 'ready'; turnModel: boolean; error: string | null }
  | { type: 'vad'; prob: number }
  | { type: 'turn'; id: number; complete: boolean; prob: number; ms: number }
  | { type: 'turn_error'; id: number; message: string }
  | { type: 'error'; message: string };

const post = (m: WorkerOut) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(m);

ort.env.wasm.wasmPaths = { wasm: new URL(wasmUrl, self.location.href).href };
// No cross-origin isolation (no SharedArrayBuffer): one thread.
ort.env.wasm.numThreads = 1;
ort.env.logLevel = 'error';

let vad: ort.InferenceSession | null = null;
let turn: ort.InferenceSession | null = null;
const CONTEXT = 64;
let state: ort.Tensor = new ort.Tensor('float32', new Float32Array(2 * 128), [2, 1, 128]);
let context = new Float32Array(CONTEXT);
const sr = new ort.Tensor('int64', BigInt64Array.from([16000n]), []);
let queue: Promise<void> = Promise.resolve();

async function init(turnModelUrl: string | null, headers: Record<string, string>) {
  let turnError: string | null = null;
  try {
    vad = await ort.InferenceSession.create(new URL(sileroUrl, self.location.href).href, { executionProviders: ['wasm'] });
  } catch (e) {
    post({ type: 'error', message: `Sprachaktivität: ${(e as Error).message}` });
    return;
  }
  if (turnModelUrl) {
    try {
      const res = await fetch(turnModelUrl, { headers, credentials: 'include' });
      if (!res.ok) throw new Error(String(res.status));
      turn = await ort.InferenceSession.create(new Uint8Array(await res.arrayBuffer()), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
    } catch (e) {
      turnError = (e as Error).message;
      turn = null;
    }
  }
  post({ type: 'ready', turnModel: !!turn, error: turnError });
}

async function frame(samples: Float32Array) {
  if (!vad) return;
  const x = new Float32Array(CONTEXT + samples.length);
  x.set(context);
  x.set(samples, CONTEXT);
  context = x.slice(x.length - CONTEXT);
  const out = await vad.run({ input: new ort.Tensor('float32', x, [1, x.length]), state, sr });
  state = out.stateN as ort.Tensor;
  post({ type: 'vad', prob: (out.output.data as Float32Array)[0] });
}

async function checkTurn(id: number, audio: Float32Array) {
  if (!turn) return post({ type: 'turn_error', id, message: 'kein Modell' });
  const started = performance.now();
  try {
    const features = smartTurnFeatures(audio);
    const out = await turn.run({ input_features: new ort.Tensor('float32', features, [1, N_MELS, N_FRAMES]) });
    const prob = (out[turn.outputNames[0]].data as Float32Array)[0];
    post({ type: 'turn', id, complete: prob > 0.5, prob, ms: Math.round(performance.now() - started) });
  } catch (e) {
    post({ type: 'turn_error', id, message: (e as Error).message });
  }
}

self.onmessage = (e: MessageEvent<WorkerIn>) => {
  const m = e.data;
  // One after the other (the sessions are not re-entrant); a turn check waits for the frames before it.
  queue = queue
    .then(() => {
      if (m.type === 'init') return init(m.turnModelUrl, m.headers);
      if (m.type === 'frame') return frame(m.samples);
      if (m.type === 'turn') return checkTurn(m.id, m.audio);
      state = new ort.Tensor('float32', new Float32Array(2 * 128), [2, 1, 128]);
      context = new Float32Array(CONTEXT);
    })
    .catch((err) => post({ type: 'error', message: (err as Error).message }));
};
