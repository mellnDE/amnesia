import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { contextFill, setLanguage, USER_SETTINGS_DEFAULTS, type AiChatDTO, type AiClientConfig, type AiMessageDTO, type AiModelInfo, type AiStreamEvent } from '@vault/shared';

// 2.19, KI-C: context ring (K7), thumbs on answers (K12), comparing two models (K11). The store talks to `api`.
const api = vi.hoisted(() => ({ sendAiMessage: vi.fn(), regenerateAiMessage: vi.fn(), createAiChat: vi.fn(), rateAiMessage: vi.fn(), unrateAiMessage: vi.fn(), pickAiArena: vi.fn(), aiChat: vi.fn(), updateAiChat: vi.fn() }));
const toastError = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/connection', () => ({ api, IS_NATIVE: false }));
vi.mock('../src/lib/router', () => ({ navigate: vi.fn(), routeHref: () => '#' }));
vi.mock('../src/lib/store', () => ({ toast: vi.fn(), toastError, useApp: Object.assign((sel: (s: unknown) => unknown) => sel({ info: null, user: null }), { getState: () => ({ info: null }) }) }));
vi.mock('../src/lib/ai', () => ({ refreshInfo: vi.fn() }));
vi.mock('react', async (orig) => {
  const react = await orig<typeof import('react')>();
  return { ...react, useSyncExternalStore: <T,>(sub: (l: () => void) => () => void, get: () => T, server?: () => T) => react.useSyncExternalStore(sub, get, server ?? get) };
});
vi.mock('../src/lib/settings', () => ({ settingsNow: () => USER_SETTINGS_DEFAULTS, useSettings: (sel: (s: unknown) => unknown) => sel({ settings: USER_SETTINGS_DEFAULTS }) }));

const { ask, useAi } = await import('../src/screens/ai/store');
const { compareModels, pickArena, rateAnswer, ringLabel, ringOffset, RING_LENGTH } = await import('../src/screens/ai/feedback-compare');
const { ChatMessages, AssistantMessage } = await import('../src/screens/ai/Message');
const { FeedbackWhy } = await import('../src/screens/ai/Feedback');
const { RingView, draftQuery } = await import('../src/screens/ai/ContextRing');
const { arenaMenuEntries } = await import('../src/screens/ai/Arena');

const msg = (id: string, role: 'user' | 'assistant', parentId: string | null, extra: Partial<AiMessageDTO> = {}) =>
  ({ id, role, parentId, content: `Text ${id}`, reasoning: '', reasoningMs: null, extra: {}, modelId: null, modelName: null, attachments: [], status: 'done', error: null, tokensIn: null, tokensOut: null, durationMs: null, createdAt: `2026-10-28T10:00:0${id.length}Z`, ...extra }) as AiMessageDTO;
const chatOf = (messages: AiMessageDTO[], extra: Partial<AiChatDTO> = {}) =>
  ({ id: 'c', title: 'C', folderId: null, pinned: false, archived: false, temporary: false, modelId: 'm1', createdAt: '', updatedAt: '', messages, currentLeafId: messages.at(-1)?.id ?? null, systemPrompt: '', params: {}, ...extra }) as unknown as AiChatDTO;
const model = (id: string, extra: Partial<AiModelInfo> = {}) => ({ id, name: id.toUpperCase(), modelId: id, vision: false, thinking: false, efforts: [], isDefault: false, provider: 'openai', kind: 'chat', ...extra }) as AiModelInfo;
const config = { models: [model('m1'), model('m2'), model('pic', { kind: 'image' })], defaultModel: 'm1', webSearch: false, files: { enabled: false } } as unknown as AiClientConfig;
const html = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(el);
const stream = (...events: AiStreamEvent[]) =>
  (async function* () {
    for (const e of events) yield e;
  })();

beforeEach(() => {
  setLanguage('de');
  for (const f of Object.values(api)) f.mockReset();
  toastError.mockReset();
  useAi.setState({ chat: null, chats: [], streams: {}, config, draftModel: null, arenaModel: null });
});

