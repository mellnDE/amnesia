import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { LIVE_IN_RATE, LIVE_OUT_RATE, VOICE_MODELS, type VoiceModelInfo } from '@vault/shared';
import { extractArchive } from '../../archive.js';
import { floatToPcm16, pcm16ToFloat, resampleLinear } from './audio.js';
import { SpeechError } from './speech.js';

/**
 * Speech built into the server (2.18.0-beta.2): recognition and speech output with sherpa-onnx on the CPU, no extra
 * service. The models (VOICE_MODELS) are loaded on request into DATA_DIR/voice/<id>/ and kept in memory while used;
 * sherpa-onnx's async calls run on its own threads, so the event loop stays free.
 */

/** A model unused for this long is dropped from memory. */
const IDLE_MS = 10 * 60_000;
/** Marker of a complete model folder. */
const READY = '.ready';

export interface VoiceModelStatus {
  id: string;
  kind: 'stt' | 'tts';
  name: string;
  size: number;
  ready: boolean;
  downloading: boolean;
  /** Bytes received of a running download. */
  received: number;
  error: string | null;
}

/**
 * Speaker of the emotional Thorsten voice: always the neutral one (2.18.1, V-5, R-1). The others (amused, whisper,
 * surprised, sleepy, angry …) sounded overdone – "leise" became a whisper, "lebhaft" a laugh – so Piper does not follow
 * the tone of the answer at all, and the model is not asked for one with it.
 */
export const BUILTIN_SPEAKER = 'neutral';

export { floatToPcm16, pcm16ToFloat, resampleLinear } from './audio.js';

type Sherpa = {
  OfflineRecognizer: { createAsync(config: unknown): Promise<any> };
  OfflineTts: { createAsync(config: unknown): Promise<any> };
  LinearResampler: new (from: number, to: number) => { flush(samples: Float32Array): Float32Array };
};

interface Loaded {
  handle: Promise<any>;
  /** Piper: speaker ids by name (emotional voice). */
  speakers: Promise<Record<string, number>>;
  timer: NodeJS.Timeout | null;
  /** Calls on one model run one after the other. */
  queue: Promise<unknown>;
}

export class BuiltinVoice {
  private downloads = new Map<string, { promise: Promise<void>; received: number }>();
  private errors = new Map<string, string>();
  private loaded = new Map<string, Loaded>();
  private sherpaModule: Sherpa | null = null;

  constructor(
    readonly dir: string,
    readonly bsdtarPath: string,
    readonly log: (msg: string, extra?: unknown) => void = () => {},
    /** Tests: another module in place of sherpa-onnx-node. */
    private readonly load: () => Sherpa = () => createRequire(import.meta.url)('sherpa-onnx-node') as Sherpa,
  ) {}

  static info(id: string): VoiceModelInfo | undefined {
    return VOICE_MODELS.find((m) => m.id === id);
  }

  folder(id: string) {
    return path.join(this.dir, id);
  }

  ready(id: string): boolean {
    return BuiltinVoice.info(id) !== undefined && fs.existsSync(path.join(this.folder(id), READY));
  }

  status(): VoiceModelStatus[] {
    return VOICE_MODELS.map((m) => {
      const d = this.downloads.get(m.id);
      return { id: m.id, kind: m.kind, name: m.name, size: m.size, ready: this.ready(m.id), downloading: !!d, received: d?.received ?? 0, error: this.errors.get(m.id) ?? null };
    });
  }

  /** Voices that are ready (their names, in the order of the catalog). */
  voices(): string[] {
    return VOICE_MODELS.filter((m) => m.kind === 'tts' && this.ready(m.id)).map((m) => m.name);
  }

