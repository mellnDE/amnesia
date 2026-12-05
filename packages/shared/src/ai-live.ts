import { z } from 'zod';
import { AI_EFFORTS } from './ai-effort.js';
import { aiNoteContextSchema } from './ai-context.js';
import type { AiPendingApproval, AiSource, AiToolStep } from './ai.js';

/* Live voice mode (2.18 beta): a spoken conversation with any chat model – speech recognition, the chat model,
 * speech output – with interruptions, fillers, backchannels, the tone of the voice and camera frames. */

/** Characters of the note on changed views that goes with a spoken question (2.20). */
export const LIVE_UI_NOTE_MAX = 600;

/** Sample rate of the microphone audio the client sends (PCM16 mono). */
export const LIVE_IN_RATE = 16_000;
/** Sample rate of the speech the server sends back (PCM16 mono). */
export const LIVE_OUT_RATE = 24_000;
/** Binary frames with a seq from here on are clips (fillers, backchannels), below are pieces of an answer. */
export const LIVE_CLIP_SEQ = 1_000_000;
/** Longest utterance the server takes (seconds of audio). */
export const LIVE_MAX_UTTERANCE_SEC = 60;
/** Camera frames per turn and their largest edge (px). */
export const LIVE_MAX_FRAMES = 3;
export const LIVE_FRAME_EDGE = 768;
export const LIVE_FRAME_MAX_BYTES = 600 * 1024;

/** Smart Turn v3.2 (pipecat-ai, BSD-2-Clause, 23 languages incl. German): the end-of-turn model, loaded on request. */
export const SMART_TURN = {
  file: 'smart-turn-v3.2-cpu.onnx',
  url: 'https://huggingface.co/pipecat-ai/smart-turn-v3/resolve/f766f81d3cfdf7737ac64aad813d91bbfd56bf93/smart-turn-v3.2-cpu.onnx',
  sha256: '2bb026316b14a660486a75b1733cd3fbab8c2fd0314dc9af7be49f8cca967e4f',
  size: 8_679_182,
} as const;

/**
 * Speech models built into the server (2.18.0-beta.2, run with sherpa-onnx on the CPU), loaded on request from the
 * sherpa-onnx releases on GitHub and checked by SHA-256. `dir` is the folder inside the archive.
 */
export interface VoiceModelInfo {
  id: string;
  kind: 'stt' | 'tts';
  /** Name shown in the admin (and for voices: the voice's name offered to users). */
  name: string;
  url: string;
  sha256: string;
  /** Size of the archive (bytes). */
  size: number;
  dir: string;
}
const SHERPA_RELEASES = 'https://github.com/k2-fsa/sherpa-onnx/releases/download';
export const VOICE_MODELS: readonly VoiceModelInfo[] = [
  {
    id: 'parakeet-v3',
    kind: 'stt',
    name: 'Parakeet TDT 0.6B v3',
    url: `${SHERPA_RELEASES}/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2`,
    // Repacked upstream on 2026-11-07 (2.34): the onnx files match the Hugging Face mirror of the same author.
    sha256: '1495e91b59d7fc53ddca91f3431758ec99f8fa253fdb0e1e851be0f72b14b0f9',
    size: 487_211_443,
    dir: 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8',
  },
  {
    id: 'thorsten-emotional',
    kind: 'tts',
    name: 'Thorsten (mit Gefühl)',
    url: `${SHERPA_RELEASES}/tts-models/vits-piper-de_DE-thorsten_emotional-medium.tar.bz2`,
    sha256: '4e55e6c7ba21700b6fb71e9544e1615bb348f74114799d23395826fdb33ee6f7',
    size: 80_215_792,
    dir: 'vits-piper-de_DE-thorsten_emotional-medium',
  },
  {
    id: 'thorsten',
    kind: 'tts',
    name: 'Thorsten',
    url: `${SHERPA_RELEASES}/tts-models/vits-piper-de_DE-thorsten-high.tar.bz2`,
    sha256: 'dd4ed1b0d42c30a1a4862fc2b243e8044d52b8889c9ff3d1e99e92028888bc4a',
    size: 115_591_546,
    dir: 'vits-piper-de_DE-thorsten-high',
  },
];

