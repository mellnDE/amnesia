import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { setLanguage, type AiChatDTO, type AiChatForks, type AiForkOf } from '@vault/shared';

/**
 * Forks in the web UI (2.25, C2): the fork bar's chips (original, this fork, own and others' forks, deleted original),
 * the line in the thread, the menu gating (own, temporary, read-only shared chats of package B), live reloads, the
 * arrow keys, and `forkChat` in the store.
 */
const api = vi.hoisted(() => ({ aiForkChat: vi.fn(), aiChat: vi.fn(), aiChatForks: vi.fn(), updateAiChat: vi.fn() }));
const navigate = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => vi.fn());
const toastError = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/connection', () => ({ api, IS_NATIVE: false }));
vi.mock('../src/lib/router', () => ({ navigate }));
vi.mock('../src/lib/store', () => ({ toast, toastError, useApp: Object.assign((sel: (s: unknown) => unknown) => sel({ info: null, user: null }), { getState: () => ({ info: null }) }) }));
vi.mock('../src/lib/ai', () => ({ refreshInfo: vi.fn() }));
vi.mock('../src/lib/settings', () => ({ settingsNow: () => ({ ai: { webSearch: false, imageAspect: null }, hotkeys: {} }), useSettings: vi.fn() }));
vi.mock('react', async (orig) => {
  const react = await orig<typeof import('react')>();
  return { ...react, useSyncExternalStore: <T,>(sub: (l: () => void) => () => void, get: () => T, server?: () => T) => react.useSyncExternalStore(sub, get, server ?? get) };
});

const { forkChat, updateChat, useAi } = await import('../src/screens/ai/store');
const { canForkAt, chatAccess, chatMenuActions } = await import('../src/screens/ai/chat-ui');
const { forkBarChips, forkBarReloadOn, forkBarShown, forkMark, forkScope, nextChipIndex, originalDeleted } = await import('../src/screens/ai/fork-bar');
const { ForkBar, ForkMark } = await import('../src/screens/ai/ForkBar');

const NOW = new Date('2026-11-07T12:00:00Z');
const chat = (id: string, extra: Partial<AiChatDTO> = {}) =>
  ({ id, title: id, folderId: null, pinned: false, archived: false, temporary: false, modelId: null, createdAt: '2026-11-07T08:00:00Z', updatedAt: '2026-11-07T08:00:00Z', messages: [], currentLeafId: null, systemPrompt: '', params: {}, ...extra }) as unknown as AiChatDTO;
const forkOf = (extra: Partial<AiForkOf> = {}): AiForkOf => ({ chatId: 'orig', messageId: 'm2', atMessageId: 'f2', whole: false, copied: 2, createdAt: '2026-11-07T09:00:00Z', title: 'Heizung entlüften', ...extra });
const owner = (id: string, name: string) => ({ id, name });

beforeEach(() => {
  setLanguage('de');
  for (const f of Object.values(api)) f.mockReset();
  navigate.mockReset();
  toast.mockReset();
  toastError.mockReset();
  useAi.setState({ chat: null, chats: [], archived: null, results: null, streams: {}, loadingChat: false });
});

