import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createStore } from 'zustand/vanilla';
import { USER_SETTINGS_DEFAULTS, type AiDailyReviewDTO, type AiTransformEvent } from '@vault/shared';

// 2.19, KI-N: tags and a title for a note (K5), reading aloud with the live voice (K8), the daily review (K6).
const api = vi.hoisted(() => ({ aiTransform: vi.fn(), readText: vi.fn(), aiSpeak: vi.fn(), aiConfig: vi.fn() }));
const toast = vi.hoisted(() => vi.fn());
const settings = vi.hoisted(() => ({ current: null as any }));
vi.mock('../src/lib/connection', () => ({ api, IS_NATIVE: false }));
vi.mock('../src/lib/store', () => ({ toast, toastError: vi.fn(), useApp: Object.assign((sel: (s: unknown) => unknown) => sel({ info: null, user: null }), { getState: () => ({ info: null }) }) }));
vi.mock('../src/lib/ai', () => ({ aiAvailable: () => true, useAiAvailable: () => true, refreshInfo: vi.fn() }));
vi.mock('../src/lib/settings', () => ({ settingsNow: () => settings.current, updateSettings: vi.fn(), useSettings: (sel: (s: unknown) => unknown) => sel({ settings: settings.current }) }));
vi.mock('../src/workspace/editors', () => ({ editorViews: new Map() }));
vi.mock('../src/workspace/ai-actions', () => ({ aiActionsFor: (ws: { lockOf: (p: string) => { read: boolean } }, p: string) => !ws.lockOf(p).read }));
vi.mock('../src/workspace/Properties', () => ({ editFrontmatter: vi.fn(), useLiveText: (t: { toString(): string }) => t.toString() }));
vi.mock('../src/screens/ai/store', () => ({ useAi: Object.assign((sel: (s: unknown) => unknown) => sel({ config: null }), { getState: () => ({ config: null }) }) }));
vi.mock('react', async (orig) => {
  const react = await orig<typeof import('react')>();
  return { ...react, useSyncExternalStore: <T,>(sub: (l: () => void) => () => void, get: () => T, server?: () => T) => react.useSyncExternalStore(sub, get, server ? get : get) };
});
// Server rendering reads a zustand store's initial state; the tests set state first: read the current one.
vi.mock('zustand', async (orig) => {
  const z = await orig<typeof import('zustand')>();
  const { createStore } = await import('zustand/vanilla');
  const React = await import('react');
  return {
    ...z,
    create: (init: any) => {
      const store = createStore(init);
      const hook = (sel: (s: any) => any = (s) => s) => React.useSyncExternalStore(store.subscribe, () => sel(store.getState()), () => sel(store.getState()));
      return Object.assign(hook, store);
    },
  };
});
vi.mock('../src/screens/ai/AiSettings', () => ({ voiceLabel: (v: string) => v }));

// The browser's voice and audio element, as the module finds them when it loads.
const spoken: string[] = [];
const played: string[] = [];
(globalThis as any).window ??= globalThis;
(globalThis as any).addEventListener ??= () => {};
(globalThis as any).removeEventListener ??= () => {};
(globalThis as any).speechSynthesis = { cancel: vi.fn(), speak: (u: any) => (spoken.push(u.text), queueMicrotask(() => u.onend?.())) };
(globalThis as any).SpeechSynthesisUtterance = class {
  text: string;
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  lang = '';
  rate = 1;
  constructor(text: string) {
    this.text = text;
  }
};
(globalThis as any).Audio = class {
  src = '';
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  playbackRate = 1;
  preservesPitch = false;
  play() {
    played.push(this.src);
    setTimeout(() => this.onended?.(), 1);
    return Promise.resolve();
  }
  pause() {}
};
let blobs = 0;
URL.createObjectURL = () => `blob:${++blobs}`;
URL.revokeObjectURL = () => {};

const { reviewSection, withReviewSection } = await import('@vault/shared');
const { canSuggest, dismissSuggest, suggestFor, useNoteSuggest, NoteSuggestTop } = await import('../src/workspace/ai-suggest');
const { readAloud, stopReading } = await import('../src/screens/ai/read-aloud');
// The browser's voice takes the page's language (set after loading: other modules look at the real document).
(globalThis as any).document ??= { documentElement: { lang: 'de' } };

beforeEach(() => {
  settings.current = structuredClone(USER_SETTINGS_DEFAULTS);
  vi.clearAllMocks();
  spoken.length = 0;
  played.length = 0;
  useNoteSuggest.setState({ byFile: {}, panels: {} });
});

