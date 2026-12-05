import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  can,
  describeProsody,
  soundsUnfinished,
  isBackchannel,
  LIVE_CLIP_SEQ,
  LIVE_FRAME_MAX_BYTES,
  LIVE_IN_RATE,
  LIVE_MAX_FRAMES,
  LIVE_UI_NOTE_MAX,
  LIVE_MAX_UTTERANCE_SEC,
  liveClientMessageSchema,
  SMART_TURN,
  type AiLiveConfig,
  type AiNoteContext,
  type AiPendingApproval,
  type AiNoteContextInput,
  type AiLiveRoute,
  type AiLiveRouteDecision,
  type AiLiveTiming,
  type AiLiveTurn,
  type AiStreamEvent,
  type LiveAskOptions,
  type LiveAnswerMeta,
  type LiveClientMessage,
  type LiveProsody,
  type LiveServerMessage,
  type LiveState,
  type UserDTO,
  trimEndOf,
} from '@vault/shared';
import type { AiService } from '../ai-service.js';
import type { UserService } from '../../users.js';
import { BuiltinVoice } from './builtin.js';
import { heardText, SentenceChunker, ToneFilter } from './chunker.js';
import { builtinStt, builtinTts, remoteStt, remoteTts, type SttEngine, type TtsEngine } from './engines.js';
import { FILLERS, FillerCache, type FillerKind } from './fillers.js';
import { cleanTranscript, pcmMs, SpeechError, speechErrorText } from './speech.js';
import { safeErrorText } from '../ai-util.js';
import { mendTranscript } from './stt-fix.js';
import { APPROVAL_VOICE_HINT, approvalQuestion, asksForAction, clampTone, claimsAction, hesitant, isApprovalYes, isNo, isYes, looksEnglish, multiStep, needsCard, offersAction, quickChat } from './voice-prompt.js';

/** The connection of one live session (WebSocket in production, a fake in tests). */
export interface LivePeer {
  send(msg: LiveServerMessage): void;
  sendAudio(seq: number, pcm: Buffer): void;
  close(code: number, reason: string): void;
  /** Drops the connection at once, without waiting for the close handshake (server shutdown, N-13). */
  terminate?(): void;
}

/** Audio pieces of at most this many bytes per binary frame (≈ 0.25 s at 24 kHz). */
const FRAME_BYTES = 12_000;
/** Pieces of an answer when the speech output is slower than real time: whole sentences from the start. */
const SLOW_CHUNKS = { firstMin: 60, firstComma: 90, min: 90, max: 300 };
/**
 * A speech output faster than real time (beta.5, L-28): after the first short piece, two or three sentences per
 * request – each request starts the voice anew, and with it its mood.
 */
const FAST_CHUNKS = { firstMin: 18, firstComma: 24, min: 160, max: 360 };
/** The hello has to come within this time. */
const HELLO_MS = 10_000;
/** Shorter utterances are noise. */
const MIN_UTTERANCE_MS = 250;
/** Audio the client sends from before the detected start of speech (10 frames of 32 ms, live-client.ts). */
const PREROLL_MS = 320;
/** The AI's voice can still come back through the microphone this long after it stopped (playback and echo delay). */
const ECHO_TAIL_MS = 200;
/**
 * Voiced audio of an utterance after the AI's voice and its echo tail ended (measured by the client, `turn_end.aloneMs`)
 * that shows the user went on speaking: two VAD frames (2.18.1). An echo stops with the voice.
 */
const ALONE_MS = 64;
/** The router has this long to decide; then the chosen model answers (a slow router costs more than it saves). */
export const ROUTER_MS = 2000;
/** An unfinished sentence waits this long for its rest (beta.5, L-36). */
export const HOLD_MS = 1500;
/** Speaking again this soon after the end of a turn, with nothing of the answer heard yet: it was one question (L-36). */
export const MERGE_MS = 2500;
/**
 * Ollama unloads a model after its keep-alive (15 min, LIVE_KEEP_ALIVE) without requests: one the conversation did not
 * use for a while (the router or the thorough model) is warmed again when the user starts to speak, at most this often
 * (2.34, LL-13; a cold start took 3–9 s or let the router run late).
 */
export const REWARM_MS = 5 * 60_000;
/** Audio after the `pause` louder than this (RMS, 0–1) is speech the guess has not heard (2.34): recognized again. */
const AHEAD_TAIL_RMS = 0.02;
/** Words that end an answer that is still being worked out (beta.5, L-31). */
const STOP_WORDS = /^\s*(stopp?|halt|warte|warte mal|abbrechen|vergiss es|lass (es|das)( sein)?|schon gut|egal)\b/i;
/** See LiveService.ttsIdleMs / ttsRetryMs (beta.5, L-37). */
export const LIVE_TTS_IDLE_MS = 10_000;
export const LIVE_TTS_RETRY_MS = 60_000;
/** Questions the router rests after two late decisions (beta.5; before, it stayed off for the conversation). */
export const ROUTER_REST = 3;
/**
 * The router's instructions: one word per question. Since beta.5 the fast model does single tool steps itself
 * (look something up, read or create a note); only what needs thought or several steps goes to the big one
 * (L-26, L-27: a web search alone switched to the big model, and "Im Zweifel SCHWER" kept it there).
 */
export const ROUTER_PROMPT = [
  'Du sortierst gesprochene Fragen für einen Sprachassistenten. Ein kleines, schnelles Modell erledigt das meiste selbst, auch mit Werkzeugen: kurz im Internet nachschauen, eine Notiz suchen, vorlesen, anlegen oder ergänzen. Ein großes Modell übernimmt nur, was wirklich schwer ist.',
  'Antworte mit genau einem Wort:',
  'EINFACH – Begrüßung, Smalltalk, Dank, kurze Antworten wie „ja“ oder „passt schon“, Rückfragen zum Gesagten, Alltags- und Wissensfragen mit kurzer Antwort, und einzelne Aufträge mit einem Werkzeug (das Wetter oder eine Nachricht nachschauen, eine Notiz suchen, lesen, anlegen oder ergänzen).',
  'SCHWER – braucht gründliches Nachdenken, Rechnen, Abwägen, Fachwissen oder eine lange Erklärung, oder ist ein Auftrag mit mehreren Schritten (mehrere Themen recherchieren, viele Notizen auswerten, etwas Gegliedertes ausarbeiten).',
  'Beispiele: „Hallo, wie geht es dir?“ → EINFACH. „Wie wird das Wetter morgen?“ → EINFACH. „Leg eine Notiz Einkauf an.“ → EINFACH. „Was ist die Hauptstadt von Kanada?“ → EINFACH. „Erklär mir genau, wie Kernfusion funktioniert.“ → SCHWER. „Recherchier drei Themen und schreib eine gegliederte Notiz.“ → SCHWER.',
  'Ordne nur die neue Frage ein; das bisherige Gespräch hilft nur, sie zu verstehen. Im Zweifel EINFACH.',
].join('\n');

/** The router's word as a decision (anything else: hard; `tool` is only decided without the router). */
export function routeDecision(out: string): AiLiveRouteDecision {
  const w = out.toUpperCase();
  if (/SCHWER|HARD|DIFFICULT/.test(w)) return 'hard';
  if (/EINFACH|SIMPLE|EASY/.test(w)) return 'simple';
  // A word of its own (a router that does not follow the rules): the chosen model, to be safe. Small talk, where
  // small routers say "DANKE", is decided before by quickChat (beta.5).
  return 'hard';
}

/**
 * Live voice mode (2.18 beta): a spoken conversation with any chat model. The browser listens (voice activity and
 * end-of-turn detection, tone of the voice, camera), the server recognizes the speech, asks the chat model through
 * the normal Ask AI path (history, memory, tools) and speaks the answer piece by piece. Interruptions cut the
 * stored answer to what was heard.
 */
export class LiveService {
  /** Signed-in sessions by user id (one per user). */
  readonly sessions = new Map<string, LiveSession>();
  /** Every open connection, also before its hello (all are closed when the server stops, N-13). */
  readonly open = new Set<LiveSession>();
  readonly clips = new FillerCache(96);
  /** A piece of an answer without audio for this long: the built-in voice speaks it (beta.5, L-37: 30 s of silence). */
  ttsIdleMs = LIVE_TTS_IDLE_MS;
  /** After a fallback to the built-in voice, the speech server is tried again after this long (it stayed off, L-37). */
  ttsRetryMs = LIVE_TTS_RETRY_MS;
  /** Silence while an answer is worked out before a short spoken note ("Moment …"), and how long the model may give
   * no sign of life before it is said and before the turn ends (beta.5, L-31, L-41). */
  workNoteMs = 10_000;
  slowModelMs = 25_000;
  deadModelMs = 120_000;
  /** Speaking again this soon after a turn (nothing heard yet) joins both halves (L-36). */
  mergeMs = MERGE_MS;
  /** Models not warmed for this long are warmed again when the user starts to speak (LL-13). */
  rewarmMs = REWARM_MS;
  /** Reads the note a spoken question is about (set by the app: the same checks as the chat's, beta.5). */
  noteContext: (user: UserDTO, sessionId: string | null, c: AiNoteContextInput) => Promise<AiNoteContext | undefined> = async () => undefined;
  /** Names of the user's vaults, to mend "Volt Linux" into "Vault Linux" (set by the app, beta.5, L-29). */
  vaultNames: (user: UserDTO) => string[] = () => [];
  /** Speech built into the server (sherpa-onnx) and its models. */
  readonly builtin: BuiltinVoice;
  private turnDownload: Promise<void> | null = null;
  turnError: string | null = null;

  constructor(
    readonly ai: AiService,
    readonly users: UserService,
    readonly dataDir: string,
    readonly log: (msg: string, extra?: unknown) => void = () => {},
    bsdtarPath = 'bsdtar',
    builtin?: BuiltinVoice,
  ) {
    this.builtin = builtin ?? new BuiltinVoice(path.join(dataDir, 'voice', 'models'), bsdtarPath, log);
    ai.liveConfig = () => this.clientConfig();
  }

  get turnModelPath() {
    return path.join(this.dataDir, 'voice', SMART_TURN.file);
  }

  turnModelReady(): boolean {
    try {
      return fs.statSync(this.turnModelPath).size === SMART_TURN.size;
    } catch {
      return false;
    }
  }

  /** Status for the admin page. */
  status() {
    return { turnModel: this.turnModelReady(), turnDownloading: !!this.turnDownload, turnError: this.turnError, sessions: this.sessions.size, models: this.builtin.status() };
  }

  /**
   * The speech engines as set up by the admin; for a speech server also the built-in engine as fallback (when its
   * model is loaded). `problem` says what is missing.
   */
  async engines(): Promise<{ stt: SttEngine | null; tts: TtsEngine | null; sttFallback: SttEngine | null; ttsFallback: TtsEngine | null; problem: string; sttProblem: string; ttsProblem: string }> {
    const v = this.ai.settings().voice;
    const ownStt = this.builtin.ready(v.sttBuiltin) ? builtinStt(this.builtin, v.sttBuiltin) : null;
    const ownTts = this.builtin.voices().length ? builtinTts(this.builtin) : null;
    let stt: SttEngine | null = ownStt;
    let tts: TtsEngine | null = ownTts;
    if (v.sttEngine === 'server') {
      const ep = await this.ai.speechEndpoint('stt');
      stt = ep ? remoteStt(ep, v.sttModel) : null;
    }
    if (v.ttsEngine === 'server') {
      const ep = await this.ai.speechEndpoint('tts');
      tts = ep ? remoteTts(ep, v.ttsModel, voiceList(v.voices), v.tone === 'calm') : null;
    }
    const where = 'Administration → Ask AI → Live-Modus';
    const sttProblem = stt ? '' : v.sttEngine === 'builtin' ? `Kein Modell für die Spracherkennung geladen (${where})` : `Kein Sprachdienst für die Spracherkennung eingerichtet (${where})`;
    const ttsProblem = tts ? '' : v.ttsEngine === 'builtin' ? `Keine eingebaute Stimme geladen (${where})` : `Kein Sprachdienst für die Sprachausgabe eingerichtet (${where})`;
    return { stt, tts, sttFallback: stt?.kind === 'server' ? ownStt : null, ttsFallback: tts?.kind === 'server' ? ownTts : null, problem: sttProblem || ttsProblem, sttProblem, ttsProblem };
  }

