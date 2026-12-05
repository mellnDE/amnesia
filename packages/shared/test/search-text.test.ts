import { describe, expect, it } from 'vitest';
import { bodyOffset, findOccurrences, foldText, ftsQuery, matchSnippets, searchUnits } from '../src/search-text';

const words = (text: string, q: string) => findOccurrences(text, q).map((o) => text.slice(o.from, o.to));

describe('search places in a note', () => {
  it('finds every place of a word, as prefix at word starts, without case and diacritics', () => {
    const text = 'Apfel und Birne. Äpfel sind rund. Ein Apfelbaum, kein Holzapfel. APFEL!';
    expect(words(text, 'apfel')).toEqual(['Apfel', 'Äpfel', 'Apfelbaum', 'APFEL']);
    expect(words(text, 'äpf')).toEqual(['Apfel', 'Äpfel', 'Apfelbaum', 'APFEL']);
  });
  it('counts several words where they stand together, otherwise each word', () => {
    const text = 'rote Beete, rote Rüben und Beete. Noch einmal rote   Beete.';
    expect(words(text, 'rote beete')).toEqual(['rote Beete', 'rote   Beete']);
    expect(words('nur rote Rüben, dann Beete', 'rote beete')).toEqual(['rote', 'Beete']);
    expect(words(text, '"rote rüben"')).toEqual(['rote Rüben']);
  });
  it('keeps positions in folded text', () => {
    expect(foldText('ÄÖÜ ß Straße').length).toBe('ÄÖÜ ß Straße'.length);
    expect(foldText('Èlan')).toBe('elan');
  });
  it('builds the FTS query with phrases and prefixes', () => {
    expect(searchUnits('a "b c" d')).toEqual({ phrases: ['b c'], words: ['a', 'd'] });
    expect(ftsQuery('a "b c"')).toBe('"b c"* AND "a"*');
    expect(ftsQuery('  ')).toBe('');
    // Bounded number of terms.
    expect(searchUnits(Array.from({ length: 40 }, (_, i) => `w${i}`).join(' ')).words).toHaveLength(16);
  });
  it('makes one snippet per place, close places share one and keep the number of their first', () => {
    const text = `Zeile mit Apfel.\n\n${'x '.repeat(80)}\n\nZweiter Apfel und gleich noch ein Apfel hier.\n\n${'y '.repeat(80)}\n\nLetzter Apfel.`;
    const m = matchSnippets(text, 'apfel');
    expect(m.map((x) => x.nth)).toEqual([0, 1, 3]);
    expect(m[1].snippet).toContain('<mark>Apfel</mark> und gleich noch ein <mark>Apfel</mark>');
    expect(m[0].snippet).not.toContain('x x');
  });
  it('keeps whole paragraphs when they are short and cuts long ones at word boundaries', () => {
    const text = '# Titel\n\nDie erste Kirschblüte im Garten.\n\nNoch etwas.';
    expect(matchSnippets(text, 'kirsch')[0].snippet).toBe('Die erste <mark>Kirschblüte</mark> im Garten.');
    // A heading right above is its own place, not glued to the paragraph.
    expect(matchSnippets('# Kirschen\n\nDie erste Kirschblüte.', 'kirsch').map((m) => m.snippet)).toEqual(['# <mark>Kirschen</mark>', 'Die erste <mark>Kirschblüte</mark>.']);
    const long = `${'Wort '.repeat(30)}Kirsche ${'Ende '.repeat(30)}`;
    const s = matchSnippets(long, 'kirsche')[0].snippet;
    expect(s.startsWith('…Wort')).toBe(true);
    expect(s.endsWith('Ende…')).toBe(true);
  });
  it('escapes HTML in snippets', () => {
    expect(matchSnippets('<b>Apfel</b> & Co', 'apfel')[0].snippet).toBe('&lt;b&gt;<mark>Apfel</mark>&lt;/b&gt; &amp; Co');
  });
  it('knows where the indexed body starts', () => {
    expect(bodyOffset('---\ntitle: a\n---\nText')).toBe(17);
    expect(bodyOffset('Text')).toBe(0);
  });
});
