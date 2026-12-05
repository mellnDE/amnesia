import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiChatDTO, AiLiveEvent } from '@vault/shared';

/**
 * Live channel in the store (2.25, D1, R2-F08): one stream per tab however many views ask for it; `chat.changed` of the
 * open chat loads it (`since`), list events reload the list, a deleted chat leaves view and lists, `resync` and a
 * reconnect catch up; reconnects back off.
 */
const api = vi.hoisted(() => ({ aiChat: vi.fn(), aiChatSince: vi.fn(), aiChats: vi.fn(), aiEvents: vi.fn(), deleteAiChat: vi.fn(), saveAiUiState: vi.fn(), sendAiMessage: vi.fn() }));
const toast = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/connection', () => ({ api, IS_NATIVE: false }));
vi.mock('../src/lib/router', () => ({ navigate: vi.fn() }));
vi.mock('../src/lib/store', () => ({ toast, toastError: vi.fn(), useApp: { getState: () => ({ info: null }) } }));
vi.mock('../src/lib/ai', () => ({ refreshInfo: vi.fn() }));
vi.mock('../src/lib/settings', () => ({ settingsNow: () => ({ ai: { webSearch: false, imageAspect: null }, hotkeys: {} }), useSettings: vi.fn() }));

const win = new EventTarget();
vi.stubGlobal('window', win);
vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }));

const { ask, connectLive, deleteChat, onLiveEvent, liveState, saveUiState, useAi, LIVE_BACKOFF_MS, LIVE_DEBOUNCE_MS, LIVE_EVENT } = await import('../src/screens/ai/store');
const { clearDraft, readDraft, saveDraft } = await import('../src/screens/ai/drafts');
const { panelChatId, rememberPanelChat } = await import('../src/workspace/ai-panel');

const chat = (id: string, extra: Partial<AiChatDTO> = {}) =>
  ({ id, title: id, folderId: null, pinned: false, archived: false, temporary: false, modelId: null, createdAt: '', updatedAt: '', messages: [], currentLeafId: null, systemPrompt: '', params: {}, ...extra }) as unknown as AiChatDTO;

/** A stream the test feeds; ends when `end()` is called or the signal aborts. */
function feed() {
  const queue: AiLiveEvent[] = [];
  let wake: (() => void) | null = null;
  let ended = false;
  const gen = async function* (signal?: AbortSignal) {
    signal?.addEventListener('abort', () => ((ended = true), wake?.()));
    while (!ended) {
      while (queue.length) yield queue.shift()!;
      if (ended) break;
      await new Promise<void>((r) => (wake = r));
    }
  };
  return {
    gen,
    push(ev: AiLiveEvent) {
      queue.push(ev);
      wake?.();
    },
    end() {
      ended = true;
      wake?.();
    },
  };
}

const flush = () => new Promise((r) => setTimeout(r, LIVE_DEBOUNCE_MS + 30));

beforeEach(() => {
  for (const f of Object.values(api)) f.mockReset();
  toast.mockReset();
  api.aiChats.mockResolvedValue({ chats: [], folders: [], more: false });
  useAi.setState({ chat: chat('c1'), chats: [chat('c1'), chat('c2')] as never, archived: null, results: null, streams: {}, loadingChat: false });
});

