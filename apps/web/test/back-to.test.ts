import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { dismissBack, jumped, placeLabel, placeOf, rememberHere, useBackTo } from '../src/lib/back-to';
import { parseRoute } from '../src/lib/router';

// Node has no location: a bare one is enough (the module only reads and sets the hash).
const loc = { hash: '' };
const had = 'location' in globalThis;
(globalThis as { location?: unknown }).location = loc;
afterAll(() => {
  if (!had) delete (globalThis as { location?: unknown }).location;
});

const jump = (from: string, to: string, names?: (id: string) => string | undefined) => {
  loc.hash = from;
  rememberHere();
  loc.hash = to;
  jumped(names);
  return useBackTo.getState().back;
};

describe('back to …', () => {
  beforeEach(() => dismissBack());

  it('treats the notes of one vault as one place', () => {
    expect(placeOf(parseRoute('#/vault/a/Eins.md'))).toBe(placeOf(parseRoute('#/vault/a/Zwei.md')));
    expect(placeOf(parseRoute('#/vault/a'))).not.toBe(placeOf(parseRoute('#/vault/b')));
    expect(placeOf(parseRoute('#/'))).toBe('home');
  });

  it('names the page left: the note, else the vault, else the page', () => {
    expect(placeLabel(parseRoute('#/vault/a/Ordner/Meine%20Spiele.md'))).toBe('Meine Spiele');
    expect(placeLabel(parseRoute('#/vault/a'), (id) => (id === 'a' ? 'Gaming' : undefined))).toBe('Gaming');
    expect(placeLabel(parseRoute('#/'))).toBe('Meine Vaults');
  });

  it('offers the way back only after a jump to another place', () => {
    expect(jump('#/vault/a/Eins.md', '#/vault/a/Zwei.md')).toBeNull();
    const back = jump('#/vault/a/Eins.md', '#/vault/b');
    expect(back).toMatchObject({ href: '#/vault/a/Eins.md', label: 'Eins', from: 'vault:a' });
    expect(jump('#/', '#/vault/b')).toMatchObject({ href: '#/', label: 'Meine Vaults' });
  });

  it('needs a remembered start', () => {
    loc.hash = '#/vault/b';
    jumped();
    expect(useBackTo.getState().back).toBeNull();
  });
});
