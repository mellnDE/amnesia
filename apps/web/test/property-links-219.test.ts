import { describe, expect, it } from 'vitest';
import { propertyParts, singleLink } from '../src/workspace/property-links';

/** 2.19 U-L (Q-37): links in properties are shown as links and open the note, like Obsidian. */

describe('propertyParts', () => {
  it('a wikilink as the value (as YAML stores "[[Notiz]]")', () => {
    expect(propertyParts('[[Notiz]]')).toEqual([{ kind: 'link', text: 'Notiz', target: 'Notiz' }]);
  });

  it('alias, heading and block parts, a folder path, .md', () => {
    expect(propertyParts('[[Ordner/Notiz#Teil|Anzeige]]')).toEqual([{ kind: 'link', text: 'Anzeige', target: 'Ordner/Notiz', heading: 'Teil' }]);
    expect(propertyParts('[[Notiz.md#^abc]]')).toEqual([{ kind: 'link', text: 'Notiz > ^abc', target: 'Notiz.md', heading: '^abc' }]);
  });

  it('wikilinks within text (like Obsidian), the rest as text', () => {
    expect(propertyParts('siehe [[A]] und [[B|bee]]!')).toEqual([
      { kind: 'text', text: 'siehe ' },
      { kind: 'link', text: 'A', target: 'A' },
      { kind: 'text', text: ' und ' },
      { kind: 'link', text: 'bee', target: 'B' },
      { kind: 'text', text: '!' },
    ]);
  });

  it('a Markdown link or a web address as the whole value', () => {
    expect(propertyParts('[Ziel neu](Ziel%20neu.md#Teil%201)')).toEqual([{ kind: 'link', text: 'Ziel neu', target: 'Ziel neu.md', heading: 'Teil 1' }]);
    expect(propertyParts('[Seite](https://example.org)')).toEqual([{ kind: 'url', text: 'Seite', url: 'https://example.org' }]);
    expect(propertyParts('https://example.org/a?b=1')).toEqual([{ kind: 'url', text: 'https://example.org/a?b=1', url: 'https://example.org/a?b=1' }]);
  });

  it('no links: null (shown as plain text); no script addresses', () => {
    expect(propertyParts('nur Text')).toBeNull();
    expect(propertyParts('[[]]')).toBeNull();
    expect(propertyParts('text [x](y.md) mehr')).toBeNull();
    expect(propertyParts('javascript:alert(1)')).toBeNull();
    expect(propertyParts('[x](javascript:alert(1))')).toBeNull();
  });
});

describe('singleLink (list items as chips)', () => {
  it('only an item that is one link', () => {
    expect(singleLink('[[A|Alpha]]')).toEqual({ kind: 'link', text: 'Alpha', target: 'A' });
    expect(singleLink(' [[A]] ')).toEqual({ kind: 'link', text: 'A', target: 'A' });
    expect(singleLink('[[A]] und [[B]]')).toBeNull();
    expect(singleLink('vor [[A]]')).toBeNull();
    expect(singleLink('Text')).toBeNull();
  });
});
