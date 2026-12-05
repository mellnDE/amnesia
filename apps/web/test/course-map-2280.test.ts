import { describe, expect, it } from 'vitest';
import type { CourseLinkDTO, CourseMapCourse, CourseMapDTO } from '@vault/shared';
import { layoutCourseMap, longestChain, NODE_H, NODE_W, nodeW, ROW_H, squarePath, type MapLayout, type MapNode } from '../src/screens/course/course-map-layout';

/**
 * 2.28 (C, C-11, C-12): the course map one thing at a time – the overview as a path of areas (one arrow per pair of
 * areas, separate paths for areas without links between them; right when wide, down when narrow), an area or a course
 * in focus with the whole area and three columns on each side, cards faded by how far they are from the course.
 */
const course = (id: string, areaId: string | null): CourseMapCourse => ({ vaultId: id, name: id, topic: null, aliases: [], level: null, lessons: 3, done: 0, hasPath: false, areaId, canEdit: true });
const link = (id: string, from: string, to: string, plannedTo = false, plannedFrom = false): CourseLinkDTO => ({
  id,
  from: plannedFrom ? { vaultId: null, title: from } : { vaultId: from, title: from },
  to: plannedTo ? { vaultId: null, title: to } : { vaultId: to, title: to },
  why: '',
  guide: '',
  needs: [],
  canEdit: true,
});
const MAP: CourseMapDTO = {
  areas: [
    { id: 'linux', name: 'Linux', color: 'orange', position: 0 },
    { id: 'net', name: 'Netzwerk', color: 'teal', position: 1 },
    { id: 'box', name: 'Container', color: 'violet', position: 2 },
    { id: 'sport', name: 'Sport', color: 'green', position: 3 },
    { id: 'empty', name: 'Leer', color: 'gray', position: 4 },
  ],
  courses: [course('basis', 'linux'), course('shell', 'linux'), course('rechte', 'linux'), course('grundlagen', 'net'), course('docker', 'box'), course('podman', 'box'), course('loose', null), course('lauf', 'sport'), course('halbmarathon', 'sport')],
  links: [
    link('a', 'basis', 'shell'),
    link('b', 'shell', 'rechte'),
    link('c', 'rechte', 'docker'),
    link('d', 'shell', 'docker'),
    link('e', 'grundlagen', 'docker'),
    link('f', 'docker', 'Kubernetes', true),
    link('g', 'Heimnetz', 'grundlagen', false, true),
    link('h', 'grundlagen', 'IPv4', true),
    link('i', 'IPv4', 'Subnetting', true, true),
    link('j', 'docker', 'podman'),
    link('k', 'lauf', 'halbmarathon'),
  ],
  canEditAreas: true,
  topicAreas: [
    { key: 't:heimnetz', areaId: 'net' },
    { key: 't:ipv4', areaId: 'net' },
    { key: 't:subnetting', areaId: 'net' },
  ],
};

const W = nodeW;
const H = (n: MapNode) => (n.compact ? ROW_H : NODE_H);
const overlap = (a: MapNode, b: MapNode) => !(a.x + W(a) <= b.x || b.x + W(b) <= a.x || a.y + H(a) <= b.y || b.y + H(b) <= a.y);
const at = (l: MapLayout, k: string) => l.nodes.find((n) => n.key === k)!;
const box = (l: MapLayout, id: string | null) => l.areas.find((a) => a.id === id)!;
const SQUARE = /^M[\d.-]+,[\d.-]+( L[\d.-]+,[\d.-]+( Q[\d.-]+,[\d.-]+ [\d.-]+,[\d.-]+)?)+$/;
function sane(l: MapLayout) {
  for (const a of l.nodes) for (const b of l.nodes) if (a !== b) expect(overlap(a, b)).toBe(false);
  expect(new Set(l.nodes.map((n) => n.key)).size).toBe(l.nodes.length);
  for (const e of [...l.edges, ...l.areaEdges]) expect(e.d).toMatch(e.d.includes(' C') ? /^M[\d.-]+,[\d.-]+ C/ : SQUARE);
  for (const a of l.areas) for (const b of l.areas) if (a !== b) expect(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y).toBe(true);
  for (const n of l.nodes) {
    expect(n.x).toBeGreaterThanOrEqual(0);
    expect(n.x + W(n)).toBeLessThanOrEqual(l.width);
    expect(n.y + H(n)).toBeLessThanOrEqual(l.height);
  }
}

