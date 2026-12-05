import { describe, expect, it } from 'vitest';
import { createLinkResolver, extractMetadata, rewriteLinks, vaultHref } from '../src/index';

/* 2.18.2 Paket RS, Q-69: renaming to a name a wikilink cannot carry (#, ^, [, ]) must not break links. */

function rename(content: string, from: string, to: string, files: string[], format: 'shortest' | 'relative' | 'absolute' = 'shortest', notePath = 'Notiz.md') {
  const resolveOld = createLinkResolver(files);
  const allPaths = files.map((p) => (p === from ? to : p));
  return rewriteLinks(content, { oldPath: notePath, newPath: notePath, moved: new Map([[from, to]]), resolveOld, allPaths, format });
}

describe('Q-69: wikilinks to names with # ^ [ ]', () => {
  const files = ['Notiz.md', 'Ziel.md', 'Ordner/Bild.png'];

  it('[[Ziel]] → Markdown link with encoded target instead of [[Ziel#1]]', () => {
    const out = rename('Siehe [[Ziel]].', 'Ziel.md', 'Ziel#1.md', files)!;
    expect(out).not.toContain('[[Ziel#1]]');
    expect(out).toBe('Siehe [Ziel#1](Ziel%231.md).');
    // The new link points to the renamed note again.
    const link = extractMetadata(out).mdLinks[0]!;
    expect(link).toBe('Ziel#1.md');
    expect(vaultHref('Ziel%231.md')).toEqual({ target: 'Ziel#1.md', heading: undefined });
  });

  it('keeps alias and heading; block references stay readable', () => {
    expect(rename('[[Ziel|Anzeige]]', 'Ziel.md', 'Ziel^2.md', files)).toBe('[Anzeige](Ziel%5E2.md)');
    expect(rename('[[Ziel#Teil A]]', 'Ziel.md', 'Ziel [x].md', files)).toBe('[Ziel \\[x\\] > Teil A](Ziel%20%5Bx%5D.md#Teil%20A)');
    expect(rename('[[Ziel#^abc]]', 'Ziel.md', 'Z#1.md', files)).toBe('[Z#1 > ^abc](Z%231.md#^abc)');
  });

  it('embeds stay embeds; in a subfolder the path is relative to the note', () => {
    expect(rename('![[Bild.png]]', 'Ordner/Bild.png', 'Ordner/Bild#1.png', files)).toBe('![Bild#1.png](Ordner/Bild%231.png)');
    expect(rename('![[Bild.png|300]]', 'Ordner/Bild.png', 'Ordner/Bild#1.png', files)).toBe('![Bild#1.png|300](Ordner/Bild%231.png)');
  });

  it('names without such characters keep wikilinks (unchanged behaviour)', () => {
    expect(rename('[[Ziel]]', 'Ziel.md', 'Ziel neu.md', files)).toBe('[[Ziel neu]]');
  });

  it('Markdown links in <…> keep "#" of the name encoded (else it would start the heading)', () => {
    expect(rename('[a](<Ziel.md>)', 'Ziel.md', 'Ziel#1.md', files)).toBe('[a](<Ziel%231.md>)');
    expect(rename('[a](Ziel.md)', 'Ziel.md', 'Ziel#1.md', files)).toBe('[a](Ziel%231.md)');
  });

  it('names with parentheses: ( and ) are encoded, and a second rename finds the link again (Prüfer RS-2)', () => {
    const files = ['Notiz.md', 'Rechnung.md'];
    const once = rename('Siehe [[Rechnung#Summe (netto)]].', 'Rechnung.md', 'Name (x)#1.md', files)!;
    expect(once).toBe('Siehe [Name (x)#1 > Summe (netto)](Name%20%28x%29%231.md#Summe%20%28netto%29).');
    expect(extractMetadata(once).mdLinks).toEqual(['Name (x)#1.md']);
    const twice = rename(once, 'Name (x)#1.md', 'Name (y)#2.md', ['Notiz.md', 'Name (x)#1.md'])!;
    expect(twice).toBe('Siehe [Name (x)#1 > Summe (netto)](Name%20%28y%29%232.md#Summe%20%28netto%29).');
    expect(extractMetadata(twice).mdLinks).toEqual(['Name (y)#2.md']);
  });
});
