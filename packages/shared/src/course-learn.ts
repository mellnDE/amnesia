import { z } from 'zod';
import type { UiQuizQuestion } from './ai-ui-learn.js';

/**
 * 2.29 (L-1 to L-4): learning across courses – practice with spaced repetition, XP, a daily streak, badges, the AI
 * tutor and code exercises. Ideas after boot.dev; only the ideas, no design or names.
 */

export const LEARN = {
  /** Days until an item is due again by its box (Leitner): wrong → box 0 (due now), right → one box up. */
  reviewDays: [0, 1, 3, 7, 16, 35, 90],
  /** Items in one practice round. */
  batch: 20,
  /** XP per event, each counted once (a lesson once, a quiz once, a practice item once a day). */
  xp: { lesson: 10, quiz: 20, perfect: 10, app: 15, exercise: 25, review: 2, course: 50 },
  /** A streak may miss one day per this many days (the "joker"). */
  jokerEvery: 7,
} as const;

export type LearnItemKind = 'quiz' | 'card';

/** One item to practise: a quiz question or a flash card of a lesson, with what the page needs to show it. */
export interface PracticeItemDTO {
  vaultId: string;
  course: string;
  path: string;
  lesson: string;
  block: string;
  item: string;
  kind: LearnItemKind;
  box: number;
  question?: UiQuizQuestion;
  card?: { front: string; back: string };
}

const BLOCK = z.string().regex(/^(?:\d{1,3}|h[0-9a-z]{1,13})$/);
const PATH = z.string().min(1).max(1000);

export const practiceAnswerSchema = z.object({
  vaultId: z.string().min(1).max(100),
  path: PATH,
  block: BLOCK,
  item: z.string().min(1).max(80),
  picked: z.array(z.number().int().min(-1).max(49)).max(50).optional(),
  typed: z.array(z.string().max(500)).max(20).optional(),
  /** A flash card: known or not. */
  known: z.boolean().optional(),
});
export type PracticeAnswerInput = z.infer<typeof practiceAnswerSchema>;

export interface PracticeAnswerDTO {
  right: boolean;
  points: number;
  box: number;
  dueAt: string;
  xp: number;
}

export type LearnBadgeId = 'first-lesson' | 'first-quiz' | 'quiz-perfect' | 'first-exercise' | 'first-course' | 'streak-3' | 'streak-7' | 'streak-30' | 'xp-100' | 'xp-1000' | 'review-50';
export const LEARN_BADGES: LearnBadgeId[] = ['first-lesson', 'first-quiz', 'quiz-perfect', 'first-exercise', 'first-course', 'streak-3', 'streak-7', 'streak-30', 'xp-100', 'xp-1000', 'review-50'];
/** German names of the badges (keys of `t()`; the notification of a new badge carries them, 2.32 E). */
export const LEARN_BADGE_NAMES: Record<LearnBadgeId, string> = {
  'first-lesson': 'Erste Lektion',
  'first-quiz': 'Quiz bestanden',
  'quiz-perfect': 'Fehlerfrei',
  'first-exercise': 'Erster Code',
  'first-course': 'Kurs geschafft',
  'streak-3': 'Drei Tage',
  'streak-7': 'Eine Woche',
  'streak-30': 'Ein Monat',
  'xp-100': '100 XP',
  'xp-1000': '1000 XP',
  'review-50': 'Drangeblieben',
};

export interface LearnStreak {
  /** Days in a row with something learnt (today counts once something is done; until then yesterday's run holds). */
  days: number;
  /** Something learnt today. */
  today: boolean;
  /** The joker is free (no day bridged in the last `jokerEvery` days). */
  joker: boolean;
  best: number;
}

export interface LearnStatsDTO {
  xp: number;
  /** XP today. */
  today: number;
  level: number;
  /** XP where this level starts and the next one. */
  levelFrom: number;
  levelTo: number;
  streak: LearnStreak;
  badges: { id: LearnBadgeId; earned: boolean; at: string | null }[];
  /** Practice items due now. */
  due: number;
  /** Items in practice at all. */
  items: number;
  /** One course (`?vault=`): its XP and the share of its checked quizzes. */
  course?: { xp: number; quizzes: number; quizShare: number | null };
  /** 2.31 (D): each readable course the reader has learned in – its XP, checked quizzes and their share, what is due. */
  courses?: LearnCourseStats[];
}

/** 2.31 (D): one course in the reader's progress (tiles on "Kurse", the table on "Üben"). */
export interface LearnCourseStats {
  vaultId: string;
  xp: number;
  /** Checked quizzes and how much of them was right (0–1; null without any). */
  quizzes: number;
  quizShare: number | null;
  /** Practice items due now. */
  due: number;
}

/** Level n starts at 50·n·(n−1) XP: 0, 100, 300, 600, 1000 … */
export function learnLevel(xp: number): { level: number; from: number; to: number } {
  let n = 1;
  while (50 * (n + 1) * n <= xp) n++;
  return { level: n, from: 50 * n * (n - 1), to: 50 * (n + 1) * n };
}

/** A day "YYYY-MM-DD" moved by `n` days. */
export function learnAddDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

/**
 * The streak from the days with something learnt. One missing day is bridged by the joker when the day before it was
 * active and no other day was bridged in the last `jokerEvery` days.
 */
export function learnStreak(active: Iterable<string>, today: string): LearnStreak {
  const set = new Set(active);
  const run = (end: string) => {
    let d = end;
    let n = 0;
    let lastJoker = -Infinity;
    // The most recent bridged day (days back from `end`).
    let recent = Infinity;
    for (let i = 0; i < 4000; i++) {
      if (set.has(d)) n++;
      else if (i - lastJoker > LEARN.jokerEvery && set.has(learnAddDays(d, -1))) {
        lastJoker = i;
        recent = Math.min(recent, i);
      } else break;
      d = learnAddDays(d, -1);
    }
    return { n, recent };
  };
  const now = run(set.has(today) ? today : learnAddDays(today, -1));
  let best = now.n;
  for (const d of set) if (!set.has(learnAddDays(d, 1))) best = Math.max(best, run(d).n);
  return { days: now.n, today: set.has(today), joker: now.recent >= LEARN.jokerEvery, best };
}

/* ---------------- tutor and exercises ---------------- */

export const tutorSchema = z.object({
  path: PATH,
  /** 1: a question back or a nudge, 2: a closer hint, 3: the solution explained (after two hints). */
  level: z.number().int().min(1).max(3),
  /** The quiz question or task the reader is stuck on (else: the lesson). */
  question: z.string().max(4000).optional(),
  /** The reader's own answer or code so far. */
  answer: z.string().max(20_000).optional(),
  /** What the reader asks in their own words. */
  ask: z.string().max(2000).optional(),
  /** The hints given so far (so the next one goes further). */
  hints: z.array(z.string().max(6000)).max(3).optional(),
});
export type TutorInput = z.infer<typeof tutorSchema>;

export const EXERCISE_LANGS = ['python', 'javascript', 'bash'] as const;
export type ExerciseLang = (typeof EXERCISE_LANGS)[number];

export const exerciseRunSchema = z.object({
  lang: z.enum(EXERCISE_LANGS),
  code: z.string().max(20_000),
});
export const exerciseCheckSchema = z.object({
  path: PATH,
  block: BLOCK,
  var: z.string().min(1).max(60),
  code: z.string().max(20_000),
});

export interface ExerciseRunDTO {
  ok: boolean;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  ms: number;
}
