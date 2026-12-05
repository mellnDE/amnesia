import { modelUnavailable } from './model-store.js';
import {
  NOTIFY_TEXTS,
  AI_GOAL_PLAN_LIMITS,
  AI_QUEUE_MAX,
  can,
  chatErrorReason,
  type AiAutoMark,
  type AiChatDTO,
  type AiChatQueueState,
  type AiGoalCheck,
  type AiGoalDTO,
  type AiGoalUsage,
  type AiGoalPatch,
  type AiGoalPlanItem,
  type AiGoalProgress,
  type AiGoalSet,
  type AiGoalStatus,
  type AiMessageDTO,
  type AiMessageExtra,
  type AiNoteContext,
  type AiQueueAdd,
  type AiQueuedMessageDTO,
  type AiStreamEvent,
  type UserDTO,
} from '@vault/shared';
import { now, type Database } from '../../db.js';
import { HttpError, badRequest, forbidden, notFound } from '../../errors.js';
import { newId, type UserService } from '../users.js';
import type { AiService, AnswerFinished, ToolResultNote } from './ai-service.js';
import type { Notifications } from '../notifications.js';
import { parseJson } from './ai-util.js';
import {
  carryBlock,
  GOAL_CARRY_CALLS,
  GOAL_CHECK_FAIL_MAX,
  GOAL_CHECK_SYSTEM,
  GOAL_IDLE_MAX,
  GOAL_VERDICT_SCHEMA,
  goalBlockText,
  goalCheckFailText,
  goalCheckPrompt,
  goalContinueText,
  openByNote,
  parseVerdict,
  planAfterCheck,
  planOf,
  progressOf,
  replacePlan,
  roundStatus,
  sameProgress,
  startRound,
  type CarryCall,
  type GoalVerdict,
} from './goal-harness.js';
import type { ToolEntry, ToolSource } from './tools.js';

/**
 * 2.22: the AI goes on by itself in a chat. Three parts, all driven by the end of an answer (`AiService.finishedListeners`):
 * - the queue: questions written while an answer runs are sent one after the other when it ends normally; a stop or
 *   an error holds the queue until the user goes on ("Fortsetzen") or an answer of his ends normally;
 * - interrupting: the running answer is stopped and the correction sent as an answer to its partial text;
 * - goals (/goal): after each answer the next turn starts, until the model calls `goal_complete` / `goal_blocked`,
 *   the turns are used up, or the user stops (paused). Queued questions go before the next turn. Since 2.24 like an
 *   agent harness (goal-harness.ts): the model keeps a progress note (`goal_progress`), the next round gets it with the
 *   last round's tool calls and results; a round without any tool call is checked (done / blocked / go on), two rounds
 *   in a row without progress pause the goal, and a round that failed on the connection is tried again.
 * Everything runs on the server: answers sent here are streamed into the void (the client polls the chat).
 */

/** Options of a queued question, a correction or a goal's turns (everything of a question but its text). */
export type RunExtras = Omit<AiQueueAdd, 'content'>;

/** Note contexts of a question, read with the user's rights at the time it is sent (set by app.ts). */
export type ContextResolver = (user: UserDTO, chatId: string, extras: Partial<RunExtras>, sessionId: string | null) => Promise<{ context?: AiNoteContext; contexts?: AiNoteContext[] }>;

export interface ChatRunnerDeps {
  db: Database;
  /** 2.32 (E): notifications when a goal is reached, blocked or paused by the server (not by the user). */
  notify?: Notifications;
  ai: AiService;
  users: UserService;
  /** Waits before trying again when the limits refused a turn (429); then the queue holds / the goal pauses. */
  retryMs?: number[];
  /** How long an interrupted answer may take to end before the correction is sent anyway. */
  interruptWaitMs?: number;
}

/** A check's verdict; a failed one (`fallback`) keeps the error for the hint in the chat list (D2V-09). */
type CheckResult = GoalVerdict & { source: AiGoalCheck['source']; failed?: string; error?: unknown };

const GOAL_TOOLS = ['goal_complete', 'goal_blocked', 'goal_progress', 'goal_plan'] as const;
/** A call of one of the goal tools (also under the name the Claude CLI's bridge gives it). */
const isGoalTool = (name: string) => GOAL_TOOLS.some((n) => name === n || name.endsWith(`__${n}`));

/** Owner of a chat held by the runner (`AiService.reserveChat`). */
const RUNNER = 'runner';

/** What came of the check of a round (2.26: shared by goals and the goals of scheduled runs). */
export interface GoalJudgement {
  outcome: 'reached' | 'blocked' | 'paused' | 'continue' | 'stale';
  reason: string;
}

/** A question of the user while an answer runs in the chat or the server holds it (2.22, S-87). */
export const chatBusyError = () => new HttpError(409, 'chat_busy', 'Im Chat läuft schon eine Antwort – einreihen oder unterbrechen');

/**
 * Why the server may not answer for the user on its own now (2.22, S-86): the routes check this for every request, a
 * turn the server starts by itself (goal, queue, scheduled run) checks it again – the admin may have switched Ask AI
 * off, the user may be disabled or have lost "ai.use" since. Null: allowed.
 */
export function autoRunDenied(ai: Pick<AiService, 'settings'>, user: UserDTO | null): string | null {
  if (!ai.settings().enabled) return 'Ask AI ist deaktiviert';
  if (!user || user.disabled) return 'Das Benutzerkonto ist deaktiviert';
  if (!can(user, 'ai.use')) return 'Keine Berechtigung für Ask AI';
  return null;
}

interface GoalRow {
  chat_id: string;
  user_id: string;
  goal: string;
  status: AiGoalStatus;
  turns_used: number;
  max_turns: number;
  summary: string;
  created_at: string;
  updated_at: string;
}

/** What a goal carries from round to round (2.24, `ai_chat_goal_state`). */
interface StateRow {
  chat_id: string;
  progress_json: string;
  carry_json: string;
  carry_turn: number;
  last_status: string;
  idle_turns: number;
  retries: number;
  notice: string;
  allowed_json: string;
  updated_at: string;
}
type StatePatch = Partial<Omit<StateRow, 'chat_id' | 'updated_at'>>;
const STATE_COLUMNS = ['progress_json', 'carry_json', 'carry_turn', 'last_status', 'idle_turns', 'retries', 'notice', 'allowed_json'] as const;

const progressFrom = (st: StateRow | undefined): AiGoalProgress | null => (st?.progress_json ? parseJson<AiGoalProgress | null>(st.progress_json, null) : null);

/** The round plan and the checks of a goal (2.25.1, D2, `ai_chat_goal_plan`). */
interface PlanRow {
  chat_id: string;
  plan_json: string;
  checks_json: string;
  /** The model's goal_complete of the answer `claim_answer` (only a claim: the check decides). */
  claim: string;
  claim_answer: string;
  /** A round ended normally and its check is still due (also after a restart). */
  pending_answer: string;
  pending_noted: number;
  updated_at: string;
}
type PlanPatch = Partial<Omit<PlanRow, 'chat_id' | 'updated_at'>>;
const PLAN_COLUMNS = ['plan_json', 'checks_json', 'claim', 'claim_answer', 'pending_answer', 'pending_noted'] as const;
const planItems = (p: PlanRow | undefined): AiGoalPlanItem[] => parseJson<AiGoalPlanItem[]>(p?.plan_json, []);
const checksOf = (p: PlanRow | undefined): AiGoalCheck[] => parseJson<AiGoalCheck[]>(p?.checks_json, []);
/** The focus of the round running now or coming next. */
const focusNow = (plan: AiGoalPlanItem[]) => (plan.find((x) => x.state === 'current') ?? plan.find((x) => x.state === 'open'))?.focus ?? '';

interface QueueRow {
  id: string;
  chat_id: string;
  user_id: string;
  content: string;
  extras_json: string;
  position: number;
  created_at: string;
}

const goalDto = (r: GoalRow, st?: StateRow, pl?: PlanRow, usage?: AiGoalUsage | null): AiGoalDTO => ({
  chatId: r.chat_id,
  goal: r.goal,
  status: r.status,
  turnsUsed: r.turns_used,
  maxTurns: r.max_turns,
  summary: r.summary,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  progress: progressFrom(st),
  ...(st?.notice && r.status === 'active' ? { notice: st.notice } : {}),
  allowedTools: parseJson<string[]>(st?.allowed_json, []),
  plan: planItems(pl),
  checks: checksOf(pl),
  ...(r.status !== 'done' ? { focus: focusNow(planItems(pl)) } : {}),
  ...(r.status === 'paused' && pl?.pending_answer ? { checkDue: true } : {}),
  ...(usage ? { usage } : {}),
});

const queueDto = (r: QueueRow): AiQueuedMessageDTO => ({ id: r.id, content: r.content, extras: parseJson<RunExtras>(r.extras_json, { attachments: [] }), position: r.position, createdAt: r.created_at });

