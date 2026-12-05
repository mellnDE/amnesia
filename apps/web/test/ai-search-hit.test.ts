import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AiChatSearchHit, AiChatSummary } from '@vault/shared';

/** 2.18.2, package X review: a search hit of the column looks and acts like a chat row ("…", pin, running answer). */

vi.mock('../src/lib/connection', () => ({ api: {}, IS_NATIVE: false }));
vi.mock('../src/lib/router', () => ({ navigate: vi.fn() }));
vi.mock('../src/lib/store', () => ({ toast: vi.fn(), toastError: vi.fn(), useApp: Object.assign(() => null, { getState: () => ({ info: null }) }) }));
vi.mock('../src/lib/ai', () => ({ refreshInfo: vi.fn() }));
vi.mock('../src/lib/settings', () => ({ settingsNow: () => ({ ai: { webSearch: false } }), useSettings: () => undefined }));

const { SearchHitItem } = await import('../src/screens/ai/Sidebar');
const { useAi } = await import('../src/screens/ai/store');
// Rendered on the "server", zustand reads the store's initial state: the test writes into it.
const setState = (patch: Partial<ReturnType<typeof useAi.getState>>) => Object.assign(useAi.getInitialState(), patch);

const hit: AiChatSearchHit = { id: 'c1', title: 'Kuchen', snippet: '… <mark>Kuchen</mark> backen', updatedAt: '2026-10-20T10:00:00.000Z', messageId: 'm1', archived: false };
const summary = { id: 'c1', title: 'Kuchen', folderId: null, pinned: true, archived: false, temporary: false, modelId: null, createdAt: '', updatedAt: hit.updatedAt } as AiChatSummary;
const render = () => renderToStaticMarkup(createElement(SearchHitItem, { hit, active: false, folders: [], onOpen: () => undefined }));

describe('search hit of the column', () => {
  it('has the chat menu button, the pin and the dot of a running answer when the chat is known', () => {
    setState({ chats: [summary], archived: null, streams: { m9: { chatId: 'c1', messageId: 'm9', startedAt: 0, lastDeltaAt: null, chars: 0 } } });
    const html = render();
    expect(html).toContain('ai-chat-more');
    expect(html).toContain('ai-chat-pin');
    expect(html).toContain('ai-chat-live');
    expect(html).toContain('<mark>Kuchen</mark>');
    expect(html).toContain('Letzte Nachricht:');
  });

  it('without the chat in the lists (not loaded) no menu, pin or dot', () => {
    setState({ chats: [], archived: null, streams: {} });
    const html = render();
    expect(html).not.toContain('ai-chat-more');
    expect(html).not.toContain('ai-chat-pin');
    expect(html).not.toContain('ai-chat-live');
  });
});

describe('Q-94: a hit only in the title', () => {
  it('marks the match in the title and shows no snippet repeating it', () => {
    setState({ chats: [], archived: null, streams: {} });
    const titleHit = { ...hit, title: 'Kuchen & Torten', snippet: 'Kuchen &amp; <mark>Torten</mark>', messageId: null };
    const html = renderToStaticMarkup(createElement(SearchHitItem, { hit: titleHit, active: false, folders: [], onOpen: () => undefined }));
    expect(html).toContain('Kuchen &amp; <mark>Torten</mark>');
    expect(html).not.toContain('ai-hit-snippet');
  });

  it('a hit in a message keeps the plain title and its snippet', () => {
    setState({ chats: [], archived: null, streams: {} });
    const html = render();
    expect(html).toContain('ai-hit-snippet');
    expect(html).not.toMatch(/ai-chat-title[^>]*>[^<]*<mark>/);
  });

  it('finds the marked text in the title (any case, entities undone), null when it is not there', async () => {
    const { titleMatch } = await import('../src/screens/ai/sidebar-list');
    expect(titleMatch('Kuchen backen', '<mark>KUCHEN</mark> backen')).toEqual({ before: '', match: 'Kuchen', after: ' backen' });
    expect(titleMatch('a < b', 'a <mark>&lt;</mark> b')).toEqual({ before: 'a ', match: '<', after: ' b' });
    expect(titleMatch('Kuchen', 'kein Treffer')).toBeNull();
    expect(titleMatch('Kuchen', '<mark>Torte</mark>')).toBeNull();
  });
});
