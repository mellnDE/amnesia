import { describe, expect, it } from 'vitest';
import {
  buildProfileExport,
  mergeUserSettings,
  mergeVaultSettings,
  parseProfileJson,
  prepareProfileImport,
  resolveUserSettings,
  safeParseJson,
  serverSettingsSchema,
  userSettingsPatchSchema,
} from '../src/index.js';

describe('Settings & Profile Transfer Security', () => {
  it('blocks Prototype Pollution via __proto__, constructor and prototype in mergeUserSettings & hotkeysSchema', () => {
    const payload = JSON.parse('{"__proto__":{"polluted":true},"hotkeys":{"__proto__":"Mod+K","home.search":"Mod+F"}}');
    const parsed = userSettingsPatchSchema.safeParse(payload);
    expect(parsed.success).toBe(false);

    const merged = mergeUserSettings({}, payload as any);
    expect(({} as any).polluted).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(merged, '__proto__')).toBe(false);

    const vMerged = mergeVaultSettings({}, JSON.parse('{"__proto__":{"p2":1}}'));
    expect(({} as any).p2).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(vMerged, '__proto__')).toBe(false);
  });

  it('rejects oversized or deeply nested JSON in safeParseJson', () => {
    expect(() => safeParseJson('{"a":"' + 'x'.repeat(300 * 1024) + '"}', 256 * 1024)).toThrow(/zu groß/i);
    const deep = '{"a":'.repeat(15) + '1' + '}'.repeat(15);
    expect(() => safeParseJson(deep, 256 * 1024, 10)).toThrow(/tief/i);
  });

  it('scrubs secrets, PII and custom widgets from profile export by default', () => {
    const settings = resolveUserSettings({
      ai: { systemPrompt: 'SECRET PROMPT', defaultModel: 'gpt-secret' },
      editor: { ghostCloudConsent: 'cloud-key-123' },
      home: {
        spaces: [
          {
            id: 'default',
            name: 'Startseite',
            icon: 'home',
            accent: '',
            theme: 'inherit',
            layout: {},
            rotation: { all: false, interval: 12 },
            widgets: [
              { id: 'g1', type: 'greeting', enabled: true, size: 'large', config: { birthday: '05-12', place: 'Berlin', lat: 52.5, lon: 13.4 } },
              { id: 'c1', type: 'custom', enabled: true, size: 'medium', config: { html: '<p>hi</p>', css: '', js: 'fetch("https://evil.example")' } },
            ],
          },
        ],
      },
    });

    const exported = buildProfileExport(settings);
    const serialized = JSON.stringify(exported);
    expect(serialized).not.toContain('SECRET PROMPT');
    expect(serialized).not.toContain('cloud-key-123');
    expect(serialized).not.toContain('gpt-secret');
    expect(serialized).not.toContain('05-12');
    expect(serialized).not.toContain('Berlin');
    expect(serialized).not.toContain('evil.example');
    expect(exported.modules.spaces?.home.spaces?.[0].widgets.some((w: any) => w.type === 'custom')).toBe(false);
  });

  it('strips custom code widgets, sanitizes CSS skins and filters foreign IDOR IDs on import', () => {
    const current = resolveUserSettings({});
    const rawProfile = {
      format: 'vault-profile',
      version: 1,
      exportedAt: '2026-11-28T12:00:00Z',
      modules: {
        design: {
          appearance: { appTheme: 'nature', cornerRadius: 12 },
          css: {
            skins: [{ id: 's1', name: 'Bad', enabled: true, css: '@import "https://evil.example"; body { background: url("https://evil.example/x"); }' }],
          },
        },
        spaces: {
          home: {
            spaces: [
              {
                id: 'studium',
                name: 'Studium',
                icon: 'book-open',
                accent: '',
                theme: 'inherit',
                layout: {},
                rotation: { all: false, interval: 12 },
                widgets: [
                  { id: 'x1', type: 'custom', enabled: true, size: 'medium', config: { html: '<b>x</b>', css: '', js: 'alert(1)' } },
                  { id: 'v1', type: 'vaults', enabled: true, size: 'large', config: { scope: 'pinned', vaultIds: ['own-v1', 'foreign-v2'] } },
                  { id: 'n1', type: 'note', enabled: true, size: 'medium', config: { vaultId: 'foreign-v2', path: 'secret.md' } },
                ],
              },
            ],
          },
        },
      },
    };

    const parsed = parseProfileJson(rawProfile);
    const res = prepareProfileImport(current, parsed, {
      mode: 'merge',
      allowCssSkins: true,
      accessible: {
        vaultIds: new Set(['own-v1']),
        courseIds: new Set(),
        groupIds: new Set(),
        aiFolderIds: new Set(),
        aiAppIds: new Set(),
      },
    });

    expect(res.strippedCustomWidgets).toBe(1);
    expect(res.sanitizedSkins).toBe(1);
    expect(res.skippedRefs).toBe(2);
    expect(res.patch.css?.skins?.[0].css).not.toContain('evil.example');
    const studium = (res.patch.home?.spaces as any[])?.find((s) => s.id === 'studium');
    expect(studium.widgets.some((w: any) => w.type === 'custom')).toBe(false);
    const vaultsW = studium.widgets.find((w: any) => w.id === 'v1');
    expect(vaultsW.config.vaultIds).toEqual(['own-v1']);
    const noteW = studium.widgets.find((w: any) => w.id === 'n1');
    expect(noteW.config.vaultId).toBe('');
  });

  it('fails closed when the server passes no ID set for a widget reference (R5-R25 follow-up)', () => {
    const current = resolveUserSettings({});
    const parsed = parseProfileJson({
      format: 'vault-profile',
      version: 1,
      exportedAt: '2026-11-28T12:00:00Z',
      modules: {
        spaces: {
          home: {
            spaces: [
              {
                id: 'ki',
                name: 'KI',
                icon: 'sparkles',
                accent: '',
                theme: 'inherit',
                layout: {},
                rotation: { all: false, interval: 12 },
                widgets: [
                  { id: 'q', type: 'aiQuick', enabled: true, size: 'medium', config: { folderId: 'foreign-f' } },
                  { id: 'a', type: 'aiApp', enabled: true, size: 'medium', config: { appId: 'foreign-app' } },
                  { id: 'v', type: 'vaults', enabled: true, size: 'large', config: { scope: 'group', groupIds: ['foreign-g'], vaultIds: ['foreign-v'] } },
                ],
              },
            ],
          },
        },
      },
    });
    // accessible given (server side) but without the sets: nothing foreign may come along.
    const res = prepareProfileImport(current, parsed, { mode: 'merge', accessible: {} });
    const ki = (res.patch.home?.spaces as any[]).find((s) => s.id === 'ki');
    const cfg = (id: string) => ki.widgets.find((w: any) => w.id === id).config;
    expect(cfg('q').folderId).toBe('');
    expect(cfg('a').appId).toBe('');
    expect(cfg('v').groupIds).toEqual([]);
    expect(cfg('v').vaultIds).toEqual([]);
    expect(res.skippedRefs).toBe(4);
  });
});

