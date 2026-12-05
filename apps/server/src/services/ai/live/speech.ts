import { LIVE_IN_RATE, LIVE_OUT_RATE, speaksWithStyle } from '@vault/shared';
import { safeErrorText } from '../ai-util.js';
import { floatToPcm16, pcm16ToFloat, resampleLinear } from './audio.js';

/**
 * Speech recognition and speech output over an OpenAI-compatible speech server (speaches with faster-whisper and
 * Piper, OpenAI, LocalAI …): `POST /audio/transcriptions` and `POST /audio/speech` with `response_format: pcm`.
 */

export interface SpeechEndpoint {
  baseUrl: string;
  headers: Record<string, string>;
  /** The kind of server when known (else from the address and model). */
  profile?: SpeechProfile;
}

export class SpeechError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    /** What the speech server said (its response body): logged and shown to admins only (2.18.1, X-9). */
    readonly detail?: string,
  ) {
    super(message);
  }
}

/**
 * The message of a speech error; with the speech server's own words only for admins (X-9). For everyone else also
 * without credentials, query strings or file paths (safeErrorText: the message of a failed fetch or of the built-in
 * engine may hold an address or a path).
 */
export function speechErrorText(e: unknown, admin = false): string {
  if (!admin) return safeErrorText(e);
  const message = e instanceof Error ? e.message : String(e);
  return e instanceof SpeechError && e.detail ? `${message} – ${e.detail}` : message;
}

/** PCM16 mono in a WAV container (what the transcription endpoints take). */
export function wav(pcm: Buffer, rate = LIVE_IN_RATE): Buffer {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + pcm.length, 4);
  h.write('WAVE', 8);
  h.write('fmt ', 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

async function failure(res: Response, what: string): Promise<SpeechError> {
  const body = await res.text().catch(() => '');
  let detail = body.slice(0, 300);
  try {
    const j = JSON.parse(body);
    detail = j?.error?.message ?? j?.detail ?? j?.message ?? detail;
    if (typeof detail !== 'string') detail = JSON.stringify(detail).slice(0, 300);
  } catch {
    // plain text
  }
  // What to check, in words (the reason of a provider is often a code only).
  const hint = res.status === 401 || res.status === 403 ? ' (Schlüssel bzw. Berechtigung prüfen)' : res.status === 404 ? ' (Adresse oder Modell prüfen)' : res.status === 429 ? ' (Limit des Anbieters erreicht)' : res.status === 402 ? ' (Guthaben beim Anbieter prüfen)' : '';
  // The body is the upstream server's text: kept apart from the message users see (X-9).
  return new SpeechError(`${what}: ${res.status}${hint}`, res.status, detail || undefined);
}

/** The text of an utterance ('' = nothing understood). */
export async function transcribe(ep: SpeechEndpoint, pcm: Buffer, opts: { model: string; language: string; prompt?: string; rate?: number; signal?: AbortSignal }): Promise<string> {
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(wav(pcm, opts.rate))], { type: 'audio/wav' }), 'speech.wav');
  form.append('model', opts.model);
  form.append('response_format', 'json');
  if (opts.language) form.append('language', opts.language);
  // Whisper continues the style of the prompt (the end of the conversation helps with names and terms).
  if (opts.prompt) form.append('prompt', opts.prompt.slice(-400));
  const timeout = AbortSignal.timeout(60_000);
  let res: Response;
  try {
    res = await fetch(`${ep.baseUrl}/audio/transcriptions`, { method: 'POST', headers: ep.headers, body: form, signal: opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout });
  } catch (e) {
    if (opts.signal?.aborted) throw e;
    throw new SpeechError(`Spracherkennung nicht erreichbar (${(e as Error).message})`);
  }
  if (!res.ok) throw await failure(res, 'Spracherkennung');
  const text = await res.text();
  try {
    const j = JSON.parse(text);
    return String(j?.text ?? '').trim();
  } catch {
    return text.trim();
  }
}

/** Removes Whisper's usual hallucinations on silence or noise ("Untertitel im Auftrag des ZDF", "Vielen Dank."). */
export function cleanTranscript(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (!t) return '';
  if (/^(untertitel(ung)?( im auftrag)?|subtitles? by|copyright|amara\.org|swr \d{4}|♪+|\[musik\]|\(musik\)|\*+)/i.test(t)) return '';
  if (/^(vielen dank( fürs zuschauen)?|danke( schön)?|thank you( for watching)?|bis zum nächsten mal|tschüss)[.!]?$/i.test(t)) return '';
  return t;
}

/** Language names Qwen3-TTS takes (`language` is a name there, not a code). */
const QWEN_LANGUAGES: Record<string, string> = { de: 'German', en: 'English', fr: 'French', es: 'Spanish', it: 'Italian', pt: 'Portuguese', ru: 'Russian', zh: 'Chinese', ja: 'Japanese', ko: 'Korean' };

/** Whether a speech model follows style instructions (2.18.1, R-8: now in @vault/shared for the admin page too). */
export { speaksWithStyle };

