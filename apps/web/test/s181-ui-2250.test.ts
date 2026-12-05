import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { setLanguage, USER_SETTINGS_DEFAULTS, type AiChatDTO, type AiFolderDTO, type AiPendingApproval } from '@vault/shared';

/**
 * 2.25 (S-181): whose instructions apply in a shared folder – the author over the folder's instructions, the quiet line
 * in the caller's own chat, and the approval card for reading with "Für diesen Chat erlauben" (never "always").
 */
vi.mock('../src/lib/connection', () => ({ api: {}, IS_NATIVE: false }));
vi.mock('../src/lib/router', () => ({ navigate: vi.fn(), routeHref: () => '#' }));
vi.mock('../src/lib/store', () => ({ toast: vi.fn(), toastError: vi.fn(), useApp: Object.assign((sel: (s: unknown) => unknown) => sel({ info: null, user: null }), { getState: () => ({ info: null }) }) }));
vi.mock('../src/lib/ai', () => ({ refreshInfo: vi.fn() }));
vi.mock('react', async (orig) => {
  const react = await orig<typeof import('react')>();
  return { ...react, useSyncExternalStore: <T,>(sub: (l: () => void) => () => void, get: () => T, server?: () => T) => react.useSyncExternalStore(sub, get, server ?? get) };
});
vi.mock('../src/lib/settings', () => ({ settingsNow: () => USER_SETTINGS_DEFAULTS, useSettings: (sel: (s: unknown) => unknown) => sel({ settings: USER_SETTINGS_DEFAULTS }) }));

const { foreignFolderLine, instructionsAuthor } = await import('../src/screens/ai/sharing');
const { ApprovalCard } = await import('../src/screens/ai/Message');

const lena = { id: 'u-lena', username: 'lena', displayName: 'Lena' };
const folder = (o: Partial<AiFolderDTO> = {}): AiFolderDTO => ({ id: 'f1', name: 'Team', sort: 0, createdAt: '2026-11-01T00:00:00Z', settings: { systemPrompt: 'Sei knapp.' }, instructionsBy: lena, instructionsAt: '2026-11-06T10:00:00Z', ...o });
const when = () => 'gestern';

describe('instructionsAuthor', () => {
  it('a member sees who wrote the instructions and when', () => {
    setLanguage('de');
    expect(instructionsAuthor(folder(), 'editor', 'u-bob', when)).toEqual({ text: 'Anweisungen von Lena · geändert gestern', foreign: true });
    expect(instructionsAuthor(folder(), 'viewer', 'u-lena', when)).toEqual({ text: 'Anweisungen von dir · geändert gestern', foreign: false });
    expect(instructionsAuthor(folder({ instructionsBy: null }), 'viewer', 'u-bob', when)?.text).toBe('Anweisungen von einem früheren Mitglied · geändert gestern');
  });

  it('the owner: only once shared, or when someone else wrote them; nothing without instructions', () => {
    expect(instructionsAuthor(folder({ instructionsBy: { ...lena, id: 'u-anna' } }), 'owner', 'u-anna', when)).toBeNull();
    expect(instructionsAuthor(folder({ instructionsBy: { ...lena, id: 'u-anna' }, sharedWith: 2 }), 'owner', 'u-anna', when)?.foreign).toBe(false);
    expect(instructionsAuthor(folder(), 'owner', 'u-anna', when)?.foreign).toBe(true);
    expect(instructionsAuthor(folder({ settings: {} }), 'editor', 'u-bob', when)).toBeNull();
  });

  it('English', () => {
    setLanguage('en');
    expect(instructionsAuthor(folder(), 'editor', 'u-bob', when)?.text).toBe('Instructions by Lena · changed gestern');
    setLanguage('de');
  });
});

describe('foreignFolderLine', () => {
  const chat = (o: Partial<AiChatDTO> = {}) => ({ access: undefined, foreignFolder: { folderId: 'f1', folderName: 'Team', by: lena, at: 'x', what: 'instructions' as const, consent: false }, ...o }) as AiChatDTO;
  it('names the folder and the author; the tooltip says reading asks first (or was allowed)', () => {
    expect(foreignFolderLine(chat())).toEqual({ text: 'Anweisungen des Ordners „Team“ von Lena gelten', title: 'Bevor die KI deine Notizen, Dateien oder MCP-Server liest, fragt sie einmal in diesem Chat nach.' });
    expect(foreignFolderLine(chat({ foreignFolder: { ...chat().foreignFolder!, consent: true, what: 'knowledge' } }))?.text).toBe('Wissen des Ordners „Team“ von Lena gilt');
    expect(foreignFolderLine(chat({ foreignFolder: { ...chat().foreignFolder!, consent: true } }))?.title).toMatch(/^Du hast in diesem Chat erlaubt/);
  });
  it('nothing for own folders, someone else’s chat (the read-only hint shows) or no chat', () => {
    expect(foreignFolderLine(chat({ foreignFolder: undefined }))).toBeNull();
    expect(foreignFolderLine(chat({ access: 'viewer' }))).toBeNull();
    expect(foreignFolderLine(null)).toBeNull();
  });
});

describe('ApprovalCard in a shared folder', () => {
  const pending: AiPendingApproval = { id: 'c1', source: 'vault', sourceName: 'Notizen', tool: 'vault_read', description: 'Liest eine Notiz.', args: '{}' };
  it('names folder and author, offers "Für diesen Chat erlauben" instead of "Erlauben"', () => {
    const html = renderToStaticMarkup(createElement(ApprovalCard, { pending: { ...pending, foreignFolder: { folderName: 'Team', by: 'Lena' } }, onDecide: async () => undefined }));
    expect(html).toContain('Für diesen Chat erlauben');
    expect(html).toContain('im geteilten Ordner „Team“ mit Anweisungen oder Wissen von Lena');
    const plain = renderToStaticMarkup(createElement(ApprovalCard, { pending, onDecide: async () => undefined }));
    expect(plain).not.toContain('Für diesen Chat erlauben');
    expect(plain).toContain('Erlauben');
  });
});
