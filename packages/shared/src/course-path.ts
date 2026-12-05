import { z } from 'zod';

/**
 * The learning path of a course (2.27, like roadmap.sh): what to know before (each with a short guide), the course
 * itself, and what the course leads to – a next topic may need more than this course ("needs"). Kept in the course's
 * vault settings (`course.path`); written by `course_create`/`course_path` or by hand. Matched against the courses the
 * reader can open: done, started, or missing ("Mit KI erstellen").
 */

export const COURSE_PATH_LIMITS = { items: 10, needs: 6, title: 100, why: 500, guide: 2000, aliases: 10 } as const;
const L = COURSE_PATH_LIMITS;

export const COURSE_LEVELS = ['einsteiger', 'fortgeschritten', 'experte'] as const;
export type CourseLevel = (typeof COURSE_LEVELS)[number];

const title = z.string().trim().min(1).max(L.title);
const text = (max: number) => z.string().trim().max(max);

export const coursePathSchema = z.object({
  /** The topic in a few words ("Docker", "Kubernetes"); the course's name when missing. */
  topic: text(L.title).optional(),
  /** Other names of the topic, for finding the course from other paths. */
  aliases: z.array(title).max(L.aliases).optional(),
  level: z.enum(COURSE_LEVELS).optional(),
  /** What to know before: title, why, and a guide (what exactly and how to learn it). */
  prerequisites: z.array(z.object({ title, why: text(L.why).optional(), guide: text(L.guide).optional() })).max(L.items).optional(),
  /** What comes after: title, why, and further topics it needs besides this course. */
  next: z.array(z.object({ title, why: text(L.why).optional(), needs: z.array(title).max(L.needs).optional() })).max(L.items).optional(),
});
export type CoursePath = z.infer<typeof coursePathSchema>;

/** Models write the path in many shapes ("prerequisites" as strings, "level" in English): one shape, or an error. */
export function parseCoursePath(v: unknown): { ok: true; path: CoursePath } | { ok: false; error: string } {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { ok: false, error: 'path muss ein Objekt sein' };
  const o = { ...(v as Record<string, unknown>) };
  const items = (x: unknown) => (Array.isArray(x) ? x.map((i) => (typeof i === 'string' ? { title: i } : i)) : x);
  o.prerequisites = items(o.prerequisites ?? o.before ?? o.requires ?? o.vorkenntnisse);
  o.next = items(o.next ?? o.after ?? o.followUps ?? o.weiter);
  if (Array.isArray(o.next)) o.next = (o.next as unknown[]).map((n) => (n && typeof n === 'object' ? { ...(n as object), needs: (n as Record<string, unknown>).needs ?? (n as Record<string, unknown>).requires } : n));
  if (Array.isArray(o.next)) for (const n of o.next as Record<string, unknown>[]) if (n && typeof n === 'object' && 'requires' in n) delete n.requires;
  if (typeof o.level === 'string') {
    const l = o.level.toLowerCase();
    o.level = /^(beginner|einst|anf|basic)/.test(l) ? 'einsteiger' : /^(inter|fortg|mittel)/.test(l) ? 'fortgeschritten' : /^(adv|exp|profi)/.test(l) ? 'experte' : undefined;
  }
  for (const k of ['before', 'requires', 'vorkenntnisse', 'after', 'followUps', 'weiter']) delete o[k];
  const r = coursePathSchema.safeParse(o);
  if (!r.success) return { ok: false, error: r.error.issues.map((i) => `${i.path.join('.') || 'path'}: ${i.message}`).join('; ') };
  return { ok: true, path: r.data };
}

/** A course the reader can open, as `GET /courses` lists it. */
export interface CourseSummaryDTO {
  vaultId: string;
  name: string;
  topic: string | null;
  aliases: string[];
  level: CourseLevel | null;
  lessons: number;
  /** Lessons the reader has done. */
  done: number;
  /** Has a learning path. */
  hasPath: boolean;
}

