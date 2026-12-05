import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { setLanguage, t, type AiChatDTO, type AiChatSummary, type AiFolderDTO, type AiShareEntry, type AiSharedDTO, type AiShareTargets } from '@vault/shared';

/**
 * Shared AI folders and chats in the web UI (2.25, package B, preview 4–6 variant A): suggestions and list changes of
 * the share dialog with the PUT bodies, "Mit mir geteilt" (folders with own and others' chats, single chats), roles on
 * a folder, the read-only hint, the menu gating, and the store: loading "Mit mir geteilt", `share.changed`, "Nicht mehr
 * geteilt" after a 404, variants of a read-only chat stay local.
 */
const api = vi.hoisted(() => ({ aiShared: vi.fn(), aiFolderShares: vi.fn(), aiChat: vi.fn(), aiChatSince: vi.fn(), aiChats: vi.fn(), updateAiChat: vi.fn(), aiForkChat: vi.fn() }));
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

const { onLiveEvent, openChat, reloadChats, switchVariant, useAi, LIVE_DEBOUNCE_MS } = await import('../src/screens/ai/store');
const { chatMenuActions } = await import('../src/screens/ai/chat-ui');
const sharing = await import('../src/screens/ai/sharing');
const { ShareBanner, ReadOnlyComposer } = await import('../src/screens/ai/ShareBanner');

const lena = { id: 'u2', username: 'lena', displayName: 'Lena Berg' };
const jonas = { id: 'u3', username: 'jonas', displayName: 'Jonas Keller' };
const summary = (id: string, extra: Partial<AiChatSummary> = {}): AiChatSummary =>
  ({ id, title: id, folderId: null, pinned: false, archived: false, temporary: false, modelId: null, createdAt: '2026-11-07T08:00:00Z', updatedAt: '2026-11-07T08:00:00Z', ...extra }) as AiChatSummary;
const dto = (id: string, extra: Partial<AiChatDTO> = {}) => ({ ...summary(id), messages: [], currentLeafId: null, systemPrompt: '', params: {}, ...extra }) as unknown as AiChatDTO;
const folder = (id: string, name: string, extra: Partial<AiFolderDTO> = {}) => ({ id, name, settings: {}, createdAt: '2026-11-01T00:00:00Z', ...extra }) as AiFolderDTO;
const entry = (kind: 'user' | 'group', id: string, name: string, extra: Partial<AiShareEntry> = {}): AiShareEntry => ({ kind, id, name, role: 'viewer', createdAt: '2026-11-07T08:00:00Z', ...extra });
const targets: AiShareTargets = {
  users: [lena, jonas, { id: 'u4', username: 'tom', displayName: 'Tom Weber', avatarVersion: 3 }],
  groups: [
    { id: 'g1', name: 'Team Praxis', memberCount: 6 },
    { id: 'g2', name: 'Familie', memberCount: 1 },
  ],
};
const sharedDto = (): AiSharedDTO => ({
  folders: [{ ...folder('sf', 'Praxis-Wissen'), owner: jonas, role: 'editor', sharedAt: '2026-11-07T08:00:00Z' }],
  chats: [
    { ...summary('c-in', { folderId: 'sf', updatedAt: '2026-11-07T10:00:00Z' }), owner: jonas, access: 'viewer', via: 'folder', sharedAt: '2026-11-07T08:00:00Z' },
    { ...summary('c-direct', { updatedAt: '2026-11-07T09:00:00Z' }), owner: lena, access: 'viewer', via: 'chat', sharedAt: '2026-11-07T08:00:00Z' },
  ],
});

beforeEach(() => {
  setLanguage('de');
  for (const f of Object.values(api)) f.mockReset();
  navigate.mockReset();
  toast.mockReset();
  toastError.mockReset();
  useAi.setState({ chat: null, chats: [], folders: [], archived: null, results: null, streams: {}, loadingChat: false, shared: null, folderShares: {} });
});

