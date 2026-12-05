import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiChatDTO, AiChatSearchHit, AiMessageDTO } from '@vault/shared';

/** 2.18.2, package X: the sidebar search with snippet, archive and the jump to the message (Q-47), the list order (Q-54). */

const api = vi.hoisted(() => ({ searchAiChats: vi.fn(), updateAiChat: vi.fn(), aiChat: vi.fn(), editAiMessage: vi.fn() }));
const navigate = vi.hoisted(() => vi.fn());
const reveal = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/connection', () => ({ api }));
vi.mock('../src/lib/router', () => ({ navigate }));
vi.mock('../src/lib/store', () => ({ toast: vi.fn(), toastError: vi.fn(), useApp: { getState: () => ({ info: null }) } }));
vi.mock('../src/lib/ai', () => ({ refreshInfo: vi.fn() }));
vi.mock('../src/lib/settings', () => ({ settingsNow: () => ({ ai: { webSearch: false } }) }));
vi.mock('../src/screens/ai/jump', async (orig) => ({ ...(await orig<typeof import('../src/screens/ai/jump')>()), revealMessage: reveal }));

const { editAnswer, openChatHit, searchChats, searchKey, useAi } = await import('../src/screens/ai/store');
const jump = await vi.importActual<typeof import('../src/screens/ai/jump')>('../src/screens/ai/jump');
const { byLastUse, hitDate, searchAnnouncement } = await import('../src/screens/ai/sidebar-list');

const hit = (id: string, messageId: string | null = null): AiChatSearchHit => ({ id, title: 'Gleich', snippet: `… <mark>Kuchen</mark> ${id}`, updatedAt: '2026-10-20T10:00:00.000Z', messageId, archived: false });
const msg = (id: string, parentId: string | null, role: 'user' | 'assistant', createdAt: string) => ({ id, parentId, role, content: id, createdAt }) as unknown as AiMessageDTO;
/** A question answered twice: the visible path is the newer answer b2, the older b1 hangs beside it. */
const chat = { id: 'c1', title: 'Gleich', messages: [msg('q', null, 'user', '1'), msg('b1', 'q', 'assistant', '2'), msg('b2', 'q', 'assistant', '3')], currentLeafId: 'b2' } as unknown as AiChatDTO;

/** A promise resolved from outside (a search still running). */
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

beforeEach(() => {
  for (const f of [api.searchAiChats, api.updateAiChat, navigate, reveal]) f.mockReset();
  api.updateAiChat.mockResolvedValue(chat);
  reveal.mockResolvedValue(true);
  useAi.setState({ chat: null, chats: [], archived: null, results: null, resultsFor: null, loadingChat: false, streams: {} });
});
afterEach(() => vi.useRealTimers());

describe('sidebar search (Q-47)', () => {
  it('asks the search route (snippet, message) – in the archive view the archive', async () => {
    api.searchAiChats.mockResolvedValueOnce([hit('a', 'm1')]);
    await searchChats(' kuchen ');
    expect(api.searchAiChats).toHaveBeenLastCalledWith('kuchen', { limit: 50, archived: false });
    expect(useAi.getState().results).toEqual([hit('a', 'm1')]);
    expect(useAi.getState().resultsFor).toBe(searchKey('kuchen', false));
    api.searchAiChats.mockResolvedValueOnce([]);
    await searchChats('kuchen', true);
    expect(api.searchAiChats).toHaveBeenLastCalledWith('kuchen', { limit: 50, archived: true });
    // Not the key of the active chats: the column shows "Suche …" until the archive's answer is there.
    expect(useAi.getState().resultsFor).toBe(searchKey('kuchen', true));
    expect(searchKey('kuchen', true)).not.toBe(searchKey('kuchen', false));
  });

  it('one letter is no search; an older answer arriving late is dropped', async () => {
    await searchChats('k');
    expect(api.searchAiChats).not.toHaveBeenCalled();
    expect(useAi.getState().results).toBeNull();
    const slow = deferred<AiChatSearchHit[]>();
    api.searchAiChats.mockReturnValueOnce(slow.promise).mockResolvedValueOnce([hit('neu')]);
    const first = searchChats('ku');
    await searchChats('kuchen');
    slow.resolve([hit('alt')]);
    await first;
    expect(useAi.getState().results?.map((h) => h.id)).toEqual(['neu']);
    expect(useAi.getState().resultsFor).toBe(searchKey('kuchen', false));
  });

  it('a hit opens its chat, shows the variant with the message and jumps to it', async () => {
    const done = openChatHit(hit('c1', 'b1'));
    expect(navigate).toHaveBeenCalledWith({ name: 'ai', chatId: 'c1' });
    // The chat arrives (opened by the chat view).
    useAi.setState({ chat, loadingChat: false });
    expect(await done).toBe(true);
    expect(useAi.getState().chat?.currentLeafId).toBe('b1');
    expect(api.updateAiChat).toHaveBeenCalledWith('c1', { currentLeafId: 'b1' });
    expect(reveal).toHaveBeenCalledWith('b1');
  });

  it('a hit on the visible path keeps the variant; a title hit only opens the chat', async () => {
    useAi.setState({ chat });
    expect(await openChatHit(hit('c1', 'q'))).toBe(true);
    expect(api.updateAiChat).not.toHaveBeenCalled();
    expect(reveal).toHaveBeenCalledWith('q');
    reveal.mockClear();
    expect(await openChatHit(hit('c1', null))).toBe(false);
    expect(reveal).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledTimes(2);
  });
});

