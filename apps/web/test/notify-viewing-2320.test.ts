import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { setLanguage, NOTIFY_TEXTS, type NotificationDTO } from '@vault/shared';

/**
 * 2.32 N-14 … N-17 (Web): the tab tells the server which chat it shows in front (after each connect and on changes);
 * a tab in the background waits before its system notification and closes it when the note is done elsewhere.
 * F-18: the card of a helper.
 */

const viewing = vi.fn(async () => ({ ok: true }));
vi.mock('../src/lib/connection', () => ({
  api: {
    readNotifications: vi.fn(async () => ({ unread: 0 })),
    deleteNotification: vi.fn(async () => ({ unread: 0 })),
    notifications: vi.fn(async () => ({ notifications: [], unread: 0, more: false })),
    notifyViewing: viewing,
    // A stream that stays open until it is stopped.
    userEvents: (signal: AbortSignal) =>
      (async function* () {
        await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
      })(),
  },
}));

vi.mock('../src/lib/settings', () => ({
  settingsNow: () => ({ notifications: { system: true, popups: 'all', duration: 8, kinds: {} } }),
  useSettings: (sel: (s: unknown) => unknown) => sel({ settings: { ai: { helperCard: 'full' } } }),
  updateSettings: vi.fn(),
}));

const { NOTIFY_TAB, onUserEvent, reportViewing, startNotifications, stopNotifications, SYSTEM_NOTICE_DELAY_MS } = await import('../src/lib/notifications');
const { contextText } = await import('../src/screens/ai/HelperCard');

const note = (id: string): NotificationDTO => ({ id, kind: 'chat.done', title: NOTIFY_TEXTS.chatDone, body: null, params: { name: id }, link: '#/ai/Qcbx_NjxuOmHzhog', createdAt: new Date().toISOString(), readAt: null });

beforeEach(() => {
  setLanguage('de');
  viewing.mockClear();
});
afterEach(() => {
  stopNotifications();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('the chat in front (N-14)', () => {
  it('after hello the tab says its chat; again only when it changed', () => {
    const chat = '25lGu8WMJOgh5W-y';
    vi.stubGlobal('location', { hash: `#/ai/${chat}` });
    vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: () => undefined, removeEventListener: () => undefined });
    vi.stubGlobal('window', { addEventListener: () => undefined, removeEventListener: () => undefined });
    startNotifications('u1');
    onUserEvent({ type: 'hello', stamp: 'x' });
    expect(viewing).toHaveBeenLastCalledWith(NOTIFY_TAB, chat);
    reportViewing();
    expect(viewing).toHaveBeenCalledTimes(1);
    // Hidden: no chat in front.
    vi.stubGlobal('document', { visibilityState: 'hidden', addEventListener: () => undefined, removeEventListener: () => undefined });
    reportViewing();
    expect(viewing).toHaveBeenLastCalledWith(NOTIFY_TAB, null);
    // A new stream: said again.
    onUserEvent({ type: 'hello', stamp: 'y' });
    expect(viewing).toHaveBeenCalledTimes(3);
    expect(NOTIFY_TAB).toMatch(/^[A-Za-z0-9_-]{8,40}$/);
  });

  it('nothing is said without a stream', () => {
    reportViewing(true);
    expect(viewing).not.toHaveBeenCalled();
  });
});

describe('system notification of a tab in the background (N-17)', () => {
  it('waits; none when the note was read meanwhile; a shown one closes when read elsewhere', () => {
    vi.useFakeTimers();
    const shown: { tag: string; closed: boolean }[] = [];
    class FakeNotification {
      static permission = 'granted';
      onclick: (() => void) | null = null;
      onclose: (() => void) | null = null;
      entry: { tag: string; closed: boolean };
      constructor(_title: string, o: { tag: string }) {
        this.entry = { tag: o.tag, closed: false };
        shown.push(this.entry);
      }
      close() {
        this.entry.closed = true;
      }
    }
    vi.stubGlobal('Notification', FakeNotification);
    vi.stubGlobal('location', { hash: '#/home' });
    vi.stubGlobal('document', { visibilityState: 'hidden' });
    onUserEvent({ type: 'notification', notification: note('a'), popup: false, stored: true });
    // Another tab in front read it meanwhile: none.
    onUserEvent({ type: 'notifications.read', ids: ['a'] });
    vi.advanceTimersByTime(SYSTEM_NOTICE_DELAY_MS + 10);
    expect(shown).toEqual([]);
    onUserEvent({ type: 'notification', notification: note('b'), popup: false, stored: true });
    vi.advanceTimersByTime(SYSTEM_NOTICE_DELAY_MS - 100);
    expect(shown).toEqual([]);
    vi.advanceTimersByTime(200);
    expect(shown).toEqual([{ tag: 'b', closed: false }]);
    // Read in another tab: the shown one closes.
    onUserEvent({ type: 'notifications.read', ids: ['b'] });
    expect(shown[0].closed).toBe(true);
  });
});

describe('the helper card (F-18)', () => {
  it('context windows in short', () => {
    expect(contextText(32_768)).toBe('33k');
    expect(contextText(128_000)).toBe('128k');
    expect(contextText(1_000_000)).toBe('1 Mio.');
    expect(contextText(512)).toBe('512');
  });

  it('shows on the chip of a question, a helper step and next to the @ menu; set in the helper settings', () => {
    const read = (f: string) => fs.readFileSync(path.join(__dirname, '../src/screens/ai', f), 'utf8');
    expect(read('Message.tsx')).toMatch(/<HelperHover key=\{i\} name=\{m\.helper\.name\} className=\{`ai-mention/);
    expect(read('Message.tsx')).toContain('<HelperHover name={helper.name} snapshot={helper} focusable={false}>');
    expect(read('NoteMenu.tsx')).toContain('<SideCard key={selHelper.id} helper={selHelper} menu={list} />');
    expect(read('HelpersSettings.tsx')).toContain("onChange={(helperCard) => updateSettings({ ai: { helperCard } })}");
  });
});