/** Where speech recognition or speech output runs: built into the server, or an OpenAI-compatible speech server. */
export const voiceEngineSchema = z.enum(['builtin', 'server']);
export type VoiceEngine = z.infer<typeof voiceEngineSchema>;

/** Admin settings of the live mode (`settings['ai'].voice`). */
export const aiVoiceSettingsSchema = z.object({
  enabled: z.boolean(),
  /** Speech recognition: built in (sherpa-onnx, `sttBuiltin`) or the speech server below. */
  sttEngine: voiceEngineSchema,
  /** Built-in recognition model (id from VOICE_MODELS). */
  sttBuiltin: z.string().max(64),
  /** Speech output: built in (Piper voices from VOICE_MODELS) or a speech server (`ttsUrl`/`ttsConnectionId`, else the one of the recognition). */
  ttsEngine: voiceEngineSchema,
  /** OpenAI-compatible connection for speech recognition (its URL and key); '' = `url` below. */
  connectionId: z.string().max(64),
  /** Base URL of an OpenAI-compatible speech server without key, e.g. speaches ("http://voice:8000/v1"). */
  url: z.string().trim().max(500),
  sttModel: z.string().trim().max(200),
  /** Language of the speech recognition ("de"; '' = detected). */
  language: z.string().trim().max(10),
  /** Speech server for the speech output (connection or URL); both '' = the speech server of the recognition. */
  ttsConnectionId: z.string().max(64),
  ttsUrl: z.string().trim().max(500),
  ttsModel: z.string().trim().max(200),
  /** Voices offered to users (comma-separated; the first is the default; '' = the model's only voice). */
  voices: z.string().trim().max(1000),
  /**
   * Tone of the voice (2.18.1, L-48; replaces `ttsStyle` and `toneMode`): `calm` – the model picks a tone from a calm
   * palette (`<ton>`), held for the conversation and free to return to calm; `neutral` – no tone from the model, the
   * voice always speaks calmly.
   */
  tone: z.enum(['calm', 'neutral']),
  /** Speed of the speech output (1 = normal). */
  speed: z.number().min(0.5).max(2),
  /** Model that describes camera frames when the chat model cannot see ('' = none). */
  visionModel: z.string().max(64),
  /** Longest conversation (minutes). */
  maxMinutes: z.number().int().min(1).max(240),
  /** "Hm …" while the model thinks, "Moment, ich schau kurz nach" while a tool runs. */
  fillers: z.boolean(),
  /** A quiet "mhm" in pauses of a long utterance. */
  backchannels: z.boolean(),
  /** The tone of the voice (pitch, loudness, pace) goes to the model as a hint. */
  prosody: z.boolean(),
  /**
   * Thinking in the live mode (beta.3; it costs seconds to minutes before the first word): never, only when the
   * router hands a hard question to the main model, or as the switch of the input says.
   */
  thinking: z.enum(['off', 'auto', 'chat']),
  /** Longest spoken answer without thinking (tokens; the voice prompt asks for a few sentences). */
  maxAnswerTokens: z.number().int().min(100).max(8000),
  /**
   * The router (beta.3): a small fast chat model decides per question whether it answers itself (simple) or the
   * chosen model answers (hard: with thinking when `thinking` is auto; tool: with the tools). '' = off.
   */
  routerModel: z.string().max(64),
  /**
   * The thorough model of spoken conversations (beta.4; '' = the chat's). Order: the choice in the conversation, the
   * user's setting, this, the chat's model, the server's default model.
   */
  mainModel: z.string().max(64),
  /**
   * The fast model does single tool steps itself (beta.5, L-27): look something up, read or create a note. Off: every
   * request for an action goes to the thorough model (as in beta.4).
   */
  fastTools: z.boolean(),
  /** How long a pause ends the user's turn (beta.5, L-36: a breath ended it): short, normal (default), long. */
  endPause: z.enum(['short', 'normal', 'long']),
  /**
   * Context window of the models in a conversation (tokens, beta.4) when neither the model nor the server sets one.
   * Ollama reserves memory for it: 64k took 9.5 GB for ministral 3b next to the speech output on the same GPU. 0 = the
   * Ollama server's default.
   */
  contextLength: z.number().int().min(0).max(1_000_000),
});
export type AiVoiceSettings = z.infer<typeof aiVoiceSettingsSchema>;

