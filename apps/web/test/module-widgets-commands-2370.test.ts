import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { setLanguage, WIDGET_CONFIG_DEFAULTS, type ModuleInfo } from '@vault/shared';
import { FrameHost, safeModulePath, type FrameHostContext } from '../src/modules/frame-host';
import { executeModuleCommand, moduleCommands } from '../src/modules/registry';
import {
  addableWidgetTypes,
  clampModuleWidgetHeight,
  findModuleWidget,
  moduleWidgetLabel,
  moduleWidgetOptions,
  newModuleWidget,
  newWidget,
  WIDGET_LABELS,
} from '../src/screens/overview/widget-logic';
import { ModuleWidget } from '../src/screens/overview/Widgets';
import { getCommands } from '../src/workspace/commands';
import type { WorkspaceStore } from '../src/workspace/store';

const sampleModules: ModuleInfo[] = [
  { id: 'home', version: '1.0.0', name: 'Start', icon: 'home', builtin: true, order: 0 },
  {
    id: 'dashboard',
    version: '1.0.0',
    name: 'Dashboard',
    i18n: { en: { name: 'Dashboard' } },
    icon: 'layout-dashboard',
    builtin: false,
    order: 30,
    entry: 'module-files/dashboard/0123456789abcdef0123456789abcdef/index.html',
    widgets: [
      {
        id: 'overview',
        title: 'Übersicht',
        i18n: { en: { title: 'Overview' } },
        entry: 'module-files/dashboard/0123456789abcdef0123456789abcdef/widget.html',
        defaultHeight: 220,
        minHeight: 140,
        maxHeight: 420,
      },
    ],
    commands: [
      {
        id: 'open',
        title: 'Dashboard öffnen',
        i18n: { en: { title: 'Open dashboard' } },
        action: { type: 'route', path: '' },
        scope: 'global',
      },
    ],
  },
  {
    id: 'note-helper',
    version: '1.0.0',
    name: 'Notiz-Helfer',
    i18n: { en: { name: 'Note helper' } },
    icon: 'sparkles',
    builtin: false,
    order: 40,
    entry: 'module-files/note-helper/fedcba9876543210fedcba9876543210/index.html',
    hasBackend: true,
    widgets: [
      {
        id: 'quick-note',
        title: 'Schnellnotiz',
        i18n: { en: { title: 'Quick note' } },
        entry: 'module-files/note-helper/fedcba9876543210fedcba9876543210/widget.html',
        defaultHeight: 200,
        minHeight: 140,
        maxHeight: 360,
      },
    ],
    commands: [
      {
        id: 'open',
        title: 'Öffnen',
        i18n: { en: { title: 'Open' } },
        action: { type: 'route', path: 'sub/page' },
        scope: 'global',
      },
      {
        id: 'prompt',
        title: 'Tagesimpuls',
        i18n: { en: { title: 'Daily prompt' } },
        action: { type: 'backend', method: 'prompt' },
        scope: 'vault',
      },
    ],
  },
];

beforeEach(() => setLanguage('de'));
afterEach(() => setLanguage('de'));