describe('the fork bar shows for forks and chats with forks', () => {
  it('only then', () => {
    expect(forkBarShown(chat('a'))).toBe(false);
    expect(forkBarShown(chat('a', { forkCount: 0 }))).toBe(false);
    expect(forkBarShown(chat('a', { forkCount: 2 }))).toBe(true);
    expect(forkBarShown(chat('a', { forkOf: forkOf() }))).toBe(true);
    expect(forkBarShown(null)).toBe(false);
  });

  it('a fork: original (clickable), this fork with its scope, someone else\'s fork with name and date only', () => {
    const data: AiChatForks = {
      original: { id: 'orig', title: 'Heizung entlüften', owner: owner('u1', 'Alex'), createdAt: '2026-11-06T08:00:00Z', current: false, mine: true },
      forks: [
        { id: 'fk', title: 'Heizung entlüften (Fork)', owner: owner('u1', 'Alex'), createdAt: '2026-11-07T09:00:00Z', current: true, mine: true, whole: false, copied: 2 },
        { id: null, owner: owner('u2', 'Lena Berg'), createdAt: '2026-11-06T10:00:00Z', current: false, mine: false, whole: true, copied: 6 },
      ],
    };
    const chips = forkBarChips(chat('fk', { forkOf: forkOf() }), data, NOW);
    expect(chips.map((c) => c.kind)).toEqual(['original', 'current', 'other']);
    expect(chips[0]).toMatchObject({ open: 'orig', head: 'Original', text: 'Heizung entlüften', current: false });
    expect(chips[1]).toMatchObject({ open: null, head: 'Dieser Fork', text: 'ab Nachricht 2 · Heute', current: true });
    // Someone else's fork the caller may not read: first name, scope and day; nothing to open, no title.
    expect(chips[2]).toMatchObject({ open: null, text: 'Lena · ganz · Gestern', owner: { id: 'u2', name: 'Lena Berg' } });
    expect(JSON.stringify(chips[2])).not.toContain('(Fork)');
  });

  it('the original: itself current, own forks clickable with title, others\' readable forks open', () => {
    const data: AiChatForks = {
      original: { id: 'orig', title: 'Heizung', owner: owner('u1', 'Alex'), createdAt: '2026-11-01T08:00:00Z', current: true, mine: true },
      forks: [
        { id: 'f1', title: 'Heizung (Fork)', owner: owner('u1', 'Alex'), createdAt: '2026-11-07T09:00:00Z', current: false, mine: true, whole: true, copied: 4 },
        { id: 'f2', title: 'Lenas Fork', owner: owner('u2', 'Lena Berg'), createdAt: '2026-11-07T10:00:00Z', current: false, mine: false, whole: false, copied: 1 },
      ],
    };
    const chips = forkBarChips(chat('orig', { forkCount: 2 }), data, NOW);
    expect(chips.map((c) => [c.kind, c.open, c.current])).toEqual([
      ['original', null, true],
      ['mine', 'f1', false],
      ['other', 'f2', false],
    ]);
    expect(chips[1].text).toBe('Heizung (Fork) · ganz');
    expect(chips[2].label).toContain('Lena Berg');
  });

  it('the original deleted: "Original gelöscht", not clickable – from the chat or from the bar\'s data', () => {
    const gone = forkBarChips(chat('fk', { forkOf: forkOf({ chatId: null, deleted: true, title: undefined }) }), null, NOW);
    expect(gone[0]).toMatchObject({ kind: 'original', open: null, text: 'Original gelöscht' });
    // The chat still says it has an original, the server's bar has none any more (deleted meanwhile).
    const data: AiChatForks = { forks: [{ id: 'fk', title: 'x', owner: owner('u1', 'M'), createdAt: '2026-11-07T09:00:00Z', current: true, mine: true, whole: true, copied: 3 }] };
    expect(originalDeleted(forkOf(), data)).toBe(true);
    expect(forkBarChips(chat('fk', { forkOf: forkOf() }), data, NOW)[0]).toMatchObject({ open: null, text: 'Original gelöscht' });
    expect(originalDeleted(undefined, data)).toBe(false);
  });

  it('while the bar loads, it starts from what the fork itself says', () => {
    const chips = forkBarChips(chat('fk', { forkOf: forkOf({ whole: true, copied: 5 }) }), null, NOW);
    expect(chips.map((c) => [c.kind, c.open, c.text])).toEqual([
      ['original', 'orig', 'Heizung entlüften'],
      ['current', null, 'ganz · Heute'],
    ]);
  });

  it('an original the caller may no longer read: no title, not clickable', () => {
    const chips = forkBarChips(chat('fk', { forkOf: forkOf({ title: undefined }) }), null, NOW);
    expect(chips[0].open).toBeNull();
    expect(forkMark(forkOf({ title: undefined }))).toMatchObject({ open: null, title: null, gone: false });
  });

  it('scope words', () => {
    expect(forkScope({ whole: true, copied: 9 })).toBe('ganz');
    expect(forkScope({ whole: false, copied: 3 })).toBe('ab Nachricht 3');
    setLanguage('en');
    expect(forkScope({ whole: false, copied: 3 })).toBe('from message 3');
  });
});

