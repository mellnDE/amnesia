import { describe, expect, it } from 'vitest';
import { findMatch, jumpFromSnippet } from '../src/lib/search-jump';

describe('search jump', () => {
  it('reads the first marked word and its context from a snippet', () => {
    expect(jumpFromSnippet('…die &lt;b&gt; <mark>Antwort</mark> ist 42 und <mark>mehr</mark>…')).toEqual({ term: 'Antwort', before: 'die <b> ', after: ' ist 42 und ' });
    expect(jumpFromSnippet('kein Treffer')).toBeNull();
    expect(jumpFromSnippet(null)).toBeNull();
  });

  it('finds the spot of the hit, preferring the one with the same context', () => {
    const doc = '---\ntitle: Antwort\n---\n# Notiz\nEine Antwort vorab.\nDie Antwort ist\n42, sagt der Computer.\n';
    const q = jumpFromSnippet('…Die <mark>Antwort</mark> ist 42, sagt…')!;
    const hit = findMatch(doc, q)!;
    expect(doc.slice(hit.from, hit.to)).toBe('Antwort');
    // The second occurrence in the text (line break in the note, space in the snippet).
    expect(doc.slice(0, hit.from).endsWith('Die ')).toBe(true);
  });

  it('skips the frontmatter and ignores case, falls back to the word alone', () => {
    const doc = '---\ntags: projekt\n---\nDas PROJEKT läuft.';
    const hit = findMatch(doc, { term: 'projekt', before: 'völlig anderer Kontext ', after: '' })!;
    expect(doc.slice(hit.from, hit.to)).toBe('PROJEKT');
    expect(findMatch('nichts', { term: 'xyz', before: '', after: '' })).toBeNull();
    // Only in the frontmatter: found there as last resort.
    const fm = '---\nort: Berlin\n---\nText';
    expect(fm.slice(findMatch(fm, { term: 'Berlin', before: '', after: '' })!.from).startsWith('Berlin')).toBe(true);
    // Regex characters in the word are literal.
    expect(findMatch('Preis (netto) 4.50€', { term: '4.50€', before: '(netto) ', after: '' })).toEqual({ from: 14, to: 19 });
  });

  it('jumps to the numbered place when the same context repeats (2.13)', () => {
    const doc = '---\ntitle: x\n---\nApfel. Apfel. Noch ein Apfel. Apfel.';
    const third = findMatch(doc, { term: 'Apfel', before: '', after: '. ', query: 'apfel', nth: 2 })!;
    expect(third.from).toBe(doc.indexOf('ein Apfel') + 4);
    const fourth = findMatch(doc, { term: 'Apfel', before: '', after: '.', query: 'apfel', nth: 3 })!;
    expect(fourth.from).toBe(doc.lastIndexOf('Apfel'));
    // Changed since indexing (the place holds another word): back to the context.
    const changed = findMatch('Birne. Apfel.', { term: 'Apfel', before: 'Birne. ', after: '', query: 'apfel', nth: 4 })!;
    expect(changed.from).toBe(7);
    // The snippet carries the place along.
    expect(jumpFromSnippet('a <mark>Apfel</mark> b', { query: 'apfel', nth: 1 })).toMatchObject({ term: 'Apfel', query: 'apfel', nth: 1 });
  });
});
