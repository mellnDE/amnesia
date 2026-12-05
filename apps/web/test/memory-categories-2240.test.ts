import { describe, expect, it } from 'vitest';
import { memoryCategoryList, setLanguage } from '@vault/shared';
import { memoryCategoryLabel, memoryPlaceLabel } from '../src/screens/ai/memory-categories';

/** 2.24: labels of memory categories come from the user's list (own ones by name), not from a fixed map. */
describe('memory category labels', () => {
  const list = memoryCategoryList([{ id: 'aq1', name: 'Aquaristik', description: 'Becken' }]);

  it('names fixed categories in the language of the app and own ones by their name', () => {
    setLanguage('de');
    expect(memoryCategoryLabel('arbeit', list)).toBe('Arbeit & Projekte');
    expect(memoryCategoryLabel('u:aq1', list)).toBe('Aquaristik');
    expect(memoryPlaceLabel({ category: 'u:aq1', topic: 'Becken' }, list)).toBe('Aquaristik › Becken');
    expect(memoryPlaceLabel({ category: 'person' }, list)).toBe('Person');
    setLanguage('en');
    expect(memoryCategoryLabel('sonstiges', list)).toBe('Other');
    // Own names are the user's: never translated.
    expect(memoryCategoryLabel('u:aq1', list)).toBe('Aquaristik');
    setLanguage('de');
  });

  it('reads a deleted or unknown category as „Sonstiges“, like the server', () => {
    expect(memoryCategoryLabel('u:weg', list)).toBe('Sonstiges');
    expect(memoryCategoryLabel(undefined, list)).toBe('Sonstiges');
    expect(memoryPlaceLabel({ category: 'u:weg', topic: 'Alt' }, [])).toBe('Sonstiges › Alt');
  });
});
