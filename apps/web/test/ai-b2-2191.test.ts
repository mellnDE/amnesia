import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { contextFill, setLanguage, t, USER_SETTINGS_DEFAULTS, WIDGET_TYPES, type AiMessageDTO } from '@vault/shared';

// 2.19.1, B-7 (context ring when the history is cut, no spinner look) and B-8 (search terms in the quotes of the
// language and as written, "changed since then", the daily review only with Ask AI in both widget menus).
vi.mock('../src/lib/connection', () => ({ api: {}, IS_NATIVE: false }));
vi.mock('../src/lib/router', () => ({ navigate: vi.fn(), routeHref: () => '#' }));
vi.mock('../src/lib/search-jump', () => ({ openSearchHit: vi.fn() }));
vi.mock('../src/lib/store', () => ({ toast: vi.fn(), toastError: vi.fn(), useApp: Object.assign((sel: (s: unknown) => unknown) => sel({ info: null, user: null }), { getState: () => ({ info: null }) }) }));
vi.mock('../src/lib/ai', () => ({ refreshInfo: vi.fn() }));
vi.mock('react', async (orig) => {
  const react = await orig<typeof import('react')>();
  return { ...react, useSyncExternalStore: <T,>(sub: (l: () => void) => () => void, get: () => T, server?: () => T) => react.useSyncExternalStore(sub, get, server ?? get) };
});
vi.mock('../src/lib/settings', () => ({ settingsNow: () => USER_SETTINGS_DEFAULTS, useSettings: (sel: (s: unknown) => unknown) => sel({ settings: USER_SETTINGS_DEFAULTS }), updateSettings: vi.fn() }));

const { RingView } = await import('../src/screens/ai/ContextRing');
const { NoteSources } = await import('../src/screens/ai/NoteSources');
const { quotedList } = await import('../src/screens/ai/chat-ui');
const { addableWidgetTypes } = await import('../src/screens/overview/widget-logic');
const { linkedHidden, shownSimilar, SIMILAR_MIN_SCORE, SimilarNotesPanel } = await import('../src/workspace/SimilarNotes');
const { importFolder } = await import('../src/screens/ai/ChatImport');

const html = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(el);

beforeEach(() => setLanguage('de'));

describe('context ring (B-7)', () => {
  // The tester's case: a window of 2048, an answer room of 1024, a long first question ("Lang " + 700 × "wort ").
  const long = 'Lang ' + 'wort '.repeat(700);
  const cut = contextFill({ contextLength: 2048, maxTokens: null, system: 0, history: [{ role: 'user', chars: long.length }, { role: 'assistant', chars: 1000 }], attached: 0 }, 14)!;

  it('older messages drop out: the ring is full and red, the text says the window is full and why', () => {
    expect(cut.trimmed).toBe(2);
    expect(cut.used).toBe(4);
    // The whole conversation and the answer room no longer fit.
    expect(cut.needed).toBeGreaterThan(2048);
    const out = html(createElement(RingView, { fill: cut, open: true }));
    expect(out).toContain('ai-ctx-ring is-full');
    // Drawn completely (no offset), not an almost empty arc.
    expect(out).toMatch(/class="fill"[^>]*stroke-dashoffset="0"/);
    expect(out).not.toContain('Kontext 0 %');
    expect(out).toContain('Kontext voll');
    expect(out).toContain(`Verlauf und Antwort bräuchten ~${new Intl.NumberFormat('de-DE').format(cut.needed)} von 2.048 Tokens`);
    expect(out).toContain('Es gehen mit: ~4 von 2.048 Tokens');
    expect(out).toContain('2 ältere Nachrichten gehen nicht mehr mit.');
    expect(out).toMatch(/aria-label="Kontext voll – Verlauf und Antwort bräuchten [^"]+ – 2 ältere Nachrichten gehen nicht mehr mit\."/);
    setLanguage('en');
    expect(html(createElement(RingView, { fill: cut, open: true }))).toContain('Context full');
  });

  it('an almost empty window shows the track only (no spinner-like sliver); from 5 % the real share', () => {
    const fill = (inputChars: number) => contextFill({ contextLength: 32_000, maxTokens: 1000, system: 400, history: [], attached: 0 }, inputChars)!;
    const empty = html(createElement(RingView, { fill: fill(0) }));
    expect(empty).toContain('class="track"');
    expect(empty).not.toContain('class="fill"');
    const small = fill(4 * 1400);
    expect(small.share).toBeGreaterThan(0.03);
    expect(small.share).toBeLessThan(0.05);
    expect(html(createElement(RingView, { fill: small }))).not.toContain('class="fill"');
    const some = fill(4 * 3600);
    expect(some.share).toBeGreaterThanOrEqual(0.05);
    expect(html(createElement(RingView, { fill: some }))).toContain('class="fill"');
  });
});