/**
 * Stored or sent voice settings of older versions in today's form (2.18.1): `ttsStyle: false` or `toneMode: 'off'`
 * become `tone: 'neutral'`, any other old tone setting `tone: 'calm'`; `ttsStyle`, `toneMode` and the removed `bridge`
 * are dropped. Anything else passes through unchanged (the schema checks it).
 */
export function migrateVoiceSettings(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const { ttsStyle, toneMode, bridge: _bridge, ...rest } = raw as Record<string, unknown>;
  if ((ttsStyle !== undefined || toneMode !== undefined) && rest.tone !== 'calm' && rest.tone !== 'neutral') rest.tone = ttsStyle === false || toneMode === 'off' ? 'neutral' : 'calm';
  return rest;
}

/**
 * Whether a speech model follows style instructions (`instructions`: Qwen3-TTS CustomVoice/VoiceDesign, gpt-4o-mini-tts).
 * Shared (2.18.1, R-8): the server sends the tone only to these, the admin page shows "Ton der Stimme" only for them.
 */
export const speaksWithStyle = (model: string) => /qwen3-tts|gpt-4o.*tts/i.test(model);

/** A change of the voice settings (admin), old field names included (see migrateVoiceSettings). */
export const aiVoiceSettingsPatchSchema = z.preprocess((v) => (v && typeof v === 'object' && !Array.isArray(v) ? migrateVoiceSettings(v) : v), aiVoiceSettingsSchema.partial());

export const AI_VOICE_DEFAULTS: AiVoiceSettings = {
  enabled: false,
  sttEngine: 'builtin',
  sttBuiltin: 'parakeet-v3',
  ttsEngine: 'builtin',
  connectionId: '',
  url: '',
  sttModel: 'deepdml/faster-whisper-large-v3-turbo-ct2',
  language: 'de',
  ttsConnectionId: '',
  ttsUrl: '',
  ttsModel: 'Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice',
  voices: 'vivian, ryan, serena, aiden',
  tone: 'calm',
  speed: 1,
  visionModel: '',
  maxMinutes: 30,
  fillers: true,
  backchannels: true,
  prosody: true,
  thinking: 'off',
  maxAnswerTokens: 600,
  routerModel: '',
  mainModel: '',
  fastTools: true,
  endPause: 'normal',
  contextLength: 8192,
};

/** What the client needs to know about the live mode (part of the AI config; null = off). */
export interface AiLiveConfig {
  voices: string[];
  fillers: boolean;
  backchannels: boolean;
  prosody: boolean;
  /** The end-of-turn model is on the server (else: pauses and the transcript decide). */
  turnModel: boolean;
  /** The admin's defaults for conversations (beta.4; '' = none): the thorough model and the fast one. */
  mainModel: string;
  routerModel: string;
  /** How long a tool waits for the user's OK (minutes). */
  approvalMinutes: number;
  /** The fast model does single tool steps itself (beta.5). */
  fastTools: boolean;
  /** How long a pause ends the user's turn (beta.5). */
  endPause: 'short' | 'normal' | 'long';
  /** The admin's thinking in conversations (2.18.1, R-10: "Standard (Aus)" in the sheet of the conversation). */
  thinking: AiVoiceSettings['thinking'];
}

/** Tone of an utterance, measured in the browser, relative to the speaker's baseline of this conversation. */
export const liveProsodySchema = z.object({
  /** Median pitch in Hz (0 = unvoiced). */
  pitchHz: z.number().min(0).max(1000),
  /** Pitch relative to the baseline (1 = as usual). */
  pitchRel: z.number().min(0).max(10),
  /** Spread of the pitch (semitones). */
  pitchRange: z.number().min(0).max(48),
  /** Loudness relative to the baseline. */
  loudRel: z.number().min(0).max(20),
  /** Syllables per second (estimated from energy peaks) and relative to the baseline. */
  rate: z.number().min(0).max(20),
  rateRel: z.number().min(0).max(10),
  /** Share of the utterance in pauses (0–1). */
  pauses: z.number().min(0).max(1),
  /** Pitch jitter (0–1, shaky voice). */
  jitter: z.number().min(0).max(1),
  /** Seconds of speech. */
  seconds: z.number().min(0).max(600),
  /** The baseline is still being learned (first utterances). */
  learning: z.boolean(),
});
export type LiveProsody = z.infer<typeof liveProsodySchema>;

