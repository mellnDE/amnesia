import { z } from 'zod';
import { aiSendMessageSchema, aiToolSwitchesSchema } from './ai.js';
import { AI_GOAL_TURNS_MAX } from './ai-automation.js';

/**
 * 2.22: the AI works on its own – goals of a chat (/goal: it keeps answering until the goal is reached), messages queued
 * while an answer runs (sent when it ends), interrupting an answer with a correction, and scheduled tasks (at times or
 * on events, run without the user).
 */

const id = z.string().min(1).max(64);

/* ---------------- goals (/goal) ---------------- */

/**
 * `active`: the next turn starts after each answer; `paused`: by the user (or a stop, an error, a restart);
 * `done`: reached – since 2.25.1 (D2) only when the check after a round confirms it (`goal_complete` is a claim); `blocked`: it cannot go on without the user (`goal_blocked`);
 * `budget`: the turns are used up.
 */
export const AI_GOAL_STATUSES = ['active', 'paused', 'done', 'blocked', 'budget'] as const;
export type AiGoalStatus = (typeof AI_GOAL_STATUSES)[number];
export const AI_GOAL_MAX = 2000;

export interface AiGoalDTO {
  chatId: string;
  goal: string;
  status: AiGoalStatus;
  /** Answers given for the goal so far (the first one included). */
  turnsUsed: number;
  maxTurns: number;
  /** What the model said when it finished or got stuck. */
  summary: string;
  createdAt: string;
  updatedAt: string;
  /** 2.24: the model's own progress note (`goal_progress`), shown in the goal bar and given to it each round. */
  progress?: AiGoalProgress | null;
  /** 2.24: what the server does for the goal right now (a retry after an error, a round without progress …). */
  notice?: string;
  /** 2.24 (V9): tools allowed beforehand for this goal's rounds (`source:key`, like a scheduled task); end with the goal. */
  allowedTools?: string[];
  /** 2.25.1 (D2): the round plan – one focus per round (`goal_plan`, adjusted by the checker). */
  plan?: AiGoalPlanItem[];
  /** 2.25.1 (D2): the checker's verdict after each round (newest last). Readers of a shared chat get them without reasons. */
  checks?: AiGoalCheck[];
  /** 2.25.1 (D2): the focus of the round running now or coming next. */
  focus?: string;
  /** 2.25.1 (Prüfbericht 8-H3): paused with the check of the last round still due – done first when resumed. */
  checkDue?: boolean;
  /** 2.28 (B1): tokens of the goal's rounds so far (all calls of their answers; the checks are small and not in it). */
  usage?: AiGoalUsage;
}

/** 2.28 (B1): what a goal's rounds used: input over all calls (`cachedIn` of it from the provider's cache), output. */
export interface AiGoalUsage {
  tokensIn: number;
  tokensOut: number;
  cachedIn: number;
  /** Answers counted (rounds incl. retries). */
  answers: number;
}

/** 2.25.1 (D2): one round of a goal's plan. */
export type AiGoalPlanState = 'open' | 'current' | 'done';
export interface AiGoalPlanItem {
  focus: string;
  state: AiGoalPlanState;
  /** The round it ran in (current or done). */
  turn?: number;
}

/**
 * 2.25.1 (D2): the check after a round (like Claude Code's /goal): a separate request asks whether the goal is reached.
 * `source`: `checker` – its verdict; `claim` – no usable verdict, the model's own goal_complete counted; `fallback` – no
 * usable verdict and no claim: not reached.
 */
export interface AiGoalCheck {
  turn: number;
  reached: boolean;
  /** The checker found that the model cannot go on without the user. */
  blocked?: boolean;
  reason: string;
  /** The focus of the checked round and the one the checker set for the next. */
  focus?: string;
  next?: string;
  source: 'checker' | 'claim' | 'fallback';
  at: string;
}
/** Rounds in a plan, characters of a focus, checks kept, characters of a reason. */
export const AI_GOAL_PLAN_LIMITS = { items: 20, focus: 200, checks: 50, reason: 400 } as const;

/** Tools a goal may allow beforehand (2.24, V9): `source:key` of the tool catalog, as for scheduled tasks. */
export const AI_GOAL_ALLOWED_MAX = 200;
const goalAllowedTools = z.array(z.string().trim().min(1).max(500)).max(AI_GOAL_ALLOWED_MAX);

