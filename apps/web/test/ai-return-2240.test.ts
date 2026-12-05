import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiChatDTO } from '@vault/shared';

/**
 * R2-F05 (2.24): a chat open in a second tab caught up only by chance – no running answer shown, its question refused
 * (409) and queued unseen. Back in the window (visible again, focus) the open chat is loaded anew (`since`).
 */
const api = vi.hoisted(() => ({ aiChat: vi.fn(), aiChatSince: vi.fn() }));
vi.mock('../src/lib/connection', () => ({ api, IS_NATIVE: false }));
vi.mock('../src/lib/router', () => ({ navigate: vi.fn() }));
vi.mock('../src/lib/store', () => ({ toast: vi.fn(), toastError: vi.fn(), useApp: { getState: () => ({ info: null }) } }));
vi.mock('../src/lib/ai', () => ({ refreshInfo: vi.fn() }));
vi.mock('../src/lib/settings', () => ({ settingsNow: () => ({ ai: { webSearch: false, imageAspect: null }, hotkeys: {} }), useSettings: vi.fn() }));

// A stand-in for the page: events and its visibility.
const doc = Object.assign(new EventTarget(), { visibilityState: 'hidden' as 'hidden' | 'visible' });
const win = new EventTarget();
vi.stubGlobal('document', doc);
vi.stubGlobal('window', win);

const { refreshOnReturn, useAi } = await import('../src/screens/ai/store');

const chat = (id: string, extra: Partial<AiChatDTO> = {}) =>
  ({ id, title: id, folderId: null, pinned: false, archived: false, temporary: false, modelId: null, createdAt: '', updatedAt: '', messages: [], currentLeafId: null, systemPrompt: '', params: {}, ...extra }) as unknown as AiChatDTO;

beforeEach(() => {
  api.aiChatSince.mockReset();
  doc.visibilityState = 'hidden';
  useAi.setState({ chat: chat('c1'), streams: {} });
});

describe('R2-F05: back in the window', () => {
  it('loads the open chat when the page becomes visible or gets the focus, not while hidden; stops after cleanup', async () => {
    const fresh = chat('c1', { title: 'neu' });
    api.aiChatSince.mockResolvedValue({ stamp: 's1', chat: fresh });
    const stop = refreshOnReturn();
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(api.aiChatSince).not.toHaveBeenCalled();
    doc.visibilityState = 'visible';
    doc.dispatchEvent(new Event('visibilitychange'));
    await vi.waitFor(() => expect(useAi.getState().chat?.title).toBe('neu'));
    expect(api.aiChatSince).toHaveBeenCalledWith('c1', undefined);
    win.dispatchEvent(new Event('focus'));
    expect(api.aiChatSince).toHaveBeenCalledTimes(2);
    stop();
    win.dispatchEvent(new Event('focus'));
    expect(api.aiChatSince).toHaveBeenCalledTimes(2);
  });
  it('leaves a chat alone that streams in this tab', () => {
    useAi.setState({ streams: { m1: { chatId: 'c1' } as never } });
    const stop = refreshOnReturn();
    doc.visibilityState = 'visible';
    win.dispatchEvent(new Event('focus'));
    expect(api.aiChatSince).not.toHaveBeenCalled();
    stop();
  });
});
