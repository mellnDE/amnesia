import { describe, expect, it } from 'vitest';
import { BAR, CORE_R, GALAXY_CLUSTERS, RING, angularSpeed, ARMS, makeGalaxy, neighbourMap } from '../src/components/galaxy';

describe('login galaxy', () => {
  it('is the same on every visit and holds every easter egg once', () => {
    const a = makeGalaxy();
    const b = makeGalaxy();
    expect(a).toEqual(b);
    const labels = a.nodes.map((n) => n.label);
    expect(labels).toEqual(GALAXY_CLUSTERS.flat());
    expect(new Set(labels).size).toBe(labels.length);
    expect(a.nodes.length).toBeGreaterThan(180);
    expect(a.nodes.filter((n) => n.hub)).toHaveLength(GALAXY_CLUSTERS.length);
  });

  it('places the core in the middle and the themes along the arms, every node linked', () => {
    const g = makeGalaxy();
    for (const n of g.nodes) {
      expect(n.r).toBeGreaterThanOrEqual(0);
      expect(n.r).toBeLessThan(1.2);
    }
    expect(g.nodes[0]).toMatchObject({ label: 'Vault', hub: true, r: 0 });
    const outerHub = g.nodes.filter((n) => n.hub).at(-1)!;
    expect(outerHub.r).toBeGreaterThan(0.85);
    const nb = neighbourMap(g);
    expect(g.nodes.every((n) => nb.get(n.id)!.size > 0)).toBe(true);
    for (const [x, y] of g.edges) {
      expect(g.nodes[x]).toBeTruthy();
      expect(g.nodes[y]).toBeTruthy();
    }
    expect(g.dust.length).toBe(3000);
    // A dense core: a good part of the stars lies close to the middle.
    expect(g.dust.filter((d) => d.r < 0.13).length).toBeGreaterThan(300);
  });

  it('has more strands: five arms, cross links inside themes and bridges between themes', () => {
    expect(ARMS).toBe(5);
    const g = makeGalaxy();
    const keys = g.edges.map(([a, b]) => (a < b ? `${a}-${b}` : `${b}-${a}`));
    expect(new Set(keys).size).toBe(keys.length);
    expect(g.edges.every(([a, b]) => a !== b)).toBe(true);
    expect(g.edges.length).toBeGreaterThan(g.nodes.length * 1.5);
    const cluster = (i: number) => g.nodes[i].cluster;
    const bridges = g.edges.filter(([a, b]) => cluster(a) !== cluster(b) && !g.nodes[a].hub && !g.nodes[b].hub);
    // Most themes reach a neighbouring one through their notes, not only through the hubs.
    const bridged = new Set(bridges.flatMap(([a, b]) => [cluster(a), cluster(b)]));
    expect(bridged.size).toBeGreaterThan(GALAXY_CLUSTERS.length / 2);
    // Strands run along every arm from the core to the rim, hub to hub, and are links as well.
    expect(g.strands.length).toBe(GALAXY_CLUSTERS.length - 1);
    for (let arm = 0; arm < ARMS; arm++) expect(g.strands.some((st) => st.arm === arm && st.from === 0)).toBe(true);
    for (const st of g.strands) {
      expect(keys).toContain(`${st.from}-${st.to}`);
      expect(g.nodes[st.to].r).toBeGreaterThan(g.nodes[st.from].r);
    }
    // The arms are evenly filled with dust.
    const perArm = Array.from({ length: ARMS }, () => 0);
    for (const n of g.nodes.filter((x) => x.hub && x.cluster > 0)) perArm[(n.cluster - 1) % ARMS]++;
    expect(Math.min(...perArm)).toBeGreaterThanOrEqual(4);
  });

  it('lays soft clouds, one colour per arm, for the light look, without touching the dust', () => {
    const g = makeGalaxy();
    expect(g.nebula.length).toBe(220);
    expect(makeGalaxy().nebula).toEqual(g.nebula);
    expect(g.nebula.every((c) => c.r >= 0.15 && c.r <= 0.95 && c.size >= 0.05 && c.size <= 0.11 && c.alpha > 0 && c.alpha <= 1)).toBe(true);
    for (let arm = 0; arm < ARMS; arm++) expect(g.nebula.filter((c) => c.arm === arm).length).toBe(44);
    // The clouds come from their own generator: the dust is the same as without them.
    expect(g.dust[0]).toEqual(makeGalaxy(5141, 1).dust[0]);
  });

  it('holds the new easter eggs', () => {
    const labels = GALAXY_CLUSTERS.flat();
    for (const l of ['Resident Evil', 'K-Pop', 'ENHYPEN – Bite Me', 'ILLIT – Magnetic', 'TWICE – TT', 'NewJeans – Super Shy', 'Runeterra', 'Piltover & Zaun', 'Rusty Lake']) expect(labels).toContain(l);
  });

  it('turns slowly, the bulge a bit faster, each part as one piece', () => {
    expect(angularSpeed(0)).toBeGreaterThan(angularSpeed(1));
    expect(angularSpeed(0.3)).toBe(angularSpeed(1));
    expect(angularSpeed(CORE_R - 0.01)).toBe(angularSpeed(0));
    // Nodes of the core stay inside the bulge, so they turn with its stars.
    expect(makeGalaxy().nodes.filter((n) => n.cluster === 0).every((n) => n.r < CORE_R)).toBe(true);
    // One turn takes minutes, not seconds.
    expect((Math.PI * 2) / angularSpeed(0.5)).toBeGreaterThan(120);
  });
});

