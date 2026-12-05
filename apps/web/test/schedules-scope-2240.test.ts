import { afterEach, describe, expect, it } from 'vitest';
import { setLanguage } from '@vault/shared';
import { scopeText } from '../src/screens/ai/schedules/schedule-text';
import { newTaskInput, scopeForTrigger } from '../src/screens/ai/schedules/schedule-logic';

/** 2.24: the scope of a scheduled task in the web client – in words, the default of a new task, the suggestion for note triggers. */

afterEach(() => setLanguage('de'));

const names = (id: string) => ({ v1: 'Privat' })[id];

describe('scope of a task', () => {
  it('reads as words', () => {
    expect(scopeText({ kind: 'all' })).toBe('Alle meine Vaults');
    expect(scopeText(undefined)).toBe('Alle meine Vaults');
    expect(scopeText({ kind: 'vault', vaultId: 'v1' }, names)).toBe('Privat');
    expect(scopeText({ kind: 'folder', vaultId: 'v1', path: 'Aquaristik' }, names)).toBe('Privat / Aquaristik');
    expect(scopeText({ kind: 'note', vaultId: 'v1', path: 'Aquaristik/Werte.md' }, names)).toBe('Privat / Aquaristik/Werte');
    expect(scopeText({ kind: 'vault', vaultId: 'weg' }, names)).toBe('Nicht mehr verfügbar');
    setLanguage('en');
    expect(scopeText({ kind: 'all' })).toBe('All my vaults');
  });

  it('a new task starts with all vaults and the user defaults; a note trigger suggests its vault, a chosen folder stays', () => {
    expect(newTaskInput(null, 'UTC')).toMatchObject({ scope: { kind: 'all' }, tools: {}, mcp: null, skills: [] });
    const note = { kind: 'note' as const, vaultId: 'v1', folder: '', tag: '', events: ['created' as const], quietMinutes: 2 };
    expect(scopeForTrigger({ kind: 'all' }, note)).toEqual({ kind: 'vault', vaultId: 'v1' });
    expect(scopeForTrigger({ kind: 'folder', vaultId: 'v2', path: 'A' }, note)).toEqual({ kind: 'folder', vaultId: 'v2', path: 'A' });
    expect(scopeForTrigger({ kind: 'vault', vaultId: 'v1' }, { kind: 'time', repeat: 'daily', tz: 'UTC' })).toEqual({ kind: 'vault', vaultId: 'v1' });
  });
});
