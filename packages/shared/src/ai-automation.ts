import { z } from 'zod';

/** 2.22: limits of goals and scheduled tasks (no imports from ai.ts: it uses these). */
export const AI_GOAL_TURNS_MAX = 100;

/* ---------------- settings ---------------- */

/** Admin (Administration → KI): goals and scheduled tasks. Off: hidden for users. */
export const aiAutomationSettingsSchema = z.object({
  goals: z.boolean(),
  /** Highest number of turns of a goal (the user's setting is capped by it). */
  maxGoalTurns: z.number().int().min(1).max(AI_GOAL_TURNS_MAX),
  schedules: z.boolean(),
  maxSchedulesPerUser: z.number().int().min(1).max(500),
  /** Runs of scheduled tasks per user and hour (more are skipped). */
  maxRunsPerHour: z.number().int().min(1).max(1000),
});
export type AiAutomationSettings = z.infer<typeof aiAutomationSettingsSchema>;
export const AI_AUTOMATION_DEFAULTS: AiAutomationSettings = { goals: true, maxGoalTurns: 30, schedules: true, maxSchedulesPerUser: 25, maxRunsPerHour: 20 };

/** What clients learn (part of the AI config). */
export interface AiAutomationInfo {
  goals: boolean;
  maxGoalTurns: number;
  schedules: boolean;
}
