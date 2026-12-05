import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage, USER_SETTINGS_DEFAULTS, type AiChatDTO, type AiClientConfig, type AiModelInfo } from '@vault/shared';

// R2-F07: "Wissen für diesen Chat" in a new chat – the picks wait in the input and are added to the chat once it is
// created, before its first question is sent.
const api = vi.hoisted(() => ({ sendAiMessage: vi.fn(), createAiChat: vi.fn(), updateAiChat: vi.fn(), aiChat: vi.fn(), addAiChatKnowledge: vi.fn() }));
const toastError = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/connection', () => ({ api, IS_NATIVE: false }));
vi.mock('../src/lib/router', () => ({ navigate: vi.fn(), routeHref: () => '#' }));
vi.mock('../src/lib/store', () => ({ toast: vi.fn(), toastError, useApp: Object.assign((sel: (s: unknown) => unknown) => sel({ info: null, user: null }), { getState: () => ({ info: null }) }) }));
vi.mock('../src/lib/ai', () => ({ refreshInfo: vi.fn() }));
vi.mock('../src/lib/settings', () => ({ settingsNow: () => USER_SETTINGS_DEFAULTS, useSettings: (sel: (s: unknown) => unknown) => sel({ settings: USER_SETTINGS_DEFAULTS }), updateSettings: vi.fn() }));

const { ask, useAi } = await import('../src/screens/ai/store');
const { addDraftKnowledge, applyDraftKnowledge, draftEntries, removeDraftKnowledge, useKnowledgeDraft, DRAFT_MAIN, DRAFT_PANEL } = await import('../src/screens/ai/chat-knowledge-draft');

const model = { id: 'm1', name: 'm1', modelId: 'm1', vision: false, thinking: false, efforts: [], isDefault: true, provider: 'openai', kind: 'chat' } as unknown as AiModelInfo;
const config = { models: [model], defaultModel: 'm1', webSearch: false, files: { enabled: false }, tools: { vault: true } } as unknown as AiClientConfig;
const newChat = { id: 'c-new', title: '', folderId: null, pinned: false, archived: false, temporary: false, modelId: 'm1', createdAt: '', updatedAt: '', messages: [], currentLeafId: null, systemPrompt: '', params: {} } as unknown as AiChatDTO;
const vault = (vaultId: string) => ({ input: { kind: 'vault' as const, vaultId }, item: { kind: 'vault' as const, title: vaultId, vaultId, size: 0, state: 'ok' as const } });
const note = (path: string) => ({ input: { kind: 'note' as const, vaultId: 'v1', path }, item: { kind: 'note' as const, title: path, vaultId: 'v1', path, size: 0, state: 'ok' as const } });

beforeEach(() => {
  setLanguage('de');
  for (const f of Object.values(api)) f.mockReset();
  toastError.mockReset();
  useKnowledgeDraft.setState({ slots: {} });
  useAi.setState({ config, chat: null, chats: [], streams: {}, draftFolder: null, temporary: false });
  api.sendAiMessage.mockReturnValue(
    (async function* () {
      yield { type: 'error', message: 'x' };
    })(),
  );
});

describe('R2-F07: knowledge of a new chat', () => {
  it('keeps each entry once per input; removing takes it out', () => {
    expect(addDraftKnowledge(DRAFT_MAIN, vault('v1'))).toBe(true);
    addDraftKnowledge(DRAFT_MAIN, vault('v1'));
    addDraftKnowledge(DRAFT_MAIN, note('A.md'));
    addDraftKnowledge(DRAFT_PANEL, note('B.md'));
    expect(draftEntries(DRAFT_MAIN).map((e) => e.item.id)).toEqual(['vault|v1', 'v1|note|A.md']);
    expect(draftEntries(DRAFT_PANEL)).toHaveLength(1);
    removeDraftKnowledge(DRAFT_MAIN, 'vault|v1');
    expect(draftEntries(DRAFT_MAIN).map((e) => e.input)).toEqual([{ kind: 'note', vaultId: 'v1', path: 'A.md' }]);
  });

  it('the first message creates the chat, adds the knowledge, then sends the question', async () => {
    const order: string[] = [];
    api.createAiChat.mockImplementation(async () => (order.push('create'), newChat));
    api.addAiChatKnowledge.mockImplementation(async (_id: string, input: { kind: string }) => (order.push(`add:${input.kind}`), { items: [], chars: 0, budget: 1 }));
    api.sendAiMessage.mockImplementation(() => {
      order.push('send');
      return (async function* () {
        yield { type: 'error', message: 'x' };
      })();
    });
    addDraftKnowledge(DRAFT_MAIN, vault('v1'));
    addDraftKnowledge(DRAFT_MAIN, note('A.md'));
    addDraftKnowledge(DRAFT_PANEL, note('Panel.md'));
    await ask('Frage').catch(() => undefined);
    expect(order).toEqual(['create', 'add:vault', 'add:note', 'send']);
    expect(api.addAiChatKnowledge.mock.calls.map((c) => c[0])).toEqual(['c-new', 'c-new']);
    expect(api.addAiChatKnowledge.mock.calls[1][1]).toEqual({ kind: 'note', vaultId: 'v1', path: 'A.md' });
    // Used once; the panel's input keeps its own.
    expect(draftEntries(DRAFT_MAIN)).toEqual([]);
    expect(draftEntries(DRAFT_PANEL)).toHaveLength(1);
  });

  it('the vault panel (`stay`) takes its own picks', async () => {
    api.createAiChat.mockResolvedValue(newChat);
    api.addAiChatKnowledge.mockResolvedValue({ items: [], chars: 0, budget: 1 });
    addDraftKnowledge(DRAFT_MAIN, note('Main.md'));
    addDraftKnowledge(DRAFT_PANEL, note('Panel.md'));
    await ask('Frage', [], undefined, { stay: true }).catch(() => undefined);
    expect(api.addAiChatKnowledge.mock.calls.map((c) => c[1].path)).toEqual(['Panel.md']);
    expect(draftEntries(DRAFT_MAIN)).toHaveLength(1);
  });

  it('an existing chat sends without touching the picks; a refused entry is named and the question still goes', async () => {
    useAi.setState({ chat: newChat, chats: [newChat] });
    addDraftKnowledge(DRAFT_MAIN, note('A.md'));
    await ask('Frage').catch(() => undefined);
    expect(api.addAiChatKnowledge).not.toHaveBeenCalled();
    expect(draftEntries(DRAFT_MAIN)).toHaveLength(1);

    api.addAiChatKnowledge.mockRejectedValueOnce(new Error('Kein Zugriff')).mockResolvedValueOnce({ items: [], chars: 0, budget: 1 });
    addDraftKnowledge(DRAFT_MAIN, vault('v2'));
    toastError.mockReset();
    const out = await applyDraftKnowledge(DRAFT_MAIN, 'c2');
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(out).toEqual({ items: [], chars: 0, budget: 1 });
    expect(draftEntries(DRAFT_MAIN)).toEqual([]);
  });
});