export class ChatRunner {
  /** Reads note contexts of questions sent here (none without: the question goes without them). */
  resolve: ContextResolver | null = null;
  /** Answers stopped by an interrupt: their end neither holds the queue nor pauses the goal. */
  private interrupting = new Set<string>();
  /** Queued questions being sent right now (not editable then: the edit would be lost). */
  private sending = new Set<string>();
  private waits = new Set<{ timer: NodeJS.Timeout; resolve: () => void }>();
  /** Tool calls of running answers of goal rounds (2.24, V4), by answer id; stored when the answer ends. */
  private carry = new Map<string, CarryCall[]>();
  /** Answers whose `goal_progress` changed the note (2.24: that counts as progress of the round). */
  private progressed = new Set<string>();
  /** Chats whose round is being checked right now (2.25.1, D2): never two checks at once; pausing aborts it. */
  private checking = new Map<string, AbortController>();
  /**
   * Goals a scheduled run drives itself (2.26, T3): chat → owner (`schedule:<id>`). The runner keeps their state (plan,
   * progress note, carried calls, checks) and offers the goal tools, but starts no round of its own – the scheduler
   * sends the rounds (unattended, its own rights checks and records) and asks `judgeDriven` after each one.
   */
  private driven = new Map<string, string>();
  /** Answers of driven goals whose round was kept (`keepRound`), and who waits for that. */
  private kept = new Map<string, (() => void)[]>();
  private keptDone = new Set<string>();
  private closed = false;
  private readonly retryMs: number[];
  private readonly interruptWaitMs: number;

  constructor(private d: ChatRunnerDeps) {
    this.retryMs = d.retryMs ?? [5_000, 20_000, 60_000];
    this.interruptWaitMs = d.interruptWaitMs ?? 15_000;
    // After a restart nothing would start the next turn or question: goals pause, queues with questions hold.
    // 2.25.1 (D2): a round whose check was still due keeps it – resuming runs the check before the next round.
    d.db.run(
      `UPDATE ai_chat_goals SET status = 'paused', summary = CASE WHEN EXISTS (SELECT 1 FROM ai_chat_goal_plan p WHERE p.chat_id = ai_chat_goals.chat_id AND p.pending_answer != '')
        THEN ? ELSE ? END, updated_at = ? WHERE status = 'active'`,
      'Unterbrochen durch einen Neustart des Servers. Die Prüfung der letzten Runde wird beim Fortsetzen nachgeholt.',
      'Unterbrochen durch einen Neustart des Servers.',
      now(),
    );
    d.db.run('INSERT OR IGNORE INTO ai_chat_queue_held (chat_id, held_at) SELECT DISTINCT chat_id, ? FROM ai_chat_queue', now());
    d.ai.finishedListeners.push((e) => this.finished(e));
    d.db.run("UPDATE ai_chat_goal_state SET notice = '', retries = 0");
    d.ai.contextHooks.push((user, chatId) => this.goalBlock(user.id, chatId));
    d.ai.materialHooks.push((user, chatId, answerId) => this.goalMaterial(user.id, chatId, answerId));
    d.ai.toolResultHooks.push((e) => this.noteCall(e));
    d.ai.preApproved.push((e) => this.goalAllows(e.userId, e.chatId, e.answerId, e.keys));
    d.ai.toolSources.push(this.toolSource());
    // A chat a scheduled run held is free again: what waited here (queue, goal) goes on.
    d.ai.releaseListeners.push((chatId, owner) => {
      if (owner === RUNNER || this.closed) return;
      const userId = d.db.get<{ user_id: string }>('SELECT user_id FROM ai_chats WHERE id = ?', chatId)?.user_id;
      const user = userId ? d.users.get(userId) : null;
      if (user) setImmediate(() => void this.next(user, chatId).catch((e) => d.ai.log('chat runner: could not go on', e)));
    });
  }

  /**
   * Chats the runner is about to send in (reading notes, waiting for the limits) are held in the AI service: nothing
   * else starts there (scheduled runs, questions of the user). False: another one (a scheduled run) holds it.
   */
  private claim(chatId: string): boolean {
    return this.d.ai.reserveChat(chatId, RUNNER);
  }

  private free(chatId: string) {
    this.d.ai.releaseChat(chatId, RUNNER);
  }

  close() {
    this.closed = true;
    // A running check is cut off; its round stays due (`pending_answer`) and is checked after the restart on resuming.
    for (const c of this.checking.values()) c.abort();
    for (const w of this.waits) {
      clearTimeout(w.timer);
      w.resolve();
    }
    this.waits.clear();
  }

  private get goalsOn(): boolean {
    return this.d.ai.settings().automation.goals;
  }

  /** The chat of the user (404 otherwise, like the other chat routes). */
  private own(userId: string, chatId: string) {
    if (!this.d.db.get('SELECT 1 FROM ai_chats WHERE id = ? AND user_id = ?', chatId, userId)) throw notFound('Chat nicht gefunden');
  }

  /** Goal and queue of a chat for `GET /ai/chats/:id` (the client polls it while answers run). */
  decorate(userId: string, chat: AiChatDTO): AiChatDTO {
    return { ...chat, goal: this.goalsOn ? this.goal(userId, chat.id) : null, queue: this.queue(userId, chat.id) };
  }

  /* ---------------- queue ---------------- */

  private items(chatId: string): QueueRow[] {
    return this.d.db.all<QueueRow>('SELECT * FROM ai_chat_queue WHERE chat_id = ? ORDER BY position, created_at', chatId);
  }

  private held(chatId: string): boolean {
    return !!this.d.db.get('SELECT 1 FROM ai_chat_queue_held WHERE chat_id = ?', chatId);
  }

  private hold(chatId: string, on: boolean) {
    if (on) this.d.db.run('INSERT OR IGNORE INTO ai_chat_queue_held (chat_id, held_at) VALUES (?, ?)', chatId, now());
    else this.d.db.run('DELETE FROM ai_chat_queue_held WHERE chat_id = ?', chatId);
    // Live channel (D1): a queue that holds or goes on shows so in other tabs.
    this.d.ai.events?.queue(chatId);
  }

  queue(userId: string, chatId: string): AiChatQueueState {
    this.own(userId, chatId);
    const items = this.items(chatId).map(queueDto);
    return { items, held: items.length > 0 && this.held(chatId) };
  }

  /** An answer runs in the chat, or the runner (or a scheduled run) is about to start one there. */
  private active(chatId: string): boolean {
    return this.d.ai.chatBusy(chatId);
  }

  /**
   * Queues a question; when nothing runs in the chat and nothing waits, it is sent at once instead (`sent`).
   * A held queue keeps waiting for "Fortsetzen".
   */
  async add(user: UserDTO, chatId: string, input: AiQueueAdd, sessionId: string | null = null): Promise<{ queued: AiQueuedMessageDTO | null; sent: { userMessage: AiMessageDTO | null; answer: AiMessageDTO } | null; queue: AiChatQueueState }> {
    this.own(user.id, chatId);
    const { content, ...extras } = input;
    const waiting = this.items(chatId);
    if (!this.active(chatId) && !waiting.length) {
      this.hold(chatId, false);
      this.claim(chatId);
      try {
        // Not queued at all: an ordinary question of the user (no mark).
        const sent = await this.start(user, chatId, content, extras, {}, sessionId);
        return { queued: null, sent: { userMessage: sent.userMessage, answer: sent.answer }, queue: this.queue(user.id, chatId) };
      } finally {
        this.free(chatId);
      }
    }
    if (waiting.length >= AI_QUEUE_MAX) throw badRequest(`Höchstens ${AI_QUEUE_MAX} Nachrichten in der Warteschlange`);
    // Attachments are the user's (checked again when sent); while queued the clean-up keeps them (F1-11).
    for (const id of (extras as { attachments?: string[] }).attachments ?? []) if (!this.d.db.get('SELECT 1 FROM ai_files WHERE id = ? AND user_id = ?', id, user.id)) throw notFound('Anhang nicht gefunden');
    const row: QueueRow = { id: newId(), chat_id: chatId, user_id: user.id, content, extras_json: JSON.stringify(extras), position: (waiting.at(-1)?.position ?? -1) + 1, created_at: now() };
    this.d.db.run('INSERT INTO ai_chat_queue (id, chat_id, user_id, content, extras_json, position, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', row.id, chatId, user.id, content, row.extras_json, row.position, row.created_at);
    // Nothing runs and the queue is not held (an answer just ended, its turn is next): go on now.
    if (!this.held(chatId)) setImmediate(() => void this.next(user, chatId));
    return { queued: queueDto(row), sent: null, queue: this.queue(user.id, chatId) };
  }

  private item(userId: string, chatId: string, itemId: string): QueueRow {
    this.own(userId, chatId);
    const r = this.d.db.get<QueueRow>('SELECT * FROM ai_chat_queue WHERE id = ? AND chat_id = ? AND user_id = ?', itemId, chatId, userId);
    if (!r) throw notFound('Nachricht nicht in der Warteschlange');
    return r;
  }

  patchItem(userId: string, chatId: string, itemId: string, content: string): AiChatQueueState {
    this.item(userId, chatId, itemId);
    // Being sent right now: the edit would not reach the question (it goes as it was).
    if (this.sending.has(itemId)) throw new HttpError(409, 'conflict', 'Die Nachricht wird gerade gesendet');
    this.d.db.run('UPDATE ai_chat_queue SET content = ? WHERE id = ?', content, itemId);
    return this.queue(userId, chatId);
  }

  removeItem(userId: string, chatId: string, itemId: string): AiChatQueueState {
    this.item(userId, chatId, itemId);
    this.d.db.run('DELETE FROM ai_chat_queue WHERE id = ?', itemId);
    if (!this.items(chatId).length) this.hold(chatId, false);
    return this.queue(userId, chatId);
  }