  /** Whether speech recognition and output are set up (without asking a server). */
  private speechReady(): boolean {
    const v = this.ai.settings().voice;
    const sttServer = !!(v.connectionId || v.url);
    const stt = v.sttEngine === 'builtin' ? this.builtin.ready(v.sttBuiltin) : sttServer;
    const tts = v.ttsEngine === 'builtin' ? this.builtin.voices().length > 0 : !!(v.ttsConnectionId || v.ttsUrl) || sttServer;
    return stt && tts;
  }

  /** Loads the end-of-turn model (Smart Turn v3.2, pinned revision, checked by SHA-256) into DATA_DIR/voice. */
  downloadTurnModel(fetchImpl: typeof fetch = fetch, url: string = SMART_TURN.url): Promise<void> {
    if (this.turnDownload) return this.turnDownload;
    this.turnError = null;
    this.turnDownload = (async () => {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(300_000) });
      if (!res.ok || !res.body) throw new Error(`Download fehlgeschlagen (${res.status})`);
      const parts: Buffer[] = [];
      let size = 0;
      for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) {
        size += part.length;
        if (size > SMART_TURN.size * 2) throw new Error('Datei ist größer als erwartet');
        parts.push(Buffer.from(part));
      }
      const data = Buffer.concat(parts);
      const sha = crypto.createHash('sha256').update(data).digest('hex');
      if (sha !== SMART_TURN.sha256) throw new Error('Prüfsumme stimmt nicht');
      fs.mkdirSync(path.dirname(this.turnModelPath), { recursive: true });
      const tmp = `${this.turnModelPath}.tmp`;
      fs.writeFileSync(tmp, data);
      fs.renameSync(tmp, this.turnModelPath);
    })()
      .catch((e) => {
        this.turnError = (e as Error).message;
        throw e;
      })
      .finally(() => {
        this.turnDownload = null;
      });
    return this.turnDownload;
  }

  removeTurnModel() {
    fs.rmSync(this.turnModelPath, { force: true });
  }

  clientConfig(): AiLiveConfig | null {
    const v = this.ai.settings().voice;
    if (!v.enabled || !this.speechReady()) return null;
    const voices = v.ttsEngine === 'builtin' ? this.builtin.voices() : voiceList(v.voices);
    return { voices, fillers: v.fillers, backchannels: v.backchannels, prosody: v.prosody, turnModel: this.turnModelReady(), mainModel: v.mainModel, routerModel: v.routerModel, approvalMinutes: this.ai.settings().tools.approvalMinutes, fastTools: v.fastTools, endPause: v.endPause, thinking: v.thinking };
  }

  /** A new connection; `cookieToken` is the session cookie of the upgrade request (web client). */
  connect(peer: LivePeer, cookieToken: string | null): LiveSession {
    const session = new LiveSession(this, peer, cookieToken);
    this.open.add(session);
    return session;
  }

  /**
   * The server stops (N-13): every connection ends and is dropped at once – an open WebSocket kept `server.close()`
   * waiting for its close handshake.
   */
  close() {
    for (const s of [...this.open]) s.end('Server wird beendet', 1001, true);
  }

  /**
   * The user may not talk any more (2.18.1, S-58): signed out everywhere, disabled, deleted, a new password. Keeps a
   * conversation of `exceptSessionId` (the session that changed the password).
   */
  endUser(userId: string, reason = 'Sitzung beendet', exceptSessionId?: string) {
    for (const s of [...this.open]) if (s.user?.id === userId && (!exceptSessionId || s.loginSession !== exceptSessionId)) s.end(reason, 4401);
  }

  /** A login session ended (logout, revoked, expired): its conversation must not outlive it (S-58). */
  endSession(sessionId: string) {
    for (const s of [...this.open]) if (s.loginSession === sessionId) s.end('Sitzung beendet', 4401);
  }

  /** The user's rights changed (S-58): a conversation ends when Ask AI is no longer allowed. */
  recheckUser(userId: string) {
    for (const s of [...this.open]) if (s.user?.id === userId) s.recheck();
  }
}

export function voiceList(voices: string): string[] {
  return voices
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
}

/** A data URL of a camera frame as bytes (JPEG, PNG or WebP; null otherwise). */
export function frameBytes(url: string): { data: Buffer; ext: string } | null {
  const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(url);
  if (!m) return null;
  const data = Buffer.from(m[2], 'base64');
  if (!data.length || data.length > LIVE_FRAME_MAX_BYTES) return null;
  return { data, ext: m[1] === 'jpeg' ? 'jpg' : m[1] };
}

interface Turn {
  controller: AbortController;
  answerId: string | null;
  pieces: { seq: number; text: string; ms: number }[];
  firstSeq: number;
  interrupted: boolean;
  /** All text and speech was sent; the client may still be playing it (an interruption still cuts it). */
  finished: boolean;
  /**
   * The model's answer is complete and stored (its `done` came; speech may still be sent). Not cut to "…" when the
   * user speaks without saying how far it was heard (X-1: the title and memory of the answer took up to 45 s more).
   */
  answered: boolean;
  /** The tone the model chose for its voice (`<ton>`). */
  tone: string | null;
  /** Who answers after the router (null: no router). */
  route: AiLiveRoute | null;
  /** What the answer cost (from the stream's end; also for an interrupted answer). */
  meta?: LiveAnswerMeta;
  /** Settles when the answer is stored and all speech was sent (or the turn was cut). */
  done: Promise<void>;
  /** When the user's turn ended (Date.now()) and the times measured from there. */
  started: number;
  timing: AiLiveTiming;
  /** Speech output of the answer so far: synthesis time and audio length (ms), for the real-time factor. */
  synthMs: number;
  audioMs: number;
  /** A search or a tool ran in this answer. */
  acted: boolean;
  /** Last sign of life of the model (any event) and the last audio sent (Date.now(); beta.5, L-31, L-41). */
  lastEvent: number;
  lastAudio: number;
  /** The question, and the message before it (to go back when it turns out to be the first half of one, L-36). */
  question: string;
  /** The offer the user just said yes to (the model's last answer), for the OK of the tool it leads to (L-38). */
  consent?: string;
  /** The stored answer once it is complete (`answered`). */
  content?: string;
  /** Began right when the user stopped speaking: words soon after may be its second half (not an answer started by
   * Vault itself, e.g. the thorough model taking over or a question said during earlier work; L-46). */
  mergeable: boolean;
}

export class LiveSession {
  user: UserDTO | null = null;
  chatId = '';
  modelId = '';
  voice = '';
  state: LiveState = 'connecting';
  private leaf: string | null = null;
  private utterance: Buffer[] = [];
  private utteranceBytes = 0;
  private speaking = false;
  private seq = 0;
  private turn: Turn | null = null;
  private ended = false;
  private timers: NodeJS.Timeout[] = [];
  private stt: SttEngine | null = null;
  private tts: TtsEngine | null = null;
  /** The built-in engine, when a speech server fails during the conversation. */
  private sttFallback: SttEngine | null = null;
  private ttsFallback: TtsEngine | null = null;
  /** The speech server the built-in voice stands in for, and when it is tried again (beta.5, L-37). */
  private ttsServer: { engine: TtsEngine; voice: string; retryAt: number } | null = null;
  /** The speech server was just tried again: said once its first piece is through. */
  private ttsBack = false;
  /** The current set of clips (a new set after a fallback replaces the one being sent). */
  private clipRun = 0;
  private language = '';
  /** The input's switches (web search, thinking, MCP, tools) for every question. */
  private options: LiveAskOptions = {};
  private lastQuestion = '';
  /** The last exchanges (for the router), with the model that answered. */
  private recent: { q: string; a: string; modelId: string }[] = [];
  /** The router failed in this conversation: the chosen model answers from now on. */
  private routerDown = false;
  /** Router decisions in a row that came too late (two: it only costs time, L-8). */
  private routerLate = 0;
  /** Questions of this conversation so far; after two late decisions the router rests until this count (L-26). */
  private turns = 0;
  private routerRestUntil = 0;
  /** The fast model does single tool steps itself (beta.5, L-27). */
  private fastTools = true;
  /** The fast model of this conversation ('' = none): the user's choice, else the admin's router (beta.4). */
  private routerModel = '';
  /** Thinking switched in the conversation (beta.4; null: the admin's setting). */
  private think: boolean | null = null;
  /** A tool of the running answer waits for the user's OK: a spoken yes or no decides it (beta.4, L-16). */
  private approval: Approval | null = null;
  /** Models this conversation uses (main, router): they keep the live context length while held. */
  private holds: (() => void)[] = [];
  /** Answers in a row whose speech output was slower than real time (the GPU is shared; L-10). */
  private slowTts = 0;
  /** The last answer's speech output was clearly faster than real time: longer pieces (beta.5). */
  private fastTts = false;
  /** When the user last started to speak (Date.now()). */
  private speechAt = 0;
  /** When the models were last warmed (Date.now(); LL-13). */
  private warmedAt = 0;
  /**
   * Worked out in a pause the end-of-turn model called the end (2.34, LL-5/LL-6): the transcript of the utterance so
   * far and the router's word on it. Used by `turn_end` with `early` (nothing said since); dropped when the user speaks
   * on. `route` is set once the transcript is there and the router is asked.
   */
  private ahead: { controller: AbortController; key: string; bytes: number; text: Promise<string>; route?: { key: string; out: Promise<string> } } | null = null;
  /** A guess's recognition is still running (dropped or not): no second one meanwhile (a stammer, a flood). */
  private guessing = false;
  /** The guess the last turn took: its router answer waits for `route()` (aborted when the conversation ends). */
  private taken: { key: string; out: Promise<string>; controller: AbortController } | null = null;
  /** An unfinished sentence ("… mal äh nach") waiting a moment for its rest (beta.5, L-36). */
  private held: Question | null = null;
  private heldTimer: NodeJS.Timeout | null = null;
  /** How far the answer was heard when the user spoke into a question for the OK of a tool, and how much of the
   * utterance had come by then (bytes of audio). */
  private heardAt: { seq: number; ms: number; bytes: number } | null = null;
  /**
   * A question said while an answer was still being worked out (no audio yet): asked after it (beta.5, L-31), with
   * its voice reading, camera frames and note (L-55).
   */
  private pending: Question | null = null;
  /** The tone of this conversation (voice.tone `calm`): the last one the model chose, on the calm palette (V-1). */
  private voiceTone: string | null = null;
  /** The answer whose tool call the user's spoken yes already allows, once the call waits for its OK (L-38, L-54). */
  private autoAllow: { messageId: string; id: string } | null = null;
  private slowNoticed = false;
  /** The login session of the connection (unlocked archives count for the note context). */
  private sessionId: string | null = null;
  /** Messages are handled one after the other (a turn_end waits for the hello …). */
  private queue: Promise<void> = Promise.resolve();

  constructor(
    private readonly service: LiveService,
    private readonly peer: LivePeer,
    private readonly cookieToken: string | null,
  ) {
    const t = setTimeout(() => !this.user && this.end('Keine Anmeldung'), HELLO_MS);
    t.unref?.();
    this.timers.push(t);
  }

  /** The login session the conversation belongs to (null before the hello). */
  get loginSession(): string | null {
    return this.sessionId;
  }

