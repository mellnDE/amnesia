import { speechProfile, type SpeechEndpoint } from './speech.js';

/**
 * What a speech server offers (beta.3): its models, voices and languages, asked from the server where it says so,
 * else from known lists. The admin picks from them instead of typing.
 */
export interface SpeechOffer {
  models: string[];
  voices: string[];
  /** Language codes ("de"). */
  languages: string[];
  /** Where the lists come from: the server, known lists, or both. */
  source: 'server' | 'known' | 'mixed';
  /** What could not be asked (the lists may still be filled from known lists). */
  problems: string[];
}

/** Voices of OpenAI's speech models (gpt-4o-mini-tts, tts-1; OpenAI docs, 2026-10). */
export const OPENAI_VOICES = ['alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer', 'verse', 'marin', 'cedar'];
/** Voices of Gemini's speech models (Gemini API docs, 2026-10). */
export const GEMINI_VOICES = [
  'Zephyr', 'Puck', 'Charon', 'Kore', 'Fenrir', 'Leda', 'Orus', 'Aoede', 'Callirrhoe', 'Autonoe', 'Enceladus', 'Iapetus', 'Umbriel', 'Algieba', 'Despina',
  'Erinome', 'Algenib', 'Rasalgethi', 'Laomedeia', 'Achernar', 'Alnilam', 'Schedar', 'Gacrux', 'Pulcherrima', 'Achird', 'Zubenelgenubi', 'Vindemiatrix', 'Sadachbia', 'Sadaltager', 'Sulafat',
];
/** Speakers of Qwen3-TTS-12Hz CustomVoice (model card). */
export const QWEN_VOICES = ['vivian', 'serena', 'uncle_fu', 'dylan', 'eric', 'ryan', 'aiden', 'ono_anna', 'sohee'];
/** Languages of Qwen3-TTS (its names → codes). */
const QWEN_LANGUAGE_CODES: Record<string, string> = { chinese: 'zh', english: 'en', german: 'de', french: 'fr', spanish: 'es', italian: 'it', portuguese: 'pt', russian: 'ru', japanese: 'ja', korean: 'ko' };

/** Known voices of a speech model ([] = unknown). */
export function knownVoices(model: string): string[] {
  if (/gemini/i.test(model)) return GEMINI_VOICES;
  if (/qwen3-tts/i.test(model)) return QWEN_VOICES;
  if (/gpt-4o.*tts|tts-1|openai\/.*tts/i.test(model)) return OPENAI_VOICES;
  return [];
}

/** Language names or codes as codes ("German" → "de"); unknown names are dropped. */
export function languageCodes(list: unknown[]): string[] {
  const out = new Set<string>();
  for (const l of list) {
    const s = String(typeof l === 'object' && l ? ((l as any).code ?? (l as any).id ?? (l as any).name ?? '') : l).trim();
    if (/^[a-z]{2}$/i.test(s)) out.add(s.toLowerCase());
    else if (QWEN_LANGUAGE_CODES[s.toLowerCase()]) out.add(QWEN_LANGUAGE_CODES[s.toLowerCase()]);
  }
  return [...out];
}

/** Names out of a list of strings or objects ({id}, {voice_id}, {name}). */
function names(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const out = list.map((v) => (typeof v === 'string' ? v : typeof v === 'object' && v ? ((v as any).voice_id ?? (v as any).id ?? (v as any).name ?? '') : '')).map((v) => String(v).trim());
  return [...new Set(out.filter(Boolean))];
}

/** Asks a speech server what it offers; `model` is the one set (for its voices and the known lists). */
export async function discoverSpeech(ep: SpeechEndpoint, part: 'tts' | 'stt', model: string, fetchImpl: typeof fetch = fetch): Promise<SpeechOffer> {
  const profile = ep.profile ?? speechProfile(ep.baseUrl, model);
  const problems: string[] = [];
  const get = async (path: string): Promise<any | null> => {
    try {
      const res = await fetchImpl(`${ep.baseUrl}${path}`, { headers: ep.headers, signal: AbortSignal.timeout(8000) });
      if (!res.ok) {
        // 404: the server has no such list (normal for most); other codes are worth saying.
        if (res.status !== 404 && res.status !== 405) problems.push(`${path}: ${res.status}`);
        return null;
      }
      return await res.json();
    } catch (e) {
      problems.push(`${path}: ${(e as Error).message}`);
      return null;
    }
  };
  // Models: OpenRouter filters by output, speaches by task; others list all, filtered here by name.
  const query = profile === 'openrouter' ? `?output_modalities=${part === 'tts' ? 'speech' : 'transcription'}` : profile === 'generic' ? `?task=${part === 'tts' ? 'text-to-speech' : 'automatic-speech-recognition'}` : '';
  let models = names((await get(`/models${query}`))?.data);
  if (profile === 'openai' || profile === 'openrouter') models = models.filter((m) => (part === 'tts' ? /tts|speech/i : /whisper|transcri|stt/i).test(m));
  let voices: string[] = [];
  let languages: string[] = [];
  let fromServer = models.length > 0;
  if (part === 'tts') {
    // vLLM-Omni and docker/qwen-tts: /audio/voices; speaches: /audio/speech/voices (objects per model).
    const v = (await get('/audio/voices')) ?? (await get(`/audio/speech/voices${model ? `?model_id=${encodeURIComponent(model)}` : ''}`));
    voices = names(Array.isArray(v) ? v : (v?.voices ?? v?.data));
    if (voices.length) fromServer = true;
    const l = await get('/audio/languages');
    languages = languageCodes(Array.isArray(l) ? l : (l?.languages ?? []));
    if (languages.length) fromServer = true;
  }
  let fromKnown = false;
  if (part === 'tts' && !voices.length) {
    voices = knownVoices(model);
    fromKnown = voices.length > 0;
  }
  if (part === 'tts' && !languages.length && /qwen3-tts/i.test(model)) {
    languages = Object.values(QWEN_LANGUAGE_CODES);
    fromKnown = true;
  }
  return { models, voices, languages, source: fromServer && fromKnown ? 'mixed' : fromServer ? 'server' : 'known', problems };
}
