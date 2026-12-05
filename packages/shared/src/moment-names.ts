/**
 * Short month and weekday names of moment.js's German locale, as Obsidian writes them (`MMM`, `ddd`): with the dot of
 * the abbreviation – "Okt.", "Do.", "Sep." (not the browser's "Sept."), "März", "Juni" without one (2.18.3, Q-168).
 * Used by the date formats of daily notes and templates (web) and by Bases' `date.format()`.
 */
export const MOMENT_DE_MONTHS_SHORT: readonly string[] = 'Jan._Feb._März_Apr._Mai_Juni_Juli_Aug._Sep._Okt._Nov._Dez.'.split('_');
export const MOMENT_DE_WEEKDAYS_SHORT: readonly string[] = 'So._Mo._Di._Mi._Do._Fr._Sa.'.split('_');
