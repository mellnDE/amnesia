import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { aiAppCreateSchema, resolveWidget, setLanguage, sortAiApps, userSettingsPatchSchema, type AiAppDTO, type Widget } from '@vault/shared';
import { appIcon, filterApps, onHome, stateSaver } from '../src/screens/ai/apps/apps-logic';
import { addableWidgetTypes, withAiAppWidget } from '../src/screens/overview/widget-logic';
import { parseRoute, routeHref } from '../src/lib/router';

/** 2.20 extra 3: the gallery "Meine Apps" – search, order, saving the state, the start page widget, the route. */

const app = (p: Partial<AiAppDTO>): AiAppDTO => ({ id: 'a', title: 'App', kind: 'ui', source: '{}', state: null, origin: null, chatTitle: null, pinned: false, sort: null, categoryId: null, versions: null, createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-01T00:00:00Z', ...p });

beforeEach(() => setLanguage('de'));

describe('gallery', () => {
  it('sorts pinned first, then the newest, and searches title, chat and kind', () => {
    const list = [app({ id: '1', title: 'Zinsrechner', updatedAt: '2026-11-01T00:00:00Z' }), app({ id: '2', title: 'Vokabel-Trainer', kind: 'app', chatTitle: 'Spanisch', updatedAt: '2026-11-03T00:00:00Z' }), app({ id: '3', title: 'Pendel', pinned: true })];
    expect(sortAiApps(list).map((a) => a.id)).toEqual(['3', '2', '1']);
    expect(filterApps(list, 'spanisch').map((a) => a.id)).toEqual(['2']);
    expect(filterApps(list, 'ZINS').map((a) => a.id)).toEqual(['1']);
    expect(filterApps(list, 'mini').map((a) => a.id)).toEqual(['2']);
    expect(filterApps(list, '').map((a) => a.id)).toEqual(['3', '2', '1']);
  });

  it('reads the icon of a view without parsing it', () => {
    expect(appIcon({ kind: 'ui', source: '{"title":"X","icon": "calculator","body":[]}' })).toBe('calculator');
    expect(appIcon({ kind: 'app', source: '"icon":"calculator"' })).toBeNull();
  });

  it('checks the input of a new app', () => {
    expect(aiAppCreateSchema.safeParse({ title: ' X ', kind: 'ui', source: '{}' }).data?.title).toBe('X');
    expect(aiAppCreateSchema.safeParse({ title: 'X', kind: 'html', source: '{}' }).success).toBe(false);
    expect(aiAppCreateSchema.safeParse({ title: 'X', kind: 'ui', source: '' }).success).toBe(false);
  });
});

describe('saving the state', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('saves once after the last change, flushes when leaving and drops on reset', () => {
    const sent: unknown[] = [];
    const s = stateSaver((st) => sent.push(st), 600);
    s.save({ a: 1 });
    s.save({ a: 2 });
    vi.advanceTimersByTime(599);
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(sent).toEqual([{ a: 2 }]);
    s.save({ a: 3 });
    s.flush();
    s.flush();
    expect(sent).toEqual([{ a: 2 }, { a: 3 }]);
    s.save({ a: 4 });
    s.cancel();
    vi.advanceTimersByTime(1000);
    expect(sent).toHaveLength(2);
  });
});

describe('start page widget aiApp', () => {
  it('is added from the gallery only, once per app, wide', () => {
    expect(addableWidgetTypes(true)).not.toContain('aiApp');
    const next = withAiAppWidget([], 'app1')!;
    expect(next).toHaveLength(1);
    expect(next[0]).toMatchObject({ type: 'aiApp', size: 'large', enabled: true, config: { appId: 'app1' } });
    expect(onHome(next, 'app1')).toBe(true);
    expect(onHome(next, 'app2')).toBe(false);
    expect(withAiAppWidget(next, 'app1')).toBeNull();
    const two = withAiAppWidget(next, 'app2')!;
    expect(new Set(two.map((w) => w.id)).size).toBe(2);
  });

  it('survives the settings round trip and refuses foreign config', () => {
    const w = withAiAppWidget([], 'abc')![0] as Widget;
    expect(resolveWidget(JSON.parse(JSON.stringify(w)))).toMatchObject({ type: 'aiApp', config: { appId: 'abc' } });
    expect(userSettingsPatchSchema.safeParse({ home: { widgets: [w] } }).success).toBe(true);
    expect(userSettingsPatchSchema.safeParse({ home: { widgets: [{ ...w, config: { appId: 'abc', html: '<script>' } }] } }).success).toBe(false);
  });
});

describe('route', () => {
  it('has the gallery and an opened app', () => {
    expect(parseRoute('#/ai/apps')).toEqual({ name: 'ai', chatId: null, apps: true, appId: null });
    expect(parseRoute('#/ai/apps/x1')).toEqual({ name: 'ai', chatId: null, apps: true, appId: 'x1' });
    expect(routeHref({ name: 'ai', chatId: null, apps: true })).toBe('#/ai/apps');
    expect(routeHref({ name: 'ai', chatId: null, apps: true, appId: 'x1' })).toBe('#/ai/apps/x1');
    expect(parseRoute('#/ai/abc')).toEqual({ name: 'ai', chatId: 'abc' });
  });
});