describe('overview as a path (wide: to the right)', () => {
  const l = layoutCourseMap(MAP, { kind: 'all' });
  it('every course a row inside its area; nothing overlapping', () => {
    sane(l);
    expect(l.nodes.every((n) => n.compact && n.fade === 0)).toBe(true);
    for (const n of l.nodes) {
      const a = box(l, n.areaId);
      expect(n.x).toBeGreaterThan(a.x);
      expect(n.y + ROW_H).toBeLessThanOrEqual(a.y + a.h);
    }
  });
  it('areas by their step: Linux and Netzwerk first, Container after them; one arrow per pair with its number', () => {
    expect(box(l, 'linux').x).toBe(box(l, 'net').x);
    expect(box(l, 'box').x).toBeGreaterThan(box(l, 'linux').x + box(l, 'linux').w);
    expect(l.areaEdges.map((e) => [e.from, e.to, e.n]).sort()).toEqual([
      ['linux', 'box', 2],
      ['net', 'box', 1],
    ]);
    // Only links inside an area are drawn as lines; none across.
    expect(l.edges.every((e) => !e.across)).toBe(true);
  });
  it('areas without links between them form a path of their own below; an empty area too', () => {
    const main = Math.max(...['linux', 'net', 'box'].map((id) => box(l, id).y + box(l, id).h));
    expect(box(l, 'sport').y).toBeGreaterThan(main);
    expect(box(l, 'empty')).toBeTruthy();
    expect(box(l, null)).toBeTruthy();
  });
  it('steps inside an area: Heimnetz → Grundlagen → IPv4 → Subnetting from top to bottom', () => {
    const ys = ['t:heimnetz', 'v:grundlagen', 't:ipv4', 't:subnetting'].map((k) => at(l, k).y);
    expect([...ys].sort((a, b) => a - b)).toEqual(ys);
  });
  it('an arrow over a step runs above the path', () => {
    const three: typeof MAP = { ...MAP, links: [...MAP.links, link('z', 'basis', 'Kubernetes', true)], areas: [...MAP.areas, { id: 'k8s', name: 'K8s', color: 'blue', position: 5 }], topicAreas: [...MAP.topicAreas!, { key: 't:kubernetes', areaId: 'k8s' }] };
    const m = layoutCourseMap(three, { kind: 'all' });
    sane(m);
    const leap = m.areaEdges.find((e) => e.from === 'linux' && e.to === 'k8s')!;
    const top = Math.min(...['linux', 'box', 'k8s'].map((id) => box(m, id).y));
    expect(Math.min(...[...leap.d.matchAll(/,([\d.-]+)/g)].map((x) => Number(x[1])))).toBeLessThan(top);
  });
});

describe('overview narrow: downwards', () => {
  it('steps as rows: Container below Linux', () => {
    const l = layoutCourseMap(MAP, { kind: 'all' }, { narrow: true });
    sane(l);
    expect(box(l, 'box').y).toBeGreaterThan(box(l, 'linux').y + box(l, 'linux').h);
    expect(box(l, 'linux').y).toBe(box(l, 'net').y);
  });
});

describe('a course in focus', () => {
  const l = layoutCourseMap(MAP, { kind: 'course', key: 'v:podman' });
  it('the whole area in the middle; foundations to the left by distance; faded by links away', () => {
    sane(l);
    expect(box(l, 'box')).toBeTruthy();
    for (const k of ['v:docker', 'v:podman', 't:kubernetes']) expect(at(l, k).x).toBeGreaterThan(box(l, 'box').x);
    expect(at(l, 'v:podman').fade).toBe(0);
    expect(at(l, 'v:docker').fade).toBe(1);
    expect(at(l, 'v:rechte').fade).toBe(2);
    expect(at(l, 'v:grundlagen').fade).toBe(2);
    expect(at(l, 'v:shell').fade).toBe(2);
    expect(at(l, 'v:basis').fade).toBe(3);
    expect(at(l, 't:kubernetes').fade).toBeNull();
    // Columns: L1 (into the area) nearest, L2 (into L1) further left.
    expect(at(l, 'v:rechte').x).toBe(at(l, 'v:grundlagen').x);
    expect(at(l, 't:heimnetz').x).toBeLessThan(at(l, 'v:grundlagen').x);
    expect(at(l, 'v:basis').x).toBeLessThan(at(l, 'v:shell').x === at(l, 'v:rechte').x ? at(l, 'v:rechte').x : at(l, 'v:shell').x + 1);
    expect(l.chain).toEqual(['v:basis', 'v:shell', 'v:rechte', 'v:docker', 'v:podman']);
  });
  it('edges on the way of the course are marked; others faint', () => {
    expect(l.edges.find((e) => e.id === 'j')!.focus).toBe(true);
    expect(l.edges.find((e) => e.id === 'f')!.fade).toBeNull();
  });
  it('narrow stacks the columns above and below the area', () => {
    const n = layoutCourseMap(MAP, { kind: 'course', key: 'v:docker' }, { narrow: true });
    sane(n);
    expect(at(n, 'v:rechte').y).toBeLessThan(box(n, 'box').y);
    expect(at(n, 'v:docker').y).toBeGreaterThan(box(n, 'box').y);
  });
  it('a course without links stands alone in its area; a cycle does not hang', () => {
    expect(layoutCourseMap(MAP, { kind: 'course', key: 'v:loose' }).nodes.map((n) => n.key)).toEqual(['v:loose']);
    const cyc = { ...MAP, links: [link('x', 'basis', 'docker'), link('y', 'docker', 'basis')] };
    expect(layoutCourseMap(cyc, { kind: 'course', key: 'v:docker' }).nodes.length).toBeGreaterThan(1);
    expect(longestChain([{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }], 'a').length).toBeLessThanOrEqual(2);
  });
});