/**
 * What kind of speech server it is (beta.3): the fields of `/audio/speech` differ.
 * - `generic`: speaches, LocalAI, own servers – `sample_rate` resamples, any voice name.
 * - `qwen`: Qwen3-TTS on vLLM-Omni or docker/qwen-tts – `language` as a name, streams raw PCM.
 * - `openai`: api.openai.com – no `sample_rate` (PCM is 24 kHz), a voice is needed.
 * - `openrouter`: openrouter.ai (since May 2026, OpenAI format; OpenAI, Gemini and Voxtral voices) – as openai.
 */
export type SpeechProfile = 'generic' | 'qwen' | 'openai' | 'openrouter';

export function speechProfile(baseUrl: string, model: string): SpeechProfile {
  let host = '';
  try {
    host = new URL(baseUrl).hostname;
  } catch {
    // no URL: generic
  }
  if (/(^|\.)openrouter\.ai$/i.test(host)) return 'openrouter';
  if (/(^|\.)openai\.com$/i.test(host)) return 'openai';
  if (/qwen3-tts/i.test(model)) return 'qwen';
  return 'generic';
}

/** A voice when none is set, for servers that need one (OpenAI's and the ones OpenRouter forwards to). */
export function defaultVoice(profile: SpeechProfile, model: string): string {
  if (profile !== 'openai' && profile !== 'openrouter') return '';
  if (/gemini/i.test(model)) return 'Kore';
  if (/gpt|tts-1|openai\//i.test(model)) return 'alloy';
  return '';
}

/** The body of `POST /audio/speech` for the server's kind (Qwen3-TTS on vLLM-Omni takes more fields and streams raw PCM). */
export function speechBody(text: string, opts: { model: string; voice: string; speed: number; instructions?: string; language?: string }, profile: SpeechProfile = speechProfile('', opts.model)): Record<string, unknown> {
  if (profile === 'openai' || profile === 'openrouter') {
    const voice = opts.voice || defaultVoice(profile, opts.model);
    if (!voice) throw new SpeechError(`Sprachausgabe: ${opts.model} braucht eine Stimme (Administration → Ask AI → Live-Modus → Stimmen)`);
    const body: Record<string, unknown> = { model: opts.model, input: text, voice, response_format: 'pcm' };
    if (opts.speed !== 1) body.speed = opts.speed;
    if (opts.instructions && speaksWithStyle(opts.model)) body.instructions = opts.instructions;
    return body;
  }
  const body: Record<string, unknown> = { model: opts.model, input: text, voice: opts.voice || 'default', response_format: 'pcm', speed: opts.speed, sample_rate: LIVE_OUT_RATE };
  if (profile === 'qwen') {
    if (!opts.voice) delete body.voice;
    const lang = QWEN_LANGUAGES[(opts.language ?? '').toLowerCase()];
    if (lang) body.language = lang;
    // No sampling field (2.18.1, R-2): none is documented for vLLM-Omni's /audio/speech; the calmer temperature 0.6
    // is set in docker/qwen-tts/ itself (QWEN_TTS_TEMPERATURE).
    // vLLM-Omni streams raw PCM only at normal speed.
    if (opts.speed === 1) {
      delete body.speed;
      body.stream = true;
      body.stream_format = 'audio';
    }
  }
  if (opts.instructions && speaksWithStyle(opts.model)) body.instructions = opts.instructions;
  return body;
}

/** The format of a WAV header ('data' found: where the samples start), or null while it is incomplete. */
export function wavFormat(head: Buffer): { rate: number; channels: number; bits: number; dataAt: number } | null {
  let fmt: { rate: number; channels: number; bits: number } | null = null;
  for (let at = 12; at + 8 <= head.length; ) {
    const id = head.toString('ascii', at, at + 4);
    const size = head.readUInt32LE(at + 4);
    if (id === 'fmt ' && at + 24 <= head.length) fmt = { channels: head.readUInt16LE(at + 10), rate: head.readUInt32LE(at + 12), bits: head.readUInt16LE(at + 22) };
    if (id === 'data') return fmt ? { ...fmt, dataAt: at + 8 } : null;
    at += 8 + size + (size % 2);
  }
  return null;
}

/** PCM16 of any rate and channel count as mono at LIVE_OUT_RATE. */
export function toOutRate(pcm: Buffer, rate: number, channels = 1): Buffer {
  if (rate === LIVE_OUT_RATE && channels === 1) return pcm;
  let samples = pcm16ToFloat(pcm);
  if (channels > 1) {
    const mono = new Float32Array(Math.floor(samples.length / channels));
    for (let i = 0; i < mono.length; i++) {
      let sum = 0;
      for (let c = 0; c < channels; c++) sum += samples[i * channels + c];
      mono[i] = sum / channels;
    }
    samples = mono;
  }
  return floatToPcm16(resampleLinear(samples, rate, LIVE_OUT_RATE));
}

/**
 * A speech server that sends nothing for this long is taken as stuck (before the first byte and between pieces).
 * A total limit cut long but healthy answers, and a GPU busy with other models stalled for over a minute (L-7).
 */
export const SPEECH_IDLE_MS = 30_000;

/** Formats a speech server may send that are not PCM or WAV (no decoder here). */
const COMPRESSED = /mpeg|mp3|ogg|opus|aac|flac|webm/i;

/**
 * Speech of a text as PCM16 mono at LIVE_OUT_RATE, streamed in pieces of whole samples. Raw PCM (at the rate of the
 * `x-audio-sample-rate` header, else 24 kHz) and WAV are read; another rate is resampled at the end.
 */
export async function* synthesize(ep: SpeechEndpoint, text: string, opts: { model: string; voice: string; speed: number; instructions?: string; language?: string; signal?: AbortSignal; idleMs?: number }): AsyncGenerator<Buffer> {
  const profile = ep.profile ?? speechProfile(ep.baseUrl, opts.model);
  const body = speechBody(text, opts, profile);
  const idleMs = opts.idleMs ?? SPEECH_IDLE_MS;
  const idle = new AbortController();
  let timer = setTimeout(() => idle.abort(), idleMs);
  const alive = () => {
    clearTimeout(timer);
    timer = setTimeout(() => idle.abort(), idleMs);
  };
  const stuck = () => new SpeechError(`Sprachausgabe antwortet nicht (seit ${Math.round(idleMs / 1000)} s keine Daten)`);
  try {
    yield* speechStream(ep, body, opts.signal ? AbortSignal.any([opts.signal, idle.signal]) : idle.signal, alive, () => (idle.signal.aborted && !opts.signal?.aborted ? stuck() : null), opts.signal);
  } finally {
    clearTimeout(timer);
  }
}

async function* speechStream(ep: SpeechEndpoint, body: Record<string, unknown>, signal: AbortSignal, alive: () => void, stuck: () => SpeechError | null, caller?: AbortSignal): AsyncGenerator<Buffer> {
  let res: Response;
  try {
    res = await fetch(`${ep.baseUrl}/audio/speech`, { method: 'POST', headers: { ...ep.headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
  } catch (e) {
    if (caller?.aborted) throw e;
    throw stuck() ?? new SpeechError(`Sprachausgabe nicht erreichbar (${(e as Error).message})`);
  }
  alive();
  if (!res.ok) throw await failure(res, 'Sprachausgabe');
  if (!res.body) return;
  const type = res.headers.get('content-type') ?? '';
  if (COMPRESSED.test(type)) throw new SpeechError(`Sprachausgabe: Der Dienst liefert ${type.split(';')[0]} statt PCM oder WAV`);
  let rate = Number(res.headers.get('x-audio-sample-rate')) || LIVE_OUT_RATE;
  let channels = 1;
  /** Header bytes until the kind is known (WAV needs its header, raw PCM goes on). */
  let head: Buffer<ArrayBufferLike> | null = Buffer.alloc(0);
  /** Another rate: kept and resampled at the end. */
  const held: Buffer[] = [];
  let carry: Buffer | null = null;
  const parts = (async function* () {
    try {
      for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) yield part;
    } catch (e) {
      // Broken off while speaking: a SpeechError (the session falls back), unless the caller stopped it.
      if (caller?.aborted) throw e;
      throw stuck() ?? new SpeechError(`Sprachausgabe abgebrochen (${(e as Error).message})`);
    }
  })();
  for await (const part of parts) {
    alive();
    let buf: Buffer<ArrayBufferLike> = Buffer.from(part);
    if (head) {
      head = Buffer.concat([head, buf]);
      if (head.length < 12) continue;
      if (head.toString('ascii', 0, 4) === 'RIFF' && head.toString('ascii', 8, 12) === 'WAVE') {
        const f = wavFormat(head);
        if (!f) {
          if (head.length > 65_536) throw new SpeechError('Sprachausgabe: WAV ohne Daten');
          continue;
        }
        if (f.bits !== 16) throw new SpeechError(`Sprachausgabe: WAV mit ${f.bits} Bit statt 16`);
        ({ rate, channels } = f);
        buf = head.subarray(f.dataAt);
      } else if (head.toString('ascii', 0, 3) === 'ID3' || (head[0] === 0xff && (head[1] & 0xe0) === 0xe0) || head.toString('ascii', 0, 4) === 'OggS') {
        throw new SpeechError('Sprachausgabe: Der Dienst liefert MP3/Ogg statt PCM oder WAV');
      } else buf = head;
      head = null;
    }
    if (carry) {
      buf = Buffer.concat([carry, buf]);
      carry = null;
    }
    // Whole samples (of all channels) only.
    const frame = 2 * channels;
    const rest = buf.length % frame;
    if (rest) {
      carry = buf.subarray(buf.length - rest);
      buf = buf.subarray(0, buf.length - rest);
    }
    if (!buf.length) continue;
    if (rate === LIVE_OUT_RATE && channels === 1) yield buf;
    else held.push(buf);
  }
  if (head?.length) yield toOutRate(head.subarray(0, head.length - (head.length % 2)), rate, channels);
  if (held.length) yield toOutRate(Buffer.concat(held), rate, channels);
}

/** Duration of PCM16 mono audio in ms. */
export const pcmMs = (bytes: number, rate = LIVE_OUT_RATE) => (bytes / 2 / rate) * 1000;
