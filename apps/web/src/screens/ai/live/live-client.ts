import { create } from 'zustand';
import { LIVE_CLIP_SEQ, prosodyLabel, speakableText, t, type AiLiveRoute, type AiNoteContextInput, type AiLiveTiming, type AiPendingApproval, type AiSource, type AiThoughtItem, type AiToolDecision, type LiveAnswerMeta, type LiveServerMessage } from '@vault/shared';
import { api } from '../../../lib/connection';
import { navigate } from '../../../lib/router';
import { settingsNow, updateSettings } from '../../../lib/settings';
import { clearLiveUiNotes, takeLiveUiNote } from './live-ui-note';
import { composerOptions, keepComposerFor, openChat, refreshChat, reloadChats, useAi } from '../store';
import { setVoiceLevel, type StatusMode } from '../status-galaxy';
import { AudioEngine } from './audio';
import { Camera } from './camera';
import { ProsodyMeter } from './prosody';
import { TURN_DEFAULTS, TurnTaker, type TurnAction } from './turn';
import type { WorkerIn, WorkerOut } from './live-worker';

/**
 * The live voice mode in the browser (2.18 beta): listens all the time (also while the AI speaks), finds the start
 * and end of the user's turns, measures the tone of the voice, sends the speech and camera frames to the server
 * (WS /live) and plays the answer piece by piece. Fillers and backchannels are clips the server spoke once.
 */

export type LivePhase = StatusMode | 'look' | 'connecting' | 'error';

export interface LiveView {
  open: boolean;
  phase: LivePhase;
  /** What was said, to read along (beta.5, L-30): the user's words and the AI's pieces, the one playing marked. */
  lines: LiveLine[];
  /** Seq of the AI's piece playing now (null: none). */
  playing: number | null;
  /** Where the conversation shows (beta.5): full screen, or in the vault's AI panel next to the note. */
  dock: 'full' | 'panel';
  /** Tone of the last utterance ("ruhig", "aufgeregt" …). */
  tone: string | null;
  /** A passing note (error, memory) shown for a while. */
  note: { text: string; error: boolean } | null;
  camera: boolean;
  /** Front camera (shown mirrored) or back camera. */
  facing: 'user' | 'environment';
  captions: boolean;
  muted: boolean;
  chatId: string | null;
  title: string;
  approval: { messageId: string; approval: AiPendingApproval } | null;
  startedAt: number;
  /** Who answers the current question after the router (beta.3; null without router). */
  answerer: { name: string; decision: 'simple' | 'hard' | 'tool'; fallback: boolean } | null;
  /** The turns of this conversation for the details (beta.3): thoughts, tools, tokens, times. */
  turns: LiveTurnView[];
  /** The details are open. */
  details: boolean;
  /** The models of the conversation (beta.4): the thorough one and the fast one (null: none). */
  models: { main: { id: string; name: string }; router: { id: string; name: string } | null; fastTools: boolean } | null;
  /** Thinking switched in the conversation (null: as the admin set it). */
  think: boolean | null;
  /** The sheet with models, thinking and tools is open (beta.4). */
  panel: 'settings' | null;
  /** How long a pause ends the user's turn in this conversation (beta.5, L-36). */
  pause: 'short' | 'normal' | 'long';
}

/** A line to read along: the user's words, or one piece of the AI's answer (`cut`: not heard, interrupted). */
export interface LiveLine {
  key: string;
  who: 'user' | 'ai';
  text: string;
  seq?: number;
  cut?: boolean;
}

/** Lines kept to read along. */
const MAX_LINES = 120;

/** One question and its answer, as the details show it. */
export interface LiveTurnView {
  key: number;
  question: string;
  messageId: string | null;
  answer: string;
  /** Thoughts, searches and tool steps in the order they came. */
  items: AiThoughtItem[];
  sources: AiSource[];
  route: (AiLiveRoute & { modelName: string }) | null;
  meta: LiveAnswerMeta | null;
  timing: AiLiveTiming | null;
  /**
   * Measured here (2.34, LL-1), in ms: silence from the last voiced frame until the turn ended, from it until the
   * answer's voice is heard, and the end-of-turn model's last probability.
   */
  heard?: LiveHeard;
  /** The voice ran dry while it spoke this answer (beta.4). */
  dropouts?: number;
  /** The answer says it did something, but no tool ran (beta.4, L-11). */
  unbacked?: boolean;
  running: boolean;
  interrupted: boolean;
}

export interface LiveHeard {
  endMs: number;
  voiceMs: number;
  turnProb?: number;
}

/** A voice later than this after the question is not measured as its answer (LL-1). */
const MAX_VOICE_MS = 60_000;

/** Turns kept for the details. */
const MAX_TURNS = 30;
let nextTurnKey = 1;

type ClipKind = 'think' | 'tool' | 'backchannel' | 'deep';

const INITIAL: LiveView = { open: false, phase: 'connecting', lines: [], playing: null, dock: 'full', tone: null, note: null, camera: false, facing: 'user', captions: true, muted: false, chatId: null, title: '', approval: null, startedAt: 0, answerer: null, turns: [], details: false, models: null, think: null, panel: null, pause: 'normal' };
export const useLive = create<LiveView>(() => ({ ...INITIAL }));
const set = (p: Partial<LiveView>) => useLive.setState(p);

let session: LiveSession | null = null;

/**
 * The overlay closing a moment after an error (the note stays readable). Kept here, not in the session, so a new
 * start cancels it: otherwise it would hide the new conversation while its microphone runs (L-53).
 */
let hideTimer: number | null = null;

function cancelHide() {
  if (hideTimer !== null) window.clearTimeout(hideTimer);
  hideTimer = null;
}

