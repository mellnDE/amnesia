import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The live client without browser: the microphone, the worker and the socket are stand-ins. Checked here: the life
// cycle of the overlay (L-53 and the start that is ended while the browser asks for the microphone), and the
// conversation's handling of fillers, interruptions, turns, muting and timers (Runde 2, R-4 … R-20).

/** The microphone starts of the sessions, resolved or rejected from outside. */
const mics = vi.hoisted(() => [] as { resolve: () => void; reject: (e: Error) => void; close: ReturnType<typeof vi.fn> }[]);

/** The audio engine of the newest session and what the turn-taker answers to the next frame. */
const ctl = vi.hoisted(() => ({
  engine: null as null | Record<string, any>,
  onFrame: null as null | ((s: Float32Array) => void),
  turnActive: false,
  nextActions: [] as unknown[],
  live: null as null | Record<string, unknown>,
  clipsMade: [] as object[],
}));

vi.mock('../src/lib/connection', () => ({ api: { liveUrl: 'ws://test/live', syncToken: 't', decideAiTool: vi.fn() } }));
vi.mock('../src/lib/router', () => ({ navigate: vi.fn() }));
vi.mock('../src/lib/settings', () => ({ settingsNow: () => ({ ai: {} }), updateSettings: vi.fn() }));
vi.mock('../src/screens/ai/store', () => ({
  useAi: { getState: () => ({ config: ctl.live ? { live: ctl.live } : null, chat: null }), subscribe: () => () => {} },
  composerOptions: () => ({}),
  keepComposerFor: vi.fn(),
  openChat: vi.fn(),
  refreshChat: vi.fn(async () => {}),
  reloadChats: vi.fn(async () => {}),
}));
vi.mock('../src/screens/ai/status-galaxy', () => ({ setVoiceLevel: vi.fn() }));
vi.mock('../src/screens/ai/live/audio', () => ({
  AudioEngine: class {
    close = vi.fn();
    duck = vi.fn();
    hold = vi.fn((on: boolean) => {
      this.holding = on;
    });
    stop = vi.fn(() => {
      this.holding = false;
      return { playedSeq: 1, playedMs: 420 };
    });
    position = vi.fn(() => ({ playedSeq: 1, playedMs: 420 }));
    /** How long the AI's voice has been silent (ms). */
    silentForMs = vi.fn(() => Infinity);
    playClip = vi.fn(() => true);
    stopClip = vi.fn();
    enqueue = vi.fn();
    flush = vi.fn();
    wake = vi.fn();
    restartMic = vi.fn(async () => {});
    clipBuffer = () => {
      const b = {};
      ctl.clipsMade.push(b);
      return b;
    };
    holding = false;
    speaking = false;
    playingSeq: number | null = null;
    muted = false;
    onMicLost: (() => void) | null = null;
    playout = { begin() {}, underruns: 0 };
    constructor() {
      ctl.engine = this;
    }
    start(onFrame: (s: Float32Array) => void) {
      ctl.onFrame = onFrame;
      return new Promise<void>((resolve, reject) => mics.push({ resolve, reject, close: this.close }));
    }
  },
}));
vi.mock('../src/screens/ai/live/camera', () => ({ Camera: class { on = false; facing = 'user'; stop() {} } }));
vi.mock('../src/screens/ai/live/prosody', () => ({ ProsodyMeter: class { frame() {} reset() {} finish() { return null; } } }));
vi.mock('../src/screens/ai/live/turn', () => ({
  TURN_DEFAULTS: { frameMs: 32, off: 0.35 },
  TurnTaker: class {
    get active() {
      return ctl.turnActive;
    }
    setPause() {}
    longerPause() {}
    turnResult() {
      return [];
    }
    turnModelFailed() {}
    reset() {
      ctl.turnActive = false;
    }
    frame() {
      const a = ctl.nextActions;
      ctl.nextActions = [];
      return a;
    }
  },
}));

