import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage, type AiChatDTO, type AiGoalDTO, type AiMessageDTO } from '@vault/shared';

// 2.22: queue, interrupt and goals in the chat – the rules of queue-goal.ts and what the store sends.
const api = vi.hoisted(() => ({
  aiChat: vi.fn(),
  sendAiMessage: vi.fn(),
  createAiChat: vi.fn(),
  updateAiChat: vi.fn(),
  queueAiMessage: vi.fn(),
  interruptAiMessage: vi.fn(),
  setAiGoal: vi.fn(),
  updateAiGoal: vi.fn(),
  deleteAiGoal: vi.fn(),
  deleteAiQueued: vi.fn(),
  reorderAiQueue: vi.fn(),
  resumeAiQueue: vi.fn(),
  updateAiQueued: vi.fn(),
}));
const navigate = vi.hoisted(() => vi.fn());
const toastError = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/connection', () => ({ api, IS_NATIVE: false }));
vi.mock('../src/lib/router', () => ({ navigate }));
vi.mock('../src/lib/store', () => ({ toast, toastError, useApp: { getState: () => ({ info: null }) } }));
vi.mock('../src/lib/ai', () => ({ refreshInfo: vi.fn() }));
vi.mock('../src/lib/settings', () => ({ settingsNow: () => ({ ai: { webSearch: false, imageAspect: null }, hotkeys: {} }), useSettings: vi.fn() }));

const { ask, clearGoal, editQueued, followServerWork, FOLLOW_MS, isChatBusyError, PUT_TEXT_EVENT, sendQueuedNow, updateGoal, useAi } = await import('../src/screens/ai/store');
const q = await import('../src/screens/ai/queue-goal');
const { goalCommands, slashItems } = await import('../src/screens/ai/SlashMenu');
const { saveDraft, readDraft } = await import('../src/screens/ai/drafts');

const chat = (id: string, extra: Partial<AiChatDTO> = {}) =>
  ({ id, title: id, folderId: null, pinned: false, archived: false, temporary: false, modelId: 'm1', createdAt: '', updatedAt: '', messages: [], currentLeafId: null, systemPrompt: '', params: {}, ...extra }) as unknown as AiChatDTO;
const msg = (id: string, role: 'user' | 'assistant', parentId: string | null, extra: Partial<AiMessageDTO> = {}) =>
  ({ id, role, parentId, content: 'x', reasoning: '', reasoningMs: null, extra: {}, modelId: null, modelName: null, attachments: [], status: 'done', error: null, tokensIn: null, tokensOut: null, durationMs: null, createdAt: '2026-11-05T10:00:00Z', ...extra }) as AiMessageDTO;
const goal = (extra: Partial<AiGoalDTO> = {}): AiGoalDTO => ({ chatId: 'c1', goal: 'Inbox leeren', status: 'active', turnsUsed: 3, maxTurns: 10, summary: '', createdAt: '2026-11-05T10:00:00Z', updatedAt: '2026-11-05T10:02:40Z', ...extra });
const key = (k: string, mods: Partial<{ shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; isComposing: boolean }> = {}) => ({ key: k, shiftKey: false, metaKey: false, ctrlKey: false, ...mods });

beforeEach(() => {
  setLanguage('de');
  for (const f of Object.values(api)) f.mockReset();
  toastError.mockReset();
  toast.mockReset();
  navigate.mockReset();
  useAi.setState({ config: { models: [{ id: 'm1', name: 'M', kind: 'chat' }], defaultModel: 'm1', webSearch: false } as never, chat: null, streams: {}, chats: [] });
});
afterEach(() => vi.useRealTimers());

