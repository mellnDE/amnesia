import type { FastifyInstance, FastifyRequest } from 'fastify';

/**
 * Fake speech server for the live mode (only with AI_MOCK=1), OpenAI-compatible like speaches:
 *  - POST /_test/voice/v1/audio/transcriptions: the next text queued with POST /_test/voice/next ({ texts: [...] }),
 *    else "Testfrage <n>" (with the length of the audio in seconds). "fehler" queued: 500.
 *  - POST /_test/voice/v1/audio/speech: PCM16 at `sample_rate` (default 24000), a quiet tone of 50 ms per character
 *    (at most 6 s), sent in two parts with a short pause (streaming); "langsam" in the text: 400 ms pause,
 *    "Schnecke": 300 ms before the first part (a slow speech server, beta.4); `delay` in POST /_test/voice/next:
 *    that many ms before every answer.
 *  - GET /_test/voice/last: the last requests (transcription fields and audio length, speech bodies, and when each
 *    speech request started and ended).
 *  - GET /_test/voice/v1/models (?task=), /audio/voices, /audio/languages: what the server offers (beta.3).
 */
export async function aiMockVoiceRoutes(api: FastifyInstance) {
  const queue: string[] = [];
  let count = 0;
  const last: { transcriptions: unknown[]; speech: unknown[]; times: { input: string; at: number; end: number }[] } = { transcriptions: [], speech: [], times: [] };

  if (!api.hasContentTypeParser('multipart/form-data')) api.addContentTypeParser('multipart/form-data', { parseAs: 'buffer', bodyLimit: 60 * 1024 * 1024 }, (_req, body, done) => done(null, body));

  let delay = 0;
  api.post<{ Body: { texts?: string[]; reset?: boolean; delay?: number } }>('/_test/voice/next', async (req) => {
    if (req.body?.delay !== undefined) delay = Number(req.body.delay) || 0;
    if (req.body?.reset) {
      queue.length = 0;
      last.transcriptions = [];
      last.speech = [];
      last.times = [];
    }
    queue.push(...(req.body?.texts ?? []).map(String));
    return { queued: queue.length };
  });
  api.get('/_test/voice/last', async () => last);

  // What the server offers (beta.3, discovery): models by task as speaches does, voices and languages as docker/qwen-tts.
  api.get<{ Querystring: { task?: string } }>('/_test/voice/v1/models', async (req) => {
    const all = [
      { id: 'mock-stt', task: 'automatic-speech-recognition' },
      { id: 'mock-tts', task: 'text-to-speech' },
      { id: 'mock-tts-2', task: 'text-to-speech' },
    ];
    return { object: 'list', data: all.filter((m) => !req.query.task || m.task === req.query.task).map((m) => ({ id: m.id, object: 'model' })) };
  });
  api.get('/_test/voice/v1/audio/voices', async () => ({ voices: ['thorsten', 'kerstin', 'eva'] }));
  api.get('/_test/voice/v1/audio/languages', async () => ({ languages: ['German', 'English', 'auto'] }));

  api.post('/_test/voice/v1/audio/transcriptions', async (req: FastifyRequest, reply) => {
    const form = await new Response(new Uint8Array(req.body as Buffer), { headers: { 'content-type': String(req.headers['content-type']) } }).formData();
    const file = form.get('file');
    const bytes = file && typeof file !== 'string' ? (await file.arrayBuffer()).byteLength : 0;
    const rate = bytes >= 44 && file && typeof file !== 'string' ? Buffer.from(await file.arrayBuffer()).readUInt32LE(24) : 16000;
    const seconds = Math.max(0, (bytes - 44) / 2 / rate);
    last.transcriptions.push({ model: form.get('model'), language: form.get('language'), prompt: form.get('prompt'), seconds: Math.round(seconds * 100) / 100 });
    if (last.transcriptions.length > 20) last.transcriptions.shift();
    const next = queue.shift();
    if (next === 'fehler') return reply.code(500).send({ error: { message: 'Mock-Spracherkennung kaputt' } });
    count++;
    return { text: next ?? `Testfrage ${count} mit ${seconds.toFixed(1)} Sekunden.` };
  });

  api.post<{ Body: { input?: string; sample_rate?: number; model?: string; voice?: string } }>('/_test/voice/v1/audio/speech', async (req, reply) => {
    const text = String(req.body?.input ?? '');
    last.speech.push(req.body);
    if (last.speech.length > 40) last.speech.shift();
    const rate = Number(req.body?.sample_rate) || 24000;
    const samples = Math.round(Math.min(6, Math.max(0.2, text.length * 0.05)) * rate);
    const pcm = Buffer.alloc(samples * 2);
    for (let i = 0; i < samples; i++) pcm.writeInt16LE(Math.round(Math.sin((i / rate) * 2 * Math.PI * 220) * 1500), i * 2);
    const pause = /langsam/i.test(text) ? 400 : 20;
    const time = { input: text, at: Date.now(), end: 0 };
    last.times.push(time);
    if (last.times.length > 40) last.times.shift();
    reply.hijack();
    reply.raw.writeHead(200, { 'Content-Type': 'audio/pcm' });
    if (/schnecke/i.test(text) || delay) await new Promise((r) => setTimeout(r, delay || 300));
    // "davonlaufen" (beta.5, L-47): a speech model that goes on and on – 30 s of sound in parts.
    if (/davonlaufen/i.test(text)) {
      const part = Buffer.alloc(rate * 2);
      for (let i = 0; i < 30 && !reply.raw.destroyed; i++) {
        reply.raw.write(part);
        await new Promise((r) => setTimeout(r, 30));
      }
      reply.raw.end();
      time.end = Date.now();
      return;
    }
    const half = Math.floor(samples / 2) * 2;
    reply.raw.write(pcm.subarray(0, half));
    await new Promise((r) => setTimeout(r, pause));
    reply.raw.end(pcm.subarray(half));
    time.end = Date.now();
  });
}
