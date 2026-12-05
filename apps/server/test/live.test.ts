import http from 'node:http';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { describeProsody, isBackchannel, LIVE_CLIP_SEQ, LIVE_IN_RATE, LIVE_OUT_RATE, soundsUnfinished, speakableText, splitToneTag, VOICE_MODELS, type LiveProsody, type LiveServerMessage } from '@vault/shared';
import { heardText, SentenceChunker, ToneFilter } from '../src/services/ai/live/chunker.js';
import { FILLERS, FillerCache } from '../src/services/ai/live/fillers.js';
import { discoverSpeech, GEMINI_VOICES, OPENAI_VOICES } from '../src/services/ai/live/discover.js';
import { cleanTranscript, speechBody, speechProfile, SpeechError, synthesize, wav, wavFormat } from '../src/services/ai/live/speech.js';
import { BUILTIN_SPEAKER, BuiltinVoice, floatToPcm16, pcm16ToFloat, resampleLinear } from '../src/services/ai/live/builtin.js';
import { toneInstructions } from '../src/services/ai/live/engines.js';
import { consentCovers, frameBytes, maxSpeechMs, routeDecision } from '../src/services/ai/live/live-service.js';
import { mendTranscript } from '../src/services/ai/live/stt-fix.js';
import { approvalQuestion, asksForAction, claimsAction, isNo, isYes, LIVE_VOICE_PROMPT, liveToolNote, looksEnglish, multiStep, offersAction, quickChat, wantsAction } from '../src/services/ai/live/voice-prompt.js';
import { warmModel } from '../src/services/ai/providers.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/** 2.18 beta: live voice mode – spoken conversation with any chat model. */

const prosody = (p: Partial<LiveProsody> = {}): LiveProsody => ({ pitchHz: 140, pitchRel: 1, pitchRange: 4, loudRel: 1, rate: 4, rateRel: 1, pauses: 0.1, jitter: 0.01, seconds: 3, learning: false, ...p });

describe('pieces of speech', () => {
  it('cuts the first piece early and later ones at sentence ends, skipping code and abbreviations', () => {
    const c = new SentenceChunker();
    const out = [...c.push('Hm, also das ist eine gute Frage, die ich gern beantworte. Zum Beispiel z. B. hier: '), ...c.push('Der Wert liegt bei 3.5 Grad. Und jetzt '), ...c.push('```js\nconsole.log(1)\n```\nDanach geht es weiter.'), ...c.flush()];
    expect(out[0]).toBe('Hm, also das ist eine gute Frage,');
    expect(out.join(' ')).not.toContain('console');
    expect(out.join(' ')).toContain('3.5 Grad.');
    expect(out.some((p) => p.endsWith('z.'))).toBe(false);
    expect(out.at(-1)).toBe('Danach geht es weiter.');
  });

  it('turns markdown into speech', () => {
    expect(speakableText('## Titel\n- **fett** und [Link](https://x.y) [1]')).toBe('Titel fett und Link');
    const c = new SentenceChunker();
    expect([...c.push('- Erster Punkt der Liste\n- Zweiter Punkt der Liste, der etwas länger ist\n'), ...c.flush()]).toEqual(['Erster Punkt der Liste', 'Zweiter Punkt der Liste, der etwas länger ist']);
  });

  it('knows what was heard of an interrupted answer', () => {
    const pieces = [
      { text: 'Hm, also.', ms: 800 },
      { text: 'Koffein wirkt etwa fünf bis sechs Stunden nach.', ms: 2000 },
      { text: 'Danach schläfst du besser.', ms: 1500 },
    ];
    expect(heardText(pieces, 1, 1000)).toBe('Hm, also. Koffein wirkt etwa fünf');
    expect(heardText(pieces, 0, 0)).toBe('');
    expect(heardText(pieces, 3, 0)).toBe('Hm, also. Koffein wirkt etwa fünf bis sechs Stunden nach. Danach schläfst du besser.');
  });
});

describe('the tone of the voice the model chooses', () => {
  it('holds back <ton> at the start of a stream, also split over deltas, and lets other text through', () => {
    const f = new ToneFilter();
    expect(f.push('  <to')).toBe('');
    expect(f.push('n>fröhlich, ')).toBe('');
    expect(f.push('lebhaft</ton> Hallo')).toBe('Hallo');
    expect(f.tone).toBe('fröhlich, lebhaft');
    expect(f.push(' du.')).toBe(' du.');
    const plain = new ToneFilter();
    expect(plain.push('Hallo')).toBe('Hallo');
    expect(plain.tone).toBeNull();
    const lt = new ToneFilter();
    expect(lt.push('<')).toBe('');
    expect(lt.push('b>fett')).toBe('<b>fett');
    const open = new ToneFilter();
    expect(open.push('<ton>ruhig')).toBe('');
    // An unfinished tone is dropped (L-56).
    expect(open.flush()).toBe('');
    // A later tone (after a tool call or a nudge the model starts anew, L-20): taken out too, also split.
    const later = new ToneFilter();
    expect(later.push('<ton>ruhig</ton> Ich schau nach. ')).toBe('Ich schau nach. ');
    expect(later.push('<to')).toBe('');
    expect(later.push('n>zufrieden</to')).toBe('');
    expect(later.push('n> Erledigt.')).toBe('Erledigt.');
    expect(later.tone).toBe('ruhig');
    expect(later.push(' a <')).toBe(' a ');
    expect(later.push(' b')).toBe('< b');
    expect(later.push(' <ton>halb')).toBe(' ');
    expect(later.flush()).toBe('');
  });

  it('drops hints of the question a model repeats, also split over deltas (beta.5)', () => {
    const f = new ToneFilter();
    const out = ['Okay. <sti', 'mme hinweis="x">leicht ', 'angespannt</stimme> Weiter', ' geht es.'].map((d) => f.push(d)).join('') + f.flush();
    expect(out).toBe('Okay. Weiter geht es.');
    expect(speakableText('Gut. <erkennung>vermutlich falsch</erkennung> Und dann?')).toBe('Gut. Und dann?');
    expect(new ToneFilter().push('a < b und <strong>c</strong>')).toBe('a < b und <strong>c</strong>');
  });

  it('is kept out of the stored and the spoken text', () => {
    expect(splitToneTag('<ton> warm,  ruhig </ton>  Klar, gern.')).toEqual({ text: 'Klar, gern.', tone: 'warm, ruhig' });
    expect(splitToneTag('Ohne Ton.')).toEqual({ text: 'Ohne Ton.', tone: null });
    expect(speakableText('Gut. <ton>leise</ton> Weiter')).toBe('Gut. Weiter');
    expect(speakableText('Gut. <ton>leise und ')).toBe('Gut.');
    expect(speakableText('Gerne. <tool_code>vault_create{name:Einkauf}</tool_code> Fertig.')).toBe('Gerne. Fertig.');
  });

  it('keeps the built-in voice on its neutral speaker, and becomes instructions for Qwen3-TTS', () => {
    // Since 2.18.1 (V-5, R-1) Piper always speaks with the neutral speaker: whisper, surprise and laughter sounded overdone.
    expect(BUILTIN_SPEAKER).toBe('neutral');
    expect(toneInstructions('warm, ruhig.')).toBe('Sprich ruhig und gelassen, leicht warm, natürlich wie im Gespräch.');
    const qwen = speechBody('Hallo', { model: 'Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice', voice: 'vivian', speed: 1, language: 'de', instructions: 'Sprich warm.' });
    expect(qwen).toMatchObject({ voice: 'vivian', language: 'German', stream: true, stream_format: 'audio', response_format: 'pcm', instructions: 'Sprich warm.' });
    expect(qwen.speed).toBeUndefined();
    // Not at normal speed: no raw stream (vLLM-Omni streams only at speed 1).
    expect(speechBody('Hallo', { model: 'qwen3-tts', voice: '', speed: 1.2 })).toMatchObject({ speed: 1.2 });
    expect(speechBody('Hallo', { model: 'qwen3-tts', voice: '', speed: 1.2 }).voice).toBeUndefined();
    // speaches/Piper: as before, no extra fields.
    const plain = speechBody('Hallo', { model: 'speaches-ai/piper-de_DE-thorsten-high', voice: '', speed: 1, language: 'de', instructions: 'x' });
    expect(Object.keys(plain).sort()).toEqual(['input', 'model', 'response_format', 'sample_rate', 'speed', 'voice']);
    expect(speechBody('Hi', { model: 'gpt-4o-mini-tts', voice: 'marin', speed: 1, instructions: 'Sprich warm.' }).instructions).toBe('Sprich warm.');
  });
});

describe('speech servers of providers (beta.3)', () => {
  it('knows the kind of server and sends the fields it takes', () => {
    expect(speechProfile('https://openrouter.ai/api/v1', 'openai/gpt-4o-mini-tts')).toBe('openrouter');
    expect(speechProfile('https://api.openai.com/v1', 'gpt-4o-mini-tts')).toBe('openai');
    expect(speechProfile('http://192.168.1.20:8091/v1', 'Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice')).toBe('qwen');
    expect(speechProfile('http://voice:8000/v1', 'speaches-ai/piper-de_DE-thorsten-high')).toBe('generic');
    expect(speechProfile('nonsense', 'x')).toBe('generic');
    // OpenRouter/OpenAI: no sample_rate (PCM is 24 kHz), a voice is needed (a default for known models), speed only when set.
    const or = speechBody('Hallo', { model: 'openai/gpt-4o-mini-tts', voice: '', speed: 1, instructions: 'Sprich warm.' }, 'openrouter');
    expect(or).toEqual({ model: 'openai/gpt-4o-mini-tts', input: 'Hallo', voice: 'alloy', response_format: 'pcm', instructions: 'Sprich warm.' });
    expect(speechBody('Hallo', { model: 'google/gemini-2.5-flash-preview-tts', voice: '', speed: 1.2 }, 'openrouter')).toMatchObject({ voice: 'Kore', speed: 1.2 });
    expect(speechBody('Hallo', { model: 'gpt-4o-mini-tts', voice: 'marin', speed: 1 }, 'openai')).toMatchObject({ voice: 'marin' });
    expect(() => speechBody('Hallo', { model: 'mistralai/voxtral-mini-tts', voice: '', speed: 1 }, 'openrouter')).toThrow(SpeechError);
  });

  it('asks a server what it offers, else known lists (OpenRouter filters by output)', async () => {
    const asked: string[] = [];
    const fake = (answers: Record<string, unknown>) =>
      (async (url: string) => {
        const path = new URL(url).pathname.replace(/^\/(api\/)?v1/, '') + new URL(url).search;
        asked.push(path);
        const hit = Object.entries(answers).find(([p]) => path.startsWith(p));
        return hit ? new Response(JSON.stringify(hit[1]), { headers: { 'content-type': 'application/json' } }) : new Response('nope', { status: 404 });
      }) as unknown as typeof fetch;
    const or = { baseUrl: 'https://openrouter.ai/api/v1', headers: { Authorization: 'Bearer x' } };
    const offer = await discoverSpeech(or, 'tts', 'google/gemini-2.5-flash-preview-tts', fake({ '/models?output_modalities=speech': { data: [{ id: 'openai/gpt-4o-mini-tts' }, { id: 'google/gemini-2.5-flash-preview-tts' }, { id: 'openai/gpt-4o' }] } }));
    expect(asked[0]).toBe('/models?output_modalities=speech');
    expect(offer).toMatchObject({ models: ['openai/gpt-4o-mini-tts', 'google/gemini-2.5-flash-preview-tts'], voices: GEMINI_VOICES, source: 'mixed', problems: [] });
    expect((await discoverSpeech(or, 'tts', 'openai/gpt-4o-mini-tts', fake({}))).voices).toEqual(OPENAI_VOICES);
    expect((await discoverSpeech(or, 'stt', '', fake({ '/models?output_modalities=transcription': { data: [{ id: 'openai/whisper-large-v3' }] } }))).models).toEqual(['openai/whisper-large-v3']);
    // Qwen3-TTS (docker/qwen-tts): voices and languages from the server, names as codes.
    const qwen = await discoverSpeech({ baseUrl: 'http://gpu:8091/v1', headers: {} }, 'tts', 'Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice', fake({ '/models': { data: [{ id: 'Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice' }] }, '/audio/voices': { voices: ['vivian', 'ono_anna'] }, '/audio/languages': { languages: ['German', 'english', 'auto'] } }));
    expect(qwen).toMatchObject({ voices: ['vivian', 'ono_anna'], languages: ['de', 'en'], source: 'server' });
    // speaches: voices as objects per model.
    expect((await discoverSpeech({ baseUrl: 'http://voice:8000/v1', headers: {} }, 'tts', 'piper', fake({ '/audio/speech/voices': [{ model_id: 'piper', voice_id: 'thorsten' }] }))).voices).toEqual(['thorsten']);
    // A dead server: empty lists and what failed.
    const dead = await discoverSpeech({ baseUrl: 'http://127.0.0.1:9/v1', headers: {} }, 'tts', 'x');
    expect(dead.models).toEqual([]);
    expect(dead.problems.length).toBeGreaterThan(0);
  });

  it('reads raw PCM of any rate and WAV (also split headers, stereo), refuses MP3', async () => {
    const tone = (rate: number, seconds: number, channels = 1) => {
      const n = Math.round(rate * seconds);
      const out = Buffer.alloc(n * 2 * channels);
      for (let i = 0; i < n; i++) for (let c = 0; c < channels; c++) out.writeInt16LE(Math.round(Math.sin((i / rate) * 2 * Math.PI * 220) * 8000), (i * channels + c) * 2);
      return out;
    };
    const wavOf = (pcm: Buffer, rate: number, channels: number) => {
      const h = wav(pcm, rate);
      h.writeUInt16LE(channels, 22);
      h.writeUInt32LE(rate * 2 * channels, 28);
      h.writeUInt16LE(2 * channels, 32);
      return h;
    };
    let reply: { type: string; parts: Buffer[]; headers?: Record<string, string> } = { type: 'audio/pcm', parts: [] };
    /** A pause after the first piece (ms). */
    let stall = 0;
    let body: any = null;
    const srv = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (d) => (raw += d));
      req.on('end', async () => {
        body = JSON.parse(raw);
        res.writeHead(200, { 'Content-Type': reply.type, ...reply.headers });
        for (const [i, p] of reply.parts.entries()) {
          res.write(p);
          await new Promise((r) => setTimeout(r, i === 0 && stall ? stall : 50));
        }
        res.end();
      });
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    const ep = { baseUrl: `http://127.0.0.1:${(srv.address() as any).port}/v1`, headers: {}, profile: 'openrouter' as const };
    const say = async () => {
      const out: Buffer[] = [];
      for await (const p of synthesize(ep, 'Hallo', { model: 'openai/gpt-4o-mini-tts', voice: 'nova', speed: 1 })) out.push(p);
      return Buffer.concat(out);
    };
    try {
      // 24 kHz PCM (OpenAI, OpenRouter): passed on as it comes, odd bytes across pieces.
      const pcm24 = tone(24000, 0.5);
      reply = { type: 'audio/pcm', parts: [pcm24.subarray(0, 1001), pcm24.subarray(1001)] };
      expect((await say()).equals(pcm24)).toBe(true);
      expect(body).toMatchObject({ voice: 'nova', response_format: 'pcm' });
      expect(body.sample_rate).toBeUndefined();
      // Another rate (header): resampled to 24 kHz.
      reply = { type: 'audio/pcm', parts: [tone(22050, 1)], headers: { 'x-audio-sample-rate': '22050' } };
      expect((await say()).length / 2).toBeCloseTo(24000, -1);
      // WAV, 16 kHz stereo, the header split over pieces.
      const w = wavOf(tone(16000, 1, 2), 16000, 2);
      reply = { type: 'audio/wav', parts: [w.subarray(0, 7), w.subarray(7, 40), w.subarray(40)] };
      const mono = await say();
      expect(mono.length / 2).toBeCloseTo(24000, -1);
      expect(Math.max(...pcm16ToFloat(mono).map(Math.abs))).toBeGreaterThan(0.2);
      expect(wavFormat(w)).toEqual({ rate: 16000, channels: 2, bits: 16, dataAt: 44 });
      expect(wavFormat(w.subarray(0, 30))).toBeNull();
      // Stuck (L-7: a GPU busy with other models): a SpeechError after the idle time, also in the middle; the
      // session falls back to the built-in voice on it. Pieces that keep coming are not cut by a total limit.
      const quiet = async (parts: Buffer[], idleMs: number) => {
        const out: Buffer[] = [];
        for await (const p of synthesize(ep, 'Hallo', { model: 'openai/gpt-4o-mini-tts', voice: 'nova', speed: 1, idleMs })) out.push(p);
        return Buffer.concat(out);
      };
      reply = { type: 'audio/pcm', parts: [pcm24.subarray(0, 4800), ...Array.from({ length: 8 }, () => pcm24.subarray(0, 4800))] };
      expect((await quiet([], 200)).length).toBe(4800 * 9);
      stall = 600;
      reply = { type: 'audio/pcm', parts: [pcm24.subarray(0, 4800), pcm24.subarray(0, 4800)] };
      await expect(quiet([], 200)).rejects.toThrow(/antwortet nicht \(seit 0 s keine Daten\)/);
      stall = 0;
      // MP3: a clear error instead of noise.
      reply = { type: 'audio/mpeg', parts: [Buffer.from('ID3....')] };
      await expect(say()).rejects.toThrow(/audio\/mpeg statt PCM oder WAV/);
      reply = { type: 'application/octet-stream', parts: [Buffer.from([0xff, 0xfb, 0x90, 0x00, 1, 2, 3, 4, 5, 6, 7, 8, 9])] };
      await expect(say()).rejects.toThrow(/MP3/);
    } finally {
      srv.close();
    }
  });
});

