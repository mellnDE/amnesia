import fs from 'node:fs';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { LIVE_OUT_RATE, SMART_TURN, speakableText, VOICE_MODELS } from '@vault/shared';
import { requireCan, type Services } from '../app.js';
import { badRequest, conflict, forbidden, notFound } from '../errors.js';
import { discoverSpeech } from '../services/ai/live/discover.js';
import type { TtsEngine } from '../services/ai/live/engines.js';
import { maxSpeechMs } from '../services/ai/live/live-service.js';
import { cleanTranscript, pcmMs, speechErrorText, wav } from '../services/ai/live/speech.js';

/** Longest a test or a voice to listen to may take before it is given up (X-8: a hanging server kept it forever). */
const SPEAK_TIMEOUT_MS = 60_000;

/**
 * A sentence spoken once (admin test, voice to listen to): with the live mode's guards (2.18.1, X-8) – no audio for
 * `idleMs` or the whole thing over SPEAK_TIMEOUT_MS ends it, audio far longer than the text is cut (runaway, L-47).
 */
export async function speakOnce(tts: TtsEngine, text: string, opts: { voice: string; speed: number; language: string; idleMs: number; signal?: AbortSignal }): Promise<{ pcm: Buffer; firstAudioMs: number | null }> {
  // `opts.signal` (2.19, K8): reading aloud stops when the listener does.
  const signal = opts.signal ? AbortSignal.any([AbortSignal.timeout(SPEAK_TIMEOUT_MS), opts.signal]) : AbortSignal.timeout(SPEAK_TIMEOUT_MS);
  const started = Date.now();
  let firstAudioMs: number | null = null;
  const parts: Buffer[] = [];
  let bytes = 0;
  try {
    for await (const piece of tts.synthesize(text, { ...opts, signal })) {
      firstAudioMs ??= Date.now() - started;
      if (pcmMs(bytes + piece.length) > maxSpeechMs(text, opts.speed)) break;
      parts.push(piece);
      bytes += piece.length;
    }
  } catch (e) {
    if (signal.aborted && !opts.signal?.aborted) throw new Error(`Sprachausgabe antwortet nicht (nach ${SPEAK_TIMEOUT_MS / 1000} s abgebrochen)`);
    throw e;
  }
  return { pcm: Buffer.concat(parts), firstAudioMs };
}