describe('start page switches reach the default space (beta round 3)', () => {
  it('legacy home fields patched without spaces update the default space', () => {
    const base = resolveUserSettings({});
    const next = resolveUserSettings(mergeUserSettings(base, { home: { showVaultsHeader: false, hideWidgetsOnSearch: false, rotation: { all: true, interval: 30 } } }));
    expect(next.home.showVaultsHeader).toBe(false);
    expect(next.home.hideWidgetsOnSearch).toBe(false);
    expect(next.home.rotation).toEqual({ all: true, interval: 30 });
    const def = next.home.spaces.find((s) => s.id === 'default')!;
    expect(def.layout.showVaultsHeader).toBe(false);
  });
});

describe('Round 7 (2.34) nature split migration, legacy tolerances & aiFolderId preview', () => {
  it('migrates legacy "nature" by colour scheme: dark -> leaf, light/system/isolated PATCH -> honey', () => {
    expect(resolveUserSettings({ appearance: { theme: 'dark', appTheme: 'nature' } }).appearance.appTheme).toBe('leaf');
    expect(resolveUserSettings({ appearance: { theme: 'light', appTheme: 'nature' } }).appearance.appTheme).toBe('honey');
    expect(resolveUserSettings({ appearance: { theme: 'system', appTheme: 'nature' } }).appearance.appTheme).toBe('honey');
    expect(resolveUserSettings({ appearance: { appTheme: 'nature' } }).appearance.appTheme).toBe('honey');

    expect(userSettingsPatchSchema.parse({ appearance: { theme: 'dark', appTheme: 'nature' } }).appearance?.appTheme).toBe('leaf');
    expect(userSettingsPatchSchema.parse({ appearance: { theme: 'light', appTheme: 'nature' } }).appearance?.appTheme).toBe('honey');
    expect(userSettingsPatchSchema.parse({ appearance: { theme: 'system', appTheme: 'nature' } }).appearance?.appTheme).toBe('honey');
    expect(userSettingsPatchSchema.parse({ appearance: { appTheme: 'nature' } }).appearance?.appTheme).toBe('honey');

    const spaceResolved = resolveUserSettings({
      home: { spaces: [{ id: 's1', name: 'S1', icon: 'home', accent: '', theme: 'nature', layout: {}, rotation: { all: false, interval: 12 }, widgets: [] }] },
    });
    expect(spaceResolved.home.spaces.find((s) => s.id === 's1')?.theme).toBe('honey');
  });

  it('tolerates and strips legacy natureShape and defaultNatureShape in patches, server settings and profile imports', () => {
    const patch = userSettingsPatchSchema.parse({ appearance: { appTheme: 'honey' }, galaxy: { shape: 'ring', natureShape: 'tree' } });
    expect(patch.galaxy?.shape).toBe('ring');
    const resolved = resolveUserSettings({ galaxy: { shape: 'ring', natureShape: 'tree' } });
    expect(resolved.galaxy).toEqual({ shape: 'ring', lowPerf: 'server', showCourses: false });

    const adminPatch = serverSettingsSchema.parse({ defaultAppTheme: 'nature', defaultNatureShape: 'tree' });
    expect(adminPatch.defaultAppTheme).toBe('honey');

    const profile = parseProfileJson({
      format: 'vault-profile',
      version: 1,
      exportedAt: '2026-11-29T10:00:00Z',
      modules: {
        design: {
          appearance: { theme: 'dark', appTheme: 'nature', alwaysGalaxyAnimations: true },
          galaxy: { shape: 'barred', natureShape: 'tree' },
        },
      },
    });
    expect(profile.modules.design?.appearance?.appTheme).toBe('leaf');
    const imported = prepareProfileImport(resolveUserSettings({}), profile, { mode: 'merge' });
    expect(imported.patch.appearance).not.toHaveProperty('alwaysGalaxyAnimations');
    expect(imported.patch.galaxy).not.toHaveProperty('natureShape');
    expect(imported.patch.appearance?.appTheme).toBe('leaf');
  });

  it('keeps aiFolderId in client preview (no accessible) while server import checks accessible.aiFolderIds (R7-S04)', () => {
    const current = resolveUserSettings({});
    const profile = parseProfileJson({
      format: 'vault-profile',
      version: 1,
      exportedAt: '2026-11-29T10:00:00Z',
      modules: {
        spaces: {
          home: {
            spaces: [
              { id: 'work', name: 'Work', icon: 'briefcase', accent: '', theme: 'inherit', layout: {}, rotation: { all: false, interval: 12 }, aiFolderId: 'f-owned', widgets: [] },
              { id: 'other', name: 'Other', icon: 'star', accent: '', theme: 'inherit', layout: {}, rotation: { all: false, interval: 12 }, aiFolderId: 'f-foreign', widgets: [] },
            ],
          },
        },
      },
    });

    const preview = prepareProfileImport(current, profile, { mode: 'merge' });
    const previewSpaces = preview.patch.home?.spaces as any[];
    expect(previewSpaces.find((s) => s.id === 'work').aiFolderId).toBe('f-owned');
    expect(previewSpaces.find((s) => s.id === 'other').aiFolderId).toBe('f-foreign');
    expect(preview.skippedRefs).toBe(0);

    const server = prepareProfileImport(current, profile, {
      mode: 'merge',
      accessible: { vaultIds: new Set(), courseIds: new Set(), groupIds: new Set(), aiFolderIds: new Set(['f-owned']), aiAppIds: new Set() },
    });
    const serverSpaces = server.patch.home?.spaces as any[];
    expect(serverSpaces.find((s) => s.id === 'work').aiFolderId).toBe('f-owned');
    expect(serverSpaces.find((s) => s.id === 'other').aiFolderId).toBe('');
    expect(server.skippedRefs).toBe(1);
  });
});