describe('the daily review as a section of the daily note (K6)', () => {
  const review: AiDailyReviewDTO = {
    day: '2026-10-28',
    since: 'today',
    changed: 3,
    protected: 1,
    model: 'm',
    createdAt: '',
    items: [
      { note: { vaultId: 'v1', vaultName: 'Garten', path: 'Bau/Fundament.md', title: 'Fundament' }, text: 'Kosten 310 €.' },
      { note: { vaultId: 'v1', vaultName: 'Garten', path: 'Liste.md', title: 'Liste' }, text: '' },
      { note: { vaultId: 'v2', vaultName: 'Arbeit', path: 'Plan.md', title: 'Plan' }, text: 'Termin verschoben.' },
      { note: null, text: 'Sonst ruhig.' },
    ],
  };

  it('links notes of the vault (by path when the name is taken twice), others as text with their vault', () => {
    const md = reviewSection(review, 'v1', ['Bau/Fundament.md', 'Alt/Fundament.md', 'Liste.md'], 'Tagesrückblick (KI)');
    expect(md).toBe('## Tagesrückblick (KI)\n\n- [[Bau/Fundament|Fundament]]: Kosten 310 €.\n- [[Liste]]\n- Plan (Arbeit): Termin verschoben.\n- Sonst ruhig.\n');
    expect(reviewSection(review, 'v1', ['Bau/Fundament.md'], 'X')).toContain('- [[Fundament]]: Kosten');
  });

  it('adds the section at the end, or replaces an earlier one (in either language) up to the next heading', () => {
    const section = '## Tagesrückblick (KI)\n\n- neu\n';
    expect(withReviewSection('# Mittwoch\n\nMorgens Baumarkt.\n\n', section)).toBe('# Mittwoch\n\nMorgens Baumarkt.\n\n## Tagesrückblick (KI)\n\n- neu\n');
    expect(withReviewSection('', section)).toBe(section);
    const before = '# Tag\n\n## Daily review (AI)\n\n- alt\n- alt 2\n\n## Abends\n\nKino.\n';
    expect(withReviewSection(before, section)).toBe('# Tag\n\n## Tagesrückblick (KI)\n\n- neu\n\n## Abends\n\nKino.\n');
    // 2.19.1 (B-6 M1): the section ends at its own format (heading, blank lines, list) – a deeper heading
    // below it is the user's text and stays.
    expect(withReviewSection('# Tag\n## Tagesrückblick (KI)\n### Details\nalt', section)).toBe('# Tag\n## Tagesrückblick (KI)\n\n- neu\n\n### Details\nalt');
  });
});

/** A workspace with one note; `lock`/`write` as needed. */
const workspace = (o: { write?: boolean; read?: boolean; lockWrite?: boolean } = {}) => {
  const state = {
    vault: { id: 'v1' },
    entries: new Map([['Unbenannt 3.md', { id: 'f1', path: 'Unbenannt 3.md', type: 'file' }], ['Plan.md', { id: 'f2', path: 'Plan.md', type: 'file' }]]),
    perms: { write: o.write ?? true },
    lockOf: () => ({ read: !!o.read, write: !!o.lockWrite || !!o.read, applying: [], next: null }),
    protectionsLoaded: true,
    renameTo: vi.fn(),
  };
  return { getState: () => state } as any;
};
const stream = (events: AiTransformEvent[]) =>
  (async function* () {
    for (const e of events) yield e;
  })();