  /**
   * The user may still talk (2.18.1, S-58): the login session exists, the user is not disabled or deleted and may use
   * Ask AI. Ends the conversation otherwise; the rights of the user are taken over.
   */
  recheck(): boolean {
    if (this.ended) return false;
    if (!this.user) return true;
    const { users } = this.service;
    const user = users.get(this.user.id);
    if (!user || user.disabled) {
      this.end('Sitzung beendet', 4401);
      return false;
    }
    if (this.sessionId && !users.sessionActive(this.sessionId)) {
      this.end('Sitzung beendet', 4401);
      return false;
    }
    if (!can(user, 'ai.use')) {
      this.end('Keine Berechtigung für Ask AI', 4403);
      return false;
    }
    this.user = user;
    return true;
  }

  /** A frame from the client: JSON text or binary audio. */
  receive(data: string | Uint8Array) {
    if (this.ended) return;
    if (typeof data !== 'string') {
      // In order with the JSON messages (audio follows its speech_start). Only within the limit.
      const chunk = Buffer.from(data);
      this.queue = this.queue.then(() => {
        if (!this.user || !this.speaking) return;
        if (this.utteranceBytes + chunk.length > LIVE_MAX_UTTERANCE_SEC * LIVE_IN_RATE * 2) return;
        this.utterance.push(chunk);
        this.utteranceBytes += chunk.length;
      });
      return;
    }
    let msg: LiveClientMessage;
    try {
      const parsed = liveClientMessageSchema.safeParse(JSON.parse(data));
      if (!parsed.success) return this.fail('Ungültige Nachricht', !this.user);
      msg = parsed.data;
    } catch {
      return this.fail('Ungültige Nachricht', !this.user);
    }
    // Checked in turn (2.25.1): a message sent while the hello still waits for the speech engines comes after it, it
    // does not end the conversation.
    const m = msg;
    this.queue = this.queue.then(() => (!this.user && m.type !== 'hello' ? this.end('Keine Anmeldung') : this.handle(m))).catch((e) => this.fail(this.shown(e), false));
  }

  private async handle(msg: LiveClientMessage) {
    if (this.ended) return;
    switch (msg.type) {
      case 'hello':
        return this.hello(msg);
      case 'speech_start':
        this.speechAt = Date.now();
        this.dropAhead();
        if (this.speechAt - this.warmedAt > this.service.rewarmMs) this.warm(true, true);
        // The rest of an unfinished sentence comes: no need to wait any longer (L-36).
        if (this.heldTimer) clearTimeout(this.heldTimer);
        this.heldTimer = null;
        this.utterance = [];
        this.utteranceBytes = 0;
        this.speaking = true;
        return;
      case 'pause':
        return this.guessAhead();
      case 'resume':
        return this.dropAhead();
      case 'discard':
        this.dropAhead();
        // Only a noise after an unfinished sentence: it is asked after all.
        if (this.held && !this.heldTimer) this.holdOn(HOLD_MS / 2);
        this.speaking = false;
        this.utterance = [];
        this.utteranceBytes = 0;
        return;
      case 'interrupt':
        // While a tool waits for the OK, talking into the question is the answer (yes/no comes with turn_end); how far
        // it was heard counts if it is something else after all (beta.5).
        if (this.approval) {
          this.heardAt = { seq: msg.playedSeq, ms: msg.playedMs, bytes: this.utteranceBytes };
          return;
        }
        return this.interrupt(msg.playedSeq, msg.playedMs);
      case 'turn_end':
        // Signed out, disabled or without the right meanwhile (S-58): nothing more is asked.
        if (!this.recheck()) return;
        return this.turnEnd(msg.prosody, msg.frames, msg.context, msg.soft, msg.aloneMs, msg.ui, msg.early);
      case 'update':
        return this.update(msg);
      case 'bye':
        return this.end('Beendet', 1000);
    }
  }

  private async hello(msg: Extract<LiveClientMessage, { type: 'hello' }>) {
    if (this.user) return;
    const { ai, users } = this.service;
    const session = users.resolveToken(msg.token === 'cookie' ? this.cookieToken : msg.token);
    if (!session) return this.end('Nicht angemeldet');
    const user = session.user;
    this.sessionId = session.sessionId;
    if (!can(user, 'ai.use')) return this.end('Keine Berechtigung für Ask AI');
    const s = ai.settings();
    if (!s.enabled || !s.voice.enabled) return this.end('Der Live-Modus ist nicht eingeschaltet');
    const engines = await this.service.engines();
    // Ended meanwhile (signed out, server stops; S-58): no chat, no held models for a closed connection.
    if (this.ended) return;
    if (!engines.stt || !engines.tts) return this.end(engines.problem);
    ({ stt: this.stt, tts: this.tts, sttFallback: this.sttFallback, ttsFallback: this.ttsFallback } = engines);
    // One live session per user: a new one ends the old one.
    this.service.sessions.get(user.id)?.end('Live-Modus an anderer Stelle geöffnet');
    this.user = user;
    this.service.sessions.set(user.id, this);
    try {
      if (msg.chatId) {
        const chat = ai.chat(user.id, msg.chatId);
        this.chatId = chat.id;
        this.leaf = chat.currentLeafId;
        this.modelId = msg.modelId ?? chat.modelId ?? ai.clientConfig(user).defaultModel ?? '';
      } else {
        // A model withdrawn meanwhile (the page still offered it): the default, as for an existing chat below (2.25.1,
        // Prüfbericht Punkt 5 – before, the new chat was refused and the conversation ended with an error).
        const wanted = msg.modelId && ai.modelName(user, msg.modelId) ? msg.modelId : null;
        this.modelId = wanted ?? ai.clientConfig(user).defaultModel ?? '';
        const chat = ai.createChat(user, { modelId: this.modelId || null, temporary: msg.temporary ?? false });
        this.chatId = chat.id;
        this.leaf = null;
      }
    } catch (e) {
      return this.end(this.shown(e));
    }
    // The thorough model: the user's for conversations, else the admin's default, else the chat's (beta.4).
    const prefs = users.userSettings(user.id).ai;
    const usable = (id: string) => !!id && !!ai.modelName(user, id);
    if (usable(prefs.liveModel)) this.modelId = prefs.liveModel;
    else if (usable(s.voice.mainModel)) this.modelId = s.voice.mainModel;
    // 2.25.1: the chat's model may be withdrawn meanwhile (restricted, switched off): the user's default instead.
    else if (this.modelId && !usable(this.modelId)) this.modelId = ai.clientConfig(user).defaultModel ?? '';
    // The fast one: the user's ("off": none), else the admin's router.
    const fast = prefs.liveRouterModel;
    this.routerModel = fast === 'off' ? '' : usable(fast) ? fast : usable(s.voice.routerModel) ? s.voice.routerModel : '';
    this.routerPlan = !!this.routerModel && ai.isPlanModel(this.routerModel);
    this.fastTools = prefs.liveFastTools === 'on' ? true : prefs.liveFastTools === 'off' ? false : s.voice.fastTools;
    if (!this.modelId) return this.end('Kein Modell verfügbar');
    const voices = this.tts!.voices;
    this.voice = msg.voice && voices.includes(msg.voice) ? msg.voice : (voices[0] ?? '');
    this.language = msg.language && /^[a-z]{2}$/i.test(msg.language) ? msg.language.toLowerCase() : s.voice.language;
    this.options = msg.options ?? {};
    const limit = setTimeout(() => this.end(`Zeitlimit von ${s.voice.maxMinutes} Minuten erreicht`, 1000), s.voice.maxMinutes * 60_000);
    limit.unref?.();
    this.timers.push(limit);
    this.send({ type: 'ready', chatId: this.chatId, turnModel: this.service.turnModelReady() });
    this.modelsChanged(true, true);
    this.setState('listening');
    // Fillers and backchannels: spoken once (cached per voice), sent for the client to keep.
    if (s.voice.fillers || s.voice.backchannels) void this.sendClips(s.voice.fillers, s.voice.backchannels);
  }

  /**
   * The fast model answers simple questions: set, another than the thorough one, and not over a subscription (2.34,
   * LL-8: the CLI starts anew for every question and ran into ROUTER_MS nearly every time).
   */
  private get router(): string {
    return this.routerModel && this.routerModel !== this.modelId && !this.routerPlan ? this.routerModel : '';
  }

  /** The fast model of this conversation runs over a subscription (looked up when it is set). */
  private routerPlan = false;
  /** The models the last notice about an unused router was about: said once per choice, not at every update. */
  private routerNoticed = '';

  /**
   * After the hello or an update: the models keep the live context length while the conversation uses them
   * (Ollama loads them only once), the new ones are loaded while the user speaks, the client hears which they are.
   */
  private modelsChanged(main: boolean, router: boolean) {
    const { ai } = this.service;
    const user = this.user!;
    for (const release of this.holds) release();
    this.holds = [ai.liveHold(this.modelId), ...(this.router ? [ai.liveHold(this.router)] : [])];
    this.warm(main, router);
    this.send({ type: 'models', main: { id: this.modelId, name: ai.modelName(user, this.modelId) }, router: this.router ? { id: this.router, name: ai.modelName(user, this.router) } : null, fastTools: this.fastTools });
    // The router is the chosen model itself (L-14): it has nothing to do – said once instead of silently.
    const noticed = `${this.routerModel}\n${this.modelId}`;
    if (!this.routerModel || this.router || noticed === this.routerNoticed) return;
    this.routerNoticed = noticed;
    if (this.routerModel === this.modelId) this.send({ type: 'notice', message: 'Das schnelle Modell ist dasselbe wie das ausführliche – es bleibt in diesem Gespräch aus.' });
    else this.send({ type: 'notice', message: 'Das schnelle Modell läuft über ein Abo und startet bei jeder Frage neu – zu langsam für die Weiche, es bleibt in diesem Gespräch aus. Schneller ist ein kleines lokales Modell (Ollama).' });
  }

  /**
   * The model is loaded while the user starts to speak (Ollama: a cold start took 10–20 s, L-4). The fast one first (it
   * answers the greeting), then the thorough one: both at once made the first answer wait for both (beta.5, L-42: 16 s
   * to the first word after a cold start). Also refreshes Ollama's keep-alive of a model not used for a while (LL-13).
   */
  private warm(main: boolean, router: boolean) {
    const { ai } = this.service;
    const user = this.user;
    if (!user) return;
    this.warmedAt = Date.now();
    const modelId = this.modelId;
    const warmMain = () => (main ? ai.warmModel(user, modelId).catch((e) => this.service.log('live: warming the model failed', errorDetail(e))) : undefined);
    if (router && this.router)
      ai.warmModel(user, this.router)
        .catch((e) => this.service.log('live: warming the router failed', errorDetail(e)))
        .finally(warmMain);
    else void warmMain();
  }

  /**
   * Models and switches changed in the conversation (beta.4): from the next question on. A model that is not usable is
   * reported and left as it was; the other fields still apply (2.18.1, R-23: before, the rest of the change was lost).
   */
  private update(msg: Extract<LiveClientMessage, { type: 'update' }>) {
    const { ai } = this.service;
    const user = this.user!;
    let main = false;
    let router = false;
    if (msg.modelId !== undefined && msg.modelId !== this.modelId) {
      if (!ai.modelName(user, msg.modelId)) this.fail('Das ausführliche Modell ist nicht verfügbar.', false);
      else {
        this.modelId = msg.modelId;
        main = true;
      }
    }
    if (msg.routerModelId !== undefined && msg.routerModelId !== this.routerModel) {
      if (msg.routerModelId && !ai.modelName(user, msg.routerModelId)) this.fail('Das schnelle Modell ist nicht verfügbar.', false);
      else {
        this.routerModel = msg.routerModelId;
        this.routerPlan = !!this.routerModel && ai.isPlanModel(this.routerModel);
        // A new router gets a new chance.
        this.routerDown = false;
        this.routerLate = 0;
        this.routerRestUntil = 0;
        router = true;
      }
    }
    if (msg.options) this.options = msg.options;
    if (msg.think !== undefined) this.think = msg.think;
    if (msg.fastTools !== undefined) {
      this.fastTools = msg.fastTools;
      router = true;
    }
    if (main || router) this.modelsChanged(main, router);
  }