/** A spoken question (stored in the user message's extra). */
export interface AiLiveTurn {
  /** Hint about the tone of the voice for the model (from `describeProsody`). */
  tone?: string;
  /** What a vision helper saw on the camera frames (the chat model cannot see). */
  seen?: string;
  /** The user's camera was on. */
  camera?: boolean;
  /**
   * The recognition gave English in a German conversation (beta.4, L-15: Parakeet guesses the language and heard
   * "Yep, get enough."): probably misheard; the model asks back when unsure.
   */
  foreign?: boolean;
  /**
   * The voice of the session follows a tone (2.18.1, R-1: Qwen3-TTS, gpt-4o-mini-tts with voice.tone `calm`): only
   * then the model is asked for `<ton>`. Set per question, so a fallback to the built-in voice drops the rule.
   */
  voiceStyle?: boolean;
  /** Values the user changed in views of the conversation since the last question (2.20), a short line. */
  ui?: string;
}

/** What happened to a spoken answer (stored in the answer's extra). */
export interface AiLiveAnswer {
  /** The tone the model chose for its voice (`<ton>` at the start of the answer, not shown). */
  voiceTone?: string;
  /** The user interrupted: `content` holds what was spoken, `unspoken` the rest. */
  interrupted?: boolean;
  unspoken?: string;
  /** How long the turn took (2.18.0-beta.3). */
  timing?: AiLiveTiming;
  /** Who answered after the router (beta.3). */
  route?: AiLiveRoute;
  /** The answer says it did something (created, saved, searched) without any tool call (beta.4, L-11). */
  unbacked?: boolean;
}

export type AiLiveRouteDecision = 'simple' | 'hard' | 'tool';

/** What a spoken answer cost (sent with `answer_done`). */
export interface LiveAnswerMeta {
  modelId: string | null;
  modelName: string | null;
  tokensIn: number | null;
  tokensOut: number | null;
  durationMs: number | null;
  reasoningMs: number | null;
}

/** The router's decision: the model that answered, why, and how long the decision took. */
export interface AiLiveRoute {
  decision: AiLiveRouteDecision;
  /** Id of the model that answered. */
  modelId: string;
  ms: number;
  /** The router did not answer in time or failed: the chosen model answered. */
  fallback?: boolean;
  /** Why (L-57): the router was too late (over ROUTER_MS) or failed. */
  fallbackReason?: 'late' | 'error';
}

/** Times of a spoken turn in ms, from the end of the user's turn (the server got `turn_end`). */
export interface AiLiveTiming {
  /** Speech recognition. */
  sttMs: number;
  /** The fast model decided who answers (the router). */
  routeMs?: number;
  /** First text of the answer (thoughts not counted). */
  firstTokenMs?: number;
  /** Thinking before the first text. */
  thinkMs?: number;
  /** First audio of the answer sent. */
  firstAudioMs?: number;
  /** All text and speech sent (or cut). */
  totalMs: number;
  /** Speech output: synthesis time per second of audio (beta.4; above 1 it is slower than real time and stutters). */
  ttsFactor?: number;
}

/* ---------------- protocol (WebSocket /live) ---------------- */

/**
 * The switches of the input that the spoken questions use (as in aiSendMessageSchema; ai.ts imports this file, so
 * the fields are repeated here instead of picked).
 */
export const liveAskOptionsSchema = z
  .object({
    webSearch: z.boolean(),
    think: z.boolean().nullable(),
    effort: z.enum(AI_EFFORTS),
    mcp: z.array(z.string().max(64)).max(50),
    tools: z.object({ code: z.boolean(), vault: z.boolean(), skills: z.boolean(), images: z.boolean() }).partial(),
  })
  .partial();
