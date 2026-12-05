import { z } from 'zod';
import { courseFor, courseStatus, type CoursePathStatus, type CourseSummaryDTO } from './course-path.js';
import { COURSE_MAP_LIMITS, courseNodeKey, type CourseAreaDTO, type CourseLinkDTO, type CourseMapEnd } from './course-map.js';

/**
 * The fixed track to a target course (2.30, C): one plain line of steps with a fixed start and end, computed from the
 * links of the course map. Named `track`/`target` in code (`goal` belongs to the chat's /goal).
 *
 * Rules, the same on the server and in the app:
 * - everything the target builds on comes before it (links backwards, also the `needs` of a link);
 * - one foundation is finished completely before the next begins (depth first, post order);
 * - among several foundations: the longest chain first, then the area's position, then the title – so the same map
 *   always gives the same track;
 * - cycles are cut where they close (like the map's levels);
 * - a planned topic without a course is a step `missing` ("fehlt noch").
 */

export type CourseTrackKind = 'course' | 'missing';

export interface CourseTrackStep {
  /** Node key of the map (`v:<vault>` or `t:<title>`). */
  key: string;
  kind: CourseTrackKind;
  /** `missing` for a planned topic; a course by the reader's progress. */
  status: CoursePathStatus;
  /** Set aside by the reader: stays in the line, does not hold the track up. */
  skipped: boolean;
  vaultId: string | null;
  title: string;
  lessons: number;
  done: number;
}

export interface CourseTrack {
  steps: CourseTrackStep[];
  /** Index of the step to go on with (first one neither done nor skipped); `steps.length` when the track is finished. */
  current: number;
  /** Steps behind the reader (done or skipped). */
  passed: number;
}

export interface CourseTrackInput {
  /** The links as the reader sees them (`CourseMapDTO.links`). */
  links: Pick<CourseLinkDTO, 'from' | 'to' | 'needs'>[];
  /** The reader's courses; `areaId` where known (order among equals). */
  courses: (CourseSummaryDTO & { areaId?: string | null })[];
  areas?: Pick<CourseAreaDTO, 'id' | 'position'>[];
  /** Areas of planned topics (`CourseMapDTO.topicAreas`). */
  topicAreas?: { key: string; areaId: string }[];
  /** Node key of the target. */
  target: string;
  /** Node keys the reader skipped. */
  skipped?: Iterable<string>;
}

export const COURSE_TRACK_LIMITS = { steps: 200, skipped: 200 } as const;

const collator = new Intl.Collator('de', { numeric: true, sensitivity: 'base' });

/** The node a `needs` title stands for: one of the reader's courses, else a planned topic. */
const needEnd = (title: string, courses: CourseSummaryDTO[]): CourseMapEnd => {
  // Models write notes into the title ("Docker-Grundlagen (z. B. dein Kurs „Docker Grundlagen“)"): without them, too.
  const bare = title.replace(/\s*\([^)]*\)\s*/g, ' ').trim();
  const c = courseFor(title, courses) ?? (bare && bare !== title.trim() ? courseFor(bare, courses) : null);
  return c ? { vaultId: c.vaultId, title: c.name } : { vaultId: null, title: (bare || title).trim() };
};