describe('search terms above the answer (B-8)', () => {
  const answer = (queries: string[]) =>
    ({
      id: 'a',
      role: 'assistant',
      parentId: null,
      content: 'x',
      reasoning: '',
      reasoningMs: null,
      extra: { sources: [{ n: 1, title: 'Zug', url: '', snippet: '', fetched: true, note: { vaultId: 'v1', vaultName: 'Haus', path: 'Zug.md' } }], vaultSearch: { queries, vaults: 1 } },
      modelId: null,
      modelName: null,
      attachments: [],
      status: 'done',
      error: null,
      tokensIn: null,
      tokensOut: null,
      durationMs: null,
      createdAt: '2026-10-30T10:00:00Z',
    }) as unknown as AiMessageDTO;

  it('in the quotes of the interface language', () => {
    expect(html(createElement(NoteSources, { message: answer(['fährt', 'Kiel']) }))).toContain('Aus dem Vault · gesucht nach „fährt“, „Kiel“');
    setLanguage('en');
    const en = html(createElement(NoteSources, { message: answer(['fährt', 'Kiel']) }));
    expect(en).toContain('From the vault · searched for “fährt”, “Kiel”');
    expect(en).not.toContain('„');
    expect(quotedList(['a', 'b'])).toBe('“a”, “b”');
  });

  it('K6 in English: "changed since then"', () => {
    setLanguage('en');
    expect(t('seitdem geändert')).toBe('changed since then');
  });
});

describe('adding widgets (B-8)', () => {
  it('offers the daily review only with Ask AI – the same list for both menus', () => {
    expect(addableWidgetTypes(false)).not.toContain('review');
    expect(addableWidgetTypes(false)).not.toContain('aiQuick');
    // An app of "Meine Apps" (2.20) is added from the gallery only; review and aiQuick require Ask AI.
    expect(addableWidgetTypes(false)).toHaveLength(WIDGET_TYPES.length - 3);
    expect(addableWidgetTypes(true)).toEqual(WIDGET_TYPES.filter((w) => w !== 'aiApp'));
    expect(addableWidgetTypes(true, false)).not.toContain('course');
    // Both menus take it: "Startseite anpassen" (Widgets.tsx) and the settings list.
    for (const file of ['Widgets.tsx', 'WidgetSettings.tsx']) {
      const src = readFileSync(new URL(`../src/screens/overview/${file}`, import.meta.url), 'utf8');
      // 2.32: and the course widget only with courses.
      expect(src).toContain("addableWidgetTypes(aiAvailable(), moduleKnown('learn') ?? false)");
      expect(src).not.toMatch(/WIDGET_TYPES\.(map|filter)\(/);
    }
  });
});

describe('similar notes (B-9)', () => {
  const note = (path: string, score: number) => ({ path, title: path.replace(/\.md$/, ''), score, snippet: '', heading: '' });
  it('hides scores up to 0.05 ("0,00") and a note linked from the panel at once', () => {
    expect(SIMILAR_MIN_SCORE).toBe(0.05);
    const items = [note('Team.md', 0.81), note('Plan.md', 0.3), note('Rauschen.md', 0.05), note('Null.md', 0)];
    expect(shownSimilar(items, new Set()).map((n) => n.path)).toEqual(['Team.md', 'Plan.md']);
    expect(shownSimilar(items, new Set(['Team.md'])).map((n) => n.path)).toEqual(['Plan.md']);
  });
});

describe('similar notes: a link taken back shows its note again (B-9 K4)', () => {
  it('hidden only while the list is the one it was linked from', () => {
    const list = { state: 'ready' as const, items: [] };
    const linked = { of: list, paths: new Set(['Team.md']) };
    expect([...linkedHidden(linked, list)]).toEqual(['Team.md']);
    // The next answer of the index (after REFRESH_MS) or another note: shown again unless the index leaves it out.
    expect([...linkedHidden(linked, { state: 'ready', items: [] })]).toEqual([]);
    expect([...linkedHidden(linked, null)]).toEqual([]);
  });
});

describe('quotes and import folders in both languages (B-14)', () => {
  it('the snippet of the best similar note in the quotes of the language', () => {
    const src = readFileSync(new URL('../src/workspace/SimilarNotes.tsx', import.meta.url), 'utf8');
    expect(src).not.toMatch(/„\{note\.snippet\}“/);
    expect(src).toContain("t('„{text}“', { text: note.snippet })");
    expect(SimilarNotesPanel).toBeTypeOf('function');
  });

  it('an import folder made in the other language is taken, a new one is named in the interface language', () => {
    const folders = [{ id: 'f1', name: 'Importiert aus ChatGPT' }, { id: 'f2', name: 'Imported from Claude' }];
    setLanguage('en');
    expect(importFolder(folders, false)).toEqual({ name: 'Imported from ChatGPT', existing: folders[0] });
    expect(importFolder([], true)).toEqual({ name: 'Imported from Claude', existing: undefined });
    setLanguage('de');
    expect(importFolder(folders, true)).toEqual({ name: 'Importiert aus Claude', existing: folders[1] });
    expect(importFolder([{ id: 'x', name: 'importiert aus chatgpt' }], false).existing?.id).toBe('x');
  });
});
