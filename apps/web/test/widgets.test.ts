import { beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_WIDGETS, WIDGET_CONFIG_DEFAULTS, resolveUserSettings, setLanguage, userSettingsPatchSchema } from '@vault/shared';

// The tests check the German texts (the settings module picks the browser language on import).
beforeEach(() => setLanguage('de'));
import { buildCells, cellSpan, easterSunday, fillPlaceholders, greetingPhase, moveWidget, newWidget, pickGreeting, slideSpan, specialDay, weatherInfo } from '../src/screens/overview/widget-logic';
import { setTimeZone, zonedParts } from '../src/lib/time';
import { formatDate } from '../src/lib/date-format';
import { hotkeyLabelNow } from '../src/lib/hotkeys';
import { useSettings } from '../src/lib/settings';
import { formatShortcut } from '../src/lib/util';

const at = (h: number, m = 0) => new Date(2026, 9, 6, h, m, 0);
const greet = WIDGET_CONFIG_DEFAULTS.greeting;

describe('greeting phase', () => {
  it('uses the default boundaries', () => {
    expect(greetingPhase(at(4, 59), greet)).toBe('night');
    expect(greetingPhase(at(5), greet)).toBe('morning');
    expect(greetingPhase(at(10, 59), greet)).toBe('morning');
    expect(greetingPhase(at(11), greet)).toBe('day');
    expect(greetingPhase(at(18), greet)).toBe('evening');
    expect(greetingPhase(at(22), greet)).toBe('night');
    expect(greetingPhase(at(0, 30), greet)).toBe('night');
  });

  it('handles custom times, also when the night starts after midnight', () => {
    const cfg = { ...greet, morningFrom: '06:30', nightFrom: '00:30' };
    expect(greetingPhase(at(0, 10), cfg)).toBe('evening');
    expect(greetingPhase(at(1), cfg)).toBe('night');
    expect(greetingPhase(at(6, 30), cfg)).toBe('morning');
  });
});

describe('placeholders', () => {
  it('fills known placeholders and keeps unknown ones', () => {
    const ctx = { displayName: 'Anna Beispiel', username: 'anna', date: at(9, 5) };
    expect(fillPlaceholders('Guten Morgen, {name}!', ctx)).toBe('Guten Morgen, Anna Beispiel!');
    expect(fillPlaceholders('{vorname} (@{username}) {uhrzeit} {wochentag}', ctx)).toBe('Anna (@anna) 09:05 Dienstag');
    expect(fillPlaceholders('{datum} {foo}', ctx)).toBe('6. Oktober 2026 {foo}');
  });
});

describe('weather codes', () => {
  it('maps WMO codes', () => {
    expect(weatherInfo(0)).toEqual({ kind: 'clear', label: 'Klar' });
    expect(weatherInfo(63).kind).toBe('rain');
    expect(weatherInfo(75).kind).toBe('snow');
    expect(weatherInfo(96).kind).toBe('thunder');
  });
});

describe('widget list', () => {
  it('creates unique ids and reorders', () => {
    const a = newWidget('text', DEFAULT_WIDGETS);
    const b = newWidget('text', [...DEFAULT_WIDGETS, a]);
    expect(a.id).toBe('text');
    expect(b.id).not.toBe('text');
    const list = [...DEFAULT_WIDGETS, a];
    expect(moveWidget(list, 'text', 'greeting').map((w) => w.id)).toEqual(['spacer-top', 'text', 'greeting', 'spacer-bottom']);
    expect(moveWidget(list, 'greeting', null).map((w) => w.id)).toEqual(['spacer-top', 'spacer-bottom', 'text', 'greeting']);
  });
});