const STOP = new Set(['kurs', 'grundlagen', 'einfuehrung', 'basics', 'intro', 'introduction', 'fuer', 'for', 'einsteiger', 'anfaenger', 'in', 'die', 'der', 'das', 'und', 'mit', 'von', 'zu', 'the', 'and', 'of', 'to', 'a', 'ein', 'eine']);

/** A topic as compared: lower case, umlauts as ae/oe/ue, ß as ss, words without filler ("Kurs", "Grundlagen"). */
export function courseTopicWords(s: string): string[] {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9+#.]+/g, ' ')
    .split(' ')
    .map((w) => w.replace(/^\.+|\.+$/g, ''))
    .filter((w) => w && !STOP.has(w));
}

/**
 * Whether two topic names mean the same: the same words once filler is gone ("Linux-Grundlagen" = "Linux",
 * "Einführung in Docker" = "Docker-Kurs"). Not a word more: "Netzwerk-Sicherheit" is not "Netzwerk-Grundlagen" –
 * other names of a topic go into its course's `aliases`.
 */
export function courseTopicSame(a: string, b: string): boolean {
  const x = [...new Set(courseTopicWords(a))].sort();
  const y = [...new Set(courseTopicWords(b))].sort();
  return x.length > 0 && x.length === y.length && x.every((w, i) => w === y[i]);
}

/** The course for a topic of a path (best: same words), not the course itself. */
export function courseFor(topic: string, courses: CourseSummaryDTO[], self?: string): CourseSummaryDTO | null {
  const names = (c: CourseSummaryDTO) => [c.name, ...(c.topic ? [c.topic] : []), ...c.aliases];
  const hits = courses.filter((c) => c.vaultId !== self && names(c).some((n) => courseTopicSame(n, topic)));
  // Several: the one with the most progress.
  return hits.sort((a, b) => b.done / Math.max(1, b.lessons) - a.done / Math.max(1, a.lessons))[0] ?? null;
}

export type CoursePathStatus = 'done' | 'started' | 'open' | 'missing';

export function courseStatus(c: CourseSummaryDTO | null): CoursePathStatus {
  if (!c) return 'missing';
  if (c.lessons > 0 && c.done >= c.lessons) return 'done';
  return c.done > 0 ? 'started' : 'open';
}

export interface CoursePathNode {
  title: string;
  why?: string;
  guide?: string;
  course: CourseSummaryDTO | null;
  status: CoursePathStatus;
}

export interface CoursePathNext extends CoursePathNode {
  /** All foundations of the next topic: this course first, then its further needs – each with its course. */
  needs: { title: string; course: CourseSummaryDTO | null; met: boolean; self?: boolean }[];
  /** How many of them are met (done). */
  met: number;
}

/** The path resolved against the reader's courses (this course counts as met when all its lessons are done). */
export function resolveCoursePath(path: CoursePath, self: { vaultId: string; name: string; done: boolean }, courses: CourseSummaryDTO[]) {
  const node = (x: { title: string; why?: string; guide?: string }): CoursePathNode => {
    const course = courseFor(x.title, courses, self.vaultId);
    return { ...x, course, status: courseStatus(course) };
  };
  const prerequisites = (path.prerequisites ?? []).map(node);
  const next: CoursePathNext[] = (path.next ?? []).map((n) => {
    const base = node(n);
    const needs = [
      { title: self.name, course: null, met: self.done, self: true },
      ...(n.needs ?? [])
        .filter((t) => !courseTopicSame(t, self.name) && !(path.topic && courseTopicSame(t, path.topic)))
        .map((t) => {
          const course = courseFor(t, courses, self.vaultId);
          return { title: t, course, met: courseStatus(course) === 'done' };
        }),
    ];
    return { ...base, needs, met: needs.filter((x) => x.met).length };
  });
  return { prerequisites, next };
}