export type LiveAskOptions = z.infer<typeof liveAskOptionsSchema>;

/** Client → server (JSON frames; binary frames are PCM16 at LIVE_IN_RATE of the current utterance). */
export const liveClientMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('hello'),
    /** Bearer token, or 'cookie' (web client: the session cookie). */
    token: z.string().max(400),
    chatId: z.string().max(64).nullable(),
    modelId: z.string().max(64).nullable(),
    voice: z.string().max(100).optional(),
    temporary: z.boolean().optional(),
    language: z.string().max(10).optional(),
    /** Web search, thinking, MCP servers and tools as set in the input (each spoken question uses them). */
    options: liveAskOptionsSchema.optional(),
  }),
  /** The user started speaking (audio follows as binary frames). */
  z.object({ type: z.literal('speech_start') }),
  /** End of the turn: transcribe and answer. */
  z.object({
    type: z.literal('turn_end'),
    prosody: liveProsodySchema.nullable(),
    /** JPEG data URLs of the camera (newest last). */
    frames: z.array(z.string().max(LIVE_FRAME_MAX_BYTES * 1.4)).max(LIVE_MAX_FRAMES),
    /** The note open in the vault and a selection in it (beta.5: live mode in the vault's AI panel). */
    context: aiNoteContextSchema.optional(),
    /**
     * A short utterance into the AI's voice (beta.5, L-32): the voice is only ducked, and how far it was heard. The
     * server answers `resume` (an echo, "mhm", nothing) or `cut` (words: the answer stops there, they are a question).
     */
    soft: z.object({ seq: z.number().int().min(-1), ms: z.number().min(0) }).optional(),
    /**
     * Voiced ms of this utterance while nothing of the AI's voice could be heard any more, its echo tail included
     * (2.18.1): speech that goes on after the voice ended is the user's, not its echo.
     */
    aloneMs: z.number().min(0).max(600_000).optional(),
    /** Values changed in views since the last question (2.20): goes silently with the question. */
    ui: z.string().max(LIVE_UI_NOTE_MAX).optional(),
    /** Nothing was said since the last `pause` (2.34, LL-6): the server may use what it worked out in the pause. */
    early: z.boolean().optional(),
  }),
  /**
   * The end-of-turn model says the utterance is over, but the pause is not long enough yet (2.34, LL-5/LL-6): the
   * server recognizes the speech so far (and asks the router) ahead of `turn_end`. Nothing is answered before it.
   */
  z.object({ type: z.literal('pause') }),
  /** The user speaks on after a `pause`: what was worked out ahead is dropped. */
  z.object({ type: z.literal('resume') }),
  /** The utterance was noise or only a backchannel: drop it. */
  z.object({ type: z.literal('discard') }),
  /** The user spoke into the answer: stop it; `playedSeq`/`playedMs` say how far it was heard. */
  z.object({ type: z.literal('interrupt'), playedSeq: z.number().int().min(-1), playedMs: z.number().min(0) }),
  /**
   * Changed in the conversation (beta.4), from the next question on: the thorough model, the fast one ('' = none)
   * and the switches (web search, tools, MCP, thinking).
   */
  z.object({
    type: z.literal('update'),
    modelId: z.string().min(1).max(64).optional(),
    routerModelId: z.string().max(64).optional(),
    options: liveAskOptionsSchema.optional(),
    /** Thinking in this conversation: on (not for the fast model's answers), off, or null = as the admin set it. */
    think: z.boolean().nullable().optional(),
    /** The fast model does single tool steps itself (beta.5). */
    fastTools: z.boolean().optional(),
  }),
  z.object({ type: z.literal('bye') }),
]);
export type LiveClientMessage = z.infer<typeof liveClientMessageSchema>;

export type LiveState = 'connecting' | 'listening' | 'transcribing' | 'thinking' | 'speaking';

