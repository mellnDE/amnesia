import { uiHash } from './ai-ui-learn.js';
import { z } from 'zod';

/**
 * Course view (2.26, T5): a vault shown like a course – folders are chapters, notes are lessons, quizzes are the
 * notes' ```vault-ui blocks. Each reader keeps their own progress on the server (done lessons, the state of the
 * lessons' quizzes and cards); the notes stay as the authors wrote them.
 */

export const COURSE_LIMITS = {
  /** Bytes of one lesson's state (all its blocks). */
  stateBytes: 64 * 1024,
  /** Lessons with progress per reader and vault. */
  lessons: 5000,
  /** `course_create`: chapters, lessons in all, characters of one lesson and of all. */
  chapters: 40,
  lessonsCreated: 200,
  lessonChars: 60_000,
  totalChars: 1_500_000,
} as const;

/** The progress of one lesson: done (when), and the state of its blocks by their number in the lesson ("0", "1" …). */
export interface CourseProgressItem {
  path: string;
  doneAt: string | null;
  state: Record<string, Record<string, unknown>>;
  updatedAt: string;
}

export const courseProgressPutSchema = z
  .object({
    path: z.string().min(1).max(1024),
    /** true: done now; false: not done (again); missing: unchanged. */
    done: z.boolean().optional(),
    /** The state of one block, or null to forget it. `block`: its number (2.26) or `h` + a hash of its content (2.27: stays when blocks above change). */
    block: z.string().regex(/^(?:\d{1,3}|h[0-9a-z]{1,13})$/).optional(),
    state: z.record(z.string().max(100), z.unknown()).nullable().optional(),
  })
  .strict()
  .refine((v) => v.state === undefined || v.block !== undefined, { message: 'block fehlt' });
export type CourseProgressPut = z.infer<typeof courseProgressPutSchema>;

/** "01 Einführung", "1. Teil", "03-Routing", "2_Basics" → the name without its number (the number only sorts). */
export function courseName(name: string): string {
  const base = name.replace(/\.md$/i, '');
  const cut = base.replace(/^\s*\d{1,3}(?:\s*[.)_-]\s*|\s+)/, '').trim();
  return cut || base;
}

/**
 * The key a reader's state of a view block is kept under (2.27): `h` + a hash of the block without its `state` – it
 * stays when blocks above are added or removed (the number did not); a changed quiz starts fresh.
 */
export function courseBlockKey(kind: 'ui' | 'app', source: string): string {
  let body = source.trim();
  if (kind === 'ui') {
    try {
      const spec = JSON.parse(body) as unknown;
      if (spec && typeof spec === 'object' && !Array.isArray(spec)) {
        const { state: _state, ...rest } = spec as Record<string, unknown>;
        body = JSON.stringify(rest);
      }
    } catch {
      /* not JSON: the text itself */
    }
  }
  return `h${uiHash(`${kind}\n${body}`).toString(36)}`;
}

/**
 * Whether a block's state counts as a passed exercise (2.27, lesson done by itself): a checked quiz with at least its
 * `pass` share (default 60 %), or a mini app that keeps `{score, total}` (under `app`) with that share.
 */
export function courseBlockPassed(state: Record<string, unknown> | null | undefined): boolean {
  if (!state) return false;
  const app = state.app && typeof state.app === 'object' && !Array.isArray(state.app) ? (state.app as Record<string, unknown>) : null;
  // A view block keeps its components' states by variable: any checked quiz in it.
  const quizzes = app ? [app] : Object.values(state).filter((v): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v) && (v as Record<string, unknown>).checked === true);
  return quizzes.some((q) => {
    const score = Number(q.score);
    const total = Number(q.total);
    const pass = typeof q.pass === 'number' && q.pass >= 0 && q.pass <= 1 ? q.pass : 0.6;
    return Number.isFinite(score) && Number.isFinite(total) && total > 0 && score / total >= pass - 1e-9;
  });
}