describe('the jump to a message (Q-47)', () => {
  it('finds the leaf that shows a message', () => {
    expect(jump.leafShowing(chat, 'b1')).toBe('b1');
    expect(jump.leafShowing(chat, 'q')).toBeNull();
    expect(jump.leafShowing(chat, 'b2')).toBeNull();
    expect(jump.leafShowing(chat, 'fehlt')).toBeNull();
  });

  it('waits for the message, scrolls it into view (again after the view settled) and marks it briefly', async () => {
    vi.useFakeTimers();
    const attrs = new Set<string>();
    const el = { isConnected: true, scrollIntoView: vi.fn(), setAttribute: (k: string) => attrs.add(k), removeAttribute: (k: string) => attrs.delete(k) };
    let rendered = false;
    const root = { querySelector: vi.fn((sel: string) => (rendered && sel === '[data-message="b1"]' ? el : null)) };
    const found = jump.revealMessage('b1', root as never);
    await vi.advanceTimersByTimeAsync(120);
    expect(el.scrollIntoView).not.toHaveBeenCalled();
    rendered = true;
    await vi.advanceTimersByTimeAsync(60);
    expect(await found).toBe(true);
    expect(el.scrollIntoView).toHaveBeenCalledWith({ block: 'center' });
    expect(attrs.has('data-jump')).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(el.scrollIntoView).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(jump.JUMP_MARK_MS);
    expect(attrs.has('data-jump')).toBe(false);
  });

  it('gives up when the message never shows; odd ids are no selector', async () => {
    vi.useFakeTimers();
    const root = { querySelector: vi.fn(() => null) };
    const found = jump.revealMessage('b1', root as never, 300);
    await vi.advanceTimersByTimeAsync(400);
    expect(await found).toBe(false);
    expect(await jump.revealMessage('x"] *', root as never)).toBe(false);
  });
});

describe('order of the chat column (Q-54)', () => {
  it('pinned first, then by the last message – also after a change in place', () => {
    const c = (id: string, updatedAt: string, pinned = false) => ({ id, updatedAt, pinned });
    // Restored from the archive (put first by the store) and just unpinned: back in their place by time.
    const list = [c('alt-zurück', '2025-01-01T00:00:00.000Z'), c('gelöst', '2025-06-01T00:00:00.000Z'), c('neu', '2026-10-20T10:00:00.000Z'), c('pin', '2024-01-01T00:00:00.000Z', true)];
    expect(byLastUse(list).map((x) => x.id)).toEqual(['pin', 'neu', 'gelöst', 'alt-zurück']);
  });

  it('labels a hit with the clock today, "Gestern", else the day', () => {
    const now = new Date('2026-10-21T12:00:00.000Z');
    expect(hitDate('2026-10-21T09:30:00.000Z', now)).toMatch(/\d{1,2}:\d{2}/);
    expect(hitDate('2026-10-20T09:30:00.000Z', now)).toBe('Gestern');
    expect(hitDate('2026-03-02T09:30:00.000Z', now)).not.toMatch(/2026/);
    expect(hitDate('2025-03-02T09:30:00.000Z', now)).toMatch(/2025/);
  });
});

describe('review of package X (sidebar search)', () => {
  it('does not switch the variant while an answer runs: it only jumps to a visible message', async () => {
    const running = { ...chat, messages: [...chat.messages.slice(0, 2), { ...chat.messages[2], status: 'streaming' }] } as AiChatDTO;
    useAi.setState({ chat: running });
    expect(await openChatHit(hit('c1', 'b1'))).toBe(false);
    expect(useAi.getState().chat?.currentLeafId).toBe('b2');
    expect(api.updateAiChat).not.toHaveBeenCalled();
    expect(reveal).not.toHaveBeenCalled();
    expect(await openChatHit(hit('c1', 'q'))).toBe(true);
    expect(reveal).toHaveBeenCalledWith('q');
    // A message the chat does not have (deleted since): only opened.
    reveal.mockClear();
    expect(await openChatHit(hit('c1', 'weg'))).toBe(false);
    expect(reveal).not.toHaveBeenCalled();
  });

  it('editing an answer moves the chat up in the list (Q-54)', async () => {
    const old = { id: 'c1', title: 'Alt', folderId: null, pinned: false, archived: false, temporary: false, modelId: null, createdAt: '', updatedAt: '2025-01-01T00:00:00.000Z' };
    const other = { ...old, id: 'c2', updatedAt: '2026-10-20T00:00:00.000Z' };
    useAi.setState({ chat, chats: [other, old] });
    api.editAiMessage.mockResolvedValueOnce({ ...chat.messages[2], content: 'neu' });
    await editAnswer(chat.messages[2], 'neu');
    const list = useAi.getState().chats;
    expect(list[0].id).toBe('c1');
    expect(list[0].updatedAt > other.updatedAt).toBe(true);
  });

  it('the live region names the state of the search', () => {
    expect(searchAnnouncement(false, false, 3)).toBe('');
    expect(searchAnnouncement(true, true, 3)).toBe('Suche …');
    expect(searchAnnouncement(true, false, 0)).toBe('Keine Treffer');
    expect(searchAnnouncement(true, false, 1)).toBe('1 Treffer');
    expect(searchAnnouncement(true, false, 4)).toBe('4 Treffer');
  });

  it('the tooltip names the last message (the list sorts by it)', async () => {
    const { EN } = await import('@vault/shared');
    expect(EN['Letzte Nachricht: {date}']).toBe('Last message: {date}');
    expect(EN['Zuletzt geändert: {date}']).toBeUndefined();
  });
});
