import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserDTO } from '@vault/shared';

vi.mock('../src/lib/connection', () => ({ api: { baseUrl: 'http://server', syncToken: '' } }));

import { useApp } from '../src/lib/store';
import { readUserItem, userKey, writeUserItem } from '../src/lib/user-storage';
import { recallSpot, rememberSpot } from '../src/workspace/view-memory';
import { clearOfflineCache } from '../src/lib/sync';

/** Map-backed localStorage (node has none). */
function fakeStorage() {
  const m = new Map<string, string>();
  return {
    m,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size;
    },
  };
}
let store: ReturnType<typeof fakeStorage>;
const signIn = (id: string | null) => useApp.getState().setUser(id ? ({ id } as UserDTO) : null);

beforeEach(() => {
  store = fakeStorage();
  vi.stubGlobal('localStorage', store);
});

describe('per-user browser state (Q-10)', () => {
  it('keeps tabs, positions and unfolded folders apart per user', () => {
    signIn('anna');
    writeUserItem('vault.tabs.v1', '["Geheim.md"]');
    rememberSpot('v1', 'Tresor/Geheim.md', { line: 3 });
    signIn('bernd');
    expect(readUserItem('vault.tabs.v1')).toBeNull();
    expect(recallSpot('v1', 'Tresor/Geheim.md')).toBeNull();
    signIn('anna');
    expect(readUserItem('vault.tabs.v1')).toBe('["Geheim.md"]');
    expect(recallSpot('v1', 'Tresor/Geheim.md')?.line).toBe(3);
    expect([...store.m.keys()].every((k) => k.endsWith('@anna'))).toBe(true);
  });

  it('the old per-browser value is deleted, not taken over (it may belong to another user)', () => {
    store.setItem('vault.expanded.v1', '["Tresor"]');
    signIn('anna');
    expect(readUserItem('vault.expanded.v1')).toBeNull();
    expect(store.getItem('vault.expanded.v1')).toBeNull();
    expect(store.getItem(userKey('vault.expanded.v1'))).toBeNull();
  });

  it('nobody signed in takes over nothing; writing drops an old per-browser value', () => {
    store.setItem('vault.tabs.v2', '["Alt.md"]');
    signIn(null);
    expect(readUserItem('vault.tabs.v2')).toBeNull();
    expect(store.getItem('vault.tabs.v2')).toBe('["Alt.md"]');
    signIn('anna');
    writeUserItem('vault.tabs.v2', '[]');
    expect(store.getItem('vault.tabs.v2')).toBeNull();
  });
});

describe('logout deletes the offline copies of the notes (Q-10)', () => {
  it('removes this server’s note databases of this user (and those without a user, before 2.18.2) only', async () => {
    const deleted: string[] = [];
    vi.stubGlobal('indexedDB', {
      databases: async () => [
        { name: 'vault:http://server|anna|v1/f1' },
        { name: 'vault:http://server:v1/f0' },
        { name: 'vault:http://server|bert|v1/f3' },
        { name: 'vault:http://other|anna|v1/f2' },
        { name: 'vault:http://server:8443|anna|v1/f4' },
        { name: 'vault:http://server:8443:v1/f5' },
        { name: 'fremd' },
      ],
      deleteDatabase: (name: string) => {
        deleted.push(name);
        const r: { onsuccess?: () => void } = {};
        setTimeout(() => r.onsuccess?.(), 0);
        return r;
      },
    });
    await clearOfflineCache('anna');
    expect(deleted).toEqual(['vault:http://server|anna|v1/f1', 'vault:http://server:v1/f0']);
    vi.unstubAllGlobals();
  });
});
