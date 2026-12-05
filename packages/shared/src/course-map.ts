import { z } from 'zod';
import { COURSE_PATH_LIMITS, courseFor, courseTopicSame, type CourseSummaryDTO } from './course-path.js';

/**
 * The central course map (2.28, C): all courses a reader can open, placed in areas (IT, sport, maths …) and linked
 * "builds on" across vaults. The links live in the server's database, not in a vault: a link joins two courses and
 * belongs to neither. An end is a course (its vault id) or a planned topic (only a title, "Mit KI erstellen").
 */

export const COURSE_MAP_LIMITS = { areaName: 60, areas: 100, links: 2000, title: COURSE_PATH_LIMITS.title, why: COURSE_PATH_LIMITS.why, guide: COURSE_PATH_LIMITS.guide, needs: COURSE_PATH_LIMITS.needs } as const;
const L = COURSE_MAP_LIMITS;

/** Colours an area can have (keys of the palette the web app maps to theme colours). */
export const COURSE_AREA_COLORS = ['violet', 'blue', 'teal', 'green', 'amber', 'orange', 'red', 'pink', 'gray'] as const;
export type CourseAreaColor = (typeof COURSE_AREA_COLORS)[number];

export interface CourseAreaDTO {
  id: string;
  name: string;
  color: CourseAreaColor;
  position: number;
}

/** A course on the map: the summary plus its area and whether the reader may change its links and area. */
export interface CourseMapCourse extends CourseSummaryDTO {
  areaId: string | null;
  canEdit: boolean;
}

/** One end of a link: a course (vault id; `title` is its name then) or a planned topic (title only). */
export interface CourseMapEnd {
  vaultId: string | null;
  title: string;
}

/** `to` builds on `from` (from = prerequisite). `needs`: further topics `to` needs besides `from`. */
export interface CourseLinkDTO {
  id: string;
  from: CourseMapEnd;
  to: CourseMapEnd;
  why: string;
  guide: string;
  needs: string[];
  canEdit: boolean;
}

export interface CourseMapDTO {
  areas: CourseAreaDTO[];
  courses: CourseMapCourse[];
  links: CourseLinkDTO[];
  /** May create, rename, move and delete areas (admins and whoever may edit a course). */
  canEditAreas: boolean;
  /** 2.28 (C-10): the area of planned topics (node key `t:…` → area), only for topics in the reader's links. */
  topicAreas: { key: string; areaId: string }[];
}

const title = z.string().trim().min(1).max(L.title);
const end = z.union([z.object({ vaultId: z.string().min(1).max(64) }).strict(), z.object({ title }).strict()]);
export const courseLinkInputSchema = z
  .object({
    from: end,
    to: end,
    why: z.string().trim().max(L.why).optional(),
    guide: z.string().trim().max(L.guide).optional(),
    needs: z.array(title).max(L.needs).optional(),
  })
  .strict();
export type CourseLinkInput = z.infer<typeof courseLinkInputSchema>;
export const courseLinkPatchSchema = courseLinkInputSchema.omit({ from: true, to: true }).strict();
export type CourseLinkPatch = z.infer<typeof courseLinkPatchSchema>;

export const courseAreaInputSchema = z.object({ name: z.string().trim().min(1).max(L.areaName), color: z.enum(COURSE_AREA_COLORS).optional() }).strict();
export const courseAreaPatchSchema = z
  .object({ name: z.string().trim().min(1).max(L.areaName).optional(), color: z.enum(COURSE_AREA_COLORS).optional(), position: z.number().int().min(0).max(10_000).optional() })
  .strict();
export const courseNodeAreaSchema = z.object({ areaId: z.string().min(1).max(64).nullable() }).strict();
export const courseTopicAreaSchema = z.object({ title: z.string().trim().min(1).max(L.title), areaId: z.string().min(1).max(64).nullable() }).strict();

/** The key of a map node: a course by its vault, a planned topic by its words (two spellings, one node). */
export const courseNodeKey = (e: CourseMapEnd) => (e.vaultId ? `v:${e.vaultId}` : `t:${e.title.trim().toLowerCase()}`);

/**
 * An end as the reader sees it: a vault they cannot open is left out (null); a title that names one of their courses
 * becomes that course (a planned topic that was made meanwhile).
 */