describe('widget settings schema', () => {
  it('defaults to large spacer (32px), large greeting, and large spacer (32px)', () => {
    const s = resolveUserSettings({});
    expect(s.home.enabled).toBe(true);
    expect(s.home.widgets.map((w) => [w.type, w.enabled, w.size])).toEqual([
      ['spacer', true, 'large'],
      ['greeting', true, 'large'],
      ['spacer', true, 'large'],
    ]);
    expect(s.home.widgets[0].config).toEqual({ height: 32 });
    expect(s.home.widgets[2].config).toEqual({ height: 32 });
  });

  it('drops broken widgets and completes configs', () => {
    const s = resolveUserSettings({
      home: {
        widgets: [
          { id: 'x', type: 'unknown' },
          { id: 'bad id!', type: 'text' },
          { id: 'w', type: 'weather', size: 'huge', config: { lat: 999, place: 'Berlin' } },
          { id: 'w', type: 'text' },
        ],
      },
    });
    expect(s.home.widgets).toHaveLength(1);
    expect(s.home.widgets[0]).toMatchObject({ id: 'w', size: 'medium', enabled: true, config: { place: 'Berlin', lat: null, unit: 'c' } });
  });

  it('completes greetings stored before 2.1.1 with the info line options', () => {
    const s = resolveUserSettings({ home: { widgets: [{ id: 'greeting', type: 'greeting', size: 'medium', config: { morning: 'Moin {name}' } }] } });
    expect(s.home.widgets[0]).toMatchObject({
      size: 'medium',
      config: { morning: 'Moin {name}', day: 'Guten Tag, {name}', icon: true, showTime: true, showDate: true, showWeather: false, lat: null, unit: 'c' },
    });
    expect(resolveUserSettings({}).home.widgets[1].size).toBe('large');
  });

  it('accepts spacer widgets with a height between 4 and 400 px', () => {
    const spacer = (height: number) => ({ home: { widgets: [{ id: 's', type: 'spacer', enabled: true, size: 'large', config: { height } }] } });
    expect(userSettingsPatchSchema.safeParse(spacer(80)).success).toBe(true);
    expect(userSettingsPatchSchema.safeParse(spacer(0)).success).toBe(false);
    expect(userSettingsPatchSchema.safeParse(spacer(500)).success).toBe(false);
    expect(newWidget('spacer', [])).toMatchObject({ size: 'large', config: { height: 32 } });
    expect(resolveUserSettings({ home: { widgets: [{ id: 's', type: 'spacer', config: { height: 999 } }] } }).home.widgets[0].config).toEqual({ height: 32 });
  });

  it('checks the config against the widget type in patches', () => {
    expect(userSettingsPatchSchema.safeParse({ home: { widgets: [{ id: 'a', type: 'recent', enabled: true, size: 'small', config: { count: 5 } }] } }).success).toBe(true);
    expect(userSettingsPatchSchema.safeParse({ home: { widgets: [{ id: 'a', type: 'recent', enabled: true, size: 'small', config: { place: 'x' } }] } }).success).toBe(false);
  });

  it('start page switches: defaults, old settings, patches', () => {
    expect(resolveUserSettings({}).home).toMatchObject({ enabled: true, hideWidgetsOnSearch: true, showVaultsHeader: true, replaceWidgetsWithSearch: false });
    expect(resolveUserSettings({ home: { enabled: false, showVaultsHeader: 'x' } }).home).toMatchObject({ enabled: false, hideWidgetsOnSearch: true, showVaultsHeader: true });
    expect(userSettingsPatchSchema.safeParse({ home: { hideWidgetsOnSearch: false, showVaultsHeader: false, replaceWidgetsWithSearch: true } }).success).toBe(true);
    expect(userSettingsPatchSchema.safeParse({ home: { replaceWidgetsWithSearch: 'ja' } }).success).toBe(false);
  });
});