  /** New order: the given ids first, in order; others (added meanwhile) keep theirs behind them. */
  order(userId: string, chatId: string, ids: string[]): AiChatQueueState {
    this.own(userId, chatId);
    const rows = this.items(chatId);
    const known = new Set(rows.map((r) => r.id));
    const first = [...new Set(ids)].filter((id) => known.has(id));
    const rest = rows.map((r) => r.id).filter((id) => !first.includes(id));
    this.d.db.transaction(() => [...first, ...rest].forEach((id, i) => this.d.db.run('UPDATE ai_chat_queue SET position = ? WHERE id = ?', i, id)));
    return this.queue(userId, chatId);
  }

  /** "Fortsetzen": the hold ends, the next question goes when nothing runs. */
  async resume(user: UserDTO, chatId: string): Promise<AiChatQueueState> {
    this.own(user.id, chatId);
    this.hold(chatId, false);
    await this.next(user, chatId);
    return this.queue(user.id, chatId);
  }

  /* ---------------- goals ---------------- */

  private goalRow(chatId: string): GoalRow | undefined {
    return this.d.db.get<GoalRow>('SELECT * FROM ai_chat_goals WHERE chat_id = ?', chatId);
  }

  goal(userId: string, chatId: string): AiGoalDTO | null {
    const r = this.goalRow(chatId);
    return r && r.user_id === userId ? goalDto(r, this.state(chatId), this.planRow(chatId), this.goalUsage(r)) : null;
  }

  /**
   * What the goal's rounds used so far (2.28, B1): the answers to its round questions (`extra.auto.kind = 'goal'`) since
   * the goal was set – all calls' input, output and the input's cached part. Null before any answer counted.
   */
  goalUsage(r: GoalRow): AiGoalUsage | null {
    const u = this.d.db.get<{ n: number; tin: number | null; tout: number | null; cached: number | null }>(
      `SELECT COUNT(*) AS n, SUM(a.tokens_in) AS tin, SUM(a.tokens_out) AS tout,
              SUM(CASE WHEN json_valid(a.extra_json) THEN json_extract(a.extra_json, '$.usage.cachedIn') END) AS cached
         FROM ai_messages a JOIN ai_messages q ON q.id = a.parent_id
        WHERE a.chat_id = ? AND a.role = 'assistant' AND q.created_at >= ?
          AND json_valid(q.extra_json) AND json_extract(q.extra_json, '$.auto.kind') = 'goal'`,
      r.chat_id,
      r.created_at,
    );
    if (!u || !u.n || (u.tin == null && u.tout == null)) return null;
    return { tokensIn: u.tin ?? 0, tokensOut: u.tout ?? 0, cachedIn: u.cached ?? 0, answers: u.n };
  }

  private planRow(chatId: string): PlanRow | undefined {
    return this.d.db.get<PlanRow>('SELECT * FROM ai_chat_goal_plan WHERE chat_id = ?', chatId);
  }

  private patchPlan(chatId: string, patch: PlanPatch) {
    const cols = PLAN_COLUMNS.filter((c) => patch[c] !== undefined);
    if (!cols.length) return;
    this.d.db.transaction(() => {
      this.d.db.run('INSERT OR IGNORE INTO ai_chat_goal_plan (chat_id, updated_at) VALUES (?, ?)', chatId, now());
      this.d.db.run(`UPDATE ai_chat_goal_plan SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE chat_id = ?`, ...cols.map((c) => patch[c]), now(), chatId);
    });
  }

  /** A check running for the chat is cut off (the goal paused, ended or set anew). */
  private abortCheck(chatId: string) {
    this.checking.get(chatId)?.abort();
  }

  private state(chatId: string): StateRow | undefined {
    return this.d.db.get<StateRow>('SELECT * FROM ai_chat_goal_state WHERE chat_id = ?', chatId);
  }

  private patchState(chatId: string, patch: StatePatch) {
    const cols = STATE_COLUMNS.filter((c) => patch[c] !== undefined);
    if (!cols.length) return;
    this.d.db.transaction(() => {
      this.d.db.run('INSERT OR IGNORE INTO ai_chat_goal_state (chat_id, updated_at) VALUES (?, ?)', chatId, now());
      this.d.db.run(`UPDATE ai_chat_goal_state SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE chat_id = ?`, ...cols.map((c) => patch[c]), now(), chatId);
    });
  }

  private requireGoals() {
    if (!this.goalsOn) throw forbidden('Ziele sind deaktiviert');
  }

  private setStatus(chatId: string, status: AiGoalStatus, summary?: string) {
    if (summary === undefined) this.d.db.run('UPDATE ai_chat_goals SET status = ?, updated_at = ? WHERE chat_id = ?', status, now(), chatId);
    else this.d.db.run('UPDATE ai_chat_goals SET status = ?, summary = ?, updated_at = ? WHERE chat_id = ?', status, summary.slice(0, 4000), now(), chatId);
    // Nothing runs for a goal that waits: no notice of a retry or a check.
    if (status !== 'active') this.d.db.run("UPDATE ai_chat_goal_state SET notice = '' WHERE chat_id = ?", chatId);
    if (status === 'paused') this.abortCheck(chatId);
    // Live channel (D1): other tabs show the new state of the goal.
    this.d.ai.events?.goal(chatId);
    // 2.32 (E): reached, blocked, or paused with a reason (the user's own pause has none) – the owner hears of it.
    if (this.d.notify && (status === 'done' || status === 'blocked' || (status === 'paused' && summary))) {
      const c = this.d.db.get<{ user_id: string; title: string; temporary: number }>('SELECT user_id, title, temporary FROM ai_chats WHERE id = ?', chatId);
      if (c && !c.temporary) this.d.notify.notify(c.user_id, 'goal', { title: status === 'done' ? NOTIFY_TEXTS.goalDone : NOTIFY_TEXTS.goalPaused, params: { name: (c.title || 'Chat').slice(0, 120) }, link: `#/ai/${chatId}` });
    }
  }

  private capTurns(userId: string, wanted: number | undefined): number {
    const user = wanted ?? this.d.users.userSettings(userId).ai.goalTurns;
    return Math.max(1, Math.min(user, this.d.ai.settings().automation.maxGoalTurns));
  }