describe('share dialog', () => {
  it('suggests users (name or @username) and groups not yet in the list, nothing without a query', () => {
    expect(sharing.shareSuggestions(targets, '', [])).toEqual([]);
    expect(sharing.shareSuggestions(null, 'le', [])).toEqual([]);
    expect(sharing.shareSuggestions(targets, 'LE', []).map((c) => c.name)).toEqual(['Lena Berg', 'Jonas Keller']);
    expect(sharing.shareSuggestions(targets, '@tom', []).map((c) => [c.kind, c.name])).toEqual([['user', 'Tom Weber']]);
    expect(sharing.shareSuggestions(targets, 'a', [entry('user', 'u2', 'Lena Berg'), entry('group', 'g2', 'Familie')]).map((c) => c.name)).toEqual(['Jonas Keller', 'Team Praxis']);
    expect(sharing.shareSuggestions(targets, 'e', [], 2)).toHaveLength(2);
  });

  it('adds, changes the role and removes – and builds the whole list for the PUT (folder with roles, chat without)', () => {
    const [tom] = sharing.shareSuggestions(targets, 'tom', []);
    const [team] = sharing.shareSuggestions(targets, 'team', []);
    let list = sharing.withShare([], tom, 'viewer', 'now');
    list = sharing.withShare(list, team, 'viewer', 'now');
    // Twice the same: stays one entry.
    expect(sharing.withShare(list, tom)).toBe(list);
    expect(list[0]).toEqual({ kind: 'user', id: 'u4', name: 'Tom Weber', username: 'tom', avatarVersion: 3, role: 'viewer', createdAt: 'now' });
    expect(list[1]).toMatchObject({ kind: 'group', id: 'g1', memberCount: 6 });
    list = sharing.withRole(list, { kind: 'group', id: 'g1' }, 'editor');
    expect(sharing.folderSharesInput(list)).toEqual([
      { userId: 'u4', role: 'viewer' },
      { groupId: 'g1', role: 'editor' },
    ]);
    expect(sharing.chatSharesInput(list)).toEqual([{ userId: 'u4' }, { groupId: 'g1' }]);
    list = sharing.withRole(list, { kind: 'user', id: 'u4' }, 'remove');
    expect(sharing.folderSharesInput(list)).toEqual([{ groupId: 'g1', role: 'editor' }]);
    expect(sharing.chatSharesInput(sharing.withRole(list, { kind: 'group', id: 'g1' }, 'remove'))).toEqual([]);
  });

  it('names roles and the hint under a name', () => {
    expect([sharing.roleLabel('viewer'), sharing.roleLabel('editor'), sharing.roleLabel('owner')]).toEqual(['Ansehen', 'Bearbeiten', 'Besitzer']);
    expect(sharing.shareHint({ kind: 'user', username: 'lena' })).toBe('@lena');
    expect(sharing.shareHint({ kind: 'group', memberCount: 4 })).toBe('Gruppe · 4 Mitglieder');
    expect(sharing.shareHint({ kind: 'group', memberCount: 1 })).toBe('Gruppe · 1 Mitglied');
    setLanguage('en');
    expect(sharing.shareHint({ kind: 'group', memberCount: 4 })).toBe('Group · 4 members');
  });
});

describe('"Mit mir geteilt" and folders', () => {
  it('shared folders carry others\' and own chats, single chats below, newest first', () => {
    const own = [summary('mine-in', { folderId: 'sf', updatedAt: '2026-11-07T11:00:00Z' }), summary('mine-loose')];
    const r = sharing.sharedSections(sharedDto(), own);
    expect(r.folders.map((f) => [f.folder.name, f.chats.map((c) => c.id)])).toEqual([['Praxis-Wissen', ['mine-in', 'c-in']]]);
    expect(r.chats.map((c) => c.id)).toEqual(['c-direct']);
    expect(sharing.sharedSections(null, own)).toEqual({ folders: [], chats: [] });
    expect(sharing.hasShared(null)).toBe(false);
    expect(sharing.hasShared({ folders: [], chats: [] })).toBe(false);
    expect(sharing.hasShared(sharedDto())).toBe(true);
  });

  it('a chat is loose without a folder or with one neither own nor shared any more', () => {
    const shared = sharedDto();
    const folders = [folder('own', 'Aquaristik')];
    expect(sharing.isLoose(summary('a'), folders, shared)).toBe(true);
    expect(sharing.isLoose(summary('a', { folderId: 'own' }), folders, shared)).toBe(false);
    expect(sharing.isLoose(summary('a', { folderId: 'sf' }), folders, shared)).toBe(false);
    expect(sharing.isLoose(summary('a', { folderId: 'gone' }), folders, shared)).toBe(true);
  });

  it('roles: owner of own folders, the share\'s role on others\'; what each may do on the folder page', () => {
    const shared = sharedDto();
    const folders = [folder('own', 'Aquaristik')];
    expect(sharing.folderRole('own', folders, shared)).toBe('owner');
    expect(sharing.folderRole('sf', folders, shared)).toBe('editor');
    expect(sharing.folderRole('x', folders, shared)).toBeNull();
    expect(sharing.findFolder('sf', folders, shared)?.name).toBe('Praxis-Wissen');
    expect(sharing.folderRights('owner')).toEqual({ knowledge: true, instructions: true, settings: true, share: true });
    expect(sharing.folderRights('editor')).toEqual({ knowledge: true, instructions: true, settings: false, share: false });
    expect(sharing.folderRights('viewer')).toEqual({ knowledge: false, instructions: false, settings: false, share: false });
  });

  it('the small avatar only on chats of others', () => {
    expect(sharing.foreignOwner(summary('a'))).toBeNull();
    expect(sharing.foreignOwner(summary('a', { access: 'owner' }))).toBeNull();
    expect(sharing.foreignOwner(summary('a', { access: 'viewer', owner: lena }))).toEqual(lena);
  });
});