export function liveRunning() {
  return !!session;
}

export interface LiveStart {
  chatId: string | null;
  modelId: string | null;
  temporary: boolean;
  /** In the vault's AI panel (beta.5): the conversation stays there, next to the note. */
  dock?: 'full' | 'panel';
  /** The note open in the vault and a selection, asked at the end of each spoken question. */
  context?: () => AiNoteContextInput | undefined;
}

export async function startLive(opts: LiveStart) {
  if (session) return;
  cancelHide();
  const prefs = settingsNow().ai;
  const pause = prefs.liveEndPause || useAi.getState().config?.live?.endPause || 'normal';
  set({ ...INITIAL, open: true, dock: opts.dock ?? 'full', pause, captions: prefs.liveCaptions !== false, startedAt: Date.now(), title: useAi.getState().chat?.title ?? '' });
  // The own session, not the module's: ended while it started and started again, a late failure of this one must
  // not end the new one.
  const s = new LiveSession(opts);
  session = s;
  await s.start().catch((e) => {
    s.fail((e as Error).message || t('Live-Modus konnte nicht starten'));
  });
}

export function endLive() {
  if (session) return session.close();
  // After an error the overlay waits a moment before it closes: ending it then closes it at once.
  cancelHide();
  if (useLive.getState().open) set({ open: false });
}

/** How long a pause ends the user's turn, for this conversation (beta.5, L-36). */
export function setLivePause(pause: 'short' | 'normal' | 'long') {
  set({ pause });
  session?.setPause(pause);
}

/** Full screen or back into the vault's AI panel (beta.5). */
export function setLiveDock(dock: 'full' | 'panel') {
  set({ dock });
}

/** A line to read along; a piece of the AI's answer once per seq. */
function addLine(line: Omit<LiveLine, 'key'>) {
  const lines = useLive.getState().lines;
  if (line.seq !== undefined && lines.some((l) => l.seq === line.seq)) return;
  set({ lines: [...lines, { ...line, key: line.seq !== undefined ? `s${line.seq}` : `u${Date.now()}-${lines.length}` }].slice(-MAX_LINES) });
}

/** The AI's pieces after the one heard last were not heard (an interruption). */
function cutLines(seqs: number[], heardSeq: number) {
  const idx = seqs.indexOf(heardSeq);
  const cut = new Set(seqs.slice(idx + 1));
  if (!cut.size) return;
  set({ lines: useLive.getState().lines.map((l) => (l.seq !== undefined && cut.has(l.seq) ? { ...l, cut: true } : l)), playing: null });
}

/** Stops the AI's voice where it is (a tap, R-12): like talking into it, but no turn of the user starts. */
export function stopSpeaking() {
  session?.stopSpeaking();
}

export function toggleMute() {
  session?.setMuted(!useLive.getState().muted);
}

export async function toggleCamera() {
  await session?.toggleCamera();
}

export async function flipCamera() {
  await session?.flipCamera();
}

export function toggleDetails(open = !useLive.getState().details) {
  set({ details: open, ...(open ? { panel: null } : {}) });
}

/** Opens or closes the sheet with models, thinking and tools (beta.4). */
export function toggleLivePanel(panel: LiveView['panel']) {
  set({ panel: useLive.getState().panel === panel ? null : panel, ...(panel ? { details: false } : {}) });
}

/** Another thorough or fast model for this conversation ('' = no fast one), from the next question on. */
export function setLiveModels(patch: { modelId?: string; routerModelId?: string; fastTools?: boolean }) {
  session?.update(patch);
}

/** Thinking in this conversation (null: as the admin set it). */
export function setLiveThink(think: boolean | null) {
  set({ think });
  session?.update({ think });
}

export function toggleCaptions() {
  const on = !useLive.getState().captions;
  set({ captions: on });
  updateSettings({ ai: { liveCaptions: on } });
}

/** The camera preview (null when off). */
export function liveVideo(): HTMLVideoElement | null {
  return session?.camera.on ? session.camera.video : null;
}

export async function decideLiveApproval(decision: AiToolDecision) {
  const a = useLive.getState().approval;
  if (!a) return;
  set({ approval: null });
  await api.decideAiTool(a.messageId, a.approval.id, decision).catch(() => {});
}

/** Called every animation frame by the overlay: the loudness for the galaxy, the phase while audio plays. */
export function liveTick() {
  session?.tick();
}

const NOTE_MS = 4500;

/**
 * A filler plays when the first audio of the answer takes longer than this after the user's turn (ms). Shorter
 * pauses are normal in a conversation; a filler right away sounds hasty (R-4).
 */
const FILLER_DELAY_MS = 1300;

/**
 * The AI's voice can still come back through the microphone this long after it stopped: the room, the echo
 * cancellation and the frame on its way through the voice detector (2.18.1). Speech later than that is the user's.
 */
const ECHO_GRACE_MS = 250;

/** Events that count as a user gesture, also for a finger on iOS (R-19): they may resume the audio context. */
const TAP_EVENTS = ['touchend', 'click', 'keydown'] as const;

