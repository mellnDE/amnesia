import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage, type AiChatDTO, type AiMessageDTO } from '@vault/shared';

// 2.25.1 (D1): hints in the chat list – texts, "seen" for errors, and what this tab's own stream puts in the list.
const api = vi.hoisted(() => ({ aiChat: vi.fn(), sendAiMessage: vi.fn(), createAiChat: vi.fn(), updateAiChat: vi.fn() }));
vi.mock('../src/lib/connection', () => ({ api, IS_NATIVE: false }));
vi.mock('../src/lib/router', () => ({ navigate: vi.fn() }));
vi.mock('../src/lib/store', () => ({ toast: vi.fn(), toastError: vi.fn(), useApp: { getState: () => ({ info: null }) } }));
vi.mock('../src/lib/ai', () => ({ refreshInfo: vi.fn() }));
vi.mock('../src/lib/settings', () => ({ settingsNow: () => ({ ai: { webSearch: false, imageAspect: null }, hotkeys: {} }), useSettings: vi.fn() }));

const store = new Map<string, string>();
vi.stubGlobal('window', new EventTarget());
vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });

const { ask, openChat, useAi } = await import('../src/screens/ai/store');
const { attentionSeen, attentionText, markAttentionSeen, useSeenAttention } = await import('../src/screens/ai/attention');

const chat = (id: string, extra: Partial<AiChatDTO> = {}) =>
  ({ id, title: id, folderId: null, pinned: false, archived: false, temporary: false, modelId: 'm1', createdAt: '', updatedAt: '', messages: [], currentLeafId: null, systemPrompt: '', params: {}, ...extra }) as unknown as AiChatDTO;
const msg = (id: string, role: 'user' | 'assistant', parentId: string | null, extra: Partial<AiMessageDTO> = {}) =>
  ({ id, role, parentId, content: 'x', reasoning: '', reasoningMs: null, extra: {}, modelId: 'm1', modelName: null, attachments: [], status: 'done', error: null, tokensIn: null, tokensOut: null, durationMs: null, createdAt: '2026-11-07T10:00:00Z', ...extra }) as AiMessageDTO;

beforeEach(() => {
  setLanguage('de');
  for (const f of Object.values(api)) f.mockReset();
  const c = chat('c1', { messages: [msg('u1', 'user', null), msg('a1', 'assistant', 'u1')], currentLeafId: 'a1' });
  useAi.setState({ config: { models: [{ id: 'm1', name: 'M', kind: 'chat' }], defaultModel: 'm1', webSearch: false } as never, chat: c, streams: {}, chats: [c as never, chat('c2') as never] });
});

describe('texts', () => {
  it('names the tool, the question, and the reason of a failure', () => {
    expect(attentionText({ kind: 'approval', messageId: 'm', tool: 'note_write' })).toBe('Wartet auf deine Zustimmung: note_write');
    expect(attentionText({ kind: 'approval', messageId: 'm' })).toBe('Wartet auf eine Zustimmung');
    expect(attentionText({ kind: 'approval', messageId: 'm', ask: true })).toBe('Die KI hat eine Rückfrage an dich');
    expect(attentionText({ kind: 'error', messageId: 'm', at: 't', reason: 'quota' })).toBe('Fehler: Kontingent aufgebraucht');
    expect(attentionText({ kind: 'error', messageId: 'm', at: 't', reason: 'unreachable' })).toBe('Fehler: Modell nicht erreichbar');
    // A reader of a shared chat: no reason.
    expect(attentionText({ kind: 'error', messageId: 'm', at: 't' })).toBe('Fehler bei der letzten Antwort');
    expect(attentionText({ kind: 'error', messageId: null, at: 't', reason: 'rate' })).toBe('Fehler: zu viele Anfragen (Rate-Limit)\nEin automatischer Lauf ist fehlgeschlagen.');
  });
});

describe('seen', () => {
  it('an error opened once is seen; a newer failure of the same chat is not', () => {
    const a = { kind: 'error' as const, messageId: 'm1', at: 't1', reason: 'other' as const };
    expect(attentionSeen('c1', a, useSeenAttention.getState().seen)).toBe(false);
    markAttentionSeen('c1', a);
    expect(attentionSeen('c1', a, useSeenAttention.getState().seen)).toBe(true);
    expect(JSON.parse(store.get('vault.ai.seenAttention')!)).toEqual({ c1: 'e:m1:t1' });
    expect(attentionSeen('c1', { ...a, messageId: 'm2' }, useSeenAttention.getState().seen)).toBe(false);
    // Approvals are never "seen": they wait until decided.
    markAttentionSeen('c2', { kind: 'approval', messageId: 'x' });
    expect(useSeenAttention.getState().seen.c2).toBeUndefined();
  });
});