/** 2.24: the progress note of a goal – a short todo list the model keeps with the tool `goal_progress`. */
export interface AiGoalProgress {
  done: string[];
  open: string[];
  next: string;
  /** The round it was written in. */
  turn: number;
}
/** Items per list and characters per item / next step of a progress note. */
export const AI_GOAL_PROGRESS_LIMITS = { items: 30, item: 200, next: 300 } as const;

/** Sets (replaces) the goal of a chat; it starts right away when no answer runs. */
export const aiGoalSetSchema = z.object({
  goal: z.string().trim().min(1).max(AI_GOAL_MAX),
  /** Missing: the user's setting `ai.goalTurns`, capped by the admin. */
  maxTurns: z.number().int().min(1).max(AI_GOAL_TURNS_MAX).optional(),
  /** Options of the answers (model, thinking, tools …), like a question. */
  options: z.lazy(() => aiQueueAddSchema.omit({ content: true, attachments: true })).optional(),
  /** 2.24 (V9): tools that run without asking in this goal's rounds; missing or empty: the approval card asks as usual. */
  allowedTools: goalAllowedTools.optional(),
});
export type AiGoalSet = z.infer<typeof aiGoalSetSchema>;

/** Pause or resume a goal, or give it more turns. */
export const aiGoalPatchSchema = z
  .object({
    status: z.enum(['active', 'paused']),
    maxTurns: z.number().int().min(1).max(AI_GOAL_TURNS_MAX),
    /** 2.24 (V9): replaces the tools allowed beforehand. */
    allowedTools: goalAllowedTools,
  })
  .partial();
export type AiGoalPatch = z.infer<typeof aiGoalPatchSchema>;

/* ---------------- queue and interrupt ---------------- */

/** A question as it waits in the queue (or interrupts): like a message, without the place in the tree. */
export const aiQueueAddSchema = aiSendMessageSchema.omit({ parentId: true, uiInput: true, uiContext: true, image: true });
export type AiQueueAdd = z.infer<typeof aiQueueAddSchema>;
export const AI_QUEUE_MAX = 20;

export interface AiQueuedMessageDTO {
  id: string;
  content: string;
  /** The options the question goes with (model, tools, notes …). */
  extras: Omit<AiQueueAdd, 'content'>;
  position: number;
  createdAt: string;
}

export const aiQueuePatchSchema = z.object({ content: z.string().trim().min(1).max(200_000) });
export const aiQueueOrderSchema = z.object({ ids: z.array(id).max(AI_QUEUE_MAX) });

/** The queue of a chat stopped (after a stop or an error); "Fortsetzen" sends the next one. */
export interface AiChatQueueState {
  items: AiQueuedMessageDTO[];
  /** Held: the last answer did not end normally, the queue waits for the user. */
  held: boolean;
}

/** Marks a message the server sent on its own, or a correction that interrupted an answer. */
export interface AiAutoMark {
  kind: 'goal' | 'queue' | 'schedule';
  /** Goals: the number of this turn and of all. */
  turn?: number;
  max?: number;
  /** Goals (2.25.1, D2): the focus of this round. */
  focus?: string;
  /** Scheduled tasks: which one and which run. */
  scheduleId?: string;
  runId?: string;
}

/* ---------------- scheduled tasks ---------------- */

export const AI_WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const; // ISO: 1 = Monday … 7 = Sunday
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

/** At times: once, daily, on weekdays, or every N minutes; in the user's time zone (`tz`, IANA; '' = the user's). */
export const aiTimeTriggerSchema = z.object({
  kind: z.literal('time'),
  repeat: z.enum(['once', 'daily', 'weekly', 'interval']),
  /** `once`: local date and time "YYYY-MM-DDTHH:mm". */
  at: z.string().regex(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/).optional(),
  /** `daily` / `weekly`: local time. */
  time: hhmm.optional(),
  /** `weekly`: ISO weekdays. */
  days: z.array(z.number().int().min(1).max(7)).min(1).max(7).optional(),
  /** `interval`: minutes between runs (at least 5). */
  everyMinutes: z.number().int().min(5).max(60 * 24 * 31).optional(),
  tz: z.string().max(64).default(''),
});

