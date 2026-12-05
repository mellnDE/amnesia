import { afterEach, describe, expect, it } from 'vitest';
import { aiServerSettingsSchema, AI_SERVER_DEFAULTS, createSseParser, messagePath, newestLeaf, resolveUserSettings, setLanguage, siblings, userSettingsPatchSchema } from '@vault/shared';
import { nextStatusWord, statusWords } from '../src/screens/ai/status-words';

/** 2.3: helpers of Ask AI shared by server and clients. */

const msg = (id: string, parentId: string | null, role: 'user' | 'assistant', at: number) => ({ id, parentId, role, createdAt: new Date(at).toISOString() });

afterEach(() => setLanguage('de'));

describe('server-sent events', () => {
  it('parses events split across chunks, CRLF, comments and multi-line data', () => {
    const out: [string, string][] = [];
    const p = createSseParser((e, d) => out.push([e, d]));
    p.push('event: delta\ndata: {"a"');
    p.push(':1}\n\n: ping\n\nda');
    p.push('ta: eins\r\ndata: zwei\r\n\r\n');
    p.push('data: ohne Leerzeile am Ende');
    p.end();
    expect(out).toEqual([
      ['delta', '{"a":1}'],
      ['message', 'eins\nzwei'],
      ['message', 'ohne Leerzeile am Ende'],
    ]);
  });
});

describe('message tree', () => {
  // q1 → a1, a2 (regenerated); q1' (edit of q1) → a3
  const list = [msg('q1', null, 'user', 1), msg('a1', 'q1', 'assistant', 2), msg('a2', 'q1', 'assistant', 3), msg('q1b', null, 'user', 4), msg('a3', 'q1b', 'assistant', 5)];

  it('follows the parents from a leaf', () => {
    expect(messagePath(list, 'a2').map((m) => m.id)).toEqual(['q1', 'a2']);
    expect(messagePath(list, 'a3').map((m) => m.id)).toEqual(['q1b', 'a3']);
    expect(messagePath(list, null)).toEqual([]);
    expect(messagePath(list, 'gibts-nicht')).toEqual([]);
  });

  it('finds variants and the newest leaf below a message', () => {
    expect(siblings(list, list[1]).map((m) => m.id)).toEqual(['a1', 'a2']);
    expect(siblings(list, list[3]).map((m) => m.id)).toEqual(['q1', 'q1b']);
    expect(newestLeaf(list, 'q1')).toBe('a2');
    expect(newestLeaf(list, 'a1')).toBe('a1');
  });

  it('survives a cycle in broken data', () => {
    const loop = [msg('x', 'y', 'user', 1), msg('y', 'x', 'assistant', 2)];
    expect(messagePath(loop, 'y').map((m) => m.id)).toEqual(['x', 'y']);
  });
});

describe('settings', () => {
  it('completes the personal Ask AI settings and rejects invalid values', () => {
    const s = resolveUserSettings({ ai: { temperature: 7, systemPrompt: 'Hallo', enterSends: 'ja' } });
    expect(s.ai).toMatchObject({ defaultModel: '', systemPrompt: 'Hallo', temperature: null, enterSends: true, spotlightEnter: true, statusMessages: true });
    // 2.4: web search off, thinking on, memory on but no automatic learning, follow-ups on.
    expect(s.ai).toMatchObject({ webSearch: false, think: true, showReasoning: false, memory: true, memoryAuto: false, followUps: true });
    expect(resolveUserSettings({ ai: { memoryAuto: 'ja', webSearch: true } }).ai).toMatchObject({ memoryAuto: false, webSearch: true });
    expect(userSettingsPatchSchema.safeParse({ ai: { temperature: 0.7, maxTokens: null } }).success).toBe(true);
    expect(userSettingsPatchSchema.safeParse({ ai: { temperature: 3 } }).success).toBe(false);
  });

  it('has valid server defaults', () => {
    expect(aiServerSettingsSchema.parse(AI_SERVER_DEFAULTS)).toEqual(AI_SERVER_DEFAULTS);
    // Web search needs an address from the admin; memory and follow-ups are allowed.
    expect(AI_SERVER_DEFAULTS.webSearch).toMatchObject({ enabled: false, url: '' });
    expect(AI_SERVER_DEFAULTS).toMatchObject({ memory: true, followUps: true });
  });
});

describe('status words', () => {
  it('never repeats the previous word and follows the language', () => {
    let w: string | null = null;
    for (let i = 0; i < 200; i++) {
      const next = nextStatusWord(w);
      expect(next).not.toBe(w);
      w = next;
    }
    // Even when the random source picks the same word again.
    const first = statusWords()[0];
    expect(nextStatusWord(first, () => 0)).not.toBe(first);
    expect(statusWords()).toContain('Grübelt');
    setLanguage('en');
    expect(statusWords()).toContain('Dilly-dallying');
  });
});