export function resolveCourseEnd(e: CourseMapEnd, courses: CourseSummaryDTO[]): CourseMapEnd | null {
  if (e.vaultId) {
    const c = courses.find((x) => x.vaultId === e.vaultId);
    return c ? { vaultId: c.vaultId, title: c.name } : null;
  }
  const c = courseFor(e.title, courses);
  return c ? { vaultId: c.vaultId, title: c.name } : e;
}

/** Whether a title names the course (its name, topic or another name). */
export const courseNamed = (c: Pick<CourseSummaryDTO, 'name' | 'topic' | 'aliases'>, t: string) => [c.name, ...(c.topic ? [c.topic] : []), ...c.aliases].some((n) => courseTopicSame(n, t));

/* ---------------- areas changed by the AI (2.28, C-7) ---------------- */

/** At most this many steps in one `course_areas` call (one approval card). */
export const COURSE_AREA_STEPS_MAX = 60;
const areaName = z.string().trim().min(1).max(L.areaName);
/**
 * One step of a rebuild of the areas: areas named by their name (any case; one made by an earlier step counts), a
 * course by its vault name. Not strict: models add fields of their own, those are dropped.
 */
export const courseAreaStepSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('create'), name: areaName, color: z.enum(COURSE_AREA_COLORS).optional() }),
  z.object({ op: z.literal('rename'), area: areaName, name: areaName }),
  z.object({ op: z.literal('color'), area: areaName, color: z.enum(COURSE_AREA_COLORS) }),
  z.object({ op: z.literal('move'), area: areaName, position: z.number().int().min(0).max(10_000) }),
  z.object({ op: z.literal('assign'), course: z.string().trim().min(1).max(200), area: areaName.nullable() }),
  z.object({ op: z.literal('delete'), area: areaName }),
  // 2.28 (C-11): links between courses and planned topics (before → after), and a planned topic that is a course.
  z.object({ op: z.literal('link'), from: z.string().trim().min(1).max(200), to: z.string().trim().min(1).max(200), why: z.string().trim().max(L.why).optional() }),
  z.object({ op: z.literal('unlink'), from: z.string().trim().min(1).max(200), to: z.string().trim().min(1).max(200) }),
  z.object({ op: z.literal('merge'), topic: z.string().trim().min(1).max(200), into: z.string().trim().min(1).max(200) }),
]);
export type CourseAreaStep = z.infer<typeof courseAreaStepSchema>;
export const courseAreaStepsSchema = z.array(courseAreaStepSchema).min(1).max(COURSE_AREA_STEPS_MAX);

/** A step with its course resolved to the vault (the tool layer knows which courses the user may change). */
export type CourseAreaStepResolved =
  | Exclude<CourseAreaStep, { op: 'assign' | 'link' | 'unlink' | 'merge' }>
  /** A course (`vaultId`) or a planned topic (`topic`: its title, 2.28 C-10); `course` is the name shown. */
  | { op: 'assign'; vaultId?: string; topic?: string; course: string; area: string | null }
  /** 2.28 (C-11): ends resolved – a course (`vaultId`) or a planned topic (`title`); `name` is what the card shows. */
  | { op: 'link'; from: CourseAreaEnd; to: CourseAreaEnd; why?: string }
  | { op: 'unlink'; from: CourseAreaEnd; to: CourseAreaEnd }
  /** The planned topic `topic` becomes another name of the course `vaultId`. */
  | { op: 'merge'; topic: string; vaultId: string; into: string };
/** An end of a link in a rebuild step. */
export type CourseAreaEnd = { vaultId: string; name: string } | { title: string; name: string };

/** The approval card of `course_areas`: the steps as they will happen and each course's area before and after. */
export interface AiCourseAreasCard {
  steps: (
    | { op: 'create'; name: string; color: CourseAreaColor }
    | { op: 'rename'; area: string; name: string }
    | { op: 'color'; area: string; color: CourseAreaColor }
    | { op: 'move'; area: string; position: number }
    | { op: 'delete'; area: string }
  )[];
  /** Areas by name; null = "Ohne Bereich". */
  moves: { course: string; from: string | null; to: string | null; planned?: true }[];
  /** 2.28 (C-11): new links (before → after), by name; a planned end is marked. */
  links?: { from: string; to: string; why?: string; fromPlanned?: true; toPlanned?: true }[];
  /** Links removed. */
  unlinks?: { from: string; to: string }[];
  /** Planned topics that become another name of a course. */
  merges?: { topic: string; into: string }[];
}
