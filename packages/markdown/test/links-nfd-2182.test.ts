import { describe, expect, it } from 'vitest';
import { createLinkResolver } from '../src/index';

/**
 * Q-70 (2.18.2): file names from outside (Finder, SMB) are often in NFD, links typed in the editor in NFC. Both mean
 * the same file – resolving (and with it backlinks and following a link) must not depend on the Unicode form.
 */
describe('link resolution regardless of the Unicode form (Q-70)', () => {
  const nfd = (s: string) => s.normalize('NFD');
  const nfc = (s: string) => s.normalize('NFC');
  const files = [nfd('Käse.md'), nfd('Rezepte/Brühe.md'), nfd('Bilder/Müsli.png'), nfc('Öl.md')];
  const resolve = createLinkResolver(files);

  it('an NFC link finds the NFD file (and returns its real name)', () => {
    expect(resolve(nfc('Käse'))).toBe(nfd('Käse.md'));
    expect(resolve(nfc('käse.md'))).toBe(nfd('Käse.md'));
    expect(resolve(nfc('Brühe'))).toBe(nfd('Rezepte/Brühe.md'));
    expect(resolve(nfc('Rezepte/Brühe'))).toBe(nfd('Rezepte/Brühe.md'));
    expect(resolve(nfc('Müsli.png'))).toBe(nfd('Bilder/Müsli.png'));
  });

  it('an exact match in the stored form wins over the other form (no existing resolution changes)', () => {
    // Both forms exist (two files on Linux): each link finds its own spelling first, as before.
    const both = createLinkResolver([nfd('Käse.md'), nfc('Sub/Käse.md')]);
    expect(both(nfd('Käse'))).toBe(nfd('Käse.md'));
    expect(both(nfc('Käse'))).toBe(nfc('Sub/Käse.md'));
    expect(both(nfc('Sub/Käse'))).toBe(nfc('Sub/Käse.md'));
  });

  it('an NFD link finds the NFC file; relative and folder-relative links too', () => {
    expect(resolve(nfd('Öl'))).toBe(nfc('Öl.md'));
    expect(resolve(nfc('./Brühe'), nfd('Rezepte/Suppe.md'))).toBe(nfd('Rezepte/Brühe.md'));
    expect(resolve(nfc('../Käse'), nfc('Rezepte/Suppe.md'))).toBe(nfd('Käse.md'));
    const nested = createLinkResolver([nfd('Küche/Rezepte/Brühe.md'), 'Brühe.md']);
    // Next to the linking note first (folder of the note in another form than the file's).
    expect(nested(nfc('Rezepte/Brühe'), nfc('Küche/Index.md'))).toBe(nfd('Küche/Rezepte/Brühe.md'));
  });
});
