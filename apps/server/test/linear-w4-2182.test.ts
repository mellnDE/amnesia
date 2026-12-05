import { describe, expect, it } from 'vitest';
import { chatTitleOf } from '../src/services/ai/ai-service.js';
import { sentenceOpen } from '../src/services/ai/live/live-service.js';
import { quickChat } from '../src/services/ai/live/voice-prompt.js';

/** 2.18.2 Welle 4 (W4-L″): trailing runs cut by a loop instead of `/[…]+$/` (quadratic on long runs). */

const time = (f: () => unknown) => {
  const t0 = performance.now();
  f();
  return performance.now() - t0;
};
const dots = '.'.repeat(40_000);

describe('long runs at the end of a model answer or an utterance', () => {
  it('chat title, sentenceOpen and quickChat stay fast', () => {
    expect(time(() => chatTitleOf('Titel' + ' .'.repeat(20_000) + 'x'))).toBeLessThan(1000);
    expect(time(() => sentenceOpen(dots + 'x'))).toBeLessThan(1000);
    expect(time(() => quickChat(dots + 'x'))).toBeLessThan(1000);
    expect(time(() => quickChat('.,'.repeat(20_000) + 'x'))).toBeLessThan(1000);
  });

  it('give the same results as before on normal text', () => {
    expect(chatTitleOf('<think>hm</think>\nTitel: „Einkaufsliste für Samstag“.\nmehr')).toBe('Einkaufsliste für Samstag');
    expect(chatTitleOf('**Reiseplanung**')).toBe('Reiseplanung');
    expect(chatTitleOf('\n\n')).toBeUndefined();
    expect(sentenceOpen('Ich wollte noch fragen, und...')).toBe(true);
    expect(sentenceOpen('Das war alles.')).toBe(false);
    expect(quickChat('Danke dir!!')).toBe(true);
    expect(quickChat('Hallo...,')).toBe(true);
  });
});