describe('module start widgets (2.37)', () => {
  it('defines WIDGET_LABELS.module, defaults, and addableWidgetTypes', () => {
    expect(WIDGET_LABELS.module).toBe('Modul-Widget');
    expect(WIDGET_CONFIG_DEFAULTS.module).toEqual({ moduleId: '', widgetId: '' });
    const created = newWidget('module', []);
    expect(created.type).toBe('module');
    expect(created.config).toEqual({ moduleId: '', widgetId: '' });
    expect(addableWidgetTypes(true)).toContain('module');
    expect(addableWidgetTypes(false)).toContain('module');
  });

  it('lists visible module widgets localized and creates clamped widgets', () => {
    const optsDe = moduleWidgetOptions(sampleModules, 'de');
    expect(optsDe.map((o) => o.label)).toEqual(['Dashboard: Übersicht', 'Notiz-Helfer: Schnellnotiz']);

    const optsEn = moduleWidgetOptions(sampleModules, 'en');
    expect(optsEn.map((o) => o.label)).toEqual(['Dashboard: Overview', 'Note helper: Quick note']);

    const widget = newModuleWidget(optsDe[0], []);
    expect(widget.config).toEqual({ moduleId: 'dashboard', widgetId: 'overview', height: 220 });
    expect(moduleWidgetLabel(widget, sampleModules, 'de')).toBe('Dashboard: Übersicht');
    expect(moduleWidgetLabel(widget, sampleModules, 'en')).toBe('Dashboard: Overview');
    expect(moduleWidgetLabel(widget, [], 'de')).toBe('Modul-Widget');

    expect(clampModuleWidgetHeight(undefined, optsDe[0].widget)).toBe(220);
    expect(clampModuleWidgetHeight(80, optsDe[0].widget)).toBe(140);
    expect(clampModuleWidgetHeight(900, optsDe[0].widget)).toBe(420);
    expect(clampModuleWidgetHeight(300, optsDe[0].widget)).toBe(300);

    expect(findModuleWidget(sampleModules, 'dashboard', 'overview')?.widget.entry).toContain('widget.html');
    expect(findModuleWidget(sampleModules, 'home', 'overview')).toBeNull();
    expect(findModuleWidget(sampleModules, 'missing', 'overview')).toBeNull();
  });

  it('renders ModuleWidget sandboxed iframe or fallback notice when disabled/unavailable', async () => {
    const { useApp } = await import('../src/lib/store');
    const { api } = await import('../src/lib/connection');
    const store = await import('../src/modules/store');
    const beforeApi = api.modules;
    const beforeUser = useApp.getState().user;
    let current = sampleModules;
    (api as { modules: unknown }).modules = async () => ({ apiVersion: 1, modules: current });
    try {
      useApp.setState({ user: { id: 'u-widget-237', name: 'u', isAdmin: false } as never });
      await store.refreshModules();

      const okHtml = renderToStaticMarkup(createElement(ModuleWidget, { cfg: { moduleId: 'dashboard', widgetId: 'overview', height: 999 } }));
      expect(okHtml).toContain('<iframe');
      expect(okHtml).toContain('sandbox="allow-scripts"');
      expect(okHtml).toContain('module-files/dashboard/0123456789abcdef0123456789abcdef/widget.html');
      expect(okHtml).toContain('height:420px');

      // Module disabled / uninstalled -> fallback placeholder
      current = [sampleModules[0]];
      await store.refreshModules();
      const missingHtml = renderToStaticMarkup(createElement(ModuleWidget, { cfg: { moduleId: 'dashboard', widgetId: 'overview', height: 220 } }));
      expect(missingHtml).toContain('Modul nicht mehr verfügbar');
      expect(missingHtml).not.toContain('<iframe');
    } finally {
      (api as { modules: unknown }).modules = beforeApi;
      useApp.setState({ user: beforeUser });
    }
  });
});

