import { afterEach, describe, expect, it } from 'vitest';
import { messagePath, setLanguage } from '@vault/shared';
import { chatGroup, clockTime, dayBreaks, dayLabel, fullDateTime, toInstant } from '../src/lib/date-format';
import { setTimeZone } from '../src/lib/time';

// Intl may use narrow no-break spaces ("2:05 PM"): compare with plain spaces.
const plain = (s: string) => s.replace(/\s/g, ' ');
const at = (iso: string) => new Date(iso);
// 20 Oct 2026, 10:00 in Berlin (UTC+2, summer time).
const NOW = at('2026-10-20T08:00:00Z');

afterEach(() => {
  setTimeZone(undefined);
  setLanguage('de');
});

describe('chat times (A-5)', () => {
  it('formats the clock time and the full date in the interface language and zone', () => {
    setTimeZone('Europe/Berlin');
    expect(clockTime(at('2026-10-20T12:05:00Z'))).toBe('14:05');
    expect(clockTime(at('2026-10-20T07:05:00Z'))).toBe('09:05');
    const full = fullDateTime(at('2026-10-20T12:05:00Z'));
    expect(full).toContain('Dienstag');
    expect(full).toContain('20. Oktober 2026');
    expect(full).toContain('14:05');
    setLanguage('en');
    expect(plain(clockTime(at('2026-10-20T12:05:00Z')))).toBe('2:05 PM');
    expect(plain(fullDateTime(at('2026-10-20T12:05:00Z')))).toMatch(/Tuesday, October 20, 2026.*2:05 PM/);
  });

  it('names today, yesterday and older days (the year only outside the current one)', () => {
    setTimeZone('Europe/Berlin');
    expect(dayLabel(at('2026-10-20T05:00:00Z'), NOW)).toBe('Heute');
    expect(dayLabel(at('2026-10-19T22:30:00Z'), NOW)).toBe('Heute'); // 00:30 on the 20th in Berlin
    expect(dayLabel(at('2026-10-19T21:30:00Z'), NOW)).toBe('Gestern'); // 23:30 on the 19th
    expect(dayLabel(at('2026-10-19T10:00:00Z'), NOW)).toBe('Gestern');
    expect(dayLabel(at('2026-10-12T10:00:00Z'), NOW)).toBe('Montag, 12. Oktober');
    expect(dayLabel(at('2025-12-31T10:00:00Z'), NOW)).toBe('Mittwoch, 31. Dezember 2025');
    setLanguage('en');
    expect(dayLabel(at('2026-10-20T05:00:00Z'), NOW)).toBe('Today');
    expect(dayLabel(at('2026-10-19T10:00:00Z'), NOW)).toBe('Yesterday');
    expect(dayLabel(at('2026-10-12T10:00:00Z'), NOW)).toBe('Monday, October 12');
    expect(dayLabel(at('2025-12-31T10:00:00Z'), NOW)).toBe('Wednesday, December 31, 2025');
  });

  it('counts days in the chosen time zone, not the browser zone (across midnight)', () => {
    // 19 Oct 23:30 UTC: already 20 Oct (01:30) in Berlin, still 19 Oct (19:30) in New York.
    const late = at('2026-10-19T23:30:00Z');
    setTimeZone('Europe/Berlin');
    expect(dayLabel(late, NOW)).toBe('Heute');
    expect(clockTime(late)).toBe('01:30');
    setTimeZone('America/New_York');
    expect(dayLabel(late, NOW)).toBe('Gestern');
    expect(clockTime(late)).toBe('19:30');
    setTimeZone('UTC');
    expect(dayLabel(late, NOW)).toBe('Gestern');
    // New Year in Tokyo, still the old year in UTC.
    setTimeZone('Asia/Tokyo');
    expect(dayLabel(at('2025-12-31T16:00:00Z'), NOW)).toBe('Donnerstag, 1. Januar');
  });

  it('counts calendar days across the clock changes (Berlin, October and March)', () => {
    setTimeZone('Europe/Berlin');
    // End of summer time on 25 Oct 2026 (03:00 CEST → 02:00 CET): a 25-hour day.
    const oct26 = at('2026-10-26T09:00:00Z'); // 26 Oct, 10:00 CET
    expect(dayLabel(at('2026-10-24T22:30:00Z'), oct26)).toBe('Gestern'); // 25 Oct, 00:30 CEST
    expect(dayLabel(at('2026-10-25T22:30:00Z'), oct26)).toBe('Gestern'); // 25 Oct, 23:30 CET
    expect(dayLabel(at('2026-10-25T23:30:00Z'), oct26)).toBe('Heute'); // 26 Oct, 00:30 CET
    expect(dayLabel(at('2026-10-24T21:30:00Z'), oct26)).toBe('Samstag, 24. Oktober'); // 24 Oct, 23:30 CEST
    // Start of summer time on 29 Mar 2026 (02:00 CET → 03:00 CEST): a 23-hour day.
    const mar30 = at('2026-03-29T22:30:00Z'); // 30 Mar, 00:30 CEST
    expect(dayLabel(at('2026-03-29T21:30:00Z'), mar30)).toBe('Gestern'); // 29 Mar, 23:30 CEST
    expect(dayLabel(at('2026-03-28T23:30:00Z'), mar30)).toBe('Gestern'); // 29 Mar, 00:30 CET
    expect(dayLabel(at('2026-03-28T22:30:00Z'), mar30)).toBe('Samstag, 28. März'); // 28 Mar, 23:30 CET
    expect(dayLabel(at('2026-03-29T22:00:00Z'), mar30)).toBe('Heute'); // 30 Mar, 00:00 CEST
    expect(clockTime(at('2026-03-29T01:30:00Z'))).toBe('03:30'); // just after the change
    // The 7-day group of the chat list across the change.
    const mar30Day = at('2026-03-30T08:00:00Z');
    expect(chatGroup('2026-03-22T23:30:00Z', false, mar30Day)).toBe(3); // 23 Mar, 00:30 CET: 7 days
    expect(chatGroup('2026-03-22T22:30:00Z', false, mar30Day)).toBe(4); // 22 Mar, 23:30 CET: 8 days
  });

  it('treats a missing or invalid time (a message still streaming) as now', () => {
    expect(toInstant('', NOW)).toBe(NOW);
    expect(toInstant(undefined, NOW)).toBe(NOW);
    expect(toInstant('kein Datum', NOW)).toBe(NOW);
    expect(toInstant('2026-10-19T10:00:00Z', NOW).toISOString()).toBe('2026-10-19T10:00:00.000Z');
  });
});

