import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage, hasTranslation, LEARN_BADGE_NAMES, NOTIFY_TEXTS, VAULT_ROLE_LABELS, type NotificationDTO } from '@vault/shared';

/** 2.32 Paket E (Web): the store of the bell and popups; texts of the server in both languages. */

vi.mock('../src/lib/connection', () => ({
  api: { readNotifications: vi.fn(async () => ({ unread: 0 })), deleteNotification: vi.fn(async () => ({ unread: 0 })), notifications: vi.fn(async () => ({ notifications: [], unread: 0, more: false })) },
}));

const { closePopup, linkChat, notifyTitle, notifyBody, onUserEvent, stopNotifications, useNotifications, POPUPS_MAX } = await import('../src/lib/notifications');
const { rememberPanelChat, useAiPanel } = await import('../src/workspace/ai-panel');
const { notifyAgo } = await import('../src/components/Notifications');

const note = (id: string, kind: NotificationDTO['kind'] = 'chat.done', link: string | null = null): NotificationDTO => ({ id, kind, title: NOTIFY_TEXTS.chatDone, body: null, params: { name: id }, link, createdAt: new Date().toISOString(), readAt: null });

beforeEach(() => setLanguage('de'));
afterEach(() => {
  stopNotifications();
  vi.unstubAllGlobals();
});

describe('notification texts', () => {
  it('every text of the server, every badge and role name has an English text', () => {
    const missing = [...Object.values(NOTIFY_TEXTS), ...Object.values(LEARN_BADGE_NAMES), ...Object.values(VAULT_ROLE_LABELS)].filter((k) => !hasTranslation(k));
    expect(missing).toEqual([]);
  });
  it('fills the placeholders; a badge name and a role are translated keys', () => {
    expect(notifyTitle({ title: NOTIFY_TEXTS.chatDone, params: { name: 'Plan' } })).toBe('Antwort fertig in „Plan“');
    expect(notifyTitle({ title: NOTIFY_TEXTS.badge, params: { name: 'Erste Lektion', badge: 'first-lesson' } })).toBe('Neues Abzeichen: Erste Lektion');
    expect(notifyBody({ body: NOTIFY_TEXTS.vaultMemberBody, params: { role: 'Bearbeiten' } })).toBe('Rolle: Bearbeiten');
    expect(notifyBody({ body: null, params: {} })).toBeNull();
  });
  it('relative times', () => {
    const now = Date.parse('2026-11-27T12:00:00Z');
    expect(notifyAgo('2026-11-27T11:59:30Z', now)).toBe('gerade eben');
    expect(notifyAgo('2026-11-27T11:55:00Z', now)).toBe('vor 5 Min.');
    expect(notifyAgo('2026-11-27T09:00:00Z', now)).toBe('vor 3 Std.');
    expect(notifyAgo('2026-11-26T10:00:00Z', now)).toBe('gestern');
    expect(notifyAgo('2026-11-23T12:00:00Z', now)).toBe('vor 4 Tagen');
  });
});

describe('store', () => {
  it('a stored notification goes to the list and counts; a popup when the server says so; at most three popups', () => {
    onUserEvent({ type: 'notification', notification: note('a'), popup: true, stored: true });
    expect(useNotifications.getState().list.map((n) => n.id)).toEqual(['a']);
    expect(useNotifications.getState().unread).toBe(1);
    expect(useNotifications.getState().popups.map((p) => p.id)).toEqual(['a']);
    onUserEvent({ type: 'notification', notification: note('b'), popup: false, stored: true });
    expect(useNotifications.getState().popups.map((p) => p.id)).toEqual(['a']);
    for (const id of ['c', 'd', 'e']) onUserEvent({ type: 'notification', notification: note(id), popup: true, stored: true });
    expect(useNotifications.getState().popups.map((p) => p.id)).toEqual(['c', 'd', 'e']);
    expect(POPUPS_MAX).toBe(3);
    closePopup('d');
    expect(useNotifications.getState().popups.map((p) => p.id)).toEqual(['c', 'e']);
  });

  it('read and deleted elsewhere: the count follows, popups close', () => {
    for (const id of ['a', 'b', 'c']) onUserEvent({ type: 'notification', notification: note(id), popup: true, stored: true });
    onUserEvent({ type: 'notifications.read', ids: ['a'] });
    expect(useNotifications.getState().unread).toBe(2);
    expect(useNotifications.getState().popups.some((p) => p.id === 'a')).toBe(false);
    onUserEvent({ type: 'notifications.deleted', ids: ['b'] });
    expect(useNotifications.getState().unread).toBe(1);
    expect(useNotifications.getState().list.map((n) => n.id)).toEqual(['c', 'a']);
    onUserEvent({ type: 'notifications.read', ids: 'all' });
    expect(useNotifications.getState().unread).toBe(0);
  });

  it('the answer of the chat open in front: read at once, no popup', () => {
    // A real chat id (nanoid: letters, "_" and "-"; the check took only hex before, fix 2.32).
    const chat = '25lGu8WMJOgh5W-y';
    // No DOM in these tests: the page in front is a hash and a visible document.
    vi.stubGlobal('location', { hash: `#/ai/${chat}` });
    vi.stubGlobal('document', { visibilityState: 'visible' });
    onUserEvent({ type: 'notification', notification: note('x', 'chat.done', `#/ai/${chat}`), popup: true, stored: true });
    expect(useNotifications.getState().popups).toEqual([]);
    expect(useNotifications.getState().unread).toBe(0);
    // Another chat pops up.
    onUserEvent({ type: 'notification', notification: note('y', 'chat.done', '#/ai/Qcbx_NjxuOmHzhog'), popup: true, stored: true });
    expect(useNotifications.getState().popups.map((p) => p.id)).toEqual(['y']);
    // In the background (another tab in front) the open chat pops up as well.
    vi.stubGlobal('document', { visibilityState: 'hidden' });
    onUserEvent({ type: 'notification', notification: note('z', 'chat.done', `#/ai/${chat}`), popup: true, stored: true });
    expect(useNotifications.getState().popups.map((p) => p.id)).toEqual(['y', 'z']);
  });

  it('the chat of the Ask AI panel next to a note counts as open', () => {
    const chat = 'panel_Chat-123';
    vi.stubGlobal('location', { hash: '#/vault/vault1/Notiz.md' });
    vi.stubGlobal('document', { visibilityState: 'visible' });
    rememberPanelChat(chat);
    useAiPanel.setState({ open: true });
    onUserEvent({ type: 'notification', notification: note('p', 'chat.done', `#/ai/${chat}`), popup: true, stored: true });
    expect(useNotifications.getState().popups).toEqual([]);
    // Panel closed: it pops up.
    useAiPanel.setState({ open: false });
    onUserEvent({ type: 'notification', notification: note('q', 'chat.done', `#/ai/${chat}`), popup: true, stored: true });
    expect(useNotifications.getState().popups.map((p) => p.id)).toEqual(['q']);
    rememberPanelChat(null);
  });

  it('reads the chat of a link only from a chat address', () => {
    expect(linkChat('#/ai/25lGu8WMJOgh5W-y')).toBe('25lGu8WMJOgh5W-y');
    expect(linkChat('#/ai/folder/abc123')).toBeNull();
    expect(linkChat('#/admin/ki')).toBeNull();
    expect(linkChat(null)).toBeNull();
  });

  it('stopping (sign-out, another user) empties everything', () => {
    onUserEvent({ type: 'notification', notification: note('a'), popup: true, stored: true });
    stopNotifications();
    expect(useNotifications.getState()).toMatchObject({ list: [], unread: 0, popups: [], loaded: false });
  });
});
