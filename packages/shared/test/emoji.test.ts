import { describe, expect, it } from 'vitest';
import { EMOJI_LIST, lookupEmoji, searchEmojis } from '../src/emoji-data.js';

describe('emoji dataset', () => {
  it('contains 400-550 curated entries with unique codes and non-conflicting aliases', () => {
    expect(EMOJI_LIST.length).toBeGreaterThanOrEqual(400);
    expect(EMOJI_LIST.length).toBeLessThanOrEqual(550);

    const seenCodes = new Set<string>();
    const seenAll = new Set<string>();

    for (const entry of EMOJI_LIST) {
      expect(entry.emoji.trim().length).toBeGreaterThan(0);
      const code = entry.code.toLowerCase();
      expect(seenCodes.has(code), `duplicate code: ${code}`).toBe(false);
      expect(seenAll.has(code), `code collides with alias: ${code}`).toBe(false);
      seenCodes.add(code);
      seenAll.add(code);

      for (const alias of entry.aliases ?? []) {
        const a = alias.toLowerCase();
        expect(seenAll.has(a), `duplicate/conflicting alias: ${a} (on ${code})`).toBe(false);
        seenAll.add(a);
      }
    }
  });

  it('looks up emojis case-insensitively by code or alias', () => {
    expect(lookupEmoji('joy')).toBe('😂');
    expect(lookupEmoji('JOY')).toBe('😂');
    expect(lookupEmoji('+1')).toBe('👍');
    expect(lookupEmoji('thumbsup')).toBe('👍');
    expect(lookupEmoji('check')).toBe('✅');
    expect(lookupEmoji('white_check_mark')).toBe('✅');
    expect(lookupEmoji('mind_blown')).toBe('🤯');
    expect(lookupEmoji('warn')).toBe('⚠️');
    expect(lookupEmoji('nonexistent_code_xyz')).toBeNull();
    expect(lookupEmoji('')).toBeNull();
  });

  it('returns popular emojis when query is empty', () => {
    const top = searchEmojis('', 10);
    expect(top).toHaveLength(10);
    expect(top[0].code).toBe('joy');
    expect(top.some((e) => e.code === 'heart')).toBe(true);
    expect(top.some((e) => e.code === 'rocket')).toBe(true);
  });

  it('ranks exact code/alias match first, then prefixes, then German keywords and substrings', () => {
    const joy = searchEmojis('joy');
    expect(joy[0].code).toBe('joy');

    const plus1 = searchEmojis('+1');
    expect(plus1[0].code).toBe('thumbsup');

    const firePrefix = searchEmojis('fir');
    expect(firePrefix[0].code).toBe('fire');

    // German keyword search (including umlaut folding)
    const rakete = searchEmojis('rakete');
    expect(rakete[0].code).toBe('rocket');

    const lachen = searchEmojis('lachen');
    expect(lachen.some((e) => e.code === 'joy')).toBe(true);

    const schluessel = searchEmojis('schluessel');
    expect(schluessel[0].code).toBe('key');

    const schlüssel = searchEmojis('schlüssel');
    expect(schlüssel[0].code).toBe('key');
  });

  it('respects the limit parameter', () => {
    expect(searchEmojis('a', 5).length).toBeLessThanOrEqual(5);
    expect(searchEmojis('', 3)).toHaveLength(3);
    expect(searchEmojis('joy', 0)).toEqual([]);
  });
});
