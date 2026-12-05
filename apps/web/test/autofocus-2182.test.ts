import { describe, expect, it } from 'vitest';
import { mayAutofocus } from '../src/workspace/autofocus';

/** Tester W4-B: a freshly built editor took the focus from the just opened palette; Enter went into the note. */
describe('a new editor takes the focus only when it is free', () => {
  const doc = (active: object | null, modal = false) =>
    ({ activeElement: active, querySelector: (s: string) => (modal && s === '.modal-backdrop' ? {} : null) }) as unknown as Document;
  const el = (tag: string, editable = false) => ({ matches: (sel: string) => sel.split(', ').includes(tag), isContentEditable: editable });

  it('not while the palette or another dialog is open', () => {
    expect(mayAutofocus(doc(el('input'), true))).toBe(false);
    expect(mayAutofocus(doc(el('div'), true))).toBe(false);
  });
  it('not away from a field the user types in', () => {
    expect(mayAutofocus(doc(el('input')))).toBe(false);
    expect(mayAutofocus(doc(el('textarea')))).toBe(false);
    expect(mayAutofocus(doc(el('div', true)))).toBe(false);
  });
  it('from the page, a tree row, a tab or a button', () => {
    expect(mayAutofocus(doc(null))).toBe(true);
    expect(mayAutofocus(doc(el('body')))).toBe(true);
    expect(mayAutofocus(doc(el('button')))).toBe(true);
  });
});