/** Live voice mode (2.18 beta): admin status and test, the end-of-turn model. The conversation runs on WS /live. */
export async function aiLiveRoutes(api: FastifyInstance, s: Services) {
  const { ai, live, users } = s;

  const requireAi = (req: FastifyRequest) => {
    const user = requireCan(req, 'ai.use');
    if (!ai.settings().enabled) throw forbidden('Ask AI ist deaktiviert');
    return user;
  };

  api.get('/admin/ai/live', async (req) => {
    requireCan(req, 'admin.settings');
    return live.status();
  });

  /**
   * Tests of the speech engines (beta.3, one per block of the admin page): `tts` speaks a sentence and returns it to
   * listen to; `stt` (the default) speaks it and recognizes it again. Each part says where it ran.
   */
  api.post<{ Body: { part?: 'tts' | 'stt' } | null }>('/admin/ai/live/test', async (req) => {
    requireCan(req, 'admin.settings');
    const part = req.body?.part === 'tts' ? 'tts' : 'stt';
    const { stt, tts, sttProblem, ttsProblem } = await live.engines();
    if (!tts) return { ok: false, step: 'tts', error: part === 'stt' ? `${ttsProblem}. Die Erkennung wird mit einem gesprochenen Satz getestet.` : ttsProblem };
    if (part === 'stt' && !stt) return { ok: false, step: 'stt', error: sttProblem };
    const v = ai.settings().voice;
    const sentence = 'Hallo, das ist ein Test des Live-Modus.';
    const voice = tts.voices[0] ?? '';
    const started = Date.now();
    let pcm: Buffer;
    let firstAudioMs: number | null;
    try {
      // Without a tone: the calm instruction every answer starts from (V-11; before, a tone the live mode never used).
      ({ pcm, firstAudioMs } = await speakOnce(tts, sentence, { voice, speed: v.speed, language: v.language, idleMs: live.ttsIdleMs }));
    } catch (e) {
      // Admins see what the speech server said (X-9).
      return { ok: false, step: 'tts', error: speechErrorText(e, true), where: tts.label };
    }
    if (!pcm.length) return { ok: false, step: 'tts', error: 'Keine Audiodaten erhalten', where: tts.label };
    const said = { sentence, voice, ttsFirstAudioMs: firstAudioMs, ttsMs: Date.now() - started, seconds: pcm.length / 2 / LIVE_OUT_RATE, ttsEngine: tts.kind, ttsWhere: tts.label };
    if (part === 'tts') return { ok: true, part, ...said, audio: `data:audio/wav;base64,${wav(pcm, LIVE_OUT_RATE).toString('base64')}` };
    const sttStart = Date.now();
    try {
      const heard = cleanTranscript(await stt!.transcribe(pcm, { language: v.language, rate: LIVE_OUT_RATE }));
      return { ok: true, part, ...said, heard, sttMs: Date.now() - sttStart, sttEngine: stt!.kind, sttWhere: stt!.label };
    } catch (e) {
      return { ok: false, step: 'stt', error: speechErrorText(e, true), where: stt!.label };
    }
  });

  /** What the speech server offers (beta.3): models, voices and languages, from the server or known lists. */
  api.get<{ Querystring: { part?: string } }>('/admin/ai/live/discover', async (req) => {
    requireCan(req, 'admin.settings');
    const part = req.query.part === 'stt' ? 'stt' : 'tts';
    const ep = await ai.speechEndpoint(part);
    if (!ep) throw badRequest(part === 'tts' ? 'Kein Sprachdienst für die Sprachausgabe eingerichtet' : 'Kein Sprachdienst für die Spracherkennung eingerichtet');
    const v = ai.settings().voice;
    return discoverSpeech(ep, part, part === 'tts' ? v.ttsModel : v.sttModel);
  });

  /** Built-in speech models: the download runs in the background (hundreds of MB); the status shows the progress. */
  api.post<{ Params: { id: string } }>('/admin/ai/live/models/:id', async (req) => {
    const me = requireCan(req, 'admin.settings');
    const info = VOICE_MODELS.find((m) => m.id === req.params.id);
    if (!info) throw notFound('Unbekanntes Sprachmodell');
    live.builtin.download(info.id).then(
      () => users.audit(me.id, 'ai.live.model', undefined, { model: info.id }),
      () => {},
    );
    return live.status();
  });

  api.delete<{ Params: { id: string } }>('/admin/ai/live/models/:id', async (req) => {
    requireCan(req, 'admin.settings');
    if (!VOICE_MODELS.some((m) => m.id === req.params.id)) throw notFound('Unbekanntes Sprachmodell');
    live.builtin.remove(req.params.id);
    return live.status();
  });

  /** A voice to listen to before choosing it (user settings): a short sentence as WAV. */
  const previewing = new Set<string>();
  api.post<{ Body: { voice?: string } }>('/ai/live/preview', async (req, reply) => {
    const user = requireAi(req);
    const v = ai.settings().voice;
    if (!v.enabled) throw forbidden('Der Live-Modus ist nicht eingeschaltet');
    const { tts, problem } = await live.engines();
    if (!tts) throw badRequest(problem);
    const voice = typeof req.body?.voice === 'string' && tts.voices.includes(req.body.voice) ? req.body.voice : (tts.voices[0] ?? '');
    if (previewing.has(user.id)) throw conflict('Einen Moment, die Stimme wird noch erzeugt');
    previewing.add(user.id);
    try {
      // As in a conversation (V-11): spoken text as the live mode makes it ("!" → "."), the calm instruction.
      const text = speakableText('Hallo! So klinge ich im Live-Modus. Frag mich einfach, was du wissen willst.');
      const { pcm } = await speakOnce(tts, text, { voice, speed: v.speed, language: v.language, idleMs: live.ttsIdleMs });
      return reply.type('audio/wav').header('Cache-Control', 'no-store').send(wav(pcm, LIVE_OUT_RATE));
    } catch (e) {
      // What the speech server said goes to the log, not to the user (X-9).
      req.log.warn({ detail: speechErrorText(e, true) }, 'live: voice preview failed');
      throw badRequest(speechErrorText(e, user.isAdmin));
    } finally {
      previewing.delete(user.id);
    }
  });

  api.post('/admin/ai/live/turn-model', async (req) => {
    const me = requireCan(req, 'admin.settings');
    try {
      await live.downloadTurnModel();
    } catch (e) {
      throw badRequest(`Turn-Modell: ${(e as Error).message}`);
    }
    users.audit(me.id, 'ai.live.turnModel', undefined, { file: SMART_TURN.file });
    return live.status();
  });

  api.delete('/admin/ai/live/turn-model', async (req) => {
    requireCan(req, 'admin.settings');
    live.removeTurnModel();
    return live.status();
  });

  /** The end-of-turn model for the browser (ONNX, run there with onnxruntime-web). */
  api.get('/ai/live/turn-model', async (req, reply) => {
    requireAi(req);
    if (!live.turnModelReady()) throw notFound('Turn-Modell nicht geladen');
    return reply.type('application/octet-stream').header('Cache-Control', 'private, max-age=604800, immutable').send(fs.createReadStream(live.turnModelPath));
  });
}