  /** Until the running answer has said everything: the clips wait, an answer's speech comes first (L-18). */
  private async answerIdle() {
    while (!this.ended && this.turn && !this.turn.finished && !this.turn.interrupted) await this.turn.done.catch(() => {});
  }

  /** Sends the clips; the client starts a new set at LIVE_CLIP_SEQ (after a fallback: in the built-in voice). */
  private async sendClips(fillers: boolean, backchannels: boolean) {
    const run = ++this.clipRun;
    const kinds: FillerKind[] = [...(fillers ? (['think', 'tool', 'deep'] as const) : []), ...(backchannels ? (['backchannel'] as const) : [])];
    let seq = LIVE_CLIP_SEQ;
    for (const kind of kinds)
      for (const text of FILLERS[kind]) {
        if (this.ended || run !== this.clipRun) return;
        await this.answerIdle();
        if (this.ended || run !== this.clipRun) return;
        try {
          const pcm = await this.clip(text);
          if (this.ended || run !== this.clipRun) return;
          if (!pcm.length) continue;
          const n = seq++;
          this.send({ type: 'clip', seq: n, text, kind });
          for (let i = 0; i < pcm.length; i += FRAME_BYTES) this.peer.sendAudio(n, pcm.subarray(i, i + FRAME_BYTES));
          this.send({ type: 'clip_end', seq: n });
        } catch (e) {
          if (run !== this.clipRun) return;
          // The speech server is down already: the built-in voice takes over (and sends its own clips).
          if (!this.takeOver('tts', e)) this.service.log('live: clip failed', speechErrorText(e, true));
          return;
        }
      }
  }

  private async clip(text: string): Promise<Buffer> {
    const tts = this.tts!;
    const v = this.service.ai.settings().voice;
    // Per engine (address and model) and voice: a clip of a broken or another server is not played again.
    const key = `${tts.id}:${this.voice}`;
    const cached = this.service.clips.get(key, text);
    if (cached) return cached;
    const parts: Buffer[] = [];
    let bytes = 0;
    for await (const part of tts.synthesize(text, { voice: this.voice, speed: v.speed, language: this.language })) {
      parts.push(part);
      bytes += part.length;
      // Runs away (L-47): not kept, and the stream ends, so the speech server is free again.
      if (pcmMs(bytes) > maxSpeechMs(text, v.speed)) {
        this.service.log('live: a clip ran away and was dropped', text);
        return Buffer.alloc(0);
      }
    }
    const pcm = Buffer.concat(parts);
    this.service.clips.set(key, text, pcm);
    return pcm;
  }

  /** A speech server failed: the built-in engine takes over for the rest of the conversation (if it is loaded). */
  private takeOver(what: 'stt' | 'tts', e: unknown): boolean {
    if (!(e instanceof SpeechError)) return false;
    if (what === 'stt' && this.sttFallback) {
      this.stt = this.sttFallback;
      this.sttFallback = null;
      this.service.log('live: speech recognition falls back to the built-in engine', speechErrorText(e, true));
      this.send({ type: 'notice', message: `${errorText(e)} – die eingebaute Spracherkennung übernimmt.` });
      return true;
    }
    if (what === 'tts' && this.ttsFallback) {
      if (this.tts && this.tts.kind === 'server') this.ttsServer = { engine: this.tts, voice: this.voice, retryAt: Date.now() + this.service.ttsRetryMs };
      this.ttsBack = false;
      this.tts = this.ttsFallback;
      this.ttsFallback = null;
      this.voice = this.tts.voices[0] ?? '';
      this.service.log('live: speech output falls back to the built-in voice', speechErrorText(e, true));
      this.send({ type: 'notice', message: `${errorText(e)} – die eingebaute Stimme spricht weiter.` });
      // The clips in the old voice are replaced.
      const v = this.service.ai.settings().voice;
      if (v.fillers || v.backchannels) void this.sendClips(v.fillers, v.backchannels);
      return true;
    }
    return false;
  }

  /**
   * A new answer: after a fallback to the built-in voice the speech server gets another chance (beta.5, L-37: one
   * stall, e.g. while Ollama loaded a model, kept the built-in voice for the whole conversation). Fails it again, the
   * built-in voice takes over again.
   */
  private ttsComeBack() {
    const back = this.ttsServer;
    if (!back || Date.now() < back.retryAt || !this.tts) return;
    this.ttsServer = null;
    this.ttsFallback = this.tts;
    this.tts = back.engine;
    this.voice = back.voice;
    this.ttsBack = true;
  }

  /** The user spoke into the answer: stop it and keep what was heard. */
  private async interrupt(playedSeq: number, playedMs: number) {
    const turn = this.turn;
    if (!turn || turn.interrupted) return;
    turn.interrupted = true;
    this.approval = null;
    if (!turn.finished) {
      turn.controller.abort();
      if (turn.answerId && !turn.answered) this.service.ai.stop(this.user!.id, turn.answerId);
    }
    await turn.done.catch(() => {});
    if (turn.answerId && turn.answered && playedSeq < 0 && turn.timing.firstAudioMs !== undefined) {
      // Complete and stored, partly spoken, and not said how far it was heard (X-1): it stays as it is; only its
      // speech stops. (Nothing of it spoken yet, e.g. "Stopp" while it worked: cut to "…" as before.)
      if (!turn.finished) this.send({ type: 'answer_done', messageId: turn.answerId, content: turn.content ?? '', interrupted: false, ...(turn.meta ? { meta: turn.meta } : {}) });
    } else if (turn.answerId) {
      const idx = playedSeq < 0 ? -1 : playedSeq - turn.firstSeq;
      const heard = idx < 0 ? '' : heardText(turn.pieces, idx, playedMs);
      const msg = this.service.ai.liveTruncate(this.user!.id, turn.answerId, heard);
      // What the conversation remembers of it is what was heard: an offer cut off before it was said is no offer a
      // later "Ja" could agree to (L-38, review M1′).
      const last = this.recent.at(-1);
      if (msg && last?.q === turn.question) last.a = heard.trim();
      if (msg) this.send({ type: 'answer_done', messageId: msg.id, content: msg.content, interrupted: true, meta: turn.meta ?? answerMeta(msg) });
    }
    if (this.turn === turn) this.turn = null;
  }

  private async turnEnd(prosody: LiveProsody | null, frames: string[], noteInput?: AiNoteContextInput, soft?: { seq: number; ms: number }, aloneMs = 0, ui?: string, early = false) {
    this.speaking = false;
    // Worked out in the pause (LL-6): only when nothing was said since and the recognition would get the same hints.
    // Speech after the pause the guess did not hear (a quiet end under the client's threshold): recognized again.
    const ahead = early && !soft && !this.approval && this.ahead?.key === this.aheadKey() && rms16(this.utterance, this.ahead.bytes) < AHEAD_TAIL_RMS ? this.ahead : null;
    if (!ahead) this.dropAhead();
    this.ahead = null;
    this.taken = null;
    const pcm = Buffer.concat(this.utterance);
    this.utterance = [];
    this.utteranceBytes = 0;
    // A previous answer still running (the client did not interrupt): it ends first. A finished one stays as it is.
    // One that waits for the OK of a tool goes on if the user says yes or no (heard below).
    // A short utterance into the voice (beta.5, L-32): the answer plays on (ducked) until it is understood.
    if (this.turn?.finished && !soft) this.turn = null;
    const waiting = this.approval;
    // An answer still being worked out, nothing of it heard yet (a tool runs): what is said now may be an addition,
    // not a reason to throw the work away – decided once it is understood (beta.5, L-31).
    const working = this.turn && !waiting && !soft && this.turn.timing.firstAudioMs === undefined ? this.turn : null;
    if (this.turn && !waiting && !working && !soft) await this.interrupt(-1, 0);
    if (pcmMs(pcm.length, LIVE_IN_RATE) < MIN_UTTERANCE_MS) {
      if (soft) this.send({ type: 'resume' });
      return soft ? undefined : this.setState('listening');
    }
    const user = this.user!;
    const { ai } = this.service;
    const v = ai.settings().voice;
    const started = Date.now();
    this.setState('transcribing');
    let text = '';
    // Recognized in the pause; a failed guess is recognized again below (an empty text is a result).
    const guessed = ahead ? await ahead.text.catch(() => null) : null;
    if (guessed !== null) {
      text = guessed;
      if (ahead!.route) this.taken = { ...ahead!.route, controller: ahead!.controller };
    }
    for (let attempt = 0; guessed === null; attempt++) {
      try {
        text = this.recognized(await this.stt!.transcribe(pcm, { language: this.language, prompt: this.lastQuestion }));
        break;
      } catch (e) {
        if (attempt === 0 && this.takeOver('stt', e)) continue;
        if (e instanceof SpeechError) this.service.log('live: speech recognition failed', speechErrorText(e, true));
        this.fail(this.shown(e), false);
        return this.setState('listening');
      }
    }
    const sttMs = Date.now() - started;
    const turn = this.turn;
    const said = turn ? turn.pieces.map((p) => p.text).join(' ') : '';
    const asked = waiting && this.approval === waiting ? waiting : null;
    // Where the client was when the utterance ended (or the voice was cut), and how much of it had come by then.
    const at = soft ? { seq: soft.seq, ms: soft.ms, bytes: pcm.length } : this.heardAt;
    // The AI's own voice through the echo cancellation ("Okay, ich lösche …", the "ja" of "Sag einfach ja oder nein")
    // is never the user's answer – checked before a yes or no (2.18.1, R-13).
    const echo = !!text && echoed(text, said, asked?.question ?? '', !!asked && duringHint(asked, at, aloneMs));
    // A no always counts, even one that may be an echo ("… ja oder nein"): it is the safe side.
    const no = !!asked && isNo(text);
    if (asked && echo && !no) {
      // Ignored: neither an answer nor a new question. It must not end the waiting tool – nor ask again, since the
      // question would echo once more. The card stays; the user can still answer.
      this.heardAt = null;
      if (soft) this.send({ type: 'resume' });
      return this.setState(soft && turn && !turn.finished ? 'speaking' : 'listening');
    }
    // Only a short, clear yes is an OK (R-15).
    const decision = asked ? (no ? 'deny' : isApprovalYes(text) ? 'allow' : null) : null;
    if (asked && decision === 'allow') {
      // A yes counts only when it was said after the question began to play (R-14): a "ja" into the sentences before it
      // answered something else. Then the question goes on (said into the voice) or is asked again.
      if (!this.questionHeard(asked, at)) {
        this.heardAt = null;
        this.send({ type: 'transcript', text, messageId: null });
        if (soft) {
          this.send({ type: 'resume' });
          return this.setState(turn && !turn.finished ? 'speaking' : 'listening');
        }
        asked.ask();
        return this.setState('thinking');
      }
      // Deleting, moving, overwriting, code (R-15): only the card allows it.
      if (asked.card) {
        this.heardAt = null;
        this.send({ type: 'transcript', text, messageId: null });
        this.send({ type: 'notice', message: 'Das bestätigst du bitte auf der Karte – per Sprache geht dabei nur „Nein“.' });
        if (soft) this.send({ type: 'resume' });
        return this.setState(soft && turn && !turn.finished ? 'speaking' : 'listening');
      }
    }
    if (asked && decision) {
      this.heardAt = null;
      this.send({ type: 'transcript', text, messageId: null });
      this.approval = null;
      if (soft) this.send({ type: 'resume' });
      try {
        ai.decideTool(user.id, asked.messageId, asked.id, decision);
      } catch (e) {
        // Expired or decided meanwhile (R-21: it stayed "transcribing"): said, and the conversation goes on.
        this.send({ type: 'notice', message: `Die Freigabe ging nicht mehr: ${this.shown(e)}` });
        return this.setState(this.turn && !this.turn.finished && !this.turn.interrupted ? 'thinking' : 'listening');
      }
      return this.setState('thinking');
    }
    // "Bitte?", "Was?" to the question: it is asked again instead of ending the waiting answer.
    if (asked && !echo && /\?\s*$/.test(text) && (text.match(/\p{L}+/gu) ?? []).length <= 2) {
      this.heardAt = null;
      this.send({ type: 'transcript', text, messageId: null });
      if (soft) {
        this.send({ type: 'resume' });
        return this.setState(turn && !turn.finished ? 'speaking' : 'listening');
      }
      asked.ask();
      return this.setState('thinking');
    }
    if (soft) {
      // Nothing, "mhm", the AI's own voice through the echo cancellation, or a stray English word: it plays on.
      if (!text || echo || isBackchannel(text) || (looksEnglish(text, this.language) && text.split(/\s+/).length <= 3)) {
        this.send({ type: 'resume' });
        return this.setState(turn && !turn.finished ? 'speaking' : 'listening');
      }
      // Words: the answer ends where it was heard, and they are the next question.
      if (turn && !turn.interrupted) await this.interrupt(soft.seq, soft.ms);
      this.send({ type: 'cut' });
    }
    // Anything else: the waiting answer ends (its tool is not run), cut where it was heard.
    if (waiting && this.turn && !this.turn.finished) await this.interrupt(this.heardAt?.seq ?? -1, this.heardAt?.ms ?? 0);
    this.heardAt = null;
    if (!text) {
      this.send({ type: 'transcript', text: '', messageId: null });
      return this.setState(working && this.turn === working ? 'thinking' : 'listening');
    }
    // Spoken on soon after a breath (nothing of the answer heard yet): one question, not two (beta.5, L-36). The
    // started answer and its question go, and both halves are asked together.
    if (working && this.turn === working && working.mergeable && !working.finished && this.speechAt - working.started < this.service.mergeMs && !STOP_WORDS.test(text) && !isNo(text)) {
      await this.discard(working);
      text = `${working.question} ${text}`;
      this.send({ type: 'merged', text });
      return this.proceed({ text, prosody, frames, noteInput, ui, started, sttMs });
    }
    if (working && this.turn === working && !working.finished) {
      // "Stopp", "Nein", "Warte" end it; anything else is asked once the answer is there.
      if (!STOP_WORDS.test(text) && !isNo(text)) {
        // Asked later as it was said: the newest voice reading and note, the newest camera frames (L-55).
        const before = this.pending;
        this.pending = before
          ? { text: `${before.text} ${text}`, prosody: prosody ?? before.prosody, frames: [...before.frames, ...frames].slice(-LIVE_MAX_FRAMES), noteInput: noteInput ?? before.noteInput, ui: joinUi(before.ui, ui), started, sttMs: before.sttMs, mergeable: false }
          : { text, prosody, frames, noteInput, ui, started, sttMs, mergeable: false };
        this.send({ type: 'transcript', text, messageId: null });
        this.send({ type: 'notice', message: 'Kommt gleich dran – ich bin noch bei der Frage davor.' });
        return;
      }
      await this.interrupt(-1, 0);
    }
    // An unfinished sentence ("Kannst du im Internet mal äh nach"): a moment for the rest, then it is asked anyway.
    if (this.held) {
      text = `${this.held.text} ${text}`;
      ui = joinUi(this.held.ui, ui);
      this.held = null;
      this.send({ type: 'merged', text });
    }
    if (!soft && !waiting && sentenceOpen(text)) {
      this.held = { text, prosody, frames, noteInput, ui, started, sttMs };
      this.send({ type: 'transcript', text, messageId: null });
      this.holdOn(HOLD_MS);
      return this.setState('listening');
    }
    return this.proceed({ text, prosody, frames, noteInput, ui, started, sttMs });
  }