describe('the line in the thread', () => {
  it('under the copied message, with the original to open; deleted says so', () => {
    expect(forkMark(undefined)).toBeNull();
    expect(forkMark(forkOf({ atMessageId: null }))).toBeNull();
    expect(forkMark(forkOf())).toEqual({ at: 'f2', open: 'orig', title: 'Heizung entlüften', gone: false });
    expect(forkMark(forkOf({ chatId: null, deleted: true, title: undefined }))).toEqual({ at: 'f2', open: null, title: null, gone: true });
  });

  it('renders the text and a link to the original', () => {
    const html = renderToStaticMarkup(createElement(ForkMark, { chat: chat('fk', { forkOf: forkOf() }) }));
    expect(html).toContain('role="separator"');
    expect(html).toContain('Fork ab hier · darüber kopiert aus');
    expect(html).toContain('„Heizung entlüften“');
    expect(html).toContain('class="link-btn"');
    const gone = renderToStaticMarkup(createElement(ForkMark, { chat: chat('fk', { forkOf: forkOf({ chatId: null, deleted: true, title: undefined }) }) }));
    expect(gone).toContain('dem gelöschten Original');
    expect(gone).not.toContain('link-btn');
  });

  it('the bar renders as navigation with the current chip marked (before its data loads)', () => {
    const html = renderToStaticMarkup(createElement(ForkBar, { chat: chat('fk', { forkOf: forkOf() }) }));
    expect(html).toContain('role="navigation"');
    expect(html).toContain('aria-label="Original und Forks"');
    expect(html).toContain('aria-current="page"');
    expect(html).toContain('Dieser Fork');
    expect(renderToStaticMarkup(createElement(ForkBar, { chat: chat('plain') }))).toBe('');
  });
});

describe('menu gating (one place: chat-ui.ts)', () => {
  it('own chats fork; temporary ones too (it keeps them)', () => {
    expect(chatMenuActions({ temporary: false }).has('fork')).toBe(true);
    expect(chatMenuActions({ temporary: true }).has('fork')).toBe(true);
    expect(chatMenuActions({ temporary: true }).has('clone')).toBe(false);
  });

  it('a chat shared for reading (package B: `access`) only forks, exports and saves as a note', () => {
    const shared = { temporary: false, access: 'read' } as { temporary: boolean };
    expect(chatAccess(shared)).toBe('read');
    expect([...chatMenuActions(shared)].sort()).toEqual(['export', 'fork', 'note']);
    expect(chatAccess({ temporary: false })).toBe('own');
    expect(chatAccess({ access: 'owner' })).toBe('own');
    expect(chatAccess({ access: 'edit' })).toBe('edit');
    // The server's word for it (ChatStore.chatAccess) and anything unknown: read only.
    expect(chatAccess({ access: 'viewer' })).toBe('read');
    expect(chatAccess({ access: 'something' })).toBe('read');
  });

  it('"Ab hier forken" not at a running answer', () => {
    expect(canForkAt({ status: 'done' })).toBe(true);
    expect(canForkAt({ status: 'error' })).toBe(true);
    expect(canForkAt({ status: 'streaming' })).toBe(false);
  });
});