describe('an area in focus', () => {
  it('the area full, the column next to it full, the one after it faded', () => {
    const l = layoutCourseMap(MAP, { kind: 'area', id: 'box' });
    sane(l);
    expect(at(l, 'v:docker').fade).toBe(0);
    expect(at(l, 'v:rechte').fade).toBe(1);
    expect(at(l, 't:heimnetz').fade).toBe(2);
    expect(l.edges.map((e) => e.id).sort()).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'j']);
  });
});

describe('square paths', () => {
  it('round corners only where the path turns', () => {
    expect(squarePath([[0, 0], [0, 40], [60, 40]])).toBe('M0,0 L0,32 Q0,40 8,40 L60,40');
  });
});

/** 2.28 (C-13): curved arrows – a Bézier each, every arrow its own point on a card and its own lane, coloured by area. */
describe('curved arrows (C-13)', () => {
  const CURVE = /^M[\d.-]+,[\d.-]+ C[\d.-]+,[\d.-]+ [\d.-]+,[\d.-]+ [\d.-]+,[\d.-]+$/;
  const ends = (d: string) => {
    const n = d.match(/-?[\d.]+/g)!.map(Number);
    return { a: `${n[0]},${n[1]}`, b: `${n[6]},${n[7]}`, c1: n[2], c2: n[4] };
  };
  for (const narrow of [false, true]) {
    const l = layoutCourseMap(MAP, { kind: 'all' }, { narrow });
    it(`overview${narrow ? ' (narrow)' : ''}: arrows between areas are curves coloured by the area they come from, no shared end points; inside an area a tree (2.30)`, () => {
      expect(l.curved).toBe(true);
      for (const e of l.areaEdges) expect(e.d).toMatch(CURVE);
      for (const e of l.edges) expect(e.d).toMatch(SQUARE);
      const linuxBox = l.areaEdges.find((e) => e.from === 'linux' && e.to === 'box')!;
      expect(linuxBox.color).toBe('orange');
      const pts = l.areaEdges.flatMap((e) => [ends(e.d).a, ends(e.d).b]);
      expect(new Set(pts).size).toBe(pts.length);
    });
  }
  it('area in focus (2.30): inside the area the tree; links across latent, one arrow per neighbouring group at the edge', () => {
    const l = layoutCourseMap(MAP, { kind: 'area', id: 'box' });
    const inside = l.edges.filter((e) => at(l, e.from).areaId === 'box' && at(l, e.to).areaId === 'box');
    expect(inside.length).toBe(2);
    expect(inside.every((e) => !e.latent && e.d.match(SQUARE))).toBe(true);
    expect(l.edges.filter((e) => e.across).every((e) => e.latent)).toBe(true);
    for (const e of l.areaEdges) expect(e.d).toMatch(CURVE);
    // Into Container: Linux (rechte, shell → docker) and Netzwerk (grundlagen → docker) – one arrow each with its count.
    const into = l.areaEdges.filter((e) => e.to === 'box').map((e) => [e.from, e.n]);
    expect(into.sort()).toEqual([
      ['linux', 2],
      ['net', 1],
    ]);
  });
  it('curves are the only style (2.31, B: "Eckig" dropped)', () => {
    const l = layoutCourseMap(MAP, { kind: 'all' });
    expect(l.curved).toBe(true);
    for (const e of l.areaEdges) expect(e.d).not.toMatch(SQUARE);
  });
});