describe('Enter while an answer runs', () => {
  it('sends when nothing runs (as before)', () => {
    expect(q.enterAction(key('Enter'), { enterSends: true, whileBusy: 'queue', busy: false })).toBe('send');
    expect(q.enterAction(key('Enter', { shiftKey: true }), { enterSends: true, whileBusy: 'queue', busy: false })).toBeNull();
    expect(q.enterAction(key('Enter'), { enterSends: false, whileBusy: 'queue', busy: false })).toBeNull();
    expect(q.enterAction(key('Enter', { ctrlKey: true }), { enterSends: false, whileBusy: 'queue', busy: false })).toBe('send');
    expect(q.enterAction(key('Enter', { isComposing: true }), { enterSends: true, whileBusy: 'queue', busy: false })).toBeNull();
  });
  it('queues by default and interrupts with Ctrl/⌘', () => {
    const o = { enterSends: true, whileBusy: 'queue' as const, busy: true };
    expect(q.enterAction(key('Enter'), o)).toBe('queue');
    expect(q.enterAction(key('Enter', { metaKey: true }), o)).toBe('interrupt');
    expect(q.enterAction(key('Enter', { ctrlKey: true }), o)).toBe('interrupt');
    expect(q.enterAction(key('Enter', { shiftKey: true }), o)).toBeNull();
  });
  it('the setting "interrupt" turns it round', () => {
    const o = { enterSends: true, whileBusy: 'interrupt' as const, busy: true };
    expect(q.enterAction(key('Enter'), o)).toBe('interrupt');
    expect(q.enterAction(key('Enter', { metaKey: true }), o)).toBe('queue');
  });
  it('with "Strg/⌘+Enter senden": that key as set, with Shift the other', () => {
    const o = { enterSends: false, whileBusy: 'queue' as const, busy: true };
    expect(q.enterAction(key('Enter'), o)).toBeNull();
    expect(q.enterAction(key('Enter', { ctrlKey: true }), o)).toBe('queue');
    expect(q.enterAction(key('Enter', { ctrlKey: true, shiftKey: true }), o)).toBe('interrupt');
  });
});

describe('/goal', () => {
  it('reads the command and its words', () => {
    expect(q.parseGoalCommand('/goal Räume die Inbox auf')).toEqual({ kind: 'set', goal: 'Räume die Inbox auf' });
    expect(q.parseGoalCommand('/goal  zwei\nZeilen ')).toEqual({ kind: 'set', goal: 'zwei\nZeilen' });
    expect(q.parseGoalCommand('/goal pause')).toEqual({ kind: 'pause' });
    expect(q.parseGoalCommand('/goal clear')).toEqual({ kind: 'clear' });
    expect(q.parseGoalCommand('/goal fortsetzen')).toEqual({ kind: 'resume' });
    expect(q.parseGoalCommand('/goal')).toEqual({ kind: 'empty' });
    expect(q.parseGoalCommand('/goals x')).toBeNull();
    expect(q.parseGoalCommand('mein /goal x')).toBeNull();
  });
  it('the /-menu has the group "Befehle" first, with pause/resume/clear only for a goal', () => {
    expect(goalCommands(null).map((c) => c.name)).toEqual(['goal']);
    expect(goalCommands({ status: 'active' }).map((c) => c.name)).toEqual(['goal', 'goal pause', 'goal clear']);
    expect(goalCommands({ status: 'paused' }).map((c) => c.name)).toEqual(['goal', 'goal resume', 'goal clear']);
    const items = slashItems([{ id: 's', name: 'gliederung', description: '', active: true, scope: 'user' } as never], '', [], goalCommands(null));
    expect(items.map((i) => i.group)).toEqual(['Befehle', 'Skills']);
    expect(slashItems([], 'go', [], goalCommands({ status: 'active' })).map((i) => i.name)).toEqual(['goal', 'goal pause', 'goal clear']);
  });
});