describe('live reloads and keys', () => {
  const ids = new Set(['fk', 'orig']);
  it('reloads on new chats, its chats deleted or renamed, resync', () => {
    expect(forkBarReloadOn({ type: 'chat.created', chatId: 'x', stamp: '' }, ids)).toBe(true);
    expect(forkBarReloadOn({ type: 'chat.deleted', chatId: 'orig', stamp: '' }, ids)).toBe(true);
    expect(forkBarReloadOn({ type: 'chat.deleted', chatId: 'other', stamp: '' }, ids)).toBe(false);
    expect(forkBarReloadOn({ type: 'chat.changed', chatId: 'orig', stamp: '', meta: true }, ids)).toBe(true);
    // An answer streaming in the original is no reason.
    expect(forkBarReloadOn({ type: 'chat.changed', chatId: 'orig', stamp: '' }, ids)).toBe(false);
    expect(forkBarReloadOn({ type: 'resync', stamp: '' }, ids)).toBe(true);
    expect(forkBarReloadOn({ type: 'goal', chatId: 'fk', stamp: '' }, ids)).toBe(false);
  });

  it('arrow keys wrap, Home/End jump', () => {
    expect(nextChipIndex(0, 3, 'ArrowRight')).toBe(1);
    expect(nextChipIndex(2, 3, 'ArrowRight')).toBe(0);
    expect(nextChipIndex(0, 3, 'ArrowLeft')).toBe(2);
    expect(nextChipIndex(1, 3, 'Home')).toBe(0);
    expect(nextChipIndex(1, 3, 'End')).toBe(2);
    expect(nextChipIndex(1, 3, 'Enter')).toBeNull();
    expect(nextChipIndex(0, 0, 'ArrowRight')).toBeNull();
  });
});

describe('forkChat in the store', () => {
  it('adds the fork to the list, counts it at the original, says so and opens it', async () => {
    useAi.setState({ chat: chat('orig'), chats: [chat('orig')] as never });
    api.aiForkChat.mockResolvedValue(chat('fk', { title: 'orig (Fork)', forkOf: forkOf() }));
    const r = await forkChat('orig', 'm2');
    expect(api.aiForkChat).toHaveBeenCalledWith('orig', 'm2');
    expect(r?.id).toBe('fk');
    expect(useAi.getState().chats.map((c) => c.id)).toEqual(['fk', 'orig']);
    expect(useAi.getState().chats[1].forkCount).toBe(1);
    expect(useAi.getState().chat?.forkCount).toBe(1);
    expect(toast).toHaveBeenCalledWith('Fork erstellt', 'success');
    expect(navigate).toHaveBeenCalledWith({ name: 'ai', chatId: 'fk' });
  });

  it('in the vault panel it stays (opens the fork there)', async () => {
    useAi.setState({ chat: chat('orig'), chats: [chat('orig')] as never });
    api.aiForkChat.mockResolvedValue(chat('fk', { forkOf: forkOf() }));
    api.aiChat.mockResolvedValue(chat('fk', { forkOf: forkOf() }));
    await forkChat('orig', undefined, { stay: true });
    expect(navigate).not.toHaveBeenCalled();
    expect(useAi.getState().chat?.id).toBe('fk');
  });

  it('an error is shown, nothing opens', async () => {
    useAi.setState({ chat: chat('orig'), chats: [chat('orig')] as never });
    api.aiForkChat.mockRejectedValue(Object.assign(new Error('Speicherplatz voll'), { status: 400 }));
    expect(await forkChat('orig')).toBeNull();
    expect(toastError).toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('a rename keeps the fork mark in the list (updateChat)', async () => {
    useAi.setState({ chat: null, chats: [chat('fk', { forkOf: forkOf() })] as never });
    api.updateAiChat.mockResolvedValue(chat('fk', { title: 'Neu', forkOf: forkOf(), forkCount: 1 }));
    await updateChat('fk', { title: 'Neu' });
    expect(useAi.getState().chats[0]).toMatchObject({ title: 'Neu', forkOf: { chatId: 'orig' }, forkCount: 1 });
  });
});