/** 2.30 (C-20): an area as a tree – the main path straight, branches off one stem, detours and second foundations latent. */
describe('main path and stem (2.30)', () => {
  const nets = ['dns', 'ethernet', 'ipv4', 'ipv6', 'wireshark', 'sicherheit', 'routing', 'zert'];
  const TREE: CourseMapDTO = {
    areas: [
      { id: 'zahl', name: 'Zahlensysteme', color: 'orange', position: 0 },
      { id: 'net', name: 'Netzwerk', color: 'blue', position: 1 },
    ],
    courses: ['rechnen', 'dezimal', 'binaer', 'bool', 'zeichen', 'ieee'].map((k) => course(k, 'zahl')).concat(['heimnetz', 'grundlagen', ...nets].map((k) => course(k, 'net'))),
    links: [
      link('z1', 'rechnen', 'dezimal'),
      link('z2', 'rechnen', 'binaer'),
      link('z3', 'dezimal', 'binaer'),
      link('z4', 'binaer', 'bool'),
      link('z5', 'binaer', 'zeichen'),
      link('z6', 'binaer', 'ieee'),
      link('z7', 'zeichen', 'ieee'),
      link('n0', 'heimnetz', 'grundlagen'),
      ...nets.map((k, i) => link(`n${i + 1}`, 'grundlagen', k)),
      link('x1', 'binaer', 'ipv4'),
    ],
    canEditAreas: true,
    topicAreas: [],
  };
  const keys = (l: MapLayout, area: string) => l.nodes.filter((n) => n.areaId === area).sort((a, b) => a.y - b.y);
  for (const narrow of [false, true]) {
      const l = layoutCourseMap(TREE, { kind: 'all' }, { narrow });
      it(`overview${narrow ? ' narrow' : ''}: detours latent, the main path straight, branches right under their course`, () => {
        sane(l);
        const latent = l.edges.filter((e) => e.latent).map((e) => e.id);
        expect(latent.sort()).toEqual(['z2', 'z6']);
        const zahl = keys(l, 'zahl');
        expect(zahl.map((n) => n.key)).toEqual(['v:rechnen', 'v:dezimal', 'v:binaer', 'v:bool', 'v:zeichen', 'v:ieee']);
        const main = zahl.filter((n) => n.main);
        expect(main.map((n) => n.key)).toEqual(['v:rechnen', 'v:dezimal', 'v:binaer', 'v:zeichen', 'v:ieee']);
        expect(new Set(main.map((n) => n.x)).size).toBe(1);
        expect(at(l, 'v:bool').x).toBeGreaterThan(main[0].x);
        expect(at(l, 'v:bool').x + nodeW(at(l, 'v:bool'))).toBe(main[0].x + nodeW(main[0]));
        expect(l.edges.filter((e) => e.kind === 'main').map((e) => e.id).sort()).toEqual(['n0', 'z1', 'z3', 'z5', 'z7']);
        // Netzwerk: Heimnetz → Grundlagen, then its eight branches off one stem.
        const net = keys(l, 'net');
        expect(net.slice(0, 2).map((n) => n.key)).toEqual(['v:heimnetz', 'v:grundlagen']);
        expect(net.slice(2).every((n) => n.depth === 1)).toBe(true);
        const stems = l.edges.filter((e) => e.from === 'v:grundlagen' && e.kind === 'branch').map((e) => e.d.match(/^M([\d.-]+),([\d.-]+)/)!.slice(1).join());
        expect(stems).toHaveLength(8);
        expect(new Set(stems).size).toBe(1);
      });
    }
  it('area in focus: the link from another area is latent, one arrow at the edge; a course in focus shows its own way', () => {
    const area = layoutCourseMap(TREE, { kind: 'area', id: 'net' });
    expect(area.edges.find((e) => e.id === 'x1')!.latent).toBe(true);
    expect(area.areaEdges.filter((e) => e.to === 'net').map((e) => [e.from, e.n])).toEqual([['zahl', 1]]);
    const ipv4 = layoutCourseMap(TREE, { kind: 'course', key: 'v:ipv4' });
    const x1 = ipv4.edges.find((e) => e.id === 'x1')!;
    expect(x1.focus).toBe(true);
    expect(x1.latent).toBeFalsy();
  });
  it('narrow focus: no card wider than a phone', () => {
    const l = layoutCourseMap(TREE, { kind: 'area', id: 'net' }, { narrow: true });
    sane(l);
    for (const n of l.nodes) expect(nodeW(n)).toBeLessThanOrEqual(NODE_W);
  });
});