describe('warming a model (beta.3, L-4)', () => {
  it('loads an Ollama model with an empty chat and keeps it; other services need nothing', async () => {
    let got: any = null;
    const srv = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (d) => (raw += d));
      req.on('end', () => {
        got = { url: req.url, body: JSON.parse(raw) };
        res.end(JSON.stringify({ model: 'qwen3:4b', done: true, done_reason: 'load' }));
      });
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    try {
      const base = `http://127.0.0.1:${(srv.address() as any).port}`;
      expect(await warmModel({ type: 'ollama', baseUrl: base, apiKey: null, headers: {} }, 'qwen3:4b')).toBe(true);
      expect(got).toEqual({ url: '/api/chat', body: { model: 'qwen3:4b', messages: [], keep_alive: '15m' } });
      got = null;
      expect(await warmModel({ type: 'openai', baseUrl: base, apiKey: null, headers: {} }, 'gpt')).toBe(false);
      expect(got).toBeNull();
    } finally {
      srv.close();
    }
  });
});

describe('live tools in words (beta.4, L-11)', () => {
  it('tells the model what its tools allow, or that it has none, and to use them instead of announcing', () => {
    const note = liveToolNote([
      { source: 'web', name: 'web_search', sourceName: 'Websuche' },
      { source: 'vault', name: 'vault_search', sourceName: 'Notizen' },
      { source: 'vault', name: 'vault_read', sourceName: 'Notizen' },
      { source: 'vault', name: 'note_write', sourceName: 'Notizen' },
      { source: 'mcp:x', name: 'wetter', sourceName: 'Wetterdienst' },
    ]);
    expect(note).toContain('im Internet suchen; die Notizen des Nutzers durchsuchen und lesen; Notizen und Vaults anlegen');
    expect(note).toContain('„Wetterdienst“');
    expect(note).toContain('statt es nur anzukündigen');
    expect(note).toContain('Behaupte nie');
    const none = liveToolNote([]);
    expect(none).toContain('gerade keine');
    expect(none).toContain('unter „Werkzeuge“ einschalten');
  });

  it('knows a request for an action and an answer that claims one', () => {
    for (const q of ['Leg bitte einen neuen Wult namens Garten an.', 'Leg bitte eine Notiz mit meiner Einkaufsliste an.', 'Kannst du das in einem Vault festhalten als neue Notiz?', 'Speicher das in meiner Liste.', 'Such mal nach dem Wetter in Köln.', 'Schau mal im Internet nach.'])
      expect(asksForAction(q), q).toBe(true);
    for (const q of ['Wie geht es dir?', 'Erklär mir Koffein.', 'Schreib mir ein kurzes Gedicht.', 'Was gibt es heute Neues?']) expect(asksForAction(q), q).toBe(false);
    for (const a of ['Gerne. <tool_code>vault_create{name:Einkauf}</tool_code>', 'Ich ersetze die Notiz.\n\n<note_write content="Milch" path="Milch.md">', 'Ja, ich habe einen neuen Vault namens Nachrichten angelegt.', 'Okay, ich erstelle einen neuen Vault namens Nachrichten.', 'Die Notiz ist jetzt gespeichert.', 'Ich habe die Notiz erstellt, aber ich kann sie dir nicht zeigen.', 'Ich werde einen neuen Vault namens Garten anlegen.'])
      expect(claimsAction(a), a).toBe(true);
    // A yes to the model's offer is a request too; a plain yes is not.
    expect(wantsAction('Ja, mach das bitte.', 'Ich lege den Vault Einkauf an. Soll ich das machen?')).toBe(true);
    expect(wantsAction('Ja, mach das bitte.', 'Ein Regenbogen entsteht durch Licht.')).toBe(false);
    expect(wantsAction('Yeah.', 'Ich werde einen neuen Vault namens Garten anlegen.')).toBe(true);
    for (const y of ['Ja.', 'Ja, mach das bitte.', 'Okay', 'Gerne!', 'Klar, leg los.', 'Yeah.', 'Yes.']) expect(isYes(y), y).toBe(true);
    for (const n of ['Nein.', 'Nee, lieber nicht.', 'Stopp!', 'Ja, aber nicht jetzt.', 'Ja, und wie ist das Wetter morgen in Köln und in Bonn?']) expect(isYes(n), n).toBe(false);
    for (const n of ['Nein.', 'Nee, lieber nicht.', 'Stopp!', 'No.']) expect(isNo(n), n).toBe(true);
    expect(isNo('Nein, aber erzähl mir mehr über Köln und die Geschichte der Stadt am Rhein.')).toBe(false);
    // What the voice asks when a tool waits (L-16).
    const base = { id: 'x', source: 'vault', sourceName: 'Notizen', tool: 'note_write', description: '', args: '{}' };
    expect(approvalQuestion({ ...base, note: { vault: 'Einkauf', path: 'Listen/Milch.md', mode: 'create' } })).toBe('Darf ich die Notiz „Milch“ in „Einkauf“ anlegen? Sag einfach ja oder nein.');
    expect(approvalQuestion({ ...base, change: { kind: 'delete', vault: 'Einkauf', items: ['a', 'b'], more: 1 } })).toBe('Darf ich 3 Einträge in „Einkauf“ löschen? Bitte bestätige das auf der Karte.');
    expect(approvalQuestion({ ...base, source: 'mcp:w', sourceName: 'Wetterdienst', tool: 'wetter' })).toBe('Darf ich das Werkzeug „wetter“ von Wetterdienst benutzen? Sag einfach ja oder nein.');
    // English from the recognition in a German conversation (L-15).
    expect(looksEnglish('Yep, get enough.', 'de')).toBe(true);
    expect(looksEnglish('Okay, thank you.', 'de')).toBe(true);
    expect(looksEnglish('Okay, danke dir.', 'de')).toBe(false);
    expect(looksEnglish('Ich sehe es irgendwie noch nicht.', 'de')).toBe(false);
    expect(looksEnglish('Erzähl mir von Köln.', 'de')).toBe(false);
    expect(looksEnglish('Yep, get enough.', 'en')).toBe(false);
    // Asking first is no claim.
    for (const a of ['Ein Regenbogen entsteht durch Licht und Wasser.', 'Das kann ich gerade nicht, die Werkzeuge sind aus.', 'Soll ich dafür eine Notiz anlegen?', 'Ich erstelle einen neuen Vault namens Test. Danach schreibe ich die Notiz hinein. Soll ich das machen?', 'Hast du die Notiz schon angelegt?'])
      expect(claimsAction(a), a).toBe(false);
  });
});

describe('the router\'s rules (beta.5, L-26, L-27)', () => {
  it('tells one step from several, small talk from questions, and an offer', () => {
    for (const q of ['Leg eine Notiz Urlaub an.', 'Such mal nach dem Wetter in Köln.', 'Schreib Milch und Brot auf meine Einkaufsliste.', 'Was steht in meiner Notiz Einkauf?'])
      expect(multiStep(q), q).toBe(false);
    for (const q of ['Recherchier die drei wichtigsten Nachrichten von heute und leg dazu eine gegliederte Notiz an.', 'Vergleich die Preise von drei Elektroautos und schreib mir eine Tabelle.', 'Lies alle Notizen im Vault Projekte und fass mir die offenen Aufgaben zusammen.', 'Such nach Linux-Updates und leg dazu eine Notiz an.'])
      expect(multiStep(q), q).toBe(true);
    for (const q of ['Hallo, wie geht es dir?', 'Danke dir, das war\'s schon.', 'Nee, passt schon.', 'Nein, lieber nicht.', 'Und sonst so, wie geht\'s Frau und Kindern?', 'Okay, danke.', 'Alles klar.'])
      expect(quickChat(q), q).toBe(true);
    for (const q of ['Erklär mir genau, wie ein Kernfusionsreaktor funktioniert.', 'Wie wird das Wetter morgen?', 'Okay, und leg dann eine Notiz Garten an.', 'Was ist die Hauptstadt von Australien?'])
      expect(quickChat(q), q).toBe(false);
    expect(offersAction('Ich kann den Vault anlegen. Soll ich das machen?')).toBe(true);
    expect(offersAction('Der Vault ist angelegt.')).toBe(false);
    // The router's word: "simple" is the fast model, anything else the chosen one ("tool" is never the router's, L-51).
    expect(routeDecision('**SCHWER**')).toBe('hard');
    expect(routeDecision('EINFACH')).toBe('simple');
    expect(routeDecision('DANKE')).toBe('hard');
    expect(routeDecision('WERKZEUG')).toBe('hard');
  });
});

describe('a spoken yes as the OK (beta.5, L-38)', () => {
  it('covers creating what was offered by name, never deleting, overwriting or code', () => {
    const base = { id: 'x', source: 'vault', sourceName: 'Notizen', tool: 'vault_create', description: '', args: '{}' };
    const offer = 'Ich kann den Vault Urlaub anlegen. Soll ich das machen?';
    expect(consentCovers(offer, { ...base, newVault: 'Urlaub' })).toBe(true);
    expect(consentCovers(offer, { ...base, newVault: 'Arbeit' })).toBe(false);
    expect(consentCovers('Soll ich die Notiz Ideen im Vault Garten anlegen?', { ...base, tool: 'note_write', note: { vault: 'Garten', path: 'Ideen.md', mode: 'create' } })).toBe(true);
    expect(consentCovers('Soll ich die Notiz Ideen überschreiben?', { ...base, tool: 'note_write', note: { vault: 'Garten', path: 'Ideen.md', mode: 'replace' } })).toBe(false);
    expect(consentCovers('Soll ich den Vault Urlaub löschen?', { ...base, change: { kind: 'delete', vault: 'Urlaub', items: ['a'] } })).toBe(false);
    expect(consentCovers('Soll ich das Skript ausführen?', { ...base, code: 'print(1)' } as never)).toBe(false);
  });
});

describe('mending the transcript (beta.5, L-29)', () => {
  it('turns what the recognition makes of "Vault" back into it, near "namens" or a vault name only', () => {
    const names = ['Linux', 'Garten', 'Urlaub', 'Auto', 'Projekte'];
    const cases: [string, string][] = [
      ['Leg eine Notiz Ideen im Volt Linux an.', 'Leg eine Notiz Ideen im Vault Linux an.'],
      ['Leg einen neuen Vult namens Urlaub an.', 'Leg einen neuen Vault namens Urlaub an.'],
      ['Lies alle Notizen im Wult Projekte.', 'Lies alle Notizen im Vault Projekte.'],
      ['Schreib mir eine Tabelle in den Voltauto.', 'Schreib mir eine Tabelle in den Vault Auto.'],
      ['Leg einen neuen Faulen namens Urlaub an.', 'Leg einen neuen Vault namens Urlaub an.'],
      ['Füg das in dem Wort Linux ein.', 'Füg das in dem Vault Linux ein.'],
      ['Leg eine Notiznamens Ideen im Volt Linux an.', 'Leg eine Notiz namens Ideen im Vault Linux an.'],
      // Real words stay where nothing points to a vault.
      ['Wir gehen im Wald spazieren.', 'Wir gehen im Wald spazieren.'],
      ['Die Batterie hat neun Volt.', 'Die Batterie hat neun Volt.'],
      ['Ein gutes Wort für Garten?', 'Ein gutes Wort für Garten?'],
    ];
    for (const [heard, mended] of cases) expect(mendTranscript(heard, names), heard).toBe(mended);
    expect(mendTranscript('Im Volt Linux.', [])).toBe('Im Volt Linux.');
    // Names are text, not patterns.
    expect(mendTranscript('im Volt a.b', ['a.b'])).toBe('im Vault a.b');
    expect(mendTranscript('im Volt axb', ['a.b'])).toBe('im Volt axb');
  });
});

