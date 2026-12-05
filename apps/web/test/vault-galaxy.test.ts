import { describe, expect, it } from 'vitest';
import { GALAXY_SHAPES, type VaultUniverse } from '@vault/shared';
import { graphScale, vaultGalaxy } from '../src/components/vault-galaxy';
import { neighbourMap } from '../src/components/galaxy';

const universe: VaultUniverse = {
  serverName: 'Homelab',
  vaults: [
    { id: 'w', name: 'Arbeit', icon: null, truncated: false, entries: [{ path: 'Projekte/Plan.md', type: 'file' }, { path: 'Projekte', type: 'folder' }, { path: 'Notiz.md', type: 'file' }] },
    { id: 'p', name: 'Privat', icon: null, truncated: false, entries: [{ path: 'Kuchen.md', type: 'file' }] },
  ],
  links: [{ fromVault: 'w', fromPath: 'Projekte/Plan.md', toVault: 'p', toPath: 'Kuchen.md' }],
};

describe('vault graph', () => {
  it('has the server as core, vaults as hubs, folders and notes with their targets', () => {
    const g = vaultGalaxy(universe, { shape: 'spiral', dust: 100, serverName: 'Homelab' });
    const by = (label: string) => g.nodes.find((n) => n.label === label)!;
    expect(by('Homelab')).toMatchObject({ hub: true, cluster: 0, r: 0, ref: { kind: 'server' } });
    expect(by('Arbeit')).toMatchObject({ hub: true, ref: { kind: 'vault', vaultId: 'w' } });
    expect(by('Projekte').ref).toEqual({ kind: 'folder', vaultId: 'w', path: 'Projekte' });
    expect(by('Plan').ref).toEqual({ kind: 'file', vaultId: 'w', path: 'Projekte/Plan.md' });
    const nb = neighbourMap(g);
    const linked = (a: string, b: string) => nb.get(by(a).id)!.has(by(b).id);
    expect(linked('Homelab', 'Arbeit') && linked('Homelab', 'Privat')).toBe(true);
    expect(linked('Projekte', 'Plan') && linked('Arbeit', 'Projekte') && linked('Arbeit', 'Notiz')).toBe(true);
    // The link between the vaults joins just the two notes, not the vaults themselves.
    expect(linked('Plan', 'Kuchen')).toBe(true);
    expect(linked('Arbeit', 'Privat') || linked('Plan', 'Privat') || linked('Arbeit', 'Kuchen')).toBe(false);
  });

  it('draws one thread per pair of nodes, however many notes link them', () => {
    const many = { ...universe, links: Array.from({ length: 50 }, () => universe.links[0]) };
    expect(vaultGalaxy(many, { shape: 'spiral', dust: 10, serverName: 'S' }).edges.length).toBe(vaultGalaxy(universe, { shape: 'spiral', dust: 10, serverName: 'S' }).edges.length);
  });

  it('works for every form and without vaults', () => {
    for (const shape of ['barred', 'irregular', 'elliptical', 'ring'] as const) expect(vaultGalaxy(universe, { shape, dust: 50, serverName: 'S' }).nodes).toHaveLength(7);
    expect(vaultGalaxy({ serverName: 'S', vaults: [], links: [] }, { shape: 'ring', dust: 10, serverName: 'S' }).nodes).toHaveLength(1);
  });
});

