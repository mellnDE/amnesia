import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { setLanguage, type AiAttachment, type AiChatDTO, type AiClientConfig, type AiMessageDTO, type AiModelInfo } from '@vault/shared';

// 2.18.2 package K (AI client): Q-16, Q-41 … Q-53. The store talks to the server through `api`; the rest is stubbed.
const api = vi.hoisted(() => ({ aiChat: vi.fn(), deleteAiChat: vi.fn(), updateAiChat: vi.fn(), sendAiMessage: vi.fn(), createAiChat: vi.fn() }));
const navigate = vi.hoisted(() => vi.fn());
const toastError = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/connection', () => ({ api, IS_NATIVE: false }));
vi.mock('../src/lib/router', () => ({ navigate }));
vi.mock('../src/lib/store', () => ({ toast: vi.fn(), toastError, useApp: { getState: () => ({ info: null }) } }));
vi.mock('../src/lib/ai', () => ({ refreshInfo: vi.fn() }));
vi.mock('../src/lib/settings', () => ({ settingsNow: () => ({ ai: { webSearch: false, imageAspect: null }, hotkeys: {} }), useSettings: vi.fn() }));

const { ask, currentModel, deleteChat, discardTemporary, onChatGone, openChat, refreshChat, setChatModel, switchVariant, TITLE_RETRY_MS, updateChat, useAi } = await import('../src/screens/ai/store');
const { panelChatId, rememberPanelChat } = await import('../src/workspace/ai-panel');
const { answerActions, canDropFiles, chatMenuActions, continueLabel, fallbackStream, isChatBusy, lastOwnQuestion, tokensPerSecond, visionWarning } = await import('../src/screens/ai/chat-ui');
const { appendDraft, bindDraft, chatDraftKey, clearDraft, movedToDraft, patchUploads, readDraft, saveDraft, setDraftOwner } = await import('../src/screens/ai/drafts');
const { guardStrayFileDrops, isFileDrag, nextDragDepth } = await import('../src/screens/ai/file-drop');
const { aiShortcut, editLastPressed } = await import('../src/screens/ai/ai-keys');
const { VisionWarning } = await import('../src/screens/ai/VisionWarning');
const { acceptsRecorded, cancelsRecording, DEFAULT_HOTKEYS, hotkeyScopesClash } = await import('../src/lib/hotkeys');
const { isMac } = await import('../src/lib/util');

const chat = (id: string, extra: Partial<AiChatDTO> = {}) =>
  ({ id, title: id, folderId: null, pinned: false, archived: false, temporary: false, modelId: null, createdAt: '', updatedAt: '', messages: [], currentLeafId: null, systemPrompt: '', params: {}, ...extra }) as unknown as AiChatDTO;
const msg = (id: string, role: 'user' | 'assistant', parentId: string | null, extra: Partial<AiMessageDTO> = {}) =>
  ({ id, role, parentId, content: 'x', reasoning: '', reasoningMs: null, extra: {}, modelId: null, modelName: null, attachments: [], status: 'done', error: null, tokensIn: null, tokensOut: null, durationMs: null, createdAt: `2026-10-21T10:00:0${id.length}Z`, ...extra }) as AiMessageDTO;
const model = (id: string, extra: Partial<AiModelInfo> = {}) => ({ id, name: id.toUpperCase(), modelId: id, vision: false, thinking: false, efforts: [], isDefault: false, provider: 'openai', kind: 'chat', ...extra }) as AiModelInfo;
const image: AiAttachment = { id: 'f1', name: 'bild.png', mime: 'image/png', size: 10, kind: 'image' };

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}
const notFound = () => Object.assign(new Error('Chat nicht gefunden'), { status: 404 });

beforeEach(() => {
  for (const f of Object.values(api)) f.mockReset();
  navigate.mockReset();
  toastError.mockReset();
  api.deleteAiChat.mockResolvedValue(undefined);
  rememberPanelChat(null);
  useAi.setState({ chat: null, chats: [], archived: null, results: null, loadingChat: false, streams: {}, config: null, draftModel: null });
});

describe('Q-16: the AI panel and a chat deleted elsewhere', () => {
  it('openChat with `stay` stays in the vault: no jump into the AI mode, no message for a deleted chat', async () => {
    api.aiChat.mockRejectedValue(notFound());
    expect(await openChat('gone', { stay: true })).toBe(false);
    expect(navigate).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
    expect(useAi.getState().chat).toBeNull();
    expect(useAi.getState().loadingChat).toBe(false);
  });

  it('other errors are still reported in the panel, the AI mode keeps going to a new chat', async () => {
    api.aiChat.mockRejectedValue(new Error('Netzwerk'));
    expect(await openChat('x', { stay: true })).toBe(false);
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(navigate).not.toHaveBeenCalled();
    api.aiChat.mockRejectedValue(notFound());
    await openChat('y');
    expect(navigate).toHaveBeenCalledWith({ name: 'ai', chatId: null }, true);
  });

  it('a loaded chat resolves true', async () => {
    api.aiChat.mockResolvedValue(chat('a'));
    expect(await openChat('a', { stay: true })).toBe(true);
    expect(useAi.getState().chat?.id).toBe('a');
  });

  it('deleting the panel’s chat makes the panel forget it', async () => {
    rememberPanelChat('p1');
    await deleteChat('p1');
    expect(panelChatId()).toBeNull();
    rememberPanelChat('p2');
    await deleteChat('other');
    expect(panelChatId()).toBe('p2');
  });

  it('the panel forgets its chat when it cannot be opened and opens with `stay`', () => {
    const src = readFileSync(new URL('../src/workspace/AiPanel.tsx', import.meta.url), 'utf8');
    expect(src).toMatch(/if \(!\(await openChat\(panelChatId\(\), \{ stay: true \}\)\)\) rememberPanelChat\(null\)/);
    expect(src).not.toMatch(/openChat\(c\.id\)\s*;/);
  });
});