/** A socket that opens only when told to; `close` fires `onclose` like a real one. */
class FakeSocket {
  static OPEN = 1;
  static sockets: FakeSocket[] = [];
  readyState = 0;
  binaryType = '';
  sent: unknown[] = [];
  onclose: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  constructor() {
    FakeSocket.sockets.push(this);
  }
  send(data: unknown) {
    if (typeof data === 'string') this.sent.push(JSON.parse(data));
  }
  close() {
    this.onclose?.();
  }
}

class FakeWorker {
  static last: FakeWorker | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  constructor() {
    FakeWorker.last = this;
  }
  postMessage() {}
  terminate() {}
}

/** Listeners of the window and the document (pagehide, visibilitychange, pointerdown). */
const listeners = new Map<string, Set<() => void>>();
const on = (type: string, fn: () => void) => listeners.set(type, (listeners.get(type) ?? new Set()).add(fn));
const off = (type: string, fn: () => void) => listeners.get(type)?.delete(fn);
const fire = (type: string) => [...(listeners.get(type) ?? [])].forEach((fn) => fn());
const wakeLock = { request: vi.fn(async () => ({ release: vi.fn(async () => {}), addEventListener() {} })) };

vi.stubGlobal('window', globalThis);
vi.stubGlobal('addEventListener', on);
vi.stubGlobal('removeEventListener', off);
vi.stubGlobal('isSecureContext', true);
vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: () => {} }, wakeLock });
vi.stubGlobal('document', { documentElement: { lang: 'de' }, visibilityState: 'visible', addEventListener: on, removeEventListener: off });
vi.stubGlobal('WebSocket', FakeSocket);
vi.stubGlobal('Worker', FakeWorker);

const { endLive, liveRunning, startLive, stopSpeaking, toggleMute, useLive } = await import('../src/screens/ai/live/live-client');
const { LIVE_CLIP_SEQ } = await import('@vault/shared');

const opts = { chatId: null, modelId: null, temporary: false };
/** Lets the promise chain of a start run. */
const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  mics.length = 0;
  FakeSocket.sockets.length = 0;
  ctl.turnActive = false;
  ctl.nextActions = [];
  ctl.live = null;
  ctl.clipsMade.length = 0;
});

afterEach(async () => {
  endLive();
  await flush();
  vi.useRealTimers();
});