class LiveSession {
  private engine = new AudioEngine();
  readonly camera = new Camera();
  private worker: Worker | null = null;
  private ws: WebSocket | null = null;
  private turn: TurnTaker;
  private meter = new ProsodyMeter();
  private turnModel = false;
  private preroll: Float32Array[] = [];
  private utterance: Float32Array[] = [];
  /** Voiced ms of the open utterance after the AI's voice had died away (`turn_end.aloneMs`, 2.18.1). */
  private aloneMs = 0;
  private pending: Float32Array[] = [];
  /** When each pending frame came from the microphone (performance.now()). */
  private pendingAt: number[] = [];
  private checkId = 0;
  /** The last voiced frame of the open utterance came at (2.34, LL-1). */
  private lastVoiceAt = 0;
  /** The end-of-turn model's last probability in the open utterance. */
  private turnProb: number | undefined;
  /** The turn whose answer's voice is awaited (LL-1): its question is the next new turn after `turn_end`. */
  private voiceMark: { voiceAt: number; endMs: number; turnProb?: number; key: number | null } | null = null;
  private serverState: string = 'listening';
  private segments = new Map<number, string>();
  private answerText = '';
  private turnSeqs: number[] = [];
  private gotAudio = false;
  /**
   * An answer is being spoken: from its first audio until answer_done. Gaps between its pieces count as speaking
   * (no "thinking" in between, and the echo protection stays on; L-13).
   */
  private answerOpen = false;
  private fillerTimer: number | null = null;
  /** A short utterance into the voice waits for the server's word (`resume`/`cut`); then the voice comes back anyway. */
  private softTimer: number | null = null;
  /** A filler of the client played in this turn already: at most one per turn (R-4). */
  private fillerPlayed = false;
  /** The answer being written now (its deltas, thoughts and steps came last; R-17). */
  private answeringId: string | null = null;
  /** The screen stays on during a call (R-12). */
  private wakeLock: WakeLockSentinel | null = null;
  /** A request for the wake lock is under way (two visibility changes must not take two locks). */
  private locking = false;
  private clips: Record<ClipKind, AudioBuffer[]> = { think: [], tool: [], backchannel: [], deep: [] };
  private clipParts = new Map<number, { kind: ClipKind; parts: Int16Array[] }>();
  private lastClip: AudioBuffer | null = null;
  private noteTimer: number | null = null;
  private closed = false;
  private config = useAi.getState().config?.live ?? null;
  /** Ends the watch on the input's switches (tools, web search, MCP), which the conversation follows (beta.4). */
  private unwatch: (() => void) | null = null;

  constructor(private readonly opts: LiveStart) {
    this.turn = new TurnTaker(() => this.turnModel);
    this.turn.setPause(useLive.getState().pause);
  }

  async start() {
    // Microphone and camera exist only in a secure context (HTTPS, localhost, the native app).
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) throw new Error(t('Der Live-Modus braucht HTTPS (oder localhost), sonst gibt der Browser das Mikrofon nicht frei.'));
    try {
      await this.engine.start((samples) => this.onFrame(samples));
    } catch (e) {
      if (this.closed) return this.engine.close();
      const name = (e as DOMException)?.name;
      throw new Error(name === 'NotAllowedError' ? t('Kein Zugriff auf das Mikrofon') : name === 'NotFoundError' ? t('Kein Mikrofon gefunden') : (e as Error).message);
    }
    // Ended while the browser asked for the microphone: let it go again and open nothing (no worker, no socket).
    if (this.closed) return this.engine.close();
    this.engine.onMicLost = () => void this.micLost();
    document.addEventListener('visibilitychange', this.onVisibility);
    window.addEventListener('pagehide', this.onPageHide);
    // A touch counts as a user gesture only at its end (pointerdown of a finger does not unlock audio on iOS).
    for (const type of TAP_EVENTS) window.addEventListener(type, this.onTap, true);
    void this.lockScreen();
    this.worker = new Worker(new URL('./live-worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (e: MessageEvent<WorkerOut>) => this.onWorker(e.data);
    this.worker.onerror = () => this.note(t('Spracherkennung im Browser nicht verfügbar'), true);
    const ws = new WebSocket(api.liveUrl);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onopen = () => this.send({ type: 'hello', token: api.syncToken, chatId: this.opts.chatId, modelId: this.opts.modelId, temporary: this.opts.temporary, voice: settingsNow().ai.liveVoice || undefined, language: document.documentElement.lang || undefined, options: composerOptions(this.opts.modelId) });
    ws.onmessage = (e) => (typeof e.data === 'string' ? this.onMessage(JSON.parse(e.data) as LiveServerMessage) : this.onAudio(e.data as ArrayBuffer));
    // The switches of the input are those of the conversation: changed in the overlay (or the input), the next
    // question uses them.
    this.unwatch = useAi.subscribe((s, prev) => {
      if (s.webSearch !== prev.webSearch || s.toolsOverride !== prev.toolsOverride || s.mcpOverride !== prev.mcpOverride) this.update({ options: composerOptions(useLive.getState().models?.main.id ?? this.opts.modelId) });
    });
    ws.onclose = () => {
      if (!this.closed) this.fail(t('Verbindung zum Server getrennt'));
    };
  }

  private send(m: unknown) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
  }

  /**
   * Changes made before the server named the conversation's models (2.25.1): the socket was not open yet and the change
   * was dropped – the sheet showed the choice, the answers came from the old model. Kept and sent once the models are in.
   */
  private early: Record<string, unknown> | null = null;

  /** Models, switches or thinking changed in the conversation (beta.4). */
  update(patch: { modelId?: string; routerModelId?: string; fastTools?: boolean; options?: ReturnType<typeof composerOptions>; think?: boolean | null }) {
    if (!this.modelsIn) return void (this.early = { ...this.early, ...patch });
    this.send({ type: 'update', ...patch });
  }
  private modelsIn = false;

  private sendAudio(frame: Float32Array) {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    const pcm = new Int16Array(frame.length);
    for (let i = 0; i < frame.length; i++) pcm[i] = Math.max(-32768, Math.min(32767, Math.round(frame[i] * 32767)));
    this.ws.send(pcm.buffer);
  }