describe('galaxy forms (2.10)', () => {
  it('every form keeps all nodes, dust and clouds inside the galaxy and links every node', async () => {
    const { GALAXY_SHAPES } = await import('@vault/shared');
    for (const shape of GALAXY_SHAPES) {
      const g = makeGalaxy(5141, 3000, { shape });
      expect(g.nodes.map((n) => n.label)).toEqual(GALAXY_CLUSTERS.flat());
      for (const p of [...g.nodes, ...g.dust, ...g.nebula]) {
        expect(Number.isFinite(p.r) && Number.isFinite(p.theta)).toBe(true);
        expect(p.r).toBeGreaterThanOrEqual(0);
        expect(p.r).toBeLessThanOrEqual(1.15);
      }
      const nb = neighbourMap(g);
      expect(g.nodes.every((n) => nb.get(n.id)!.size > 0)).toBe(true);
      expect(makeGalaxy(5141, 3000, { shape })).toEqual(g);
    }
  });

  it('the spiral stays as it was, the others look different', () => {
    expect(makeGalaxy(5141, 3000, { shape: 'spiral' })).toEqual(makeGalaxy());
    const hubs = (shape: 'barred' | 'ring' | 'elliptical' | 'irregular') => makeGalaxy(5141, 100, { shape }).nodes.filter((n) => n.hub).map((n) => n.r.toFixed(3));
    expect(new Set(['barred', 'ring', 'elliptical', 'irregular'].map((s) => hubs(s as 'ring').join()))).toHaveProperty('size', 4);
  });

  it('the ring has a bright core, an almost empty gap and the ring; the bar is straight and turns as one piece', () => {
    const ring = makeGalaxy(5141, 3000, { shape: 'ring' });
    const gap = ring.dust.filter((d) => d.r > 0.35 && d.r < 0.55).length;
    expect(ring.dust.filter((d) => d.r > 0.65 && d.r < 0.9).length).toBeGreaterThan(gap * 8);
    expect(ring.nodes.filter((n) => n.hub && n.cluster > 0).every((n) => Math.abs(n.r - RING) < 0.05)).toBe(true);
    const barred = makeGalaxy(5141, 3000, { shape: 'barred' });
    expect(barred.speeds.core).toBe(barred.speeds.disk);
    // Many stars lie on the bar: close to the line through the core at angle 0.
    const onBar = barred.dust.filter((d) => d.r > 0.1 && d.r < BAR && Math.abs(d.r * Math.sin(d.theta)) < 0.05).length;
    const across = barred.dust.filter((d) => d.r > 0.1 && d.r < BAR && Math.abs(d.r * Math.cos(d.theta)) < 0.05).length;
    expect(onBar).toBeGreaterThan(across * 4);
  });

  it('builds clusters with their own structure: entries hang on their parent, the core holds every hub', () => {
    const g = makeGalaxy(1, 50, {
      explicit: true,
      clusters: [[{ label: 'Server' }], [{ label: 'A' }, { label: 'Ordner', folder: true }, { label: 'Notiz', parent: 1 }], [{ label: 'B' }]],
      extraEdges: [[[1, 2], [2, 0]]],
    });
    const key = (a: string, b: string) => {
      const ia = g.nodes.findIndex((n) => n.label === a);
      const ib = g.nodes.findIndex((n) => n.label === b);
      return g.edges.some(([x, y]) => (x === ia && y === ib) || (x === ib && y === ia));
    };
    expect(key('Server', 'A') && key('Server', 'B') && key('A', 'Ordner') && key('Ordner', 'Notiz') && key('Notiz', 'B')).toBe(true);
    expect(key('A', 'Notiz')).toBe(false);
  });
});