/** Server → client (JSON frames; binary frames are speech: 4-byte big-endian seq, then PCM16 at LIVE_OUT_RATE). */
export type LiveServerMessage =
  | { type: 'ready'; chatId: string; turnModel: boolean }
  | { type: 'state'; state: LiveState }
  /** The recognized text of the user's turn (empty: nothing understood). */
  | { type: 'transcript'; text: string; messageId: string | null }
  /** Text of the answer as it is written. */
  | { type: 'answer_delta'; text: string; messageId: string }
  /** A spoken piece: its audio follows in binary frames with the same seq. */
  | { type: 'segment'; seq: number; text: string; filler?: boolean }
  /** All audio of the piece was sent. */
  | { type: 'segment_end'; seq: number; ms: number }
  /**
   * A short sound the client keeps and plays itself when it fits (a filler while the model thinks or a tool runs,
   * a backchannel in a pause of the user): audio follows with this seq (>= LIVE_CLIP_SEQ), then `clip_end`.
   */
  | { type: 'clip'; seq: number; text: string; kind: 'think' | 'tool' | 'backchannel' | 'deep' }
  | { type: 'clip_end'; seq: number }
  /** Play a filler of this kind now (a long silence while an answer is worked out). */
  | { type: 'filler'; kind: 'think' | 'tool' | 'backchannel' | 'deep' }
  /** The answer is complete (all pieces sent); `meta` what it cost (beta.3, for the details). */
  /** The models of the conversation (after ready and after an update; beta.4). */
  /** After a short utterance into the voice (`turn_end.soft`, beta.5): play on, or stop it there. */
  | { type: 'resume' }
  | { type: 'cut' }
  /** The question was the first half of the one just said (beta.5, L-36): the earlier one is gone, this is all of it. */
  | { type: 'merged'; text: string }
  | { type: 'models'; main: { id: string; name: string }; router: { id: string; name: string } | null; fastTools?: boolean }
  | { type: 'answer_done'; messageId: string; content: string; interrupted: boolean; meta?: LiveAnswerMeta; unbacked?: boolean }
  /** The model searches the web or calls a tool (the client may play a "tool" clip and shows the figure). */
  | { type: 'tool'; phase: 'search' | 'read' | 'tool' | 'run' | 'look'; label: string; queries?: string[] }
  /** Thoughts of the answer as they come (beta.3, shown in the details). */
  | { type: 'reasoning'; messageId: string; text: string }
  /** A tool call started or ended (beta.3, the details). */
  | { type: 'step'; messageId: string; step: AiToolStep }
  /** Sources of the answer (web search). */
  | { type: 'sources'; messageId: string; sources: AiSource[] }
  /** A tool call waits for the user's OK (null: decided); the client shows the card (REST tool-approval). */
  | { type: 'approval'; messageId: string; approval: AiPendingApproval | null }
  | { type: 'memory'; items: string[] }
  | { type: 'title'; title: string }
  /** Something the user should know that is not an error (e.g. the speech server failed, the built-in voice speaks on). */
  | { type: 'notice'; message: string }
  /** The router decided who answers (beta.3): a hard question gets a "let me think" filler at once. */
  | { type: 'route'; route: AiLiveRoute; modelName: string }
  /** Times of the turn (after `answer_done`). */
  | { type: 'timing'; messageId: string; timing: AiLiveTiming }
  | { type: 'error'; message: string; fatal: boolean };

/* ---------------- shared helpers ---------------- */

/**
 * `text` without the characters of `chars` at its end (and white space, with `space`), by a loop from the back: a
 * pattern like `/[.!]+$/` starts anew at every character of a long run and takes quadratic time.
 */
export function trimEndOf(text: string, chars: string, space = false): string {
  let end = text.length;
  while (end > 0 && (chars.includes(text[end - 1]) || (space && /\s/.test(text[end - 1])))) end--;
  return text.slice(0, end);
}

/** A run of "?" and "!" with both ("?!", "!?!") is a question: "?" (one match per run: linear, `/\?+!+…/` was not). */
const askingRun = (m: string) => (m.includes('?') && m.includes('!') ? '?' : m);