describe('a shared chat (read only)', () => {
  it('the hint names the owner, and the shared folder when it lies in one', () => {
    const shared = sharedDto();
    expect(sharing.shareBanner(summary('a'), [], shared)).toBeNull();
    expect(sharing.shareBanner(null, [], shared)).toBeNull();
    expect(sharing.shareBanner(summary('c-direct', { access: 'viewer', owner: lena }), [], shared)).toEqual({ owner: lena, folder: null });
    expect(sharing.shareBanner(summary('c-in', { access: 'viewer', owner: jonas, folderId: 'sf' }), [], shared)).toEqual({ owner: jonas, folder: 'Praxis-Wissen' });
    // A member's chat in the owner's own folder.
    expect(sharing.shareBanner(summary('m', { access: 'viewer', owner: lena, folderId: 'own' }), [folder('own', 'Aquaristik')], null)).toEqual({ owner: lena, folder: 'Aquaristik' });
  });

  it('renders the hint with "live" and "Forken", and the greyed input saying why', () => {
    const direct = renderToStaticMarkup(createElement(ShareBanner, { chat: { id: 'c' }, owner: lena, folder: null }));
    expect(direct).toContain('Geteilt von <b>Lena Berg</b> · nur Ansicht');
    expect(direct).toContain('live');
    expect(direct).toContain('Forken');
    const inFolder = renderToStaticMarkup(createElement(ShareBanner, { chat: { id: 'c' }, owner: jonas, folder: 'Praxis-Wissen' }));
    expect(inFolder).toContain('Chat von <b>Jonas Keller</b> im geteilten Ordner <b>„Praxis-Wissen“</b>');
    const input = renderToStaticMarkup(createElement(ReadOnlyComposer));
    expect(input).toContain('is-readonly');
    expect(input).toMatch(/<textarea[^>]*disabled/);
    expect(input).toContain('Nur Ansicht. Forke den Chat, um selbst weiterzufragen.');
    expect(input).toContain('Du liest mit. Neue Antworten erscheinen von selbst.');
  });

  it('menu: own chats get "Teilen …", temporary and others\' chats not; others\' chats are never deleted', () => {
    expect(chatMenuActions({ temporary: false }).has('share')).toBe(true);
    expect(chatMenuActions({ temporary: true }).has('share')).toBe(false);
    const other = { temporary: false, access: 'viewer' } as AiChatSummary;
    expect(chatMenuActions(other).has('share')).toBe(false);
    expect(chatMenuActions(other).has('delete')).toBe(false);
  });

  it('switching variants of someone else\'s chat stays in this view (no PATCH)', () => {
    const q = { id: 'q', parentId: null, role: 'user', content: 'Frage', status: 'done', createdAt: '2026-11-07T08:00:00Z', attachments: [], extra: {} };
    const a1 = { ...q, id: 'a1', parentId: 'q', role: 'assistant' };
    const a2 = { ...a1, id: 'a2' };
    useAi.setState({ chat: dto('c', { access: 'viewer', owner: lena, messages: [q, a1, a2], currentLeafId: 'a2' } as unknown as Partial<AiChatDTO>) });
    switchVariant(a2 as never, -1);
    expect(useAi.getState().chat?.currentLeafId).toBe('a1');
    expect(api.updateAiChat).not.toHaveBeenCalled();
  });
});