  /** The recognized text, cleaned and mended (vault names). */
  private recognized(raw: string): string {
    return mendTranscript(cleanTranscript(raw), this.service.vaultNames(this.user!));
  }

  /** What the recognition of a turn depends on besides the audio (its hints): a guess ahead must match it. */
  private aheadKey(): string {
    return `${this.language}\n${this.lastQuestion}`;
  }

  /**
   * The end-of-turn model called the end, the pause is not over yet (`pause`, 2.34, LL-5/LL-6): the utterance so far
   * is recognized now and, if the router will be asked, so is the router – without waiting. Not while a tool waits for
   * the OK or a sentence is held (the text is joined there, a yes is checked with care) or while an answer runs.
   * Nothing is answered or stored before `turn_end`.
   */
  private guessAhead() {
    const user = this.user;
    if (!user || !this.stt || !this.speaking || this.ahead || this.guessing || this.approval || this.held || (this.turn && !this.turn.finished && !this.turn.interrupted)) return;
    const pcm = Buffer.concat(this.utterance);
    if (pcmMs(pcm.length, LIVE_IN_RATE) < MIN_UTTERANCE_MS) return;
    const controller = new AbortController();
    const { signal } = controller;
    const guess: NonNullable<LiveSession['ahead']> = { controller, key: this.aheadKey(), bytes: pcm.length, text: Promise.resolve('') };
    this.guessing = true;
    guess.text = this.stt!.transcribe(pcm, { language: this.language, prompt: this.lastQuestion, signal }).then((raw) => {
      const text = this.recognized(raw);
      // The router's prompt as route() would build it now (an open sentence is held, not routed).
      const prompt = text && !signal.aborted && !sentenceOpen(text) ? this.routerPrompt(text) : null;
      if (prompt) {
        const out = this.service.ai.liveRouterAsk(user, this.router, ROUTER_PROMPT, prompt, AbortSignal.any([signal, AbortSignal.timeout(ROUTER_MS)]));
        out.catch(() => {});
        guess.route = { key: `${this.router}\n${prompt}`, out };
      }
      return text;
    });
    void guess.text.catch(() => {}).finally(() => (this.guessing = false));
    this.ahead = guess;
  }

  /** The user speaks on (or the guess no longer fits): what was worked out ahead goes. */
  private dropAhead() {
    this.ahead?.controller.abort();
    this.ahead = null;
  }

  /**
   * The user began to speak after the question for a tool's OK began to play (2.18.1, R-14): its audio had been sent
   * before the speech started, and where the client was when the utterance ended (or the voice was cut) lies in the
   * question, at least as far into it as the utterance is long. `at.bytes`: audio of the utterance up to that point.
   * Without that information it does not count.
   */
  private questionHeard(a: Approval, at: { seq: number; ms: number; bytes: number } | null): boolean {
    if (a.seq === null || a.audioAt === null || this.speechAt < a.audioAt || !at) return false;
    if (at.seq > a.seq) return true;
    return at.seq === a.seq && at.ms + PREROLL_MS >= pcmMs(at.bytes, LIVE_IN_RATE);
  }

  /** The held sentence is asked after `ms` unless the user goes on speaking. */
  private holdOn(ms: number) {
    if (this.heldTimer) clearTimeout(this.heldTimer);
    this.heldTimer = setTimeout(() => {
      this.heldTimer = null;
      const h = this.held;
      if (!h || this.speaking || this.ended) return;
      this.held = null;
      this.queue = this.queue.then(() => this.proceed(h)).catch((e) => this.fail(this.shown(e), false));
    }, ms);
    this.heldTimer.unref?.();
  }

  /** A started answer whose question was only the first half of one: it goes without a trace (L-36). */
  private async discard(turn: Turn) {
    turn.interrupted = true;
    turn.controller.abort();
    if (turn.answerId) this.service.ai.stop(this.user!.id, turn.answerId);
    await turn.done.catch(() => {});
    if (this.recent.at(-1)?.q === turn.question) this.recent.pop();
    if (turn.answerId) this.leaf = this.service.ai.liveDiscard(this.user!.id, turn.answerId);
    if (this.turn === turn) this.turn = null;
  }

  /** A question that was understood: the hints, the camera, the note, and off to the model. */
  private async proceed(q: Question) {
    let { text } = q;
    const { prosody, frames, noteInput, ui, started, sttMs } = q;
    const user = this.user!;
    const { ai } = this.service;
    const v = ai.settings().voice;
    // Only "mhm" while nothing runs: no question for the model.
    if (isBackchannel(text) && !this.leaf) {
      this.send({ type: 'transcript', text, messageId: null });
      return this.setState('listening');
    }
    this.lastQuestion = text;
    const live: AiLiveTurn = {};
    if (looksEnglish(text, this.language)) live.foreign = true;
    // Values changed in views on the screen (2.20): a silent note with the question, never spoken or shown.
    if (ui?.trim()) live.ui = ui.trim().slice(0, LIVE_UI_NOTE_MAX);
    if (v.prosody && prosody) {
      const tone = describeProsody(prosody);
      if (tone) live.tone = tone.text;
    }
    // Camera: the chat model sees the frames itself, or a vision helper describes them.
    const attachments: string[] = [];
    const pictures = frames.map(frameBytes).filter((f): f is { data: Buffer; ext: string } => !!f);
    if (pictures.length) {
      live.camera = true;
      if (ai.modelSees(user, this.modelId)) {
        const max = Math.max(1, ai.settings().files.maxPerMessage);
        for (const [i, f] of pictures.slice(-max).entries()) {
          try {
            attachments.push((await ai.upload(user, `kamera-${i + 1}.${f.ext}`, f.data)).id);
          } catch (e) {
            this.fail(`Kamerabild: ${this.shown(e)}`, false);
            break;
          }
        }
      } else if (v.visionModel && ai.visionModel(user, v.visionModel)) {
        this.send({ type: 'tool', phase: 'look', label: 'Schaut hin' });
        try {
          live.seen = await ai.describeFrames(user, v.visionModel, pictures.map((f) => ({ mime: f.ext === 'jpg' ? 'image/jpeg' : `image/${f.ext}`, base64: f.data.toString('base64') })), text);
        } catch (e) {
          this.fail(`Bild-Helfer: ${this.shown(e)}`, false);
        }
      } else this.fail('Das Modell kann keine Bilder sehen. Im Admin unter „Live-Modus“ einen Bild-Helfer wählen.', false);
    }
    // The note open in the vault (and a selection): read with the user's rights, like a typed question's (beta.5).
    let context: AiNoteContext | undefined;
    if (noteInput) {
      try {
        context = await this.service.noteContext(user, this.sessionId, noteInput);
      } catch (e) {
        this.send({ type: 'notice', message: `Die Notiz geht nicht mit: ${this.shown(e)}` });
      }
    }
    this.ask(user, text, attachments, live, started, sttMs, context, undefined, q.mergeable ?? true);
  }