describe('vault graph changes', () => {
  const pos = (g: ReturnType<typeof vaultGalaxy>) => new Map(g.nodes.map((n) => [n.key, [n.r, n.theta]]));

  it('gives every node a unique, stable key', () => {
    const g = vaultGalaxy(universe, { shape: 'spiral', dust: 10, serverName: 'S' });
    const keys = g.nodes.map((n) => n.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toContain('server');
    expect(keys).toContain('v:w:Projekte/Plan.md');
  });

  it('leaves the other nodes and the dust in place when a note comes or goes', () => {
    for (const shape of ['spiral', 'barred', 'irregular', 'elliptical', 'ring'] as const) {
      const a = vaultGalaxy(universe, { shape, dust: 200, serverName: 'S' });
      const more: VaultUniverse = { ...universe, vaults: [{ ...universe.vaults[0], entries: [{ path: 'Aaa.md', type: 'file' }, ...universe.vaults[0].entries] }, universe.vaults[1]] };
      const b = vaultGalaxy(more, { shape, dust: 200, serverName: 'S' });
      const before = pos(a);
      // Notes of the same vault would only move when it spreads wider (many notes); with so few it does not.
      for (const [key, p] of pos(b)) if (before.has(key)) expect(p).toEqual(before.get(key));
      expect(b.dust).toEqual(a.dust);
    }
  });

  it('shows just the core without vaults: warm dust in the middle, a few accent stars round it, no clouds', () => {
    const g = vaultGalaxy({ serverName: 'S', vaults: [], links: [] }, { shape: 'spiral', dust: 60, serverName: 'S' });
    expect(g.dust).toHaveLength(60);
    expect(g.dust.every((d) => d.r < 0.4)).toBe(true);
    expect(g.dust.every((d) => d.tone === 0 || d.tone === 1)).toBe(true);
    expect(g.dust.some((d) => d.tone === 1)).toBe(true);
    expect(g.nebula).toHaveLength(0);
  });
});

describe('size of the vault graph', () => {
  it('grows with every vault and a little with notes, ever more slowly and without an end', () => {
    const sizes = [0, 1, 2, 4, 8, 16, 50, 200].map((n) => graphScale(n));
    for (let i = 1; i < sizes.length; i++) {
      expect(sizes[i].size).toBeGreaterThan(sizes[i - 1].size);
      expect(sizes[i].dust).toBeGreaterThanOrEqual(sizes[i - 1].dust);
    }
    expect(sizes[0]).toEqual({ size: 0.38, dust: 0.015 });
    // Small steps: one vault adds only a little.
    expect(sizes[1].size - sizes[0].size).toBeLessThan(0.06);
    expect(sizes[4].size).toBeLessThan(0.8);
    // About sixteen vaults are as big as the login galaxy; many more reach beyond it.
    expect(sizes[5].size).toBeGreaterThan(0.95);
    expect(sizes[5].size).toBeLessThan(1.05);
    expect(sizes[7].size).toBeGreaterThan(3);
    // Each further vault adds less than the one before.
    expect(sizes[2].size - sizes[1].size).toBeGreaterThan(graphScale(51).size - graphScale(50).size);
    // Notes count a little; the stars stop at the cap.
    expect(graphScale(4, 500).size).toBeGreaterThan(graphScale(4).size);
    expect(graphScale(4, 500).size).toBeLessThan(graphScale(16).size);
    expect(graphScale(1000).dust).toBe(2);
    // 2.13.1: many notes no longer blow it up (16 vaults with 3000 notes: about 1.46, was 2.52).
    expect(graphScale(16, 3000).size).toBeGreaterThan(1.4);
    expect(graphScale(16, 3000).size).toBeLessThan(1.5);
  });

  it('keeps the stars as dense on screen as on the login page', () => {
    // Smaller than the login galaxy: stars by area (size²); larger: seen from 1/√size further away (area = size).
    for (const [v, n] of [[2, 0], [8, 0], [16, 320], [40, 0]]) {
      const { size, dust } = graphScale(v, n);
      expect(Math.abs(dust - (size < 1 ? size * size : size))).toBeLessThanOrEqual(0.025 + 1e-9);
    }
  });
});

describe('links between vaults', () => {
  const vault = (id: string, notes = ['Start.md']): VaultUniverse['vaults'][number] => ({ id, name: id, icon: null, truncated: false, entries: notes.map((path) => ({ path, type: 'file' as const })) });
  const ids = 'abcdefghijklmnopqrst'.split('');
  /** a…t, where c → f → i → l link into each other (a chain) and the rest stands alone; each arm of the spiral has room for four. */
  const chain: VaultUniverse = {
    serverName: 'S',
    vaults: ids.map((id) => vault(id)),
    links: [
      { fromVault: 'c', fromPath: 'Start.md', toVault: 'f', toPath: null },
      { fromVault: 'f', fromPath: 'Start.md', toVault: 'i', toPath: 'Start.md' },
      { fromVault: 'i', fromPath: 'Start.md', toVault: 'l', toPath: null },
    ],
  };
  const hubOf = (g: ReturnType<typeof vaultGalaxy>, id: string) => g.nodes.find((n) => n.key === `v:${id}`)!;

  it('joins a note with the vault it links ([[Vault:]]) and keeps vault hubs apart', () => {
    const g = vaultGalaxy(chain, { shape: 'spiral', dust: 10, serverName: 'S' });
    const nb = neighbourMap(g);
    const note = (id: string) => g.nodes.find((n) => n.key === `v:${id}:Start.md`)!;
    expect(nb.get(note('c').id)!.has(hubOf(g, 'f').id)).toBe(true);
    expect(nb.get(note('f').id)!.has(note('i').id)).toBe(true);
    // Hubs only reach the core, their own entries and notes that link them.
    for (const n of g.nodes.filter((x) => x.hub && x.cluster > 0)) for (const o of nb.get(n.id)!) expect(g.nodes[o].cluster === 0 || g.nodes[o].cluster === n.cluster || !g.nodes[o].hub).toBe(true);
  });

  const xy = (n: { r: number; theta: number }) => [n.r * Math.cos(n.theta), n.r * Math.sin(n.theta)];
  const dist = (a: { r: number; theta: number }, b: { r: number; theta: number }) => Math.hypot(xy(a)[0] - xy(b)[0], xy(a)[1] - xy(b)[1]);
  /** Median distance of all vault hubs: "close" means clearly below it. */
  const medianOf = (g: ReturnType<typeof vaultGalaxy>, list: string[]) => {
    const all: number[] = [];
    for (const a of list) for (const b of list) if (a < b) all.push(dist(hubOf(g, a), hubOf(g, b)));
    return all.sort((x, y) => x - y)[Math.floor(all.length / 2)];
  };
  const linkOf = (from: string, to: string) => ({ fromVault: from, fromPath: 'Start.md', toVault: to, toPath: 'Start.md' as string | null });

  it('keeps linked vaults close in every form and with few or many vaults (2.13)', () => {
    for (const shape of GALAXY_SHAPES) {
      for (const count of [3, 6, 10, 20]) {
        const list = ids.slice(0, count);
        // A chain through the middle of the list and, with room, a second pair.
        const pairs: [string, string][] = count >= 6 ? [[list[1], list[3]], [list[3], list[5]], ...(count >= 10 ? ([[list[0], list[8]]] as [string, string][]) : [])] : [[list[0], list[2]]];
        const u: VaultUniverse = { serverName: 'S', vaults: list.map((id) => vault(id)), links: pairs.map(([a, b]) => linkOf(a, b)) };
        const g = vaultGalaxy(u, { shape, dust: 10, serverName: 'S' });
        const median = medianOf(g, list);
        for (const [a, b] of pairs) expect(dist(hubOf(g, a), hubOf(g, b)), `${shape}, ${count} vaults, ${a}–${b}`).toBeLessThan(count <= 3 ? median + 1e-9 : 0.6 * median);
        // The same data gives the same picture.
        expect(vaultGalaxy(u, { shape, dust: 10, serverName: 'S' }).nodes).toEqual(g.nodes);
      }
    }
  });

  it('gathers a vault linked by several others round it', () => {
    const list = ids.slice(0, 12);
    const u: VaultUniverse = { serverName: 'S', vaults: list.map((id) => vault(id)), links: ['b', 'e', 'h', 'k'].map((x) => linkOf(x, 'f')) };
    for (const shape of GALAXY_SHAPES) {
      const g = vaultGalaxy(u, { shape, dust: 10, serverName: 'S' });
      const median = medianOf(g, list);
      for (const x of ['b', 'e', 'h', 'k']) expect(dist(hubOf(g, x), hubOf(g, 'f')), `${shape} ${x}`).toBeLessThan(0.8 * median);
    }
  });

  it('runs a long chain as a strand on the spiral when there are many vaults', () => {
    const g = vaultGalaxy(chain, { shape: 'spiral', dust: 10, serverName: 'S' });
    const median = medianOf(g, ids);
    for (const [a, b] of [['c', 'f'], ['f', 'i'], ['i', 'l']]) expect(dist(hubOf(g, a), hubOf(g, b))).toBeLessThan(0.5 * median);
  });

  it('leans notes that link into another vault towards it', () => {
    const u: VaultUniverse = { serverName: 'S', vaults: ids.slice(0, 8).map((id) => vault(id, ['Start.md', 'Andere.md'])), links: [linkOf('b', 'g')] };
    const g = vaultGalaxy(u, { shape: 'spiral', dust: 10, serverName: 'S' });
    const note = (v: string, p: string) => g.nodes.find((n) => n.key === `v:${v}:${p}`)!;
    // The linking note lies closer to the other vault than its own hub does.
    expect(dist(note('b', 'Start.md'), hubOf(g, 'g'))).toBeLessThan(dist(hubOf(g, 'b'), hubOf(g, 'g')));
    expect(dist(note('g', 'Start.md'), hubOf(g, 'b'))).toBeLessThan(dist(hubOf(g, 'g'), hubOf(g, 'b')));
  });

  it('puts linked vaults next to each other in the other forms', () => {
    for (const shape of ['elliptical', 'ring', 'irregular'] as const) {
      const g = vaultGalaxy(chain, { shape, dust: 10, serverName: 'S' });
      const all: number[] = [];
      for (const a of ids) for (const b of ids) if (a < b) all.push(dist(hubOf(g, a), hubOf(g, b)));
      const median = all.sort((x, y) => x - y)[Math.floor(all.length / 2)];
      for (const [a, b] of [['c', 'f'], ['f', 'i'], ['i', 'l']]) expect(dist(hubOf(g, a), hubOf(g, b))).toBeLessThan(median);
      // The same data gives the same picture.
      expect(vaultGalaxy(chain, { shape, dust: 10, serverName: 'S' }).nodes).toEqual(g.nodes);
    }
  });
});
