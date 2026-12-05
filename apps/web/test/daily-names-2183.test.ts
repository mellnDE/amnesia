/// <reference types="node" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { normalizeVaultPath, resolveVaultSettings, setLanguage, type TreeEntry } from '@vault/shared';
import { formatDate } from '../src/lib/date-format';
import { setTimeZone } from '../src/lib/time';
import { adjacentDailyNote, dailyNotePreview, parseDailyName, todaysDailyNote } from '../src/workspace/daily-nav';

/**
 * 2.18.3, Q-168: German `MMM`/`ddd` carry moment's dot like Obsidian ("Do.", "Okt."); daily notes named in the
 * spelling before ("Do", "Okt") are still found – "Heutige Notiz" opens them, the day navigation reads both.
 */

const api = vi.hoisted(() => ({ touchRecent: vi.fn(async () => undefined), createEntry: vi.fn(async () => ({})) }));
vi.mock('../src/lib/connection', () => ({ api, IS_NATIVE: false }));
vi.mock('../src/lib/router', () => ({
  navigate: vi.fn(),
  routeHref: (r: { vaultId: string; path: string | null }) => `#/vault/${r.vaultId}${r.path ? '/' + encodeURIComponent(r.path) : ''}`,
}));
vi.mock('../src/lib/store', () => ({ toast: vi.fn(), toastError: vi.fn(), useApp: { getState: () => ({ info: null, user: { id: 'u1' } }) } }));
vi.mock('../src/components/ui', () => ({ confirm: vi.fn(), prompt: vi.fn() }));
vi.mock('../src/lib/settings', () => ({ settingsNow: () => ({ files: { confirmDelete: true }, hotkeys: {}, editor: {} }) }));

const MOMENT_DE_MONTHS = 'Jan._Feb._März_Apr._Mai_Juni_Juli_Aug._Sep._Okt._Nov._Dez.'.split('_');
const MOMENT_DE_WEEKDAYS = 'So._Mo._Di._Mi._Do._Fr._Sa.'.split('_');
const MOMENT_EN_MONTHS = 'Jan_Feb_Mar_Apr_May_Jun_Jul_Aug_Sep_Oct_Nov_Dec'.split('_');
const MOMENT_EN_WEEKDAYS = 'Sun_Mon_Tue_Wed_Thu_Fri_Sat'.split('_');
const at = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d, 12));
/** 2026-10-22, a Thursday. */
const TODAY = at(2026, 10, 22);

beforeEach(() => setTimeZone('UTC'));
afterEach(() => {
  setTimeZone(undefined);
  setLanguage('de');
});

describe('Q-168: MMM and ddd like moment.js', () => {
  it('German: with the dot of the abbreviation, exactly moment’s names (Sep., not Sept.)', () => {
    setLanguage('de');
    expect(formatDate(TODAY, 'ddd D. MMM YYYY')).toBe('Do. 22. Okt. 2026');
    for (let m = 1; m <= 12; m++) expect(formatDate(at(2026, m, 15), 'MMM')).toBe(MOMENT_DE_MONTHS[m - 1]);
    // 2026-10-18 was a Sunday.
    for (let d = 0; d < 7; d++) expect(formatDate(at(2026, 10, 18 + d), 'ddd')).toBe(MOMENT_DE_WEEKDAYS[d]);
  });

  it('English stays like moment’s "en" (Oct, Thu)', () => {
    setLanguage('en');
    expect(formatDate(TODAY, 'ddd D MMM YYYY')).toBe('Thu 22 Oct 2026');
    for (let m = 1; m <= 12; m++) expect(formatDate(at(2026, m, 15), 'MMM')).toBe(MOMENT_EN_MONTHS[m - 1]);
    for (let d = 0; d < 7; d++) expect(formatDate(at(2026, 10, 18 + d), 'ddd')).toBe(MOMENT_EN_WEEKDAYS[d]);
  });

  it('MMMM, dddd, dd and numbers are unchanged', () => {
    setLanguage('de');
    expect(formatDate(TODAY, 'dddd, D. MMMM YYYY')).toBe('Donnerstag, 22. Oktober 2026');
    expect(formatDate(TODAY, 'YYYY-MM-DD dd')).toBe('2026-10-22 Do');
    expect(formatDate(at(2026, 9, 1), 'MMMM')).toBe('September');
  });

  it('the spelling before 2.18.3 stays available (legacy) for finding old daily notes', () => {
    setLanguage('de');
    expect(formatDate(TODAY, 'ddd D. MMM YYYY', { legacy: true })).toBe('Do 22. Okt 2026');
  });
});