/** `<ton>…</ton>`: the tone the model chose for its spoken answer (live mode); never shown or read out. */
// Bounded (no scan to the end from every unclosed `<ton`; quadratic on many of them).
const TONE_TAG = /<ton\b[^>]{0,200}>([\s\S]{0,2000}?)<\/ton\s*>/gi;
/** A stray closing tag, or an opening one cut off at the end with only a few words (a stopped stream). */
const TONE_LEFTOVER = /<\/ton\s*>|<ton\b[^>]{0,200}>[^<.!?…\n]{0,60}$/gi;
/** A `<ton>` at the start that the model never closed, the tone words after it (lower case), up to the first sentence. */
const OPEN_TONE = /^\s*<[Tt][Oo][Nn]\b[^>]*>\s*((?:[a-zäöüß]+[\s,.;:–-]*){0,4})(?=[A-ZÄÖÜ])/;

/**
 * Text that starts with a `<ton>` the model never closed before whole sentences (2.18.1, L-56): the sentences without
 * the tag and the tone words after it, so the tone is never read out; null when it is not that.
 */
export function openToneTag(text: string): { text: string; tone: string | null } | null {
  if (/<\/ton\s*>/i.test(text)) return null;
  const m = OPEN_TONE.exec(text);
  const rest = m ? text.slice(m[0].length) : '';
  if (!m || !/[.!?…]/.test(rest)) return null;
  return { text: rest, tone: m[1].replace(/[\s,.;:–-]+/g, ' ').trim() || null };
}

/** An answer without its tone tags (also a stray or unfinished one), and the first complete tone (null when none). */
export function splitToneTag(text: string): { text: string; tone: string | null } {
  const open = openToneTag(text);
  if (open) return open;
  let tone: string | null = null;
  let found = false;
  const rest = text
    .replace(TONE_TAG, (_, t: string) => {
      found = true;
      tone ??= t.replace(/\s+/g, ' ').trim().slice(0, 120) || null;
      return '';
    })
    .replace(TONE_LEFTOVER, () => {
      found = true;
      return '';
    });
  return { text: found ? rest.replace(/^\s+/, '') : text, tone };
}

/**
 * Hints that go with a spoken question (`<stimme>`, `<erkennung>`, `<kamerabild>`), when a small model repeats them
 * in its answer (gemma4:e2b: "<stimme>leicht angespannt</stimme>", beta.5): taken out, also an unfinished one.
 */
const ECHOED_NOTE = /<(stimme|erkennung|kamerabild|ansicht)\b[^>]{0,200}>[\s\S]*?(<\/\1>|$)/gi;
export function stripEchoedNotes(text: string): string {
  return text.replace(ECHOED_NOTE, '');
}

/** Emojis with their modifiers (skin tones, flags, variation selectors, joiners, keycaps). */
const EMOJI = /[\p{Extended_Pictographic}\u{1F3FB}-\u{1F3FF}\u{1F1E6}-\u{1F1FF}\u{FE0E}\u{FE0F}\u{200D}\u{20E3}]/gu;
/** Interjections at the start of a sentence that make a voice sound excited ("Wow,", "Oh,", "Haha", "Juhu"; R-5). */
const INTERJECTION = /(^|[.?…]\s+)(?:(?:wow|oh|ohh|oha|ui|haha+|hihi|hehe|juhu|juchhu|hurra|yay|yippie)\b[,.]?\s+)+(\p{L})/giu;

/**
 * Text of the live mode in a calmer form, markdown kept (2.18.1, R-3): "!" becomes "." ("?!" a question, an image
 * `![…]` stays), emojis go. For a spoken answer in the history, so the model does not learn an excited tone from it.
 */