describe('module commands (2.37)', () => {
  it('prefixes commands with <Module>: <Command>, localizes, and filters by scope', () => {
    const allDe = moduleCommands(sampleModules, { scope: 'all', lang: 'de' });
    expect(allDe.map((c) => c.name)).toEqual(['Dashboard: Dashboard öffnen', 'Notiz-Helfer: Öffnen', 'Notiz-Helfer: Tagesimpuls']);
    expect(moduleCommands(sampleModules, { scope: 'global', lang: 'en' }).map((c) => c.name)).toEqual(['Dashboard: Open dashboard', 'Note helper: Open']);
    expect(moduleCommands(sampleModules, { scope: 'vault', lang: 'en' }).map((c) => c.name)).toEqual(['Note helper: Daily prompt']);
  });

  it('sanitizes route paths with safeModulePath and forwards backend calls', async () => {
    const { api } = await import('../src/lib/connection');
    const { useApp } = await import('../src/lib/store');
    const beforeHost = api.moduleHost;
    const hadLocation = 'location' in globalThis;
    const beforeLocation = (globalThis as { location?: unknown }).location;
    const stubLoc = { hash: '#/' };
    Object.defineProperty(globalThis, 'location', { value: stubLoc, configurable: true, writable: true });
    const calls: { id: string; method: string; args: unknown }[] = [];
    (api as { moduleHost: unknown }).moduleHost = async (id: string, method: string, args: unknown) => {
      calls.push({ id, method, args });
      return { message: 'Impuls bereit' };
    };
    try {
      expect(safeModulePath('../secret')).toBe('');
      expect(safeModulePath('/sub/page/')).toBe('sub/page');

      await executeModuleCommand('note-helper', 'Notiz-Helfer: Öffnen', { type: 'route', path: 'sub/page' });
      expect(stubLoc.hash).toBe('#/m/note-helper/sub/page');

      await executeModuleCommand('note-helper', 'Notiz-Helfer: Öffnen', { type: 'route', path: '../evil' });
      expect(stubLoc.hash).toBe('#/m/note-helper');

      useApp.setState({ toasts: [] });
      await executeModuleCommand('note-helper', 'Notiz-Helfer: Tagesimpuls', { type: 'backend', method: 'prompt' });
      expect(calls).toEqual([{ id: 'note-helper', method: 'backend.call', args: { method: 'prompt' } }]);
      expect(useApp.getState().toasts.some((x) => x.message === 'Impuls bereit' && x.kind === 'success')).toBe(true);
    } finally {
      (api as { moduleHost: unknown }).moduleHost = beforeHost;
      if (hadLocation) Object.defineProperty(globalThis, 'location', { value: beforeLocation, configurable: true, writable: true });
      else delete (globalThis as { location?: unknown }).location;
      useApp.setState({ toasts: [] });
    }
  });

  it('includes visible module commands in getCommands(store)', async () => {
    const { useApp } = await import('../src/lib/store');
    const { api } = await import('../src/lib/connection');
    const modStore = await import('../src/modules/store');
    const beforeApi = api.modules;
    const beforeUser = useApp.getState().user;
    (api as { modules: unknown }).modules = async () => ({ apiVersion: 1, modules: sampleModules });
    try {
      useApp.setState({ user: { id: 'u-cmd-237', name: 'u', isAdmin: false } as never });
      await modStore.refreshModules();
      const wsStore = {
        getState: () => ({
          activePath: () => null,
          perms: { write: false, share: false, settings: false },
          vault: { id: 'v1' },
          lockOf: () => ({ applying: [], write: false, read: false, next: null }),
          closedTabs: [],
          tabs: [],
          active: 0,
          files: [],
          canGo: () => false,
          isReadMode: () => false,
        }),
      } as unknown as WorkspaceStore;
      const names = getCommands(wsStore).map((c) => c.name);
      expect(names).toContain('Dashboard: Dashboard öffnen');
      expect(names).toContain('Notiz-Helfer: Öffnen');
      expect(names).toContain('Notiz-Helfer: Tagesimpuls');
    } finally {
      (api as { modules: unknown }).modules = beforeApi;
      useApp.setState({ user: beforeUser });
    }
  });
});

describe('FrameHost 2.37 RPC forwarding', () => {
  it('forwards notes.create, notes.write, notes.append, notes.delete, and backend.call', async () => {
    const calls: { method: string; args: unknown }[] = [];
    const ctx: FrameHostContext = {
      call: async (method, args) => {
        calls.push({ method, args });
        return { ok: true, method };
      },
      navigate: () => undefined,
    };
    const host = new FrameHost(ctx);
    expect(await host.handle({ id: 1, method: 'notes.create', args: { vaultId: 'v1', path: 'a.md', text: '# Hi' } })).toMatchObject({ ok: true });
    expect(await host.handle({ id: 2, method: 'notes.write', args: { vaultId: 'v1', path: 'a.md', text: '# Updated' } })).toMatchObject({ ok: true });
    expect(await host.handle({ id: 3, method: 'notes.append', args: { vaultId: 'v1', path: 'a.md', text: '\nmore' } })).toMatchObject({ ok: true });
    expect(await host.handle({ id: 4, method: 'notes.delete', args: { vaultId: 'v1', path: 'a.md' } })).toMatchObject({ ok: true });
    expect(await host.handle({ id: 5, method: 'backend.call', args: { method: 'prompt', payload: { x: 1 } } })).toMatchObject({ ok: true });
    expect(calls).toEqual([
      { method: 'notes.create', args: { vaultId: 'v1', path: 'a.md', text: '# Hi' } },
      { method: 'notes.write', args: { vaultId: 'v1', path: 'a.md', text: '# Updated' } },
      { method: 'notes.append', args: { vaultId: 'v1', path: 'a.md', text: '\nmore' } },
      { method: 'notes.delete', args: { vaultId: 'v1', path: 'a.md' } },
      { method: 'backend.call', args: { method: 'prompt', payload: { x: 1 } } },
    ]);
  });
});
