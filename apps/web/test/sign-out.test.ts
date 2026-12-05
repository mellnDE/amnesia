import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@vault/api-client';
import type { UserDTO } from '@vault/shared';

const mocks = vi.hoisted(() => ({
  logout: vi.fn<() => Promise<unknown>>(),
  confirm: vi.fn<(o: { message: string }) => Promise<boolean>>(),
  cleared: 0,
}));
vi.mock('../src/lib/connection', () => ({
  api: { baseUrl: 'http://server', syncToken: '', logout: mocks.logout },
  isRemoteMode: () => false,
  currentProfile: () => null,
  saveProfile: () => {},
  useProfile: () => {},
}));
vi.mock('../src/components/ui', () => ({ confirm: mocks.confirm }));

import { useApp } from '../src/lib/store';
import { signOut } from '../src/lib/sign-out';

/** Q-10 follow-up: logging out deletes the offline cache – unconfirmed offline changes are not lost without asking. */
describe('signOut', () => {
  const m = new Map<string, string>();
  beforeEach(() => {
    m.clear();
    vi.stubGlobal('localStorage', { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) });
    vi.stubGlobal('indexedDB', { databases: async () => [], deleteDatabase: () => ({}) });
    mocks.logout.mockReset().mockResolvedValue({ ok: true });
    mocks.confirm.mockReset();
    useApp.getState().setUser({ id: 'anna' } as UserDTO);
  });

  it('asks when notes hold unconfirmed offline changes; "no" keeps the session and the changes', async () => {
    m.set('vault.unsynced:http://server@anna', JSON.stringify(['v/f1', 'v/f2']));
    mocks.confirm.mockResolvedValue(false);
    expect(await signOut()).toBe(false);
    expect(mocks.confirm.mock.calls[0]![0].message).toContain('2 Notizen');
    expect(mocks.logout).not.toHaveBeenCalled();
    expect(useApp.getState().user).not.toBeNull();
    expect(m.get('vault.unsynced:http://server@anna')).toBeDefined();
    mocks.confirm.mockResolvedValue(true);
    expect(await signOut()).toBe(true);
    expect(useApp.getState().user).toBeNull();
    expect(m.has('vault.unsynced:http://server@anna')).toBe(false);
  });

  it('no question without unconfirmed changes; asks when the server cannot be reached', async () => {
    expect(await signOut()).toBe(true);
    expect(mocks.confirm).not.toHaveBeenCalled();
    useApp.getState().setUser({ id: 'anna' } as UserDTO);
    mocks.logout.mockRejectedValue(new TypeError('Failed to fetch'));
    mocks.confirm.mockResolvedValue(false);
    expect(await signOut()).toBe(false);
    expect(mocks.confirm.mock.calls[0]![0].message).toContain('nicht erreichbar');
    expect(useApp.getState().user).not.toBeNull();
    // No answer as the api client reports it since Q-71 c (ApiError status 0): asked too.
    mocks.confirm.mockReset().mockResolvedValue(false);
    mocks.logout.mockRejectedValue(new ApiError(0, 'offline', 'Server nicht erreichbar'));
    expect(await signOut()).toBe(false);
    expect(mocks.confirm.mock.calls[0]![0].message).toContain('nicht erreichbar');
    // An HTTP answer (e.g. the session had ended already) needs no question.
    mocks.confirm.mockReset();
    mocks.logout.mockRejectedValue(new ApiError(401, 'unauthorized', 'Nicht angemeldet'));
    expect(await signOut()).toBe(true);
    expect(mocks.confirm).not.toHaveBeenCalled();
  });
});
