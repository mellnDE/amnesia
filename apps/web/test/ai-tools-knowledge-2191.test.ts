/// <reference types="node" />
import { beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { setLanguage, USER_SETTINGS_DEFAULTS, type AiClientConfig } from '@vault/shared';

// 2.19.1 B-16: "search before every answer" moved from its own button in the input into the tools menu.
vi.mock('../src/lib/connection', () => ({ api: {}, IS_NATIVE: false }));
vi.mock('../src/lib/router', () => ({ navigate: vi.fn(), routeHref: () => '#' }));
vi.mock('../src/lib/search-jump', () => ({ openSearchHit: vi.fn() }));
vi.mock('../src/lib/store', () => ({ toast: vi.fn(), toastError: vi.fn(), useApp: Object.assign((sel: (s: unknown) => unknown) => sel({ info: null, user: null }), { getState: () => ({ info: null }) }) }));
vi.mock('../src/lib/ai', () => ({ refreshInfo: vi.fn() }));
vi.mock('../src/lib/settings', () => ({ settingsNow: () => USER_SETTINGS_DEFAULTS, useSettings: (sel: (s: unknown) => unknown) => sel({ settings: USER_SETTINGS_DEFAULTS }), updateSettings: vi.fn() }));
// A rendering on the server reads a zustand store's initial state: the state of a test comes from here.
const store = vi.hoisted(() => ({ state: {} as Record<string, unknown> }));
vi.mock('../src/screens/ai/store', () => ({ loadAi: vi.fn(), useAi: (sel: (s: unknown) => unknown) => sel(store.state) }));
const { McpControl, ToolList } = await import('../src/screens/ai/McpControl');
const { knowledgeAsk, knowledgeAvailable } = await import('../src/screens/ai/note-context');

const setConfig = (c: object) => {
  store.state = { config: c as AiClientConfig, webSearch: false, mcpOverride: {}, toolsOverride: {} };
};
const knowledge = (on: boolean) => ({ on, toggle: () => {}, title: 'x', desc: 'durchsucht die Vaults automatisch und zitiert' });
const rows = (html: string) => [...html.matchAll(/data-tool="(\w+)"/g)].map((m) => m[1]);

describe('the switch in the tools menu', () => {
  beforeEach(() => {
    setLanguage('de');
    setConfig({ tools: { vault: true, code: false }, webSearch: false, mcp: { servers: [] } });
  });

  it('stands directly below "Notizen der Vaults", with its name and description', () => {
    setConfig({ tools: { vault: true, code: true }, skills: { enabled: true }, webSearch: true, mcp: { servers: [] } });
    const html = renderToStaticMarkup(createElement(ToolList, { knowledge: knowledge(true) }));
    expect(rows(html)).toEqual(['web', 'code', 'vault', 'knowledge', 'skills']);
    expect(html).toContain('Vor jeder Antwort suchen');
    expect(html).toContain('durchsucht die Vaults automatisch und zitiert');
    expect(html).toMatch(/aria-label="Vor jeder Antwort suchen"[^>]*checked/);
  });

  it('shows its state', () => {
    const html = renderToStaticMarkup(createElement(ToolList, { knowledge: knowledge(false) }));
    expect(html).not.toMatch(/aria-label="Vor jeder Antwort suchen"[^>]*checked/);
  });

  it('is not offered where the caller has none (live mode: no vault search there)', () => {
    expect(rows(renderToStaticMarkup(createElement(ToolList, {})))).toEqual(['vault']);
  });

  it('counts on the chip like the other tools', () => {
    store.state.toolsOverride = { vault: false };
    const on = renderToStaticMarkup(createElement(McpControl, { knowledge: knowledge(true) }));
    expect(on).toContain('aria-label="Werkzeuge: Vor jeder Antwort suchen"');
    expect(on).toContain('data-tool="knowledge"');
    expect(on).toMatch(/ai-tools-count[^>]*>1</);
    const off = renderToStaticMarkup(createElement(McpControl, { knowledge: knowledge(false) }));
    expect(off).not.toContain('data-tool="knowledge"');
    expect(off).not.toContain('ai-tools-count');
  });

  it('keeps the menu reachable whenever the switch exists, also with no other tool', () => {
    setConfig({ tools: {}, webSearch: false, mcp: { servers: [] } });
    expect(renderToStaticMarkup(createElement(McpControl, {}))).toBe('');
    expect(renderToStaticMarkup(createElement(McpControl, { knowledge: knowledge(false) }))).toContain('ai-tools-chip');
  });
});

describe('what the input does with it', () => {
  it('offered with the vault tools on and no image model', () => {
    const on = { tools: { vault: true } } as AiClientConfig;
    expect(knowledgeAvailable(on, { kind: 'chat' } as never)).toBe(true);
    expect(knowledgeAvailable(on, null)).toBe(true);
    expect(knowledgeAvailable(on, { kind: 'image' } as never)).toBe(false);
    expect(knowledgeAvailable({ tools: { vault: false } } as AiClientConfig, { kind: 'chat' } as never)).toBe(false);
    expect(knowledgeAvailable(null, null)).toBe(false);
  });
  it('the question says the state, also when off; the panel limits it to its vault', () => {
    expect(knowledgeAsk(true, true)).toEqual({ vaultKnowledge: true });
    expect(knowledgeAsk(true, false)).toEqual({ vaultKnowledge: false });
    expect(knowledgeAsk(true, true, 'v1')).toEqual({ vaultKnowledge: true, vaultScope: 'v1' });
    expect(knowledgeAsk(true, false, 'v1')).toEqual({ vaultKnowledge: false });
    expect(knowledgeAsk(false, true, 'v1')).toEqual({});
  });
  it('the panel names the open vault', () => {
    const composer = fs.readFileSync(path.resolve(__dirname, '../src/screens/ai/Composer.tsx'), 'utf8');
    expect(composer).toContain("desc: vault ? t('durchsucht den offenen Vault automatisch und zitiert') : t('durchsucht die Vaults automatisch und zitiert')");
  });
});

describe('the input', () => {
  const src = (f: string) => fs.readFileSync(path.resolve(__dirname, f), 'utf8');
  it('has no button of its own any more, the question still says the state', () => {
    const composer = src('../src/screens/ai/Composer.tsx');
    expect(composer).not.toContain('ai-knowledge-chip');
    expect(composer).toMatch(/<McpControl\s+knowledge=\{knowledgeShown \?/);
    expect(composer).toContain('const knowledgeShown = knowledgeAvailable(config, model);');
    expect(composer).toContain('...knowledgeAsk(knowledgeShown, knowledgeOn, vault?.id),');
    expect(src('../src/styles.css')).not.toContain('ai-knowledge-chip');
  });
});
