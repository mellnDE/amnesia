import { describe, expect, it } from 'vitest';
import { courseTrack, type CourseLinkDTO, type CourseSummaryDTO } from '../src/index';

type C = CourseSummaryDTO & { areaId?: string | null };
const course = (id: string, name: string, done = 0, lessons = 4, extra: Partial<C> = {}): C => ({ vaultId: id, name, topic: null, aliases: [], level: null, lessons, done, hasPath: false, ...extra });
const v = (id: string, title = id) => ({ vaultId: id, title });
const t = (title: string) => ({ vaultId: null, title });
const link = (from: { vaultId: string | null; title: string }, to: { vaultId: string | null; title: string }, needs: string[] = []): Pick<CourseLinkDTO, 'from' | 'to' | 'needs'> => ({ from, to, needs });
const keys = (r: ReturnType<typeof courseTrack>) => r!.steps.map((s) => s.key);

describe('course track (2.30, C)', () => {
  it('a chain: foundations first, the target last', () => {
    const courses = [course('a', 'Linux'), course('b', 'Docker'), course('c', 'Kubernetes')];
    const r = courseTrack({ courses, links: [link(v('b'), v('c')), link(v('a'), v('b'))], target: 'v:c' });
    expect(keys(r)).toEqual(['v:a', 'v:b', 'v:c']);
    expect(r!.current).toBe(0);
    expect(r!.steps[2]).toMatchObject({ kind: 'course', title: 'Kubernetes', status: 'open', vaultId: 'c' });
  });

  it('only what the target builds on; follow-ups and unrelated courses stay out', () => {
    const courses = [course('a', 'A'), course('b', 'B'), course('c', 'C'), course('x', 'X')];
    const r = courseTrack({ courses, links: [link(v('a'), v('b')), link(v('b'), v('c')), link(v('x'), v('a'))], target: 'v:b' });
    expect(keys(r)).toEqual(['v:x', 'v:a', 'v:b']);
  });

  it('a diamond: each foundation once, one branch finished before the next, the longer chain first', () => {
    // a → b → d, a → c1 → c2 → d
    const courses = [course('a', 'A'), course('b', 'B'), course('c1', 'C1'), course('c2', 'C2'), course('d', 'D')];
    const links = [link(v('a'), v('b')), link(v('b'), v('d')), link(v('a'), v('c1')), link(v('c1'), v('c2')), link(v('c2'), v('d'))];
    expect(keys(courseTrack({ courses, links, target: 'v:d' }))).toEqual(['v:a', 'v:c1', 'v:c2', 'v:b', 'v:d']);
  });

  it('equal chains: by the position of the area, then by title', () => {
    const courses = [course('z', 'Zebra', 0, 4, { areaId: 'first' }), course('m', 'Mitte', 0, 4, { areaId: 'second' }), course('b', 'Beta', 0, 4, { areaId: 'second' }), course('d', 'Ziel')];
    const links = [link(v('m'), v('d')), link(v('b'), v('d')), link(v('z'), v('d'))];
    const areas = [{ id: 'second', position: 1 }, { id: 'first', position: 0 }];
    expect(keys(courseTrack({ courses, links, areas, target: 'v:d' }))).toEqual(['v:z', 'v:b', 'v:m', 'v:d']);
    // Without areas: by title.
    expect(keys(courseTrack({ courses, links, target: 'v:d' }))).toEqual(['v:b', 'v:m', 'v:z', 'v:d']);
  });

  it('is stable: the order of links and courses does not matter', () => {
    const courses = [course('a', 'A'), course('b', 'B'), course('c', 'C'), course('d', 'D'), course('e', 'E')];
    const links = [link(v('a'), v('c')), link(v('b'), v('c')), link(v('c'), v('e')), link(v('d'), v('e')), link(v('a'), v('d'))];
    const first = keys(courseTrack({ courses, links, target: 'v:e' }));
    for (let i = 0; i < 5; i++) {
      const shuffled = [...links.slice(i), ...links.slice(0, i)].reverse();
      expect(keys(courseTrack({ courses: [...courses].reverse(), links: shuffled, target: 'v:e' }))).toEqual(first);
    }
    expect(first[first.length - 1]).toBe('v:e');
    expect(new Set(first).size).toBe(first.length);
  });

  it('cycles are cut, every node once, the target last', () => {
    const courses = [course('a', 'A'), course('b', 'B'), course('c', 'C')];
    const links = [link(v('a'), v('b')), link(v('b'), v('c')), link(v('c'), v('a'))];
    const r = keys(courseTrack({ courses, links, target: 'v:c' }));
    expect(r).toEqual(['v:a', 'v:b', 'v:c']);
    expect(keys(courseTrack({ courses, links: [link(v('a'), v('a'))], target: 'v:a' }))).toEqual(['v:a']);
  });

  it('`needs` of a link are foundations too: a course by its name, else a missing topic', () => {
    const courses = [course('a', 'Linux'), course('b', 'Docker'), course('n', 'Netzwerk Grundlagen', 0, 4, { topic: 'Netzwerk' })];
    const r = courseTrack({ courses, links: [link(v('a'), v('b'), ['Netzwerk', 'YAML'])], target: 'v:b' });
    expect(keys(r)).toEqual(['v:a', 'v:n', 't:yaml', 'v:b']);
    expect(r!.steps[2]).toMatchObject({ kind: 'missing', status: 'missing', title: 'YAML', vaultId: null });
  });

  it('a note in brackets of a `needs` title does not hide the course it names', () => {
    const courses = [course('d', 'Docker Grundlagen'), course('k', 'Kubernetes')];
    const r = courseTrack({ courses, links: [link(v('d'), v('k'), ['Docker-Grundlagen (z. B. dein Kurs „Docker Grundlagen“)', 'YAML (Syntax)'])], target: 'v:k' });
    expect(keys(r)).toEqual(['v:d', 't:yaml', 'v:k']);
    expect(r!.steps[1].title).toBe('YAML');
  });

  it('a gap: planned topics are steps "missing", also with foundations of their own and as the target', () => {
    const courses = [course('a', 'Linux'), course('c', 'Kubernetes')];
    const links = [link(v('a'), t('Docker')), link(t('Docker'), v('c')), link(v('c'), t('Service Mesh'))];
    const r = courseTrack({ courses, links, target: 'v:c' });
    expect(keys(r)).toEqual(['v:a', 't:docker', 'v:c']);
    expect(r!.steps[1]).toMatchObject({ kind: 'missing', title: 'Docker' });
    expect(keys(courseTrack({ courses, links, target: 't:service mesh' }))).toEqual(['v:a', 't:docker', 'v:c', 't:service mesh']);
  });

  it('start and progress: done steps stay in the line, the first open one is current; skipped ones do not hold up', () => {
    const courses = [course('a', 'A', 4), course('b', 'B', 2), course('c', 'C')];
    const links = [link(v('a'), v('b')), link(t('Lücke'), v('b')), link(v('b'), v('c'))];
    const r = courseTrack({ courses, links, target: 'v:c' })!;
    expect(r.steps.map((s) => s.status)).toEqual(['done', 'missing', 'started', 'open']);
    expect(r.current).toBe(1);
    expect(r.passed).toBe(1);
    const s = courseTrack({ courses, links, target: 'v:c', skipped: ['t:lücke', 'v:c', 'v:a'] })!;
    expect(s.steps.map((x) => x.skipped)).toEqual([false, true, false, false]); // done and the target are never "skipped"
    expect(s.current).toBe(2);
    expect(s.passed).toBe(2);
  });

  it('finished: current is past the end; a target alone is a track of one', () => {
    const done = [course('a', 'A', 4), course('b', 'B', 4)];
    const r = courseTrack({ courses: done, links: [link(v('a'), v('b'))], target: 'v:b' })!;
    expect(r.current).toBe(2);
    expect(courseTrack({ courses: [course('a', 'A')], links: [], target: 'v:a' })!.steps).toHaveLength(1);
  });

  it('an unknown target gives null', () => {
    expect(courseTrack({ courses: [course('a', 'A')], links: [], target: 'v:weg' })).toBeNull();
    expect(courseTrack({ courses: [], links: [], target: 't:nichts' })).toBeNull();
  });

  it('a very long chain neither overflows nor grows without bound', () => {
    const n = 5000;
    const courses = Array.from({ length: n }, (_, i) => course(`c${i}`, `Kurs ${i}`));
    const links = Array.from({ length: n - 1 }, (_, i) => link(v(`c${i}`), v(`c${i + 1}`)));
    const r = courseTrack({ courses, links, target: `v:c${n - 1}` })!;
    expect(r.steps).toHaveLength(200);
    expect(r.steps[199].key).toBe(`v:c${n - 1}`);
    expect(r.steps[0].key).toBe(`v:c${n - 200}`);
  });
});