/** When notes change: in a vault, below a folder and/or with a tag; after `quietMinutes` without further changes. */
export const aiNoteTriggerSchema = z.object({
  kind: z.literal('note'),
  vaultId: id,
  /** Folder path inside the vault ('' = the whole vault). */
  folder: z.string().max(1000).default(''),
  /** Tag without '#' ('' = any). */
  tag: z.string().max(200).default(''),
  events: z.array(z.enum(['created', 'changed', 'deleted'])).min(1).max(3),
  /** Minutes of quiet after the last fitting change; at least 1 (2.24, P1-06: 0 made it a 30-second interval). */
  quietMinutes: z.number().int().min(1).max(24 * 60).default(2),
});

/** When a task (checkbox with a due date) of a vault becomes due: `leadMinutes` before, checked at `time` for dates without one. */
export const aiDueTriggerSchema = z.object({
  kind: z.literal('due'),
  vaultId: id,
  folder: z.string().max(1000).default(''),
  /** Minutes before the due date (0 = on it). */
  leadMinutes: z.number().int().min(0).max(60 * 24 * 14).default(0),
  /** Due dates without a time count from this local time. */
  time: hhmm.default('08:00'),
  tz: z.string().max(64).default(''),
});

export const aiScheduleTriggerSchema = z.discriminatedUnion('kind', [aiTimeTriggerSchema, aiNoteTriggerSchema, aiDueTriggerSchema]);
export type AiScheduleTrigger = z.infer<typeof aiScheduleTriggerSchema>;
export type AiTimeTrigger = z.infer<typeof aiTimeTriggerSchema>;
export type AiNoteTrigger = z.infer<typeof aiNoteTriggerSchema>;
export type AiDueTrigger = z.infer<typeof aiDueTriggerSchema>;

export const AI_SCHEDULE_NAME_MAX = 120;
export const AI_SCHEDULE_PROMPT_MAX = 20_000;

/**
 * 2.24: what a task may reach. `all`: every vault the user may read (as before); `vault`: one vault; `folder`: one
 * folder of a vault with its subfolders; `note`: one note. Outside the scope nothing is visible to a run (tools,
 * knowledge, notes as context) – checked by the server at every call, not only told to the model.
 */
export const aiScheduleScopeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('all') }),
  z.object({ kind: z.literal('vault'), vaultId: id }),
  z.object({ kind: z.literal('folder'), vaultId: id, path: z.string().trim().min(1).max(1000) }),
  z.object({ kind: z.literal('note'), vaultId: id, path: z.string().trim().min(1).max(1000) }),
]);
export type AiScheduleScope = z.infer<typeof aiScheduleScopeSchema>;
export const AI_SCHEDULE_SCOPE_ALL: AiScheduleScope = { kind: 'all' };

/** Built-in tools of a task's runs (2.24): the switches of a question plus the web search (`web`); missing = the user's default. */
export const aiScheduleToolsSchema = aiToolSwitchesSchema.extend({ web: z.boolean().optional() });
export type AiScheduleTools = z.infer<typeof aiScheduleToolsSchema>;
export const AI_SCHEDULE_SKILLS_MAX = 5;

/** The fields of a task without defaults (the patch must not fill them in, see DEVELOPMENT.md "schema.partial() mit .default()"). */
const scheduleFields = {
  name: z.string().trim().min(1).max(AI_SCHEDULE_NAME_MAX),
  prompt: z.string().trim().min(1).max(AI_SCHEDULE_PROMPT_MAX),
  trigger: aiScheduleTriggerSchema,
  /** Model ('' / null = the user's default) or a preset (its model, prompt and options). */
  modelId: id.nullable(),
  presetId: id.nullable(),
  /** AI folder of the chats (null = none). */
  folderId: id.nullable(),
  /** Tools (`source:grantKey`, as `AiToolGrantDTO`) that may run without asking; any other call asking first is turned down. */
  allowedTools: z.array(z.string().min(1).max(300)).max(200),
  /** `new`: a new chat each run; `same`: always the same chat (made by the first run). */
  target: z.enum(['new', 'same']),
  /** Turns of a run: 1 = one answer; more: it goes on like a goal until it answers without using a tool. */
  maxTurns: z.number().int().min(1).max(AI_GOAL_TURNS_MAX),
  enabled: z.boolean(),
  /** 2.24: the scope of its runs (see `aiScheduleScopeSchema`). */
  scope: aiScheduleScopeSchema,
  /** 2.24: built-in tools on or off for its runs (missing keys = the user's default). */
  tools: aiScheduleToolsSchema,
  /** 2.24: MCP servers of its runs (ids); null = those on by default, like a question that chooses none. */
  mcp: z.array(id).max(50).nullable(),
  /** 2.24: skills going with every run, as if called with /name (ids). */
  skills: z.array(id).max(AI_SCHEDULE_SKILLS_MAX),
  /** 2.32 (E): a notification when a run is done (failed runs and runs that need the user always notify). */
  notify: z.boolean(),
};

