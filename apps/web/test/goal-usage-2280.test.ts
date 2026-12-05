import { describe, expect, it } from 'vitest';
import { goalPresetKeys, goalPresetOf, goalUsageView, parseGoalCommand, shortTokens } from '../src/screens/ai/queue-goal';

/** 2.28 (B1): the goal bar shows what its rounds used – the cached input (cheap) not counted, but in the title. */
describe('goal usage', () => {
  it('short tokens', () => {
    expect(shortTokens(950, 'de-DE')).toBe('950');
    expect(shortTokens(84_400, 'de-DE')).toBe('84 k');
    expect(shortTokens(1_234_567, 'de-DE')).toBe('1,2 Mio.');
  });
  it('counts fresh input and output, names the cache apart', () => {
    expect(goalUsageView(undefined)).toBeNull();
    const v = goalUsageView({ tokensIn: 222_090, cachedIn: 212_000, tokensOut: 4_700, answers: 1 }, 'de-DE')!;
    expect(v.label).toBe('15 k Tokens');
    expect(v.title).toContain('222.090');
    expect(v.title).toContain('aus dem Cache');
    expect(goalUsageView({ tokensIn: 5000, cachedIn: 0, tokensOut: 500, answers: 1 }, 'de-DE')!.title).not.toContain('Cache');
  });
});

/** 2.28 (B2): the start dialog's quick choices and "/goal!" (start at once with the last choice). */
describe('goal start', () => {
  const tools = [
    { key: 'vault:note_read', kind: 'read' as const },
    { key: 'vault:note_write', kind: 'write' as const },
    { key: 'code:run_code', kind: 'danger' as const },
  ];
  it('quick choices pick by kind and are recognised again', () => {
    expect(goalPresetKeys(tools, 'ask')).toEqual([]);
    expect(goalPresetKeys(tools, 'read')).toEqual(['vault:note_read']);
    expect(goalPresetKeys(tools, 'write')).toEqual(['vault:note_read', 'vault:note_write']);
    expect(goalPresetKeys(tools, 'all')).toHaveLength(3);
    expect(goalPresetOf(tools, ['vault:note_write', 'vault:note_read'])).toBe('write');
    expect(goalPresetOf(tools, ['vault:note_write'])).toBeNull();
    expect(goalPresetOf(tools, [])).toBe('ask');
  });
  it('/goal opens the dialog, /goal! starts at once', () => {
    expect(parseGoalCommand('/goal Inbox aufräumen')).toEqual({ kind: 'set', goal: 'Inbox aufräumen' });
    expect(parseGoalCommand('/goal! Inbox aufräumen')).toEqual({ kind: 'set', goal: 'Inbox aufräumen', quick: true });
    expect(parseGoalCommand('/goal pause')).toEqual({ kind: 'pause' });
    expect(parseGoalCommand('/goals')).toBeNull();
  });
});
