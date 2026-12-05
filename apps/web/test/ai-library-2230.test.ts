import { describe, expect, it } from 'vitest';
import { setLanguage, userSettingsPatchSchema } from '@vault/shared';
import { parseRoute, routeHref } from '../src/lib/router';
import { droppedText, formatBytes, libraryDate, roomFor, toggled, usageText } from '../src/screens/ai/library/logic';

/** 2.23 (Paket D): the page "Dateien" – route, sizes, dates, selection, attachments that do not fit. */
describe('library page logic', () => {
  it('has the route #/ai/dateien; the old #/ai/bilder leads there', () => {
    expect(parseRoute('#/ai/dateien')).toEqual({ name: 'ai', chatId: null, gallery: true });
    expect(parseRoute('#/ai/bilder')).toEqual({ name: 'ai', chatId: null, gallery: true });
    expect(routeHref({ name: 'ai', chatId: null, gallery: true })).toBe('#/ai/dateien');
  });

  it('formats sizes up to GB and the usage line', () => {
    setLanguage('de');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(248 * 1024)).toBe('248 KB');
    expect(formatBytes(1.8 * 1024 * 1024)).toBe('1,8 MB');
    expect(formatBytes(1.2 * 1024 ** 3)).toBe('1,2 GB');
    expect(usageText(1.2 * 1024 ** 3, 248)).toBe('1,2 GB belegt · 248 Dateien');
    expect(usageText(10, 1)).toBe('10 B belegt · 1 Datei');
  });

  it('says today, yesterday, the day, and the year for older files', () => {
    setLanguage('de');
    const now = new Date(2026, 10, 5, 18, 0);
    expect(libraryDate(new Date(2026, 10, 5, 15, 21).toISOString(), now)).toMatch(/^heute, 15:21$/);
    expect(libraryDate(new Date(2026, 10, 4, 14, 1).toISOString(), now)).toMatch(/^gestern, 14:01$/);
    expect(libraryDate(new Date(2026, 10, 3, 9, 0).toISOString(), now)).toMatch(/^3\. Nov/);
    expect(libraryDate(new Date(2025, 0, 2).toISOString(), now)).toMatch(/2025/);
    expect(libraryDate('kaputt', now)).toBe('');
  });

  it('toggles a selection without changing the old one', () => {
    const a = new Set(['x']);
    const b = toggled(a, 'y');
    expect([...b]).toEqual(['x', 'y']);
    expect([...toggled(b, 'x')]).toEqual(['y']);
    expect([...a]).toEqual(['x']);
  });

  it('attachments beyond the limit are named, not dropped quietly', () => {
    setLanguage('de');
    expect(roomFor(3, 4, 5)).toEqual({ take: 2, dropped: 2 });
    expect(roomFor(5, 1, 5)).toEqual({ take: 0, dropped: 1 });
    expect(roomFor(0, 2, 5)).toEqual({ take: 2, dropped: 0 });
    expect(droppedText(0, 5)).toBeNull();
    expect(droppedText(1, 5)).toBe('Höchstens 5 Anhänge pro Nachricht – 1 Datei wurde nicht angehängt.');
    expect(droppedText(3, 5)).toBe('Höchstens 5 Anhänge pro Nachricht – 3 Dateien wurden nicht angehängt.');
  });

  it('remembers grid or list per user (settings)', () => {
    expect(userSettingsPatchSchema.safeParse({ ai: { libraryView: 'list' } }).success).toBe(true);
    expect(userSettingsPatchSchema.safeParse({ ai: { libraryView: 'tiles' } }).success).toBe(false);
  });
});