export const aiScheduleInputSchema = z.object({
  ...scheduleFields,
  modelId: scheduleFields.modelId.default(null),
  presetId: scheduleFields.presetId.default(null),
  folderId: scheduleFields.folderId.default(null),
  allowedTools: scheduleFields.allowedTools.default([]),
  target: scheduleFields.target.default('new'),
  maxTurns: scheduleFields.maxTurns.default(1),
  enabled: scheduleFields.enabled.default(true),
  scope: scheduleFields.scope.default(AI_SCHEDULE_SCOPE_ALL),
  tools: scheduleFields.tools.default({}),
  mcp: scheduleFields.mcp.default(null),
  skills: scheduleFields.skills.default([]),
  notify: scheduleFields.notify.default(false),
});
export type AiScheduleInput = z.infer<typeof aiScheduleInputSchema>;
/** What a client sends to create one (defaults may be left out, also inside the trigger). */
export type AiScheduleCreateInput = z.input<typeof aiScheduleInputSchema>;
export const aiSchedulePatchSchema = z.object(scheduleFields).partial();
export type AiSchedulePatch = z.infer<typeof aiSchedulePatchSchema>;

/** Tools allowed afterwards (from the run history: "Erlauben" at a turned-down call); added to `allowedTools`. */
export const aiScheduleAllowSchema = z.object({
  keys: z.array(z.string().min(1).max(300)).min(1).max(50),
  /** The run it was turned down in: marked as seen. */
  runId: id.optional(),
});
export type AiScheduleAllow = z.infer<typeof aiScheduleAllowSchema>;

/**
 * What the approval card of `schedule_task` shows (the AI wants to set up a task): name, trigger, prompt and the tools
 * it would like to use without asking. They are NOT allowed by the card's OK (it allows the call only); the user
 * allows them on the page of the task.
 */
export interface AiScheduleCard {
  name: string;
  trigger: AiScheduleTrigger;
  prompt: string;
  target: 'new' | 'same';
  maxTurns: number;
  /** `source:grantKey` the AI asked for. */
  wantedTools: string[];
  /** 2.24: the scope the AI chose (missing = all vaults), with names for the card. */
  scope?: AiScheduleScope;
  scopeVault?: string;
}

export const AI_SCHEDULE_RUN_STATUSES = ['running', 'done', 'attention', 'error', 'skipped'] as const;
export type AiScheduleRunStatus = (typeof AI_SCHEDULE_RUN_STATUSES)[number];

export interface AiScheduleDTO extends AiScheduleInput {
  id: string;
  createdBy: 'user' | 'ai';
  chatId: string | null;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastStatus: AiScheduleRunStatus | null;
  /** Runs that need the user (a tool was turned down) and were not looked at. */
  attention: number;
  /** 2.25 (E7): paused by an admin – the owner cannot switch it on again; null otherwise. */
  adminPaused?: { at: string } | null;
  createdAt: string;
  updatedAt: string;
}

/** A tool call a run turned down because it was not allowed beforehand. */
export interface AiDeniedTool {
  /** `source:grantKey`, ready for `allowedTools`. */
  key: string;
  sourceName: string;
  tool: string;
  args?: string;
}

export interface AiScheduleRunDTO {
  id: string;
  scheduleId: string;
  chatId: string | null;
  messageId: string | null;
  /** What started it: `time`, `manual`, `note` (path, event), `due` (task text, date). */
  trigger: {
    kind: 'time' | 'manual' | 'note' | 'due';
    path?: string;
    event?: string;
    task?: string;
    due?: string;
    /** Several notes or tasks in one run (collected while waiting for quiet): "neu: Inbox/a.md", "2026-11-05: Steuer". */
    items?: string[];
  };
  status: AiScheduleRunStatus;
  needsAttention: boolean;
  denied: AiDeniedTool[];
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}