export function calmText(text: string): string {
  // Code (fenced or inline) and addresses stay as they are: `a != b`, `#!/bin/sh`, `https://x.org/#!/a` (review M1′).
  return text
    .split(KEEP_AS_IS)
    .map((part, i) =>
      i % 2
        ? part
        : part
            .replace(EMOJI, '')
            .replace(/[?!]+/g, askingRun)
            .replace(/!+(?![[=])/g, '.')
            .replace(/[ \t]{2,}/g, ' '),
    )
    .join('');
}

/** Parts of markdown calmText leaves alone: fenced and inline code, addresses (one capture group: split keeps them). */
const KEEP_AS_IS = /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`|\b[a-z][\w+.-]*:\/\/[^\s)>\]]+)/gi;

/**
 * Markdown as spoken text (no code, links as their text). An exclamation mark is spoken as a full stop (2.18.1, V-8:
 * it made the voice sound excited); "?!" stays a question. Emojis and excited interjections at the start of a sentence
 * ("Wow,", "Haha", "Juhu") are not read out (R-5).
 */
/** A ```vault-ui / ```vault-app block (also ~~~), closed on its own line or open at the end. */
const VIEW_FENCE = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*vault-(?:ui|app)\b[^\n]*(?:\n[\s\S]*?)?(?:\n[ \t]{0,3}\1[`~]*[ \t]*(?=\n|$)|$(?![\s\S]))/gm;

export function speakableText(md: string): string {
  const text = stripEchoedNotes(md).replace(TONE_TAG, ' ');
  return (openToneTag(text)?.text ?? text)
    .replace(/<ton\b[\s\S]*$/i, ' ')
    // A tool call a model wrote as text (gemma4: <tool_code>…</tool_code>) is not read out.
    .replace(/<tool_code>[\s\S]*?(<\/tool_code>|$)/gi, ' ')
    // Views and mini apps (2.20) are shown, never read out – also one still being written (open at the end).
    .replace(VIEW_FENCE, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/```[\s\S]*$/, ' ')
    .replace(/`([^`]*)`/g, '$1')
    // Images, links and HTML tags with bounded parts: unclosed ones (many `![`, `[`, `<a`) made these quadratic.
    .replace(/!\[[^\]]{0,1000}\]\([^)]{0,2000}\)/g, ' ')
    .replace(/\[([^\]]{1,1000})\]\([^)]{0,2000}\)/g, '$1')
    .replace(/\[\d+\]/g, '')
    .replace(/<\/?[a-zA-Z][^>]{0,1000}>/g, ' ')
    .replace(/^#{1,6}\s+/gm, '')
    // List markers: `[ \t]*` (`\s*` ran over line breaks from every line start).
    .replace(/^[ \t]*[-*+]\s+/gm, '')
    .replace(/[*_~>|#]+/g, ' ')
    .replace(EMOJI, ' ')
    .replace(/[?!]+/g, askingRun)
    .replace(/!+/g, '.')
    .replace(/\s+/g, ' ')
    .replace(/ ([.,?])/g, '$1')
    .trim()
    .replace(INTERJECTION, (_, before: string, first: string) => `${before}${first.toUpperCase()}`);
}

/** Words that only signal listening ("ja", "mhm"): an utterance of only these does not interrupt the answer. */
const BACKCHANNEL_WORDS = new Set(['ja', 'jaja', 'jap', 'jo', 'mhm', 'mhmm', 'hm', 'hmm', 'aha', 'ah', 'okay', 'ok', 'genau', 'stimmt', 'klar', 'richtig', 'yes', 'yeah', 'yep', 'uh-huh', 'right', 'sure']);
export function isBackchannel(text: string): boolean {
  const words = text.toLowerCase().replace(/[^\p{L}\s-]/gu, ' ').split(/\s+/).filter(Boolean);
  return words.length > 0 && words.length <= 3 && words.every((w) => BACKCHANNEL_WORDS.has(w));
}

/** The turn is probably not over: the speaker stopped mid-sentence (used when no end-of-turn model is loaded). */
export function soundsUnfinished(text: string): boolean {
  const t = text.trim().toLowerCase();
  if (!t) return true;
  if (/[,;:–-]$/.test(t)) return true;
  if (/[.!?…]$/.test(t)) return false;
  const last = t.split(/\s+/).pop() ?? '';
  return /^(und|oder|aber|weil|dass|denn|wenn|also|ähm|äh|ehm|hm|der|die|das|den|dem|ein|eine|einen|mit|für|von|zu|zum|zur|in|im|auf|an|bei|nach|wie|ob|sondern|sowie|and|or|but|because|the|a|an|to|of|with|um)$/.test(last);
}