  /* ---------------- microphone → VAD → turns ---------------- */

  private onFrame(samples: Float32Array) {
    if (!this.worker || this.closed) return;
    this.pending.push(samples);
    this.pendingAt.push(performance.now());
    // The worker gets a copy (the frame is still needed here).
    this.worker.postMessage({ type: 'frame', samples: samples.slice() } satisfies WorkerIn);
  }

  private onWorker(m: WorkerOut) {
    if (this.closed) return;
    if (m.type === 'vad') {
      const frame = this.pending.shift();
      const at = this.pendingAt.shift() ?? performance.now();
      if (frame && !this.engine.muted) this.process(frame, m.prob, at);
    } else if (m.type === 'ready') {
      this.turnModel = m.turnModel;
    } else if (m.type === 'turn') {
      if (m.id === this.checkId) {
        this.turnProb = m.prob;
        this.act(this.turn.turnResult(m.complete));
      }
    } else if (m.type === 'turn_error') {
      this.turnProb = undefined;
      this.turn.turnModelFailed();
    } else if (m.type === 'error') this.fail(m.message);
  }

  private process(frame: Float32Array, prob: number, at: number) {
    this.preroll.push(frame);
    if (this.preroll.length > 10) this.preroll.shift();
    const wasActive = this.turn.active;
    const actions = this.turn.frame(prob, performance.now(), this.engine.speaking || this.answerOpen, !!this.config?.backchannels && settingsNow().ai.liveBackchannels !== false);
    if (this.turn.active && prob >= TURN_DEFAULTS.off) {
      // Speaking on after a pause: the end-of-turn model's word about that pause no longer counts.
      if (at - this.lastVoiceAt >= TURN_DEFAULTS.pauseMs) this.turnProb = undefined;
      this.lastVoiceAt = at;
    }
    if (wasActive && this.turn.active) {
      // Speech once the AI's voice and its echo had died away: the user's own (the server takes a "Ja" begun in the
      // last moments of the question for its echo otherwise, 2.18.1).
      if (prob >= TURN_DEFAULTS.off && this.engine.silentForMs() >= ECHO_GRACE_MS) this.aloneMs += TURN_DEFAULTS.frameMs;
      this.utterance.push(frame);
      this.meter.frame(frame, prob >= 0.35);
      this.sendAudio(frame);
    } else if (wasActive) {
      // The frame that ended the utterance still belongs to it (silence).
      this.meter.frame(frame, false);
    }
    this.act(actions);
  }

  private act(actions: TurnAction[]) {
    for (const a of actions) {
      switch (a.type) {
        case 'speech_start':
          this.engine.stopClip();
          this.clearFiller();
          this.send({ type: 'speech_start' });
          this.utterance = [...this.preroll];
          this.aloneMs = 0;
          this.turnProb = undefined;
          this.meter.reset();
          for (const f of this.preroll) {
            this.meter.frame(f, true);
            this.sendAudio(f);
          }
          break;
        case 'duck':
          this.engine.duck(true);
          break;
        case 'unduck':
          this.engine.duck(false);
          break;
        case 'barge_in':
          this.cutAnswer();
          break;
        case 'soft_end': {
          // A short utterance into the voice (beta.5, L-32): it stays ducked until the server knows what it was.
          const at = this.engine.position();
          this.send({ type: 'turn_end', prosody: null, frames: [], soft: { seq: at.playedSeq, ms: at.playedMs }, aloneMs: this.aloneMs });
          this.utterance = [];
          this.meter.reset();
          if (this.softTimer !== null) window.clearTimeout(this.softTimer);
          this.softTimer = window.setTimeout(() => this.resume(), 4000);
          break;
        }
        case 'discard':
          this.send({ type: 'discard' });
          this.utterance = [];
          this.meter.reset();
          // Only a noise: an answer that came meanwhile plays now (R-16).
          this.engine.hold(false);
          break;
        case 'check_turn': {
          const total = this.utterance.reduce((n, f) => n + f.length, 0);
          const audio = new Float32Array(total);
          let o = 0;
          for (const f of this.utterance) {
            audio.set(f, o);
            o += f.length;
          }
          this.worker?.postMessage({ type: 'turn', id: ++this.checkId, audio } satisfies WorkerIn, [audio.buffer]);
          break;
        }
        case 'turn_end':
          this.endTurn(a.early);
          break;
        case 'pause':
        case 'resume':
          this.send({ type: a.type });
          break;
        case 'backchannel':
          this.playClip('backchannel', 0.55);
          break;
      }
    }
  }

  private endTurn(early?: boolean) {
    // The answer before began while the user was still speaking (R-16): it was held, and the new words replace it.
    // The server learns how far it was heard (nothing, when it was held all along) before the new turn.
    if (this.answerOpen || this.engine.holding) this.cutAnswer();
    const prosody = this.config?.prosody !== false ? this.meter.finish() : null;
    const frames = this.camera.on ? this.camera.frames() : [];
    const context = this.opts.context?.();
    // Values changed in the cards of the sheet since the last question (2.20): a silent note for the model.
    const ui = takeLiveUiNote();
    this.send({ type: 'turn_end', prosody, frames, aloneMs: this.aloneMs, ...(context ? { context } : {}), ...(ui ? { ui } : {}), ...(early ? { early } : {}) });
    this.utterance = [];
    // From the user's last word to the AI's first one heard (LL-1): fillers do not count, only the answer's voice.
    if (this.lastVoiceAt) {
      this.voiceMark = { voiceAt: this.lastVoiceAt, endMs: Math.round(performance.now() - this.lastVoiceAt), turnProb: this.turnProb, key: null };
      this.engine.onVoice = this.onVoice;
    }
    if (prosody && settingsNow().ai.liveTone !== false) set({ tone: prosodyLabel(prosody) });
    this.answerText = '';
    this.turnSeqs = [];
    this.gotAudio = false;
    this.answerOpen = false;
    this.engine.playout.begin();
    this.fillerPlayed = false;
    set({ phase: frames.length ? 'look' : 'think', answerer: null });
    // Thinking takes a moment: a filler, so the silence does not feel like a dropped call.
    this.clearFiller();
    if (this.config?.fillers)
      this.fillerTimer = window.setTimeout(() => {
        this.fillerTimer = null;
        if (!this.gotAudio) this.playFiller('think');
      }, FILLER_DELAY_MS);
  }