describe('2.2: special days, rotating greetings, rotation cells', () => {
  const g = (p: Partial<typeof greet> = {}) => ({ ...greet, ...p });

  it('computes Easter Sunday', () => {
    expect(easterSunday(2024)).toEqual({ month: 3, day: 31 });
    expect(easterSunday(2025)).toEqual({ month: 4, day: 20 });
    expect(easterSunday(2026)).toEqual({ month: 4, day: 5 });
  });

  it('finds special days with birthday > own days > holidays', () => {
    const day = (m: number, d: number) => new Date(2026, m - 1, d, 12);
    expect(specialDay(day(12, 25), g())?.text).toBe('Frohe Weihnachten, {name}');
    expect(specialDay(day(10, 31), g())?.text).toBe('Süßes oder Saures, {name}!');
    expect(specialDay(day(4, 6), g())?.id).toBe('easter'); // Easter Monday 2026
    expect(specialDay(day(4, 7), g())).toBeNull();
    expect(specialDay(day(12, 25), g({ specialDays: false }))).toBeNull();
    expect(specialDay(day(12, 25), g({ days: { christmas: { enabled: false } } }))).toBeNull();
    expect(specialDay(day(12, 25), g({ days: { christmas: { text: 'Fröhliche Weihnacht, {vorname}' } } }))?.text).toBe('Fröhliche Weihnacht, {vorname}');
    const own = g({ customDays: [{ id: 'a', date: '12-25', text: 'Jahrestag!', icon: 'heart' }] });
    expect(specialDay(day(12, 25), own)).toMatchObject({ text: 'Jahrestag!', icon: 'heart' });
    expect(specialDay(day(12, 25), { ...own, birthday: '12-25' })).toMatchObject({ id: 'birthday', text: 'Alles Gute, {name}!' });
  });

  it('picks a stable variant per visit and phase', () => {
    const at9 = new Date(2026, 9, 6, 9, 0); // Tuesday morning
    const cfg = g({ morning: 'Eins\nZwei\n\nDrei', builtinPool: false, specialDays: false });
    expect(pickGreeting(at9, cfg, 0).text).toBe('Eins');
    expect(pickGreeting(at9, cfg, 1).text).toBe('Zwei');
    expect(pickGreeting(at9, cfg, 2).text).toBe('Drei');
    expect(pickGreeting(at9, cfg, 3).text).toBe('Eins');
    expect(pickGreeting(at9, { ...cfg, rotate: false }, 2).text).toBe('Eins');
    // Own texts are not mixed with the built-in phrases.
    expect(new Set(Array.from({ length: 12 }, (_, i) => pickGreeting(at9, { ...cfg, builtinPool: true }, i).text))).toEqual(new Set(['Eins', 'Zwei', 'Drei']));
    const pool = new Set(Array.from({ length: 20 }, (_, i) => pickGreeting(at9, g({ specialDays: false }), i).text));
    expect(pool.size).toBeGreaterThan(3);
    expect(pool.has('Guten Morgen, {name}')).toBe(true);
    expect(pickGreeting(new Date(2026, 11, 24, 9), g(), 5)).toMatchObject({ text: 'Frohe Weihnachten, {name}', special: { icon: 'tree' } });
  });

  it('groups stacked widgets into cells', () => {
    const w = (id: string, stackWithPrev = false, groupWithPrev = false) => ({ ...newWidget('text', []), id, stackWithPrev, groupWithPrev });
    const ids = (cells: ReturnType<typeof buildCells>) => cells.map((c) => c.map((slide) => slide.map((x) => x.id).join('+')));
    expect(ids(buildCells([w('a'), w('b', true), w('c'), w('d', true), w('e', true)], false))).toEqual([['a', 'b'], ['c', 'd', 'e']]);
    expect(buildCells([w('a', true), w('b')], false).map((c) => c.length)).toEqual([1, 1]);
    expect(buildCells([w('a'), w('b')], true).map((c) => c.length)).toEqual([2]);
    expect(buildCells([], true)).toEqual([]);
  });

  it('groups widgets side by side, also inside a rotation', () => {
    const w = (id: string, size: 'small' | 'medium' | 'large', link: '' | 'stack' | 'group' = '') => ({ ...newWidget('text', []), id, size, stackWithPrev: link === 'stack', groupWithPrev: link === 'group' });
    const ids = (cells: ReturnType<typeof buildCells>) => cells.map((c) => c.map((slide) => slide.map((x) => x.id).join('+')));
    // Greeting alone, then two medium widgets as one group rotating with it.
    const rot = buildCells([w('greet', 'large'), w('m1', 'medium', 'stack'), w('m2', 'medium', 'group'), w('x', 'small')], false);
    expect(ids(rot)).toEqual([['greet', 'm1+m2'], ['x']]);
    expect(cellSpan(rot[0])).toBe(12);
    expect(slideSpan(rot[0][1])).toBe(12);
    // A standalone group: widths add up (capped at a full row).
    const grp = buildCells([w('a', 'small'), w('b', 'small', 'group'), w('c', 'large', 'group')], false);
    expect(ids(grp)).toEqual([['a+b+c']]);
    expect(slideSpan([grp[0][0][0], grp[0][0][1]])).toBe(8);
    expect(cellSpan(grp[0])).toBe(12);
    // A group link on the first widget has nothing to join.
    expect(ids(buildCells([w('a', 'medium', 'group'), w('b', 'medium')], false))).toEqual([['a'], ['b']]);
    // Everything rotating: groups stay together as one slide.
    expect(ids(buildCells([w('a', 'large'), w('b', 'medium'), w('c', 'medium', 'group')], true))).toEqual([['a', 'b+c']]);
    expect(cellSpan(buildCells([w('a', 'small')], true)[0], true)).toBe(12);
  });

  it('reads stored widgets with and without the group link', () => {
    const s = resolveUserSettings({ home: { widgets: [{ id: 'a', type: 'clock', enabled: true, size: 'medium' }, { id: 'b', type: 'clock', enabled: true, size: 'medium', groupWithPrev: true, stackWithPrev: true }] } });
    expect(s.home.widgets.map((x) => [x.groupWithPrev, x.stackWithPrev])).toEqual([
      [false, false],
      [true, false],
    ]);
  });

  it('completes 2.2 settings and checks their limits', () => {
    const s = resolveUserSettings({ home: { widgets: [{ id: 'g', type: 'greeting' }] } });
    expect(s.home).toMatchObject({ rotation: { all: false, interval: 12 }, presets: [] });
    expect(s.home.widgets[0]).toMatchObject({ stackWithPrev: false, config: { rotate: true, builtinPool: true, specialDays: true, birthday: '', customDays: [] } });
    expect(s.overview.searchMode).toBe('standard');
    expect(s.spotlight).toEqual({ position: 'top', dockOnHome: false, searchChats: true });
    expect(s.locale).toEqual({ language: 'auto', timeZone: 'auto' });
    expect(resolveUserSettings({ locale: { language: 'fr', timeZone: 'Mars/Olympus' } }).locale).toEqual({ language: 'auto', timeZone: 'auto' });
    expect(resolveUserSettings({ locale: { language: 'en', timeZone: 'Asia/Tokyo' } }).locale).toEqual({ language: 'en', timeZone: 'Asia/Tokyo' });
    const ok = (patch: unknown) => userSettingsPatchSchema.safeParse(patch).success;
    expect(ok({ home: { rotation: { all: true, interval: 5 } } })).toBe(true);
    expect(ok({ home: { rotation: { all: true, interval: 2 } } })).toBe(false);
    expect(ok({ home: { presets: [{ id: 'p', name: 'Uhr', html: '<b>x</b>', css: '', js: '' }] } })).toBe(true);
    expect(ok({ home: { presets: [{ id: 'p', name: 'Groß', html: 'x'.repeat(20_001), css: '', js: '' }] } })).toBe(false);
    expect(ok({ home: { widgets: [{ id: 'c', type: 'custom', enabled: true, size: 'large', stackWithPrev: true, config: { html: '<p>{name}</p>', height: 'auto' } }] } })).toBe(true);
    expect(ok({ home: { widgets: [{ id: 'g', type: 'greeting', enabled: true, size: 'large', config: { birthday: '02-30x' } }] } })).toBe(false);
    expect(ok({ home: { widgets: [{ id: 'g', type: 'greeting', enabled: true, size: 'large', config: { customDays: [{ id: 'd', date: '07-14', text: 'Hi', icon: 'star' }], days: { easter: { enabled: false } } } }] } })).toBe(true);
    expect(ok({ overview: { searchPosition: 'bottom' }, locale: { language: 'en' } })).toBe(true);
    expect(ok({ overview: { searchPosition: 'left' } })).toBe(false);
    expect(ok({ overview: { searchMode: 'spotlight' }, spotlight: { position: 'bottom', dockOnHome: true } })).toBe(true);
    expect(ok({ spotlight: { position: 'center' } })).toBe(false);
  });

  it('carries the 2.2.0 search position over to search mode and Spotlight', () => {
    const r = (overview: Record<string, unknown>, spotlight?: Record<string, unknown>) => {
      const s = resolveUserSettings({ overview, spotlight });
      return { mode: s.overview.searchMode, always: s.overview.alwaysShowSearch, ...s.spotlight };
    };
    expect(r({ searchPosition: 'top', alwaysShowSearch: true })).toEqual({ mode: 'standard', always: true, position: 'top', dockOnHome: false, searchChats: true });
    expect(r({ searchPosition: 'center' })).toEqual({ mode: 'spotlight', always: false, position: 'top', dockOnHome: false, searchChats: true });
    expect(r({ searchPosition: 'bottom', alwaysShowSearch: true })).toEqual({ mode: 'spotlight', always: false, position: 'bottom', dockOnHome: true, searchChats: true });
    // Explicit new values win over the legacy field.
    expect(r({ searchPosition: 'bottom', alwaysShowSearch: true, searchMode: 'standard' }, { position: 'top', dockOnHome: false })).toEqual({ mode: 'standard', always: true, position: 'top', dockOnHome: false, searchChats: true });
  });

  it('accepts any icon id for custom days', () => {
    const day = (icon: string) => resolveUserSettings({ home: { widgets: [{ id: 'g', type: 'greeting', config: { customDays: [{ id: 'd', date: '07-14', text: 'Hi', icon }] } }] } }).home.widgets[0].config as { customDays: unknown[] };
    expect(day('rocket').customDays).toHaveLength(1);
    expect(day('cake').customDays).toHaveLength(1);
    expect(day('Not An Icon!').customDays).toHaveLength(0);
  });

  it('reads wall-clock parts in the chosen time zone', () => {
    const instant = new Date(Date.UTC(2026, 0, 1, 23, 30));
    expect(zonedParts(instant, 'Asia/Tokyo')).toMatchObject({ year: 2026, month: 1, day: 2, hour: 8, minute: 30, weekday: 5 });
    expect(zonedParts(instant, 'America/New_York')).toMatchObject({ day: 1, hour: 18 });
    setTimeZone('Asia/Tokyo');
    try {
      expect(greetingPhase(instant, greet)).toBe('morning');
      expect(formatDate(instant, 'D.M. HH:mm')).toBe('2.1. 08:30');
    } finally {
      setTimeZone(undefined);
    }
  });

  it('labels shortcuts with the user’s own keys', () => {
    expect(hotkeyLabelNow('home.search')).toBe(formatShortcut('Mod+F'));
    useSettings.setState({ settings: { ...useSettings.getState().settings, hotkeys: { 'home.search': 'Mod+Shift+L', 'vault.new': null } } });
    try {
      expect(hotkeyLabelNow('home.search')).toBe(formatShortcut('Mod+Shift+L'));
      expect(hotkeyLabelNow('vault.new')).toBe('');
    } finally {
      useSettings.setState({ settings: { ...useSettings.getState().settings, hotkeys: {} } });
    }
  });
});
