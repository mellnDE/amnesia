import { describe, expect, it } from 'vitest';
import type { VaultDTO } from '@vault/shared';
import { SPACE_SEARCH_MAX, spaceSearchSkipped, spaceSearchVaults, widgetVaults } from '../src/screens/overview/SpaceWidgets';

/** R5-R23/R24: a group without picked groups shows all vaults; a big space searches its first 100 vaults and says so. */
const vault = (i: number, groupId: string | null = null) => ({ id: `v${i}`, name: `V${i}`, description: '', role: 'owner', archived: false, groupId }) as unknown as VaultDTO;
const groupCfg = (over: Record<string, unknown>) => ({ scope: 'all', sort: 'name-asc', groupIds: [], vaultIds: [], excludeCourses: false, title: '', ...over }) as never;

describe('space search and vault groups', () => {
  it('a "group" scope with no groups picked shows every vault (as in 2.33)', () => {
    const all = [vault(1, 'g1'), vault(2)];
    expect(widgetVaults(all, groupCfg({ scope: 'group', groupIds: [] })).length).toBe(2);
    expect(widgetVaults(all, groupCfg({ scope: 'group', groupIds: ['g1'] })).map((v) => v.id)).toEqual(['v1']);
  });

  it('a space with more than 100 vaults searches the first 100 and counts the rest', () => {
    const all = Array.from({ length: 130 }, (_, i) => vault(i));
    const space = { id: 'big', searchScope: 'space', widgets: [{ type: 'vaults', enabled: true, config: groupCfg({ scope: 'own' }) }] } as never;
    expect(spaceSearchVaults(space, all)?.length).toBe(SPACE_SEARCH_MAX);
    expect(spaceSearchSkipped(space, all)).toBe(30);
    const small = { id: 'small', searchScope: 'space', widgets: [{ type: 'vaults', enabled: true, config: groupCfg({ scope: 'pinned', vaultIds: ['v1', 'v2'] }) }] } as never;
    expect(spaceSearchVaults(small, all)?.sort()).toEqual(['v1', 'v2']);
    expect(spaceSearchSkipped(small, all)).toBe(0);
    expect(spaceSearchVaults(undefined, all)).toBeNull();
  });

  it('a group with no groups picked counts as "everything": no false over-100 hint', () => {
    const all = Array.from({ length: 130 }, (_, i) => vault(i, 'g1'));
    const space = { id: 'grp', searchScope: 'space', widgets: [{ type: 'vaults', enabled: true, config: groupCfg({ scope: 'group', groupIds: [] }) }] } as never;
    expect(spaceSearchVaults(space, all)).toBeNull();
    expect(spaceSearchSkipped(space, all)).toBe(0);
  });
});