  /**
   * The first piece of an answer is scheduled (LL-1): when it is the answer to the awaited turn, its times go into the
   * details. An answer before it (still being written when the user asked again, R-17) waits for the next piece.
   */
  private readonly onVoice = (heardAt: number) => {
    const mark = this.voiceMark;
    // Not for a voice long after the question (a turn that never got its own answer): no figure rather than a wrong one.
    if (!mark || heardAt - mark.voiceAt > MAX_VOICE_MS) return this.dropVoiceMark();
    const turns = useLive.getState().turns;
    const at = turns.findIndex((x) => x.key === mark.key);
    const cur = turns[at];
    if (!cur || !cur.messageId || cur.messageId !== this.answeringId) return void (this.engine.onVoice = this.onVoice);
    this.voiceMark = null;
    const heard: LiveHeard = { endMs: mark.endMs, voiceMs: Math.round(heardAt - mark.voiceAt), ...(mark.turnProb !== undefined ? { turnProb: mark.turnProb } : {}) };
    set({ turns: turns.map((x, i) => (i === at ? { ...x, heard } : x)) });
  };

  /** Nothing to measure any more (not understood, cut off). */
  private dropVoiceMark() {
    this.voiceMark = null;
    this.engine.onVoice = null;
  }

  /** The one filler of the client in this turn (R-4): none after the first, none once the answer is heard. */
  private playFiller(kind: ClipKind) {
    // Never into the user's words (R-16): a route or tool step may come while the user already speaks again.
    if (this.fillerPlayed || this.gotAudio || this.turn.active) return;
    this.clearFiller();
    if (this.playClip(this.clips[kind].length ? kind : 'think', 0.9)) this.fillerPlayed = true;
  }

  /** The answer stops where it was heard; the server cuts the stored answer there (barge-in, R-12, R-16). */
  private cutAnswer() {
    this.dropVoiceMark();
    this.answerOpen = false;
    const played = this.engine.stop();
    this.send({ type: 'interrupt', ...played });
    this.showCut(played.playedSeq);
    // Audio of these pieces still on its way (sent before the server heard of the cut) is dropped, not played again.
    this.turnSeqs = [];
  }

  /** The voice stops at a tap (R-12): the answer is cut where it was heard; only a filler is just silenced. */
  stopSpeaking() {
    if (this.closed) return;
    this.clearFiller();
    if (this.softTimer !== null) window.clearTimeout(this.softTimer);
    this.softTimer = null;
    if (this.answerOpen || this.engine.holding || this.engine.playingSeq !== null) this.cutAnswer();
    else this.engine.stopClip();
  }

  private clearFiller() {
    if (this.fillerTimer !== null) window.clearTimeout(this.fillerTimer);
    this.fillerTimer = null;
  }

  private playClip(kind: ClipKind, gain: number): boolean {
    const list = this.clips[kind].filter((c) => c !== this.lastClip);
    const pick = list[Math.floor(Math.random() * list.length)] ?? this.clips[kind][0];
    if (!pick || !this.engine.playClip(pick, gain)) return false;
    this.lastClip = pick;
    return true;
  }

  /* ---------------- server ---------------- */

  /**
   * Changes the turn of the message in the details. A message not seen yet belongs to the oldest question still
   * waiting for its answer – a question asked meanwhile waits behind it (R-17); without one, the newest turn.
   */
  private updateTurn(change: (turn: LiveTurnView) => Partial<LiveTurnView>, messageId?: string | null) {
    const turns = useLive.getState().turns;
    let at = messageId ? turns.findIndex((x) => x.messageId === messageId) : -1;
    if (at < 0) at = turns.findIndex((x) => x.running && !x.messageId);
    if (at < 0) at = turns.length - 1;
    const cur = turns[at];
    if (!cur) return;
    set({ turns: [...turns.slice(0, at), { ...cur, ...change(cur) }, ...turns.slice(at + 1)] });
  }