describe('own stream', () => {
  const listed = () => useAi.getState().chats.find((c) => c.id === 'c1')?.attention;

  it('a card sets the hint, its decision clears it, an error at the end sets it, the next answer clears it', async () => {
    useAi.setState({ chats: useAi.getState().chats.map((c) => (c.id === 'c1' ? { ...c, attention: { kind: 'error', messageId: 'a1', at: 't', reason: 'rate' } } : c)) });
    const seen: unknown[] = [];
    const answer = msg('a2', 'assistant', 'u2', { status: 'streaming' });
    api.sendAiMessage.mockReturnValue(
      (async function* () {
        yield { type: 'meta', userMessage: msg('u2', 'user', 'a1'), message: answer };
        // A new answer runs: the old error is gone at once.
        seen.push(listed());
        yield { type: 'approval', approval: { id: 'call1', source: 'vault', sourceName: 'Vault', tool: 'note_write', description: '', args: '' } };
        seen.push(listed());
        yield { type: 'approval', approval: null };
        seen.push(listed());
        yield { type: 'error', message: '429: You exceeded your current quota', final: { ...answer, status: 'error', error: '429: You exceeded your current quota', extra: { errorReason: 'quota' } } };
      })(),
    );
    await ask('Schreib', []);
    await vi.waitFor(() => expect(useAi.getState().streams).toEqual({}));
    expect(seen).toEqual([undefined, { kind: 'approval', messageId: 'a2', tool: 'note_write' }, undefined]);
    expect(listed()).toEqual({ kind: 'error', messageId: 'a2', at: answer.createdAt, reason: 'quota' });

    api.sendAiMessage.mockReturnValue(
      (async function* () {
        const next = msg('a3', 'assistant', 'u3', { status: 'streaming' });
        yield { type: 'meta', userMessage: msg('u3', 'user', 'a2'), message: next };
        yield { type: 'done', message: { ...next, status: 'done' } };
      })(),
    );
    await ask('Nochmal', []);
    await vi.waitFor(() => expect(listed()).toBeUndefined());
  });

  it('a question of the model (ask_user) is a hint until answered', async () => {
    const answer = msg('a2', 'assistant', 'u2', { status: 'streaming' });
    const seen: unknown[] = [];
    api.sendAiMessage.mockReturnValue(
      (async function* () {
        yield { type: 'meta', userMessage: msg('u2', 'user', 'a1'), message: answer };
        yield { type: 'ask', ask: { id: 'q', title: 'Welche?', fields: [] } };
        seen.push(listed());
        yield { type: 'ask', ask: { id: 'q', title: 'Welche?', fields: [], answer: { a: 1 } } };
        seen.push(listed());
        yield { type: 'done', message: { ...answer, status: 'done' } };
      })(),
    );
    await ask('Frag mich', []);
    await vi.waitFor(() => expect(useAi.getState().streams).toEqual({}));
    expect(seen).toEqual([{ kind: 'approval', messageId: 'a2', ask: true }, undefined]);
  });

  it('D1V-01: opening a chat puts the hint of the server into the list (a branch switched, a comparison chosen elsewhere)', async () => {
    useAi.setState({ chat: null, chats: useAi.getState().chats.map((c) => (c.id === 'c2' ? { ...c, attention: { kind: 'error', messageId: 'x', at: 't' } } : c)) });
    api.aiChat.mockResolvedValue(chat('c2', { attention: undefined }));
    await openChat('c2');
    expect(useAi.getState().chats.find((c) => c.id === 'c2')?.attention).toBeUndefined();
    api.aiChat.mockResolvedValue(chat('c1', { attention: { kind: 'approval', messageId: 'a1', tool: 't' } }));
    await openChat('c1');
    expect(useAi.getState().chats.find((c) => c.id === 'c1')?.attention).toEqual({ kind: 'approval', messageId: 'a1', tool: 't' });
  });
});