describe('built-in speech', () => {
  it('converts and resamples audio', () => {
    const f = new Float32Array([0, 0.5, -0.5, 1, -1, 2]);
    const pcm = floatToPcm16(f);
    expect(pcm.readInt16LE(2)).toBe(16384);
    expect(pcm.readInt16LE(8)).toBe(-32768);
    expect(pcm.readInt16LE(10)).toBe(32767);
    expect(pcm16ToFloat(pcm)[1]).toBeCloseTo(0.5, 3);
    const tone = new Float32Array(22050).map((_, i) => Math.sin((i / 22050) * 2 * Math.PI * 200));
    const out = resampleLinear(tone, 22050, LIVE_OUT_RATE);
    expect(out.length).toBe(LIVE_OUT_RATE);
    // No clicks: neighbouring samples stay close.
    let jump = 0;
    for (let i = 1; i < out.length; i++) jump = Math.max(jump, Math.abs(out[i] - out[i - 1]));
    expect(jump).toBeLessThan(0.06);
  });

  it('drops a recognition that was given up while it waited, without holding up the next (2.34, LL-14)', async () => {
    const voice = new BuiltinVoice('/nonexistent', 'bsdtar') as any;
    const decoded: number[] = [];
    let release!: () => void;
    const slow = new Promise<void>((r) => (release = r));
    voice.ready = () => true;
    voice.create = async () => ({
      createStream: () => ({ samples: 0, acceptWaveform(w: { samples: Float32Array }) { this.samples = w.samples.length; } }),
      decodeAsync: async (st: { samples: number }) => {
        decoded.push(st.samples);
        if (decoded.length === 1) await slow;
      },
      getResult: (st: { samples: number }) => ({ text: `n${st.samples}` }),
    });
    const first = voice.transcribe('parakeet-v3', Buffer.alloc(20));
    const controller = new AbortController();
    const guess = voice.transcribe('parakeet-v3', Buffer.alloc(40), LIVE_IN_RATE, controller.signal);
    const next = voice.transcribe('parakeet-v3', Buffer.alloc(60));
    controller.abort();
    release();
    expect(await first).toBe('n10');
    await expect(guess).rejects.toThrow();
    expect(await next).toBe('n30');
    // The guess never reached the model.
    expect(decoded).toEqual([10, 30]);
  });

  it('loads a model checked by SHA-256 and unpacks it (tar.bz2), refuses a wrong checksum', async () => {
    const os = await import('node:os');
    const fs = await import('node:fs');
    const path = await import('node:path');
    const { execFileSync } = await import('node:child_process');
    const crypto = await import('node:crypto');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-'));
    fs.mkdirSync(path.join(tmp, 'src', 'vits-test', 'espeak-ng-data', 'voices', '!v'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'src', 'vits-test', 'test.onnx'), 'onnx');
    fs.writeFileSync(path.join(tmp, 'src', 'vits-test', 'espeak-ng-data', 'voices', '!v', 'Mr serious'), 'x');
    execFileSync('tar', ['cjf', path.join(tmp, 'm.tar.bz2'), '-C', path.join(tmp, 'src'), 'vits-test']);
    const data = fs.readFileSync(path.join(tmp, 'm.tar.bz2'));
    const sha256 = crypto.createHash('sha256').update(data).digest('hex');
    const fetchFake = (async () => new Response(new Uint8Array(data))) as unknown as typeof fetch;
    const voice = new BuiltinVoice(path.join(tmp, 'models'), 'bsdtar');
    const source = { url: 'http://x/m.tar.bz2', sha256, size: data.length, dir: 'vits-test' };
    await expect(voice.download('thorsten', fetchFake, { ...source, sha256: '0'.repeat(64) })).rejects.toThrow('Prüfsumme');
    expect(voice.status().find((m) => m.id === 'thorsten')).toMatchObject({ ready: false, error: 'Prüfsumme stimmt nicht' });
    await expect(voice.download('thorsten', fetchFake, { ...source, size: 10 })).rejects.toThrow('größer');
    await voice.download('thorsten', fetchFake, source);
    expect(voice.ready('thorsten')).toBe(true);
    expect(fs.readFileSync(path.join(tmp, 'models', 'thorsten', 'espeak-ng-data', 'voices', '!v', 'Mr serious'), 'utf8')).toBe('x');
    expect(voice.voices()).toEqual(['Thorsten']);
    expect(voice.voiceModel('')).toBe('thorsten');
    expect(fs.readdirSync(path.join(tmp, 'models')).sort()).toEqual(['thorsten']);
    // Without sherpa-onnx the voice says so instead of crashing.
    const broken = new BuiltinVoice(path.join(tmp, 'models'), 'bsdtar', () => {}, () => {
      throw new Error('Cannot find module');
    });
    await expect(async () => {
      for await (const _ of broken.synthesize('Thorsten', 'Hallo', { speed: 1 })) void _;
    }).rejects.toThrow('Eingebaute Sprache nicht verfügbar');
    voice.remove('thorsten');
    expect(voice.ready('thorsten')).toBe(false);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  // Opt-in with the real models (VOICE_MODELS_DIR = a folder with the unpacked archives of VOICE_MODELS).
  const real = process.env.VOICE_MODELS_DIR;
  it.skipIf(!real)('recognizes German with Parakeet and speaks with Piper (real models)', async () => {
    const os = await import('node:os');
    const fs = await import('node:fs');
    const path = await import('node:path');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-real-'));
    for (const m of VOICE_MODELS) {
      const src = path.join(real!, m.dir);
      if (!fs.existsSync(src)) continue;
      fs.mkdirSync(path.join(tmp, m.id));
      for (const f of fs.readdirSync(src)) fs.symlinkSync(path.join(src, f), path.join(tmp, m.id, f));
      fs.writeFileSync(path.join(tmp, m.id, '.ready'), '');
    }
    const voice = new BuiltinVoice(tmp, 'bsdtar');
    const wavFile = fs.readFileSync(path.resolve(__dirname, '../../../e2e/fixtures/live-frage.wav'));
    const pcm = wavFile.subarray(44);
    let t = Date.now();
    const text = await voice.transcribe('parakeet-v3', pcm, wavFile.readUInt32LE(24));
    console.log(`parakeet: ${Date.now() - t} ms → ${text}`);
    expect(text).toMatch(/Koffein/);
    for (const name of voice.voices()) {
      t = Date.now();
      const parts: Buffer[] = [];
      for await (const p of voice.synthesize(name, 'Hm, gute Frage. Koffein wirkt etwa fünf Stunden.', { speed: 1 })) parts.push(p);
      const seconds = Buffer.concat(parts).length / 2 / LIVE_OUT_RATE;
      console.log(`${name}: ${Date.now() - t} ms → ${seconds.toFixed(2)} s`);
      expect(seconds).toBeGreaterThan(1.5);
      expect(seconds).toBeLessThan(8);
    }
    // Round trip: what the voice says is recognized again.
    const parts: Buffer[] = [];
    for await (const p of voice.synthesize('Thorsten', 'Das ist ein Test des Live-Modus.', { speed: 1 })) parts.push(p);
    expect(await voice.transcribe('parakeet-v3', Buffer.concat(parts), LIVE_OUT_RATE)).toMatch(/Test/);
    fs.rmSync(tmp, { recursive: true, force: true });
  }, 120_000);
});

describe('conversation helpers', () => {
  it('tells backchannels and unfinished turns apart', () => {
    expect(isBackchannel('Mhm.')).toBe(true);
    expect(isBackchannel('Ja, genau')).toBe(true);
    expect(isBackchannel('Ja, aber warum?')).toBe(false);
    expect(soundsUnfinished('Ich wollte fragen, ob')).toBe(true);
    expect(soundsUnfinished('Ich wollte fragen, äh')).toBe(true);
    expect(soundsUnfinished('Wie spät ist es?')).toBe(false);
  });

  it('describes the tone cautiously, relative to the speaker', () => {
    // As usual: nothing for the model (2.18.1, V-4).
    expect(describeProsody(prosody())).toBeNull();
    const excited = describeProsody(prosody({ pitchRel: 1.3, rateRel: 1.4, loudRel: 1.6 }))!;
    expect(excited.label).toBe('lebhaft');
    expect(excited.text).toBe('spricht deutlich schneller, deutlich höher und lauter als sonst');
    expect(describeProsody(prosody({ rateRel: 0.75, loudRel: 0.6, pitchRange: 1.5 }))!.label).toBe('müde');
    expect(describeProsody(prosody({ pauses: 0.5 }))!.label).toBe('zögernd');
    // A slightly lower, flat voice is no news (beta.5, L-34: nearly every turn said "tiefer … müde").
    expect(describeProsody(prosody({ pitchRel: 0.91, pitchRange: 1.5 }))!.text).not.toMatch(/tiefer|müde/);
    expect(describeProsody(prosody({ pitchRel: 0.85, pitchRange: 1.5 }))!.label).not.toBe('müde');
    expect(describeProsody(prosody({ pitchRel: 0.85, loudRel: 0.6, pitchRange: 1.5 }))!.label).toBe('müde');
    // While the baseline is learned: no comparisons.
    expect(describeProsody(prosody({ learning: true, rateRel: 2 }))).toBeNull();
    expect(describeProsody(prosody({ seconds: 0.3 }))).toBeNull();
  });

  it('keeps the spoken fillers, without praise of the question (V-9)', () => {
    expect(FILLERS.backchannel).toContain('Mhm.');
    expect(Object.values(FILLERS).flat().join(' ')).not.toMatch(/gute frage/i);
    const cache = new FillerCache(2);
    cache.set('v', 'a', Buffer.from([1]));
    cache.set('v', 'b', Buffer.from([2]));
    cache.get('v', 'a');
    cache.set('v', 'c', Buffer.from([3]));
    expect(cache.get('v', 'b')).toBeUndefined();
    expect(cache.get('v', 'a')).toEqual(Buffer.from([1]));
  });

  it('drops Whisper hallucinations and checks camera frames', () => {
    expect(cleanTranscript('Untertitel im Auftrag des ZDF, 2021')).toBe('');
    expect(cleanTranscript('Vielen Dank.')).toBe('');
    expect(cleanTranscript(' Wie  spät ist es? ')).toBe('Wie spät ist es?');
    expect(frameBytes('data:image/jpeg;base64,/9j/4AAQ')?.ext).toBe('jpg');
    expect(frameBytes('data:image/svg+xml;base64,PHN2Zz4=')).toBeNull();
    expect(frameBytes(`data:image/png;base64,${Buffer.alloc(700 * 1024).toString('base64')}`)).toBeNull();
    const w = wav(Buffer.alloc(3200));
    expect(w.toString('ascii', 0, 4)).toBe('RIFF');
    expect(w.readUInt32LE(24)).toBe(16000);
    expect(w.length).toBe(3244);
  });
});

/* ---------------- the session over WebSocket ---------------- */

let server: TestServer;
let admin: Client;
let alice: Client;
let bob: Client;
let modelId: string;
let visionId: string;

const voiceNext = (texts: string[], reset = false) => new Client(server.url).post('/_test/voice/next', { texts, reset });
/** Waits until an async check holds (`until` of a connection takes sync checks). */
const poll = async (ok: () => Promise<boolean>, ms = 8000) => {
  for (const end = Date.now() + ms; !(await ok()); await new Promise((r) => setTimeout(r, 50))) if (Date.now() > end) throw new Error('timeout');
};
const transcriptions = async () => (await new Client(server.url).get('/_test/voice/last')).body.transcriptions.length as number;
const lastLlm = async () => (await new Client(server.url).get('/_test/llm/last')).body.last;

/** A live connection: collects JSON messages and audio per seq. */
async function connect(token: string | null, hello: Record<string, unknown> = {}) {
  const ws = new WebSocket(server.url.replace(/^http/, 'ws') + '/live');
  ws.binaryType = 'arraybuffer';
  const msgs: LiveServerMessage[] = [];
  const audio = new Map<number, number>();
  /** Order of what came: segment, audio and segment_end per seq ("seg:3", "a:3", "end:3"). */
  const order: string[] = [];
  let closed: { code: number; reason: string } | null = null;
  const waiters: (() => void)[] = [];
  const poke = () => waiters.splice(0).forEach((w) => w());
  ws.onmessage = (e) => {
    if (typeof e.data === 'string') {
      const m = JSON.parse(e.data);
      msgs.push(m);
      if (m.type === 'segment') order.push(`seg:${m.seq}`);
      else if (m.type === 'segment_end') order.push(`end:${m.seq}`);
    } else {
      const buf = Buffer.from(e.data as ArrayBuffer);
      const seq = buf.readUInt32BE(0);
      audio.set(seq, (audio.get(seq) ?? 0) + buf.length - 4);
      if (seq < LIVE_CLIP_SEQ && order.at(-1) !== `a:${seq}`) order.push(`a:${seq}`);
    }
    poke();
  };
  ws.onclose = (e) => {
    closed = { code: e.code, reason: e.reason };
    poke();
  };
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error('ws error'));
  });
  const send = (m: unknown) => ws.send(JSON.stringify(m));
  const until = async <T>(pick: () => T | undefined | null | false, ms = 8000): Promise<T> => {
    const end = Date.now() + ms;
    for (;;) {
      const v = pick();
      if (v) return v;
      if (Date.now() > end) throw new Error(`timeout; got ${JSON.stringify(msgs.map((m) => m.type))}`);
      await new Promise<void>((r) => {
        waiters.push(r);
        setTimeout(r, 50);
      });
    }
  };
  const find = <K extends LiveServerMessage['type']>(type: K, from = 0) => msgs.slice(from).find((m) => m.type === type) as Extract<LiveServerMessage, { type: K }> | undefined;
  if (token !== null) send({ type: 'hello', token, chatId: null, modelId: null, ...hello });
  /** One utterance: speech_start, `seconds` of quiet audio, turn_end. */
  const say = (seconds = 1, extra: Record<string, unknown> = {}) => {
    send({ type: 'speech_start' });
    const pcm = Buffer.alloc(Math.round(seconds * LIVE_IN_RATE) * 2);
    for (let i = 0; i < pcm.length; i += 3200) ws.send(pcm.subarray(i, i + 3200));
    send({ type: 'turn_end', prosody: null, frames: [], ...extra });
  };
  /** Speech, then the end-of-turn model's `pause` (2.34): `turn_end` (early) follows by `end()`. */
  const speak = (seconds = 1) => {
    send({ type: 'speech_start' });
    const pcm = Buffer.alloc(Math.round(seconds * LIVE_IN_RATE) * 2);
    for (let i = 0; i < pcm.length; i += 3200) ws.send(pcm.subarray(i, i + 3200));
    send({ type: 'pause' });
    return { end: (extra: Record<string, unknown> = {}) => send({ type: 'turn_end', prosody: null, frames: [], early: true, ...extra }) };
  };
  return { ws, msgs, audio, order, send, until, find, say, speak, closed: () => closed };
}