describe('goal bar and history', () => {
  it('state, turns and buttons per state', () => {
    expect(q.goalView(goal())).toMatchObject({ className: 'is-running', label: 'läuft', progress: 'Runde 3 von 10', pause: true, resume: false, steps: { on: 3, all: 10 } });
    expect(q.goalView(goal({ status: 'paused', summary: 'Fehler: kaputt' }))).toMatchObject({ label: 'pausiert', resume: true, reason: 'Fehler: kaputt' });
    expect(q.goalView(goal({ status: 'done', turnsUsed: 4 }))).toMatchObject({ label: 'erreicht', progress: 'nach 4 Runden', hide: true, badge: 'badge-ok' });
    expect(q.goalView(goal({ status: 'blocked', summary: 'Kein Schreibrecht' }))).toMatchObject({ badge: 'danger', reason: 'Kein Schreibrecht', resume: true });
    expect(q.goalView(goal({ status: 'budget', turnsUsed: 10 }))).toMatchObject({ label: 'Budget erschöpft', progress: '10 von 10 Runden', more: true });
    expect(q.goalView(goal({ maxTurns: 30 })).steps).toBeNull();
    expect(q.goalView(goal({ turnsUsed: 0 })).progress).toBe('Runde 1 von 10');
    setLanguage('en');
    expect(q.goalView(goal()).progress).toBe('Round 3 of 10');
  });
  it('the live region says changes, not the first state', () => {
    expect(q.goalAnnouncement(null, 'active')).toBe('Ziel gesetzt');
    expect(q.goalAnnouncement('active', 'paused')).toBe('Ziel pausiert');
    expect(q.goalAnnouncement('active', 'done')).toBe('Ziel erreicht');
    expect(q.goalAnnouncement('done', 'done')).toBeNull();
  });
  it('marks of questions: goal turn line, goal start, correction, queued', () => {
    expect(q.userMark(msg('u', 'user', null, { extra: { auto: { kind: 'goal', turn: 2, max: 10 } } }))).toEqual({ kind: 'turn', label: 'Weiter am Ziel (Runde 2 von 10)' });
    expect(q.userMark(msg('u', 'user', null, { extra: { auto: { kind: 'goal', turn: 1, max: 10 } } }))).toEqual({ kind: 'goal' });
    expect(q.userMark(msg('u', 'user', null, { extra: { correction: true } }))).toEqual({ kind: 'correction' });
    expect(q.userMark(msg('u', 'user', null, { extra: { auto: { kind: 'queue' } } }))).toEqual({ kind: 'queued' });
    expect(q.userMark(msg('u', 'user', null))).toBeNull();
    expect(q.userMark(msg('a', 'assistant', null, { extra: { correction: true } }))).toBeNull();
  });
  it('"Unterbrochen" only for a stopped answer a correction followed', () => {
    const a = msg('a', 'assistant', 'u', { status: 'stopped' });
    expect(q.interruptedByCorrection([a, msg('k', 'user', 'a', { extra: { correction: true } })], a)).toBe(true);
    expect(q.interruptedByCorrection([a, msg('k', 'user', 'a')], a)).toBe(false);
    expect(q.interruptedByCorrection([msg('k', 'user', 'a', { extra: { correction: true } })], { ...a, status: 'done' })).toBe(false);
  });
  it('queue heading, order and duration', () => {
    expect(q.queueHeading(2, false, true)).toBe('2 eingereiht · gehen nach dieser Antwort raus');
    expect(q.queueHeading(1, true, false)).toBe('Angehalten · 1 eingereiht');
    expect(q.moveBy(['a', 'b', 'c'], 'b', -1)).toEqual(['b', 'a', 'c']);
    expect(q.moveBy(['a', 'b'], 'a', -1)).toEqual(['a', 'b']);
    expect(q.dropAfter(['a', 'b', 'c'], 'c', null)).toEqual(['c', 'a', 'b']);
    expect(q.dropAfter(['a', 'b', 'c'], 'a', 'b')).toEqual(['b', 'a', 'c']);
    expect(q.goalDuration(goal())).toBe('2 Min. 40 s');
    expect(q.serverWorkPending(chat('c', { goal: goal() }))).toBe(true);
    expect(q.serverWorkPending(chat('c', { queue: { items: [{ id: 'x' } as never], held: true } }))).toBe(false);
    expect(q.serverWorkPending(chat('c', { queue: { items: [{ id: 'x' } as never], held: false } }))).toBe(true);
  });
});