  private onMessage(m: LiveServerMessage) {
    if (this.closed) return;
    switch (m.type) {
      case 'models':
        set({ models: { main: m.main, router: m.router, fastTools: m.fastTools !== false } });
        if (!this.modelsIn) {
          this.modelsIn = true;
          const early = this.early;
          this.early = null;
          if (early) this.send({ type: 'update', ...early });
        }
        break;
      case 'ready':
        set({ chatId: m.chatId, phase: 'listen' });
        this.worker?.postMessage({
          type: 'init',
          turnModelUrl: m.turnModel ? api.url('/ai/live/turn-model') : null,
          headers: api.token ? { Authorization: `Bearer ${api.token}` } : {},
        } satisfies WorkerIn);
        if (useAi.getState().chat?.id !== m.chatId) {
          keepComposerFor(m.chatId);
          // In the vault's panel the conversation stays next to the note (it went to the AI view before, L-25).
          if (this.opts.dock === 'panel') void openChat(m.chatId);
          else navigate({ name: 'ai', chatId: m.chatId }, true);
        }
        void reloadChats();
        break;
      case 'state':
        this.serverState = m.state;
        if (m.state === 'listening') {
          // Nothing is being answered (an unfinished sentence held, only "mhm", a failure): no filler, and questions
          // without an answer so far wait no longer (R-4, R-17).
          this.clearFiller();
          this.answeringId = null;
          const turns = useLive.getState().turns;
          if (turns.some((x) => x.running && !x.messageId)) set({ turns: turns.map((x) => (x.running && !x.messageId ? { ...x, running: false } : x)) });
        }
        if (m.state === 'transcribing' && useLive.getState().phase !== 'look') set({ phase: 'read' });
        else if (m.state === 'thinking' && useLive.getState().phase !== 'look') set({ phase: 'think' });
        break;
      case 'clip':
        // A new set (after a fallback to the built-in voice) replaces the clips so far.
        if (m.seq === LIVE_CLIP_SEQ) this.clips = { think: [], tool: [], backchannel: [], deep: [] };
        this.clipParts.set(m.seq, { kind: m.kind, parts: [] });
        break;
      case 'filler':
        // Also between pieces of a long piece of work (beta.5, L-31), but never into the voice.
        if (this.config?.fillers && !this.engine.speaking && !this.turn.active) {
          this.clearFiller();
          if (this.playClip(this.clips[m.kind].length ? m.kind : 'think', 0.9)) this.fillerPlayed = true;
        }
        break;
      case 'clip_end': {
        const c = this.clipParts.get(m.seq);
        this.clipParts.delete(m.seq);
        if (!c) break;
        const total = c.parts.reduce((n, p) => n + p.length, 0);
        const pcm = new Int16Array(total);
        let o = 0;
        for (const p of c.parts) {
          pcm.set(p, o);
          o += p.length;
        }
        this.clips[c.kind].push(this.engine.clipBuffer(pcm));
        break;
      }
      case 'transcript':
        if (!m.text) {
          addLine({ who: 'user', text: t('(nicht verstanden)') });
          this.dropVoiceMark();
          this.clearFiller();
          set({ phase: 'listen' });
          break;
        }
        // The server holds an unfinished sentence and waits for the rest: no filler into it (R-4).
        if (this.serverState === 'listening') this.clearFiller();
        if (!this.sameQuestion(m.text)) {
          addLine({ who: 'user', text: m.text });
          const fresh: LiveTurnView = { key: nextTurnKey++, question: m.text, messageId: null, answer: '', items: [], sources: [], route: null, meta: null, timing: null, running: true, interrupted: false };
          if (this.voiceMark && this.voiceMark.key === null) this.voiceMark.key = fresh.key;
          // An answer still running keeps its turn: the new question waits behind it (R-17).
          set({ turns: [...useLive.getState().turns, fresh].slice(-MAX_TURNS) });
        }
        break;
      case 'answer_delta':
        this.answerText += m.text;
        this.answeringId = m.messageId;
        this.updateTurn((x) => ({ messageId: m.messageId, answer: x.answer + m.text }), m.messageId);
        break;
      case 'reasoning':
        this.updateTurn((x) => {
          const last = x.items.at(-1);
          const items = last?.kind === 'thought' ? [...x.items.slice(0, -1), { kind: 'thought' as const, text: last.text + m.text }] : [...x.items, { kind: 'thought' as const, text: m.text }];
          return { messageId: m.messageId, items };
        }, m.messageId);
        this.answeringId = m.messageId;
        break;
      case 'step':
        this.updateTurn((x) => {
          const i = x.items.findIndex((it) => it.kind === 'tool' && it.step.id === m.step.id);
          const item = { kind: 'tool' as const, step: m.step };
          return { messageId: m.messageId, items: i < 0 ? [...x.items, item] : x.items.map((it, k) => (k === i ? item : it)) };
        }, m.messageId);
        this.answeringId = m.messageId;
        break;
      case 'sources':
        this.updateTurn(() => ({ sources: m.sources }), m.messageId);
        break;
      case 'timing':
        this.updateTurn(() => ({ timing: m.timing, dropouts: this.engine.playout.underruns }), m.messageId);
        break;
      case 'route':
        // Routed before the answer's first word: the oldest question still waiting (R-17).
        this.updateTurn(() => ({ route: { ...m.route, modelName: m.modelName } }), null);
        set({ answerer: { name: m.modelName, decision: m.route.decision, fallback: !!m.route.fallback } });
        // A hard question for the bigger model: "let me think" at once instead of a plain "hm". A tool step says
        // "let me look" when it starts – not both (R-4).
        if (m.route.decision === 'hard' && this.config?.fillers) this.playFiller('deep');
        break;
      case 'segment':
        this.segments.set(m.seq, m.text);
        this.turnSeqs.push(m.seq);
        if (m.text.trim()) addLine({ who: 'ai', text: m.text, seq: m.seq });
        break;
      case 'segment_end':
        // The piece is complete: what was held back for it plays now.
        if (this.turnSeqs.includes(m.seq)) this.engine.flush();
        break;
      case 'tool':
        set({ phase: m.phase === 'look' ? 'look' : m.phase });
        if (m.queries?.length) this.updateTurn((x) => ({ items: [...x.items, { kind: 'search', queries: m.queries! }] }), this.answeringId);
        if (this.config?.fillers && m.phase !== 'look') this.playFiller('tool');
        break;
      case 'approval':
        set({
          approval: m.approval ? { messageId: m.messageId, approval: m.approval } : null,
          ...(m.approval ? { panel: null, details: false } : {}),
        });
        break;
      case 'resume':
        this.resume();
        break;
      case 'merged': {
        // The last question was the first half of this one (L-36): it and its started answer are gone; and the user
        // takes longer breaths than the pause allowed – wait longer from now on.
        const lines = useLive.getState().lines;
        const at = lines.map((l) => l.who).lastIndexOf('user');
        const turns = useLive.getState().turns;
        // Its turn goes too: still running, or never answered (no longer running after the server's "listening").
        const last = turns.at(-1);
        const drop = !!last && (last.running || (!last.messageId && !last.answer));
        set({ lines: at < 0 ? lines : lines.slice(0, at).concat(lines.slice(at + 1).filter((l) => l.who === 'user')), turns: drop ? turns.slice(0, -1) : turns });
        this.turn.longerPause();
        break;
      }
      case 'cut': {
        // Words into the voice: it stops where it was heard (the server cut the stored answer there).
        this.dropVoiceMark();
        if (this.softTimer !== null) window.clearTimeout(this.softTimer);
        this.softTimer = null;
        this.answerOpen = false;
        const played = this.engine.stop();
        this.showCut(played.playedSeq);
        this.engine.duck(false);
        break;
      }
      case 'answer_done':
        this.engine.flush();
        this.answerOpen = false;
        if (this.answeringId === m.messageId) this.answeringId = null;
        void this.refreshChat();
        this.updateTurn(() => ({ messageId: m.messageId, answer: speakableText(m.content), running: false, interrupted: m.interrupted, ...(m.meta ? { meta: m.meta } : {}), ...(m.unbacked ? { unbacked: true } : {}) }), m.messageId);
        if (m.unbacked) this.note(t('Hinweis: Dabei wurde nichts ausgeführt – das Modell hat kein Werkzeug aufgerufen.'), false);
        set({ playing: null });
        // Cut off by the server (the client did not interrupt): the pieces not in the stored text were not heard.
        if (m.interrupted) {
          const heard = speakableText(m.content);
          const cut = new Set(this.turnSeqs.filter((q) => !heard.includes((this.segments.get(q) ?? '').trim().slice(0, 24))));
          if (cut.size) set({ lines: useLive.getState().lines.map((l) => (l.seq !== undefined && cut.has(l.seq) ? { ...l, cut: true } : l)) });
        }
        break;
      case 'memory':
        this.note(`${t('Gemerkt')}: ${m.items.join(' · ')}`, false);
        break;
      case 'title':
        set({ title: m.title });
        void reloadChats();
        break;
      case 'notice':
        this.note(m.message, false);
        break;
      case 'error':
        if (m.fatal) this.fail(m.message);
        else this.note(m.message, true);
        break;
      default:
        break;
    }
  }