describe('context ring (K7)', () => {
  const fill = (inputChars: number, extra = {}) => contextFill({ contextLength: 32_000, maxTokens: 1000, system: 4000, history: [{ role: 'user', chars: 20_000 }, { role: 'assistant', chars: 24_000 }], attached: 0, ...extra }, inputChars)!;

  it('draws the share of the window and says "~12 400 von 32 000 Tokens"', () => {
    expect(ringOffset(0)).toBeCloseTo(RING_LENGTH);
    expect(ringOffset(0.5)).toBeCloseTo(RING_LENGTH / 2);
    expect(ringOffset(3)).toBe(0);
    const f = fill(1600);
    expect(f.used).toBe(12_400);
    expect(ringLabel(f, 'de-DE')).toEqual({ tokens: '~12.400 von 32.000 Tokens', percent: 39 });
    setLanguage('en');
    expect(ringLabel(f, 'en-US').tokens).toBe('~12,400 of 32,000 tokens');
  });

  it('a chat not created yet sends its settings; the folder page only in the AI mode, never from the vault’s panel', () => {
    const settings = { systemPrompt: 'Kurz', params: { contextLength: 4096, maxTokens: 256 } };
    expect(draftQuery(false, settings, 'f1', false)).toEqual({ systemPrompt: 'Kurz', contextLength: 4096, maxTokens: 256, folderId: 'f1' });
    expect(draftQuery(false, settings, 'f1', true)).toEqual({ systemPrompt: 'Kurz', contextLength: 4096, maxTokens: 256 });
    expect(draftQuery(true, settings, 'f1', false)).toBeUndefined();
  });

  it('the tooltip lists the parts; once older messages drop out it says so with "Neuen Chat beginnen" (Q-82)', () => {
    const calm = html(createElement(RingView, { fill: fill(0, { attached: 2000 }), open: true }));
    expect(calm).toContain('ai-ctx-ring is-ok');
    expect(calm).toContain('role="tooltip"');
    expect(calm).toContain('System-Prompt');
    expect(calm).toContain('Anhänge und Notizen');
    expect(calm).toContain('Verlauf (2 Nachrichten)');
    expect(calm).not.toContain('Eingabe');
    expect(calm).not.toContain('Neuen Chat beginnen');
    // Typed far beyond the window: the older question and answer go.
    const full = fill(4 * 28_000);
    expect(full.trimmed).toBe(2);
    const out = html(createElement(RingView, { fill: full, open: true }));
    expect(out).toContain('ai-ctx-ring is-full');
    expect(out).toContain('2 ältere Nachrichten gehen nicht mehr mit.');
    expect(out).toContain('Ältere Nachrichten passen nicht mehr in den Kontext.');
    expect(out).toContain('Neuen Chat beginnen');
    // With a button inside it is a small dialog; the state is in the ring's label too.
    expect(out).toContain('role="dialog" aria-label="Kontextfenster"');
    expect(out).toContain('aria-haspopup="dialog"');
    expect(out).toMatch(/aria-label="Kontext voll – [^"]+ – 2 ältere Nachrichten gehen nicht mehr mit\."/);
    expect(out).toContain('Nicht mitgezählt: Werkzeughinweise, Skills');
    // 80 % and more: yellow, with the warning but no button yet.
    const warn = fill(4 * 14_000);
    expect(warn.level).toBe('warn');
    expect(html(createElement(RingView, { fill: warn, open: true }))).toContain('Das Kontextfenster ist bald voll');
    // Closed: only the button with its label for screen readers.
    const closed = html(createElement(RingView, { fill: fill(0) }));
    expect(closed).toContain('aria-label="Kontext: ~12.000 von 32.000 Tokens (38 %)"');
    expect(closed).not.toContain('role="tooltip"');
  });
});

