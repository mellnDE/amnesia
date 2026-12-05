import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { USER_SETTINGS_DEFAULTS, type AiChatDTO, type AiChatSummary } from '@vault/shared';

// 2.19, KI-I (K10): tags in the chat column and the import dialog. The store talks to `api`.
const api = vi.hoisted(() => ({ updateAiChat: vi.fn(), aiChats: vi.fn(), aiImportPreview: vi.fn(), aiImportStart: vi.fn(), aiImportJob: vi.fn(), aiImportDiscard: vi.fn() }));
vi.mock('../src/lib/connection', () => ({ api, IS_NATIVE: false }));
vi.mock('../src/lib/router', () => ({ navigate: vi.fn(), routeHref: () => '#' }));
vi.mock('../src/lib/store', () => ({ toast: vi.fn(), toastError: vi.fn(), useApp: Object.assign((sel: (s: unknown) => unknown) => sel({ info: null, user: null }), { getState: () => ({ info: null }) }) }));
vi.mock('../src/lib/ai', () => ({ refreshInfo: vi.fn() }));
vi.mock('react', async (orig) => {
  const react = await orig<typeof import('react')>();
  return { ...react, useSyncExternalStore: <T,>(sub: (l: () => void) => () => void, get: () => T, server?: () => T) => react.useSyncExternalStore(sub, get, server ?? get) };
});
vi.mock('../src/lib/settings', () => ({ settingsNow: () => USER_SETTINGS_DEFAULTS, useSettings: (sel: (s: unknown) => unknown) => sel({ settings: USER_SETTINGS_DEFAULTS }) }));

const { updateChat, useAi } = await import('../src/screens/ai/store');
const { filterByTags, importSelection, tagCounts, tagSuggestions } = await import('../src/screens/ai/sidebar-list');
const { chatMenuActions } = await import('../src/screens/ai/chat-ui');
const { ChatTagsDialog, ImportChatsDialog } = await import('../src/screens/ai/ChatImport');

const chat = (id: string, tags?: string[]): AiChatSummary => ({ id, title: id, folderId: null, pinned: false, archived: false, temporary: false, modelId: null, createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z', ...(tags ? { tags } : {}) });

describe('tags in the chat column', () => {
  const chats = [chat('a', ['garten', 'code']), chat('b', ['garten/beete']), chat('c', ['code']), chat('d', ['garten']), chat('e')];

  it('counts the tags in use, most used first', () => {
    expect(tagCounts(chats)).toEqual([
      ['code', 2],
      ['garten', 2],
      ['garten/beete', 1],
    ]);
  });

  it('filters by every chosen tag, nested tags included', () => {
    expect(filterByTags(chats, ['garten']).map((c) => c.id)).toEqual(['a', 'b', 'd']);
    expect(filterByTags(chats, ['garten', 'code']).map((c) => c.id)).toEqual(['a']);
    expect(filterByTags(chats, ['garten/beete']).map((c) => c.id)).toEqual(['b']);
    expect(filterByTags(chats, []).map((c) => c.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('offers "Tags …" in the menu of a chat, not of a temporary one', () => {
    expect(chatMenuActions({ temporary: false }).has('tags')).toBe(true);
    expect(chatMenuActions({ temporary: true }).has('tags')).toBe(false);
  });

  it('keeps the tags the server answers in the list after a change', async () => {
    useAi.setState({ chats: [chat('x')], archived: null, results: null, chat: null });
    api.updateAiChat.mockResolvedValueOnce({ ...chat('x', ['garten']), messages: [], currentLeafId: null, systemPrompt: '', params: {} } as unknown as AiChatDTO);
    await updateChat('x', { tags: ['Garten'] });
    expect(api.updateAiChat).toHaveBeenCalledWith('x', { tags: ['Garten'] });
    expect(useAi.getState().chats[0].tags).toEqual(['garten']);
  });

  it('the tag dialog shows the chat\'s tags with a remove button each; suggestions are the other tags in use', () => {
    const html = renderToStaticMarkup(createElement(ChatTagsDialog, { chat: chats[0], onClose: () => {} }));
    expect(html).toContain('#garten');
    expect(html).toContain('aria-label="Tag garten entfernen"');
    expect(tagSuggestions(['code', 'garten', 'garten/beete', 'gas'], ['garten'], null)).toEqual(['code', 'garten/beete', 'gas']);
    expect(tagSuggestions(['code', 'garten', 'garten/beete', 'gas'], ['garten'], 'ga')).toEqual(['garten/beete', 'gas']);
    expect(tagSuggestions(['a', 'b', 'c'], [], null, 2)).toEqual(['a', 'b']);
  });
});

describe('import dialog', () => {
  it('"Alle auswählen" switches the importable chats on or off and leaves the rest', () => {
    const importable = [{ id: 'a' }, { id: 'b' }];
    expect([...importSelection(importable, new Set(['x']), true)].sort()).toEqual(['a', 'b', 'x']);
    expect([...importSelection(importable, new Set(['a', 'b', 'x']), false)]).toEqual(['x']);
  });

  it('starts with the file choice and the privacy note', () => {
    const html = renderToStaticMarkup(createElement(ImportChatsDialog, { onClose: () => {} }));
    expect(html).toContain('ZIP-Datei des Exports oder conversations.json wählen');
    expect(html).toContain('accept=".zip,.json,application/zip,application/json"');
    expect(html).toContain('Nichts geht an ein Modell');
  });
});