describe('tags and a title for a note (K5)', () => {
  it('is offered only for a note one may write and that is not protected', () => {
    expect(canSuggest(workspace(), 'Plan.md')).toBe(true);
    expect(canSuggest(workspace(), 'Bild.png')).toBe(false);
    expect(canSuggest(workspace({ write: false }), 'Plan.md')).toBe(false);
    expect(canSuggest(workspace({ read: true }), 'Plan.md')).toBe(false);
    expect(canSuggest(workspace({ lockWrite: true }), 'Plan.md')).toBe(false);
  });

  it('asks with the note’s text, keeps the tags per file and asks for a title too when the note is untitled', async () => {
    api.readText.mockResolvedValue('Regenwasser vom Dach sammeln.');
    api.aiTransform.mockImplementation((input: { action: string }) =>
      stream(input.action === 'tags' ? [{ type: 'done', text: 'garten, neu', model: 'm', tags: [{ tag: 'garten', known: true }, { tag: 'neu', known: false }] }] : [{ type: 'done', text: 'Regenwasser sammeln', model: 'm' }]),
    );
    await suggestFor(workspace(), 'Unbenannt 3.md', 'tags');
    await vi.waitFor(() => expect(useNoteSuggest.getState().byFile.f1?.title).toBe('Regenwasser sammeln'));
    expect(api.aiTransform.mock.calls.map((c) => c[0])).toEqual([
      { action: 'tags', text: 'Regenwasser vom Dach sammeln.', vaultId: 'v1', path: 'Unbenannt 3.md' },
      { action: 'title', text: 'Regenwasser vom Dach sammeln.', vaultId: 'v1', path: 'Unbenannt 3.md' },
    ]);
    expect(useNoteSuggest.getState().byFile.f1).toMatchObject({ tags: [{ tag: 'garten', known: true }, { tag: 'neu', known: false }], busy: [] });
    dismissSuggest('f1', 'tags');
    expect(useNoteSuggest.getState().byFile.f1.tags).toBeNull();
    dismissSuggest('f1', 'title');
    expect(useNoteSuggest.getState().byFile.f1).toBeUndefined();
  });

  it('says so for an empty note or a model error, and never asks for a protected one', async () => {
    api.readText.mockResolvedValue('  ');
    await suggestFor(workspace(), 'Plan.md', 'tags');
    expect(toast).toHaveBeenCalledWith('Die Notiz ist leer.', 'info');
    api.readText.mockResolvedValue('Text');
    api.aiTransform.mockImplementation(() => stream([{ type: 'error', message: 'Das Modell hat keine passenden Tags gefunden.' }]));
    await suggestFor(workspace(), 'Plan.md', 'tags');
    expect(toast).toHaveBeenLastCalledWith('Das Modell hat keine passenden Tags gefunden.', 'error');
    expect(useNoteSuggest.getState().byFile.f2?.tags ?? null).toBeNull();
    api.aiTransform.mockClear();
    await suggestFor(workspace({ read: true }), 'Plan.md', 'title');
    expect(api.aiTransform).not.toHaveBeenCalled();
  });

  it('shows the suggested title above the note, the tags there only without a properties panel', () => {
    useNoteSuggest.setState({ byFile: { f2: { vaultId: 'v1', path: 'Plan.md', tags: [{ tag: 'garten', known: true }, { tag: 'neu', known: false }], title: 'Besserer Plan', busy: [] } }, panels: {} });
    const text = { toString: () => '---\ntags: [garten]\n---\nx' } as any;
    const render = () => {
      // The workspace hooks read a context; a store of the test stands in for it.
      return renderToStaticMarkup(createElement(WorkspaceProvider, null, createElement(NoteSuggestTop, { fileId: 'f2', path: 'Plan.md', text })));
    };
    let html = render();
    expect(html).toContain('Besserer Plan');
    // "garten" is the note's own already: only the new one is offered.
    expect(html).toContain('#neu');
    expect(html).not.toContain('#garten');
    expect(html).toContain('1 Vorschlag');
    useNoteSuggest.setState({ panels: { f2: 1 } });
    html = render();
    expect(html).toContain('Besserer Plan');
    expect(html).not.toContain('#neu');
  });
});

describe('reading aloud (K8)', () => {
  it('reads piece by piece with the live voice, fetching the next while one plays', async () => {
    api.aiConfig.mockResolvedValue({ live: { voices: ['thorsten'] } });
    settings.current.ai.liveVoice = 'thorsten';
    const asked: string[] = [];
    api.aiSpeak.mockImplementation(async (text: string) => {
      asked.push(text);
      return new Blob(['x']);
    });
    await readAloud('m1', `# Titel\n\nErster Satz hier ist da. ${'Noch ein Satz mit Inhalt. '.repeat(20)}`);
    expect(asked.length).toBeGreaterThan(1);
    expect(asked[0]).toMatch(/^Titel\. Erster Satz/);
    expect(played).toHaveLength(asked.length);
    expect(api.aiSpeak.mock.calls[0][1]).toBe('thorsten');
    expect(spoken).toEqual([]);
  });

  it('falls back to the browser’s voice when the live voice fails, and a protected note never leaves the device', async () => {
    api.aiConfig.mockResolvedValue({ live: { voices: [] } });
    api.aiSpeak.mockRejectedValue(new Error('down'));
    await readAloud('m2', 'Eins ist hier. Zwei folgt.');
    expect(spoken.join(' ')).toBe('Eins ist hier. Zwei folgt.');
    expect(toast).toHaveBeenCalledWith('Die Live-Stimme ist nicht erreichbar – die Browser-Stimme liest weiter.', 'info');
    spoken.length = 0;
    api.aiSpeak.mockClear();
    await readAloud('m3', 'Geheim.', { browserOnly: true });
    expect(api.aiSpeak).not.toHaveBeenCalled();
    expect(spoken).toEqual(['Geheim.']);
    // The setting "Browser" never asks the server.
    settings.current.ai.readAloud = 'browser';
    await readAloud('m4', 'Hallo.');
    expect(api.aiSpeak).not.toHaveBeenCalled();
    stopReading();
  });
});

/** Provides the test workspace to the hooks of NoteSuggestTop. */
const { WorkspaceContext } = await import('../src/workspace/store');
const testStore = createStore(() => ({ ...workspace().getState(), protections: [] }));
function WorkspaceProvider({ children }: { children?: unknown }) {
  return createElement(WorkspaceContext.Provider, { value: testStore as any }, children as any);
}