  /** Asks the chat model (the normal Ask AI path) and speaks the answer. */
  private ask(user: UserDTO, text: string, attachments: string[], live: AiLiveTurn, started: number, sttMs: number, context?: AiNoteContext, again?: string, mergeable = !again) {
    // A yes to the model's offer: the offer, for the OK of the tool it leads to (L-38). Not a question said while the
    // answer was still being worked out (`mergeable` false, L-31): nothing of that answer, so not its offer, had been
    // heard yet (review A′).
    const offered = this.recent.at(-1)?.a;
    // Not a hesitant one ("Ja, aber warte mal", R-15); what it covers is narrow anyway (consentCovers).
    const consent = !again && mergeable && offered && isYes(text) && !hesitant(text) && offersAction(offered) ? offered : undefined;
    const { ai } = this.service;
    const controller = new AbortController();
    // The conversation's tone until the model chooses one for this answer: a turn without `<ton>` (an action, a
    // lookup) keeps it instead of jumping (V-10).
    const turn: Turn = { controller, answerId: null, pieces: [], firstSeq: this.seq, interrupted: false, finished: false, answered: false, tone: this.pickTone(null), route: null, done: Promise.resolve(), started, timing: { sttMs, totalMs: 0 }, synthMs: 0, audioMs: 0, acted: false, lastEvent: Date.now(), lastAudio: Date.now(), question: text, mergeable, ...(consent ? { consent } : {}) };
    const since = () => Date.now() - started;
    let reasoningAt: number | null = null;
    this.turn = turn;
    this.turns++;
    this.ttsComeBack();
    // The model is asked for a tone only when the voice of this answer follows one (2.18.1, R-1): checked per question,
    // so after a fallback to the built-in voice the rule goes, and with the speech server back it returns.
    if (this.tts?.style) live.voiceStyle = true;
    else delete live.voiceStyle;
    turn.done = (async () => {
      let sent: ReturnType<AiService['send']> | ReturnType<AiService['regenerate']>;
      // With a router the words are shown at once (it takes up to ROUTER_MS before the question is sent).
      // `again`: the thorough model does what the fast one only announced (beta.5, L-44) – no new question.
      const early = !!again || (!!this.router && !this.routerDown);
      if (early) this.send({ type: 'transcript', text, messageId: null });
      const route = again ? this.decided(user, 'tool', this.modelId) : await this.route(user, text, controller.signal);
      if (turn.interrupted || this.ended) return;
      turn.route = route;
      try {
        // Thinking costs seconds to minutes before the first word: off in the live mode unless the admin says otherwise;
        // "auto": only a hard question the router handed to the chosen model.
        const mode = ai.settings().voice.thinking;
        // Switched in the conversation (beta.4): on for the chosen model's answers, never for the fast one's.
        const think =
          this.think !== null
            ? this.think && route?.decision !== 'simple'
            : mode === 'chat'
              ? route?.decision === 'simple'
                ? false
                : this.options.think
              : mode === 'auto' && route?.decision === 'hard' && !route.fallback;
        sent = again ? ai.regenerate(user, again, this.modelId) : ai.send(user, this.chatId, { ...this.options, think, parentId: this.leaf, content: text, attachments, modelId: route?.modelId ?? this.modelId, chatModelId: this.modelId, live, ...(context ? { context } : {}) });
      } catch (e) {
        if (!early) this.send({ type: 'transcript', text, messageId: null });
        this.fail(this.shown(e), false);
        // Back to listening (it stayed "transcribing" before).
        if (this.turn === turn) this.turn = null;
        this.setState('listening');
        return;
      }
      turn.answerId = sent.answer.id;
      this.leaf = sent.answer.id;
      const watch = this.watch(user, turn);
      if (!early) this.send({ type: 'transcript', text, messageId: sent.userMessage?.id ?? null });
      this.setState('thinking');
      // A speech output slower than real time (shared GPU): longer pieces, so the client has more to play at once.
      const chunker = new SentenceChunker(this.slowTts ? SLOW_CHUNKS : this.fastTts ? FAST_CHUNKS : undefined);
      const toneFilter = new ToneFilter();
      // Speech runs behind the text, in order; the next piece is synthesized while the one before is still being
      // sent (one ahead), so the time to its first audio does not leave a gap (L-10).
      let speech = Promise.resolve();
      const synthesized: Promise<void>[] = [];
      // A speech output slower than real time (it shares the GPU with the model, beta.5, L-43: ministral-3:8b next to
      // Qwen ran it 3× slower, with long holes): after the first piece, the rest waits until the model has written
      // its answer, then the speech output has the GPU to itself. A tool waiting for the OK releases it at once.
      let release!: () => void;
      const written = new Promise<void>((r) => (release = r));
      const holdBack = this.slowTts > 0;
      const speak = (piece: string, spokenOnly = false) => {
        const before = speech;
        const prev = synthesized.at(-2) ?? Promise.resolve();
        const ahead = holdBack && synthesized.length >= 1 && !spokenOnly ? Promise.all([prev, written]).then(() => undefined) : prev;
        let synthDone!: () => void;
        synthesized.push(new Promise<void>((r) => (synthDone = r)));
        speech = this.speakPiece(turn, piece, ahead, before, synthDone, spokenOnly);
      };
      // A tool waits for the OK: shown as a card and asked aloud after what was said so far ("Darf ich …? Sag einfach
      // ja oder nein."; for deleting, moving, overwriting or code: "Bitte bestätige das auf der Karte.").
      const askApproval = (approval: AiPendingApproval) => {
        this.send({ type: 'approval', messageId: sent.answer.id, approval });
        const question = approvalQuestion(approval);
        const waiting: Approval = {
          messageId: sent.answer.id,
          id: approval.id,
          question,
          card: needsCard(approval),
          seq: null,
          audioAt: null,
          piece: null,
          sent: 0,
          // Spoken only: not part of the stored answer when it is cut (L-33). Remembered which piece it is: a yes counts
          // only once it plays (R-14).
          ask: () => {
            if (turn.interrupted || this.ended || this.approval !== waiting) return;
            speak(question, true);
            const piece = turn.pieces.at(-1) ?? null;
            waiting.seq = piece?.seq ?? null;
            waiting.piece = piece;
            waiting.sent = 0;
            waiting.audioAt = null;
          },
        };
        this.approval = waiting;
        if (turn.interrupted) return;
        for (const piece of chunker.flush()) speak(piece);
        waiting.ask();
      };
      let toneRead = false;
      /** The tool call that waits (or is about to wait) for its OK. */
      let pendingCall: AiPendingApproval | null = null;
      let content = '';
      const events = sent.stream as AsyncGenerator<AiStreamEvent>;
      try {
        for (;;) {
          const next = await events.next();
          if (next.done) break;
          const ev = next.value;
          if (this.ended) {
            void events.return(undefined).catch(() => {});
            break;
          }
          turn.lastEvent = Date.now();
          if (ev.type === 'delta') {
            content += ev.text;
            if (turn.timing.firstTokenMs === undefined && ev.text.trim()) {
              turn.timing.firstTokenMs = since();
              if (reasoningAt !== null) turn.timing.thinkMs = Date.now() - reasoningAt;
            }
            if (turn.interrupted) continue;
            // The tone the model chose (`<ton>` at the start) is not shown or spoken; it goes to the voice.
            const text = toneFilter.push(ev.text);
            if (toneFilter.tone && !toneRead) {
              toneRead = true;
              turn.tone = this.pickTone(toneFilter.tone);
            }
            if (!text) continue;
            this.send({ type: 'answer_delta', text, messageId: sent.answer.id });
            for (const piece of chunker.push(text)) speak(piece);
          } else if (ev.type === 'reasoning') {
            reasoningAt ??= Date.now();
            if (!turn.interrupted) this.send({ type: 'reasoning', messageId: sent.answer.id, text: ev.text });
          } else if (ev.type === 'tool') {
            turn.acted = true;
            if (!turn.interrupted) this.send({ type: 'step', messageId: sent.answer.id, step: ev.step });
          } else if (ev.type === 'sources') {
            turn.acted = true;
            this.send({ type: 'sources', messageId: sent.answer.id, sources: ev.sources });
          } else if (ev.type === 'status' && ev.phase === 'approval' && this.autoAllow?.messageId === sent.answer.id) {
            // The call starts waiting for its OK right after this event (once the next one is asked for): the spoken
            // yes decides it then, after pending microtasks (L-54; before, it was retried every 20 ms). Is it not
            // waiting after all, the user is asked as usual.
            const auto = this.autoAllow;
            const approval = pendingCall;
            setImmediate(() => {
              if (this.autoAllow !== auto) return;
              this.autoAllow = null;
              if (turn.interrupted || this.ended) return;
              try {
                ai.decideTool(user.id, auto.messageId, auto.id, 'allow');
              } catch {
                if (approval) askApproval(approval);
              }
            });
          } else if (ev.type === 'status' && !turn.interrupted) {
            const phase = ev.phase === 'search' || ev.phase === 'query' ? 'search' : ev.phase === 'fetch' ? 'read' : ev.phase === 'run' ? 'run' : ev.phase === 'tool' ? 'tool' : null;
            if (phase) turn.acted = true;
            if (phase) this.send({ type: 'tool', phase, label: ev.tool ?? phase, ...(ev.queries?.length ? { queries: ev.queries } : {}) });
          } else if (ev.type === 'approval') {
            if (ev.approval) release();
            // The user just said yes to exactly this ("Soll ich den Vault Urlaub anlegen?" – "Ja"): that yes is the
            // OK, no second question (beta.5, L-38). Only for creating the offered vault or note.
            pendingCall = ev.approval;
            if (ev.approval && turn.consent && consentCovers(turn.consent, ev.approval)) {
              turn.consent = undefined;
              // The tool starts waiting for the OK only after this event: decided with the status event that follows.
              this.autoAllow = { messageId: sent.answer.id, id: ev.approval.id };
              continue;
            }
            if (ev.approval) askApproval(ev.approval);
            else {
              this.send({ type: 'approval', messageId: sent.answer.id, approval: null });
              this.approval = null;
            }
          }
          else if (ev.type === 'memory') this.send({ type: 'memory', items: ev.items.map((m) => m.content) });
          else if (ev.type === 'title') this.send({ type: 'title', title: ev.title });
          else if (ev.type === 'done') {
            if (!turn.interrupted) {
              const rest = toneFilter.flush();
              if (rest) for (const piece of chunker.push(rest)) speak(piece);
              for (const piece of chunker.flush()) speak(piece);
            }
            content = ev.message.content;
            turn.meta = answerMeta(ev.message);
            turn.content = content;
            turn.answered = true;
            break;
          } else if (ev.type === 'error') {
            if (!turn.interrupted) this.fail(ev.message, false);
            if (ev.final) {
              turn.answered = true;
              break;
            }
          }
        }
      } catch (e) {
        if (!turn.interrupted) this.fail(this.shown(e), false);
      }
      // The answer is stored; its title, follow-up questions and memories take a while longer (up to 45 s each): read
      // on their own, the turn does not wait for them (X-1: speaking in that time cut the stored answer to "…").
      if (turn.answered) void this.tail(events);
      release();
      clearInterval(watch);
      await speech;
      if (this.approval?.messageId === sent.answer.id) this.approval = null;
      if (this.autoAllow?.messageId === sent.answer.id) this.autoAllow = null;
      if (turn.audioMs >= 2000) this.noteTtsSpeed(turn);
      // Nothing to say (e.g. a model that only thought until its limit): say so instead of silence.
      if (!turn.interrupted && !this.ended && !content.trim() && !turn.pieces.length) this.fail('Das Modell hat keine Antwort gegeben.', false);
      turn.timing.totalMs = since();
      // Said it did something no tool did (L-11): pointed out in the details, the text stays as it was.
      const unbacked = !turn.interrupted && !turn.acted && claimsAction(content);
      ai.liveAnswerMeta(user.id, sent.answer.id, { timing: turn.timing, ...(turn.route ? { route: turn.route } : {}), ...(unbacked ? { unbacked } : {}) });
      if (content.trim()) {
        this.recent.push({ q: text, a: content.trim(), modelId: route?.modelId ?? this.modelId });
        if (this.recent.length > 3) this.recent.shift();
      }
      this.send({ type: 'timing', messageId: sent.answer.id, timing: turn.timing });
      if (!turn.interrupted && !this.ended) {
        // Kept until the next turn: the client plays on, and an interruption still cuts the stored answer.
        turn.finished = true;
        this.send({ type: 'answer_done', messageId: sent.answer.id, content, interrupted: false, ...(turn.meta ? { meta: turn.meta } : {}), ...(unbacked ? { unbacked } : {}) });
        this.setState('listening');
      }
      // The fast model only announced what it would do (also after its nudge): the thorough one does it, once, as
      // another answer to the same question (beta.5, L-44: gemma4:e2b created a note in 2 of 3 tries).
      const fast = this.router;
      if (unbacked && !again && !turn.interrupted && !this.ended && fast && turn.route?.decision === 'simple' && turn.route.modelId === fast) {
        this.send({ type: 'notice', message: `${ai.modelName(user, fast)} hat es nur angekündigt – ${ai.modelName(user, this.modelId)} übernimmt.` });
        this.ask(user, text, [], live, Date.now(), 0, context, sent.answer.id);
        return;
      }
      // Said while it worked (beta.5, L-31): asked now, instead of throwing the work away – with its voice reading,
      // camera frames and note (L-55), in turn with the client's messages.
      const next = this.pending;
      this.pending = null;
      if (next && !this.ended)
        this.queue = this.queue
          .then(() => {
            if (this.ended) return;
            // Another answer started meanwhile (a question understood just as this one ended): it waits for that one,
            // so two answers never run at once (review A′).
            const other = this.turn;
            if (other && other !== turn && !other.finished && !other.interrupted) {
              this.pending = this.pending ? { ...next, text: `${next.text} ${this.pending.text}` } : next;
              return;
            }
            return this.proceed({ ...next, started: Date.now() });
          })
          .catch((e) => this.fail(this.shown(e), false));
    })();
  }