  /** Sets (replaces) the goal; the first turn starts at once when nothing runs, else after the running answer. */
  async setGoal(user: UserDTO, chatId: string, input: AiGoalSet): Promise<AiGoalDTO> {
    this.requireGoals();
    this.own(user.id, chatId);
    // A model the user may not use is refused here (K1-11) – the rounds later only fall back for a model withdrawn
    // after the goal was set (Prüfbericht 5-A).
    if (input.options?.modelId && !this.d.ai.modelName(user, input.options.modelId)) throw modelUnavailable();
    const t = now();
    const maxTurns = this.capTurns(user.id, input.maxTurns);
    // What was there before: restored when the first turn is refused for its options (2.24, K1-11).
    const before = this.goalRow(chatId);
    const beforeOptions = this.d.db.get<{ options_json: string }>('SELECT options_json FROM ai_chat_goal_options WHERE chat_id = ?', chatId)?.options_json;
    const beforeState = this.state(chatId);
    const beforePlan = this.planRow(chatId);
    this.abortCheck(chatId);
    this.d.db.transaction(() => {
      // A new goal starts without the state of the one before (2.24) – also without its tools allowed beforehand.
      this.d.db.run('DELETE FROM ai_chat_goal_state WHERE chat_id = ?', chatId);
      this.d.db.run('DELETE FROM ai_chat_goal_plan WHERE chat_id = ?', chatId);
      if (input.allowedTools?.length) this.patchState(chatId, { allowed_json: JSON.stringify([...new Set(input.allowedTools)]) });
      this.d.db.run(
        `INSERT INTO ai_chat_goals (chat_id, user_id, goal, status, turns_used, max_turns, summary, created_at, updated_at) VALUES (?, ?, ?, 'active', 0, ?, '', ?, ?)
         ON CONFLICT(chat_id) DO UPDATE SET goal = excluded.goal, status = 'active', turns_used = 0, max_turns = excluded.max_turns, summary = '', created_at = excluded.created_at, updated_at = excluded.updated_at`,
        chatId,
        user.id,
        input.goal,
        maxTurns,
        t,
        t,
      );
      this.d.db.run('INSERT OR REPLACE INTO ai_chat_goal_options (chat_id, options_json) VALUES (?, ?)', chatId, JSON.stringify(input.options ?? {}));
    });
    // Setting a goal is the user going on: a held queue goes first, then the turns.
    const held = this.held(chatId);
    this.hold(chatId, false);
    try {
      await this.next(user, chatId, true);
    } catch (e) {
      // The first turn was refused for what was asked (model not allowed, attachment gone, bad input: 400–404): the
      // goal is not kept – the user got the error, nothing was saved (K1-11). Limits (429) keep it paused as before.
      if (e instanceof HttpError && e.status >= 400 && e.status <= 404) {
        this.d.db.transaction(() => {
          if (before) {
            const cols = Object.keys(before);
            this.d.db.run(`INSERT OR REPLACE INTO ai_chat_goals (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, ...cols.map((c) => (before as unknown as Record<string, unknown>)[c]));
          } else this.d.db.run('DELETE FROM ai_chat_goals WHERE chat_id = ?', chatId);
          if (beforeOptions !== undefined) this.d.db.run('INSERT OR REPLACE INTO ai_chat_goal_options (chat_id, options_json) VALUES (?, ?)', chatId, beforeOptions);
          else this.d.db.run('DELETE FROM ai_chat_goal_options WHERE chat_id = ?', chatId);
          this.d.db.run('DELETE FROM ai_chat_goal_state WHERE chat_id = ?', chatId);
          if (beforeState) {
            const cols = Object.keys(beforeState);
            this.d.db.run(`INSERT INTO ai_chat_goal_state (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, ...cols.map((c) => (beforeState as unknown as Record<string, unknown>)[c]));
          }
          this.d.db.run('DELETE FROM ai_chat_goal_plan WHERE chat_id = ?', chatId);
          if (beforePlan) {
            const cols = Object.keys(beforePlan);
            this.d.db.run(`INSERT INTO ai_chat_goal_plan (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, ...cols.map((c) => (beforePlan as unknown as Record<string, unknown>)[c]));
          }
        });
        if (held) this.hold(chatId, true);
      }
      throw e;
    }
    return this.goal(user.id, chatId)!;
  }

  /** Pause or resume, more turns (capped by the admin). Resuming also ends a hold of the queue. */
  async patchGoal(user: UserDTO, chatId: string, patch: AiGoalPatch): Promise<AiGoalDTO> {
    this.requireGoals();
    this.own(user.id, chatId);
    const r = this.goalRow(chatId);
    if (!r || r.user_id !== user.id) throw notFound('Kein Ziel in diesem Chat');
    if (patch.maxTurns !== undefined) this.d.db.run('UPDATE ai_chat_goals SET max_turns = ?, updated_at = ? WHERE chat_id = ?', this.capTurns(user.id, patch.maxTurns), now(), chatId);
    // The tools allowed beforehand (V9; checked by the route like a task's keys); they apply from the next call on.
    if (patch.allowedTools !== undefined) this.patchState(chatId, { allowed_json: JSON.stringify([...new Set(patch.allowedTools)]) });
    if (patch.status === 'paused') this.setStatus(chatId, 'paused');
    if (patch.status === 'active') {
      this.setStatus(chatId, 'active', '');
      // Going on is the user's decision: the rounds without progress and the retries count anew (the note stays).
      this.patchState(chatId, { idle_turns: 0, retries: 0, notice: '' });
      // D2V-09: the hint in the chat list (failed checks, a run that could not start) is dealt with: the user goes on.
      this.d.ai.clearChatAlert(chatId);
      this.hold(chatId, false);
      // R3-O02: a card the round showed while the goal was paused (tools allowed beforehand count only while it is
      // active) is allowed now if the goal allows it; any other card stays and the goal bar shows that it waits for it.
      // A patch of `allowedTools` alone leaves a waiting card to the user (it applies from the next call on).
      this.d.ai.recheckApprovals(user.id, chatId);
      await this.next(user, chatId, true);
    }
    return this.goal(user.id, chatId)!;
  }

  clearGoal(userId: string, chatId: string) {
    this.requireGoals();
    this.own(userId, chatId);
    this.d.db.run('DELETE FROM ai_chat_goals WHERE chat_id = ?', chatId);
    this.d.db.run('DELETE FROM ai_chat_goal_options WHERE chat_id = ?', chatId);
    this.d.db.run('DELETE FROM ai_chat_goal_state WHERE chat_id = ?', chatId);
    this.d.db.run('DELETE FROM ai_chat_goal_plan WHERE chat_id = ?', chatId);
    this.abortCheck(chatId);
    // D2V-09: ending the goal deals with its hint in the chat list as well (a failed check paused it).
    this.d.ai.clearChatAlert(chatId);
  }

  private activeGoal(userId: string, chatId: string): GoalRow | null {
    if (!this.goalsOn) return null;
    const r = this.goalRow(chatId);
    return r && r.user_id === userId && r.status === 'active' ? r : null;
  }

  /** The block for the system prompt while a goal is active (2.24, V1: work as far as possible in this answer). */
  private goalBlock(userId: string, chatId: string): string | null {
    const g = this.activeGoal(userId, chatId);
    if (!g) return null;
    return goalBlockText(g.goal, Math.max(1, g.turns_used), g.max_turns);
  }

  /** The round of a goal an answer belongs to (its question carries the mark), else null. */
  private goalTurnOf(answerId: string): number | null {
    const q = this.d.db.get<{ extra_json: string; chat_id: string }>('SELECT q.extra_json, q.chat_id FROM ai_messages a JOIN ai_messages q ON q.id = a.parent_id WHERE a.id = ?', answerId);
    const auto = q ? parseJson<AiMessageExtra>(q.extra_json, {}).auto : undefined;
    if (auto?.kind === 'goal') return auto.turn ?? 1;
    // A round of a scheduled run that drives a goal (2.26, T3).
    if (auto?.kind === 'schedule' && auto.turn && q && this.driven.has(q.chat_id)) return auto.turn;
    return null;
  }

  /**
   * The state from earlier rounds with the question of a round (2.24, V3/V4): the progress note, the last round's tool
   * calls with shortened results and its closing status – untrusted material (tool results), never the system prompt.
   */
  private goalMaterial(userId: string, chatId: string, answerId: string): string | null {
    const turn = this.goalTurnOf(answerId);
    // Round 1 starts without any state (its plan item is only the placeholder of the planning round).
    if (!this.activeGoal(userId, chatId) || !turn || turn < 2) return null;
    const st = this.state(chatId);
    const pl = this.planRow(chatId);
    if (!st && !pl) return null;
    return carryBlock({ progress: progressFrom(st), calls: parseJson<CarryCall[]>(st?.carry_json, []), turn: st?.carry_turn ?? 0, status: st?.last_status ?? '', plan: planItems(pl), check: checksOf(pl).at(-1) ?? null });
  }

  /**
   * A tool that asks first runs without asking (2.24, V9): only in a round of the chat's active goal and only when the
   * user allowed its key for this goal (`source:grantKey` or the kind alone, like a scheduled task's run).
   */
  private goalAllows(userId: string, chatId: string, answerId: string, keys: string[]): boolean {
    if (!this.activeGoal(userId, chatId) || !this.goalTurnOf(answerId)) return false;
    const allowed = parseJson<string[]>(this.state(chatId)?.allowed_json, []);
    return allowed.length > 0 && keys.some((k) => allowed.includes(k));
  }

  /** A tool call of an answer in a chat with an active goal: kept for the next round (not the goal tools). */
  private noteCall(e: ToolResultNote) {
    if (isGoalTool(e.tool) || !this.activeGoal(e.userId, e.chatId)) return;
    const list = this.carry.get(e.answerId) ?? [];
    list.push({ tool: e.tool, args: e.args, result: e.result.slice(0, 600), refused: e.refused });
    this.carry.set(e.answerId, list.slice(-GOAL_CARRY_CALLS));
  }

  /** `goal_progress` (2.24, V3): the model's progress note – replaced, shown in the goal bar, given to every round. */
  private progressTool(): ToolEntry {
    const runner = this;
    return {
      name: 'goal_progress',
      source: 'goal',
      sourceName: 'Ziel',
      tool: 'goal_progress',
      description:
        'Hält den Fortschritt am aktiven Ziel fest: was erledigt ist, was offen ist und den nächsten Schritt (kurze Stichpunkte). Ersetzt die bisherige Notiz. Du bekommst sie in jeder Runde wieder, der Nutzer sieht sie in der Ziel-Leiste. Ruf es nach wichtigen Schritten und vor dem Ende einer Runde auf.',
      parameters: {
        type: 'object',
        properties: {
          done: { type: 'array', items: { type: 'string' }, description: 'Erledigte Schritte' },
          open: { type: 'array', items: { type: 'string' }, description: 'Noch offene Schritte' },
          next: { type: 'string', description: 'Der nächste Schritt' },
        },
      },
      approval: 'auto',
      mode: 'tool',
      async *run(args, ctx) {
        const g = runner.goalRow(ctx.chatId);
        if (!g || g.user_id !== ctx.user.id || g.status !== 'active') return { text: 'Dieser Chat hat kein aktives Ziel.', isError: true };
        const note = progressOf(args, Math.max(1, g.turns_used));
        if (!note) return { text: 'Die Notiz ist leer: Gib erledigte (done), offene (open) Schritte oder den nächsten Schritt (next) an.', isError: true };
        if (!sameProgress(note, progressFrom(runner.state(ctx.chatId)))) runner.progressed.add(ctx.messageId);
        runner.patchState(ctx.chatId, { progress_json: JSON.stringify(note) });
        yield* [];
        return { text: 'Fortschritt gespeichert.', summary: `${note.done.length} erledigt · ${note.open.length} offen` };
      },
    };
  }

  /**
   * `goal_plan` (2.25.1, D2): the model plans the rounds – one focus per round, from the running one on (the first is
   * this round's). Done rounds stay; may be called again to adjust. The next rounds get their focus as their task.
   */
  private planTool(): ToolEntry {
    const runner = this;
    return {
      name: 'goal_plan',
      source: 'goal',
      sourceName: 'Ziel',
      tool: 'goal_plan',
      description:
        'Legt den Rundenplan für das aktive Ziel fest oder passt ihn an: eine Liste von Runden mit je einem Fokus (kurze Teilaufgabe), ab der laufenden Runde – der erste Eintrag ist der Fokus dieser Runde. Erledigte Runden bleiben. Jede weitere Runde bekommt ihren Fokus als Auftrag; nach jeder Runde prüft ein Prüfer, ob das Ziel erreicht ist.',
      parameters: {
        type: 'object',
        properties: { rounds: { type: 'array', items: { type: 'string' }, description: 'Fokus je Runde, ab der laufenden (höchstens 20)' } },
        required: ['rounds'],
      },
      approval: 'auto',
      mode: 'tool',
      async *run(args, ctx) {
        const g = runner.goalRow(ctx.chatId);
        if (!g || g.user_id !== ctx.user.id || g.status !== 'active') return { text: 'Dieser Chat hat kein aktives Ziel.', isError: true };
        const foci = planOf(args.rounds ?? args.runden ?? args.plan);
        if (!foci.length) return { text: 'Der Plan ist leer: Gib unter rounds je Runde einen kurzen Fokus an.', isError: true };
        const turn = runner.goalTurnOf(ctx.messageId) ?? Math.max(1, g.turns_used);
        const plan = replacePlan(planItems(runner.planRow(ctx.chatId)), foci.slice(0, Math.max(1, g.max_turns - turn + 1)), turn);
        runner.patchPlan(ctx.chatId, { plan_json: JSON.stringify(plan) });
        // A new plan is progress of the round (like a new progress note).
        runner.progressed.add(ctx.messageId);
        runner.d.ai.events?.goal(ctx.chatId);
        yield* [];
        const left = g.max_turns - turn;
        return {
          text: `Rundenplan gespeichert (${foci.length} Runden ab dieser). Arbeite jetzt am Fokus dieser Runde: ${plan.find((x) => x.state === 'current')?.focus ?? foci[0]}.${foci.length - 1 > left ? ` Achtung: Nach dieser Runde bleiben nur noch ${left} Runden.` : ''}`,
          summary: `${foci.length} Runden geplant`,
        };
      },
    };
  }

  /** The goal tools: only offered while the chat has an active goal; run without asking. */
  private toolSource(): ToolSource {
    const runner = this;
    const entry = (name: 'goal_complete' | 'goal_blocked'): ToolEntry => {
      const done = name === 'goal_complete';
      const field = done ? 'summary' : 'reason';
      return {
        name,
        source: 'goal',
        sourceName: 'Ziel',
        tool: name,
        description: done
          ? 'Meldet, dass du das aktive Ziel des Nutzers für erreicht hältst. Ein Prüfer bestätigt es nach der Runde; sonst geht es mit einer weiteren Runde weiter.'
          : 'Meldet, dass du beim aktiven Ziel ohne den Nutzer nicht weiterkommst (fehlende Angaben, Rechte, Entscheidungen). Danach wartet das Ziel auf den Nutzer.',
        parameters: {
          type: 'object',
          properties: { [field]: { type: 'string', description: done ? 'Kurze Zusammenfassung, was erreicht wurde' : 'Was fehlt oder was der Nutzer tun muss' } },
          required: [field],
        },
        approval: 'auto',
        mode: 'tool',
        async *run(args, ctx) {
          const text = typeof args[field] === 'string' ? (args[field] as string).trim() : '';
          const g = runner.goalRow(ctx.chatId);
          if (!g || g.user_id !== ctx.user.id || g.status !== 'active') return { text: 'Dieser Chat hat kein aktives Ziel.', isError: true };
          yield* [];
          if (done) {
            // 2.25.1 (D2): only a claim – the check after the round decides (like Claude Code's /goal).
            runner.patchPlan(ctx.chatId, { claim: text.slice(0, 4000) || 'Ziel laut KI erreicht.', claim_answer: ctx.messageId });
            return { text: 'Abschluss gemeldet. Nach dieser Antwort prüft ein Prüfer, ob das Ziel wirklich erreicht ist. Fasse das Ergebnis für den Nutzer kurz zusammen.', summary: 'Abschluss gemeldet' };
          }
          runner.setStatus(ctx.chatId, 'blocked', text);
          return { text: 'Ziel angehalten, der Nutzer ist informiert. Erkläre kurz, was er tun muss.', summary: 'Ziel blockiert' };
        },
      };
    };
    return {
      tools: (ctx) => (this.activeGoal(ctx.user.id, ctx.chatId) ? { tools: [entry('goal_complete'), entry('goal_blocked'), this.progressTool(), this.planTool()] } : { tools: [] }),
    };
  }

  /* ---------------- interrupt ---------------- */

  /**
   * Stops the running answer and sends the correction as an answer to its partial text (`correction`). An answer
   * that ended meanwhile while another runs in the chat now (the next turn of a goal, a queued question): that one is
   * stopped instead. Nothing runs: the question is sent as usual, to the chat's current leaf. The correction goes only
   * once the chat is free (the stopped answer ended, a scheduled run let go of it); still busy after the wait: 409,
   * nothing is sent – never two answers at once in one chat (S-87).
   */
  async interrupt(user: UserDTO, answerId: string, input: AiQueueAdd, sessionId: string | null) {
    const m = this.d.db.get<{ chat_id: string; role: string }>('SELECT m.chat_id, m.role FROM ai_messages m JOIN ai_chats c ON c.id = m.chat_id WHERE m.id = ? AND c.user_id = ?', answerId, user.id);
    if (!m || m.role !== 'assistant') throw notFound('Nachricht nicht gefunden');
    const chatId = m.chat_id;
    const { content, ...extras } = input;
    // Notes first: a note that cannot be read must not stop the answer.
    const ctx = this.resolve ? await this.resolve(user, chatId, extras, sessionId) : {};
    const now = this.d.ai.runningAnswers(chatId);
    const target = now.includes(answerId) ? answerId : (now[0] ?? answerId);
    this.interrupting.add(target);
    const running = this.d.ai.stop(user.id, target);
    if (!running) this.interrupting.delete(target);
    const deadline = Date.now() + this.interruptWaitMs;
    if (running) {
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([this.d.ai.whenEnded(target), new Promise<void>((r) => (timer = setTimeout(r, this.interruptWaitMs)))]);
      clearTimeout(timer);
    }
    while (this.d.ai.chatBusy(chatId) && Date.now() < deadline && !this.closed) await this.wait(25);
    if (this.closed || this.d.ai.chatBusy(chatId) || !this.claim(chatId)) {
      // Not sent: the stopped answer's end counts as a stop of the user (the queue holds, the goal pauses).
      if (running) this.interrupting.delete(target);
      throw chatBusyError();
    }
    try {
      return await this.sendNow(user, chatId, content, extras, ctx, running ? target : this.leaf(chatId), running ? { correction: true } : {});
    } catch (e) {
      // The correction was refused after the answer was stopped (limit, model, attachment; 2.24 K1-10): its end was
      // taken as an interruption, so nothing would go on – count it as the user's stop: the queue holds, the goal pauses.
      if (running) {
        if (this.items(chatId).length) this.hold(chatId, true);
        if (this.activeGoal(user.id, chatId)) this.setStatus(chatId, 'paused', e instanceof Error ? e.message : 'Fehler');
      }
      throw e;
    } finally {
      this.free(chatId);
    }
  }

  /* ---------------- driving ---------------- */

  private leaf(chatId: string): string | null {
    return this.d.db.get<{ current_leaf_id: string | null }>('SELECT current_leaf_id FROM ai_chats WHERE id = ?', chatId)?.current_leaf_id ?? null;
  }

  private sendNow(user: UserDTO, chatId: string, content: string, extras: Partial<RunExtras>, ctx: { context?: AiNoteContext; contexts?: AiNoteContext[] }, parentId: string | null, run: { auto?: AiAutoMark; correction?: boolean }) {
    // Notes and the note context go as read now (`ctx`), not as asked.
    const rest: Omit<Partial<RunExtras>, 'notes' | 'context'> & { notes?: unknown; context?: unknown } = { ...extras };
    delete rest.notes;
    delete rest.context;
    return this.d.ai.send(user, chatId, { ...(rest as Omit<Partial<RunExtras>, 'notes' | 'context'>), attachments: rest.attachments ?? [], content, parentId, ...(ctx.context ? { context: ctx.context } : {}), ...(ctx.contexts?.length ? { contexts: ctx.contexts } : {}) }, run);
  }

  /** Sends a question the server starts on its own, to the current leaf; the stream runs here (nobody listens). */
  private async start(user: UserDTO, chatId: string, content: string, extras: Partial<RunExtras>, run: { auto?: AiAutoMark }, sessionId: string | null = null) {
    const ctx = this.resolve ? await this.resolve(user, chatId, extras, sessionId) : {};
    const sent = this.sendNow(user, chatId, content, extras, ctx, this.leaf(chatId), run);
    this.drain(sent.stream);
    return sent;
  }

  private drain(stream: AsyncGenerator<AiStreamEvent>) {
    void (async () => {
      try {
        for await (const _ of stream) void _;
      } catch (e) {
        this.d.ai.log('chat runner: answer failed', e);
      }
    })();
  }

  private wait(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const w = { timer: setTimeout(() => (this.waits.delete(w), resolve()), ms), resolve };
      this.waits.add(w);
    });
  }

  /** The question of the answer came from the live mode (2.22: a barge-in stopping it is no stop of the user). */
  private isLive(answerId: string): boolean {
    return !!this.d.db.get("SELECT 1 FROM ai_messages a JOIN ai_messages q ON q.id = a.parent_id WHERE a.id = ? AND json_extract(q.extra_json, '$.live') IS NOT NULL", answerId);
  }

  /** An answer ended: the next question of the queue, else the next turn of the goal (only after a normal end). */
  private finished(e: AnswerFinished) {
    const calls = this.carry.get(e.answerId) ?? [];
    this.carry.delete(e.answerId);
    const noted = this.progressed.delete(e.answerId);
    if (this.closed || !this.d.db.get('SELECT 1 FROM ai_chats WHERE id = ?', e.chatId)) {
      this.interrupting.delete(e.answerId);
      return;
    }
    const turn = this.goalTurnOf(e.answerId);
    if (turn) this.keepRound(e, turn, calls);
    // A goal of a scheduled run (2.26, T3): the scheduler goes on (it waits for the round to be kept).
    if (this.driven.has(e.chatId)) {
      if (noted) this.patchPlan(e.chatId, { pending_noted: 1 });
      this.roundKept(e.answerId);
      return;
    }
    if (this.interrupting.delete(e.answerId)) return;
    const goal = turn ? this.activeGoal(e.user.id, e.chatId) : null;
    // 2.25.1 (D2): a round that ended normally while the user had paused the goal is checked when he resumes.
    if (turn && !goal && e.status === 'done') {
      const g = this.goalRow(e.chatId);
      if (g && g.user_id === e.user.id && g.status === 'paused') this.patchPlan(e.chatId, { pending_answer: e.answerId, pending_noted: noted ? 1 : 0 });
    }
    if (e.status === 'done') {
      this.hold(e.chatId, false);
      // A round of the goal ended: it is checked before anything goes on (2.25.1, D2 – every round, like Claude Code's
      // /goal; queued questions wait for the check, then go before the next round). Kept until the check is done (restart).
      if (goal) {
        this.patchPlan(e.chatId, { pending_answer: e.answerId, pending_noted: noted ? 1 : 0 });
        void this.afterRound(e.user, e.chatId, e.answerId, goal, noted).catch((err) => this.d.ai.log('chat runner: round check failed', err));
        return;
      }
      void this.next(e.user, e.chatId);
      return;
    }
    // A round that failed on the connection, a timeout or an empty answer: tried again before the goal pauses (V6).
    if (e.status === 'error' && goal && e.retryable) {
      void this.retryRound(e, goal, turn!, calls).catch((err) => this.d.ai.log('chat runner: retry failed', err));
      return;
    }
    if (e.status !== 'stopped' && e.status !== 'error') return;
    // A live answer cut off by the user's voice (barge-in) is no stop: the conversation goes on, the queue and the goal wait for its end.
    if (e.status === 'stopped' && this.isLive(e.answerId)) return;
    if (this.items(e.chatId).length) this.hold(e.chatId, true);
    if (this.activeGoal(e.user.id, e.chatId)) {
      const error = e.status === 'error' ? (this.d.db.get<{ error: string | null }>('SELECT error FROM ai_messages WHERE id = ?', e.answerId)?.error ?? 'Fehler') : undefined;
      this.setStatus(e.chatId, 'paused', error ?? '');
    }
  }

  /**
   * Keeps what a round did for the next one (V4): its tool calls and how it ended. A failed answer that did nothing
   * leaves the state of the round before (it is tried again).
   */
  private keepRound(e: AnswerFinished, turn: number, calls: CarryCall[]) {
    if (!this.goalRow(e.chatId)) return;
    if (e.status !== 'done' && !calls.length) return;
    const content = this.d.db.get<{ content: string }>('SELECT content FROM ai_messages WHERE id = ?', e.answerId)?.content ?? '';
    this.patchState(e.chatId, { carry_json: JSON.stringify(calls), carry_turn: turn, last_status: roundStatus(content) });
  }

  /** The same goal still runs (not paused, ended or set anew meanwhile). */
  private stillActive(userId: string, chatId: string, goal: GoalRow): boolean {
    const g = this.activeGoal(userId, chatId);
    return !!g && g.created_at === goal.created_at;
  }

  /**
   * After a round that ended normally (2.25.1, D2, like Claude Code's /goal): a separate check asks whether the goal is
   * reached – reached → done (the model's goal_complete is only a claim), blocked → waits for the user, else the plan
   * is adjusted and the next round goes on with the checker's focus. A round without progress (no successful tool call,
   * no new progress note or plan) counts (V7), GOAL_IDLE_MAX of them in a row pause the goal. The chat is held during
   * the check (questions of the user are queued and go first afterwards). Paused meanwhile: the check stays due.
   */
  private async afterRound(user: UserDTO, chatId: string, answerId: string, goal: GoalRow, noted: boolean) {
    if (this.checking.has(chatId)) return;
    // The chat is held during the check: a question of the user meanwhile is queued (it goes before the next round).
    if (!this.claim(chatId)) return;
    const abort = new AbortController();
    this.checking.set(chatId, abort);
    // Let go once the checker answered (as before 2.26): exactly once – a claim made after that is someone else's.
    let held = true;
    const letGo = () => {
      if (!held) return;
      held = false;
      if (this.checking.get(chatId) === abort) this.checking.delete(chatId);
      this.free(chatId);
    };
    try {
      await this.judge(user, chatId, answerId, goal, noted, abort.signal, letGo);
    } finally {
      letGo();
    }
    if (this.closed) return;
    // Whatever came of it (also paused, ended or set anew meanwhile – D2V-01: what the user did meanwhile found the
    // chat held by this check and started nothing): it goes on now that the chat is free.
    await this.next(user, chatId);
  }

  /**
   * The check of a round and what follows from it (2.25.1, D2; shared with the goals of scheduled runs, 2.26 T3): the
   * plan, the checks, the status of the goal. `checked`: called once the checker answered (the chat is let go there).
   * 'stale': paused, ended or set anew meanwhile – the check stays due, nothing changed.
   */
  private async judge(user: UserDTO, chatId: string, answerId: string, goal: GoalRow, noted: boolean, signal: AbortSignal, checked: () => void = () => {}): Promise<GoalJudgement> {
    const answer = this.d.db.get<{ content: string; extra_json: string }>('SELECT content, extra_json FROM ai_messages WHERE id = ?', answerId);
    const steps = parseJson<AiMessageExtra>(answer?.extra_json, {}).steps ?? [];
    const acted = steps.some((st) => st.kind === 'search' || (st.kind === 'tool' && st.source !== 'goal' && (st.state === 'done' || st.state === 'error')));
    const progressed = acted || noted;
    const turn = this.goalTurnOf(answerId) ?? Math.max(1, goal.turns_used);
    this.patchState(chatId, { retries: 0 });
    let verdict: CheckResult;
    const pl = this.planRow(chatId);
    const claim = pl?.claim_answer === answerId ? pl.claim : '';
    try {
      this.patchState(chatId, { notice: `Prüfe Runde ${turn}: Ist das Ziel erreicht? …` });
      this.d.ai.events?.goal(chatId);
      verdict = await this.check(user, answerId, goal, turn, answer?.content ?? '', claim, signal);
    } finally {
      checked();
    }
    if (this.closed || signal.aborted || !this.stillActive(user.id, chatId, goal)) return { outcome: 'stale', reason: '' };
    const plan = planItems(this.planRow(chatId));
    const focus = plan.find((x) => x.state === 'current')?.focus ?? '';
    const nextPlan = planAfterCheck(plan, verdict);
    const entry: AiGoalCheck = {
      turn,
      reached: verdict.reached,
      ...(verdict.blocked ? { blocked: true } : {}),
      reason: verdict.reason,
      ...(focus ? { focus } : {}),
      // D2V-04: the checker's own hint (the plan may go on with the model's next round instead).
      ...(!verdict.reached && (verdict.next || focusNow(nextPlan)) ? { next: verdict.next || focusNow(nextPlan) } : {}),
      source: verdict.source,
      at: now(),
    };
    const checks = [...checksOf(this.planRow(chatId)), entry].slice(-AI_GOAL_PLAN_LIMITS.checks);
    this.patchPlan(chatId, { plan_json: JSON.stringify(nextPlan), checks_json: JSON.stringify(checks), pending_answer: '', pending_noted: 0, claim: '', claim_answer: '' });
    this.patchState(chatId, { notice: '' });
    if (verdict.reached) {
      // The model's own summary when it reported the end; else the checker's reason (its verdicts stay in `checks`).
      const summary = claim || `${verdict.reason || 'Ziel laut der letzten Antwort erreicht.'} (vom Prüfer erkannt)`;
      this.setStatus(chatId, 'done', summary);
      return { outcome: 'reached', reason: summary };
    }
    if (verdict.blocked) {
      const reason = verdict.reason || 'Die KI braucht eine Angabe oder Entscheidung von dir.';
      this.setStatus(chatId, 'blocked', reason);
      return { outcome: 'blocked', reason };
    }
    // D2V-09: the check failed GOAL_CHECK_FAIL_MAX times in a row (unreachable, a limit, the model withdrawn, nothing
    // readable) – the goal pauses with the reason and the chat list shows it (D1), instead of rounds going on unchecked.
    // One failure alone goes on as before. After resuming the count starts anew (a multiple of the limit pauses again).
    if (verdict.source === 'fallback') {
      let streak = 0;
      for (let i = checks.length - 1; i >= 0 && checks[i].source === 'fallback'; i--) streak++;
      if (streak % GOAL_CHECK_FAIL_MAX === 0) {
        const http = verdict.error instanceof HttpError ? verdict.error : undefined;
        const failure = verdict.failed || 'Die Prüfung lieferte kein lesbares Ergebnis';
        const why = chatErrorReason({ message: failure, status: http?.status, code: http?.code });
        const reason = goalCheckFailText(why);
        this.patchState(chatId, { idle_turns: 0 });
        this.setStatus(chatId, 'paused', reason);
        this.d.ai.chatAlert(chatId, failure, verdict.error);
        return { outcome: 'paused', reason };
      }
    }
    const idle = progressed ? 0 : (this.state(chatId)?.idle_turns ?? 0) + 1;
    if (idle >= GOAL_IDLE_MAX) {
      const reason = `Kein Fortschritt: ${GOAL_IDLE_MAX} Runden in Folge ohne erfolgreichen Werkzeug-Aufruf oder neuen Fortschritt.${verdict.reason ? ` Prüfung: ${verdict.reason}` : ''}`;
      this.patchState(chatId, { idle_turns: 0 });
      this.setStatus(chatId, 'paused', reason);
      return { outcome: 'paused', reason };
    }
    this.patchState(chatId, { idle_turns: idle, notice: idle ? `Runde ohne Fortschritt (${idle} von ${GOAL_IDLE_MAX})` : '' });
    this.d.ai.events?.goal(chatId);
    return { outcome: 'continue', reason: verdict.reason };
  }

  /* ---------------- goals of scheduled runs (2.26, T3) ---------------- */

  /**
   * A scheduled run with more than one round works like a goal: the task is the goal, the model plans rounds, notes its
   * progress and reports the end, a checker looks after every round. The scheduler holds the chat (`owner`) and sends
   * every round itself; this sets the goal up (replacing one the chat had) and gives the question of round 1.
   */
  beginDriven(user: UserDTO, chatId: string, goal: string, maxTurns: number, owner: string) {
    const t = now();
    this.abortCheck(chatId);
    this.d.db.transaction(() => {
      this.d.db.run('DELETE FROM ai_chat_goal_state WHERE chat_id = ?', chatId);
      this.d.db.run('DELETE FROM ai_chat_goal_plan WHERE chat_id = ?', chatId);
      this.d.db.run('DELETE FROM ai_chat_goal_options WHERE chat_id = ?', chatId);
      this.d.db.run(
        `INSERT INTO ai_chat_goals (chat_id, user_id, goal, status, turns_used, max_turns, summary, created_at, updated_at) VALUES (?, ?, ?, 'active', 1, ?, '', ?, ?)
         ON CONFLICT(chat_id) DO UPDATE SET user_id = excluded.user_id, goal = excluded.goal, status = 'active', turns_used = 1, max_turns = excluded.max_turns, summary = '', created_at = excluded.created_at, updated_at = excluded.updated_at`,
        chatId,
        user.id,
        goal.slice(0, 4000),
        maxTurns,
        t,
        t,
      );
    });
    this.driven.set(chatId, owner);
    this.patchPlan(chatId, { plan_json: JSON.stringify(startRound([], 1, 'Ziel planen und beginnen').plan) });
    this.d.ai.events?.goal(chatId);
  }

  /** The goal of a scheduled run is still running (not reached, blocked or paused by a check). */
  drivenActive(userId: string, chatId: string): boolean {
    return this.driven.has(chatId) && !!this.activeGoal(userId, chatId);
  }

  /** The question of round `turn` ≥ 2 of a scheduled run's goal and its focus (from the plan or the checker). */
  drivenRound(chatId: string, turn: number): { content: string; focus: string } {
    const g = this.goalRow(chatId);
    if (!g) throw notFound('Kein Ziel in diesem Chat');
    const generic = 'Weiter am Ziel';
    const round = startRound(planItems(this.planRow(chatId)), turn, generic);
    this.patchPlan(chatId, { plan_json: JSON.stringify(round.plan) });
    const focus = round.focus === generic ? '' : round.focus;
    this.d.db.run('UPDATE ai_chat_goals SET turns_used = ?, updated_at = ? WHERE chat_id = ?', turn, now(), chatId);
    this.d.ai.events?.goal(chatId);
    return { content: goalContinueText(g.goal, turn, g.max_turns, focus), focus };
  }

  /**
   * After a round of a scheduled run's goal ended normally: the check (like /goal) – reached, blocked, paused (no
   * progress, failed checks) or go on. The scheduler holds the chat meanwhile.
   */
  async judgeDriven(user: UserDTO, chatId: string, answerId: string): Promise<GoalJudgement> {
    if (!this.driven.has(chatId)) return { outcome: 'stale', reason: '' };
    const goal = this.activeGoal(user.id, chatId);
    if (!goal) {
      // Ended during the round: goal_blocked (the model cannot go on without the user) – or by the user meanwhile.
      const g = this.goalRow(chatId);
      if (g?.status === 'blocked') return { outcome: 'blocked', reason: g.summary || 'Die KI braucht eine Angabe oder Entscheidung von dir.' };
      if (g?.status === 'paused') return { outcome: 'paused', reason: g.summary || 'Pausiert.' };
      return { outcome: g?.status === 'done' ? 'reached' : 'stale', reason: g?.summary ?? '' };
    }
    // The round's calls and its closing status are kept when the answer ends (listeners run a moment later).
    await this.whenKept(answerId);
    const noted = !!this.planRow(chatId)?.pending_noted;
    const abort = new AbortController();
    this.checking.set(chatId, abort);
    try {
      return await this.judge(user, chatId, answerId, goal, noted, abort.signal);
    } finally {
      if (this.checking.get(chatId) === abort) this.checking.delete(chatId);
    }
  }

  /**
   * The run ended: the goal keeps how it ended (done, blocked, paused) – one still active pauses with `summary` (stopped,
   * an error, the rounds used up: 'budget'). From now on it is the user's like any goal (the bar shows plan and checks).
   */
  endDriven(chatId: string, end: { status: 'paused' | 'budget'; summary: string }) {
    if (!this.driven.delete(chatId)) return;
    this.abortCheck(chatId);
    const g = this.goalRow(chatId);
    if (g?.status === 'active') this.setStatus(chatId, end.status, end.summary);
    this.patchPlan(chatId, { pending_answer: '', pending_noted: 0 });
  }

  private roundKept(answerId: string) {
    this.keptDone.add(answerId);
    if (this.keptDone.size > 500) this.keptDone.delete(this.keptDone.values().next().value!);
    for (const w of this.kept.get(answerId) ?? []) w();
    this.kept.delete(answerId);
  }

  private whenKept(answerId: string): Promise<void> {
    if (this.keptDone.has(answerId)) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, 2000);
      timer.unref?.();
      this.kept.set(answerId, [...(this.kept.get(answerId) ?? []), () => (clearTimeout(timer), resolve())]);
    });
  }

  /**
   * The check of a round (2.25.1, D2): the chat's model (or the admin's task model) with a short prompt and, for Ollama,
   * the verdict's JSON schema. No usable verdict (an error, no JSON): the model's own goal_complete counts (`claim`),
   * else not reached (`fallback`, with a hint) – the budget and the idle rounds still end it.
   */
  private async check(user: UserDTO, answerId: string, goal: GoalRow, turn: number, content: string, claim: string, signal: AbortSignal): Promise<CheckResult> {
    const st = this.state(goal.chat_id);
    const plan = planItems(this.planRow(goal.chat_id));
    let out = '';
    let failed = '';
    let error: unknown;
    try {
      const prompt = goalCheckPrompt({
        goal: goal.goal,
        turn,
        max: goal.max_turns,
        focus: plan.find((x) => x.state === 'current')?.focus ?? '',
        plan,
        progress: progressFrom(st),
        calls: parseJson<CarryCall[]>(st?.carry_json, []),
        claim,
        answer: content,
      });
      out = await this.d.ai.goalCheck(user, answerId, GOAL_CHECK_SYSTEM, prompt, signal, GOAL_VERDICT_SCHEMA as unknown as Record<string, unknown>);
    } catch (err) {
      if (!signal.aborted) this.d.ai.log('chat runner: goal check failed', err);
      failed = err instanceof Error ? err.message : 'Fehler';
      error = err;
    }
    const v = parseVerdict(out);
    if (v.ok && v.reached) {
      // D2V-07: the model's own note of this round still lists open steps (and it did not report the end).
      const open = openByNote(progressFrom(st), turn, claim, goal.max_turns);
      if (open) return { ...v, reached: false, reason: `${v.reason ? `${v.reason} ` : ''}Die Fortschrittsnotiz dieser Runde nennt aber noch offen: ${open}`.slice(0, AI_GOAL_PLAN_LIMITS.reason), next: open.split('; ')[0].slice(0, AI_GOAL_PLAN_LIMITS.focus), source: 'checker' };
    }
    if (v.ok) return { ...v, source: 'checker' };
    const why = failed ? `Die Prüfung ist fehlgeschlagen (${failed.slice(0, 120)})` : 'Die Prüfung lieferte kein lesbares Ergebnis';
    if (claim) return { ...v, ok: false, reached: true, reason: `${why}; die KI hat das Ziel als erreicht gemeldet.`, source: 'claim' };
    return { ...v, ok: false, reached: false, reason: `${why} – weiter mit der nächsten Runde.`, source: 'fallback', failed, error };
  }

  /**
   * A round failed for a reason that may pass (V6): after `retryMs` (5/20/60 s) the same question is answered again –
   * or, when the round already ran tools (their effects stay) or questions wait, the next round goes on with its
   * results. After the last try the goal pauses with the reason.
   */
  private async retryRound(e: AnswerFinished, goal: GoalRow, turn: number, calls: CarryCall[]) {
    const { chatId } = e;
    const attempt = this.state(chatId)?.retries ?? 0;
    const error = this.d.db.get<{ error: string | null }>('SELECT error FROM ai_messages WHERE id = ?', e.answerId)?.error ?? 'Fehler';
    if (attempt >= this.retryMs.length) {
      this.patchState(chatId, { retries: 0 });
      if (this.items(chatId).length) this.hold(chatId, true);
      return this.setStatus(chatId, 'paused', `Runde ${turn} ist nach ${attempt} neuen Versuchen weiter fehlgeschlagen: ${error}`);
    }
    const wait = this.retryMs[attempt];
    this.patchState(chatId, { retries: attempt + 1, notice: `Runde ${turn} fehlgeschlagen (${error.slice(0, 120)}) – neuer Versuch ${attempt + 1} von ${this.retryMs.length} in ${Math.max(1, Math.round(wait / 1000))} s` });
    if (!this.claim(chatId)) return;
    let goOn = false;
    try {
      await this.wait(wait);
      if (this.closed || !this.stillActive(e.user.id, chatId, goal) || this.d.ai.chatRunning(chatId) || this.d.ai.chatHolder(chatId) !== RUNNER) return;
      if (calls.some((c) => !c.refused) || this.items(chatId).length) goOn = true;
      else {
        const sent = this.d.ai.regenerate(this.freshUser(e.user.id), e.answerId);
        this.drain(sent.stream);
      }
    } catch (err) {
      const text = err instanceof HttpError ? err.message : 'Interner Fehler';
      if (!(err instanceof HttpError)) this.d.ai.log('chat runner: could not try again', err);
      if (this.stillActive(e.user.id, chatId, goal)) this.setStatus(chatId, 'paused', text);
    } finally {
      this.free(chatId);
    }
    if (goOn) await this.next(e.user, chatId);
  }

  /** The user as he is now when the server may answer for him on its own (S-86); else 403 with the reason. */
  private freshUser(userId: string): UserDTO {
    const user = this.d.users.get(userId);
    const why = autoRunDenied(this.d.ai, user);
    if (why) throw forbidden(why);
    return user!;
  }

  /**
   * Starts what comes next in the chat when nothing runs there: the first queued question (unless held), else the
   * next turn of an active goal. `direct`: called by the user (set or resume a goal) – errors go back to him. Before
   * each turn the rights are read anew (S-86): Ask AI off, the user disabled or without "ai.use" → the queue holds,
   * the goal pauses with the reason.
   */
  private async next(user: UserDTO, chatId: string, direct = false): Promise<void> {
    if (this.closed || this.active(chatId)) return;
    if (!this.d.db.get('SELECT 1 FROM ai_chats WHERE id = ? AND user_id = ?', chatId, user.id)) return;
    const item = this.held(chatId) ? undefined : this.items(chatId)[0];
    // Goals switched off by the admin: an active one waits (paused) instead of staying "active" with nothing driving it.
    if (!item && !this.goalsOn && this.goalRow(chatId)?.status === 'active') return this.setStatus(chatId, 'paused', 'Ziele sind deaktiviert');
    const goal = item ? null : this.activeGoal(user.id, chatId);
    if (!item && !goal) return;
    if (goal) {
      // 2.25.1 (D2): the check of the last round is still due (paused during it, a restart): it goes first.
      const pl = this.planRow(chatId);
      if (pl?.pending_answer) {
        if (this.checking.has(chatId)) return;
        if (this.d.db.get("SELECT 1 FROM ai_messages WHERE id = ? AND chat_id = ? AND status = 'done'", pl.pending_answer, chatId)) {
          // The check is a request for the user, too (S-86): rights read anew.
          const why = autoRunDenied(this.d.ai, this.d.users.get(user.id));
          if (why) {
            this.setStatus(chatId, 'paused', why);
            if (direct) throw forbidden(why);
            return;
          }
          // In the background: resuming answers at once, the bar shows the check (`notice`).
          void this.afterRound(user, chatId, pl.pending_answer, goal, !!pl.pending_noted).catch((err) => this.d.ai.log('chat runner: round check failed', err));
          return;
        }
        this.patchPlan(chatId, { pending_answer: '', pending_noted: 0 });
      }
    }
    if (goal && goal.turns_used >= goal.max_turns) return this.setStatus(chatId, 'budget');
    if (!this.claim(chatId)) return;
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          const fresh = this.freshUser(user.id);
          if (item) {
            // Gone meanwhile (deleted by the user): the next one.
            if (!this.d.db.get('SELECT 1 FROM ai_chat_queue WHERE id = ?', item.id)) break;
            this.sending.add(item.id);
            try {
              await this.start(fresh, chatId, item.content, parseJson<RunExtras>(item.extras_json, { attachments: [] }), { auto: { kind: 'queue' } });
            } finally {
              this.sending.delete(item.id);
            }
            this.d.db.run('DELETE FROM ai_chat_queue WHERE id = ?', item.id);
            this.d.ai.events?.queue(chatId);
          } else if (goal) {
            const turn = goal.turns_used + 1;
            const options = parseJson<Partial<RunExtras>>(this.d.db.get<{ options_json: string }>('SELECT options_json FROM ai_chat_goal_options WHERE chat_id = ?', chatId)?.options_json, {});
            // The model the goal was set with may be withdrawn meanwhile (2.25.1, Prüfbericht 5-A): it paused, and after
            // choosing another model in the chat "Fortsetzen" paused again at once. The rounds go on with the chat's model.
            if (options.modelId && !this.d.ai.modelName(fresh, options.modelId)) {
              delete options.modelId;
              this.d.db.run('UPDATE ai_chat_goal_options SET options_json = ? WHERE chat_id = ?', JSON.stringify(options), chatId);
            }
            // 2.25.1 (D2): the round works on a focus of the plan (the one cut off before, else the next open one; the
            // first round plans – its item gets the model's first focus via goal_plan).
            const generic = turn === 1 ? 'Ziel planen und beginnen' : 'Weiter am Ziel';
            const round = startRound(planItems(this.planRow(chatId)), turn, generic);
            this.patchPlan(chatId, { plan_json: JSON.stringify(round.plan) });
            // Only a real focus goes with the question (not the placeholder of a round without plan and check).
            const focus = turn === 1 || round.focus === generic ? '' : round.focus;
            await this.start(fresh, chatId, turn === 1 ? goal.goal : goalContinueText(goal.goal, turn, goal.max_turns, focus), options, { auto: { kind: 'goal', turn, max: goal.max_turns, ...(focus ? { focus } : {}) } });
            // Only the goal this turn was for: one set anew meanwhile keeps its count (created_at changes with it).
            this.d.db.run('UPDATE ai_chat_goals SET turns_used = ?, updated_at = ? WHERE chat_id = ? AND created_at = ? AND turns_used = ?', turn, now(), chatId, goal.created_at, goal.turns_used);
            this.d.ai.events?.goal(chatId);
          }
          return;
        } catch (e) {
          const limited = e instanceof HttpError && e.status === 429;
          if (limited && !direct && attempt < this.retryMs.length && !this.closed) {
            await this.wait(this.retryMs[attempt]);
            // The chat is gone, or something else started meanwhile (its end comes back here).
            if (this.closed || this.d.ai.chatRunning(chatId) || this.d.ai.chatHolder(chatId) !== RUNNER || !this.d.db.get('SELECT 1 FROM ai_chats WHERE id = ?', chatId)) return;
            continue;
          }
          const text = e instanceof HttpError ? e.message : 'Interner Fehler';
          if (!(e instanceof HttpError)) this.d.ai.log('chat runner: could not send', e);
          if (!this.d.db.get('SELECT 1 FROM ai_chats WHERE id = ?', chatId)) return;
          // The queue holds; an active goal pauses with the reason (else it would stay "active" with nothing driving it).
          if (item) this.hold(chatId, true);
          if (this.activeGoal(user.id, chatId)) this.setStatus(chatId, 'paused', text);
          if (direct) throw e;
          // Nobody watched this send: the chat list shows that it failed (2.25.1, D1).
          this.d.ai.chatAlert(chatId, text, e);
          return;
        }
      }
    } finally {
      this.free(chatId);
    }
    // A removed question: the next one.
    await this.next(user, chatId, direct);
  }
}