describe('Q-58: the panel’s chat deleted elsewhere while the store still holds it', () => {
  const held = () => chat('p', { messages: [msg('u', 'user', null), msg('a1', 'assistant', 'u')], currentLeafId: 'a1' });

  it('opening the panel again checks it quietly: gone → the panel forgets it and is empty', async () => {
    rememberPanelChat('p');
    useAi.setState({ chat: held(), chats: [held()] });
    saveDraft('panel:p', { text: 'halb', uploads: [] });
    api.aiChat.mockRejectedValue(notFound());
    expect(await openChat('p', { stay: true })).toBe(true);
    await vi.waitFor(() => expect(useAi.getState().chat).toBeNull());
    expect(panelChatId()).toBeNull();
    expect(useAi.getState().chats).toEqual([]);
    expect(readDraft('panel:p').text).toBe('');
    // What was typed into it waits in the new chat's input (R3-T02).
    expect(readDraft('panel:new').text).toBe('halb');
    clearDraft('panel:new');
    expect(toastError).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('still there: it comes in as the server has it (messages from elsewhere), not while it answers here', async () => {
    useAi.setState({ chat: held() });
    const grown = chat('p', { messages: [...held().messages, msg('u22', 'user', 'a1')], currentLeafId: 'u22' });
    api.aiChat.mockResolvedValue(grown);
    await openChat('p', { stay: true });
    await vi.waitFor(() => expect(useAi.getState().chat?.messages).toHaveLength(3));
    useAi.setState({ chat: held(), streams: { s: { chatId: 'p', messageId: 'a1', startedAt: 0, lastDeltaAt: null, chars: 0 } } });
    await openChat('p', { stay: true });
    await new Promise((r) => setTimeout(r, 0));
    expect(useAi.getState().chat?.messages).toHaveLength(2);
  });

  it('the AI mode does not reload a chat it shows', async () => {
    useAi.setState({ chat: held() });
    await openChat('p');
    expect(api.aiChat).not.toHaveBeenCalled();
  });

  it('sending into it from the panel: 404 → the panel is empty and ready for a new chat', async () => {
    const config = { models: [model('m1')], defaultModel: 'm1', webSearch: false } as unknown as AiClientConfig;
    rememberPanelChat('p');
    useAi.setState({ config, chat: held(), chats: [held()] });
    api.aiChat.mockRejectedValue(notFound());
    api.sendAiMessage.mockImplementation(() =>
      (async function* () {
        throw notFound();
      })(),
    );
    await expect(ask('Noch da?', [], undefined, { stay: true })).rejects.toThrow('Chat nicht gefunden');
    expect(useAi.getState().chat).toBeNull();
    expect(panelChatId()).toBeNull();
    expect(useAi.getState().chats).toEqual([]);
    expect(navigate).not.toHaveBeenCalled();
    expect(readDraft('panel:new').text).toBe('Noch da?');
    // The next question starts a new chat.
    api.createAiChat.mockResolvedValue(chat('n'));
    api.sendAiMessage.mockImplementation(() => (async function* () {})());
    await ask('Neu', [], undefined, { stay: true });
    expect(api.sendAiMessage).toHaveBeenLastCalledWith('n', expect.anything());
  });

  it('the AI mode: 404 when sending → message, out of the lists, a new chat with the question in its input', async () => {
    const config = { models: [model('m1')], defaultModel: 'm1', webSearch: false } as unknown as AiClientConfig;
    useAi.setState({ config, chat: held(), chats: [held(), chat('other')] });
    saveDraft('new', { text: '', uploads: [] });
    api.aiChat.mockRejectedValue(notFound());
    api.sendAiMessage.mockImplementation(() =>
      (async function* () {
        throw notFound();
      })(),
    );
    await expect(ask('Noch da?', [image])).rejects.toThrow('Chat nicht gefunden');
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(useAi.getState().chat).toBeNull();
    expect(useAi.getState().chats.map((c) => c.id)).toEqual(['other']);
    expect(navigate).toHaveBeenCalledWith({ name: 'ai', chatId: null }, true);
    expect(readDraft('new').text).toBe('Noch da?');
    expect(readDraft('new').uploads[0].file?.id).toBe('f1');
    // Sent again (from the new chat's input): a new chat.
    api.createAiChat.mockResolvedValue(chat('n2'));
    api.sendAiMessage.mockImplementation(() => (async function* () {})());
    await ask('Noch da?');
    expect(api.createAiChat).toHaveBeenCalled();
    expect(api.sendAiMessage).toHaveBeenLastCalledWith('n2', expect.anything());
  });

  const cfg1 = () => ({ models: [model('m1')], defaultModel: 'm1', webSearch: false }) as unknown as AiClientConfig;
  const sendFails = (e: Error) =>
    api.sendAiMessage.mockImplementation(() =>
      (async function* () {
        throw e;
      })(),
    );

  it('B1: a 404 that is not the chat (“Skill nicht gefunden”) leaves the chat, its draft and the view', async () => {
    useAi.setState({ config: cfg1(), chat: held(), chats: [held()] });
    saveDraft('new', { text: 'anderes', uploads: [] });
    api.aiChat.mockResolvedValue(held());
    const err = Object.assign(new Error('Skill nicht gefunden'), { status: 404 });
    sendFails(err);
    await expect(ask('Mit Skill', [], undefined, { skills: ['weg'] })).rejects.toBe(err);
    expect(api.aiChat).toHaveBeenCalledWith('p');
    expect(useAi.getState().chat?.id).toBe('p');
    expect(useAi.getState().chats).toHaveLength(1);
    expect(navigate).not.toHaveBeenCalled();
    expect(readDraft('new').text).toBe('anderes');
    expect(toastError).toHaveBeenCalledWith(err);
    // The input takes its question back.
    expect(movedToDraft(err)).toBe(false);
  });

  it('B3: the question is added to a draft of the new chat (with its skill chip), the input does not take it back', async () => {
    useAi.setState({ config: cfg1(), chat: held(), chats: [held()], skills: [{ id: 's1', name: 'Zusammenfassen', description: 'Kurz', active: true }] as never });
    saveDraft('new', { text: 'schon getippt', uploads: [{ key: 'k0', name: 'a.pdf', file: { ...image, id: 'f0', kind: 'text' } }] });
    api.aiChat.mockRejectedValue(notFound());
    const err = notFound();
    sendFails(err);
    await expect(ask('Noch da?', [image], undefined, { skills: ['s1'] })).rejects.toBe(err);
    expect(readDraft('new').text).toBe('schon getippt\n\nNoch da?');
    expect(readDraft('new').uploads.map((u) => u.file?.id)).toEqual(['f0', 'f1']);
    expect(readDraft('new').command?.name).toBe('Zusammenfassen');
    expect(movedToDraft(err)).toBe(true);
  });

  it('B1: the chat turned out to be gone after the user went to another chat: no jump away from that one', async () => {
    useAi.setState({ config: cfg1(), chat: held(), chats: [held(), chat('other')] });
    const gone = deferred<AiChatDTO>();
    api.aiChat.mockReturnValueOnce(gone.promise);
    sendFails(notFound());
    const sending = ask('Noch da?');
    await new Promise((r) => setTimeout(r, 0));
    // Meanwhile the user opened another chat.
    useAi.setState({ chat: chat('other') });
    gone.reject(notFound());
    await expect(sending).rejects.toThrow();
    expect(navigate).not.toHaveBeenCalled();
    expect(useAi.getState().chat?.id).toBe('other');
    expect(useAi.getState().chats.map((c) => c.id)).toEqual(['other']);
  });

  it('B3: appendDraft adds each file once and keeps a chip already there', () => {
    saveDraft('k', { text: 'a', uploads: [{ key: 'x', name: 'x', file: image }], command: { kind: 'skill', id: 's', name: 'S', description: '', group: 'Skills' } });
    appendDraft('k', { text: 'b', uploads: [{ key: 'x', name: 'x', file: image }, { key: 'y', name: 'y', file: image }], command: { kind: 'skill', id: 't', name: 'T', description: '', group: 'Skills' } });
    expect(readDraft('k')).toMatchObject({ text: 'a\n\nb', command: { id: 's' } });
    expect(readDraft('k').uploads.map((u) => u.key)).toEqual(['x', 'y']);
    appendDraft('leer', { text: 'nur das', uploads: [] });
    expect(readDraft('leer').text).toBe('nur das');
  });

  it('B3: the polling of a deleted chat stops (it is forgotten instead of asking again and again)', async () => {
    rememberPanelChat('p');
    useAi.setState({ chat: held(), chats: [held()] });
    api.aiChat.mockRejectedValue(notFound());
    await refreshChat();
    expect(useAi.getState().chat).toBeNull();
    expect(useAi.getState().chats).toEqual([]);
    expect(panelChatId()).toBeNull();
    // A network error is only a missed round.
    useAi.setState({ chat: held(), chats: [held()] });
    api.aiChat.mockRejectedValue(new Error('offline'));
    await refreshChat();
    expect(useAi.getState().chat?.id).toBe('p');
  });

  it('other errors when sending leave the chat as it is', async () => {
    const config = { models: [model('m1')], defaultModel: 'm1', webSearch: false } as unknown as AiClientConfig;
    useAi.setState({ config, chat: held(), chats: [held()] });
    api.sendAiMessage.mockImplementation(() =>
      (async function* () {
        throw Object.assign(new Error('Zu viele Anfragen'), { status: 429 });
      })(),
    );
    await expect(ask('Noch da?')).rejects.toThrow();
    expect(useAi.getState().chat?.id).toBe('p');
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe('Q-97: lists outside the store (the panel’s earlier chats) hear of a deleted chat', () => {
  it('found deleted (polling, check, sending) and deleted here: the listeners get the id; released, no more', async () => {
    const heard: string[] = [];
    const release = onChatGone((id) => heard.push(id));
    useAi.setState({ chat: chat('g1'), chats: [chat('g1')] });
    api.aiChat.mockRejectedValue(notFound());
    await refreshChat();
    await deleteChat('g2');
    expect(heard).toEqual(['g1', 'g2']);
    release();
    await deleteChat('g3');
    expect(heard).toEqual(['g1', 'g2']);
  });

  it('the panel drops the chat from its list and loads it again', () => {
    const src = readFileSync(new URL('../src/workspace/AiPanel.tsx', import.meta.url), 'utf8');
    expect(src).toMatch(/onChatGone\(\(id\) => \{\s*setHistory\(\(h\) => h\.filter\(\(c\) => c\.id !== id\)\);\s*loadHistory\(\);/);
  });
});

describe('B2: the quiet check of the panel never overwrites something newer', () => {
  const local = (extra: Partial<AiChatDTO> = {}) => chat('p', { title: 'lokal', updatedAt: '2026-10-21T10:00:00.000Z', ...extra });

  it('only the newest check counts (an older answer arriving later is dropped)', async () => {
    useAi.setState({ chat: local() });
    const first = deferred<AiChatDTO>();
    const second = deferred<AiChatDTO>();
    api.aiChat.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    await openChat('p', { stay: true });
    await openChat('p', { stay: true });
    second.resolve(local({ title: 'neu', updatedAt: '2026-10-21T10:05:00.000Z' }));
    await vi.waitFor(() => expect(useAi.getState().chat?.title).toBe('neu'));
    first.resolve(local({ title: 'alt', updatedAt: '2026-10-21T10:01:00.000Z' }));
    await new Promise((r) => setTimeout(r, 0));
    expect(useAi.getState().chat?.title).toBe('neu');
  });

  it('a check on its way while a question is asked and answered here does not take the answer away', async () => {
    const config = { models: [model('m1')], defaultModel: 'm1', webSearch: false } as unknown as AiClientConfig;
    const base = local({ messages: [msg('u', 'user', null), msg('a1', 'assistant', 'u')], currentLeafId: 'a1' });
    useAi.setState({ config, chat: base, chats: [base] });
    const slow = deferred<AiChatDTO>();
    api.aiChat.mockReturnValueOnce(slow.promise);
    await openChat('p', { stay: true });
    api.sendAiMessage.mockImplementation(() =>
      (async function* () {
        yield { type: 'meta', userMessage: msg('u2', 'user', 'a1', { createdAt: '2026-10-21T10:02:00.000Z' }), message: msg('a2', 'assistant', 'u2', { status: 'streaming', createdAt: '2026-10-21T10:02:01.000Z' }) };
        yield { type: 'done', message: msg('a2', 'assistant', 'u2', { createdAt: '2026-10-21T10:02:01.000Z' }) };
      })(),
    );
    vi.stubGlobal('window', new EventTarget());
    try {
      await ask('Neu', [], undefined, { stay: true });
    } finally {
      vi.unstubAllGlobals();
    }
    await vi.waitFor(() => expect(useAi.getState().streams).toEqual({}));
    expect(useAi.getState().chat?.messages).toHaveLength(4);
    // The open chat changed with the answer (server time of the message).
    expect(useAi.getState().chat?.updatedAt).toBe('2026-10-21T10:02:01.000Z');
    // Even a server copy with the same time but without the new messages is not taken.
    slow.resolve({ ...base, updatedAt: '2026-10-21T10:02:01.000Z' });
    await new Promise((r) => setTimeout(r, 0));
    expect(useAi.getState().chat?.messages).toHaveLength(4);
    expect(useAi.getState().chat?.currentLeafId).toBe('a2');
  });

  it('a copy older than the one here is not taken', async () => {
    useAi.setState({ chat: local({ updatedAt: '2026-10-21T10:10:00.000Z' }) });
    api.aiChat.mockResolvedValue(local({ title: 'älter', updatedAt: '2026-10-21T10:00:00.000Z' }));
    await openChat('p', { stay: true });
    await new Promise((r) => setTimeout(r, 0));
    expect(useAi.getState().chat?.title).toBe('lokal');
  });

  it('a model chosen here whose PATCH is on its way stays', async () => {
    const config = { models: [model('m1'), model('m2')], defaultModel: 'm1', webSearch: false } as unknown as AiClientConfig;
    useAi.setState({ config, chat: chat('pm', { modelId: 'm1' }) });
    api.updateAiChat.mockReturnValue(new Promise(() => undefined));
    void setChatModel('pm', 'm2');
    api.aiChat.mockResolvedValue(chat('pm', { modelId: 'm1', title: 'vom Server' }));
    await openChat('pm', { stay: true });
    await vi.waitFor(() => expect(useAi.getState().chat?.title).toBe('vom Server'));
    expect(useAi.getState().chat?.modelId).toBe('m2');
  });
});

describe('Q-60: a title made while no stream runs here reaches the sidebar', () => {
  it('B4: the title comes after "done": once the answer ended on the server it is asked for again later', async () => {
    vi.useFakeTimers();
    try {
      const running = chat('t4', { title: '', messages: [msg('u', 'user', null), msg('a1', 'assistant', 'u', { status: 'streaming' })] });
      const done = chat('t4', { title: '', messages: [msg('u', 'user', null), msg('a1', 'assistant', 'u')] });
      useAi.setState({ chat: running, chats: [running] });
      api.aiChat.mockResolvedValueOnce(done).mockResolvedValue({ ...done, title: 'Mock Titel' });
      await refreshChat();
      expect(api.aiChat).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(TITLE_RETRY_MS[0]);
      expect(api.aiChat).toHaveBeenCalledTimes(2);
      expect(useAi.getState().chats[0].title).toBe('Mock Titel');
      // Titled: the later retry asks no more.
      await vi.advanceTimersByTimeAsync(TITLE_RETRY_MS[1]);
      expect(api.aiChat).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('B4: the title event of a stream reaches the archive and the search results too', async () => {
    const config = { models: [model('m1')], defaultModel: 'm1', webSearch: false } as unknown as AiClientConfig;
    const c = chat('e', { title: '' });
    useAi.setState({ config, chat: c, chats: [c], archived: [c], results: [{ ...c, snippet: '', messageId: null }] as never });
    api.sendAiMessage.mockImplementation(() =>
      (async function* () {
        yield { type: 'meta', userMessage: msg('u9', 'user', null), message: msg('a9', 'assistant', 'u9', { status: 'streaming' }) };
        yield { type: 'title', title: 'Vom Stream' };
      })(),
    );
    // ask tells the views on `window` that a question went out.
    vi.stubGlobal('window', new EventTarget());
    try {
      await ask('Hallo');
    } finally {
      vi.unstubAllGlobals();
    }
    await vi.waitFor(() => expect(useAi.getState().results?.[0].title).toBe('Vom Stream'));
    expect(useAi.getState().chats[0].title).toBe('Vom Stream');
    expect(useAi.getState().archived?.[0].title).toBe('Vom Stream');
  });

  it('reloading the open chat (answer on the server after F5) brings its title into the lists', async () => {
    const untitled = chat('r', { title: '' });
    useAi.setState({ chat: untitled, chats: [untitled, chat('x')], archived: [], results: [{ ...untitled, snippet: '', messageId: null }] as never });
    api.aiChat.mockResolvedValue(chat('r', { title: 'Mock Titel' }));
    await refreshChat();
    expect(useAi.getState().chat?.title).toBe('Mock Titel');
    expect(useAi.getState().chats.map((c) => c.title)).toEqual(['Mock Titel', 'x']);
    expect(useAi.getState().results?.[0].title).toBe('Mock Titel');
  });

  it('also when the panel checks the chat it holds', async () => {
    const untitled = chat('r', { title: '' });
    useAi.setState({ chat: untitled, chats: [untitled] });
    api.aiChat.mockResolvedValue(chat('r', { title: 'Mock Titel' }));
    await openChat('r', { stay: true });
    await vi.waitFor(() => expect(useAi.getState().chats[0].title).toBe('Mock Titel'));
  });

  it('an unchanged title leaves the lists as they are', async () => {
    const list = [chat('r', { title: 'Gleich' })];
    useAi.setState({ chat: chat('r', { title: 'Gleich' }), chats: list });
    api.aiChat.mockResolvedValue(chat('r', { title: 'Gleich' }));
    await refreshChat();
    expect(useAi.getState().chats).toBe(list);
  });
});

describe('Q-41: a model chosen in a chat counts at once', () => {
  const config = { models: [model('m1'), model('m2')], defaultModel: 'm1', webSearch: false } as unknown as AiClientConfig;

  it('the store has the new model before the server answered; an error takes it back', async () => {
    useAi.setState({ config, chat: chat('c', { modelId: 'm1' }), chats: [chat('c', { modelId: 'm1' })] });
    const patch = deferred<AiChatDTO>();
    api.updateAiChat.mockReturnValue(patch.promise);
    const done = setChatModel('c', 'm2');
    expect(currentModel()).toBe('m2');
    expect(useAi.getState().chats[0].modelId).toBe('m2');
    patch.reject(new Error('kaputt'));
    await done;
    expect(currentModel()).toBe('m1');
    expect(useAi.getState().chats[0].modelId).toBe('m1');
    expect(toastError).toHaveBeenCalled();
  });

  it('a question sent right after the choice goes to the new model', async () => {
    // A chat of its own: its PATCH never ends here.
    useAi.setState({ config, chat: chat('q', { modelId: 'm1' }), chats: [chat('q', { modelId: 'm1' })] });
    api.updateAiChat.mockReturnValue(new Promise(() => undefined));
    api.sendAiMessage.mockImplementation(() => (async function* () {})());
    void setChatModel('q', 'm2');
    await ask('Hallo');
    expect(api.sendAiMessage).toHaveBeenCalledWith('q', expect.objectContaining({ modelId: 'm2' }));
  });

  it('the PATCHs of a chat go one after the other: the server ends with the last choice', async () => {
    useAi.setState({ config, chat: chat('c', { modelId: 'm1' }) });
    const first = deferred<AiChatDTO>();
    api.updateAiChat.mockReturnValueOnce(first.promise).mockResolvedValue(chat('c'));
    const a = setChatModel('c', 'm2');
    await setChatModel('c', 'm3' as never);
    await setChatModel('c', 'm1');
    // Only the first is on its way; the choices meanwhile wait.
    expect(api.updateAiChat).toHaveBeenCalledTimes(1);
    first.resolve(chat('c'));
    await a;
    expect(api.updateAiChat.mock.calls.map((c) => c[1].modelId)).toEqual(['m2', 'm1']);
    expect(currentModel()).toBe('m1');
  });

  it('an older choice that fails while a newer one waits: the newer one is sent and stays', async () => {
    useAi.setState({ config, chat: chat('c', { modelId: 'm1' }) });
    const first = deferred<AiChatDTO>();
    api.updateAiChat.mockReturnValueOnce(first.promise).mockResolvedValue(chat('c'));
    const a = setChatModel('c', 'm2');
    await setChatModel('c', 'm1');
    first.reject(new Error('alt'));
    await a;
    expect(api.updateAiChat.mock.calls.map((c) => c[1].modelId)).toEqual(['m2', 'm1']);
    expect(currentModel()).toBe('m1');
  });

  it('a failure without a newer choice goes back to what the server has', async () => {
    useAi.setState({ config, chat: chat('c', { modelId: 'm1' }) });
    api.updateAiChat.mockResolvedValueOnce(chat('c')).mockRejectedValueOnce(new Error('kaputt'));
    await setChatModel('c', 'm2');
    await setChatModel('c', 'm1');
    expect(currentModel()).toBe('m2');
  });

  it('the model menu of the chat view uses it', () => {
    const src = readFileSync(new URL('../src/screens/ai/ChatScreen.tsx', import.meta.url), 'utf8');
    expect(src).toContain('setChatModel(chat.id, m.id)');
  });
});

describe('Q-42: the draft of the input stays with its chat', () => {
  it('per key: text and uploads, an empty draft is dropped', () => {
    saveDraft('chat:a', { text: 'halb', uploads: [{ key: 'k', name: 'n', file: image }] });
    saveDraft('new', { text: 'neu', uploads: [] });
    expect(readDraft('chat:a').text).toBe('halb');
    expect(readDraft('chat:a').uploads[0].file?.id).toBe('f1');
    expect(readDraft('new').text).toBe('neu');
    expect(readDraft('chat:b')).toEqual({ text: '', uploads: [] });
    saveDraft('chat:a', { text: '', uploads: [] });
    expect(readDraft('chat:a').text).toBe('');
  });

  it('an upload that finishes after the chat was left lands in that chat’s draft, not in the shown one', () => {
    saveDraft('chat:a', { text: '', uploads: [{ key: 'k1', name: 'a.pdf', file: null }] });
    const shown = vi.fn();
    const release = bindDraft('chat:b', shown);
    patchUploads('chat:a', (u) => u.map((x) => ({ ...x, file: { ...image, kind: 'text', name: 'a.pdf' } })));
    expect(shown).not.toHaveBeenCalled();
    expect(readDraft('chat:a').uploads[0].file?.name).toBe('a.pdf');
    // The shown chat gets its changes through the input's state.
    patchUploads('chat:b', (u) => u);
    expect(shown).toHaveBeenCalledTimes(1);
    release();
    patchUploads('chat:b', (u) => [...u, { key: 'k2', name: 'b', file: null }]);
    expect(shown).toHaveBeenCalledTimes(1);
    expect(readDraft('chat:b').uploads).toHaveLength(1);
  });

  it('another user never sees the drafts of the last one', () => {
    setDraftOwner('u1');
    saveDraft('chat:a', { text: 'geheim', uploads: [] });
    setDraftOwner('u1');
    expect(readDraft('chat:a').text).toBe('geheim');
    setDraftOwner('u2');
    expect(readDraft('chat:a').text).toBe('');
    setDraftOwner(null);
    expect(readDraft('chat:a').text).toBe('');
  });

  it('a deleted chat and a temporary chat left lose their drafts (chat view and panel)', async () => {
    saveDraft('chat:d', { text: 'a', uploads: [] });
    saveDraft('panel:d', { text: 'b', uploads: [] });
    saveDraft('chat:keep', { text: 'c', uploads: [] });
    await deleteChat('d');
    expect(readDraft('chat:d').text).toBe('');
    expect(readDraft('panel:d').text).toBe('');
    expect(readDraft('chat:keep').text).toBe('c');
    saveDraft('chat:t', { text: 'tmp', uploads: [] });
    discardTemporary('t');
    expect(readDraft('chat:t').text).toBe('');
  });

  it('keys of the chat view', () => {
    expect(chatDraftKey('x')).toBe('chat:x');
    expect(chatDraftKey(null, 'f')).toBe('folder:f');
    expect(chatDraftKey(null)).toBe('new');
  });

  it('the inputs of the chat view and the panel have their keys', () => {
    const screen = readFileSync(new URL('../src/screens/ai/ChatScreen.tsx', import.meta.url), 'utf8');
    const panel = readFileSync(new URL('../src/workspace/AiPanel.tsx', import.meta.url), 'utf8');
    expect(screen.match(/draftKey=\{chatDraftKey\(/g)).toHaveLength(3);
    expect(panel).toContain('draftKey={`panel:${chat?.id ?? \'new\'}`}');
  });
});

describe('Q-43: a temporary chat only offers to keep its content', () => {
  it('menu: export, save as note, delete (and since 2.25 fork, which keeps it too)', () => {
    expect([...chatMenuActions({ temporary: true })].sort()).toEqual(['delete', 'export', 'fork', 'keep', 'note']);
    expect(chatMenuActions({ temporary: false }).has('pin')).toBe(true);
    expect(chatMenuActions({ temporary: false }).has('archive')).toBe(true);
  });

  it('a change never puts a temporary chat (back) into the list', async () => {
    api.updateAiChat.mockResolvedValue(chat('t', { temporary: true, pinned: true }));
    await updateChat('t', { pinned: true });
    expect(useAi.getState().chats).toEqual([]);
  });
});

describe('Q-45: files dropped anywhere on the chat', () => {
  it('only drags with files count', () => {
    expect(isFileDrag(['Files'])).toBe(true);
    expect(isFileDrag(['text/plain', 'Files'])).toBe(true);
    expect(isFileDrag(['application/x-vault-chat'])).toBe(false);
    expect(isFileDrag(['application/x-vault-path', 'text/plain'])).toBe(false);
    expect(isFileDrag(null)).toBe(false);
  });

  it('the hint stays while moving over children and goes on leaving or dropping', () => {
    let d = 0;
    d = nextDragDepth(d, 'enter'); // zone
    d = nextDragDepth(d, 'enter'); // a child
    d = nextDragDepth(d, 'leave'); // the zone left for the child
    expect(d).toBe(1);
    d = nextDragDepth(d, 'leave');
    expect(d).toBe(0);
    expect(nextDragDepth(0, 'leave')).toBe(0);
    expect(nextDragDepth(3, 'drop')).toBe(0);
  });

  /** A drag event on a fake window (the guard only reads types, defaultPrevented and dataTransfer.dropEffect). */
  const dragEvent = (type: string, types: string[], handled = false) => {
    const e = new Event(type, { cancelable: true });
    Object.defineProperty(e, 'dataTransfer', { value: { types, files: [], dropEffect: 'copy' } });
    if (handled) e.preventDefault();
    return e as Event & { dataTransfer: { dropEffect: string } };
  };

  it('elsewhere in the AI mode (sidebar, gallery, live view) a dropped file is refused, not opened', () => {
    const win = new EventTarget();
    const release = guardStrayFileDrops(win);
    const over = dragEvent('dragover', ['Files']);
    win.dispatchEvent(over);
    expect(over.defaultPrevented).toBe(true);
    expect(over.dataTransfer.dropEffect).toBe('none');
    const drop = dragEvent('drop', ['Files']);
    win.dispatchEvent(drop);
    expect(drop.defaultPrevented).toBe(true);
    // A chat dragged into a folder of the sidebar stays as it is.
    const chatDrag = dragEvent('dragover', ['application/x-vault-chat']);
    win.dispatchEvent(chatDrag);
    expect(chatDrag.defaultPrevented).toBe(false);
    expect(chatDrag.dataTransfer.dropEffect).toBe('copy');
    // What the chat area took already is left alone.
    const taken = dragEvent('dragover', ['Files'], true);
    win.dispatchEvent(taken);
    expect(taken.dataTransfer.dropEffect).toBe('copy');
    release();
    const after = dragEvent('drop', ['Files']);
    win.dispatchEvent(after);
    expect(after.defaultPrevented).toBe(false);
  });

  it('the drop zone takes files only where an input that takes them is shown', () => {
    const cfg = (enabled: boolean, models = 1) => ({ files: { enabled }, models: Array.from({ length: models }, (_, i) => model(`m${i}`)) }) as unknown as AiClientConfig;
    expect(canDropFiles(cfg(true), true)).toBe(true);
    expect(canDropFiles(cfg(true), false)).toBe(false);
    expect(canDropFiles(cfg(false), true)).toBe(false);
    expect(canDropFiles(cfg(true, 0), true)).toBe(false);
    expect(canDropFiles(null, true)).toBe(false);
  });

  it('the chat area, the AI mode and the panel use them', () => {
    const screen = readFileSync(new URL('../src/screens/ai/ChatScreen.tsx', import.meta.url), 'utf8');
    const panel = readFileSync(new URL('../src/workspace/AiPanel.tsx', import.meta.url), 'utf8');
    expect(screen).toContain('<main className="ai-main" {...drop.props}>');
    expect(screen).toContain('guardStrayFileDrops(window)');
    expect(panel).toMatch(/<aside ref=\{panelRef\}[^>]*drop\.props/);
  });
});

describe('Q-46: a picture for a model that does not see pictures', () => {
  const models = [model('blind'), model('seer', { vision: true }), model('main', { vision: true, isDefault: true }), model('painter', { kind: 'image', vision: true })];
  it('warns and offers a model that sees (the default first, no image model)', () => {
    const w = visionWarning([image], models[0], models);
    expect(w?.model.id).toBe('blind');
    expect(w?.alternative?.id).toBe('main');
    expect(visionWarning([image], models[0], [models[0], models[1]])?.alternative?.id).toBe('seer');
    expect(visionWarning([image], models[0], [models[0]])?.alternative).toBeNull();
  });
  it('the line is a live region that is always there and is filled when needed', () => {
    const quiet = renderToStaticMarkup(createElement(VisionWarning, { warning: null, onSwitch: () => undefined }));
    expect(quiet).toBe('<div class="ai-vision-warning" role="status"></div>');
    const loud = renderToStaticMarkup(createElement(VisionWarning, { warning: visionWarning([image], models[0], models), onSwitch: () => undefined }));
    expect(loud).toContain('role="status"');
    expect(loud).toContain('BLIND sieht keine Bilder');
    expect(loud).toContain('Zu MAIN wechseln');
    // Q-60: the sign and the text are one piece (the sign never stands alone above the text at 375 px).
    expect(loud).toMatch(/<span class="ai-vision-text"><svg[^>]*>.*?<\/svg><span>BLIND sieht keine Bilder/);
    const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.ai-vision-text \{ display: flex; align-items: flex-start;[^}]*min-width: 0;/);
  });
  it('no warning without a picture, for a seeing model or an image model', () => {
    expect(visionWarning([{ ...image, kind: 'text' }], models[0], models)).toBeNull();
    expect(visionWarning([image], models[1], models)).toBeNull();
    expect(visionWarning([image], model('p', { kind: 'image' }), models)).toBeNull();
    expect(visionWarning([image], undefined, models)).toBeNull();
  });
});

describe('Q-48: variants stay while an answer runs', () => {
  const messages = [msg('u', 'user', null), msg('a1', 'assistant', 'u'), msg('a22', 'assistant', 'u')];
  it('busy: a stream here or an answer running on the server', () => {
    expect(isChatBusy(chat('c', { messages }), { s: { chatId: 'c', messageId: 'a22', startedAt: 0, lastDeltaAt: null, chars: 0 } })).toBe(true);
    expect(isChatBusy(chat('c', { messages: [...messages, msg('a333', 'assistant', 'u', { status: 'streaming' })] }), {})).toBe(true);
    expect(isChatBusy(chat('c', { messages }), {})).toBe(false);
  });
  it('switchVariant does nothing while busy', () => {
    useAi.setState({ chat: chat('c', { messages, currentLeafId: 'a22' }), streams: { s: { chatId: 'c', messageId: 'a22', startedAt: 0, lastDeltaAt: null, chars: 0 } } });
    switchVariant(messages[2], -1);
    expect(useAi.getState().chat?.currentLeafId).toBe('a22');
    expect(api.updateAiChat).not.toHaveBeenCalled();
    useAi.setState({ streams: {} });
    api.updateAiChat.mockResolvedValue(chat('c'));
    switchVariant(messages[2], -1);
    expect(useAi.getState().chat?.currentLeafId).toBe('a1');
  });
});

describe('Q-49 … Q-52: the answer row', () => {
  it('Q-49: after a reload a waiting approval says so in the status line', () => {
    const m = msg('a', 'assistant', 'u', { status: 'streaming', extra: { pendingApproval: { callId: 'c1' } as never } });
    expect(fallbackStream('c', m).phase).toBe('approval');
    expect(fallbackStream('c', msg('b', 'assistant', 'u', { status: 'streaming' })).phase).toBeUndefined();
  });

  it('Q-50: an empty error offers no copy, read aloud, edit or second regenerate', () => {
    const empty = answerActions(msg('a', 'assistant', 'u', { status: 'error', content: '' }), true);
    expect(empty).toMatchObject({ copy: false, readAloud: false, edit: false, regenerate: false });
    const partial = answerActions(msg('a', 'assistant', 'u', { status: 'error', content: 'halb' }), true);
    expect(partial).toMatchObject({ copy: true, edit: true, regenerate: true });
  });

  it('Q-51: a cut answer can go on, in the last answer only', () => {
    const cut = msg('a', 'assistant', 'u', { extra: { truncated: true } });
    expect(answerActions(cut, true).continueCut).toBe(true);
    expect(answerActions(cut, false).continueCut).toBe(false);
    expect(answerActions(msg('a', 'assistant', 'u'), true).continueCut).toBe(false);
  });

  it('Q-51: the button says “Weitermachen” (English “Continue”, not “Next”) after both limits', () => {
    expect(continueLabel()).toBe('Weitermachen');
    setLanguage('en');
    try {
      expect(continueLabel()).toBe('Continue');
    } finally {
      setLanguage('de');
    }
    const src = readFileSync(new URL('../src/screens/ai/Message.tsx', import.meta.url), 'utf8');
    // Both limits and, since Q-128, an answer interrupted by a restart.
    expect(src.match(/\{continueLabel\(\)\}/g)).toHaveLength(3);
    expect(src).not.toContain("t('Weiter')");
  });

  it('Q-52: tokens per second in the language of the interface', () => {
    expect(tokensPerSecond(237, 10_000, 'de-DE')).toBe('23,7 Tokens/s');
    expect(tokensPerSecond(237, 10_000, 'en-US')).toBe('23.7 Tokens/s');
    expect(tokensPerSecond(200, 10_000, 'de-DE')).toBe('20 Tokens/s');
    expect(tokensPerSecond(null, 10_000, 'de-DE')).toBeNull();
    expect(tokensPerSecond(10, 0, 'de-DE')).toBeNull();
  });
});

describe('Q-53: shortcuts of the AI mode', () => {
  const mac = isMac();
  const ev = (init: Partial<KeyboardEvent>) => ({ key: 'a', code: 'KeyA', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...init }) as KeyboardEvent;
  const mod = mac ? { metaKey: true } : { ctrlKey: true };

  it('defaults like ChatGPT: ⇧⌘O new chat, ⇧Esc into the input, ↑ edits', () => {
    expect(DEFAULT_HOTKEYS['ai.new']).toBe('Mod+Shift+O');
    expect(DEFAULT_HOTKEYS['ai.focus']).toBe('Shift+Escape');
    expect(DEFAULT_HOTKEYS['ai.editLast']).toBe('ArrowUp');
    expect(aiShortcut(ev({ ...mod, shiftKey: true, key: 'O', code: 'KeyO' }))).toBe('new');
    expect(aiShortcut(ev({ shiftKey: true, key: 'Escape', code: 'Escape' }))).toBe('focus');
    expect(aiShortcut(ev({ key: 'Escape', code: 'Escape' }))).toBeNull();
    expect(aiShortcut(ev({ ...mod, key: 'o', code: 'KeyO' }))).toBeNull();
  });

  it('↑ edits the last question only in an empty input', () => {
    const up = ev({ key: 'ArrowUp', code: 'ArrowUp' });
    expect(editLastPressed(up, { text: '', attachments: 0 })).toBe(true);
    expect(editLastPressed(up, { text: 'x', attachments: 0 })).toBe(false);
    expect(editLastPressed(up, { text: '', attachments: 1 })).toBe(false);
    expect(editLastPressed(up, { text: '', attachments: 0, composing: true })).toBe(false);
    expect(editLastPressed(ev({ key: 'ArrowUp', code: 'ArrowUp', shiftKey: true }), { text: '', attachments: 0 })).toBe(false);
    const list = [msg('u1', 'user', null), msg('a1', 'assistant', 'u1'), msg('u22', 'user', 'a1'), msg('a22', 'assistant', 'u22')];
    expect(lastOwnQuestion(list)?.id).toBe('u22');
    expect(lastOwnQuestion([])).toBeNull();
  });

  it('settings: AI keys clash with the vault’s (its panel), ⇧Esc can be recorded, ↑ does not become a letter', () => {
    expect(hotkeyScopesClash('ai', 'vault')).toBe(true);
    expect(hotkeyScopesClash('vault', 'ai')).toBe(true);
    expect(hotkeyScopesClash('ai', 'home')).toBe(false);
    expect(hotkeyScopesClash('home', 'vault')).toBe(false);
    expect(hotkeyScopesClash('global', 'graph')).toBe(true);
    expect(cancelsRecording({ key: 'Escape', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false })).toBe(true);
    expect(cancelsRecording({ key: 'Escape', shiftKey: true, altKey: false, ctrlKey: false, metaKey: false })).toBe(false);
    expect(acceptsRecorded('ai.editLast', 'ArrowUp')).toBe(true);
    expect(acceptsRecorded('ai.editLast', 'Mod+ArrowUp')).toBe(true);
    expect(acceptsRecorded('ai.editLast', 'Alt+E')).toBe(true);
    expect(acceptsRecorded('ai.editLast', 'E')).toBe(false);
    expect(acceptsRecorded('ai.editLast', 'Shift+E')).toBe(false);
    expect(acceptsRecorded('ai.editLast', 'Space')).toBe(false);
    expect(acceptsRecorded('graph.rotate', 'Space')).toBe(true);
    const src = readFileSync(new URL('../src/screens/SettingsDialog.tsx', import.meta.url), 'utf8');
    for (const fn of ['hotkeyScopesClash(a.scope, b.scope)', 'cancelsRecording(e)', 'acceptsRecorded(recording, spec)']) expect(src).toContain(fn);
  });

  it('they are listed in the shortcut overview', () => {
    const src = readFileSync(new URL('../src/lib/command-catalog.ts', import.meta.url), 'utf8');
    for (const id of ['ai.new', 'ai.focus', 'ai.editLast']) expect(src).toContain(`id: '${id}'`);
  });
});