  /** The rest of an answer's stream after its `done` (X-1): the title and memories go to the client. */
  private async tail(events: AsyncGenerator<AiStreamEvent>) {
    try {
      for (;;) {
        const next = await events.next();
        if (next.done) return;
        const ev = next.value;
        if (ev.type === 'memory') this.send({ type: 'memory', items: ev.items.map((m) => m.content) });
        else if (ev.type === 'title') this.send({ type: 'title', title: ev.title });
      }
    } catch (e) {
      this.service.log('live: the end of an answer failed', errorDetail(e));
    }
  }

  /**
   * While an answer is worked out (beta.5): one short spoken note when nothing was heard for a while (a tool runs,
   * L-31: 25–54 s of silence with Claude and tools), a notice when the model gives no sign of life, and the end of
   * the turn when it stays silent (L-41: no token for 4 minutes while the GPU hung). Not while a tool waits for the OK.
   */
  private watch(user: UserDTO, turn: Turn): NodeJS.Timeout {
    const { ai } = this.service;
    let notes = 0;
    let lastNote = 0;
    let slowSaid = false;
    const timer = setInterval(() => {
      if (turn.finished || turn.interrupted || this.ended || this.turn !== turn || this.approval) return;
      const now = Date.now();
      const silent = now - Math.max(turn.lastAudio, lastNote);
      // One note after a long silence, no more (2.18.1, R-4: up to three in a row sounded restless); "deep" only for a
      // question the fast model called hard.
      if (silent >= this.service.workNoteMs && notes < 1) {
        notes++;
        lastNote = now;
        this.send({ type: 'filler', kind: turn.acted ? 'tool' : turn.route?.decision === 'hard' ? 'deep' : 'think' });
      }
      const quiet = now - turn.lastEvent;
      if (quiet >= this.service.slowModelMs && !slowSaid) {
        slowSaid = true;
        this.send({ type: 'notice', message: 'Das Modell braucht ungewöhnlich lange …' });
      }
      if (quiet >= this.service.deadModelMs) {
        clearInterval(timer);
        turn.interrupted = true;
        turn.controller.abort();
        if (turn.answerId) ai.stop(user.id, turn.answerId);
        this.fail(`Das Modell antwortet nicht (seit ${Math.round(quiet / 1000)} s keine Daten) – frag gern noch einmal.`, false);
        if (this.turn === turn) this.turn = null;
        this.setState('listening');
      }
    }, 500);
    timer.unref?.();
    return timer;
  }

  /** A decision without asking the router: said to the client like one. */
  private decided(user: UserDTO, decision: AiLiveRoute['decision'], modelId: string): AiLiveRoute {
    const route: AiLiveRoute = { decision, modelId, ms: 0 };
    if (this.turn) this.turn.timing.routeMs = 0;
    this.send({ type: 'route', route, modelName: this.service.ai.modelName(user, route.modelId) });
    return route;
  }

  /**
   * The router's prompt for a question it is asked about, or null when it is not asked: no router, a rule decides
   * (route()), or it rests. One place for these rules, for route() and for the guess in a pause (LL-5).
   */
  private routerPrompt(text: string): string | null {
    if (!this.router || this.routerDown) return null;
    const last = this.recent.at(-1);
    if ((last && isYes(text) && offersAction(last.a)) || asksForAction(text) || quickChat(text)) return null;
    // After two late decisions the router rests for a few questions, then gets a new chance (it stayed off, L-26).
    if (this.turns < this.routerRestUntil) return null;
    const context = this.recent.map((r) => `Nutzer: ${r.q.slice(0, 300)}\nAssistent: ${r.a.slice(0, 300)}`).join('\n');
    return `${context ? `Bisheriges Gespräch:\n${context}\n\n` : ''}Neue Frage: ${text.slice(0, 1000)}\n\nEin Wort:`;
  }

  /**
   * The router (beta.3, rules of beta.5): the fast model answers what is simple, also single tool steps (look
   * something up, read or create a note) when it may use tools; the chosen model what needs thought or several
   * steps. Small talk and a yes to an offer need no question to the router. Null without a router.
   */
  private async route(user: UserDTO, text: string, signal: AbortSignal): Promise<AiLiveRoute | null> {
    const { ai } = this.service;
    const router = this.router;
    if (!router || this.routerDown) return null;
    const turn = this.turn;
    const started = Date.now();
    const decided = (decision: AiLiveRoute['decision'], modelId: string) => this.decided(user, decision, modelId);
    const last = this.recent.at(-1);
    // A yes to an offer ("Soll ich …?"): the model that made it does it (it went to the big one every time, L-26).
    if (last && isYes(text) && offersAction(last.a)) return last.modelId === router ? decided('simple', router) : decided('tool', this.modelId);
    // A request for an action: one step the fast model does with its tools, several steps the chosen one (L-27).
    if (asksForAction(text)) return !multiStep(text) && this.fastTools && ai.mayUseTools(router) ? decided('simple', router) : decided('tool', this.modelId);
    // Small talk, thanks, a short reply: no need to ask.
    if (quickChat(text)) return decided('simple', router);
    const prompt = this.routerPrompt(text);
    if (!prompt) return null;
    // Asked already in the pause before the turn's end (LL-5): the same router and prompt, so its answer counts.
    const pre = this.taken?.key === `${router}\n${prompt}` ? this.taken.out : null;
    this.taken = null;
    let route: AiLiveRoute;
    try {
      const out = await (pre ?? ai.liveRouterAsk(user, router, ROUTER_PROMPT, prompt, AbortSignal.any([signal, AbortSignal.timeout(ROUTER_MS)])));
      // The question was dropped while the guessed router answer was awaited (it does not follow the turn's signal).
      if (signal.aborted) return null;
      const decision = routeDecision(out);
      route = { decision, modelId: decision === 'simple' ? router : this.modelId, ms: Date.now() - started };
      this.routerLate = 0;
    } catch (e) {
      if (signal.aborted) return null;
      const timedOut = (e as Error).name === 'TimeoutError' || Date.now() - started >= ROUTER_MS;
      if (timedOut && ++this.routerLate >= 2) {
        // Twice too late (e.g. both models do not fit on the GPU, every question loads them again): it only costs
        // time. It rests for the next questions and is asked again after that.
        this.routerLate = 0;
        this.routerRestUntil = this.turns + ROUTER_REST + 1;
        this.send({ type: 'notice', message: `Das schnelle Modell ist zu langsam (über ${ROUTER_MS / 1000} s) – die nächsten Fragen beantwortet das ausführliche Modell direkt.` });
      }
      if (!timedOut) {
        // Broken (not usable, server down): the chosen model answers for the rest of the conversation.
        this.routerDown = true;
        this.service.log('live: the router failed', errorDetail(e));
        this.send({ type: 'notice', message: `Das schnelle Modell antwortet nicht (${errorText(e)}) – das ausführliche Modell übernimmt.` });
      }
      route = { decision: 'hard', modelId: this.modelId, ms: Date.now() - started, fallback: true, fallbackReason: timedOut ? 'late' : 'error' };
    }
    if (turn) turn.timing.routeMs = route.ms;
    this.send({ type: 'route', route, modelName: ai.modelName(user, route.modelId) });
    return route;
  }

  /**
   * One piece of the answer: synthesized once `ahead` settles (the piece two before is synthesized, so at most one
   * runs ahead), sent once `before` settles (the piece before is sent) – audio that comes earlier waits here.
   */
  private async speakPiece(turn: Turn, text: string, ahead: Promise<void>, before: Promise<void>, synthDone: () => void, spokenOnly = false) {
    const v = this.service.ai.settings().voice;
    const seq = this.seq++;
    // Spoken only (the question for a tool's OK): not part of what the answer says when it is cut.
    const piece = { seq, text: spokenOnly ? '' : text, ms: 0 };
    turn.pieces.push(piece);
    let bytes = 0;
    let sending = false;
    const held: Buffer[] = [];
    const out = (pcm: Buffer) => {
      if (turn.interrupted || this.ended) return;
      if (this.state !== 'speaking') this.setState('speaking');
      turn.timing.firstAudioMs ??= Date.now() - turn.started;
      turn.lastAudio = Date.now();
      // The question for a tool's OK reaches the user from now on (R-14).
      if (spokenOnly && this.approval?.seq === seq) {
        this.approval.audioAt ??= Date.now();
        this.approval.sent += pcm.length;
      }
      for (let i = 0; i < pcm.length; i += FRAME_BYTES) this.peer.sendAudio(seq, pcm.subarray(i, i + FRAME_BYTES));
    };
    const go = before.then(() => {
      if (turn.interrupted || this.ended) return;
      this.send({ type: 'segment', seq, text });
      sending = true;
      for (const pcm of held.splice(0)) out(pcm);
    });
    try {
      await ahead;
      if (turn.interrupted || this.ended) return;
      const started = Date.now();
      for (let attempt = 0; ; attempt++) {
        const tts = this.tts!;
        try {
          for await (const pcm of tts.synthesize(text, { voice: this.voice, speed: v.speed, tone: turn.tone ?? undefined, language: this.language, signal: turn.controller.signal, idleMs: this.service.ttsIdleMs })) {
            if (turn.interrupted || this.ended) break;
            // Far more audio than the text can take: the speech model runs away (L-47). The rest is noise; the
            // stream ends so that the speech server (one generation at a time) is free for the next piece.
            if (pcmMs(bytes + pcm.length) > maxSpeechMs(text, v.speed)) {
              this.service.log('live: speech ran away and was cut', text.slice(0, 80));
              break;
            }
            if (sending) out(pcm);
            else held.push(pcm);
            bytes += pcm.length;
          }
          break;
        } catch (e) {
          if (turn.interrupted || this.ended) break;
          // Another piece (or a clip) may have switched to the built-in voice meanwhile: then this one uses it too.
          if (attempt === 0 && bytes === 0 && (this.tts !== tts || this.takeOver('tts', e))) continue;
          if (e instanceof SpeechError) this.service.log('live: speech output failed', speechErrorText(e, true));
          this.fail(this.shown(e), false);
          break;
        }
      }
      if (bytes) {
        turn.synthMs += Date.now() - started;
        turn.audioMs += pcmMs(bytes);
        if (this.ttsBack && this.tts?.kind === 'server') {
          // The speech server is back: said once, and the clips in its voice again.
          this.ttsBack = false;
          this.send({ type: 'notice', message: 'Die Sprachausgabe ist wieder da.' });
          const s = this.service.ai.settings().voice;
          if (s.fillers || s.backchannels) void this.sendClips(s.fillers, s.backchannels);
        }
      }
    } finally {
      synthDone();
      await go;
    }
    piece.ms = pcmMs(bytes);
    if (sending && !this.ended) this.send({ type: 'segment_end', seq, ms: piece.ms });
  }

