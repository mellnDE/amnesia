import { describe, expect, it } from 'vitest';
import { AI_EFFORTS, resolveUserSettings } from '@vault/shared';
import { effortChoice } from '../src/services/ai/antigravity.js';
import { ANTHROPIC_BUDGET } from '../src/services/ai/providers.js';
import { modelsFromCli } from '../src/services/ai/claude-code.js';

/** 2.35 (P3): "Sehr hoch" (xhigh) between "Hoch" and "Maximal", wherever a model offers it. */
describe('reasoning level xhigh', () => {
  it('one list in order, a budget for Anthropic between high and max', () => {
    expect(AI_EFFORTS).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    expect(ANTHROPIC_BUDGET.high).toBeLessThan(ANTHROPIC_BUDGET.xhigh);
    expect(ANTHROPIC_BUDGET.xhigh).toBeLessThan(ANTHROPIC_BUDGET.max);
  });

  it('settings take xhigh; an unknown level falls back to the default instead of breaking the settings', () => {
    expect(resolveUserSettings({ ai: { effort: 'xhigh' } }).ai.effort).toBe('xhigh');
    expect(resolveUserSettings({ ai: { effort: 'ultra' } }).ai.effort).toBe('medium');
  });

  it('Claude Code keeps the xhigh the CLI lists', () => {
    const [m] = modelsFromCli([{ value: 'claude-opus-5-5', displayName: 'Opus 5.5', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max', 'turbo'] }]);
    expect(m.efforts).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
  });

  it('Antigravity: the session gets the wanted level, else the next lower one it offers', () => {
    const session = { configOptions: [{ id: 'thought_level', category: 'thought_level', options: [{ value: 'low' }, { value: 'high' }, { value: 'xhigh' }] }] };
    const req = (effort: string) => ({ think: true, effort }) as never;
    expect(effortChoice(session, req('xhigh'))).toEqual({ configId: 'thought_level', value: 'xhigh' });
    expect(effortChoice(session, req('max'))).toEqual({ configId: 'thought_level', value: 'xhigh' });
    expect(effortChoice(session, req('medium'))).toEqual({ configId: 'thought_level', value: 'low' });
  });
});

describe('a level the model does not offer (P3-01)', () => {
  it('takes the next lower one, never a higher one', async () => {
    const { clampEffort } = await import('@vault/shared');
    expect(clampEffort('xhigh', ['low', 'medium', 'high', 'max'])).toBe('high');
    expect(clampEffort('max', ['low', 'medium', 'high'])).toBe('high');
    expect(clampEffort('medium', ['low', 'high', 'xhigh'])).toBe('low');
    expect(clampEffort('low', ['high', 'xhigh'])).toBe('high');
    expect(clampEffort('high', [])).toBeNull();
  });
});