describe('live overlay after an error (L-53)', () => {
  it('stays readable for a moment, then closes', async () => {
    void startLive(opts);
    mics[0].reject(Object.assign(new Error('nope'), { name: 'NotAllowedError' }));
    await flush();
    expect(liveRunning()).toBe(false);
    expect(useLive.getState()).toMatchObject({ open: true, note: { error: true } });
    await vi.advanceTimersByTimeAsync(4600);
    expect(useLive.getState().open).toBe(false);
  });

  it('a conversation started meanwhile stays visible', async () => {
    void startLive(opts);
    mics[0].reject(new Error('broken'));
    await flush();
    void startLive(opts);
    mics[1].resolve();
    await flush();
    expect(liveRunning()).toBe(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(useLive.getState().open).toBe(true);
    expect(liveRunning()).toBe(true);
  });

  it('ending it after the error closes it at once', async () => {
    void startLive(opts);
    mics[0].reject(new Error('broken'));
    await flush();
    endLive();
    expect(useLive.getState().open).toBe(false);
  });

  it('a lost connection closes the overlay later, not a new conversation', async () => {
    void startLive(opts);
    mics[0].resolve();
    await flush();
    FakeSocket.sockets[0].close();
    expect(liveRunning()).toBe(false);
    void startLive(opts);
    await vi.advanceTimersByTimeAsync(5000);
    expect(useLive.getState().open).toBe(true);
  });
});

describe('ended while the browser asks for the microphone', () => {
  it('lets the microphone go and opens no socket', async () => {
    void startLive(opts);
    endLive();
    expect(useLive.getState().open).toBe(false);
    const closes = mics[0].close.mock.calls.length;
    mics[0].resolve();
    await flush();
    // Closed again after the start: the stream the browser handed over late is stopped too.
    expect(mics[0].close.mock.calls.length).toBeGreaterThan(closes);
    expect(FakeSocket.sockets).toHaveLength(0);
  });

  it('a late failure of the old start does not end the new conversation', async () => {
    void startLive(opts);
    endLive();
    void startLive(opts);
    mics[1].resolve();
    await flush();
    mics[0].reject(new Error('closed context'));
    await flush();
    expect(liveRunning()).toBe(true);
    expect(useLive.getState()).toMatchObject({ open: true, note: null });
  });
});

/* ---------------- the conversation (Runde 2) ---------------- */

/** A started conversation with an open socket and the clips think, deep and tool. */
async function call(live: Record<string, unknown> = { fillers: true }) {
  ctl.live = live;
  void startLive(opts);
  mics[0].resolve();
  await flush();
  const ws = FakeSocket.sockets[0];
  ws.readyState = 1;
  const engine = ctl.engine!;
  const msg = (m: Record<string, unknown>) => ws.onmessage!({ data: JSON.stringify(m) });
  const clips: Record<string, object> = {};
  for (const [i, kind] of ['think', 'deep', 'tool'].entries()) {
    msg({ type: 'clip', seq: LIVE_CLIP_SEQ + i, kind, text: kind });
    msg({ type: 'clip_end', seq: LIVE_CLIP_SEQ + i });
    clips[kind] = ctl.clipsMade.at(-1)!;
  }
  /** The turn-taker answers the next microphone frame with these actions. */
  const act = (...actions: { type: string }[]) => {
    ctl.nextActions = actions;
    ctl.onFrame!(new Float32Array(512));
    FakeWorker.last!.onmessage!({ data: { type: 'vad', prob: 0.9 } });
  };
  /** A piece of the answer: its segment and one audio frame. */
  const audio = (seq: number) => {
    msg({ type: 'segment', seq, text: `Stück ${seq}` });
    const buf = new ArrayBuffer(8);
    new DataView(buf).setUint32(0, seq);
    ws.onmessage!({ data: buf });
  };
  const played = () => engine.playClip.mock.calls.map(([b]: [object]) => Object.entries(clips).find(([, c]) => c === b)?.[0]);
  const sent = (type?: string) => (ws.sent as { type: string }[]).filter((m) => !type || m.type === type);
  return { ws, engine, msg, act, audio, played, sent };
}

describe('fillers (R-4)', () => {
  it('at most one per turn, after a longer pause; the next turn may have its own', async () => {
    const c = await call();
    c.act({ type: 'turn_end' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(c.played()).toEqual([]);
    await vi.advanceTimersByTimeAsync(400);
    expect(c.played()).toEqual(['think']);
    c.msg({ type: 'route', route: { decision: 'hard', modelId: 'm' }, modelName: 'Groß' });
    c.msg({ type: 'tool', phase: 'search', label: 'Sucht' });
    expect(c.played()).toEqual(['think']);
    c.act({ type: 'turn_end' });
    await vi.advanceTimersByTimeAsync(1400);
    expect(c.played()).toEqual(['think', 'think']);
  });

  it('"deep" only for a hard question, not for a tool step; the tool step brings its own', async () => {
    const c = await call();
    c.act({ type: 'turn_end' });
    c.msg({ type: 'route', route: { decision: 'tool', modelId: 'm' }, modelName: 'Groß' });
    expect(c.played()).toEqual([]);
    c.msg({ type: 'tool', phase: 'tool', label: 'Werkzeug' });
    expect(c.played()).toEqual(['tool']);
    await vi.advanceTimersByTimeAsync(2000);
    expect(c.played()).toEqual(['tool']);
    c.act({ type: 'turn_end' });
    c.msg({ type: 'route', route: { decision: 'hard', modelId: 'm' }, modelName: 'Groß' });
    expect(c.played()).toEqual(['tool', 'deep']);
  });

  it('none into the user speaking again (R-16)', async () => {
    const c = await call();
    c.act({ type: 'turn_end' });
    ctl.turnActive = true;
    c.msg({ type: 'route', route: { decision: 'hard', modelId: 'm' }, modelName: 'Groß' });
    c.msg({ type: 'tool', phase: 'search', label: 'Sucht' });
    c.msg({ type: 'filler', kind: 'think' });
    expect(c.played()).toEqual([]);
  });

  it('none while the server holds an unfinished sentence', async () => {
    const c = await call();
    c.act({ type: 'turn_end' });
    c.msg({ type: 'state', state: 'transcribing' });
    c.msg({ type: 'transcript', text: 'Kannst du mal nach', messageId: null });
    c.msg({ type: 'state', state: 'listening' });
    await vi.advanceTimersByTimeAsync(3000);
    expect(c.played()).toEqual([]);
  });
});

describe('an answer that begins while the user speaks (R-16)', () => {
  it('is held, and cut where it was heard before the new turn ends', async () => {
    const c = await call({});
    c.act({ type: 'turn_end' });
    ctl.turnActive = true;
    c.act({ type: 'speech_start' });
    c.audio(1);
    expect(c.engine.hold).toHaveBeenCalledWith(true);
    ctl.turnActive = false;
    c.act({ type: 'turn_end' });
    const types = c.sent().map((m) => m.type);
    expect(types.slice(-2)).toEqual(['interrupt', 'turn_end']);
    expect(c.sent('interrupt').at(-1)).toMatchObject({ playedSeq: 1, playedMs: 420 });
  });

  it('tells the server how much of the utterance came after the voice and its echo had died away (2.18.1)', async () => {
    const c = await call({});
    ctl.turnActive = true;
    c.act({ type: 'speech_start' });
    // While the voice plays and in its echo tail (250 ms): not counted.
    c.engine.silentForMs.mockReturnValue(0);
    c.act();
    c.engine.silentForMs.mockReturnValue(200);
    c.act();
    // Afterwards: each voiced frame counts.
    c.engine.silentForMs.mockReturnValue(400);
    c.act();
    c.act();
    c.act();
    ctl.turnActive = false;
    c.act({ type: 'turn_end' });
    expect(c.sent('turn_end').at(-1)).toMatchObject({ aloneMs: 96 });
    // A new utterance starts from nothing; a short one into the voice carries it too.
    ctl.turnActive = true;
    c.act({ type: 'speech_start' });
    c.engine.silentForMs.mockReturnValue(0);
    c.act();
    ctl.turnActive = false;
    c.act({ type: 'soft_end' });
    expect(c.sent('turn_end').at(-1)).toMatchObject({ soft: { seq: 1, ms: 420 }, aloneMs: 0 });
  });

  it('plays after all when it was only a noise', async () => {
    const c = await call({});
    c.act({ type: 'turn_end' });
    ctl.turnActive = true;
    c.audio(1);
    ctl.turnActive = false;
    c.act({ type: 'discard' });
    expect(c.engine.hold).toHaveBeenLastCalledWith(false);
    expect(c.sent('interrupt')).toEqual([]);
  });
});

describe('details (R-17)', () => {
  it('the answer stays with its question when another one is asked meanwhile', async () => {
    const c = await call({});
    c.msg({ type: 'transcript', text: 'Erste Frage', messageId: null });
    c.msg({ type: 'transcript', text: 'Zweite Frage', messageId: null });
    // The first word of the answer goes to the oldest question waiting, the rest follows its message.
    c.msg({ type: 'answer_delta', text: 'Antwort ', messageId: 'a1' });
    c.msg({ type: 'step', messageId: 'a1', step: { id: 's1', tool: 'x', status: 'running' } });
    c.msg({ type: 'answer_delta', text: 'eins', messageId: 'a1' });
    let turns = useLive.getState().turns;
    expect(turns.map((x) => [x.question, x.messageId, x.answer, x.running])).toEqual([
      ['Erste Frage', 'a1', 'Antwort eins', true],
      ['Zweite Frage', null, '', true],
    ]);
    expect(turns[0].items).toHaveLength(1);
    c.msg({ type: 'answer_done', messageId: 'a1', content: 'Antwort eins', interrupted: false });
    c.msg({ type: 'state', state: 'listening' });
    // Asked now: the same turn, not a second one.
    c.msg({ type: 'transcript', text: 'Zweite Frage', messageId: null });
    c.msg({ type: 'route', route: { decision: 'simple', modelId: 'f' }, modelName: 'Schnell' });
    c.msg({ type: 'answer_delta', text: 'Zwei', messageId: 'a2' });
    turns = useLive.getState().turns;
    expect(turns.map((x) => [x.question, x.messageId, x.answer, x.running])).toEqual([
      ['Erste Frage', 'a1', 'Antwort eins', false],
      ['Zweite Frage', 'a2', 'Zwei', true],
    ]);
    expect(turns[1].route?.modelName).toBe('Schnell');
  });
});

describe('muting and closing', () => {
  it('muting while the voice is ducked brings it back to full volume (R-18)', async () => {
    const c = await call({});
    c.act({ type: 'soft_end' });
    toggleMute();
    expect(c.engine.duck).toHaveBeenLastCalledWith(false);
    const ducks = c.engine.duck.mock.calls.length;
    await vi.advanceTimersByTimeAsync(5000);
    // The timer of the short utterance went with it.
    expect(c.engine.duck.mock.calls.length).toBe(ducks);
  });

  it('closing leaves no timer running (R-20)', async () => {
    const c = await call();
    c.msg({ type: 'error', message: 'kurz', fatal: false });
    c.act({ type: 'soft_end' });
    c.act({ type: 'turn_end' });
    endLive();
    expect(vi.getTimerCount()).toBe(0);
    expect(c.sent('bye')).toHaveLength(1);
  });

  it('the page going away says bye (R-19)', async () => {
    const c = await call({});
    fire('pagehide');
    expect(c.sent('bye')).toHaveLength(1);
    expect(liveRunning()).toBe(false);
    // No listener of the closed session stays (visibility, taps, pagehide).
    expect([...listeners.values()].every((l) => l.size === 0)).toBe(true);
  });

  it('a lost microphone is asked for again (R-19)', async () => {
    const c = await call({});
    c.engine.onMicLost();
    await flush();
    expect(c.engine.restartMic).toHaveBeenCalled();
    expect(liveRunning()).toBe(true);
  });

  it('the screen stays on during the call (R-12)', async () => {
    await call({});
    expect(wakeLock.request).toHaveBeenCalledWith('screen');
  });
});

describe('stopping the voice by a tap (R-12)', () => {
  it('cuts the answer where it was heard, without a turn of the user', async () => {
    const c = await call({});
    c.act({ type: 'turn_end' });
    c.audio(1);
    stopSpeaking();
    expect(c.engine.stop).toHaveBeenCalled();
    expect(c.sent('interrupt')).toEqual([{ type: 'interrupt', playedSeq: 1, playedMs: 420 }]);
    expect(c.sent('speech_start')).toEqual([]);
  });

  it('audio of the cut answer still on its way is not played again', async () => {
    const c = await call({});
    c.act({ type: 'turn_end' });
    c.audio(1);
    stopSpeaking();
    const enqueued = c.engine.enqueue.mock.calls.length;
    const buf = new ArrayBuffer(8);
    new DataView(buf).setUint32(0, 1);
    c.ws.onmessage!({ data: buf });
    expect(c.engine.enqueue.mock.calls.length).toBe(enqueued);
  });

  it('only silences a filler when no answer plays', async () => {
    const c = await call({});
    stopSpeaking();
    expect(c.engine.stopClip).toHaveBeenCalled();
    expect(c.sent('interrupt')).toEqual([]);
  });
});