  /**
   * The tone the voice takes (2.18.1, V-1, V-10): with voice.tone `calm` the model's tone, clamped onto the calm
   * palette, holds for the conversation until the model chooses another – also back to "ruhig" (before, a cheerful
   * start stayed for the whole conversation). Null (no `<ton>` in this answer): the conversation's tone so far.
   * With `neutral` none: the voice speaks calmly.
   */
  private pickTone(tone: string | null): string | null {
    if (this.service.ai.settings().voice.tone !== 'calm') return null;
    if (tone !== null) this.voiceTone = clampTone(tone);
    return this.voiceTone;
  }

  /** The speech output's real-time factor of this answer; slower than real time twice: longer pieces and a notice. */
  private noteTtsSpeed(turn: Turn) {
    const factor = turn.synthMs / turn.audioMs;
    turn.timing.ttsFactor = Math.round(factor * 100) / 100;
    this.fastTts = factor < 0.7;
    if (factor <= 1) {
      this.slowTts = 0;
      return;
    }
    this.slowTts++;
    if (this.slowTts >= 2 && !this.slowNoticed) {
      this.slowNoticed = true;
      // Named (beta.5, L-43): with ministral-3:8b next to the fast model and Qwen on 16 GB it ran 3× slower than real time.
      const main = this.user ? this.service.ai.modelName(this.user, turn.route?.modelId ?? this.modelId) : '';
      this.send({ type: 'notice', message: `Die Sprachausgabe ist langsamer als Echtzeit${main ? ` – teilt sie sich die GPU mit ${main}? Ein kleineres Modell für Gespräche hilft` : ''}. Es kann stocken.` });
    }
  }

  private setState(state: LiveState) {
    if (this.state === state || this.ended) return;
    this.state = state;
    this.send({ type: 'state', state });
  }

  private send(msg: LiveServerMessage) {
    if (!this.ended) this.peer.send(msg);
  }

  /** An error for the user (errorText); what was left out of it goes to the server log (X-9). */
  private shown(e: unknown): string {
    const text = errorText(e);
    const detail = errorDetail(e);
    // A speech error is logged where it happens, with the speech server's words.
    if (detail !== text && !(e instanceof SpeechError)) this.service.log('live: error', detail);
    return text;
  }

  private fail(message: string, fatal: boolean) {
    if (this.ended) return;
    this.send({ type: 'error', message, fatal });
    if (fatal) this.end(message);
  }

  /**
   * Closes the session (stops a running answer; what was said so far stays in the chat). `drop`: the connection goes
   * at once, without waiting for the client's close handshake (server shutdown, N-13).
   */
  end(reason: string, code = 4000, drop = false) {
    if (this.ended) return;
    this.service.open.delete(this);
    if (code !== 1000) this.send({ type: 'error', message: reason, fatal: true });
    this.ended = true;
    for (const release of this.holds) release();
    this.holds = [];
    for (const t of this.timers) clearTimeout(t);
    const turn = this.turn;
    if (turn && !turn.finished) {
      turn.interrupted = true;
      turn.controller.abort();
      if (turn.answerId && this.user && !turn.answered) this.service.ai.stop(this.user.id, turn.answerId);
    }
    if (this.heldTimer) clearTimeout(this.heldTimer);
    this.heldTimer = null;
    this.dropAhead();
    this.taken?.controller.abort();
    this.taken = null;
    if (this.user && this.service.sessions.get(this.user.id) === this) this.service.sessions.delete(this.user.id);
    try {
      this.peer.close(code, reason.slice(0, 120));
      if (drop) this.peer.terminate?.();
    } catch {
      // already closed
    }
  }

  /** The socket went away. */
  closed() {
    this.end('Verbindung getrennt', 1000);
  }
}

/**
 * The recognition heard the AI's own voice (through the echo cancellation, beta.5, L-32): most of its words are in
 * what the AI just said.
 */
export function echoOf(heard: string, said: string): boolean {
  const words = (t: string) => t.toLowerCase().match(/\p{L}{2,}/gu) ?? [];
  const h = words(heard);
  if (!h.length) return false;
  const s = new Set(words(said));
  return h.filter((w) => s.has(w)).length / h.length >= 0.6;
}

/**
 * An echo of the AI's voice while a tool waits for the OK (2.18.1, R-13): several words are compared with everything it
 * said, one or two words only with the question itself – a short "Ja" or "Ja, gerne" said into the question is the user's
 * (when it began to play is checked apart, R-14). The question's own "Sag einfach ja oder nein" counts only for an
 * utterance that began while it played (`duringHint`, review M1′): then a lone "Ja" may be its echo.
 */
export function echoed(heard: string, said: string, question: string, inHint = false): boolean {
  const asked = inHint ? question : question.replace(APPROVAL_VOICE_HINT, '');
  const words = heard.match(/\p{L}{2,}/gu) ?? [];
  return words.length >= 3 ? echoOf(heard, `${said} ${asked}`) : echoOf(heard, asked);
}

/**
 * The utterance began while the end of the question for the OK ("Sag einfach ja oder nein.") was playing, or just
 * after it (review M1′, R-13): its "ja" may have come back through the microphone. Only audio already sent can echo;
 * where the hint begins is estimated from its share of the text, and while the question is still being made anything
 * sent may be it. Unknown where the utterance began: no (the yes does not count then anyway, questionHeard). A "Ja"
 * into the question before its hint stays the user's. So does one that goes on after the voice ended (2.18.1:
 * `aloneMs`, the client's measure of voiced audio once nothing of the voice and its echo tail could be heard): an echo
 * ends with the voice – a "Ja" begun in the last moments of the hint and said on after it is the user's answer.
 * `at.bytes`: audio of the utterance up to the point `at` (where the client was).
 */
export function duringHint(a: Pick<Approval, 'seq' | 'question' | 'piece' | 'sent'>, at: { seq: number; ms: number; bytes: number } | null, aloneMs = 0): boolean {
  if (a.seq === null || !at || at.seq !== a.seq || !a.question.endsWith(APPROVAL_VOICE_HINT)) return false;
  if (aloneMs >= ALONE_MS) return false;
  const begun = at.ms + PREROLL_MS - pcmMs(at.bytes, LIVE_IN_RATE);
  const sent = pcmMs(a.sent);
  if (begun >= sent + ECHO_TAIL_MS) return false;
  if (!a.piece?.ms) return true;
  return begun >= sent * (1 - APPROVAL_VOICE_HINT.length / a.question.length) - ECHO_TAIL_MS;
}

/** A tool call waiting for the user's OK, and the spoken question for it. */
interface Approval {
  messageId: string;
  id: string;
  /** What the voice asks. */
  question: string;
  /** Deleting, moving, overwriting, code: only the card allows it (R-15). */
  card: boolean;
  /** Seq of the piece that asks, and when its audio was first sent (null: not yet; R-14). */
  seq: number | null;
  audioAt: number | null;
  /** That piece (`ms`: its length, 0 while it is still being made) and the bytes of its audio sent so far. */
  piece: { ms: number } | null;
  sent: number;
  /** Asks (again) aloud. */
  ask: () => void;
}

/**
 * A spoken yes to the model's offer covers the OK of the tool it leads to (beta.5, L-38) – only to create what was
 * offered: a new vault or a new note whose name the offer says. Deleting, overwriting, moving, code: asked as always.
 */
export function consentCovers(offer: string, p: AiPendingApproval): boolean {
  const said = offer.toLowerCase();
  const named = (name: string | undefined) => !!name && name.trim().length >= 2 && said.includes(name.trim().toLowerCase());
  if (p.change || p.code || p.run) return false;
  if (p.newVault) return named(p.newVault) && /\b(anleg|erstell|neu)/.test(said);
  if (p.note && p.note.mode === 'create') return named((p.note.path.split('/').pop() ?? '').replace(/\.md$/i, '')) && /\b(anleg|erstell|notiz|neu)/.test(said);
  return false;
}

/**
 * The longest speech a text can plausibly take (ms; beta.5, L-47). Qwen3-TTS sometimes goes on and on after a short
 * text ("Hm." gave 8 s), and its server makes one generation at a time – one that runs away holds up all others.
 */
export function maxSpeechMs(text: string, speed = 1): number {
  return (1500 + text.length * 150) / Math.max(0.5, speed);
}

/** A question that was understood, on its way to the model. */
interface Question {
  text: string;
  prosody: LiveProsody | null;
  frames: string[];
  noteInput?: AiNoteContextInput;
  /** Values changed in views since the last question (2.20). */
  ui?: string;
  started: number;
  sttMs: number;
  /** Words soon after may be its second half (false: asked by Vault later, e.g. said during earlier work; L-46). */
  mergeable?: boolean;
}

/** Notes on changed views of two merged questions: both, the newer last, within the limit. */
export function joinUi(a?: string, b?: string): string | undefined {
  const all = [a, b].filter((x): x is string => !!x?.trim()).join(' · ');
  return all ? all.slice(-LIVE_UI_NOTE_MAX) : undefined;
}

/** Loudness (RMS, 0–1) of PCM16 chunks from byte `from` on (0 when there is nothing). */
export function rms16(chunks: Buffer[], from: number): number {
  let skip = from;
  let sum = 0;
  let n = 0;
  for (const c of chunks) {
    const start = Math.min(c.length, skip);
    skip -= start;
    for (let i = start - (start % 2); i + 1 < c.length; i += 2) {
      const v = c.readInt16LE(i) / 32768;
      sum += v * v;
      n++;
    }
  }
  return n ? Math.sqrt(sum / n) : 0;
}

/**
 * The sentence sounds unfinished (beta.5, L-36): it ends on "und", "äh", "nach" … (the recognition often adds a full
 * stop anyway). Not a question with its question mark.
 */
export function sentenceOpen(text: string): boolean {
  const t = text.trim();
  if (!t || /\?$/.test(t)) return false;
  if (soundsUnfinished(t)) return true;
  // The end by a loop (`/[.!…]+$/` is quadratic on a long run of dots).
  const last = trimEndOf(t.toLowerCase(), '.!…').split(/\s+/).pop() ?? '';
  return /^(und|oder|aber|weil|dass|denn|wenn|also|äh|ähm|ehm|öhm|sondern|sowie|nach|mit|für|von|zum|zur|über)$/.test(last);
}

/** What an answer cost, for the details. */
function answerMeta(m: { modelId: string | null; modelName: string | null; tokensIn: number | null; tokensOut: number | null; durationMs: number | null; reasoningMs: number | null }): LiveAnswerMeta {
  return { modelId: m.modelId, modelName: m.modelName, tokensIn: m.tokensIn, tokensOut: m.tokensOut, durationMs: m.durationMs, reasoningMs: m.reasoningMs };
}

/**
 * An error as the user sees it (2.18.1, X-9): without credentials in addresses, query strings, tokens, keys or absolute
 * paths (safeErrorText); a speech server's own words (`SpeechError.detail`) never. The whole error goes to the log.
 */
export function errorText(e: unknown): string {
  return safeErrorText(e);
}

/** The whole error for the server log (with what a speech server said). */
function errorDetail(e: unknown): string {
  if (e instanceof SpeechError) return speechErrorText(e, true);
  return e instanceof Error ? e.message : String(e);
}