  private onAudio(data: ArrayBuffer) {
    if (data.byteLength < 6) return;
    const seq = new DataView(data).getUint32(0);
    const pcm = new Int16Array(data.slice(4));
    if (seq >= LIVE_CLIP_SEQ) {
      this.clipParts.get(seq)?.parts.push(pcm);
      return;
    }
    // A piece of an answer that was already cut off: drop it.
    if (!this.turnSeqs.includes(seq)) return;
    // The answer begins while the user is speaking (R-16): it waits until the turn is over – words replace it, a
    // noise lets it play.
    if (this.turn.active && !this.answerOpen && !this.engine.holding) this.engine.hold(true);
    this.gotAudio = true;
    this.answerOpen = true;
    this.clearFiller();
    this.engine.enqueue(seq, pcm);
  }

  private async refreshChat() {
    if (useAi.getState().chat?.id === useLive.getState().chatId) await refreshChat();
  }

  /** The short utterance was no interruption: the voice goes on at full volume. */
  private resume() {
    if (this.softTimer !== null) window.clearTimeout(this.softTimer);
    this.softTimer = null;
    this.engine.duck(false);
    this.engine.hold(false);
  }

  /** After an interruption: what was not heard is crossed out. */
  private showCut(playedSeq: number) {
    cutLines(this.turnSeqs, playedSeq);
  }

  /**
   * The question again, as the server asks it now – after an unfinished sentence was held, or queued behind the answer
   * before (with several queued, all of them in one): its turn is taken instead of a second one (R-17).
   */
  private sameQuestion(text: string): boolean {
    const turns = useLive.getState().turns;
    let k = turns.length;
    while (k > 0 && !turns[k - 1].messageId && !turns[k - 1].answer && !turns[k - 1].items.length) k--;
    for (let i = k; i < turns.length; i++) {
      if (turns.slice(i).map((x) => x.question).join(' ') !== text) continue;
      set({ turns: [...turns.slice(0, i), { ...turns[i], question: text, running: true }] });
      // The awaited voice answers the joined question (LL-1).
      if (this.voiceMark && this.voiceMark.key === null) this.voiceMark.key = turns[i].key;
      return true;
    }
    return false;
  }

  /* ---------------- device ---------------- */

  /** The microphone went away (R-19): any open turn is dropped, and it is asked for again once. */
  private async micLost() {
    if (this.closed) return;
    this.pending = [];
    this.pendingAt = [];
    this.preroll = [];
    this.worker?.postMessage({ type: 'reset' } satisfies WorkerIn);
    if (this.turn.active) {
      this.turn.reset();
      this.send({ type: 'discard' });
      this.engine.hold(false);
    }
    this.note(t('Mikrofon getrennt – wird neu verbunden …'), true);
    try {
      await this.engine.restartMic();
      if (!this.closed) this.note(t('Mikrofon wieder verbunden'), false);
    } catch {
      this.fail(t('Mikrofon getrennt'));
    }
  }

