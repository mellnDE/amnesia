import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveUserSettings } from '@vault/shared';

const anything: any = new Proxy(() => anything, { get: (_t, k) => (k === Symbol.toPrimitive ? () => '' : anything), set: () => true, apply: () => anything });
vi.stubGlobal('document', anything);

const saveUserSettingsMock = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/connection', async (real) => ({
  ...(await real<object>()),
  api: {
    saveUserSettings: saveUserSettingsMock,
    updateUserSettings: vi.fn(),
  },
}));

const { flushSettings, updateSettings, useSettings } = await import('../src/lib/settings');
const { patchSpaceWidgets, saveSpaceWidgets } = await import('../src/screens/overview/space-save');

describe('Round 7 Block A guards (R7-S01, R7-S02)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    saveUserSettingsMock.mockReset();
    useSettings.setState({ settings: resolveUserSettings({}), loaded: true, ownCache: true, ownTheme: { appTheme: true } });
  });

  it('saveSpaceWidgets and patchSpaceWidgets never fall back to default space when a custom space was deleted (R7-S01)', () => {
    const initial = resolveUserSettings({
      home: {
        spaces: [
          { id: 'default', name: 'Start', icon: 'layout-grid', accent: '', theme: 'inherit', layout: {}, rotation: { all: false, interval: 12 }, widgets: [{ id: 'w-def', type: 'greeting', enabled: true, size: 'medium', config: {} }] },
          { id: 'custom-1', name: 'Work', icon: 'briefcase', accent: '', theme: 'inherit', layout: {}, rotation: { all: false, interval: 12 }, widgets: [] },
        ],
      },
    });
    useSettings.setState({ settings: initial });

    // Remove custom-1 while a delayed widget callback still holds 'custom-1'.
    const withoutCustom = resolveUserSettings({
      home: { spaces: initial.home.spaces.filter((s) => s.id !== 'custom-1') as any },
    });
    useSettings.setState({ settings: withoutCustom });

    saveSpaceWidgets('custom-1', [{ id: 'w-stale', type: 'clock', enabled: true, size: 'small', config: {} } as any]);
    patchSpaceWidgets('custom-1', (ws) => [...ws, { id: 'w-stale-2', type: 'clock', enabled: true, size: 'small', config: {} } as any]);

    const after = useSettings.getState().settings.home;
    expect(after.spaces).toHaveLength(1);
    expect(after.spaces[0].widgets.map((w) => w.id)).toEqual(['w-def']);
    expect(after.widgets.map((w) => w.id)).toEqual(['w-def']);
    vi.useRealTimers();
  });

  it('flushSettings ignores stale earlier server responses when a newer edit or save happened in-flight (R7-S02)', async () => {
    let resolveFirst!: (val: unknown) => void;
    let resolveSecond!: (val: unknown) => void;
    saveUserSettingsMock
      .mockImplementationOnce(() => new Promise((r) => { resolveFirst = r; }))
      .mockImplementationOnce(() => new Promise((r) => { resolveSecond = r; }));

    updateSettings({ appearance: { cornerRadius: 4 } });
    const firstFlush = flushSettings();

    // Concurrent edit & second flush while first request is still in-flight.
    updateSettings({ appearance: { cornerRadius: 16 } });
    const secondFlush = flushSettings();

    // Second request resolves first with cornerRadius: 16.
    resolveSecond({ settings: resolveUserSettings({ appearance: { cornerRadius: 16 } }), ownTheme: { appTheme: true } });
    await secondFlush;
    expect(useSettings.getState().settings.appearance.cornerRadius).toBe(16);

    // Now the stale first request resolves with cornerRadius: 4 — it MUST NOT clobber 16.
    resolveFirst({ settings: resolveUserSettings({ appearance: { cornerRadius: 4 } }), ownTheme: { appTheme: true } });
    await firstFlush;
    expect(useSettings.getState().settings.appearance.cornerRadius).toBe(16);
    vi.useRealTimers();
  });
});
