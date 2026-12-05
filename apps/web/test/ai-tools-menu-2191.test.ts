import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { setLanguage, USER_SETTINGS_DEFAULTS } from '@vault/shared';

// 2.19.1 B-16: the open menu and what its switch calls. `open` starts true here; Toggle hands out its props.
const store = vi.hoisted(() => ({ state: {} as Record<string, unknown>, setState: vi.fn() }));
const toggles = vi.hoisted(() => ({} as Record<string, { checked: boolean; onChange: (on: boolean) => void }>));
vi.mock('react', async (orig) => {
  const react = await orig<typeof import('react')>();
  return { ...react, useState: (v: unknown) => (v === false ? [true, () => {}] : react.useState(v)) };
});
vi.mock('../src/lib/connection', () => ({ api: {}, IS_NATIVE: false }));
vi.mock('../src/lib/store', () => ({ toast: vi.fn(), toastError: vi.fn() }));
vi.mock('../src/lib/settings', () => ({ useSettings: (sel: (s: unknown) => unknown) => sel({ settings: USER_SETTINGS_DEFAULTS }) }));
vi.mock('../src/components/settings-ui', () => ({
  Toggle: (p: { label: string; checked: boolean; onChange: (on: boolean) => void }) => {
    toggles[p.label] = p;
    return null;
  },
}));
vi.mock('../src/screens/ai/store', () => ({
  loadAi: vi.fn(),
  useAi: Object.assign((sel: (s: unknown) => unknown) => sel(store.state), { getState: () => store.state, setState: store.setState }),
}));
const { McpControl } = await import('../src/screens/ai/McpControl');

const NAME = 'Vor jeder Antwort suchen';
const render = (toggle = vi.fn(), on = true) => ({ toggle, html: renderToStaticMarkup(createElement(McpControl, { knowledge: { on, toggle, title: 'wo', desc: 'durchsucht den offenen Vault automatisch und zitiert' } })) });

beforeEach(() => {
  setLanguage('de');
  store.setState.mockReset();
  for (const k of Object.keys(toggles)) delete toggles[k];
  store.state = { config: { tools: { vault: true }, webSearch: false, mcp: { servers: [] } }, webSearch: false, mcpOverride: {}, toolsOverride: {} };
});

describe('the open menu', () => {
  it('holds the switch, with the description of the place', () => {
    const { html } = render();
    expect(html).toContain('data-tool="knowledge"');
    expect(html).toContain('durchsucht den offenen Vault automatisch und zitiert');
    expect(html).not.toContain('durchsucht die Vaults');
    expect(toggles[NAME]!.checked).toBe(true);
  });

  it('says that it is more than this question', () => {
    const { html } = render();
    expect(html).toContain('Werkzeuge für deine Fragen');
    expect(html).not.toContain('für diese Frage');
  });

  it('its switch calls the place\'s toggle, not the tool switches', () => {
    const { toggle } = render();
    toggles[NAME]!.onChange(false);
    expect(toggle).toHaveBeenCalledOnce();
    expect(store.setState).not.toHaveBeenCalled();
  });

  it('the vault tool still goes to the tool switches', () => {
    const { toggle } = render();
    toggles['Notizen der Vaults']!.onChange(false);
    expect(toggle).not.toHaveBeenCalled();
    expect(store.setState).toHaveBeenCalledWith({ toolsOverride: { vault: false } });
  });
});