  /** Keeps the screen on during the call (R-12); without support or permission it simply stays off. */
  private async lockScreen() {
    if (this.closed || this.wakeLock || this.locking || document.visibilityState !== 'visible') return;
    this.locking = true;
    try {
      const lock = await navigator.wakeLock?.request('screen');
      if (!lock) return;
      if (this.closed) return void lock.release().catch(() => {});
      this.wakeLock = lock;
      // The browser lets it go when the page is hidden: asked again once it is visible.
      lock.addEventListener('release', () => {
        if (this.wakeLock === lock) this.wakeLock = null;
      });
    } catch {
      // not allowed (battery saver, no user gesture) – the call goes on
    } finally {
      this.locking = false;
    }
  }

  private readonly onVisibility = () => {
    if (document.visibilityState !== 'visible') return;
    this.engine.wake();
    void this.lockScreen();
  };

  /** The page goes away (closed, reloaded, left on iOS): the server hears "bye" instead of a lost connection. */
  private readonly onPageHide = () => this.close();

  /** iOS resumes a suspended audio context only after a tap. */
  private readonly onTap = () => this.engine.wake();

  /* ---------------- every frame ---------------- */

  tick() {
    if (this.closed || !this.engine.ctx) return;
    const { mic, ai } = this.engine.levels();
    const st = useLive.getState();
    if (st.phase === 'error') return;
    let phase = st.phase;
    if (st.muted) phase = 'muted';
    else if (this.engine.speaking || (this.answerOpen && phase === 'speak')) phase = 'speak';
    else if (phase === 'speak' || phase === 'muted') phase = this.serverState === 'listening' ? 'listen' : 'think';
    else if (this.serverState === 'listening' && phase !== 'connecting' && (phase === 'think' || phase === 'read' || phase === 'look' || phase === 'search' || phase === 'tool' || phase === 'run') && !this.fillerTimer && !this.engine.clipPlaying) phase = 'listen';
    setVoiceLevel(phase === 'speak' ? ai : mic);
    if (phase !== st.phase) set({ phase });
    // Reading along follows the piece being spoken (also reset back to null when finished/stopped, R7-L05).
    const playing = phase === 'speak' ? this.engine.playingSeq : null;
    if (playing !== st.playing) set({ playing });
  }

  setPause(pause: 'short' | 'normal' | 'long') {
    this.turn.setPause(pause);
  }

  setMuted(on: boolean) {
    this.engine.muted = on;
    if (on) {
      this.pending = [];
      this.pendingAt = [];
      this.preroll = [];
      this.utterance = [];
      this.worker?.postMessage({ type: 'reset' } satisfies WorkerIn);
      if (this.turn.active) {
        this.turn.reset();
        this.send({ type: 'discard' });
      }
      // Muted while the voice was ducked for a short utterance, or held for the user: back to full voice (R-18, R-16).
      if (this.softTimer !== null) window.clearTimeout(this.softTimer);
      this.softTimer = null;
      this.engine.duck(false);
      this.engine.hold(false);
    }
    set({ muted: on });
  }

  async toggleCamera() {
    try {
      if (this.camera.on) this.camera.stop();
      else await this.camera.start(settingsNow().ai.liveCamera === 'environment' ? 'environment' : 'user');
      set({ camera: this.camera.on, facing: this.camera.facing });
    } catch (e) {
      const name = (e as DOMException)?.name;
      this.note(name === 'NotAllowedError' ? t('Kein Zugriff auf die Kamera') : t('Kamera nicht verfügbar'), true);
    }
  }

  async flipCamera() {
    if (!this.camera.on) return;
    await this.camera.flip().catch(() => this.note(t('Kamera nicht verfügbar'), true));
    updateSettings({ ai: { liveCamera: this.camera.facing } });
    set({ camera: this.camera.on, facing: this.camera.facing });
  }

  note(text: string, error: boolean) {
    const note = { text, error };
    set({ note });
    if (this.noteTimer !== null) window.clearTimeout(this.noteTimer);
    // Only this note goes (a closed session's timer must not take the note of a new one).
    this.noteTimer = window.setTimeout(() => useLive.getState().note === note && set({ note: null }), NOTE_MS);
  }

  fail(message: string) {
    if (this.closed) return;
    set({ phase: 'error', panel: null, details: false });
    this.note(message, true);
    this.close(true);
  }

  close(keepNote = false) {
    if (this.closed) return;
    this.closed = true;
    clearLiveUiNotes();
    this.unwatch?.();
    this.send({ type: 'bye' });
    this.ws?.close();
    this.worker?.terminate();
    this.engine.close();
    this.camera.stop();
    this.clearFiller();
    // No timer of the closed session may act later (R-20).
    if (this.softTimer !== null) window.clearTimeout(this.softTimer);
    this.softTimer = null;
    if (this.noteTimer !== null) window.clearTimeout(this.noteTimer);
    this.noteTimer = null;
    document.removeEventListener('visibilitychange', this.onVisibility);
    window.removeEventListener('pagehide', this.onPageHide);
    for (const type of TAP_EVENTS) window.removeEventListener(type, this.onTap, true);
    void this.wakeLock?.release().catch(() => {});
    this.wakeLock = null;
    setVoiceLevel(0);
    if (session === this) session = null;
    void this.refreshChat();
    void reloadChats();
    // An error stays readable for a moment before the overlay closes – unless a new conversation started meanwhile.
    cancelHide();
    if (keepNote)
      hideTimer = window.setTimeout(() => {
        hideTimer = null;
        if (!session) set({ open: false });
      }, NOTE_MS);
    else set({ open: false });
  }
}