describe('thumbs on answers (K12)', () => {
  const q = msg('q', 'user', null);
  const a = msg('aa', 'assistant', 'q', { modelId: 'm1', modelName: 'M1' });

  it('shows both thumbs, pressed as rated; not for a failed answer', () => {
    const plain = html(createElement(AssistantMessage, { chat: chatOf([q, a]), message: a, stream: undefined, isLast: true }));
    expect(plain).toContain('aria-label="Gute Antwort" aria-pressed="false"');
    expect(plain).toContain('aria-label="Schlechte Antwort" aria-pressed="false"');
    const rated = { ...a, feedback: { rating: -1 as const, reasons: [] } };
    expect(html(createElement(AssistantMessage, { chat: chatOf([q, rated]), message: rated, stream: undefined, isLast: true }))).toContain('aria-label="Schlechte Antwort" aria-pressed="true"');
    const failed = { ...a, status: 'error' as const, error: 'kaputt', content: '' };
    expect(html(createElement(AssistantMessage, { chat: chatOf([q, failed]), message: failed, stream: undefined, isLast: true }))).not.toContain('Gute Antwort');
  });

  it('the reasons of "down" are toggles with the free text', () => {
    const rated = { ...a, feedback: { rating: -1 as const, reasons: ['long' as const] } };
    const out = html(createElement(FeedbackWhy, { chat: chatOf([q, rated]), message: rated, onClose: () => undefined }));
    expect(out).toContain('Was war nicht gut?');
    expect(out).toContain('aria-pressed="true">Zu lang');
    expect(out).toContain('aria-pressed="false">Falsch');
    expect(out).toContain('placeholder="Mehr dazu (optional)"');
  });

  it('quick clicks: the requests go one after the other, only the newest answer counts', async () => {
    useAi.setState({ chat: chatOf([q, a]) });
    const calls: { input: unknown; resolve: (v: unknown) => void }[] = [];
    api.rateAiMessage.mockImplementation((_id: string, input: unknown) => new Promise((resolve) => calls.push({ input, resolve })));
    const first = rateAnswer({ id: 'c' }, a, { rating: 1, reasons: [] });
    const second = rateAnswer({ id: 'c' }, a, { rating: -1, reasons: ['long'] });
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    // The second waits for the first (the server ends with the last choice).
    expect(calls[0].input).toEqual({ rating: 1, reasons: [] });
    calls[0].resolve({ rating: 1, reasons: [] });
    await first;
    // The older answer does not take the newer choice back.
    expect(useAi.getState().chat!.messages[1].feedback).toEqual({ rating: -1, reasons: ['long'] });
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    calls[1].resolve({ rating: -1, reasons: ['long'] });
    expect(await second).toBe(true);
    expect(useAi.getState().chat!.messages[1].feedback).toEqual({ rating: -1, reasons: ['long'] });
  });

  it('rates at once, keeps what the server says, takes the rating back on an error', async () => {
    useAi.setState({ chat: chatOf([q, a]) });
    let resolve!: (v: unknown) => void;
    api.rateAiMessage.mockReturnValue(new Promise((r) => (resolve = r)));
    const p = rateAnswer({ id: 'c' }, a, { rating: -1, reasons: ['wrong'], comment: '  daneben ' });
    expect(useAi.getState().chat!.messages[1].feedback).toEqual({ rating: -1, reasons: ['wrong'], comment: 'daneben' });
    await vi.waitFor(() => expect(api.rateAiMessage).toHaveBeenCalledWith('aa', { rating: -1, reasons: ['wrong'], comment: 'daneben' }));
    resolve({ rating: -1, reasons: ['wrong'], comment: 'daneben' });
    expect(await p).toBe(true);
    // "Up" drops reasons and text.
    api.rateAiMessage.mockResolvedValue({ rating: 1, reasons: [] });
    await rateAnswer({ id: 'c' }, useAi.getState().chat!.messages[1], { rating: 1, reasons: ['long'], comment: 'x' });
    expect(api.rateAiMessage).toHaveBeenLastCalledWith('aa', { rating: 1, reasons: [] });
    // Removing fails: the rating comes back.
    api.unrateAiMessage.mockRejectedValue(new Error('offline'));
    expect(await rateAnswer({ id: 'c' }, useAi.getState().chat!.messages[1], null)).toBe(false);
    expect(useAi.getState().chat!.messages[1].feedback).toEqual({ rating: 1, reasons: [] });
    expect(toastError).toHaveBeenCalledTimes(1);
  });
});