describe('Q-168: daily notes in both spellings', () => {
  it('parseDailyName reads the new and the old German spelling', () => {
    setLanguage('de');
    for (let m = 1; m <= 12; m++) {
      const day = at(2026, m, 15);
      const want = 2026_00_00 + m * 100 + 15;
      for (const legacy of [false, true]) {
        const name = formatDate(day, 'ddd D. MMM YYYY', { legacy });
        expect(parseDailyName(name, 'ddd D. MMM YYYY'), name).toBe(want);
      }
    }
    expect(parseDailyName('Do. 22. Okt. 2026', 'ddd D. MMM YYYY')).toBe(20261022);
    expect(parseDailyName('Do 22. Okt 2026', 'ddd D. MMM YYYY')).toBe(20261022);
    expect(parseDailyName('Di. 1. Sep. 2026', 'ddd D. MMM YYYY')).toBe(20260901);
    expect(parseDailyName('Di 1. Sept 2026', 'ddd D. MMM YYYY')).toBe(20260901);
  });

  it('previous/next day steps across both spellings', () => {
    setLanguage('de');
    const files = ['T/Mi 21. Okt 2026.md', 'T/Do. 22. Okt. 2026.md', 'T/Fr. 23. Okt. 2026.md', 'T/Di 20. Okt 2026.md'];
    const o = { folder: 'T', format: 'ddd D. MMM YYYY', today: 20261022 };
    expect(adjacentDailyNote(files, { ...o, current: 'T/Do. 22. Okt. 2026.md', dir: -1 })).toBe('T/Mi 21. Okt 2026.md');
    expect(adjacentDailyNote(files, { ...o, current: 'T/Mi 21. Okt 2026.md', dir: 1 })).toBe('T/Do. 22. Okt. 2026.md');
    expect(adjacentDailyNote(files, { ...o, current: null, dir: -1 })).toBe('T/Mi 21. Okt 2026.md');
  });

  it('todaysDailyNote: the new spelling, an existing note in the old one, the new one first', () => {
    setLanguage('de');
    const d = { folder: '/Tagebuch/', format: 'ddd D. MMM YYYY' };
    expect(todaysDailyNote(d, () => false, TODAY)).toEqual({ folder: 'Tagebuch', name: 'Do. 22. Okt. 2026', path: 'Tagebuch/Do. 22. Okt. 2026.md', exists: false });
    const old = new Set(['Tagebuch/Do 22. Okt 2026.md']);
    expect(todaysDailyNote(d, (p) => old.has(p), TODAY)).toMatchObject({ path: 'Tagebuch/Do 22. Okt 2026.md', exists: true });
    const both = new Set(['Tagebuch/Do 22. Okt 2026.md', 'Tagebuch/Do. 22. Okt. 2026.md']);
    expect(todaysDailyNote(d, (p) => both.has(p), TODAY)).toMatchObject({ path: 'Tagebuch/Do. 22. Okt. 2026.md', exists: true });
  });
});