describe('store: "Mit mir geteilt", live and "Nicht mehr geteilt"', () => {
  it('loads "Mit mir geteilt" and the share lists of own shared folders with the chats', async () => {
    api.aiChats.mockResolvedValue({ chats: [summary('mine')], folders: [folder('own', 'Aquaristik', { sharedWith: 2 }), folder('solo', 'Solo')] });
    api.aiShared.mockResolvedValue(sharedDto());
    api.aiFolderShares.mockResolvedValue({ owner: lena, shares: [entry('user', 'u3', 'Jonas Keller'), entry('group', 'g2', 'Familie')] });
    await reloadChats();
    await vi.waitFor(() => expect(useAi.getState().folderShares.own).toHaveLength(2));
    expect(useAi.getState().shared?.folders[0].name).toBe('Praxis-Wissen');
    expect(api.aiFolderShares).toHaveBeenCalledTimes(1);
    expect(api.aiFolderShares).toHaveBeenCalledWith('own');
  });

  it('share.changed reloads the lists and asks again for an open chat of someone else; a 404 says "Nicht mehr geteilt"', async () => {
    vi.useFakeTimers();
    try {
      api.aiChats.mockResolvedValue({ chats: [], folders: [] });
      api.aiShared.mockResolvedValue({ folders: [], chats: [] });
      api.aiChatSince.mockRejectedValue(Object.assign(new Error('Chat nicht gefunden'), { status: 404 }));
      const shared = sharedDto();
      useAi.setState({ shared, chat: dto('c-direct', { access: 'viewer', owner: lena } as Partial<AiChatDTO>) });
      onLiveEvent({ type: 'share.changed', chatId: 'c-direct', stamp: '1' });
      await vi.advanceTimersByTimeAsync(LIVE_DEBOUNCE_MS + 10);
      expect(api.aiChats).toHaveBeenCalled();
      expect(api.aiChatSince).toHaveBeenCalledWith('c-direct', undefined);
      expect(useAi.getState().chat).toBeNull();
      expect(toast).toHaveBeenCalledWith(t('Nicht mehr geteilt'), 'info');
      expect(navigate).toHaveBeenCalledWith({ name: 'ai', chatId: null }, true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('share.changed leaves an own open chat alone', async () => {
    vi.useFakeTimers();
    try {
      api.aiChats.mockResolvedValue({ chats: [], folders: [] });
      api.aiShared.mockResolvedValue({ folders: [], chats: [] });
      useAi.setState({ chat: dto('mine') });
      onLiveEvent({ type: 'share.changed', stamp: '1' });
      await vi.advanceTimersByTimeAsync(LIVE_DEBOUNCE_MS + 10);
      expect(api.aiChatSince).not.toHaveBeenCalled();
      expect(useAi.getState().chat?.id).toBe('mine');
    } finally {
      vi.useRealTimers();
    }
  });

  it('opening a chat of "Mit mir geteilt" that is gone says "Nicht mehr geteilt", not "gelöscht"', async () => {
    useAi.setState({ shared: sharedDto() });
    api.aiChat.mockRejectedValue(Object.assign(new Error('Chat nicht gefunden'), { status: 404 }));
    expect(await openChat('c-direct')).toBe(false);
    expect(toast).toHaveBeenCalledWith(t('Nicht mehr geteilt'), 'info');
    expect(navigate).toHaveBeenCalledWith({ name: 'ai', chatId: null }, true);
    toast.mockReset();
    api.aiChat.mockRejectedValue(Object.assign(new Error('Chat nicht gefunden'), { status: 404 }));
    await openChat('own-gone');
    expect(toast).toHaveBeenCalledWith(t('Der Chat wurde inzwischen gelöscht.'), 'info');
  });

  it('chat.deleted of someone else\'s chat takes it out of "Mit mir geteilt"', () => {
    useAi.setState({ shared: sharedDto() });
    onLiveEvent({ type: 'chat.deleted', chatId: 'c-direct', stamp: '1' });
    expect(useAi.getState().shared?.chats.map((c) => c.id)).toEqual(['c-in']);
  });
});
