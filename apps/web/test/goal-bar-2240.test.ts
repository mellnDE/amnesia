import { afterEach, describe, expect, it } from 'vitest';
import { setLanguage, type AiGoalDTO, type AiMessageDTO } from '@vault/shared';
import { goalProgressView, goalToolsLabel, goalView, waitsForApproval } from '../src/screens/ai/queue-goal';

// 2.24: the goal bar as a harness – progress note, notice of the server, a round waiting for an approval, tools allowed beforehand.

const goal = (patch: Partial<AiGoalDTO> = {}): AiGoalDTO => ({ chatId: 'c', goal: 'Aufräumen', status: 'active', turnsUsed: 2, maxTurns: 5, summary: '', createdAt: '', updatedAt: '', ...patch });

afterEach(() => setLanguage('de'));

describe('goal bar 2.24', () => {
  it('shows the rounds used, and a round waiting for an approval instead of "läuft"', () => {
    const v = goalView(goal());
    expect(v.progress).toBe('Runde 2 von 5');
    expect(v.label).toBe('läuft');
    expect(v.waiting).toBe('');
    const w = goalView(goal(), { approval: true });
    expect(w.label).toBe('wartet auf Freigabe');
    expect(w.badge).toBe('badge-warn');
    expect(w.className).toBe('is-running is-waiting');
    expect(w.waiting).toContain('Freigabe');
    // Only while the goal runs: a paused goal does not wait.
    expect(goalView(goal({ status: 'paused' }), { approval: true }).waiting).toBe('');
    expect(goalView(goal({ status: 'paused' }), { approval: true }).label).toBe('pausiert');
  });

  it('shows the notice of the server only while the goal runs and does not wait', () => {
    expect(goalView(goal({ notice: ' Runde 2 fehlgeschlagen – neuer Versuch 1 von 3 ' })).notice).toBe('Runde 2 fehlgeschlagen – neuer Versuch 1 von 3');
    expect(goalView(goal({ status: 'paused', notice: 'x' })).notice).toBe('');
    expect(goalView(goal({ notice: 'x' }), { approval: true }).notice).toBe('');
  });

  it('reads the progress note as a short line with the lists', () => {
    expect(goalProgressView(null)).toBeNull();
    expect(goalProgressView({ done: [], open: [], next: '', turn: 1 })).toBeNull();
    const p = goalProgressView({ done: ['a', 'b'], open: ['c'], next: 'c anlegen', turn: 2 })!;
    expect(p.line).toBe('2 erledigt · 1 offen');
    expect(p.next).toBe('c anlegen');
    expect(p.more).toBe(true);
    expect(goalProgressView({ done: ['a'], open: [], next: '', turn: 1 })!.line).toBe('1 erledigt');
    // R2-04: a reached goal drops the stale open items and next step of its last note.
    const fin = goalProgressView({ done: ['a'], open: ['Abschließende Prüfung'], next: 'prüfen', turn: 3 }, 'done')!;
    expect(fin.open).toEqual([]);
    expect(fin.next).toBe('');
    expect(fin.line).toBe('1 erledigt');
    expect(goalProgressView({ done: [], open: ['x'], next: 'y', turn: 1 }, 'done')).toBeNull();
    const onlyNext = goalProgressView({ done: [], open: [], next: 'weiter', turn: 1 })!;
    expect(onlyNext.line).toBe('');
    expect(onlyNext.more).toBe(false);
    setLanguage('en');
    expect(goalProgressView({ done: ['a', 'b'], open: ['c'], next: '', turn: 2 })!.line).toBe('2 done · 1 open');
  });

  it('labels the tools allowed beforehand', () => {
    expect(goalToolsLabel(0)).toBe('Werkzeuge vorab erlauben …');
    expect(goalToolsLabel(1)).toBe('1 Werkzeug vorab erlaubt');
    expect(goalToolsLabel(3)).toBe('3 Werkzeuge vorab erlaubt');
  });

  it('finds a running answer with an approval card', () => {
    const m = (status: AiMessageDTO['status'], pending: boolean) => ({ status, extra: pending ? { pendingApproval: { id: 'x', source: 'vault', sourceName: 'Vault', tool: 'note_write', description: '', args: '{}' } } : {} }) as Pick<AiMessageDTO, 'status' | 'extra'>;
    expect(waitsForApproval(undefined)).toBe(false);
    expect(waitsForApproval([m('done', false), m('streaming', false)])).toBe(false);
    expect(waitsForApproval([m('done', true)])).toBe(false);
    expect(waitsForApproval([m('done', false), m('streaming', true)])).toBe(true);
  });
});
