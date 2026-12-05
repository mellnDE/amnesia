import { describe, expect, it, vi } from 'vitest';
import { requestBodyFocus, requestTitleEdit, takeBodyFocus, takeTitleEdit, titleEditPending } from '../src/workspace/title-focus';

/** 2.15.0: a new note starts in its title; Tab or Enter there goes on into the text (also into a new editor). */
describe('focus around the title of a note', () => {
  it('a title edit is taken once; the editor leaves the focus to it for a moment longer', () => {
    vi.useFakeTimers();
    requestTitleEdit('Neu.md');
    expect(titleEditPending('Neu.md')).toBe(true);
    expect(takeTitleEdit('Neu.md')).toBe(true);
    // The editor of the note may mount around it: no second edit, but still no focus for the editor.
    expect(takeTitleEdit('Neu.md')).toBe(false);
    expect(titleEditPending('Neu.md')).toBe(true);
    vi.advanceTimersByTime(1500);
    expect(titleEditPending('Neu.md')).toBe(false);
    // Too late: nothing.
    requestTitleEdit('Alt.md');
    vi.advanceTimersByTime(11_000);
    expect(takeTitleEdit('Alt.md')).toBe(false);
    vi.useRealTimers();
  });

  it('the body focus waits for the renamed note, once', () => {
    requestBodyFocus('Packliste.md');
    expect(takeBodyFocus('Unbenannt.md')).toBe(false);
    expect(takeBodyFocus('Packliste.md')).toBe(true);
    expect(takeBodyFocus('Packliste.md')).toBe(false);
  });
});
