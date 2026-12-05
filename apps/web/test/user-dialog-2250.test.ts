import { describe, expect, it, vi } from 'vitest';
import type { UserDTO } from '@vault/shared';

/**
 * User dialog (2.25, Paket A): the switches show the personal rights; a switch reacts at once (optimistic), not only
 * when the server answers (R3-T07, E2E pack3 "user popup grants the group permission").
 */
vi.mock('../src/lib/connection', () => ({ api: {}, IS_NATIVE: false }));
vi.mock('../src/lib/store', () => ({ toast: vi.fn(), toastError: vi.fn(), useApp: Object.assign(() => null, { getState: () => ({}) }) }));

const { optimisticUser } = await import('../src/screens/AdminUserDialog');

const tom = { id: 'u1', username: 'tom', displayName: 'Tom', isAdmin: false, capabilities: ['vault.create'], personalCapabilities: [] } as unknown as UserDTO;

describe('optimisticUser', () => {
  it('a changed right shows in the personal rights the switches read at once', () => {
    const next = optimisticUser(tom, { capabilities: ['group.manage'] });
    expect(next.personalCapabilities).toEqual(['group.manage']);
    expect(next.capabilities).toEqual(['group.manage']);
  });

  it('other changes keep the personal rights; a password never lands in the shown user', () => {
    const next = optimisticUser(tom, { displayName: 'Thomas', password: 'geheim-123' } as never);
    expect(next.displayName).toBe('Thomas');
    expect(next.personalCapabilities).toEqual([]);
    expect('password' in next).toBe(false);
  });
});