describe('connectLive', () => {
  it('opens one stream per tab however many views ask, closes with the last', async () => {
    const f = feed();
    api.aiEvents.mockImplementation((signal: AbortSignal) => f.gen(signal));
    const stop1 = connectLive();
    const stop2 = connectLive();
    f.push({ type: 'hello', stamp: '1' });
    await vi.waitFor(() => expect(liveState.connected).toBe(true));
    expect(api.aiEvents).toHaveBeenCalledTimes(1);
    stop1();
    stop1();
    expect(liveState.connected).toBe(true);
    const signal = api.aiEvents.mock.calls[0][0] as AbortSignal;
    expect(signal.aborted).toBe(false);
    stop2();
    expect(signal.aborted).toBe(true);
    expect(liveState.connected).toBe(false);
  });

  it('reconnects with a growing wait and catches up after a reconnect (hello)', async () => {
    vi.useFakeTimers();
    try {
      const streams = [feed(), feed(), feed()];
      let n = 0;
      api.aiEvents.mockImplementation((signal: AbortSignal) => streams[n++].gen(signal));
      api.aiChatSince.mockResolvedValue({ stamp: 's', unchanged: true });
      const stop = connectLive();
      streams[0].push({ type: 'hello', stamp: '1' });
      await vi.advanceTimersByTimeAsync(10);
      streams[0].end();
      await vi.advanceTimersByTimeAsync(LIVE_BACKOFF_MS[0] - 50);
      expect(api.aiEvents).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(100);
      expect(api.aiEvents).toHaveBeenCalledTimes(2);
      streams[1].end();
      await vi.advanceTimersByTimeAsync(LIVE_BACKOFF_MS[0] + 50);
      expect(api.aiEvents).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(LIVE_BACKOFF_MS[1]);
      expect(api.aiEvents).toHaveBeenCalledTimes(3);
      // The hello of a reconnect: list and open chat are loaded again (events may have been missed).
      streams[2].push({ type: 'hello', stamp: '2' });
      await vi.advanceTimersByTimeAsync(LIVE_DEBOUNCE_MS + 20);
      expect(api.aiChats).toHaveBeenCalled();
      expect(api.aiChatSince).toHaveBeenCalledWith('c1', undefined);
      stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('onLiveEvent', () => {
  it('chat.changed of the open chat loads it with `since` (coalesced); of another chat it does not', async () => {
    api.aiChatSince.mockResolvedValue({ stamp: 's1', chat: chat('c1', { title: 'neu' }) });
    onLiveEvent({ type: 'chat.changed', chatId: 'c1', stamp: 'a' });
    onLiveEvent({ type: 'chat.changed', chatId: 'c1', stamp: 'b' });
    onLiveEvent({ type: 'chat.changed', chatId: 'c2', stamp: 'c' });
    await flush();
    expect(api.aiChatSince).toHaveBeenCalledTimes(1);
    expect(useAi.getState().chat?.title).toBe('neu');
    expect(api.aiChats).not.toHaveBeenCalled();
  });

  it('a view value not on the server yet survives the chat loaded by the live channel; saved, it stays (R3-T05)', async () => {
    const m = { id: 'm1', role: 'assistant', parentId: null, content: '', extra: {}, attachments: [], status: 'done' } as never;
    useAi.setState({ chat: chat('c1', { messages: [m] }) });
    let saved!: () => void;
    api.saveAiUiState.mockReturnValue(new Promise<void>((r) => (saved = r)));
    saveUiState(m, 0, { a: 5 });
    // The server's copy from before the save (e.g. the title made after the answer).
    api.aiChatSince.mockResolvedValue({ stamp: 's1', chat: chat('c1', { title: 'Titel', messages: [m] }) });
    onLiveEvent({ type: 'chat.changed', chatId: 'c1', stamp: 'a' });
    await flush();
    expect(useAi.getState().chat?.title).toBe('Titel');
    expect((useAi.getState().chat?.messages[0] as { extra: { uiState?: unknown } }).extra.uiState).toEqual({ '0': { a: 5 } });
    await new Promise((r) => setTimeout(r, 650));
    expect(api.saveAiUiState).toHaveBeenCalledWith('m1', 0, { a: 5 });
    // Loaded again while the save is on its way, then saved: still the new value.
    api.aiChatSince.mockResolvedValue({ stamp: 's2', chat: chat('c1', { messages: [m] }) });
    onLiveEvent({ type: 'chat.changed', chatId: 'c1', stamp: 'b' });
    await flush();
    saved();
    await new Promise((r) => setTimeout(r, 0));
    expect((useAi.getState().chat?.messages[0] as { extra: { uiState?: unknown } }).extra.uiState).toEqual({ '0': { a: 5 } });
  });

  it('a list reloaded while a temporary chat is open keeps it in the sidebar (the server never lists it, R3-T08)', async () => {
    useAi.setState({ chat: chat('t1', { temporary: true }), chats: [chat('t1', { temporary: true }), chat('c2')] as never });
    api.aiChats.mockResolvedValue({ chats: [chat('c2'), chat('c3')], folders: [], more: false });
    onLiveEvent({ type: 'chat.created', chatId: 'c3', stamp: 'a' } as AiLiveEvent);
    await flush();
    expect(useAi.getState().chats.map((c) => c.id)).toEqual(['t1', 'c2', 'c3']);
    // Left (no longer open): the next reload drops it.
    useAi.setState({ chat: null });
    onLiveEvent({ type: 'chat.created', chatId: 'c3', stamp: 'b' } as AiLiveEvent);
    await flush();
    expect(useAi.getState().chats.map((c) => c.id)).toEqual(['c2', 'c3']);
  });

  it('meta, created, folder and share changes reload the list once', async () => {
    onLiveEvent({ type: 'chat.changed', chatId: 'c2', stamp: 'a', meta: true });
    onLiveEvent({ type: 'chat.created', stamp: 'b' });
    onLiveEvent({ type: 'folder.changed', stamp: 'c' });
    onLiveEvent({ type: 'share.changed', stamp: 'd' });
    await flush();
    expect(api.aiChats).toHaveBeenCalledTimes(1);
  });

  it('leaves the open chat alone while this tab streams it (its own stream is newer)', async () => {
    useAi.setState({ streams: { m1: { chatId: 'c1' } as never } });
    onLiveEvent({ type: 'chat.changed', chatId: 'c1', stamp: 'a', meta: true });
    onLiveEvent({ type: 'goal', chatId: 'c1', stamp: 'b' });
    await flush();
    expect(api.aiChatSince).not.toHaveBeenCalled();
    expect(api.aiChats).not.toHaveBeenCalled();
  });

  it('chat.deleted: out of the view and the lists, with a note when it was open', () => {
    onLiveEvent({ type: 'chat.deleted', chatId: 'c1', stamp: 'a' });
    expect(useAi.getState().chat).toBeNull();
    expect(useAi.getState().chats.map((c) => c.id)).toEqual(['c2']);
    expect(toast).toHaveBeenCalledTimes(1);
    onLiveEvent({ type: 'chat.deleted', chatId: 'c2', stamp: 'b' });
    expect(useAi.getState().chats).toEqual([]);
    expect(toast).toHaveBeenCalledTimes(1);
  });

  it('chat.deleted while a question is typed in it: the text waits in the new chat\'s input, also in the panel (R3-T02)', () => {
    for (const k of ['new', 'panel:new']) clearDraft(k);
    saveDraft('new', { text: 'Schon da', uploads: [] });
    saveDraft('chat:c1', { text: 'Halb getippt', uploads: [] });
    saveDraft('chat:c2', { text: 'Anderer Chat', uploads: [] });
    onLiveEvent({ type: 'chat.deleted', chatId: 'c1', stamp: 'a' });
    expect(readDraft('new').text).toBe('Schon da\n\nHalb getippt');
    expect(readDraft('chat:c1').text).toBe('');
    // A chat that was not open: its draft goes with it, the new chat's input stays as it is.
    onLiveEvent({ type: 'chat.deleted', chatId: 'c2', stamp: 'b' });
    expect(readDraft('chat:c2').text).toBe('');
    expect(readDraft('new').text).toBe('Schon da\n\nHalb getippt');
    // The vault's panel.
    rememberPanelChat('p1');
    saveDraft('panel:p1', { text: 'Im Panel', uploads: [] });
    onLiveEvent({ type: 'chat.deleted', chatId: 'p1', stamp: 'c' });
    expect(panelChatId()).toBeNull();
    expect(readDraft('panel:new').text).toBe('Im Panel');
    expect(readDraft('panel:p1').text).toBe('');
  });

  it('resync loads list and open chat; every event is also a window event', async () => {
    const heard: AiLiveEvent[] = [];
    win.addEventListener(LIVE_EVENT, (e) => heard.push((e as CustomEvent<AiLiveEvent>).detail));
    api.aiChatSince.mockResolvedValue({ stamp: 's', unchanged: true });
    onLiveEvent({ type: 'resync', stamp: 'a' });
    onLiveEvent({ type: 'schedule.changed', scheduleId: 'x', stamp: 'b' });
    await flush();
    expect(api.aiChats).toHaveBeenCalledTimes(1);
    expect(api.aiChatSince).toHaveBeenCalledTimes(1);
    expect(heard.map((e) => e.type)).toEqual(['resync', 'schedule.changed']);
  });

  it('an event of a chat left before the reload is due does not reload the chat opened since (pack2140-tools under load)', async () => {
    api.aiChatSince.mockResolvedValue({ stamp: 's', chat: chat('c2') });
    onLiveEvent({ type: 'chat.changed', chatId: 'c1', stamp: 'a' });
    // A new chat is started (or another opened) within the debounce, its answer has not begun yet.
    useAi.setState({ chat: chat('c2') });
    await flush();
    expect(api.aiChatSince).not.toHaveBeenCalled();
    // A resync still loads whatever is open.
    onLiveEvent({ type: 'resync', stamp: 'b' });
    await flush();
    expect(api.aiChatSince).toHaveBeenCalledTimes(1);
  });

  it('a copy of the chat asked for before an answer started here does not replace it (the approval card stays)', async () => {
    const user = { id: 'u1', role: 'user', parentId: null, content: 'Schreib', reasoning: '', extra: {}, attachments: [], status: 'done', createdAt: '2026-11-08T10:00:00Z' };
    const answer = { ...user, id: 'a1', role: 'assistant', parentId: 'u1', content: '', status: 'streaming', modelId: 'm1' };
    const approval = { id: 'call1', source: 'vault', sourceName: 'Vault', tool: 'note_write', description: '', args: '' };
    let stop!: () => void;
    api.sendAiMessage.mockReturnValue(
      (async function* () {
        yield { type: 'meta', userMessage: user, message: answer };
        yield { type: 'approval', approval };
        await new Promise<void>((r) => (stop = r));
      })(),
    );
    let stale!: (v: unknown) => void;
    api.aiChatSince.mockReturnValue(new Promise((r) => (stale = r)));
    useAi.setState({ config: { models: [{ id: 'm1', name: 'M', kind: 'chat' }], defaultModel: 'm1', webSearch: false } as never });
    // The reload starts before the question goes out (window back, a live event) …
    onLiveEvent({ type: 'chat.changed', chatId: 'c1', stamp: 'a' });
    await flush();
    expect(api.aiChatSince).toHaveBeenCalledTimes(1);
    await ask('Schreib', []);
    await vi.waitFor(() => expect(useAi.getState().chat?.messages.find((m) => m.id === 'a1')?.extra.pendingApproval).toEqual(approval));
    // … and answers after the card is there, with the chat as it was before the question.
    stale({ stamp: 's1', chat: chat('c1') });
    await new Promise((r) => setTimeout(r, 0));
    expect(useAi.getState().chat?.messages.map((m) => m.id)).toEqual(['u1', 'a1']);
    expect(useAi.getState().chat?.messages[1].extra.pendingApproval).toEqual(approval);
    stop();
    await vi.waitFor(() => expect(useAi.getState().streams).toEqual({}));
  });

  it('a chat this tab deletes itself: its event (maybe faster than the answer) brings no "deleted elsewhere" note', async () => {
    let done!: () => void;
    api.deleteAiChat.mockReturnValue(new Promise<void>((r) => (done = r)));
    const p = deleteChat('c1');
    onLiveEvent({ type: 'chat.deleted', chatId: 'c1', stamp: 'a' });
    expect(toast).not.toHaveBeenCalled();
    done();
    await p;
    expect(useAi.getState().chat).toBeNull();
  });
});
