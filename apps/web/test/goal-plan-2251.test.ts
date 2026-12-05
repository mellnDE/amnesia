import { afterEach, describe, expect, it } from 'vitest';
import { setLanguage, type AiGoalDTO } from '@vault/shared';
import { goalCheckText, goalPlanView, goalView, userMark } from '../src/screens/ai/queue-goal';

// 2.25.1 (D2): /goal like Claude Code – the round plan and the check of each round in the goal bar.

const goal = (patch: Partial<AiGoalDTO> = {}): AiGoalDTO => ({ chatId: 'c', goal: 'Aufräumen', status: 'active', turnsUsed: 2, maxTurns: 5, summary: '', createdAt: '', updatedAt: '', ...patch });

afterEach(() => setLanguage('de'));

describe('goal plan view', () => {
  it('nothing without plan and checks', () => {
    expect(goalPlanView(goal())).toBeNull();
    expect(goalPlanView(goal({ plan: [], checks: [] }))).toBeNull();
  });

  it('shows the rounds done, the focus now and the last check; rows with their checks', () => {
    const v = goalPlanView(
      goal({
        plan: [
          { focus: 'Lesen', state: 'done', turn: 1 },
          { focus: 'Schreiben', state: 'current', turn: 2 },
          { focus: 'Prüfen', state: 'open' },
        ],
        checks: [{ turn: 1, reached: false, reason: 'Fehlt noch', next: 'Schreiben', source: 'checker', at: '' }],
        focus: 'Schreiben',
      }),
    )!;
    expect(v.line).toBe('Plan: 1 von 3 Runden erledigt');
    expect(v.focus).toBe('Schreiben');
    expect(v.last).toBe('Prüfung nach Runde 1: noch nicht erreicht');
    expect(v.lastReason).toBe('Fehlt noch');
    expect(v.rows.map((r) => r.meta)).toEqual(['Runde 1 · noch nicht erreicht', 'Runde 2 · läuft', 'offen']);
    expect(v.rows[0].check?.reason).toBe('Fehlt noch');
    expect(v.loose).toEqual([]);
  });

  it('a paused goal says "als Nächstes"; a reached one shows no focus', () => {
    const plan = [{ focus: 'X', state: 'current' as const, turn: 2 }];
    expect(goalPlanView(goal({ status: 'paused', plan, focus: 'X' }))!.rows[0].meta).toBe('Runde 2 · als Nächstes');
    expect(goalPlanView(goal({ status: 'done', plan: [{ focus: 'X', state: 'done', turn: 2 }], focus: 'X' }))!.focus).toBe('');
  });

  it('words of a check, in English too', () => {
    expect(goalCheckText({ reached: true, source: 'checker' })).toBe('erreicht');
    expect(goalCheckText({ reached: true, source: 'claim' })).toBe('laut KI erreicht');
    expect(goalCheckText({ reached: false, blocked: true, source: 'checker' })).toBe('braucht dich');
    setLanguage('en');
    expect(goalCheckText({ reached: false, source: 'fallback' })).toBe('not reached yet');
    expect(goalPlanView(goal({ plan: [{ focus: 'A', state: 'open' }] }))!.line).toBe('Plan: 0 of 1 rounds done');
  });

  it('readers get the checks without reasons; checks of rounds without a row are kept', () => {
    const v = goalPlanView(goal({ plan: [], checks: [{ turn: 1, reached: false, reason: '', source: 'checker', at: '' }] }))!;
    expect(v.line).toBe('Prüfungen');
    expect(v.loose).toHaveLength(1);
    expect(v.lastReason).toBe('');
  });

  it('the line of a later round names its focus', () => {
    expect(userMark({ role: 'user', extra: { auto: { kind: 'goal', turn: 2, max: 4, focus: 'Testen' } } })).toEqual({ kind: 'turn', label: 'Weiter am Ziel (Runde 2 von 4) · Fokus: Testen' });
    expect(userMark({ role: 'user', extra: { auto: { kind: 'goal', turn: 2, max: 4 } } })).toEqual({ kind: 'turn', label: 'Weiter am Ziel (Runde 2 von 4)' });
  });

  // Abnahme 2.25.1: the step bar showed the round budget (3 of 10) next to "Plan: 3 von 3 Runden erledigt".
  it('the step bar follows the plan: rounds done of the plan, full once reached; without a plan the budget', () => {
    const plan = [
      { focus: 'A', state: 'done' as const, turn: 1 },
      { focus: 'B', state: 'done' as const, turn: 2 },
      { focus: 'C', state: 'current' as const, turn: 3 },
    ];
    expect(goalView(goal({ status: 'active', turnsUsed: 2, maxTurns: 10, plan })).steps).toEqual({ on: 2, all: 3 });
    const done = plan.map((p) => ({ ...p, state: 'done' as const }));
    expect(goalView(goal({ status: 'done', turnsUsed: 3, maxTurns: 10, plan: done })).steps).toEqual({ on: 3, all: 3 });
    // Reached early (the last planned round not marked done): still full.
    expect(goalView(goal({ status: 'done', turnsUsed: 2, maxTurns: 10, plan })).steps).toEqual({ on: 3, all: 3 });
    expect(goalView(goal({ status: 'done', turnsUsed: 3, maxTurns: 10 })).steps).toEqual({ on: 3, all: 3 });
    expect(goalView(goal({ status: 'active', turnsUsed: 2, maxTurns: 5, plan: [] })).steps).toEqual({ on: 2, all: 5 });
    expect(goalView(goal({ status: 'active', turnsUsed: 2, maxTurns: 40 })).steps).toBeNull();
  });
});
