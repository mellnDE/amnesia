import { describe, expect, it } from 'vitest';
import { BUILTIN_MODULE_IDS, navTargetSchema } from '@vault/shared';
import { MODULES, moduleById, moduleForRoute, pillEntries, PILL_MOBILE_MAX } from '../src/modules/registry';
import { parseRoute, routeHref } from '../src/lib/router';

/** 2.35 M1: the web module register drives the area pill, the screen switch and `#/m/<id>`. */
describe('module register', () => {
  it('holds the built-in modules in pill order, matching the shared manifests', () => {
    expect(MODULES.map((m) => m.manifest.id)).toEqual(['home', 'ai', 'learn']);
    expect(MODULES.map((m) => m.manifest.id).sort()).toEqual([...BUILTIN_MODULE_IDS].sort());
    for (const m of MODULES) expect(m.label()).toBeTruthy();
  });

  it('finds the active module for every route of an area; vaults and the admin belong to none', () => {
    expect(moduleForRoute({ name: 'home', spaceId: 'x' })?.manifest.id).toBe('home');
    expect(moduleForRoute({ name: 'ai', chatId: 'c1' })?.manifest.id).toBe('ai');
    for (const r of [{ name: 'learn' }, { name: 'courses' }, { name: 'practice' }, { name: 'course', vaultId: 'v', path: null }] as const) expect(moduleForRoute(r)?.manifest.id).toBe('learn');
    expect(moduleForRoute({ name: 'vault', vaultId: 'v', path: null })).toBeNull();
    expect(moduleForRoute({ name: 'admin' })).toBeNull();
    expect(moduleForRoute({ name: 'module', id: 'ai', path: null })?.manifest.id).toBe('ai');
    expect(moduleById('nope')).toBeUndefined();
  });

  it('#/m/<id>[/<path>] round-trips; odd ids stay the start page', () => {
    expect(parseRoute('#/m/ai')).toEqual({ name: 'module', id: 'ai', path: null });
    expect(parseRoute('#/m/notes-plus/list/3')).toEqual({ name: 'module', id: 'notes-plus', path: 'list/3' });
    expect(routeHref({ name: 'module', id: 'notes-plus', path: 'list/3' })).toBe('#/m/notes-plus/list/3');
    expect(parseRoute('#/m/Bad_Id')).toEqual({ name: 'home' });
  });

  it('phones: the pill keeps three entries and puts the rest into "Mehr" once there are more than four', () => {
    expect(pillEntries([1, 2, 3])).toEqual({ pill: [1, 2, 3], more: [] });
    expect(pillEntries([1, 2, 3, 4])).toEqual({ pill: [1, 2, 3, 4], more: [] });
    expect(pillEntries([1, 2, 3, 4, 5, 6])).toEqual({ pill: [1, 2, 3], more: [4, 5, 6] });
    expect(PILL_MOBILE_MAX).toBe(3);
  });

  it('right after a reload (nothing known yet) a module asks the server instead of refusing (Sonnet M1-01, 2.36 A1)', async () => {
    const { useApp } = await import('../src/lib/store');
    const { api } = await import('../src/lib/connection');
    const store = await import('../src/modules/store');
    const before = api.modules;
    let calls = 0;
    let answer = ['home', 'learn'];
    (api as { modules: unknown }).modules = async () => {
      calls++;
      return { apiVersion: 1, modules: answer.map((id) => ({ id, version: '1.0.0', name: id, icon: 'x', builtin: true, order: 0 })) };
    };
    try {
      useApp.setState({ user: { id: 'u-a1', name: 'a', isAdmin: false } as never });
      expect(store.moduleKnown('learn')).toBe(null);
      expect(await moduleById('learn')!.available(null)).toBe(true);
      expect(store.moduleKnown('learn')).toBe(true);
      expect(await moduleById('ai')!.available(null)).toBe(false);
      expect(calls).toBe(1);
      // A refresh replaces the list; a second user starts empty again.
      answer = ['home'];
      await store.refreshModules();
      expect(await moduleById('learn')!.available(null)).toBe(false);
      useApp.setState({ user: { id: 'u-a2', name: 'b', isAdmin: false } as never });
      expect(store.moduleKnown('learn')).toBe(null);
    } finally {
      (api as { modules: unknown }).modules = before;
      useApp.setState({ user: null });
    }
  });

  it('a start/home target may name a module', () => {
    expect(navTargetSchema.safeParse({ kind: 'module', id: 'learn' }).success).toBe(true);
    expect(navTargetSchema.safeParse({ kind: 'module', id: '../x' }).success).toBe(false);
  });
});