describe('comparing two models (K11)', () => {
  const q = msg('q', 'user', null);
  const a = msg('aa', 'assistant', 'q', { modelId: 'm1', modelName: 'M1', durationMs: 3100, tokensOut: 92 });
  const b = msg('bbb', 'assistant', 'q', { modelId: 'm2', modelName: 'M2', extra: { arena: { pair: 'aa' } } });

  it('an open comparison shows both answers side by side with "Diese nehmen"; once picked, one answer again', () => {
    const open = html(createElement(ChatMessages, { chat: chatOf([q, a, b]), messages: [q, b], streams: {}, busy: false }));
    expect(open).toContain('class="ai-arena"');
    expect(open.match(/Diese nehmen/g)).toHaveLength(2);
    expect(open).toContain('Beide gleich gut');
    expect(open).toContain('Beide schlecht');
    expect(open.indexOf('Text aa')).toBeLessThan(open.indexOf('Text bbb'));
    expect(open).toContain('3,1 s · 92 Tokens');
    // In the comparison: no variants, no thumbs, no "regenerate" (the choice decides).
    expect(open).not.toContain('Gute Antwort');
    expect(open).not.toContain('Vorherige Variante');
    // Also when the first answer is the one on the path.
    expect(html(createElement(ChatMessages, { chat: chatOf([q, a, b], { currentLeafId: 'aa' }), messages: [q, a], streams: {}, busy: false }))).toContain('class="ai-arena"');
    const picked = { ...b, extra: { arena: { pair: 'aa', picked: 'aa' } } };
    const done = html(createElement(ChatMessages, { chat: chatOf([q, a, picked], { currentLeafId: 'aa' }), messages: [q, a], streams: {}, busy: false }));
    expect(done).not.toContain('ai-arena');
    expect(done).toContain('1/2');
  });

  it('a chain (A|B decided for B, then B|C open): B shows the open comparison with C', () => {
    const bPicked = { ...b, extra: { arena: { pair: 'aa', picked: 'bbb' } } };
    const c = msg('cccc', 'assistant', 'q', { modelId: 'm3', modelName: 'M3', extra: { arena: { pair: 'bbb' } } });
    for (const leaf of [bPicked, c]) {
      const out = html(createElement(ChatMessages, { chat: chatOf([q, a, bPicked, c], { currentLeafId: leaf.id }), messages: [q, leaf], streams: {}, busy: false }));
      expect(out).toContain('data-arena="cccc"');
      expect(out).toContain('Text bbb');
      expect(out).not.toContain('Text aa<');
    }
  });

  it('"Diese nehmen" is locked while one of them still writes', () => {
    const running = { ...b, status: 'streaming' as const, content: '' };
    const out = html(createElement(ChatMessages, { chat: chatOf([q, a, running]), messages: [q, running], streams: {}, busy: true }));
    expect(out.match(/<button class="btn small" disabled="">(?:(?!<\/button>).)*Diese nehmen/g)?.length).toBe(2);
  });

  it('the input’s comparison mode sends the question to the second model too, without changing the chat’s model', async () => {
    vi.stubGlobal('window', { dispatchEvent: () => true, addEventListener: () => undefined, removeEventListener: () => undefined });
    useAi.setState({ chat: chatOf([], { modelId: 'm1' }), arenaModel: 'm2' });
    const answer = msg('a1', 'assistant', 'q1', { modelId: 'm1', status: 'streaming', content: '' });
    api.sendAiMessage.mockReturnValue(stream({ type: 'meta', userMessage: msg('q1', 'user', null), message: answer }));
    const second = msg('a2', 'assistant', 'q1', { modelId: 'm2', status: 'streaming', content: '', extra: { arena: { pair: 'a1' } } });
    api.regenerateAiMessage.mockReturnValue(stream({ type: 'meta', userMessage: null, message: second } as AiStreamEvent));
    await ask('Frage');
    await vi.waitFor(() => expect(useAi.getState().chat!.messages.map((m) => m.id)).toContain('a2'));
    expect(api.regenerateAiMessage).toHaveBeenCalledWith('a1', 'm2', undefined, true);
    expect(useAi.getState().chat!.modelId).toBe('m1');
    expect(useAi.getState().chat!.currentLeafId).toBe('a2');
    // Off (or the same model, or an image model): one answer only.
    api.regenerateAiMessage.mockClear();
    useAi.setState({ arenaModel: null });
    api.sendAiMessage.mockReturnValue(stream({ type: 'meta', userMessage: msg('q2', 'user', 'a2'), message: msg('a3', 'assistant', 'q2', { modelId: 'm1' }) }));
    await ask('Noch eine');
    useAi.setState({ arenaModel: 'm1' });
    api.sendAiMessage.mockReturnValue(stream({ type: 'meta', userMessage: msg('q3', 'user', 'a3'), message: msg('a4', 'assistant', 'q3', { modelId: 'm1' }) }));
    await ask('Gleiches Modell');
    expect(api.regenerateAiMessage).not.toHaveBeenCalled();
    // The vault's panel (`stay`) asks one model, also with the mode on in the AI mode.
    useAi.setState({ arenaModel: 'm2' });
    api.sendAiMessage.mockReturnValue(stream({ type: 'meta', userMessage: msg('q4', 'user', 'a4'), message: msg('a5', 'assistant', 'q4', { modelId: 'm1' }) }));
    await ask('Im Panel', [], undefined, { stay: true });
    expect(api.regenerateAiMessage).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('one answer at a time (429): the second model starts once the first answer is done', async () => {
    vi.stubGlobal('window', { dispatchEvent: () => true, addEventListener: () => undefined, removeEventListener: () => undefined });
    useAi.setState({ chat: chatOf([], { modelId: 'm1' }), arenaModel: 'm2' });
    let finish!: () => void;
    const held = new Promise<void>((r) => (finish = r));
    const answer = msg('a1', 'assistant', 'q1', { modelId: 'm1', status: 'streaming', content: '' });
    api.sendAiMessage.mockReturnValue(
      (async function* () {
        yield { type: 'meta', userMessage: msg('q1', 'user', null), message: answer } as AiStreamEvent;
        await held;
        yield { type: 'done', message: { ...answer, status: 'done', content: 'fertig' } } as AiStreamEvent;
      })(),
    );
    const second = msg('a2', 'assistant', 'q1', { modelId: 'm2', status: 'streaming', content: '', extra: { arena: { pair: 'a1' } } });
    api.regenerateAiMessage
      .mockReturnValueOnce(
        (async function* () {
          throw Object.assign(new Error('Es läuft bereits eine Antwort.'), { status: 429 });
        })(),
      )
      .mockReturnValueOnce(stream({ type: 'meta', userMessage: null, message: second } as AiStreamEvent));
    await ask('Frage');
    await vi.waitFor(() => expect(api.regenerateAiMessage).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(api.regenerateAiMessage).toHaveBeenCalledTimes(1);
    expect(toastError).not.toHaveBeenCalled();
    finish();
    await vi.waitFor(() => expect(api.regenerateAiMessage).toHaveBeenCalledTimes(2));
    expect(api.regenerateAiMessage).toHaveBeenLastCalledWith('a1', 'm2', undefined, true);
    await vi.waitFor(() => expect(useAi.getState().chat!.messages.map((m) => m.id)).toContain('a2'));
    vi.unstubAllGlobals();
  });

  it('one answer at a time: stopping the first answer means no second one', async () => {
    vi.stubGlobal('window', { dispatchEvent: () => true, addEventListener: () => undefined, removeEventListener: () => undefined });
    useAi.setState({ chat: chatOf([], { modelId: 'm1' }), arenaModel: 'm2' });
    let finish!: () => void;
    const held = new Promise<void>((r) => (finish = r));
    const answer = msg('a1', 'assistant', 'q1', { modelId: 'm1', status: 'streaming', content: '' });
    api.sendAiMessage.mockReturnValue(
      (async function* () {
        yield { type: 'meta', userMessage: msg('q1', 'user', null), message: answer } as AiStreamEvent;
        await held;
        yield { type: 'done', message: { ...answer, status: 'stopped', content: 'halb' } } as AiStreamEvent;
      })(),
    );
    api.regenerateAiMessage.mockReturnValue(
      (async function* () {
        throw Object.assign(new Error('Es läuft bereits eine Antwort.'), { status: 429 });
      })(),
    );
    await ask('Frage');
    await vi.waitFor(() => expect(api.regenerateAiMessage).toHaveBeenCalledTimes(1));
    finish();
    await vi.waitFor(() => expect(useAi.getState().streams).toEqual({}));
    await new Promise((r) => setTimeout(r, 20));
    expect(api.regenerateAiMessage).toHaveBeenCalledTimes(1);
    expect(toastError).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('a pick takes the chat as the server returns it; the menus offer the other chat models only', async () => {
    useAi.setState({ chat: chatOf([q, a, b]) });
    const after = chatOf([q, a, { ...b, extra: { arena: { pair: 'aa', picked: 'aa' } } }], { currentLeafId: 'aa' });
    api.pickAiArena.mockResolvedValue(after);
    await pickArena('c', a, 'this');
    expect(api.pickAiArena).toHaveBeenCalledWith('aa', 'this');
    expect(useAi.getState().chat).toBe(after);
    expect(compareModels(config, 'm1').map((m) => m.id)).toEqual(['m2']);
    useAi.setState({ chat: chatOf([], { modelId: 'm1' }) });
    const entries = arenaMenuEntries();
    expect(entries[0]).toBe('separator');
    expect((entries[1] as { items: { label: string }[] }).items.map((i) => i.label)).toEqual(['M2']);
  });
});
