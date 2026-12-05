/// <reference types="node" />
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { caretLater, type CaretField } from '../src/screens/ai/note-context';

/**
 * 2.19.1 B-1: after a note was picked in the @ menu, the composer put the caret back in the next frame – also when
 * typing had gone on meanwhile ("Was steht in @Ge" ⏎ " [[Geh" fast → "Was steht in eh [[G").
 */

/** A textarea stand-in: typing goes in at the caret. */
function field(value: string): CaretField & { caret: number; type(text: string): void; focused: number } {
  return {
    value,
    caret: value.length,
    focused: 0,
    focus() {
      this.focused++;
    },
    setSelectionRange(a: number) {
      this.caret = a;
    },
    type(text: string) {
      this.value = this.value.slice(0, this.caret) + text + this.value.slice(this.caret);
      this.caret += text.length;
    },
  };
}

/** Frames run by hand. */
function frames() {
  const queue: (() => void)[] = [];
  return { frame: (run: () => void) => queue.push(run), flush: () => queue.splice(0).forEach((run) => run()) };
}

describe('B-1: caret after picking a note', () => {
  it('typing before the frame keeps its text and caret (the scrambled case)', () => {
    const before = 'Was steht in @Ge';
    const next = 'Was steht in ';
    const el = field(before);
    const f = frames();
    let caretState = -1;
    caretLater(() => el, next, next.length, { before, frame: f.frame, done: (p) => (caretState = p) });
    // React renders the new value (caret at the end), then the user types on before the frame.
    el.value = next;
    el.caret = next.length;
    el.type(' [[Geh');
    f.flush();
    el.type('t');
    expect(el.value).toBe('Was steht in  [[Geht');
    expect(caretState).toBe(-1);
  });

  it('nothing typed: the caret goes where the mention was (also mid-text)', () => {
    const before = 'Frag @Zi und mehr';
    const next = 'Frag  und mehr';
    const el = field(before);
    const f = frames();
    let caretState = -1;
    caretLater(() => el, next, 5, { before, frame: f.frame, done: (p) => (caretState = p) });
    el.value = next;
    f.flush();
    expect(el.caret).toBe(5);
    expect(el.focused).toBe(1);
    expect(caretState).toBe(5);
  });

  it('not rendered yet in the first frame: tried again (a few times), then given up', () => {
    const el = field('alt');
    const f = frames();
    caretLater(() => el, 'neu', 'end', { before: 'alt', frame: f.frame, tries: 3 });
    f.flush();
    expect(el.focused).toBe(0);
    el.value = 'neu';
    f.flush();
    expect(el.caret).toBe(3);
    // Never rendered: no endless frames.
    const stuck = field('alt');
    const g = frames();
    caretLater(() => stuck, 'neu', 'end', { before: 'alt', frame: g.frame, tries: 3 });
    for (let i = 0; i < 10; i++) g.flush();
    expect(stuck.focused).toBe(0);
  });

  it('the composer sets no caret in a frame without that check (pickNote, "@" from the menu, suggestions, prompts)', () => {
    const src = fs.readFileSync(path.resolve(new URL('.', import.meta.url).pathname, '../src/screens/ai/Composer.tsx'), 'utf8');
    expect(src).not.toMatch(/setSelectionRange/);
    expect(src.match(/caretLater\(/g)?.length).toBeGreaterThanOrEqual(4);
  });
});