  /**
   * Loads a model: the archive is streamed to disk and checked by SHA-256, then unpacked (bsdtar, as a tar stream
   * written by our own code) and moved into place. `source` replaces the catalog's URL and checksum (tests).
   */
  download(id: string, fetchImpl: typeof fetch = fetch, source?: Pick<VoiceModelInfo, 'url' | 'sha256' | 'size' | 'dir'>): Promise<void> {
    const running = this.downloads.get(id);
    if (running) return running.promise;
    const info = BuiltinVoice.info(id);
    if (!info) return Promise.reject(new Error('Unbekanntes Modell'));
    const src = { ...info, ...source };
    const state = { promise: Promise.resolve(), received: 0 };
    this.errors.delete(id);
    const tmp = path.join(this.dir, `.${id}.download`);
    const staging = path.join(this.dir, `.${id}.unpack`);
    state.promise = (async () => {
      fs.mkdirSync(this.dir, { recursive: true });
      // Async removals: model folders are large, a sync rm blocks the event loop (health check timeouts).
      await fs.promises.rm(staging, { recursive: true, force: true });
      const res = await fetchImpl(src.url, { signal: AbortSignal.timeout(60 * 60_000) });
      if (!res.ok || !res.body) throw new Error(`Download fehlgeschlagen (${res.status})`);
      const hash = crypto.createHash('sha256');
      const out = fs.createWriteStream(tmp);
      try {
        for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) {
          state.received += part.length;
          if (state.received > src.size) throw new Error('Datei ist größer als erwartet');
          hash.update(part);
          if (!out.write(part)) await new Promise((r) => out.once('drain', r));
        }
      } finally {
        await new Promise<void>((r) => out.end(r));
      }
      if (hash.digest('hex') !== src.sha256) throw new Error('Prüfsumme stimmt nicht');
      await extractArchive(tmp, staging, { trusted: true, bsdtarPath: this.bsdtarPath, maxBytes: 3 * src.size + 50_000_000, maxFiles: 5000, timeoutMs: 15 * 60_000 });
      const unpacked = path.join(staging, src.dir);
      if (!fs.existsSync(unpacked)) throw new Error('Archiv hat einen unerwarteten Aufbau');
      this.unload(id);
      await fs.promises.rm(this.folder(id), { recursive: true, force: true });
      fs.renameSync(unpacked, this.folder(id));
      fs.writeFileSync(path.join(this.folder(id), READY), `${src.sha256}\n`);
      this.log('live: speech model loaded', { id });
    })()
      .catch((e) => {
        this.errors.set(id, (e as Error).message);
        throw e;
      })
      .finally(async () => {
        fs.rmSync(tmp, { force: true });
        await fs.promises.rm(staging, { recursive: true, force: true }).catch(() => {});
        this.downloads.delete(id);
      });
    this.downloads.set(id, state);
    return state.promise;
  }

  remove(id: string) {
    if (!BuiltinVoice.info(id)) return;
    this.unload(id);
    fs.rmSync(this.folder(id), { recursive: true, force: true });
    this.errors.delete(id);
  }

  private sherpa(): Sherpa {
    if (this.sherpaModule) return this.sherpaModule;
    try {
      this.sherpaModule = this.load();
    } catch (e) {
      throw new SpeechError(`Eingebaute Sprache nicht verfügbar (sherpa-onnx-node: ${(e as Error).message.split('\n')[0]})`);
    }
    return this.sherpaModule;
  }

  private unload(id: string) {
    const l = this.loaded.get(id);
    if (l?.timer) clearTimeout(l.timer);
    this.loaded.delete(id);
  }

  /** The loaded model (loads it on first use; dropped after IDLE_MS without use). */
  private use<T>(id: string, fn: (handle: any, speakers: Record<string, number>) => Promise<T>): Promise<T> {
    if (!this.ready(id)) return Promise.reject(new SpeechError(`Sprachmodell „${BuiltinVoice.info(id)?.name ?? id}“ ist nicht geladen (Administration → Ask AI → Live-Modus)`));
    let l = this.loaded.get(id);
    if (!l) {
      const handle = this.create(id);
      handle.catch(() => this.unload(id));
      l = { handle, speakers: this.speakers(id), timer: null, queue: Promise.resolve() };
      this.loaded.set(id, l);
    }
    const entry = l;
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => this.unload(id), IDLE_MS);
    entry.timer.unref?.();
    const run = entry.queue.then(async () => fn(await entry.handle, await entry.speakers));
    entry.queue = run.catch(() => {});
    return run;
  }

  private create(id: string): Promise<any> {
    const sherpa = this.sherpa();
    const dir = this.folder(id);
    const info = BuiltinVoice.info(id)!;
    const threads = Math.max(1, Math.min(4, os.availableParallelism() - 1));
    if (info.kind === 'stt') {
      return sherpa.OfflineRecognizer.createAsync({
        featConfig: { sampleRate: LIVE_IN_RATE, featureDim: 80 },
        modelConfig: {
          transducer: { encoder: path.join(dir, 'encoder.int8.onnx'), decoder: path.join(dir, 'decoder.int8.onnx'), joiner: path.join(dir, 'joiner.int8.onnx') },
          tokens: path.join(dir, 'tokens.txt'),
          modelType: 'nemo_transducer',
          numThreads: threads,
          provider: 'cpu',
          debug: 0,
        },
      });
    }
    const model = fs.readdirSync(dir).find((f) => f.endsWith('.onnx'));
    if (!model) return Promise.reject(new SpeechError('Sprachmodell unvollständig'));
    return sherpa.OfflineTts.createAsync({
      model: { vits: { model: path.join(dir, model), tokens: path.join(dir, 'tokens.txt'), dataDir: path.join(dir, 'espeak-ng-data') }, numThreads: Math.min(2, threads), provider: 'cpu', debug: 0 },
      maxNumSentences: 1,
    });
  }

  private async speakers(id: string): Promise<Record<string, number>> {
    try {
      const json = fs.readdirSync(this.folder(id)).find((f) => f.endsWith('.onnx.json'));
      if (!json) return {};
      const map = JSON.parse(fs.readFileSync(path.join(this.folder(id), json), 'utf8'))?.speaker_id_map;
      return map && typeof map === 'object' ? map : {};
    } catch {
      return {};
    }
  }

  /** The recognized text of PCM16 mono audio. Parakeet finds the language itself and sets punctuation. */
  transcribe(modelId: string, pcm: Buffer, rate = LIVE_IN_RATE, signal?: AbortSignal): Promise<string> {
    return this.use(modelId, async (rec) => {
      // Dropped while it waited in the queue (a guess ahead of the turn's end, 2.34, LL-14): it does not hold up the
      // recognitions behind it.
      signal?.throwIfAborted();
      const stream = rec.createStream();
      stream.acceptWaveform({ samples: pcm16ToFloat(pcm), sampleRate: rate });
      await rec.decodeAsync(stream);
      return String(rec.getResult(stream)?.text ?? '').trim();
    });
  }

  /** The model id of a voice name ('' = the first ready voice). */
  voiceModel(voice: string): string | null {
    const ready = VOICE_MODELS.filter((m) => m.kind === 'tts' && this.ready(m.id));
    return (ready.find((m) => m.name === voice) ?? ready[0])?.id ?? null;
  }

  /** Speech of a text as PCM16 mono at LIVE_OUT_RATE (an emotional voice with its neutral speaker). */
  async *synthesize(voice: string, text: string, opts: { speed: number; signal?: AbortSignal }): AsyncGenerator<Buffer> {
    const id = this.voiceModel(voice);
    if (!id) throw new SpeechError('Keine eingebaute Stimme geladen (Administration → Ask AI → Live-Modus)');
    const audio = await this.use(id, async (tts, speakers) => {
      if (opts.signal?.aborted) return null;
      const sid = speakers[BUILTIN_SPEAKER] ?? 0;
      return tts.generateAsync({ text, sid, speed: opts.speed, onProgress: () => (opts.signal?.aborted ? 0 : 1) });
    });
    if (!audio?.samples?.length || opts.signal?.aborted) return;
    const rate = Number(audio.sampleRate) || LIVE_OUT_RATE;
    let samples = audio.samples as Float32Array;
    if (rate !== LIVE_OUT_RATE) {
      try {
        samples = new (this.sherpa().LinearResampler)(rate, LIVE_OUT_RATE).flush(samples);
      } catch {
        samples = resampleLinear(samples, rate, LIVE_OUT_RATE);
      }
    }
    yield floatToPcm16(samples);
  }
}