beforeAll(async () => {
  server = await startServer({ ai: { secretKey: null, mockProvider: true, chatgptAuthUrl: 'http://127.0.0.1:9', claudeCodeRegistry: 'http://127.0.0.1:9' } });
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice', { capabilities: ['ai.use'] });
  bob = await createUser(admin, server, 'bob', { capabilities: [] });
  await admin.put('/admin/ai/settings', { enabled: true, followUps: false, memory: false, autoTitle: false, rateLimitPerMinute: 600 });
  const conn = (await admin.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${server.url}/api/v1/_test/llm` })).body.connection;
  const models = (await admin.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
  for (const m of models) await admin.patch(`/admin/ai/models/${m.id}`, { enabled: true, vision: m.modelId === 'mock-vision', ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  modelId = models.find((m) => m.modelId === 'mock-model')!.id;
  visionId = models.find((m) => m.modelId === 'mock-vision')!.id;
});
afterAll(async () => {
  await server?.close();
});

describe('live session', () => {
  it('is off until the admin switches it on and sets up a speech server', async () => {
    expect((await alice.get('/ai/config')).body.live).toBeNull();
    const c = await connect(alice.token!);
    await c.until(() => c.closed());
    expect(c.find('error')?.message).toContain('nicht eingeschaltet');
    // Switched on with the built-in engine but no model loaded: not offered yet, and the session says why.
    await admin.put('/admin/ai/settings', { voice: { enabled: true } });
    expect((await alice.get('/ai/config')).body.live).toBeNull();
    const noModel = await connect(alice.token!);
    await noModel.until(() => noModel.closed());
    expect(noModel.find('error')?.message).toContain('Kein Modell für die Spracherkennung geladen');
    await admin.put('/admin/ai/settings', { voice: { enabled: true, sttEngine: 'server', ttsEngine: 'server', tone: 'neutral', url: `${server.url}/api/v1/_test/voice/v1`, sttModel: 'mock-stt', ttsModel: 'mock-tts', voices: 'thorsten, kerstin' } });
    expect((await admin.get('/admin/ai')).body.settings.voice).toMatchObject({ enabled: true, language: 'de', voices: 'thorsten, kerstin' });
  });

  it('wants a valid sign-in and the right to use Ask AI', async () => {
    const anon = await connect('falsch');
    await anon.until(() => anon.closed());
    expect(anon.find('error')?.message).toBe('Nicht angemeldet');
    const noRight = await connect(bob.token!);
    await noRight.until(() => noRight.closed());
    expect(noRight.find('error')?.message).toContain('Keine Berechtigung');
    // Without a hello the server hangs up; other messages first are refused.
    const rude = await connect(null);
    rude.send({ type: 'speech_start' });
    await rude.until(() => rude.closed());
    expect(rude.find('error')?.message).toBe('Keine Anmeldung');
    // A change sent right behind the hello (before it is through) waits for it instead of ending the conversation
    // (2.25.1: a model picked in the sheet at once was lost).
    const quick = await connect(alice.token!);
    quick.send({ type: 'update', fastTools: false });
    await quick.until(() => quick.msgs.filter((m) => m.type === 'models').length >= 2 || quick.closed());
    expect(quick.closed()).toBeNull();
    expect(quick.msgs.filter((m) => m.type === 'models').at(-1)).toMatchObject({ fastTools: false });
    quick.send({ type: 'bye' });
    await quick.until(() => quick.closed());
  });

  it('runs a spoken turn: transcript, answer in pieces with audio, stored as a chat with the tone', async () => {
    await voiceNext(['Wie spät ist es eigentlich gerade?'], true);
    const c = await connect(alice.token!, { voice: 'kerstin' });
    const ready = await c.until(() => c.find('ready'));
    expect(ready).toMatchObject({ turnModel: false });
    // Fillers and backchannels come as clips the client keeps.
    await c.until(() => c.msgs.filter((m) => m.type === 'clip_end').length >= FILLERS.think.length + FILLERS.tool.length + FILLERS.deep.length + FILLERS.backchannel.length);
    const clip = c.find('clip')!;
    expect(clip.seq).toBeGreaterThanOrEqual(LIVE_CLIP_SEQ);
    expect(c.audio.get(clip.seq)).toBeGreaterThan(0);
    c.say(1.2, { prosody: prosody({ rateRel: 1.4, pitchRel: 1.3, loudRel: 1.6 }) });
    const tr = await c.until(() => c.find('transcript'));
    expect(tr.text).toBe('Wie spät ist es eigentlich gerade?');
    const done = await c.until(() => c.find('answer_done'));
    expect(done.interrupted).toBe(false);
    expect(done.content).toContain('Antwort auf:');
    const segments = c.msgs.filter((m): m is Extract<LiveServerMessage, { type: 'segment' }> => m.type === 'segment');
    expect(segments.length).toBeGreaterThan(0);
    for (const s of segments) expect(c.audio.get(s.seq)).toBeGreaterThan(0);
    expect(c.msgs.filter((m) => m.type === 'state').map((m) => (m as any).state)).toEqual(expect.arrayContaining(['listening', 'transcribing', 'thinking', 'speaking']));
    // The model got the conversation prompt and the tone; the transcription got the language.
    const req = await lastLlm();
    expect(req.messages[0].content).toContain(LIVE_VOICE_PROMPT.slice(0, 60));
    expect(JSON.stringify(req.messages.at(-1))).toContain('<stimme');
    // The length rule once more after the newest question (beta.5, L-39).
    expect(JSON.stringify(req.messages.at(-1))).toContain('[Gesprochenes Gespräch: Antworte in höchstens drei kurzen Sätzen');
    expect((await new Client(server.url).get('/_test/voice/last')).body.transcriptions.at(-1)).toMatchObject({ model: 'mock-stt', language: 'de' });
    expect((await new Client(server.url).get('/_test/voice/last')).body.speech.at(-1)).toMatchObject({ model: 'mock-tts', voice: 'kerstin', response_format: 'pcm', sample_rate: 24000 });
    const chat = (await alice.get(`/ai/chats/${ready.chatId}`)).body.chat;
    const question = chat.messages.find((m: any) => m.role === 'user');
    expect(question.content).toBe('Wie spät ist es eigentlich gerade?');
    expect(question.extra.live.tone).toContain('schneller');
    // What it cost (beta.3, for the details).
    expect(done.meta).toMatchObject({ modelId: expect.any(String), modelName: 'mock-model' });
    expect(done.meta!.tokensOut).toBeGreaterThan(0);
    // The times of the turn (beta.3): sent after the answer and stored with it.
    const timing = (await c.until(() => c.find('timing'))).timing;
    expect(timing.sttMs).toBeGreaterThanOrEqual(0);
    expect(timing.firstTokenMs).toBeGreaterThanOrEqual(timing.sttMs);
    expect(timing.firstAudioMs).toBeGreaterThanOrEqual(timing.firstTokenMs!);
    expect(timing.totalMs).toBeGreaterThanOrEqual(timing.firstAudioMs!);
    const answer = (await alice.get(`/ai/chats/${ready.chatId}`)).body.chat.messages.find((m: any) => m.role === 'assistant');
    expect(answer.extra.live.timing).toEqual(timing);
    c.send({ type: 'bye' });
    await c.until(() => c.closed());
  });

  it('warms the models again when the user speaks after a while (2.34, LL-13)', async () => {
    const { ai, live } = server.services;
    const spy = vi.spyOn(ai, 'warmModel');
    const saved = live.rewarmMs;
    try {
      await voiceNext(['Eins', 'Zwei', 'Drei'], true);
      const c = await connect(alice.token!);
      await c.until(() => c.find('ready'));
      await c.until(() => spy.mock.calls.length >= 1);
      const afterHello = spy.mock.calls.length;
      // Warmed just now: speaking does not warm again.
      c.say(1);
      await c.until(() => c.find('answer_done'));
      expect(spy.mock.calls.length).toBe(afterHello);
      // Longer ago than rewarmMs: the next utterance warms them again.
      live.rewarmMs = -1;
      const n = c.msgs.length;
      c.say(1);
      await c.until(() => c.find('answer_done', n));
      expect(spy.mock.calls.length).toBeGreaterThan(afterHello);
      c.send({ type: 'bye' });
    } finally {
      live.rewarmMs = saved;
      spy.mockRestore();
    }
  });

  it('recognizes and routes in the pause before the turn ends, and drops it when the user speaks on (2.34, LL-5/LL-6)', async () => {
    await admin.put('/admin/ai/settings', { voice: { routerModel: modelId } });
    const reasoner = (await admin.get('/admin/ai')).body.models.find((m: any) => m.modelId === 'mock-reasoner');
    try {
      await voiceNext(['Was ist ein weiche-dauert Komet?', 'Was ist', 'Was ist ein Komet?', 'Wie hoch', 'Wie hoch ist der Brocken?'], true);
      const c = await connect(alice.token!, { modelId: reasoner.id, options: { think: false } });
      await c.until(() => c.find('ready'));
      const before = await transcriptions();
      // The model says "over": recognized and routed before turn_end; a second pause starts nothing.
      const q = c.speak(1);
      c.send({ type: 'pause' });
      // The router takes 1 s: asked in the pause, it has (nearly) decided when the turn ends.
      await new Promise((r) => setTimeout(r, 1200));
      expect(c.find('transcript')).toBeUndefined();
      q.end();
      const done = await c.until(() => c.find('answer_done'), 20_000);
      expect(await transcriptions()).toBe(before + 1);
      expect(c.find('transcript')?.text).toBe('Was ist ein weiche-dauert Komet?');
      expect(c.find('route')?.route).toMatchObject({ decision: 'simple', modelId });
      expect(c.find('route')!.route.fallback).toBeUndefined();
      expect(c.find('route')!.route.ms).toBeLessThan(500);
      expect(done.interrupted).toBe(false);
      // Spoke on after the pause: the guess goes, the whole utterance is recognized at the end.
      const from = c.msgs.length;
      await new Promise((r) => setTimeout(r, 1100));
      c.speak(0.6);
      await poll(async () => (await transcriptions()) >= before + 2);
      c.send({ type: 'resume' });
      c.ws.send(Buffer.alloc(LIVE_IN_RATE));
      c.send({ type: 'turn_end', prosody: null, frames: [] });
      await c.until(() => c.find('answer_done', from), 20_000);
      expect(await transcriptions()).toBe(before + 3);
      expect(c.find('transcript', from)?.text).toBe('Was ist ein Komet?');
      // Speech after the pause too quiet for a resume, but there: early, yet recognized again as a whole.
      const tail = c.msgs.length;
      const quiet = c.speak(0.6);
      await poll(async () => (await transcriptions()) >= before + 4);
      const words = Buffer.alloc(LIVE_IN_RATE);
      for (let i = 0; i < words.length; i += 2) words.writeInt16LE(Math.round(Math.sin(i / 10) * 3000), i);
      c.ws.send(words);
      quiet.end();
      await c.until(() => c.find('answer_done', tail), 20_000);
      expect(await transcriptions()).toBe(before + 5);
      expect(c.find('transcript', tail)?.text).toBe('Wie hoch ist der Brocken?');
      c.send({ type: 'bye' });
    } finally {
      await admin.put('/admin/ai/settings', { voice: { routerModel: '' } });
    }
  });

  it('keeps only what was heard when interrupted, and tells the model next time', async () => {
    await voiceNext(['Erzähl mir langsam eine lange Geschichte', 'Und was dann?'], true);
    const c = await connect(alice.token!);
    await c.until(() => c.find('ready'));
    c.say(1);
    const first = await c.until(() => c.msgs.find((m) => m.type === 'segment' && c.audio.get(m.seq)) as Extract<LiveServerMessage, { type: 'segment' }> | undefined);
    c.send({ type: 'interrupt', playedSeq: first.seq, playedMs: 10_000 });
    const done = await c.until(() => c.find('answer_done'));
    expect(done.interrupted).toBe(true);
    expect(done.content).toBe(`${first.text} …`);
    const answer = (await alice.get(`/ai/chats/${c.find('ready')!.chatId}`)).body.chat.messages.find((m: any) => m.id === done.messageId);
    expect(answer.extra.live.interrupted).toBe(true);
    expect(answer.extra.live.unspoken).toContain('weiter');
    const n = c.msgs.length;
    c.say(1);
    await c.until(() => c.find('answer_done', n));
    const req = await lastLlm();
    expect(JSON.stringify(req.messages)).toContain('Hier hat dich der Nutzer unterbrochen');
    // Only the newest question carries the length reminder.
    expect(req.messages.filter((m: any) => String(m.content).includes('[Gesprochenes Gespräch:'))).toHaveLength(1);
    c.send({ type: 'bye' });
  });

  it('sends camera frames to a model that sees, or has a vision helper describe them', async () => {
    const jpeg = `data:image/jpeg;base64,${(await sharp({ create: { width: 32, height: 24, channels: 3, background: '#a0522d' } }).jpeg().toBuffer()).toString('base64')}`;
    await voiceNext(['Was siehst du hier?'], true);
    const seeing = await connect(alice.token!, { modelId: visionId });
    await seeing.until(() => seeing.find('ready'));
    seeing.say(1, { frames: [jpeg] });
    await seeing.until(() => seeing.find('answer_done'));
    const chat = (await alice.get(`/ai/chats/${seeing.find('ready')!.chatId}`)).body.chat;
    const q = chat.messages.find((m: any) => m.role === 'user');
    expect(q.attachments).toHaveLength(1);
    expect(q.extra.live.camera).toBe(true);
    seeing.send({ type: 'bye' });

    // A model that cannot see: without a helper the user hears why; with one, the description goes along.
    await voiceNext(['Was ist das?', 'Und das?'], true);
    const blind = await connect(alice.token!, { modelId });
    await blind.until(() => blind.find('ready'));
    blind.say(1, { frames: [jpeg] });
    await blind.until(() => blind.find('answer_done'));
    expect(blind.msgs.some((m) => m.type === 'error' && m.message.includes('Bild-Helfer'))).toBe(true);
    await admin.put('/admin/ai/settings', { voice: { visionModel: visionId } });
    const n = blind.msgs.length;
    blind.say(1, { frames: [jpeg] });
    await blind.until(() => blind.find('answer_done', n));
    expect(blind.msgs.slice(n).some((m) => m.type === 'tool' && m.phase === 'look')).toBe(true);
    const req = await lastLlm();
    expect(JSON.stringify(req.messages.at(-1))).toContain('<kamerabild');
    blind.send({ type: 'bye' });
    await admin.put('/admin/ai/settings', { voice: { visionModel: '' } });
  });

  it('says when nothing was understood, and reports a broken speech server without ending', async () => {
    await voiceNext(['Vielen Dank.', 'fehler', 'Jetzt geht es wieder?'], true);
    const c = await connect(alice.token!);
    await c.until(() => c.find('ready'));
    c.say(1);
    expect((await c.until(() => c.find('transcript'))).text).toBe('');
    c.say(1);
    expect((await c.until(() => c.find('error'))).message).toContain('Spracherkennung: 500');
    expect(c.closed()).toBeNull();
    c.say(1);
    await c.until(() => c.find('answer_done'));
    // Too short: no request at all.
    const before = (await new Client(server.url).get('/_test/voice/last')).body.transcriptions.length;
    c.say(0.1);
    await new Promise((r) => setTimeout(r, 300));
    expect((await new Client(server.url).get('/_test/voice/last')).body.transcriptions.length).toBe(before);
    c.send({ type: 'bye' });
  });

  it('listens again when the question cannot be sent (L-2: it stayed "transcribing")', async () => {
    await voiceNext(['Hallo?'], true);
    const c = await connect(alice.token!, { modelId: visionId });
    await c.until(() => c.find('ready'));
    await admin.patch(`/admin/ai/models/${visionId}`, { enabled: false });
    try {
      const from = c.msgs.length;
      c.say(1);
      expect((await c.until(() => c.find('error', from))).message).toContain('nicht zur Verfügung');
      await c.until(() => c.msgs.slice(from).some((m) => m.type === 'state' && m.state === 'listening'));
      expect(c.closed()).toBeNull();
    } finally {
      await admin.patch(`/admin/ai/models/${visionId}`, { enabled: true });
    }
    c.send({ type: 'bye' });
  });

  it('takes the session cookie only from the own site (no cross-site WebSocket with the cookie)', async () => {
    const open = (origin: string) =>
      new Promise<string>((resolve) => {
        const host = new URL(server.url).host;
        const ws = new (WebSocket as any)(server.url.replace(/^http/, 'ws') + '/live', { headers: { cookie: `vault_session=${alice.token}`, origin } });
        ws.onopen = () => ws.send(JSON.stringify({ type: 'hello', token: 'cookie', chatId: null, modelId: null }));
        ws.onmessage = (e: MessageEvent) => {
          const m = JSON.parse(String(e.data));
          if (m.type === 'ready' || m.type === 'error') {
            ws.close();
            resolve(m.type === 'ready' ? 'ready' : m.message);
          }
        };
        void host;
      });
    expect(await open(server.url)).toBe('ready');
    expect(await open('https://evil.example')).toBe('Nicht angemeldet');
  });

  it('allows one session per user', async () => {
    const a = await connect(alice.token!);
    await a.until(() => a.find('ready'));
    const b = await connect(alice.token!);
    await b.until(() => b.find('ready'));
    await a.until(() => a.closed());
    expect(a.find('error')?.message).toContain('an anderer Stelle');
    expect(b.closed()).toBeNull();
    b.send({ type: 'bye' });
  });

  it('continues an existing chat (the history goes to the model)', async () => {
    await voiceNext(['Erste Frage im Chat', 'Zweite Frage im Chat'], true);
    const c = await connect(alice.token!);
    const ready = await c.until(() => c.find('ready'));
    c.say(1);
    await c.until(() => c.find('answer_done'));
    c.send({ type: 'bye' });
    await c.until(() => c.closed());
    const again = await connect(alice.token!, { chatId: ready.chatId });
    expect((await again.until(() => again.find('ready'))).chatId).toBe(ready.chatId);
    again.say(1);
    await again.until(() => again.find('answer_done'));
    expect(JSON.stringify((await lastLlm()).messages)).toContain('Erste Frage im Chat');
    again.send({ type: 'bye' });
    // Someone else's chat: refused.
    const other = await createUser(admin, server, 'carol', { capabilities: ['ai.use'] });
    const foreign = await connect(other.token!, { chatId: ready.chatId });
    await foreign.until(() => foreign.closed());
    expect(foreign.find('error')?.message).toContain('nicht gefunden');
  });

  it('uses the switches of the input: web search, tools (said it had no internet before)', async () => {
    await admin.put('/admin/ai/settings', { webSearch: { enabled: true, url: `${server.url}/api/v1/_test/searxng`, fetchPages: false, mode: 'tool' } });
    await voiceNext(['Was gibt es heute Neues? werkzeug denk', 'Und sonst?'], true);
    const c = await connect(alice.token!, { options: { webSearch: true, tools: { code: false } } });
    const ready = await c.until(() => c.find('ready'));
    c.say(1);
    await c.until(() => c.find('answer_done'));
    const req = await lastLlm();
    expect(req.tools?.map((t: any) => t.function?.name)).toContain('web_search');
    // The prompt says in words what the tools allow (beta.4, L-11).
    expect(req.messages[0].content).toContain('Mit Werkzeugen kannst du in diesem Gespräch: im Internet suchen');
    // Announced but called nothing (L-11): nudged once within the same answer, the tool runs, nothing is flagged.
    await voiceNext(['Bitte nur-ankündigen und eine Notiz anlegen.', 'Und sonst?'], true);
    const n = c.msgs.length;
    c.say(1);
    const acted = await c.until(() => c.find('answer_done', n));
    expect(acted.content).toMatch(/^Okay, ich erstelle die Notiz jetzt\.\s+Erledigt\.$/);
    expect(acted.unbacked).toBeUndefined();
    expect(c.msgs.slice(n).some((m) => m.type === 'tool' && m.phase === 'search')).toBe(true);
    const nudge = (await lastLlm()).messages.filter((m: any) => m.role === 'user').map((m: any) => String(m.content));
    expect(nudge.at(-1)).toContain('[Hinweis des Systems');
    // The details get the search with its queries, the sources and the cost (beta.3).
    expect(c.msgs.find((m) => m.type === 'tool' && m.phase === 'search')).toMatchObject({ queries: expect.any(Array) });
    expect(c.find('sources')?.sources.length).toBeGreaterThan(0);
    expect(c.find('reasoning')?.text).toBeTruthy();
    expect(JSON.stringify(req.messages)).not.toContain('„Werkzeuge“ → „Websuche“');
    // Stored with the question: the input opens with the same switches after the live mode.
    const question = (await alice.get(`/ai/chats/${ready.chatId}`)).body.chat.messages.find((m: any) => m.role === 'user');
    expect(question.extra.options).toMatchObject({ webSearch: true, tools: { code: false } });
    c.send({ type: 'bye' });
    await c.until(() => c.closed());
    // Without the switch the model hears where to turn it on.
    const off = await connect(alice.token!);
    await off.until(() => off.find('ready'));
    off.say(1);
    await off.until(() => off.find('answer_done'));
    const req2 = await lastLlm();
    expect(req2.tools?.map((t: any) => t.function?.name) ?? []).not.toContain('web_search');
    expect(JSON.stringify(req2.messages)).toContain('„Werkzeuge“ → „Websuche“');
    off.send({ type: 'bye' });
    await off.until(() => off.closed());
    await admin.put('/admin/ai/settings', { webSearch: { enabled: false, url: '', mode: 'tool' } });
  });

  it('answers fast: no thinking unless the admin wants it, short answers (beta.3)', async () => {
    const reasoner = (await admin.get('/admin/ai')).body.models.find((m: any) => m.modelId === 'mock-reasoner');
    await admin.patch(`/admin/ai/models/${reasoner.id}`, { thinking: true });
    const turn = async () => {
      await voiceNext(['Erklär mir das bitte.'], true);
      const c = await connect(alice.token!, { modelId: reasoner.id, options: { think: true, effort: 'high' } });
      await c.until(() => c.find('ready'));
      c.say(1);
      await c.until(() => c.find('answer_done'));
      c.send({ type: 'bye' });
      await c.until(() => c.closed());
      return lastLlm();
    };
    // Default "off": the switch of the input is overruled, the answer is capped.
    expect((await admin.get('/admin/ai')).body.settings.voice).toMatchObject({ thinking: 'off', maxAnswerTokens: 600 });
    const quick = await turn();
    expect(quick.reasoning_effort).toBeUndefined();
    // A model that can think gets room on top (some think anyway; with 600 alone qwen3-vl answered nothing, L-6).
    expect(quick.max_tokens).toBe(600 + 4096);
    // "chat": as the input says (thinking on: no cap, the thoughts need room).
    await admin.put('/admin/ai/settings', { voice: { thinking: 'chat' } });
    const deep = await turn();
    expect(deep.reasoning_effort).toBe('high');
    expect(deep.max_tokens).not.toBe(600 + 4096);
    await admin.put('/admin/ai/settings', { voice: { thinking: 'off' } });
    // A model without thinking: the cap alone.
    await voiceNext(['Kurz bitte.'], true);
    const c = await connect(alice.token!, { modelId });
    await c.until(() => c.find('ready'));
    c.say(1);
    await c.until(() => c.find('answer_done'));
    expect((await lastLlm()).max_tokens).toBe(600);
    // Only thoughts until the limit, no word (L-6; the mock: "stumm abgeschnitten"): said instead of silence.
    await voiceNext(['stumm abgeschnitten'], false);
    const from = c.msgs.length;
    c.say(1);
    expect((await c.until(() => c.find('error', from))).message).toBe('Das Modell hat keine Antwort gegeben.');
    c.send({ type: 'bye' });
  });

  it('lets a fast router answer simple questions and hand hard ones to the chosen model (beta.3)', async () => {
    const reasoner = (await admin.get('/admin/ai')).body.models.find((m: any) => m.modelId === 'mock-reasoner');
    await admin.put('/admin/ai/settings', { voice: { routerModel: modelId, thinking: 'auto' } });
    try {
      await voiceNext(['Hallo, wie geht es dir?', 'Erklär mir bitte Koffein.', 'Such drei Rezepte und leg eine Notiz an.', 'weiche-träge bitte', 'Wie heißt die Hauptstadt von Peru?', 'weiche-träge eins', 'weiche-träge zwei', 'Was ist ein Komet?', 'Wie hoch ist der Brocken?', 'Was ist ein Fjord?', 'Wie alt wird eine Schildkröte?'], true);
      const c = await connect(alice.token!, { modelId: reasoner.id, options: { think: false } });
      const ready = await c.until(() => c.find('ready'));
      const ask = async () => {
        const from = c.msgs.length;
        c.say(1);
        const done = await c.until(() => c.find('answer_done', from), 12_000);
        return { route: c.find('route', from), done, timing: (await c.until(() => c.find('timing', from))).timing, from };
      };
      // Simple: the fast model answers, without thinking. The words come before the decision.
      const simple = await ask();
      const order = c.msgs.slice(simple.from).map((m) => m.type);
      expect(order.indexOf('transcript')).toBeLessThan(order.indexOf('route'));
      expect(simple.route).toMatchObject({ route: { decision: 'simple', modelId }, modelName: 'mock-model' });
      expect(simple.timing.routeMs).toBeGreaterThanOrEqual(0);
      expect((await lastLlm()).model).toBe('mock-model');
      // Hard: the chosen model, thinking on "auto".
      const hard = await ask();
      expect(hard.route).toMatchObject({ route: { decision: 'hard', modelId: reasoner.id }, modelName: 'mock-reasoner' });
      expect((await lastLlm()).model).toBe('mock-reasoner');
      // A job of several steps: the chosen model with its tools, decided without the router (it only says EINFACH or
      // SCHWER since 2.18.1, L-51).
      expect((await ask()).route?.route.decision).toBe('tool');
      // Too slow (2 s): the chosen model answers, quietly; a good decision in between resets the count.
      const slow = await ask();
      expect(slow.route?.route).toMatchObject({ decision: 'hard', modelId: reasoner.id, fallback: true });
      expect(c.msgs.slice(slow.from).some((m) => m.type === 'notice')).toBe(false);
      expect((await ask()).route?.route.decision).toBe('simple');
      // Twice too slow in a row (L-8: both models do not fit on the GPU): said, then the router rests for three
      // questions and is asked again (it stayed off for the conversation before, L-26).
      await ask();
      const late = await ask();
      expect(c.msgs.slice(late.from).find((m) => m.type === 'notice')).toMatchObject({ message: expect.stringContaining('Das schnelle Modell ist zu langsam') });
      expect((await ask()).route).toBeUndefined();
      expect((await ask()).route).toBeUndefined();
      expect((await ask()).route).toBeUndefined();
      expect((await ask()).route?.route).toMatchObject({ decision: 'simple', modelId });
      // Stored: who answered and why; the thinking switch per question.
      const chat = (await alice.get(`/ai/chats/${ready.chatId}`)).body.chat;
      const answers = chat.messages.filter((m: any) => m.role === 'assistant');
      expect(answers[0]).toMatchObject({ modelId, extra: { live: { route: { decision: 'simple', modelId } } } });
      expect(answers[1]).toMatchObject({ modelId: reasoner.id, extra: { live: { route: { decision: 'hard' } } } });
      const questions = chat.messages.filter((m: any) => m.role === 'user');
      expect(questions.map((q: any) => q.extra.options?.think)).toEqual([false, true, false, false, false, false, false, false, false, false, false]);
      c.send({ type: 'bye' });
      await c.until(() => c.closed());
      // Broken: said once, then no router for the rest of the conversation.
      await voiceNext(['weiche-kaputt bitte', 'Und dann?'], true);
      const b = await connect(alice.token!, { modelId: reasoner.id });
      await b.until(() => b.find('ready'));
      b.say(1);
      await b.until(() => b.find('answer_done'));
      expect(b.find('route')?.route.fallback).toBe(true);
      expect(b.find('notice')).toMatchObject({ message: expect.stringContaining('Das schnelle Modell antwortet nicht') });
      const from = b.msgs.length;
      b.say(1);
      await b.until(() => b.find('answer_done', from));
      expect(b.find('route', from)).toBeUndefined();
      b.send({ type: 'bye' });
    } finally {
      await admin.put('/admin/ai/settings', { voice: { routerModel: '', thinking: 'off' } });
    }
  });

  it('hands requests for an action to a model with tools, tells it its tools, and points out claimed actions (L-11, L-14, L-27)', async () => {
    const reasoner = (await admin.get('/admin/ai')).body.models.find((m: any) => m.modelId === 'mock-reasoner');
    // A voice that follows a tone (R-1: only then the model is asked for <ton>).
    await admin.put('/admin/ai/settings', { voice: { routerModel: modelId, tone: 'calm', ttsModel: 'mock-qwen3-tts' } });
    // Alice has library files from earlier tests: without this the file tools (2.24) would be on.
    await alice.patch('/auth/me/settings', { ai: { toolsFiles: false } });
    try {
      await voiceNext(['Leg bitte eine Notiz mit meiner Einkaufsliste an.', 'Ich habe die Notiz angelegt.'], true);
      const c = await connect(alice.token!, { modelId: reasoner.id });
      const ready = await c.until(() => c.find('ready'));
      c.say(1);
      await c.until(() => c.find('answer_done'));
      // One step: no need to ask the router; the fast model does it with its tools (beta.5), the prompt names them.
      expect(c.find('route')?.route).toMatchObject({ decision: 'simple', modelId, ms: 0 });
      const prompt = (await lastLlm()).messages[0].content as string;
      expect(prompt).toContain('Werkzeuge im Gespräch:');
      // Something to do: no tone rule (a model that starts with <ton> writes its call as text).
      expect(prompt).not.toContain('Beginne jede Antwort mit einem Block <ton>');
      // No tools are on here: the model is told so (and how to turn them on).
      expect(prompt).toContain('Werkzeuge hast du in diesem Gespräch gerade keine');
      expect(prompt).toContain('Behaupte nie');
      // The answer says it did something, without any tool: pointed out (and stored), the text stays.
      const from = c.msgs.length;
      c.say(1);
      const done = await c.until(() => c.find('answer_done', from));
      expect(done.content).toContain('Ich habe die Notiz angelegt');
      expect(done.unbacked).toBe(true);
      expect((await lastLlm()).messages[0].content).toContain('Beginne jede Antwort mit einem Block <ton>');
      const chat = (await alice.get(`/ai/chats/${ready.chatId}`)).body.chat;
      expect(chat.messages.find((m: any) => m.id === done.messageId).extra.live.unbacked).toBe(true);
      expect(c.find('answer_done')?.unbacked).toBeUndefined();
      c.send({ type: 'bye' });
      await c.until(() => c.closed());
      // Several steps go to the chosen model; so does a single one when the fast model should not use tools.
      await voiceNext(['Recherchier die drei wichtigsten Nachrichten und leg eine gegliederte Notiz an.', 'Leg eine Notiz Urlaub an.', 'Soll ich das so machen?', 'Ja, gerne.', 'Und sonst so, wie geht es dir?'], true);
      const e = await connect(alice.token!, { modelId: reasoner.id });
      await e.until(() => e.find('ready'));
      const ask = async () => {
        const from = e.msgs.length;
        e.say(1);
        await e.until(() => e.find('answer_done', from));
        return e.find('route', from)?.route;
      };
      expect(await ask()).toMatchObject({ decision: 'tool', modelId: reasoner.id });
      e.send({ type: 'update', fastTools: false });
      expect(await ask()).toMatchObject({ decision: 'tool', modelId: reasoner.id });
      e.send({ type: 'update', fastTools: true });
      // A yes to an offer goes to the model that made it (here the fast one: "Antwort auf: Soll ich …"); small talk
      // after it stays with the fast one (it stayed with the big one before, L-26).
      expect(await ask()).toMatchObject({ decision: 'simple', modelId });
      expect(await ask()).toMatchObject({ decision: 'simple', modelId, ms: 0 });
      expect(await ask()).toMatchObject({ decision: 'simple', modelId, ms: 0 });
      expect(e.msgs.filter((m) => m.type === 'models').at(-1)).toMatchObject({ fastTools: true });
      e.send({ type: 'bye' });
      await e.until(() => e.closed());
      // The router is the chosen model: said once instead of silently off.
      const d = await connect(alice.token!, { modelId });
      await d.until(() => d.find('ready'));
      expect(d.find('notice')).toMatchObject({ message: expect.stringContaining('Das schnelle Modell ist dasselbe wie das ausführliche') });
      d.send({ type: 'bye' });
    } finally {
      await admin.put('/admin/ai/settings', { voice: { routerModel: '', tone: 'neutral', ttsModel: 'mock-tts' } });
      await alice.patch('/auth/me/settings', { ai: { toolsFiles: true } });
    }
  });

  it('leaves a fast model over a subscription off and says why, once (2.34, LL-8)', async () => {
    const { ai } = server.services;
    const db = (ai as any).db;
    const connId = db.get('SELECT connection_id FROM ai_models WHERE id = ?', modelId).connection_id as string;
    expect(ai.isPlanModel(modelId)).toBe(false);
    // The mock connection posing as the Claude plan (the models of both live on it).
    db.run("UPDATE ai_connections SET type = 'claude-code' WHERE id = ?", connId);
    expect(ai.isPlanModel(modelId)).toBe(true);
    db.run("UPDATE ai_connections SET type = 'openai' WHERE id = ?", connId);
    const spy = vi.spyOn(ai, 'isPlanModel').mockImplementation((id) => id === modelId);
    await admin.put('/admin/ai/settings', { voice: { routerModel: modelId } });
    try {
      const c = await connect(alice.token!, { modelId: visionId });
      await c.until(() => c.find('notice'));
      expect(c.find('models')).toMatchObject({ main: { id: visionId }, router: null });
      expect(c.find('notice')!.message).toContain('über ein Abo');
      // A switch in the sheet sends the models again, not the notice.
      c.send({ type: 'update', fastTools: false });
      await c.until(() => c.msgs.filter((m) => m.type === 'models').length >= 2);
      expect(c.msgs.filter((m) => m.type === 'notice')).toHaveLength(1);
      c.send({ type: 'bye' });
    } finally {
      spy.mockRestore();
      await admin.put('/admin/ai/settings', { voice: { routerModel: '' } });
    }
  });

  it('asks aloud when a tool waits for the OK, and a spoken yes or no decides (L-16)', async () => {
    await admin.put('/admin/ai/settings', { tools: { vaultEnabled: true, vaultWriteEnabled: true } });
    try {
      await voiceNext(['ruf vault_create {"name":"Einkauf"}', 'Ja, mach das.', 'ruf vault_create {"name":"Zweiter"}', 'Nein, lieber nicht.', 'ruf vault_create {"name":"Dritter"}', 'Erzähl mir lieber was über Köln.'], true);
      const c = await connect(admin.token!);
      await c.until(() => c.find('ready'));
      c.say(1);
      const asked = await c.until(() => c.msgs.find((m) => m.type === 'approval' && m.approval) as Extract<LiveServerMessage, { type: 'approval' }> | undefined, 15_000);
      expect(asked.approval?.tool).toBe('vault_create');
      // Said aloud after what came before.
      const question = await c.until(() => c.msgs.find((m) => m.type === 'segment' && m.text.startsWith('Darf ich')) as Extract<LiveServerMessage, { type: 'segment' }> | undefined);
      expect(question.text).toBe('Darf ich den Vault „Einkauf“ anlegen? Sag einfach ja oder nein.');
      // Talking into the question (once its audio is there) does not end the answer; the yes decides.
      await c.until(() => c.audio.get(question.seq));
      c.send({ type: 'interrupt', playedSeq: question.seq, playedMs: 100 });
      const from = c.msgs.length;
      // A pause while the tool waits for the OK: nothing is recognized ahead (2.34), the yes is heard as always.
      const heard = transcriptions();
      const yes = c.speak(1);
      await new Promise((r) => setTimeout(r, 300));
      expect(await transcriptions()).toBe(await heard);
      yes.end();
      const done = await c.until(() => c.find('answer_done', from), 15_000);
      expect(c.find('transcript', from)?.text).toBe('Ja, mach das.');
      expect(done.interrupted).toBe(false);
      expect(done.content).toContain('Werkzeug-Antwort');
      expect(((await admin.get('/vaults')).body.vaults as { name: string }[]).some((v) => v.name === 'Einkauf')).toBe(true);
      // A no: the tool does not run.
      const next = c.msgs.length;
      c.say(1);
      await c.until(() => c.msgs.slice(next).find((m) => m.type === 'approval' && m.approval), 15_000);
      const no = c.msgs.length;
      c.say(1);
      await c.until(() => c.find('answer_done', no), 15_000);
      expect(c.find('transcript', no)?.text).toBe('Nein, lieber nicht.');
      expect(((await admin.get('/vaults')).body.vaults as { name: string }[]).some((v) => v.name === 'Zweiter')).toBe(false);
      // Something else: the waiting answer is cut; the spoken question is not part of its stored text (L-33).
      const third = c.msgs.length;
      c.say(1);
      const waiting = await c.until(() => c.msgs.slice(third).find((m) => m.type === 'approval' && m.approval) as Extract<LiveServerMessage, { type: 'approval' }> | undefined, 15_000);
      const asked3 = await c.until(() => c.msgs.slice(third).find((m) => m.type === 'segment' && m.text.startsWith('Darf ich')) as Extract<LiveServerMessage, { type: 'segment' }> | undefined);
      // Heard to the end of the question, then talked into it.
      c.send({ type: 'interrupt', playedSeq: asked3.seq, playedMs: 60_000 });
      const other = c.msgs.length;
      c.say(1);
      const cut = await c.until(() => c.find('answer_done', other), 15_000);
      expect(cut.messageId).toBe(waiting.messageId);
      expect(cut.interrupted).toBe(true);
      expect(cut.content).not.toContain('Sag einfach ja oder nein');
      c.send({ type: 'bye' });
    } finally {
      await admin.put('/admin/ai/settings', { tools: { vaultEnabled: false, vaultWriteEnabled: false } });
    }
  });

  it('takes a spoken yes to the offer of the model as the OK for creating just that, nothing else (beta.5, L-38)', async () => {
    await admin.put('/admin/ai/settings', { tools: { vaultEnabled: true, vaultWriteEnabled: true } });
    try {
      await voiceNext(['Soll ich den Vault Plan anlegen?', 'Ja, ruf vault_create {"name":"Plan"}', 'Soll ich den Vault Reise anlegen?', 'Ja, ruf vault_create {"name":"Bahn"}'], true);
      const c = await connect(admin.token!);
      await c.until(() => c.find('ready'));
      const turn = async () => {
        const from = c.msgs.length;
        c.say(1);
        return c.until(() => c.msgs.slice(from).find((m) => m.type === 'answer_done' || (m.type === 'approval' && m.approval)), 15_000);
      };
      await turn();
      // The yes covers creating the vault it offered: no second question.
      expect((await turn()).type).toBe('answer_done');
      expect(((await admin.get('/vaults')).body.vaults as { name: string }[]).some((v) => v.name === 'Plan')).toBe(true);
      // Something other than what was offered: asked as always.
      await turn();
      const other = await turn();
      expect(other).toMatchObject({ type: 'approval', approval: { newVault: 'Bahn' } });
      c.send({ type: 'bye' });
    } finally {
      await admin.put('/admin/ai/settings', { tools: { vaultEnabled: false, vaultWriteEnabled: false } });
    }
  });

  it('does not take a yes said before the offer could be heard as its OK (review A′, L-31 with L-38)', async () => {
    const { live } = server.services;
    const saved = live.mergeMs;
    live.mergeMs = 100;
    await admin.put('/admin/ai/settings', { tools: { vaultEnabled: true, vaultWriteEnabled: true } });
    try {
      await voiceNext(['Bitte schweigsam: Soll ich den Vault Garten anlegen?', 'Ja, ruf vault_create {"name":"Garten"}'], true);
      const c = await connect(admin.token!);
      await c.until(() => c.find('ready'));
      c.say(1);
      await c.until(() => c.msgs.find((m) => m.type === 'state' && m.state === 'thinking'));
      await new Promise((r) => setTimeout(r, 500));
      // Said while the offer is still being worked out (nothing of it heard): asked afterwards, with the usual card.
      const from = c.msgs.length;
      c.say(1);
      expect((await c.until(() => c.find('notice', from))).message).toContain('Kommt gleich dran');
      const card = await c.until(() => c.msgs.slice(from).find((m) => m.type === 'approval' && m.approval) as Extract<LiveServerMessage, { type: 'approval' }> | undefined, 15_000);
      expect(card.approval).toMatchObject({ newVault: 'Garten' });
      expect(((await admin.get('/vaults')).body.vaults as { name: string }[]).some((v) => v.name === 'Garten')).toBe(false);
      c.send({ type: 'bye' });
    } finally {
      live.mergeMs = saved;
      await admin.put('/admin/ai/settings', { tools: { vaultEnabled: false, vaultWriteEnabled: false } });
    }
  });

  it('takes a spoken OK only when it is clear, the user\'s own and said after the question began; changes need the card (2.18.1, R-13–R-15, R-21)', async () => {
    await admin.put('/admin/ai/settings', { tools: { vaultEnabled: true, vaultWriteEnabled: true } });
    await admin.post('/vaults', { name: 'Kartei' });
    const { ai } = server.services;
    const decide = ai.decideTool;
    const vaultNames = async () => ((await admin.get('/vaults')).body.vaults as { name: string }[]).map((v) => v.name);
    try {
      await voiceNext(
        [
          'ruf vault_create {"name":"Ja gerne"}',
          'Ja, gerne.',
          'Nein.',
          'ruf vault_create {"name":"Garage"}',
          'Ja.',
          'Ja.',
          'Ja.',
          'Bitte?',
          'Ja, bitte.',
          'ruf vault_rename {"vault":"Kartei","name":"Kiste"}',
          'Ja.',
          'Nein.',
          'ruf vault_create {"name":"Spät"}',
          'Ja.',
        ],
        true,
      );
      const c = await connect(admin.token!);
      await c.until(() => c.find('ready'));
      /** A question that waits for the OK, once its audio is there. */
      const ask = async () => {
        const from = c.msgs.length;
        c.say(1);
        await c.until(() => c.msgs.slice(from).find((m) => m.type === 'approval' && m.approval), 15_000);
        const q = await c.until(() => c.msgs.slice(from).find((m) => m.type === 'segment' && m.text.startsWith('Darf ich')) as Extract<LiveServerMessage, { type: 'segment' }> | undefined);
        await c.until(() => c.audio.get(q.seq));
        return q;
      };
      const soft = async (seq: number, ms: number, seconds = 0.6) => {
        const from = c.msgs.length;
        c.say(seconds, { soft: { seq, ms } });
        await c.until(() => c.find('resume', from));
        return from;
      };
      // R-13: the AI's own question through the microphone ("… Vault „Ja gerne“ …") is no OK.
      let q = await ask();
      let from = await soft(q.seq, 5000);
      expect(c.find('cut', from)).toBeUndefined();
      expect(await vaultNames()).not.toContain('Ja gerne');
      from = c.msgs.length;
      c.say(1);
      await c.until(() => c.find('answer_done', from), 15_000);
      expect(await vaultNames()).not.toContain('Ja gerne');
      // R-14: a yes said into the sentence before the question, or one that began before it played, is no OK.
      q = await ask();
      await soft(q.seq - 1, 9999);
      await soft(q.seq, 100, 1);
      expect(await vaultNames()).not.toContain('Garage');
      // Talked into it (the voice was cut) before the question could be heard: it is asked again.
      c.send({ type: 'interrupt', playedSeq: q.seq - 1, playedMs: 500 });
      from = c.msgs.length;
      c.say(1);
      const again = await c.until(() => c.msgs.slice(from).find((m) => m.type === 'segment' && m.text.startsWith('Darf ich')) as Extract<LiveServerMessage, { type: 'segment' }> | undefined);
      expect(again.text).toBe('Darf ich den Vault „Garage“ anlegen? Sag einfach ja oder nein.');
      await c.until(() => c.audio.get(again.seq));
      // "Bitte?" is no OK either (R-15).
      await soft(again.seq, 3000);
      expect(await vaultNames()).not.toContain('Garage');
      // A clear yes after the question began: the OK.
      from = c.msgs.length;
      c.say(0.6, { soft: { seq: again.seq, ms: 4000 } });
      await c.until(() => c.find('answer_done', from), 15_000);
      expect(await vaultNames()).toContain('Garage');
      // R-15: renaming (like deleting, moving, overwriting, code) needs the card; a spoken no still works.
      q = await ask();
      expect(q.text).toBe('Darf ich den Vault „Kartei“ in „Kiste“ umbenennen? Bitte bestätige das auf der Karte.');
      from = await soft(q.seq, 6000);
      expect((await c.until(() => c.find('notice', from))).message).toContain('auf der Karte');
      expect(await vaultNames()).toContain('Kartei');
      from = c.msgs.length;
      c.say(0.6, { soft: { seq: q.seq, ms: 8000 } });
      await c.until(() => c.find('answer_done', from), 15_000);
      expect(await vaultNames()).toEqual(expect.arrayContaining(['Kartei']));
      expect(await vaultNames()).not.toContain('Kiste');
      // R-21: the OK fails (expired): said, and the conversation does not stay "transcribing".
      q = await ask();
      ai.decideTool = () => {
        throw new Error('Die Freigabe ist abgelaufen');
      };
      from = await soft(q.seq, 4000);
      expect((await c.until(() => c.find('notice', from))).message).toContain('Die Freigabe ging nicht mehr');
      const states = () => c.msgs.slice(from).filter((m) => m.type === 'state').map((m) => (m as Extract<LiveServerMessage, { type: 'state' }>).state);
      await c.until(() => states().length >= 2);
      expect(states().at(-1)).not.toBe('transcribing');
      ai.decideTool = decide;
      c.send({ type: 'bye' });
      await c.until(() => c.closed());
      expect(await vaultNames()).not.toContain('Spät');
    } finally {
      ai.decideTool = decide;
      await admin.put('/admin/ai/settings', { tools: { vaultEnabled: false, vaultWriteEnabled: false } });
    }
  });

  it('takes the "ja" of its own "Sag einfach ja oder nein" for an echo, and an echo never ends the waiting tool (review M1′, R-13)', async () => {
    await admin.put('/admin/ai/settings', { tools: { vaultEnabled: true, vaultWriteEnabled: true } });
    const vaultNames = async () => ((await admin.get('/vaults')).body.vaults as { name: string }[]).map((v) => v.name);
    try {
      await voiceNext(['ruf vault_create {"name":"Echo"}', 'Ja.', 'Ja.', 'Ja.', 'ruf vault_create {"name":"Nachher"}', 'Nein.'], true);
      const c = await connect(admin.token!);
      await c.until(() => c.find('ready'));
      c.say(1);
      const waiting = await c.until(() => c.msgs.find((m) => m.type === 'approval' && m.approval) as Extract<LiveServerMessage, { type: 'approval' }> | undefined, 15_000);
      const q = await c.until(() => c.msgs.find((m) => m.type === 'segment' && m.text.startsWith('Darf ich')) as Extract<LiveServerMessage, { type: 'segment' }> | undefined);
      expect(q.text.endsWith('Sag einfach ja oder nein.')).toBe(true);
      await c.until(() => c.msgs.find((m) => m.type === 'segment_end' && m.seq === q.seq));
      // The mock voice: 50 ms per character, so the hint begins at this point of the question.
      const length = q.text.length * 50;
      const hintAt = (q.text.length - 'Sag einfach ja oder nein.'.length) * 50;
      // A "Ja" (0.6 s, with 320 ms of audio from before the speech) that began while the hint played: its echo.
      let from = c.msgs.length;
      c.say(0.6, { soft: { seq: q.seq, ms: hintAt + 480 } });
      await c.until(() => c.find('resume', from));
      expect(c.find('transcript', from)).toBeUndefined();
      expect(await vaultNames()).not.toContain('Echo');
      // Not said into the voice (it was cut): the echo neither decides nor ends the waiting answer.
      c.send({ type: 'interrupt', playedSeq: q.seq, playedMs: hintAt });
      from = c.msgs.length;
      c.say(0.6);
      await c.until(() => c.msgs.slice(from).find((m) => m.type === 'state' && m.state === 'listening'));
      expect(c.find('answer_done', from)).toBeUndefined();
      expect(c.find('cut', from)).toBeUndefined();
      expect(await vaultNames()).not.toContain('Echo');
      // Said after the question: the OK, for the same waiting call.
      from = c.msgs.length;
      c.say(0.6, { soft: { seq: q.seq, ms: length + 1500 } });
      const done = await c.until(() => c.find('answer_done', from), 15_000);
      expect(done.messageId).toBe(waiting.messageId);
      expect(await vaultNames()).toContain('Echo');
      // A no counts even then (the safe side).
      from = c.msgs.length;
      c.say(1);
      const q2 = await c.until(() => c.msgs.slice(from).find((m) => m.type === 'segment' && m.text.startsWith('Darf ich')) as Extract<LiveServerMessage, { type: 'segment' }> | undefined, 15_000);
      await c.until(() => c.msgs.find((m) => m.type === 'segment_end' && m.seq === q2.seq));
      from = c.msgs.length;
      c.say(0.6, { soft: { seq: q2.seq, ms: (q2.text.length - 'Sag einfach ja oder nein.'.length) * 50 + 480 } });
      await c.until(() => c.find('answer_done', from), 15_000);
      expect(c.find('transcript', from)?.text).toBe('Nein.');
      expect(await vaultNames()).not.toContain('Nachher');
      c.send({ type: 'bye' });
    } finally {
      await admin.put('/admin/ai/settings', { tools: { vaultEnabled: false, vaultWriteEnabled: false } });
    }
  });

  it('takes a "Ja" begun at the end of the hint and said on after the voice for the OK; an echo never decides (2.18.1)', async () => {
    await admin.put('/admin/ai/settings', { tools: { vaultEnabled: true, vaultWriteEnabled: true } });
    const vaultNames = async () => ((await admin.get('/vaults')).body.vaults as { name: string }[]).map((v) => v.name);
    try {
      await voiceNext(['ruf vault_create {"name":"Spaet"}', 'Ja.', 'Ja.', 'Ja.', 'Ja.', 'ruf vault_create {"name":"Anders"}', 'Wie spät ist es?'], true);
      const c = await connect(admin.token!);
      await c.until(() => c.find('ready'));
      c.say(1);
      const waiting = await c.until(() => c.msgs.find((m) => m.type === 'approval' && m.approval) as Extract<LiveServerMessage, { type: 'approval' }> | undefined, 15_000);
      const q = await c.until(() => c.msgs.find((m) => m.type === 'segment' && m.text.startsWith('Darf ich')) as Extract<LiveServerMessage, { type: 'segment' }> | undefined);
      await c.until(() => c.msgs.find((m) => m.type === 'segment_end' && m.seq === q.seq));
      // The mock voice: 50 ms per character.
      const length = q.text.length * 50;
      /**
       * An utterance into the end of the question, like the looped microphone of the e2e: it began 60 ms before the
       * voice ended, the voice was cut 1.12 s into the speech (1.44 s of audio with the 320 ms from before), and the rest
       * follows; `aloneMs`: voiced ms once the voice and its echo had died away.
       */
      const lateYes = (aloneMs?: number) => {
        c.send({ type: 'speech_start' });
        const pcm = Buffer.alloc(Math.round(2.4 * LIVE_IN_RATE) * 2);
        const cutAt = Math.round(1.44 * LIVE_IN_RATE) * 2;
        for (let i = 0; i < cutAt; i += 3200) c.ws.send(pcm.subarray(i, Math.min(i + 3200, cutAt)));
        c.send({ type: 'interrupt', playedSeq: q.seq, playedMs: length + 1060 });
        for (let i = cutAt; i < pcm.length; i += 3200) c.ws.send(pcm.subarray(i, i + 3200));
        c.send({ type: 'turn_end', prosody: null, frames: [], ...(aloneMs === undefined ? {} : { aloneMs }) });
      };
      // The soft start of it while the hint played: possibly its echo, ignored – the tool goes on waiting.
      let from = c.msgs.length;
      c.say(0.77, { soft: { seq: q.seq, ms: length - 220 } });
      await c.until(() => c.find('resume', from));
      expect(c.find('transcript', from)).toBeUndefined();
      // No sign of speech after the voice (an old client, or the echo only): still possibly the echo – ignored, the
      // waiting answer is neither ended nor asked again.
      from = c.msgs.length;
      lateYes();
      await c.until(() => c.msgs.slice(from).find((m) => m.type === 'state' && m.state === 'listening'));
      lateYes(32);
      await c.until(() => c.msgs.slice(from).filter((m) => m.type === 'state' && m.state === 'listening').length >= 2);
      expect(c.find('answer_done', from)).toBeUndefined();
      expect(c.find('transcript', from)).toBeUndefined();
      expect(c.msgs.slice(from).some((m) => m.type === 'segment' && m.text.startsWith('Darf ich'))).toBe(false);
      expect(await vaultNames()).not.toContain('Spaet');
      // Said on after the voice ended: the user's yes, the OK for the same waiting call.
      from = c.msgs.length;
      lateYes(1500);
      const done = await c.until(() => c.find('answer_done', from), 15_000);
      expect(done.messageId).toBe(waiting.messageId);
      expect(c.find('transcript', from)?.text).toBe('Ja.');
      expect(await vaultNames()).toContain('Spaet');
      // Another question while a tool waits: the waiting answer ends, its tool does not run (as before).
      from = c.msgs.length;
      c.say(1);
      const q2 = await c.until(() => c.msgs.slice(from).find((m) => m.type === 'segment' && m.text.startsWith('Darf ich')) as Extract<LiveServerMessage, { type: 'segment' }> | undefined, 15_000);
      await c.until(() => c.msgs.find((m) => m.type === 'segment_end' && m.seq === q2.seq));
      from = c.msgs.length;
      c.say(1, { aloneMs: 900 });
      await c.until(() => c.find('answer_done', from), 15_000);
      expect(c.find('transcript', from)?.text).toBe('Wie spät ist es?');
      expect(await vaultNames()).not.toContain('Anders');
      c.send({ type: 'bye' });
    } finally {
      await admin.put('/admin/ai/settings', { tools: { vaultEnabled: false, vaultWriteEnabled: false } });
    }
  });

  it('ends a conversation when the login ends or Ask AI is no longer allowed (2.18.1, S-58)', async () => {
    const carol = await createUser(admin, server, 'carol', { capabilities: ['ai.use'] });
    const dave = await createUser(admin, server, 'dave', { capabilities: ['ai.use'] });
    const daveId = (await dave.get('/auth/me')).body.user.id;
    // Signed out: the conversation of that login goes too.
    const c = await connect(carol.token!);
    await c.until(() => c.find('ready'));
    await carol.post('/auth/logout');
    expect((await c.until(() => c.closed())).code).toBe(4401);
    // The right to use Ask AI taken away: ended at once.
    const d = await connect(dave.token!);
    await d.until(() => d.find('ready'));
    await admin.patch(`/admin/users/${daveId}`, { capabilities: [] });
    expect((await d.until(() => d.closed())).code).toBe(4403);
    // Disabled: ended as well (a new login is not possible then).
    await admin.patch(`/admin/users/${daveId}`, { capabilities: ['ai.use'] });
    await dave.login('dave', 'dave-password');
    const e = await connect(dave.token!);
    await e.until(() => e.find('ready'));
    await admin.patch(`/admin/users/${daveId}`, { disabled: true });
    expect((await e.until(() => e.closed())).code).toBe(4401);
  });

  it('no longer bridges a hard question with a sentence of the fast model (2.18.1, L-49)', async () => {
    const reasoner = (await admin.get('/admin/ai')).body.models.find((m: any) => m.modelId === 'mock-reasoner');
    // The old switch is taken and dropped.
    await admin.put('/admin/ai/settings', { voice: { routerModel: modelId, bridge: true } });
    try {
      expect((await admin.get('/admin/ai')).body.settings.voice.bridge).toBeUndefined();
      expect((await alice.get('/ai/config')).body.live.bridge).toBeUndefined();
      await voiceNext(['Erklär mir bitte Koffein zögerlich.'], true);
      const c = await connect(alice.token!, { modelId: reasoner.id });
      await c.until(() => c.find('ready'));
      c.say(1);
      const done = await c.until(() => c.find('answer_done'), 15_000);
      expect(c.find('route')).toMatchObject({ route: { decision: 'hard' } });
      const segments = c.msgs.filter((m) => m.type === 'segment').map((m) => (m as any).text as string);
      expect(segments.some((t) => t.startsWith('Ich schau mal'))).toBe(false);
      expect(done.content).not.toContain('Ich schau mal');
      c.send({ type: 'bye' });
    } finally {
      await admin.put('/admin/ai/settings', { voice: { routerModel: '' } });
    }
  });

  it('tells the model when the recognition gave English in a German conversation (L-15)', async () => {
    await voiceNext(['Yep, get enough.'], true);
    const c = await connect(alice.token!);
    const ready = await c.until(() => c.find('ready'));
    c.say(1);
    await c.until(() => c.find('answer_done'));
    expect(JSON.stringify((await lastLlm()).messages)).toContain('Die Spracherkennung lieferte Englisch');
    const question = (await alice.get(`/ai/chats/${ready.chatId}`)).body.chat.messages.find((m: any) => m.role === 'user');
    expect(question.extra.live.foreign).toBe(true);
    c.send({ type: 'bye' });
  });

  it('does not nudge after a tool ran, and keeps repeated hints of the question out (beta.5)', async () => {
    await admin.put('/admin/ai/settings', { webSearch: { enabled: true, url: `${server.url}/api/v1/_test/searxng`, fetchPages: false, mode: 'tool' } });
    await voiceNext(['Bitte werkzeug-erledigt jetzt.'], true);
    const c = await connect(alice.token!, { options: { webSearch: true, tools: { code: false } } });
    await c.until(() => c.find('ready'));
    c.say(1);
    const done = await c.until(() => c.find('answer_done'), 12_000);
    expect(done.unbacked).toBeUndefined();
    expect(JSON.stringify((await lastLlm()).messages)).not.toContain('[Hinweis des Systems');
    // "<stimme>…</stimme>" the model repeated: not stored, not shown, not spoken.
    expect(done.content).toContain('Ich habe nachgeschaut');
    expect(done.content).not.toContain('stimme');
    expect(c.msgs.filter((m) => m.type === 'answer_delta').map((m: any) => m.text).join('')).not.toContain('stimme');
    expect(c.msgs.filter((m) => m.type === 'segment').map((m: any) => m.text).join(' ')).not.toContain('angespannt');
    c.send({ type: 'bye' });
    await admin.put('/admin/ai/settings', { webSearch: { enabled: false } });
  });

  it('speaks in longer pieces once the speech output proved faster than real time (beta.5, L-28)', async () => {
    const long = 'Erster Satz über den Garten im Herbst. Zweiter Satz über die Rosen am Zaun. Dritter Satz über den Lavendel im Beet. Vierter Satz über den Kompost hinten. Fünfter Satz über das Laub im Hof.';
    await voiceNext([long, long], true);
    const c = await connect(alice.token!);
    await c.until(() => c.find('ready'));
    const pieces = async () => {
      const from = c.msgs.length;
      c.say(1);
      await c.until(() => c.find('answer_done', from));
      return c.msgs.slice(from).filter((m) => m.type === 'segment').length;
    };
    const first = await pieces();
    // The fake speech server is much faster than real time: two or three sentences per request from then on.
    const second = await pieces();
    expect(first).toBeGreaterThanOrEqual(3);
    expect(second).toBeLessThan(first);
    c.send({ type: 'bye' });
  });

  it('keeps a long piece of work going: short notes in the silence, an addition is asked afterwards, a silent model ends (beta.5, L-31, L-41)', async () => {
    const { live } = server.services;
    const saved = { workNoteMs: live.workNoteMs, slowModelMs: live.slowModelMs, deadModelMs: live.deadModelMs, mergeMs: live.mergeMs };
    try {
      // Not the first half of one question (L-36): said later than that.
      live.mergeMs = 100;
      live.workNoteMs = 400;
      live.slowModelMs = 900;
      await voiceNext(['Bitte schweigsam nachdenken.', 'Und noch was dazu.'], true);
      const c = await connect(alice.token!);
      await c.until(() => c.find('ready'));
      c.say(1);
      await c.until(() => c.find('filler'));
      // Said while it works: not the end of the work, but asked once the answer is there.
      const from = c.msgs.length;
      c.say(1, { prosody: prosody({ rateRel: 1.4, pitchRel: 1.3, loudRel: 1.6 }) });
      expect((await c.until(() => c.find('notice', from))).message).toContain('Kommt gleich dran');
      const first = await c.until(() => c.find('answer_done'), 10_000);
      expect(first.interrupted).toBe(false);
      expect(first.content).toContain('schweigsam');
      const second = await c.until(() => c.msgs.filter((m) => m.type === 'answer_done')[1] as Extract<LiveServerMessage, { type: 'answer_done' }> | undefined, 10_000);
      expect(second.content).toContain('Und noch was dazu');
      // Asked later with its voice reading (L-55).
      const asked = (await alice.get(`/ai/chats/${c.find('ready')!.chatId}`)).body.chat.messages.find((m: any) => m.role === 'user' && m.content.includes('Und noch was dazu'));
      expect(asked.extra.live.tone).toContain('schneller');
      const firstDone = c.msgs.indexOf(first);
      // One note in the silence, no more (2.18.1, R-4), and "deep" only for a hard question.
      expect(c.msgs.slice(0, firstDone).filter((m) => m.type === 'filler')).toEqual([{ type: 'filler', kind: 'think' }]);
      expect(c.msgs.find((m) => m.type === 'notice' && m.message.includes('ungewöhnlich lange'))).toBeTruthy();
      // "Stopp" while it works still ends it.
      await voiceNext(['Bitte schweigsam überlegen.', 'Stopp.'], false);
      const from2 = c.msgs.length;
      c.say(1);
      await c.until(() => c.find('route', from2) || c.find('state', from2));
      await new Promise((r) => setTimeout(r, 500));
      c.say(1);
      const cut = await c.until(() => c.find('answer_done', from2), 10_000);
      expect(cut.interrupted).toBe(true);
      // A model without any sign of life: said, and the turn ends instead of hanging (L-41).
      live.deadModelMs = 1500;
      await voiceNext(['Bitte schweigsam bleiben.'], false);
      const from3 = c.msgs.length;
      c.say(1);
      const err = await c.until(() => c.msgs.slice(from3).find((m) => m.type === 'error') as Extract<LiveServerMessage, { type: 'error' }> | undefined, 10_000);
      expect(err.message).toContain('Das Modell antwortet nicht');
      expect(err.fatal).toBe(false);
      await c.until(() => c.msgs.slice(from3).some((m) => m.type === 'state' && m.state === 'listening'));
      c.send({ type: 'bye' });
    } finally {
      Object.assign(live, saved);
    }
  });

  it('decides on a short utterance into the voice: an echo or "mhm" plays on, words cut it where it was heard (beta.5, L-32)', async () => {
    await voiceNext(['Erzähl mir was über den Rhein und seine Brücken.', 'Antwort auf den Rhein', 'Mhm.', 'Stopp, was ist mit Köln?'], true);
    const c = await connect(alice.token!);
    await c.until(() => c.find('ready'));
    c.say(1);
    const seg = await c.until(() => c.find('segment'));
    // The AI's own words came back through the microphone: no interruption.
    let from = c.msgs.length;
    c.say(0.6, { soft: { seq: seg.seq, ms: 200 } });
    await c.until(() => c.find('resume', from));
    expect(c.find('cut', from)).toBeUndefined();
    // "Mhm": the same.
    from = c.msgs.length;
    c.say(0.6, { soft: { seq: seg.seq, ms: 300 } });
    await c.until(() => c.find('resume', from));
    const first = await c.until(() => c.msgs.find((m) => m.type === 'answer_done') as Extract<LiveServerMessage, { type: 'answer_done' }> | undefined, 15_000);
    expect(first.interrupted).toBe(false);
    // Words: cut where it was heard, and they are the next question.
    from = c.msgs.length;
    const last = c.msgs.filter((m) => m.type === 'segment').at(-1) as Extract<LiveServerMessage, { type: 'segment' }>;
    c.say(0.6, { soft: { seq: last.seq, ms: 0 } });
    await c.until(() => c.find('cut', from));
    expect(c.find('transcript', from)?.text).toBe('Stopp, was ist mit Köln?');
    const next = await c.until(() => c.msgs.slice(from).find((m) => m.type === 'answer_done' && m.messageId !== first.messageId) as Extract<LiveServerMessage, { type: 'answer_done' }> | undefined, 15_000);
    expect(c.msgs.slice(from).find((m) => m.type === 'answer_done' && m.messageId === first.messageId)).toMatchObject({ interrupted: true });
    expect(next.content).toContain('Köln');
    // The first answer was cut at the piece that was playing.
    const chat = (await alice.get(`/ai/chats/${c.find('ready')!.chatId}`)).body.chat;
    const stored = chat.messages.find((m: any) => m.id === first.messageId);
    expect(stored.extra.live.interrupted).toBe(true);
    c.send({ type: 'bye' });
  });

  it('waits for the rest of an unfinished sentence, and joins a question that went on after a breath (beta.5, L-36)', async () => {
    await voiceNext(['Kannst du im Internet mal äh nach', 'den Nachrichten von heute schauen?', 'Erzähl mir was über Bonn und', 'Bitte schweigsam: Was weißt du über Köln.', 'Und über Bonn?'], true);
    const c = await connect(alice.token!);
    const ready = await c.until(() => c.find('ready'));
    // "… mal äh nach": held; the rest comes within a moment → one question.
    c.say(1);
    await c.until(() => c.find('transcript'));
    c.say(1);
    const merged = await c.until(() => c.find('merged'));
    expect(merged.text).toBe('Kannst du im Internet mal äh nach den Nachrichten von heute schauen?');
    await c.until(() => c.find('answer_done'));
    // "… über Bonn und" and nothing more: asked after the wait anyway.
    let from = c.msgs.length;
    c.say(1);
    const late = await c.until(() => c.find('answer_done', from), 8000);
    expect(late.content).toContain('Erzähl mir was über Bonn und');
    // A full stop, then on again at once while nothing of the answer was heard: one question, the first try is gone.
    from = c.msgs.length;
    c.say(1);
    await c.until(() => c.msgs.slice(from).find((m) => m.type === 'state' && m.state === 'thinking'));
    c.say(1);
    const joined = await c.until(() => c.find('merged', from));
    expect(joined.text).toBe('Bitte schweigsam: Was weißt du über Köln. Und über Bonn?');
    const done = await c.until(() => c.find('answer_done', from), 10_000);
    expect(done.content).toContain('Und über Bonn?');
    const questions = (await alice.get(`/ai/chats/${ready.chatId}`)).body.chat.messages.filter((m: any) => m.role === 'user').map((m: any) => m.content);
    expect(questions).toEqual(['Kannst du im Internet mal äh nach den Nachrichten von heute schauen?', 'Erzähl mir was über Bonn und', 'Bitte schweigsam: Was weißt du über Köln. Und über Bonn?']);
    c.send({ type: 'bye' });
  });

  it('lets the thorough model do what the fast one only announced, as another answer (beta.5, L-44)', async () => {
    const reasoner = (await admin.get('/admin/ai')).body.models.find((m: any) => m.modelId === 'mock-reasoner');
    await admin.put('/admin/ai/settings', { voice: { routerModel: modelId } });
    try {
      await voiceNext(['Leg bitte eine Notiz Einkauf an, nur-klein-ankündigen.'], true);
      const c = await connect(alice.token!, { modelId: reasoner.id });
      const ready = await c.until(() => c.find('ready'));
      c.say(1);
      const first = await c.until(() => c.find('answer_done'));
      expect(first.unbacked).toBe(true);
      expect((await c.until(() => c.find('notice'))).message).toBe('mock-model hat es nur angekündigt – mock-reasoner übernimmt.');
      const second = await c.until(() => c.msgs.find((m) => m.type === 'answer_done' && m.messageId !== first.messageId) as Extract<LiveServerMessage, { type: 'answer_done' }> | undefined, 10_000);
      expect(second.meta?.modelName).toBe('mock-reasoner');
      expect(second.unbacked).toBeUndefined();
      expect(c.msgs.filter((m) => m.type === 'route').at(-1)).toMatchObject({ route: { decision: 'tool', modelId: reasoner.id } });
      // One question, two answers to it; the chat goes on from the thorough one's.
      const chat = (await alice.get(`/ai/chats/${ready.chatId}`)).body.chat;
      expect(chat.messages.filter((m: any) => m.role === 'user')).toHaveLength(1);
      expect(chat.currentLeafId).toBe(second.messageId);
      c.send({ type: 'bye' });
      await c.until(() => c.closed());
      // A question said right after the announcement, while the thorough model takes over, is no second half (L-46).
      await voiceNext(['Leg bitte eine Notiz Garten an, nur-klein-ankündigen.', 'Wie spät ist es?'], true);
      const d = await connect(alice.token!, { modelId: reasoner.id });
      await d.until(() => d.find('ready'));
      d.say(1);
      await d.until(() => d.find('notice'));
      d.say(1);
      expect(await d.until(() => d.msgs.find((m) => m.type === 'merged' || (m.type === 'notice' && m.message.includes('Kommt gleich dran'))))).toMatchObject({ type: 'notice' });
      d.send({ type: 'bye' });
    } finally {
      await admin.put('/admin/ai/settings', { voice: { routerModel: '' } });
    }
  });

  it('says when the speech output is slower than real time, and with which model it shares the GPU (beta.5, L-43)', async () => {
    const q = 'Bitte eine Antwort ohne Punkt mit vielen Worten hier und dort';
    await new Client(server.url).post('/_test/voice/next', { texts: [q, q], reset: true, delay: 4000 });
    try {
      const c = await connect(alice.token!);
      await c.until(() => c.find('ready'));
      for (let i = 0; i < 2; i++) {
        const from = c.msgs.length;
        c.say(1);
        await c.until(() => c.find('answer_done', from), 20_000);
      }
      const notice = await c.until(() => c.msgs.find((m) => m.type === 'notice' && m.message.includes('langsamer als Echtzeit')) as Extract<LiveServerMessage, { type: 'notice' }> | undefined);
      expect(notice.message).toContain('mock-model');
      expect(notice.message).toContain('kleineres Modell');
      c.send({ type: 'bye' });
    } finally {
      await new Client(server.url).post('/_test/voice/next', { delay: 0, reset: true });
    }
  });

  it('cuts speech that runs away, so the speech server is free again (beta.5, L-47)', async () => {
    await voiceNext(['Bitte davonlaufen.'], true);
    const c = await connect(alice.token!);
    await c.until(() => c.find('ready'));
    c.say(1);
    const done = await c.until(() => c.find('answer_done'), 15_000);
    expect(done.interrupted).toBe(false);
    const segs = c.msgs.filter((m) => m.type === 'segment') as Extract<LiveServerMessage, { type: 'segment' }>[];
    for (const sg of segs) expect((c.audio.get(sg.seq) ?? 0) / 48).toBeLessThanOrEqual(maxSpeechMs(sg.text) + 1000);
    c.send({ type: 'bye' });
  });

  it('with a speech output slower than real time, speaks the rest once the model has written it (beta.5, L-43)', async () => {
    const q = 'Bitte eine Antwort ohne Punkt mit vielen Worten hier und dort';
    await new Client(server.url).post('/_test/voice/next', { texts: [q, 'Erzähl langsam. Erster Satz kommt hier. Zweiter Satz kommt dort. Dritter Satz kommt bald.'], reset: true, delay: 4000 });
    try {
      const c = await connect(alice.token!);
      await c.until(() => c.find('ready'));
      c.say(1);
      await c.until(() => c.find('answer_done'), 20_000);
      // Now the speech output was slower than real time; for the next answer it is fast again, the model slow.
      await new Client(server.url).post('/_test/voice/next', { delay: 0 });
      let lastDelta = 0;
      c.ws.addEventListener('message', (e) => {
        if (typeof e.data === 'string' && JSON.parse(e.data).type === 'answer_delta') lastDelta = Date.now();
      });
      const from = c.msgs.length;
      c.say(1);
      await c.until(() => c.find('answer_done', from), 30_000);
      const times = (await new Client(server.url).get('/_test/voice/last')).body.times as { input: string; at: number }[];
      const pieces = times.filter((t) => /Satz/.test(t.input));
      expect(pieces.length).toBeGreaterThanOrEqual(2);
      // The first piece right away, the others only after the last word of the model.
      expect(pieces[0].at).toBeLessThan(lastDelta);
      for (const p of pieces.slice(1)) expect(p.at).toBeGreaterThanOrEqual(lastDelta - 50);
      c.send({ type: 'bye' });
    } finally {
      await new Client(server.url).post('/_test/voice/next', { delay: 0, reset: true });
    }
    // The slow model ("langsam") writes for ~20 s by design: 27 s alone, too close to the 30 s of the config (R3-F03).
  }, 60_000);

  it('takes the open note and a selection along with each spoken question, with the rights of the user (beta.5, L-25)', async () => {
    const garden = (await admin.post('/vaults', { name: 'Garten' })).body.vault.id;
    await admin.post(`/vaults/${garden}/files`, { path: 'Rosen.md', type: 'file', content: '# Rosen\nIm Herbst zurückschneiden und mulchen.' });
    const aliceId = (await alice.get('/auth/me')).body.user.id;
    expect((await admin.put(`/vaults/${garden}/members/${aliceId}`, { role: 'viewer' })).status).toBe(200);
    const others = (await admin.post('/vaults', { name: 'Fremd' })).body.vault.id;
    await admin.post(`/vaults/${others}/files`, { path: 'Geheim.md', type: 'file', content: 'Nicht für Alice.' });
    await voiceNext(['Was soll ich hier tun?', 'Und das hier?', 'Was steht im Volt Garten?', 'Und die andere?'], true);
    const c = await connect(alice.token!);
    const ready = await c.until(() => c.find('ready'));
    c.say(1, { context: { vaultId: garden, path: 'Rosen.md' } });
    await c.until(() => c.find('answer_done'));
    expect((await lastLlm()).messages.at(-1).content).toContain('Im Herbst zurückschneiden');
    // The next question with a selection only: the note itself stays out.
    const from = c.msgs.length;
    c.say(1, { context: { vaultId: garden, path: 'Rosen.md', selection: 'mulchen', note: false } });
    await c.until(() => c.find('answer_done', from));
    const sent = (await lastLlm()).messages.at(-1).content as string;
    expect(sent).toContain('mulchen');
    expect(sent).not.toContain('<notiz');
    const questions = (await alice.get(`/ai/chats/${ready.chatId}`)).body.chat.messages.filter((m: any) => m.role === 'user');
    expect(questions[0].extra.context).toMatchObject({ vaultId: garden, path: 'Rosen.md', title: 'Rosen' });
    expect(questions[1].extra.context).toMatchObject({ selection: 'mulchen' });
    // The recognition heard "Volt" for "Vault" before the name of one of her vaults (beta.5, L-29).
    const from1 = c.msgs.length;
    c.say(1);
    expect((await c.until(() => c.find('transcript', from1))).text).toBe('Was steht im Vault Garten?');
    await c.until(() => c.find('answer_done', from1));
    // Someone else's vault: not read, said so, and the question is answered anyway.
    const from2 = c.msgs.length;
    c.say(1, { context: { vaultId: others, path: 'Geheim.md' } });
    await c.until(() => c.find('answer_done', from2));
    expect(c.msgs.slice(from2).find((m) => m.type === 'notice' && m.message.includes('Die Notiz geht nicht mit'))).toBeTruthy();
    expect(JSON.stringify((await lastLlm()).messages)).not.toContain('Nicht für Alice');
    c.send({ type: 'bye' });
  });

  it('synthesizes the next piece while the one before is sent, in order; clips wait for the answer (L-10, L-18)', async () => {
    await voiceNext(['Die Schnecke kriecht heute über den Weg. Die Schnecke frisst danach ein großes grünes Salatblatt im Beet. Die Schnecke schläft am Ende unter einem Stein am Rand.'], true);
    // No clips kept yet: they are spoken in this conversation, slowly (still busy when the question comes).
    (server.services.live.clips as any).map.clear();
    // 400 ms to the first audio: the model has the next piece ready long before (150 ms wobbled under load).
    await new Client(server.url).post('/_test/voice/next', { delay: 400 });
    const c = await connect(alice.token!);
    await c.until(() => c.find('ready'));
    c.say(1);
    const done = await c.until(() => c.find('answer_done'), 15_000);
    const timing = await c.until(() => c.find('timing'));
    const times = (await new Client(server.url).get('/_test/voice/last')).body.times as { input: string; at: number; end: number }[];
    const pieces = times.filter((t) => t.input.includes('Schnecke'));
    expect(pieces).toHaveLength(3);
    // One ahead: the second piece was asked for before the first was done.
    expect(pieces[1].at).toBeLessThan(pieces[0].end);
    // At most one ahead: the third waits until the first is synthesized.
    expect(pieces[2].at).toBeGreaterThanOrEqual(pieces[0].end);
    // The client gets each piece whole and in order: segment, audio, end – never audio of the next one in between.
    const seqs = c.msgs.filter((m) => m.type === 'segment').map((m) => (m as any).seq as number);
    expect(c.order).toEqual(seqs.flatMap((s) => [`seg:${s}`, `a:${s}`, `end:${s}`]));
    // Clips are spoken while nothing else is (here: before the question and after the answer), never between the
    // pieces of an answer.
    const clips = times.filter((t) => !t.input.includes('Schnecke'));
    expect(clips.length).toBeGreaterThan(0);
    expect(clips.filter((t) => t.at > pieces[0].at && t.at < pieces[2].end)).toEqual([]);
    // The speech output's real-time factor is part of the times.
    expect(timing.timing.ttsFactor).toBeGreaterThan(0);
    expect(done.content).toContain('Salatblatt');
    c.send({ type: 'bye' });
    await new Client(server.url).post('/_test/voice/next', { delay: 0 });
  });

  it('gives clients the live config, and admins the status, a speech test and the turn model', async () => {
    expect((await alice.get('/ai/config')).body.live).toMatchObject({ voices: ['thorsten', 'kerstin'], fillers: true, backchannels: true, prosody: true, turnModel: false });
    expect((await alice.get('/admin/ai/live')).status).toBe(403);
    expect((await admin.get('/admin/ai/live')).body).toMatchObject({ turnModel: false, turnDownloading: false });
    const test = (await admin.post('/admin/ai/live/test')).body;
    expect(test, JSON.stringify(test)).toMatchObject({ ok: true, sentence: 'Hallo, das ist ein Test des Live-Modus.' });
    expect(test.heard).toBeTruthy();
    // Recognition and output are tested apart (beta.3, L-1): each says where it ran; the output comes to listen to.
    expect(test).toMatchObject({ part: 'stt', sttEngine: 'server', sttWhere: expect.stringContaining('mock-stt'), ttsWhere: expect.stringContaining('mock-tts') });
    // What the speech server offers (beta.3): models by task, voices and languages.
    expect((await admin.get('/admin/ai/live/discover?part=tts')).body).toMatchObject({ models: ['mock-tts', 'mock-tts-2'], voices: ['thorsten', 'kerstin', 'eva'], languages: ['de', 'en'], source: 'server' });
    expect((await admin.get('/admin/ai/live/discover?part=stt')).body).toMatchObject({ models: ['mock-stt'], voices: [] });
    expect((await alice.get('/admin/ai/live/discover?part=tts')).status).toBe(403);
    const said = (await admin.post('/admin/ai/live/test', { part: 'tts' })).body;
    expect(said).toMatchObject({ ok: true, part: 'tts', voice: 'thorsten', ttsEngine: 'server', ttsWhere: expect.stringContaining('/_test/voice/v1 · mock-tts') });
    expect(said.heard).toBeUndefined();
    const w = Buffer.from(said.audio.replace(/^data:audio\/wav;base64,/, ''), 'base64');
    expect(w.toString('ascii', 0, 4)).toBe('RIFF');
    expect(w.readUInt32LE(24)).toBe(24000);
    expect(said.seconds).toBeGreaterThan(0);
    // A dead speech server: a clear error with the address.
    const saved = (await admin.get('/admin/ai')).body.settings.voice.url;
    await admin.put('/admin/ai/settings', { voice: { url: 'http://127.0.0.1:9/v1' } });
    const dead = (await admin.post('/admin/ai/live/test', { part: 'tts' })).body;
    expect(dead).toMatchObject({ ok: false, step: 'tts', where: expect.stringContaining('127.0.0.1:9') });
    expect(dead.error).toContain('nicht erreichbar');
    await admin.put('/admin/ai/settings', { voice: { url: saved } });
    expect((await alice.get('/ai/live/turn-model')).status).toBe(404);
    // A file with the wrong checksum is refused.
    const fake = (async () => new Response(new Uint8Array(1000))) as unknown as typeof fetch;
    await expect(server.services.live.downloadTurnModel(fake)).rejects.toThrow('Prüfsumme');
    expect(server.services.live.turnModelReady()).toBe(false);
    expect(server.services.live.status().turnError).toBe('Prüfsumme stimmt nicht');
    // The built-in models and their state.
    const models = (await admin.get('/admin/ai/live')).body.models as { id: string; ready: boolean; size: number }[];
    expect(models.map((m) => m.id)).toEqual(VOICE_MODELS.map((m) => m.id));
    expect(models.every((m) => !m.ready && m.size > 1_000_000)).toBe(true);
    expect((await admin.post('/admin/ai/live/models/unbekannt')).status).toBe(404);
    expect((await alice.post('/admin/ai/live/models/parakeet-v3')).status).toBe(403);
    expect(test).toMatchObject({ sttEngine: 'server', ttsEngine: 'server' });
  });

  it('lets the voice follow the tone the model chose (Qwen3-TTS), calm and without showing it (2.18.1)', async () => {
    await admin.put('/admin/ai/settings', { voice: { ttsModel: 'mock-qwen3-tts', tone: 'calm' } });
    await voiceNext(['Erzähl mir was Schönes ton:warm, freundlich'], true);
    const c = await connect(alice.token!);
    const ready = await c.until(() => c.find('ready'));
    c.say(1);
    const done = await c.until(() => c.find('answer_done'));
    expect(done.content).toBe('Antwort auf: Erzähl mir was Schönes ton:warm, freundlich');
    const deltas = c.msgs.filter((m) => m.type === 'answer_delta').map((m) => (m as any).text).join('');
    expect(deltas).not.toContain('<ton');
    expect((await lastLlm()).messages[0].content).toContain('Beginne jede Antwort mit einem Block <ton>');
    expect((await lastLlm()).messages[0].content).toContain('im Zweifel <ton>ruhig</ton>');
    // The answer's piece (the clips are spoken after the answer since beta.4): calm, lightly coloured.
    const speech = (await new Client(server.url).get('/_test/voice/last')).body.speech.find((r: any) => String(r.input).includes('Antwort auf'));
    expect(speech).toMatchObject({ model: 'mock-qwen3-tts', language: 'German', stream_format: 'audio', instructions: 'Sprich ruhig und gelassen, leicht warm und freundlich, natürlich wie im Gespräch.' });
    const answer = (await alice.get(`/ai/chats/${ready.chatId}`)).body.chat.messages.find((m: any) => m.id === done.messageId);
    expect(answer.extra.live.voiceTone).toBe('warm, freundlich');
    // The history does not replay the tone (V-3).
    await voiceNext(['Noch was'], false);
    const n = c.msgs.length;
    c.say(1);
    await c.until(() => c.find('answer_done', n));
    expect(JSON.stringify((await lastLlm()).messages.slice(1))).not.toContain('<ton>');
    c.send({ type: 'bye' });
    await c.until(() => c.closed());
    const tones = async (asked: string[]) => {
      await voiceNext(asked, true);
      const d = await connect(alice.token!);
      await d.until(() => d.find('ready'));
      for (const _ of asked) {
        const from = d.msgs.length;
        d.say(1);
        await d.until(() => d.find('answer_done', from));
      }
      d.send({ type: 'bye' });
      const speech = (await new Client(server.url).get('/_test/voice/last')).body.speech as { input: string; instructions?: string }[];
      return asked.map((q) => speech.find((r) => r.input.includes(q.split(' ')[0]))?.instructions ?? null);
    };
    const calm = 'Sprich ruhig und natürlich wie im Gespräch.';
    // Clamped onto the calm palette (V-6), back to calm when the model says so (V-1), held by a turn without a tone
    // (a lookup asks for none, V-10).
    expect(await tones(['Eins ton:fröhlich, lebhaft', 'Zwei ton:sachlich', 'Wetter morgen in Köln?', 'Drei ton:ruhig'])).toEqual([calm, 'Sprich ruhig und gelassen, leicht sachlich, natürlich wie im Gespräch.', 'Sprich ruhig und gelassen, leicht sachlich, natürlich wie im Gespräch.', calm]);
    // Neutral: no tone asked for, a calm German instruction all the same (measured: understood best, steadiest).
    await admin.put('/admin/ai/settings', { voice: { tone: 'neutral' } });
    expect(await tones(['Sechs ton:warm'])).toEqual([calm]);
    expect((await lastLlm()).messages[0].content).not.toContain('Beginne jede Antwort mit einem Block <ton>');
    await admin.put('/admin/ai/settings', { voice: { ttsModel: 'mock-tts', tone: 'neutral' } });
  });

  it('falls back to the built-in voice when the speech server fails, and plays a voice to listen to', async () => {
    const preview = await alice.post('/ai/live/preview', { voice: 'kerstin' });
    expect(preview.status).toBe(200);
    expect(preview.headers.get('content-type')).toContain('audio/wav');
    expect((await new Client(server.url).get('/_test/voice/last')).body.speech.filter((r: any) => !Object.values(FILLERS).flat().includes(r.input)).at(-1)).toMatchObject({ voice: 'kerstin' });
    // A built-in voice is ready (played by a fake here), the speech output's own server is down.
    const { live } = server.services;
    const spoken: { voice: string; text: string; tone?: string }[] = [];
    const origVoices = live.builtin.voices.bind(live.builtin);
    const origSynth = live.builtin.synthesize.bind(live.builtin);
    live.builtin.voices = () => ['Thorsten (mit Gefühl)'];
    live.builtin.synthesize = async function* (voice: string, text: string, opts: { speed: number; tone?: string }) {
      spoken.push({ voice, text, tone: opts.tone });
      yield Buffer.alloc(4800);
    } as typeof live.builtin.synthesize;
    try {
      await admin.put('/admin/ai/settings', { voice: { ttsUrl: 'http://127.0.0.1:9/v1', fillers: false, backchannels: false } });
      await voiceNext(['Hörst du mich?'], true);
      const c = await connect(alice.token!);
      await c.until(() => c.find('ready'));
      c.say(1);
      const notice = await c.until(() => c.find('notice'));
      expect(notice.message).toContain('Sprachausgabe nicht erreichbar');
      expect(notice.message).toContain('eingebaute Stimme');
      await c.until(() => c.find('answer_done'));
      expect(c.find('error')).toBeUndefined();
      expect(spoken.length).toBeGreaterThan(0);
      expect(spoken[0].voice).toBe('Thorsten (mit Gefühl)');
      const segments = c.msgs.filter((m): m is Extract<LiveServerMessage, { type: 'segment' }> => m.type === 'segment');
      expect(c.audio.get(segments[0].seq)).toBe(4800);
      c.send({ type: 'bye' });
      // The built-in voice as the engine: users get its voices.
      await admin.put('/admin/ai/settings', { voice: { ttsEngine: 'builtin', ttsUrl: '' } });
      expect((await alice.get('/ai/config')).body.live.voices).toEqual(['Thorsten (mit Gefühl)']);
    } finally {
      live.builtin.voices = origVoices;
      live.builtin.synthesize = origSynth;
      await admin.put('/admin/ai/settings', { voice: { ttsEngine: 'server', ttsUrl: '', fillers: true, backchannels: true } });
    }
  });

  it('speaks a stuck piece with the built-in voice after a short wait, and tries the speech server again later (beta.5, L-37)', async () => {
    const { live } = server.services;
    const spoken: string[] = [];
    const origVoices = live.builtin.voices.bind(live.builtin);
    const origSynth = live.builtin.synthesize.bind(live.builtin);
    live.builtin.voices = () => ['Thorsten'];
    live.builtin.synthesize = async function* (_voice: string, text: string) {
      spoken.push(text);
      yield Buffer.alloc(4800);
    } as typeof live.builtin.synthesize;
    const idle = live.ttsIdleMs;
    const retry = live.ttsRetryMs;
    try {
      await admin.put('/admin/ai/settings', { voice: { fillers: false, backchannels: false } });
      live.ttsIdleMs = 300;
      live.ttsRetryMs = 0;
      // The speech server hangs (a GPU busy loading a model): not 30 s of silence, the built-in voice speaks.
      await new Client(server.url).post('/_test/voice/next', { texts: ['Hörst du mich?', 'Und jetzt?'], reset: true, delay: 2000 });
      const c = await connect(alice.token!);
      await c.until(() => c.find('ready'));
      const t0 = Date.now();
      c.say(1);
      const notice = await c.until(() => c.find('notice'));
      expect(notice.message).toContain('eingebaute Stimme');
      await c.until(() => c.find('answer_done'));
      expect(Date.now() - t0).toBeLessThan(6000);
      expect(spoken.length).toBeGreaterThan(0);
      // The next answer: the speech server is asked again, and it is said once it works.
      await new Client(server.url).post('/_test/voice/next', { delay: 0 });
      const from = c.msgs.length;
      const before = spoken.length;
      c.say(1);
      await c.until(() => c.find('answer_done', from));
      expect(c.msgs.slice(from).find((m) => m.type === 'notice')).toMatchObject({ message: 'Die Sprachausgabe ist wieder da.' });
      expect(spoken.length).toBe(before);
      c.send({ type: 'bye' });
    } finally {
      live.ttsIdleMs = idle;
      live.ttsRetryMs = retry;
      live.builtin.voices = origVoices;
      live.builtin.synthesize = origSynth;
      await new Client(server.url).post('/_test/voice/next', { delay: 0, reset: true });
      await admin.put('/admin/ai/settings', { voice: { fillers: true, backchannels: true } });
    }
  });

  it('keeps clips per speech server: a clip of another (or broken) server is not played, the built-in voice speaks new ones', async () => {
    // Every clip the session sends (also the `deep` ones): counting fewer checks the audio while clips still arrive.
    const allClips = FILLERS.think.length + FILLERS.tool.length + FILLERS.deep.length + FILLERS.backchannel.length;
    // Clips of the working server are spoken (and kept).
    const first = await connect(alice.token!);
    await first.until(() => first.msgs.filter((m) => m.type === 'clip_end').length >= allClips);
    first.send({ type: 'bye' });
    await first.until(() => first.closed());
    const { live } = server.services;
    const spoken: string[] = [];
    const origVoices = live.builtin.voices.bind(live.builtin);
    const origSynth = live.builtin.synthesize.bind(live.builtin);
    live.builtin.voices = () => ['Thorsten'];
    live.builtin.synthesize = async function* (_voice: string, text: string) {
      spoken.push(text);
      yield Buffer.alloc(4800);
    } as typeof live.builtin.synthesize;
    try {
      // Same model and voice on another address that is down: no kept clip, the built-in voice speaks them.
      await admin.put('/admin/ai/settings', { voice: { ttsUrl: 'http://127.0.0.1:9/v1' } });
      const c = await connect(alice.token!, { voice: 'thorsten' });
      await c.until(() => c.find('notice'));
      await c.until(() => c.msgs.filter((m) => m.type === 'clip_end').length >= allClips);
      const clips = c.msgs.filter((m): m is Extract<LiveServerMessage, { type: 'clip' }> => m.type === 'clip');
      expect(clips[0].seq).toBe(LIVE_CLIP_SEQ);
      for (const clip of clips) expect(c.audio.get(clip.seq)).toBe(4800);
      expect(spoken).toEqual(expect.arrayContaining([...FILLERS.think, ...FILLERS.backchannel]));
      c.send({ type: 'bye' });
      await c.until(() => c.closed());
      // A server that hangs and then drops: clips and the first piece wait at the same time; a clip switches first,
      // the piece follows into the built-in voice instead of failing.
      const hanging = http.createServer((req) => setTimeout(() => req.socket.destroy(), 1500));
      await new Promise<void>((r) => hanging.listen(0, '127.0.0.1', () => r()));
      try {
        await admin.put('/admin/ai/settings', { voice: { ttsUrl: `http://127.0.0.1:${(hanging.address() as { port: number }).port}/v1` } });
        await voiceNext(['Hängt der Server?'], true);
        const slow = await connect(alice.token!, { voice: 'thorsten' });
        await slow.until(() => slow.find('ready'));
        slow.say(1);
        await slow.until(() => slow.find('answer_done'), 15_000);
        expect(slow.find('error')).toBeUndefined();
        const segments = slow.msgs.filter((m): m is Extract<LiveServerMessage, { type: 'segment' }> => m.type === 'segment');
        for (const seg of segments) expect(slow.audio.get(seg.seq)).toBe(4800);
        slow.send({ type: 'bye' });
        await slow.until(() => slow.closed());
      } finally {
        hanging.close();
      }
    } finally {
      live.builtin.voices = origVoices;
      live.builtin.synthesize = origSynth;
      await admin.put('/admin/ai/settings', { voice: { ttsUrl: '' } });
    }
  });
});

describe('server shutdown (2.18.1, N-13)', () => {
  it('ends open live connections, also before their hello, so the server stops at once', async () => {
    const own = await startServer({ ai: { secretKey: null, mockProvider: true, chatgptAuthUrl: 'http://127.0.0.1:9', claudeCodeRegistry: 'http://127.0.0.1:9' } });
    const ws = new WebSocket(own.url.replace(/^http/, 'ws') + '/live');
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error('ws error'));
    });
    const closed = new Promise<number>((r) => (ws.onclose = (e) => r(e.code)));
    expect(own.services.live.open.size).toBe(1);
    const started = Date.now();
    await own.close();
    // Before, the server waited for the hello timer (10 s) or the client's close handshake.
    expect(Date.now() - started).toBeLessThan(5000);
    expect([1001, 1006]).toContain(await closed);
    expect(own.services.live.open.size).toBe(0);
  });
});
