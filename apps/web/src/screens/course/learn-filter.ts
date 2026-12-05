import { courseNodeKey, type CourseAreaDTO, type CourseLevel, type CourseMapCourse, type CourseMapDTO } from '@vault/shared';

/**
 * 2.31 (C): what the tab "Kurse" shows – the courses by area in the map's order (empty areas too), planned topics as
 * their own tiles, filtered by a search and by state and level. Pure, so the rules can be tested without a browser.
 */

export type CourseState = 'offen' | 'begonnen' | 'fertig';
export interface CourseFilter {
  q: string;
  state: 'alle' | CourseState;
  level: 'alle' | CourseLevel;
}
export const NO_FILTER: CourseFilter = { q: '', state: 'alle', level: 'alle' };
export const isFiltered = (f: CourseFilter) => !!f.q.trim() || f.state !== 'alle' || f.level !== 'alle';

export const courseState = (c: { done: number; lessons: number }): CourseState => (c.lessons > 0 && c.done >= c.lessons ? 'fertig' : c.done > 0 ? 'begonnen' : 'offen');

/** Lower case without accents (a search for "einfuhrung" finds "Einführung"). */
const fold = (s: string) =>
  s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();

export function matchesCourse(c: CourseMapCourse, f: CourseFilter, description = ''): boolean {
  if (f.state !== 'alle' && courseState(c) !== f.state) return false;
  if (f.level !== 'alle' && c.level !== f.level) return false;
  const words = fold(f.q).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = fold([c.name, c.topic ?? '', ...c.aliases, description].join(' '));
  return words.every((w) => hay.includes(w));
}

/** Foundations of each course and how many of them are finished (from the map's links). */
export function foundations(map: Pick<CourseMapDTO, 'courses' | 'links'>): Map<string, { done: number; of: number }> {
  const byId = new Map(map.courses.map((c) => [c.vaultId, c]));
  const out = new Map<string, { done: number; of: number }>();
  for (const l of map.links) {
    if (!l.to.vaultId) continue;
    const from = l.from.vaultId ? byId.get(l.from.vaultId) : null;
    const p = out.get(l.to.vaultId) ?? { done: 0, of: 0 };
    out.set(l.to.vaultId, { done: p.done + (from && courseState(from) === 'fertig' ? 1 : 0), of: p.of + 1 });
  }
  return out;
}

export interface PlannedTopic {
  key: string;
  title: string;
}
export interface AreaGroup {
  /** null: "Ohne Bereich". */
  area: CourseAreaDTO | null;
  courses: CourseMapCourse[];
  planned: PlannedTopic[];
}

/**
 * The areas in the map's order with their courses (by name) and planned topics; "Ohne Bereich" last and only when it
 * holds something. Without a filter every area shows, an empty one too; with a filter only areas with a match, and no
 * planned topics (they have no state or level).
 */
export function groupCourses(map: CourseMapDTO, f: CourseFilter = NO_FILTER, describe: (vaultId: string) => string = () => ''): AreaGroup[] {
  const filtered = isFiltered(f);
  const known = new Set(map.areas.map((a) => a.id));
  const areaOfCourse = (c: CourseMapCourse) => (c.areaId && known.has(c.areaId) ? c.areaId : null);
  const collator = new Intl.Collator('de', { numeric: true, sensitivity: 'base' });
  const courses = map.courses.filter((c) => matchesCourse(c, f, describe(c.vaultId))).sort((a, b) => collator.compare(a.name, b.name));
  // Planned topics: the ends of links without a course, each once, in the area the map gives them.
  const planned = new Map<string, PlannedTopic & { areaId: string | null }>();
  if (!filtered) {
    const topicArea = new Map((map.topicAreas ?? []).map((t) => [t.key, t.areaId]));
    const courseArea = new Map(map.courses.map((c) => [c.vaultId, areaOfCourse(c)]));
    for (const l of map.links)
      for (const [e, other] of [
        [l.from, l.to],
        [l.to, l.from],
      ] as const) {
        if (e.vaultId) continue;
        const key = courseNodeKey(e);
        if (planned.has(key)) continue;
        const own = topicArea.get(key);
        // Like the map: its own area, else the area of the course at the link's other end (mapNodes).
        const near = other.vaultId ? (courseArea.get(other.vaultId) ?? null) : (topicArea.get(courseNodeKey(other)) ?? null);
        planned.set(key, { key, title: e.title, areaId: own && known.has(own) ? own : near && known.has(near) ? near : null });
      }
  }
  const plannedIn = (id: string | null) =>
    [...planned.values()]
      .filter((p) => p.areaId === id)
      .sort((a, b) => collator.compare(a.title, b.title))
      .map(({ key, title }) => ({ key, title }));
  const groups: AreaGroup[] = [...map.areas]
    .sort((a, b) => a.position - b.position)
    .map((area) => ({ area, courses: courses.filter((c) => areaOfCourse(c) === area.id), planned: plannedIn(area.id) }));
  groups.push({ area: null, courses: courses.filter((c) => areaOfCourse(c) === null), planned: plannedIn(null) });
  return groups.filter((g) => (g.area === null || filtered ? g.courses.length > 0 || g.planned.length > 0 : true));
}
