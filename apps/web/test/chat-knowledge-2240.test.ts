import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setLanguage, type AiFolderKnowledgeItem } from '@vault/shared';
import { deleteChatDialog } from '../src/screens/ai/chat-delete';
import { chipSub } from '../src/screens/ai/ChatKnowledge';

/** 2.24: "Wissen für diesen Chat" (the chips' short lines) and "Chat löschen fragt" (when the dialog asks). */
beforeEach(() => setLanguage('de'));
afterEach(() => setLanguage('de'));

describe('chat delete dialog', () => {
  it('asks only when files belong to this chat alone; "Dateien behalten" is the default', () => {
    expect(deleteChatDialog('Plan', 0)).toEqual({ kind: 'confirm', message: '„Plan“ wird endgültig gelöscht.' });
    const d = deleteChatDialog('Plan', 2);
    expect(d.kind).toBe('choice');
    if (d.kind !== 'choice') return;
    expect(d.message).toContain('2 Dateien');
    expect(d.choices.map((c) => [c.id, c.label, !!c.primary])).toEqual([
      ['files', 'Dateien mit löschen', false],
      ['keep', 'Dateien behalten', true],
    ]);
    expect(deleteChatDialog('Plan', 1).message).toContain('1 Datei in „Dateien“ gehört');
    setLanguage('en');
    expect(deleteChatDialog('Plan', 3).message).toContain('3 files');
  });
});

describe('chat knowledge chips', () => {
  const item = (x: Partial<AiFolderKnowledgeItem>): AiFolderKnowledgeItem => ({ id: 'i', kind: 'note', title: 'T', size: 0, state: 'ok', ...x });
  it('says what an entry is, or why it is not used', () => {
    expect(chipSub(item({ kind: 'vault' }))).toBe('ganzer Vault');
    expect(chipSub(item({ kind: 'folder', notes: 24 }))).toBe('24 Notizen');
    expect(chipSub(item({ kind: 'folder', notes: 1 }))).toBe('1 Notiz');
    expect(chipSub(item({}))).toBe('Notiz');
    expect(chipSub(item({ state: 'protected' }))).toBe('geschützt');
    expect(chipSub(item({ state: 'missing' }))).toBe('nicht mehr vorhanden');
    expect(chipSub(item({ kind: 'vault' }), true)).toBe('abgeschaltet');
  });
});