describe('day dividers of a conversation (A-5)', () => {
  const msg = (createdAt: string) => ({ createdAt });

  it('puts a divider before each new day; a chat of today has none at the top', () => {
    setTimeZone('Europe/Berlin');
    expect(dayBreaks([msg('2026-10-12T09:00:00Z'), msg('2026-10-12T09:01:00Z'), msg('2026-10-19T10:00:00Z'), msg('2026-10-20T06:00:00Z'), msg('2026-10-20T06:01:00Z')], NOW)).toEqual([
      'Montag, 12. Oktober',
      null,
      'Gestern',
      'Heute',
      null,
    ]);
    expect(dayBreaks([msg('2026-10-20T06:00:00Z'), msg('2026-10-20T06:01:00Z')], NOW)).toEqual([null, null]);
    expect(dayBreaks([], NOW)).toEqual([]);
  });

  it('shows a new answer without a time yet under today', () => {
    setTimeZone('Europe/Berlin');
    expect(dayBreaks([msg('2026-10-19T10:00:00Z'), msg('')], NOW)).toEqual(['Gestern', 'Heute']);
    expect(dayBreaks([msg('2026-10-20T06:00:00Z'), msg('')], NOW)).toEqual([null, null]);
  });

  it('follows the day boundary of the chosen zone', () => {
    const list = [msg('2026-10-19T20:00:00Z'), msg('2026-10-19T23:30:00Z')];
    setTimeZone('Europe/Berlin'); // 22:00 on the 19th, 01:30 on the 20th
    expect(dayBreaks(list, NOW)).toEqual(['Gestern', 'Heute']);
    setTimeZone('America/New_York'); // 16:00 and 19:30, both on the 19th
    expect(dayBreaks(list, NOW)).toEqual(['Gestern', null]);
  });

  it('works on the visible path of a branched chat (variants of another day do not count)', () => {
    setTimeZone('Europe/Berlin');
    const messages = [
      { id: 'q', parentId: null, createdAt: '2026-10-12T09:00:00Z' },
      { id: 'a1', parentId: 'q', createdAt: '2026-10-12T09:00:30Z' },
      // Regenerated today: a sibling of a1.
      { id: 'a2', parentId: 'q', createdAt: '2026-10-20T06:00:00Z' },
      { id: 'q2', parentId: 'a1', createdAt: '2026-10-12T09:05:00Z' },
    ];
    expect(dayBreaks(messagePath(messages, 'q2'), NOW)).toEqual(['Montag, 12. Oktober', null, null]);
    expect(dayBreaks(messagePath(messages, 'a2'), NOW)).toEqual(['Montag, 12. Oktober', 'Heute']);
  });
});

describe('chat list groups (A-5)', () => {
  it('groups by the calendar day of the chosen zone', () => {
    setTimeZone('Europe/Berlin');
    expect(chatGroup('2026-10-12T09:00:00Z', true, NOW)).toBe(0);
    expect(chatGroup('2026-10-20T06:00:00Z', false, NOW)).toBe(1);
    expect(chatGroup('2026-10-19T23:30:00Z', false, NOW)).toBe(1);
    expect(chatGroup('2026-10-19T10:00:00Z', false, NOW)).toBe(2);
    expect(chatGroup('2026-10-13T10:00:00Z', false, NOW)).toBe(3);
    expect(chatGroup('2026-10-12T10:00:00Z', false, NOW)).toBe(4);
    expect(chatGroup('2026-09-20T10:00:00Z', false, NOW)).toBe(4);
    expect(chatGroup('2026-09-19T10:00:00Z', false, NOW)).toBe(5);
    setTimeZone('America/New_York');
    expect(chatGroup('2026-10-19T23:30:00Z', false, NOW)).toBe(2);
  });
});