/** The track to `target`, or null when the reader's map has no such node. */
export function courseTrack(input: CourseTrackInput): CourseTrack | null {
  const { links, courses } = input;
  const byVault = new Map(courses.map((c) => [`v:${c.vaultId}`, c]));
  const titles = new Map<string, string>();
  const preds = new Map<string, Set<string>>();
  const note = (e: CourseMapEnd) => {
    const key = courseNodeKey(e);
    if (!titles.has(key)) titles.set(key, byVault.get(key)?.name ?? e.title.trim());
    if (!preds.has(key)) preds.set(key, new Set());
    return key;
  };
  for (const c of courses) note({ vaultId: c.vaultId, title: c.name });
  for (const l of links) {
    const from = note(l.from);
    const to = note(l.to);
    if (from !== to) preds.get(to)!.add(from);
    for (const n of l.needs ?? []) {
      if (!n.trim()) continue;
      const need = note(needEnd(n, courses));
      if (need !== to) preds.get(to)!.add(need);
    }
  }
  if (!preds.has(input.target)) return null;

  // Longest chain of foundations below each node (cycles cut where they close).
  const depth = new Map<string, number>();
  const open = new Set<string>();
  const depthOf = (k: string): number => {
    const known = depth.get(k);
    if (known !== undefined) return known;
    if (open.has(k)) return 0;
    open.add(k);
    let d = 0;
    for (const p of preds.get(k) ?? []) d = Math.max(d, depthOf(p) + 1);
    open.delete(k);
    depth.set(k, d);
    return d;
  };
  const position = new Map((input.areas ?? []).map((a) => [a.id, a.position]));
  const topicArea = new Map((input.topicAreas ?? []).map((t) => [t.key, t.areaId]));
  const rank = (k: string) => {
    const area = byVault.get(k)?.areaId ?? topicArea.get(k) ?? null;
    return area !== null && position.has(area) ? position.get(area)! : Number.MAX_SAFE_INTEGER;
  };
  const order = (a: string, b: string) => depthOf(b) - depthOf(a) || rank(a) - rank(b) || collator.compare(titles.get(a)!, titles.get(b)!) || (a < b ? -1 : a > b ? 1 : 0);

  const out: string[] = [];
  const seen = new Set<string>();
  // Iterative post order (a long chain must not overflow the stack).
  const stack: { key: string; next: string[] }[] = [];
  const enter = (key: string) => {
    seen.add(key);
    stack.push({ key, next: [...(preds.get(key) ?? [])].sort(order) });
  };
  enter(input.target);
  while (stack.length) {
    const top = stack[stack.length - 1];
    const p = top.next.shift();
    if (p === undefined) {
      out.push(top.key);
      stack.pop();
    } else if (!seen.has(p)) enter(p);
  }
  // Far more steps than anyone follows: keep the end of the line (the target and what is nearest to it).
  const keys = out.length > COURSE_TRACK_LIMITS.steps ? out.slice(out.length - COURSE_TRACK_LIMITS.steps) : out;
  const skipped = new Set(input.skipped ?? []);
  const steps = keys.map((key): CourseTrackStep => {
    const c = byVault.get(key) ?? null;
    return {
      key,
      kind: c ? 'course' : 'missing',
      status: courseStatus(c),
      // The target itself cannot be skipped: it is the end of the track.
      skipped: key !== input.target && skipped.has(key) && courseStatus(c) !== 'done',
      vaultId: c?.vaultId ?? null,
      title: titles.get(key)!,
      lessons: c?.lessons ?? 0,
      done: c?.done ?? 0,
    };
  });
  const behind = (s: CourseTrackStep) => s.status === 'done' || s.skipped;
  const current = steps.findIndex((s) => !behind(s));
  return { steps, current: current < 0 ? steps.length : current, passed: steps.filter(behind).length };
}

/* ---------------- API ---------------- */

const title = z.string().trim().min(1).max(COURSE_MAP_LIMITS.title);
/** `PUT /courses/target`: a course (vault id) or a planned topic (title). */
export const courseTargetInputSchema = z.union([z.object({ vaultId: z.string().min(1).max(64) }).strict(), z.object({ title }).strict()]);
export type CourseTargetInput = z.infer<typeof courseTargetInputSchema>;
/** `POST /courses/target/skip`: a step of the track by its node key; `skipped: false` takes it back. */
export const courseTargetSkipSchema = z.object({ key: z.string().min(3).max(COURSE_MAP_LIMITS.title + 2), skipped: z.boolean().optional() }).strict();
export type CourseTargetSkipInput = z.infer<typeof courseTargetSkipSchema>;

/** `GET /courses/target`. */
export interface CourseTargetDTO {
  /** The target as the reader sees it; null: none set (or it is gone, see `lost`). */
  target: { key: string; vaultId: string | null; title: string } | null;
  /** A target was set, but its course is no longer among the reader's courses (deleted, archived, access lost). */
  lost?: boolean;
  steps: CourseTrackStep[];
  current: number;
  passed: number;
  /** Every step is done or skipped. */
  finished: boolean;
  createdAt: string | null;
}

export const EMPTY_COURSE_TARGET: CourseTargetDTO = { target: null, steps: [], current: 0, passed: 0, finished: false, createdAt: null };
