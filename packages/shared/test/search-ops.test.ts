import { describe, expect, it } from 'vitest';
import { findOccurrences, ftsQuery, hasExcluded, matchesSearchPath, parseSearchQuery } from '../src/search-text';

/** Q-74 (2.18.2): operators of the vault search, like Obsidian. */
describe('search operators', () => {
  it('splits path:, file: and -word off the text (values may be quoted)', () => {
    expect(parseSearchQuery('apfel path:Projekte -birne file:"Plan neu" "rote beete" -"alter apfel"')).toEqual({
      text: 'apfel "rote beete"',
      path: ['Projekte'],
      file: ['Plan neu'],
      notPath: [],
      notFile: [],
      exclude: ['birne', 'alter apfel'],
    });
    // Negated like Obsidian: -path:, -file:
    expect(parseSearchQuery('x -path:Archiv -file:"alt "')).toMatchObject({ text: 'x', notPath: ['Archiv'], notFile: ['alt'], exclude: [] });
    // A hyphen inside or alone is no operator.
    expect(parseSearchQuery('e-mail - x').text).toBe('e-mail - x');
    expect(parseSearchQuery('PATH:a').path).toEqual(['a']);
  });
  it('the FTS query and the places ignore the operators', () => {
    expect(ftsQuery('apfel path:x -birne')).toBe('"apfel"*');
    expect(ftsQuery('path:x')).toBe('');
    const text = 'Apfel und Birne';
    expect(findOccurrences(text, 'apfel -birne file:x').map((o) => text.slice(o.from, o.to))).toEqual(['Apfel']);
  });
  it('path filters fold case and diacritics, file: looks at the name only', () => {
    const q = parseSearchQuery('path:übung file:plan');
    expect(matchesSearchPath('Übungen/Wochenplan.md', q)).toBe(true);
    expect(matchesSearchPath('Plan/Übungen.md', q)).toBe(false);
    const not = parseSearchQuery('-path:archiv -file:entwurf');
    expect(matchesSearchPath('Projekte/Plan.md', not)).toBe(true);
    expect(matchesSearchPath('Archiv/Plan.md', not)).toBe(false);
    expect(matchesSearchPath('Projekte/Entwurf 2.md', not)).toBe(false);
  });
  it('exclusion matches like the search (word starts, prefix)', () => {
    const q = parseSearchQuery('-birn');
    expect(hasExcluded('Eine Birne', q)).toBe(true);
    expect(hasExcluded('Eine Holzbirne', q)).toBe(false);
  });
});