describe('Q-168 (review): folder parts of the format stay without the dot', () => {
  const d = { folder: 'Journal', format: 'YYYY/MMM/YYYY-MM-DD' };

  it('YYYY/MMM/YYYY-MM-DD in October: Journal/2026/Okt/…, a path the server accepts', () => {
    setLanguage('de');
    const today = todaysDailyNote(d, () => false, TODAY);
    expect(today).toEqual({ folder: 'Journal', name: '2026/Okt/2026-10-22', path: 'Journal/2026/Okt/2026-10-22.md', exists: false });
    expect(normalizeVaultPath(today.path)).toBe(today.path);
    // Every month: no folder ends with "." (8 of 12 would with moment's names).
    for (let m = 1; m <= 12; m++) {
      const p = todaysDailyNote(d, () => false, at(2026, m, 15)).path;
      expect(normalizeVaultPath(p), p).toBe(p);
    }
  });

  it('the name keeps moment’s dot, the folders not', () => {
    setLanguage('de');
    expect(todaysDailyNote({ folder: '', format: 'YYYY/MMM/ddd, D. MMM' }, () => false, TODAY).path).toBe('2026/Okt/Do., 22. Okt..md');
    expect(todaysDailyNote({ folder: '', format: '[Tage]/MMM YYYY/YYYY-MM-DD ddd' }, () => false, TODAY).path).toBe('Tage/Okt 2026/2026-10-22 Do..md');
  });

  it('"/" as [text] or an unclosed "[" never yields a folder ending with "."', () => {
    setLanguage('de');
    for (const format of ['MMM[/]DD', '[YYYY/MMM/DD', 'ddd[/]MMM[/]D']) {
      const p = todaysDailyNote({ folder: 'J', format }, () => false, TODAY).path;
      expect(normalizeVaultPath(p), `${format} → ${p}`).toBe(p);
    }
    expect(todaysDailyNote({ folder: 'J', format: 'MMM[/]DD' }, () => false, TODAY).path).toBe('J/Okt/22.md');
  });

  it('the settings preview shows the name the note really gets (folders without the dot)', () => {
    setLanguage('de');
    expect(dailyNotePreview('YYYY/MMM/YYYY-MM-DD', TODAY)).toBe('2026/Okt/2026-10-22');
    expect(dailyNotePreview('ddd D. MMM YYYY', TODAY)).toBe('Do. 22. Okt. 2026');
  });

  it('notes already in the month folder Okt/ are found; the day navigation reads them', () => {
    setLanguage('de');
    const files = new Set(['Journal/2026/Sep/2026-09-30.md', 'Journal/2026/Okt/2026-10-21.md', 'Journal/2026/Okt/2026-10-22.md']);
    expect(todaysDailyNote(d, (p) => files.has(p), TODAY)).toMatchObject({ path: 'Journal/2026/Okt/2026-10-22.md', exists: true });
    const o = { folder: 'Journal', format: d.format, today: 20261022 };
    expect(adjacentDailyNote(files, { ...o, current: 'Journal/2026/Okt/2026-10-21.md', dir: -1 })).toBe('Journal/2026/Sep/2026-09-30.md');
    expect(adjacentDailyNote(files, { ...o, current: 'Journal/2026/Okt/2026-10-21.md', dir: 1 })).toBe('Journal/2026/Okt/2026-10-22.md');
  });
});

describe('Q-168: "Heutige Notiz" opens today’s note in the old spelling', () => {
  afterEach(() => vi.useRealTimers());

  async function makeStore(paths: string[]) {
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => void storage.set(k, v), removeItem: (k: string) => void storage.delete(k) });
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false }), innerWidth: 1400, dispatchEvent: vi.fn() });
    const loc = { hash: '#/vault/v1' };
    vi.stubGlobal('location', loc);
    vi.stubGlobal('history', { state: null, pushState: vi.fn((_s: unknown, _t: string, h: string) => void (loc.hash = h)), replaceState: vi.fn((_s: unknown, _t: string, h: string) => void (loc.hash = h)), back: vi.fn(), forward: vi.fn() });
    vi.stubGlobal('HashChangeEvent', class {
      constructor(readonly type: string) {}
    });
    vi.stubGlobal('document', { documentElement: { style: {}, classList: { contains: () => false } } });
    const { createWorkspaceStore } = await import('../src/workspace/store');
    const store = createWorkspaceStore({ vault: { id: 'v1' } as never, perms: { write: true } as never, sync: { setActiveFile: vi.fn() } as never, assets: {} as never });
    store.getState().setTree(paths.map((p, i) => ({ path: p, type: 'file', id: `f${i}` }) as TreeEntry));
    store.getState().setVaultConfig(resolveVaultSettings({ dailyNotes: { folder: 'Tagebuch', format: 'ddd D. MMM YYYY', template: '' } } as never), 0);
    return store;
  }

  it('no second note for today', async () => {
    setLanguage('de');
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(TODAY);
    api.createEntry.mockClear();
    const store = await makeStore(['Tagebuch/Mi 21. Okt 2026.md', 'Tagebuch/Do 22. Okt 2026.md']);
    await store.getState().dailyNote();
    expect(api.createEntry).not.toHaveBeenCalled();
    expect(store.getState().activePath()).toBe('Tagebuch/Do 22. Okt 2026.md');
  });
});
