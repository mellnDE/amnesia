import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolveUserSettings, userSettingsPatchSchema } from '@vault/shared';
import { arrangeModules, moveModule } from '../src/modules/registry';
import { ADMIN_SLOTS, SETTINGS_SLOTS } from '../src/modules/slots';
import { parseRoute, routeHref } from '../src/lib/router';
import { navTargetKey, parseNavTargetKey } from '../src/screens/SettingsDialog';

/** 2.36 Paket A: the register finished – start target, slots, the user's own pill. */

describe('A2: start target from the register', () => {
  it('modules are module:<id>; the old kinds ai/learn read as their module and stay valid', () => {
    expect(navTargetKey({ kind: 'module', id: 'notes-plus' })).toBe('module:notes-plus');
    expect(navTargetKey({ kind: 'ai' })).toBe('module:ai');
    expect(navTargetKey({ kind: 'learn' })).toBe('module:learn');
    expect(parseNavTargetKey('module:learn')).toEqual({ kind: 'module', id: 'learn' });
    expect(parseNavTargetKey('module:home')).toEqual({ kind: 'home' });
    expect(parseNavTargetKey('space:abc')).toEqual({ kind: 'space', spaceId: 'abc' });
    expect(parseNavTargetKey('lastVault')).toEqual({ kind: 'lastVault' });
    expect(parseNavTargetKey('ai')).toEqual({ kind: 'home' });
    // Stored by an older client: still read.
    expect(resolveUserSettings({ navigation: { startTarget: { kind: 'ai' } } }).navigation.startTarget).toEqual({ kind: 'ai' });
  });

  it('resolveNavTarget has no own ai/learn branches any more', () => {
    const src = readFileSync(new URL('../src/lib/navigation.ts', import.meta.url), 'utf8');
    expect(src).not.toContain('aiAvailable()');
    expect(src).toContain("case 'module': {");
  });
});

describe('A3: admin tabs and settings pages from slots', () => {
  it('Ask AI fills its slots; the address #/admin/ki/<page> stays', () => {
    expect(ADMIN_SLOTS.map((s) => [s.moduleId, s.tab, s.after])).toEqual([['ai', 'ki', 'server']]);
    expect(SETTINGS_SLOTS.map((s) => [s.moduleId, s.after])).toEqual([['ai', 'spotlight']]);
    expect(parseRoute('#/admin/ki/modelle')).toEqual({ name: 'admin', tab: 'ki', page: 'modelle' });
    expect(parseRoute('#/admin/protokoll/aufgaben')).toEqual({ name: 'admin', tab: 'protokoll', page: 'aufgaben' });
    expect(parseRoute('#/admin/module')).toEqual({ name: 'admin', tab: 'module' });
    expect(parseRoute('#/admin/Bad Tab')).toEqual({ name: 'admin' });
    expect(routeHref({ name: 'admin', tab: 'ki', page: 'modelle' })).toBe('#/admin/ki/modelle');
  });

  it('the screens hold no hard-wired Ask AI entries any more', () => {
    const admin = readFileSync(new URL('../src/screens/AdminScreen.tsx', import.meta.url), 'utf8');
    const dialog = readFileSync(new URL('../src/screens/SettingsDialog.tsx', import.meta.url), 'utf8');
    expect(admin).not.toContain('AiTab');
    expect(admin).toContain('ADMIN_SLOTS');
    expect(dialog).not.toContain('AI_PAGES');
    expect(dialog).not.toContain("id: 'ai', get label");
    expect(dialog).toContain('SETTINGS_SLOTS');
  });
});

describe('A4: order and hiding per user', () => {
  const ids = ['home', 'ai', 'learn', 'notes-plus'];
  const arrange = (order: string[], hidden: string[]) => arrangeModules(ids, (x) => x, order, hidden);

  it('own order first, the rest in manifest order; hidden ones gone, never Start', () => {
    expect(arrange([], [])).toEqual(ids);
    expect(arrange(['learn', 'home'], [])).toEqual(['learn', 'home', 'ai', 'notes-plus']);
    expect(arrange(['gone', 'notes-plus'], ['ai'])).toEqual(['notes-plus', 'home', 'learn']);
    expect(arrange([], ['home', 'learn'])).toEqual(['home', 'ai', 'notes-plus']);
  });

  it('settings: defaults empty, patch validated (ids only)', () => {
    const nav = resolveUserSettings({}).navigation;
    expect(nav.modulesHidden).toEqual([]);
    expect(nav.modulesOrder).toEqual([]);
    expect(userSettingsPatchSchema.safeParse({ navigation: { modulesHidden: ['ai'], modulesOrder: ['learn', 'home'] } }).success).toBe(true);
    expect(userSettingsPatchSchema.safeParse({ navigation: { modulesHidden: ['../x'] } }).success).toBe(false);
    // A broken stored value does not break the rest.
    expect(resolveUserSettings({ navigation: { modulesHidden: 'x', homeMatchesStart: true } }).navigation).toMatchObject({ modulesHidden: [], homeMatchesStart: true });
  });

  it('the module the user is on stays in the pill even when hidden (Sonnet A-05)', () => {
    expect(arrangeModules(ids, (x) => x, [], ['ai'], 'ai')).toEqual(ids);
    expect(arrangeModules(ids, (x) => x, [], ['ai'], 'learn')).toEqual(['home', 'learn', 'notes-plus']);
  });

  it('moving keeps the place of modules not visible right now (Sonnet A-04)', () => {
    // Lernen (no course now) was second; moving Ask AI up among the visible ones leaves it there.
    expect(moveModule(['home', 'learn', 'ai'], ['home', 'ai'], 'ai', -1)).toEqual(['ai', 'learn', 'home']);
    expect(moveModule([], ['home', 'ai', 'learn'], 'learn', -1)).toEqual(['home', 'learn', 'ai']);
    expect(moveModule(['home'], ['home', 'ai'], 'home', -1)).toEqual(['home', 'ai']);
  });
});

describe('A1: the module list cache (Sonnet A-02, A-08)', () => {
  it('a mounting pill asks again only when the answer is old; an equal answer keeps the list; sign-out clears it', async () => {
    const { useApp } = await import('../src/lib/store');
    const { api } = await import('../src/lib/connection');
    const store = await import('../src/modules/store');
    const before = api.modules;
    let calls = 0;
    (api as { modules: unknown }).modules = async () => {
      calls++;
      return { apiVersion: 1, modules: [{ id: 'home', version: '1.0.0', name: 'Start', icon: 'home', builtin: true, order: 0 }] };
    };
    try {
      useApp.setState({ user: { id: 'u-cache', name: 'c', isAdmin: false } as never });
      const first = await store.refreshModules();
      await store.refreshModules({ ifOlder: true });
      expect(calls).toBe(1);
      const again = await store.refreshModules();
      expect(calls).toBe(2);
      expect(again).toBe(first);
      expect(sessionStorage.getItem('vault.modules.u-cache')).toContain('home');
      useApp.setState({ user: null });
      store.knownModules();
      expect(sessionStorage.getItem('vault.modules.u-cache')).toBe(null);
    } finally {
      (api as { modules: unknown }).modules = before;
      useApp.setState({ user: null });
    }
  });
});
