import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { noteMention, type AiHelperDTO } from '@vault/shared';
import { helperMentions } from '../src/screens/ai/helpers';

/**
 * 2.32 F-16: "@Name" of a helper in the input – the query ends after a helper's full name (the menu closed, further
 * words are no part of the name), the mentions are found for the highlight and the chip in the sent question.
 */

const helper = (name: string, o: Partial<AiHelperDTO> = {}): AiHelperDTO => ({ id: name, name, modelId: 'm', modelName: 'M', usable: true, contextWindow: null, description: '', instructions: '', icon: null, color: null, createdAt: '', ...o });

describe('the @ query with helpers', () => {
  const helpers = ['Designer', 'Coder'];
  it('ends after the full name and a blank or a sign', () => {
    const t1 = 'Bitte @Designer ';
    expect(noteMention(t1, t1.length, { helpers })).toBeNull();
    const t2 = 'Bitte @Designer mach ein Bild';
    expect(noteMention(t2, t2.length, { helpers })).toBeNull();
    const t3 = 'Frag @coder, ob';
    expect(noteMention(t3, t3.length, { helpers })).toBeNull();
  });

  it('is still open while the name is typed, and for notes with blanks', () => {
    expect(noteMention('Bitte @Desi', 11, { helpers })?.query).toBe('Desi');
    expect(noteMention('Bitte @Designer', 15, { helpers })?.query).toBe('Designer');
    // A longer word that starts like a helper is a note query.
    expect(noteMention('@Designerin', 11, { helpers })?.query).toBe('Designerin');
    expect(noteMention('@Meine Notiz', 12, { helpers })?.query).toBe('Meine Notiz');
    // Without helpers as before.
    expect(noteMention('@Designer mach', 14)?.query).toBe('Designer mach');
  });
});

describe('helperMentions', () => {
  const list = [helper('Designer', { color: 'pink', icon: 'palette' }), helper('Coder')];
  it('finds known names in any case, at the start, after blanks and opening signs', () => {
    const text = '@designer mach ein Bild (@Coder prüft) und @Unbekannt bleibt';
    const m = helperMentions(text, list);
    expect(m.map((x) => [text.slice(x.from, x.to), x.helper.name])).toEqual([
      ['@designer', 'Designer'],
      ['@Coder', 'Coder'],
    ]);
  });

  it('no mention inside e-mail addresses or longer words', () => {
    expect(helperMentions('mail an a@Designer.de', list)).toEqual([]);
    expect(helperMentions('@Designerin', list)).toEqual([]);
    expect(helperMentions('kein at', list)).toEqual([]);
    expect(helperMentions('@Designer', [])).toEqual([]);
  });

  it('the input has the highlight behind the textarea and Backspace takes the whole name', () => {
    const src = fs.readFileSync(path.join(__dirname, '../src/screens/ai/Composer.tsx'), 'utf8');
    expect(src).toMatch(/<div className="ai-input-wrap">\s*<MentionHighlight text=\{text\} mentions=\{mentions\} area=\{area\} \/>/);
    expect(src).toContain('noteMention(text, caret, { helpers: helperNames })');
    expect(src).toContain("at === m.to || (at === m.to + 1 && text[m.to] === ' ')");
  });
});
