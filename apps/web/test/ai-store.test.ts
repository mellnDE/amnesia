import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiChatDTO } from '@vault/shared';

// The store talks to the server through `api`; everything around it is stubbed.
const api = vi.hoisted(() => ({ aiChat: vi.fn(), deleteAiChat: vi.fn(), keepAiChat: vi.fn() }));
vi.mock('../src/lib/connection', () => ({ api }));
vi.mock('../src/lib/router', () => ({ navigate: vi.fn() }));
vi.mock('../src/lib/store', () => ({ toast: vi.fn(), toastError: vi.fn(), useApp: { getState: () => ({ info: null }) } }));
vi.mock('../src/lib/ai', () => ({ refreshInfo: vi.fn() }));
vi.mock('../src/lib/settings', () => ({ settingsNow: () => ({ ai: { webSearch: false } }) }));

const { discardTemporary, keepChat, leaveAi, openChat, useAi } = await import('../src/screens/ai/store');

const chat = (id: string, temporary = false) => ({ id, title: id, folderId: null, pinned: false, archived: false, temporary, modelId: null, createdAt: '', updatedAt: '', messages: [], currentLeafId: null }) as unknown as AiChatDTO;

/** A promise resolved from outside (a load still running). */
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

beforeEach(() => {
  api.aiChat.mockReset();
  api.deleteAiChat.mockReset().mockResolvedValue(undefined);
  useAi.setState({ chat: null, chats: [], archived: null, results: null, loadingChat: false, streams: {} });
});

describe('keeping a temporary chat (2.26, T1)', () => {
  it('a kept chat stays in the list and is not deleted when it is left', async () => {
    const tmp = chat('t1', true);
    useAi.setState({ chat: tmp, chats: [tmp], temporary: true });
    api.keepAiChat.mockResolvedValue(chat('t1', false));
    expect(await keepChat('t1')).toBe(true);
    expect(useAi.getState().chat?.temporary).toBe(false);
    expect(useAi.getState().temporary).toBe(false);
    expect(useAi.getState().chats.map((c) => [c.id, c.temporary])).toEqual([['t1', false]]);
    leaveAi();
    expect(api.deleteAiChat).not.toHaveBeenCalled();
    expect(useAi.getState().chats.map((c) => c.id)).toEqual(['t1']);
  });

  it('a refused keep (space full) leaves the chat temporary', async () => {
    const tmp = chat('t1', true);
    useAi.setState({ chat: tmp, chats: [tmp] });
    api.keepAiChat.mockRejectedValue(Object.assign(new Error('Speicherplatz'), { status: 400 }));
    expect(await keepChat('t1')).toBe(false);
    expect(useAi.getState().chat?.temporary).toBe(true);
  });
});

describe('temporary chats leave the sidebar when they are left (B-10)', () => {
  it('discardTemporary deletes the chat and drops it from all lists', () => {
    const tmp = chat('t1', true);
    useAi.setState({ chats: [tmp, chat('a')], results: [{ id: 't1', title: 't1', snippet: '', updatedAt: '', messageId: null, archived: false }], archived: [] });
    discardTemporary('t1');
    expect(api.deleteAiChat).toHaveBeenCalledWith('t1');
    expect(useAi.getState().chats.map((c) => c.id)).toEqual(['a']);
    expect(useAi.getState().results).toEqual([]);
  });

  it('opening another chat removes the temporary one at once, also from the view', async () => {
    const tmp = chat('t1', true);
    useAi.setState({ chat: tmp, chats: [tmp, chat('a')] });
    const load = deferred<AiChatDTO>();
    api.aiChat.mockReturnValue(load.promise);
    const done = openChat('a');
    expect(useAi.getState().chats.map((c) => c.id)).toEqual(['a']);
    expect(useAi.getState().chat).toBeNull();
    load.resolve(chat('a'));
    await done;
    expect(useAi.getState().chat?.id).toBe('a');
  });

  it('the switches of a left temporary chat do not become the new chat input (T → B → C before B arrived)', async () => {
    // Start in the new chat: its input (think off) is kept when the temporary chat opens.
    useAi.setState({ think: false });
    api.aiChat.mockResolvedValueOnce(chat('t1', true));
    await openChat('t1');
    useAi.setState({ chats: [chat('t1', true)], think: true });
    const b = deferred<AiChatDTO>();
    api.aiChat.mockImplementation((id: string) => (id === 'b' ? b.promise : Promise.resolve(chat(id))));
    const toB = openChat('b');
    await openChat('c');
    b.resolve(chat('b'));
    await toB;
    expect(useAi.getState().chat?.id).toBe('c');
    await openChat(null);
    expect(useAi.getState().think).toBe(false);
  });

  it('leaving the chat view drops it as well', () => {
    const tmp = chat('t1', true);
    useAi.setState({ chat: tmp, chats: [tmp] });
    leaveAi();
    expect(useAi.getState().chats).toEqual([]);
    expect(useAi.getState().chat).toBeNull();
  });

  it('a temporary chat still answering is deleted once done, but leaves the list at once', () => {
    const tmp = chat('t1', true);
    useAi.setState({ chats: [tmp], streams: { m1: { chatId: 't1', messageId: 'm1', startedAt: 0, lastDeltaAt: null, chars: 0 } } });
    discardTemporary('t1');
    expect(useAi.getState().chats).toEqual([]);
    expect(api.deleteAiChat).not.toHaveBeenCalled();
    useAi.setState({ streams: {} });
    expect(api.deleteAiChat).toHaveBeenCalledWith('t1');
  });
});

describe('openChat never stays loading (B-11)', () => {
  it('asking for the chat already shown ends the load of another chat', async () => {
    useAi.setState({ chat: chat('a'), chats: [chat('a'), chat('b')] });
    const load = deferred<AiChatDTO>();
    api.aiChat.mockReturnValue(load.promise);
    const loadingB = openChat('b');
    expect(useAi.getState().loadingChat).toBe(true);
    // Back to A before B arrived (A → B → A in the address).
    await openChat('a');
    expect(useAi.getState().loadingChat).toBe(false);
    load.resolve(chat('b'));
    await loadingB;
    // The dropped load does not replace the chat asked for last.
    expect(useAi.getState().chat?.id).toBe('a');
    expect(useAi.getState().loadingChat).toBe(false);
  });

  it('the newest of two loads wins', async () => {
    const b = deferred<AiChatDTO>();
    const c = deferred<AiChatDTO>();
    api.aiChat.mockImplementation((id: string) => (id === 'b' ? b.promise : c.promise));
    const first = openChat('b');
    const second = openChat('c');
    c.resolve(chat('c'));
    await second;
    b.resolve(chat('b'));
    await first;
    expect(useAi.getState().chat?.id).toBe('c');
    expect(useAi.getState().loadingChat).toBe(false);
  });
});
