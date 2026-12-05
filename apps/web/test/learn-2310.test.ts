import { describe, expect, it } from 'vitest';
import type { CourseMapCourse, CourseMapDTO } from '@vault/shared';
import { courseState, foundations, groupCourses, isFiltered, matchesCourse, NO_FILTER } from '../src/screens/course/learn-filter';

/**
 * 2.31 (C): the tab "Kurse" – every area in the map's order (an empty one too), planned topics in their area, search
 * and filters by state and level, foundations finished per course.
 */

const course = (vaultId: string, name: string, areaId: string | null, done: number, lessons: number, extra: Partial<CourseMapCourse> = {}): CourseMapCourse => ({
  vaultId,
  name,
  topic: null,
  aliases: [],
  level: 'einsteiger',
  lessons,
  done,
  hasPath: true,
  areaId,
  canEdit: false,
  ...extra,
});
const link = (id: string, from: string | { title: string }, to: string | { title: string }) => ({
  id,
  from: typeof from === 'string' ? { vaultId: from, title: from } : { vaultId: null, title: from.title },
  to: typeof to === 'string' ? { vaultId: to, title: to } : { vaultId: null, title: to.title },
  why: '',
  guide: '',
  needs: [],
  canEdit: false,
});

const MAP: CourseMapDTO = {
  areas: [
    { id: 'sec', name: 'Sicherheit', color: 'red', position: 3 },
    { id: 'net', name: 'Netzwerk', color: 'blue', position: 1 },
    { id: 'box', name: 'Container', color: 'teal', position: 2 },
  ],
  courses: [
    course('docker', 'Docker Grundlagen', 'box', 2, 19, { topic: 'Container', aliases: ['Docker'] }),
    course('k8s', 'Kubernetes Einstieg', 'box', 0, 1, { level: 'fortgeschritten' }),
    course('ip', 'Grundlagen Netzwerke', 'net', 19, 19),
    course('py', 'Python Einführung', null, 0, 12),
    course('lost', 'Alter Bereich', 'gone', 1, 4),
  ],
  links: [link('a', 'ip', 'docker'), link('b', 'docker', 'k8s'), link('c', 'ip', 'k8s'), link('d', 'docker', { title: 'Container-Netzwerke' }), link('e', { title: 'IPv6' }, 'ip')],
  canEditAreas: true,
  topicAreas: [{ key: 't:ipv6', areaId: 'net' }],
};

describe('state and search', () => {
  it('open, started, finished; a course without lessons is open', () => {
    expect(MAP.courses.map(courseState)).toEqual(['begonnen', 'offen', 'fertig', 'offen', 'begonnen']);
    expect(courseState({ done: 0, lessons: 0 })).toBe('offen');
  });
  it('the search looks at name, topic, aliases and the description, every word, without accents', () => {
    const [docker, , , py] = MAP.courses;
    expect(matchesCourse(docker, { ...NO_FILTER, q: 'container' })).toBe(true);
    expect(matchesCourse(docker, { ...NO_FILTER, q: 'docker grund' })).toBe(true);
    expect(matchesCourse(docker, { ...NO_FILTER, q: 'docker python' })).toBe(false);
    expect(matchesCourse(py, { ...NO_FILTER, q: 'einfuhrung' })).toBe(true);
    expect(matchesCourse(py, { ...NO_FILTER, q: 'schleifen' }, 'Variablen, Schleifen, Funktionen')).toBe(true);
    expect(isFiltered(NO_FILTER)).toBe(false);
    expect(isFiltered({ ...NO_FILTER, q: '  ' })).toBe(false);
    expect(isFiltered({ ...NO_FILTER, level: 'experte' })).toBe(true);
  });
});

describe('areas and planned topics', () => {
  it('without a filter: every area in the map order, an empty one too; "Ohne Bereich" last, with an unknown area', () => {
    const g = groupCourses(MAP);
    expect(g.map((x) => x.area?.id ?? null)).toEqual(['net', 'box', 'sec', null]);
    expect(g[2]).toMatchObject({ courses: [], planned: [] });
    expect(g[3].courses.map((c) => c.vaultId).sort()).toEqual(['lost', 'py']);
    // Courses by name inside an area.
    expect(g[1].courses.map((c) => c.name)).toEqual(['Docker Grundlagen', 'Kubernetes Einstieg']);
  });
  it('planned topics: in their own area, else in the area of the course at the link\'s other end; each once', () => {
    const g = groupCourses(MAP);
    expect(g[0].planned).toEqual([{ key: 't:ipv6', title: 'IPv6' }]);
    expect(g[1].planned.map((p) => p.title)).toEqual(['Container-Netzwerke']);
  });
  it('with a filter: only areas with a match, no planned topics, no empty areas', () => {
    expect(groupCourses(MAP, { ...NO_FILTER, state: 'fertig' }).map((x) => [x.area?.id, x.courses.map((c) => c.vaultId), x.planned.length])).toEqual([['net', ['ip'], 0]]);
    expect(groupCourses(MAP, { ...NO_FILTER, level: 'fortgeschritten' }).flatMap((x) => x.courses.map((c) => c.vaultId))).toEqual(['k8s']);
    expect(groupCourses(MAP, { ...NO_FILTER, q: 'nichts davon' })).toEqual([]);
    expect(groupCourses(MAP, { ...NO_FILTER, q: 'variablen' }, (id) => (id === 'py' ? 'Variablen und Schleifen' : '')).map((x) => x.area)).toEqual([null]);
  });
  it('without areas and links nothing but "Ohne Bereich" when it holds courses', () => {
    expect(groupCourses({ ...MAP, areas: [], links: [], topicAreas: [] }).map((x) => x.area)).toEqual([null]);
    expect(groupCourses({ ...MAP, areas: [], courses: [], links: [], topicAreas: [] })).toEqual([]);
  });
});

describe('foundations', () => {
  it('per course: how many foundations, how many of them finished; planned topics count as not finished', () => {
    const f = foundations(MAP);
    expect(f.get('docker')).toEqual({ done: 1, of: 1 });
    expect(f.get('k8s')).toEqual({ done: 1, of: 2 });
    expect(f.get('ip')).toEqual({ done: 0, of: 1 });
    expect(f.get('py')).toBeUndefined();
  });
});
