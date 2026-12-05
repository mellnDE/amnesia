import { afterEach, describe, expect, it } from 'vitest';
import { setLanguage } from '@vault/shared';
import { formatMoment } from '../src/format';

/**
 * 2.18.3, Q-168 (review): Bases' `date.format()` writes `MMM`/`ddd` like moment.js, as Obsidian's Bases do – German
 * with the abbreviation's dot ("Okt.", "Do."), English "Oct", "Thu". The oracle of Obsidian 1.14.4 has no short names,
 * the values follow moment's German locale (the same list as the daily notes, @vault/shared).
 */

const MOMENT_DE_MONTHS = 'Jan._Feb._März_Apr._Mai_Juni_Juli_Aug._Sep._Okt._Nov._Dez.'.split('_');
const MOMENT_DE_WEEKDAYS = 'So._Mo._Di._Mi._Do._Fr._Sa.'.split('_');
/** 2026-10-22, a Thursday (local time, like Bases' dates). */
const day = new Date(2026, 9, 22, 14, 5);

afterEach(() => setLanguage('de'));

describe('Q-168: formatMoment short names', () => {
  it('German like moment ("de")', () => {
    setLanguage('de');
    expect(formatMoment(day, 'ddd, D. MMM YYYY')).toBe('Do., 22. Okt. 2026');
    expect(formatMoment(day, 'll')).toBe('22. Okt. 2026');
    expect(formatMoment(day, 'llll')).toBe('Do., 22. Okt. 2026 14:05');
    for (let m = 0; m < 12; m++) expect(formatMoment(new Date(2026, m, 15), 'MMM')).toBe(MOMENT_DE_MONTHS[m]);
    for (let d = 0; d < 7; d++) expect(formatMoment(new Date(2026, 9, 18 + d), 'ddd')).toBe(MOMENT_DE_WEEKDAYS[d]);
    // Long names and the two-letter weekday stay.
    expect(formatMoment(day, 'dddd, D. MMMM YYYY, dd')).toBe('Donnerstag, 22. Oktober 2026, Do');
  });

  it('English like moment ("en")', () => {
    setLanguage('en');
    expect(formatMoment(day, 'ddd, MMM D, YYYY')).toBe('Thu, Oct 22, 2026');
    expect(formatMoment(new Date(2026, 8, 1), 'MMM')).toBe('Sep');
  });
});