describe('store', () => {
  const running = () => {
    const c = chat('c1', { messages: [msg('u1', 'user', null), msg('a1', 'assistant', 'u1', { status: 'streaming' })], currentLeafId: 'a1' });
    useAi.setState({ chat: c, chats: [c as never] });
  };
  it('queue: posts the question with its options, never a second answer', async () => {
    running();
    api.queueAiMessage.mockResolvedValue({ queued: { id: 'q1' }, sent: null, queue: { items: [{ id: 'q1', content: 'Noch was', extras: {}, position: 0, createdAt: '' }], held: false } });
    await ask('Noch was', [], undefined, { how: 'queue', quote: { text: 'Zitat' } });
    expect(api.sendAiMessage).not.toHaveBeenCalled();
    expect(api.queueAiMessage).toHaveBeenCalledWith('c1', expect.objectContaining({ content: 'Noch was', modelId: 'm1', quote: { text: 'Zitat' }, attachments: [] }));
    expect(useAi.getState().chat!.queue!.items).toHaveLength(1);
  });
  it('queue: sent at once by the server – the new messages come into the chat', async () => {
    running();
    const answer = msg('a2', 'assistant', 'u2', { status: 'streaming' });
    api.queueAiMessage.mockResolvedValue({ queued: null, sent: { userMessage: msg('u2', 'user', 'a1'), answer }, queue: { items: [], held: false } });
    await ask('x', [], undefined, { how: 'queue' });
    expect(useAi.getState().chat!.currentLeafId).toBe('a2');
    expect(useAi.getState().chat!.messages.map((m) => m.id)).toEqual(['u1', 'a1', 'u2', 'a2']);
  });
  it('interrupt: streams the correction from the running answer', async () => {
    running();
    const events = (async function* () {
      yield { type: 'meta', userMessage: msg('k', 'user', 'a1', { extra: { correction: true } }), message: msg('a2', 'assistant', 'k', { status: 'streaming' }) };
    })();
    api.interruptAiMessage.mockReturnValue(events);
    await ask('Halt', [], undefined, { how: 'interrupt' });
    expect(api.interruptAiMessage).toHaveBeenCalledWith('a1', expect.objectContaining({ content: 'Halt' }));
    expect(useAi.getState().chat!.messages.some((m) => m.id === 'k')).toBe(true);
  });
  it('interrupt refused (409): the error is shown and thrown, so that the input keeps the text', async () => {
    running();
    const err = Object.assign(new Error('Die Antwort ließ sich nicht rechtzeitig stoppen'), { status: 409, code: 'interrupt_failed' });
    api.interruptAiMessage.mockReturnValue((async function* () {
      throw err;
    })());
    await expect(ask('Halt', [], undefined, { how: 'interrupt' })).rejects.toBe(err);
    expect(toastError).toHaveBeenCalledWith(err);
  });
  it('interrupt refused with 409 chat_busy: said in its own words, the input keeps the text', async () => {
    running();
    const err = Object.assign(new Error('Im Chat läuft schon eine Antwort – einreihen oder unterbrechen'), { status: 409, code: 'chat_busy' });
    api.interruptAiMessage.mockReturnValue((async function* () {
      throw err;
    })());
    await expect(ask('Halt', [], undefined, { how: 'interrupt' })).rejects.toBe(err);
    expect(toastError).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith('Die Antwort ließ sich nicht rechtzeitig unterbrechen. Deine Nachricht steht noch im Eingabefeld.', 'error', 6000);
  });
  it('interrupting a turn the server ran: that answer no longer shows as streaming', async () => {
    running();
    api.interruptAiMessage.mockReturnValue((async function* () {
      yield { type: 'meta', userMessage: msg('k', 'user', 'a1', { extra: { correction: true } }), message: msg('a2', 'assistant', 'k', { status: 'streaming' }) };
    })());
    await ask('Halt', [], undefined, { how: 'interrupt' });
    const byId = Object.fromEntries(useAi.getState().chat!.messages.map((m) => [m.id, m.status]));
    expect(byId).toMatchObject({ a1: 'stopped', a2: 'streaming' });
  });
  it('an edit of a queued question that was sent meanwhile (409/404) goes into the input', async () => {
    useAi.setState({ chat: chat('c1', { queue: { items: [{ id: 'q1', content: 'Alt', extras: { attachments: [] }, position: 0, createdAt: '' }], held: false } }) });
    const g = globalThis as { window?: EventTarget };
    const had = g.window;
    g.window = new EventTarget();
    const got: string[] = [];
    g.window.addEventListener(PUT_TEXT_EVENT, (e) => got.push((e as CustomEvent<string>).detail));
    api.aiChat.mockResolvedValue(chat('c1'));
    try {
      api.updateAiQueued.mockRejectedValueOnce(Object.assign(new Error('Die Nachricht wird gerade gesendet'), { status: 409, code: 'conflict' }));
      await editQueued('q1', 'Neu');
      api.updateAiQueued.mockRejectedValueOnce(Object.assign(new Error('Nachricht nicht in der Warteschlange'), { status: 404 }));
      await editQueued('q1', 'Neuer');
    } finally {
      g.window = had;
    }
    expect(got).toEqual(['Neu', 'Neuer']);
    expect(toastError).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith('Die Nachricht war schon unterwegs und ging unverändert raus. Deine Änderung steht im Eingabefeld.', 'info', 6000);
  });
  it('"Jetzt senden" refused with 409 chat_busy: the question is queued first again', async () => {
    running();
    const item = { id: 'q2', content: 'Zwei', extras: {}, position: 1, createdAt: '' };
    api.deleteAiQueued.mockResolvedValue({ items: [{ id: 'q1' }], held: false });
    api.interruptAiMessage.mockReturnValue((async function* () {
      throw Object.assign(new Error('busy'), { status: 409, code: 'chat_busy' });
    })());
    api.queueAiMessage.mockResolvedValue({ queued: { id: 'q3' }, sent: null, queue: { items: [{ id: 'q1' }, { id: 'q3' }], held: true } });
    api.reorderAiQueue.mockResolvedValue({ items: [{ id: 'q3' }, { id: 'q1' }], held: true });
    await sendQueuedNow(item as never);
    expect(api.reorderAiQueue).toHaveBeenCalledWith('c1', ['q3', 'q1']);
    expect(useAi.getState().chat!.queue!.items.map((x) => x.id)).toEqual(['q3', 'q1']);
    expect(toast).toHaveBeenCalledWith('Die Antwort ließ sich nicht rechtzeitig unterbrechen. Die Nachricht bleibt eingereiht.', 'error', 6000);
    expect(toastError).not.toHaveBeenCalled();
  });
  it('a plain send refused with 409 chat_busy is queued instead of failing', async () => {
    const c = chat('c1', { messages: [msg('u1', 'user', null)], currentLeafId: 'u1' });
    useAi.setState({ chat: c, chats: [c as never] });
    api.sendAiMessage.mockReturnValue((async function* () {
      throw Object.assign(new Error('busy'), { status: 409, code: 'chat_busy' });
    })());
    api.queueAiMessage.mockResolvedValue({ queued: { id: 'q1' }, sent: null, queue: { items: [{ id: 'q1', content: 'x', extras: {}, position: 0, createdAt: '' }], held: false } });
    api.aiChat.mockResolvedValue(c);
    await ask('x');
    expect(api.queueAiMessage).toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
    expect(isChatBusyError({ status: 409, code: 'chat_busy' })).toBe(true);
    expect(isChatBusyError({ status: 409, code: 'other' })).toBe(false);
  });
  it('goal in a new chat: creates it, sets the goal with the options, opens the chat', async () => {
    api.createAiChat.mockResolvedValue(chat('c9'));
    api.setAiGoal.mockResolvedValue(goal({ chatId: 'c9' }));
    api.aiChat.mockResolvedValue(chat('c9'));
    await ask('Inbox leeren', [], undefined, { how: 'goal' });
    expect(api.setAiGoal).toHaveBeenCalledWith('c9', { goal: 'Inbox leeren', options: expect.objectContaining({ modelId: 'm1' }) });
    expect(api.sendAiMessage).not.toHaveBeenCalled();
    expect(useAi.getState().chat!.goal!.status).toBe('active');
    expect(navigate).toHaveBeenCalledWith({ name: 'ai', chatId: 'c9' }, true);
  });
  it('more turns, resume with a used-up budget, end', async () => {
    useAi.setState({ chat: chat('c1', { goal: goal({ status: 'budget', turnsUsed: 10 }) }) });
    api.updateAiGoal.mockResolvedValue(goal({ maxTurns: 15 }));
    api.aiChat.mockResolvedValue(chat('c1'));
    await updateGoal('more');
    expect(api.updateAiGoal).toHaveBeenLastCalledWith('c1', { status: 'active', maxTurns: 15 });
    useAi.setState({ chat: chat('c1', { goal: goal({ status: 'blocked', turnsUsed: 10 }) }) });
    await updateGoal({ status: 'active' });
    expect(api.updateAiGoal).toHaveBeenLastCalledWith('c1', { status: 'active', maxTurns: 15 });
    api.deleteAiGoal.mockResolvedValue({});
    await clearGoal();
    expect(useAi.getState().chat!.goal).toBeNull();
  });
  it('"Jetzt senden" of a queued question: interrupts while it runs, else goes first and the queue goes on', async () => {
    running();
    const item = { id: 'q2', content: 'Zwei', extras: { modelId: 'm1' }, position: 1, createdAt: '' };
    api.deleteAiQueued.mockResolvedValue({ items: [], held: false });
    api.interruptAiMessage.mockReturnValue((async function* () {})());
    await sendQueuedNow(item as never);
    expect(api.deleteAiQueued).toHaveBeenCalledWith('c1', 'q2');
    expect(api.interruptAiMessage).toHaveBeenCalledWith('a1', { modelId: 'm1', content: 'Zwei' });
    useAi.setState({ chat: chat('c1', { queue: { items: [{ id: 'q1' } as never, item as never], held: true } }) });
    api.reorderAiQueue.mockResolvedValue({ items: [item, { id: 'q1' }], held: true });
    api.resumeAiQueue.mockResolvedValue({ items: [{ id: 'q1' }], held: false });
    api.aiChat.mockResolvedValue(chat('c1'));
    await sendQueuedNow(item as never);
    expect(api.reorderAiQueue).toHaveBeenCalledWith('c1', ['q2', 'q1']);
    expect(api.resumeAiQueue).toHaveBeenCalledWith('c1');
  });
  it('after an answer the chat is loaded again while the server is about to send (gap without a streaming message)', async () => {
    vi.useFakeTimers();
    const c = chat('c1', { goal: goal(), messages: [msg('a1', 'assistant', null)] });
    useAi.setState({ chat: c });
    api.aiChat.mockResolvedValue(c);
    followServerWork('c1', true);
    await vi.advanceTimersByTimeAsync(FOLLOW_MS[0] + 5);
    expect(api.aiChat).toHaveBeenCalledTimes(1);
    // Still nothing runs and the goal is active: tried again, a few times only.
    await vi.advanceTimersByTimeAsync(FOLLOW_MS.reduce((a, b) => a + b, 0) + 100);
    expect(api.aiChat).toHaveBeenCalledTimes(FOLLOW_MS.length);
    // A turn runs: the polling of the views takes over, no more loads from here.
    api.aiChat.mockClear();
    useAi.setState({ chat: { ...c, messages: [msg('a2', 'assistant', null, { status: 'streaming' })] } });
    followServerWork('c1', true);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(api.aiChat).not.toHaveBeenCalled();
  });
});

describe('drafts', () => {
  it('a quote alone stays as the draft of its chat', () => {
    saveDraft('chat:z', { text: '', uploads: [], quote: { text: 'Zitat' } });
    expect(readDraft('chat:z').quote).toEqual({ text: 'Zitat' });
    saveDraft('chat:z', { text: 'x', uploads: [], quote: { text: 'Z2' } });
    expect(readDraft('chat:z').quote).toEqual({ text: 'Z2' });
  });
});
