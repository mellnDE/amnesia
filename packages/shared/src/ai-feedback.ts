import { z } from 'zod';
import { aiNoteContextSchema } from './ai-context.js';
import { aiNoteRefSchema, AI_NOTE_REFS_MAX } from './ai-knowledge.js';

/*
 * 2.19 (KI-C): ratings of answers (thumbs up/down, K12), comparing two models side by side (arena, K11) and the fill
 * of the context window shown at the input (K7). Own module: `ai.ts` only imports the types from here.
 */

const id = z.string().min(1).max(64);

/* ---------------- ratings (K12) ---------------- */

/** Reasons offered for "thumbs down" (chips; the labels are translated in the client). */
export const AI_FEEDBACK_REASONS = ['wrong', 'long', 'short', 'notes', 'language'] as const;
export type AiFeedbackReason = (typeof AI_FEEDBACK_REASONS)[number];
/** Longest free text of a rating. */
export const AI_FEEDBACK_COMMENT_MAX = 1000;

/** The user's rating of an answer (one per answer; changed or removed at any time). */
export interface AiFeedback {
  rating: 1 | -1;
  /** Only with "down". */
  reasons: AiFeedbackReason[];
  comment?: string;
  /** Set by the choice in a comparison (arena), not by the thumbs. */
  source?: 'arena';
}

export const aiFeedbackSchema = z.object({
  rating: z.union([z.literal(1), z.literal(-1)]),
  reasons: z.array(z.enum(AI_FEEDBACK_REASONS)).max(AI_FEEDBACK_REASONS.length).optional(),
  comment: z.string().max(AI_FEEDBACK_COMMENT_MAX).optional(),
});
export type AiFeedbackInput = z.infer<typeof aiFeedbackSchema>;

/** Ratings per model for the admin's statistics (numbers only, never the texts). */
export interface AiFeedbackStats {
  byModel: { key: string; label: string; up: number; down: number; arena: number }[];
  /** How often each reason was given with "down" (most frequent first). */
  reasons: { reason: AiFeedbackReason; count: number }[];
  /** Ratings in the period (up + down). */
  total: number;
}

/* ---------------- comparing two models (K11) ---------------- */

/**
 * Kept on the second answer of a comparison: `pair` is the first answer (the same question's sibling). Until one is
 * picked the chat shows both side by side; `picked` is the chosen answer's id, `tie` (both good) or `bad` (both bad).
 */
export interface AiArena {
  pair: string;
  picked?: string;
}

export const AI_ARENA_VERDICTS = ['this', 'tie', 'bad'] as const;
export const aiArenaPickSchema = z.object({ verdict: z.enum(AI_ARENA_VERDICTS) });

/**
 * The comparison an answer belongs to, as the second answer that carries it. An answer can be in two (A|B, B picked,
 * then B|C): an open one wins, where it is the first (newest such) before its own; else the newest decided one.
 */
export function arenaSecond<M extends { id: string; parentId: string | null; extra: { arena?: AiArena } }>(messages: M[], message: M): M | undefined {
  const asFirst = messages.filter((m) => m.extra.arena?.pair === message.id && m.parentId === message.parentId);
  const own = message.extra.arena ? message : undefined;
  const open = (m: M | undefined) => !!m && !m.extra.arena!.picked;
  return asFirst.filter(open).at(-1) ?? (open(own) ? own : undefined) ?? asFirst.at(-1) ?? own;
}

/** What the client needs to show a comparison: the two answers (older first) and whether it is still open. */
export function arenaPair<M extends { id: string; parentId: string | null; role: string; extra: { arena?: AiArena } }>(messages: M[], message: M): { left: M; right: M; second: M; open: boolean } | null {
  if (message.role !== 'assistant') return null;
  const second = arenaSecond(messages, message);
  if (!second?.extra.arena) return null;
  const first = second === message ? messages.find((m) => m.id === second.extra.arena!.pair) : message;
  if (!first || first.parentId !== second.parentId) return null;
  return { left: first, right: second, second, open: !second.extra.arena.picked };
}

/* ---------------- context window (K7) ---------------- */

/** Asks for the estimate of the next question's context (`POST /ai/context`). */
export const aiContextQuerySchema = z.object({
  chatId: id.nullable().optional(),
  /** Where the question will hang (default: the chat's visible leaf). */
  parentId: id.nullable().optional(),
  modelId: id.optional(),
  attachments: z.array(id).max(20).optional(),
  /** The note the question will be about (AI panel). */
  context: aiNoteContextSchema.optional(),
  /** Notes and folders picked as context (the chips, K1): read like when sending, protected ones left out. */
  notes: z.array(aiNoteRefSchema).max(AI_NOTE_REFS_MAX).optional(),
  /** A chat not created yet: the settings chosen for it (chat settings before the first message). */
  draft: z
    .object({
      systemPrompt: z.string().max(20_000).optional(),
      /** The folder page: the chat will start there (its instructions count). */
      folderId: id.optional(),
      contextLength: z.number().int().min(256).max(10_000_000).nullable().optional(),
      maxTokens: z.number().int().min(1).max(1_000_000).nullable().optional(),
    })
    .optional(),
});
export type AiContextQuery = z.infer<typeof aiContextQuerySchema>;

/**
 * The request of the next answer as the server would build it, in characters (about 4 per token, like the budget of
 * `buildRequest`). `contextLength` null: no known window (the ring stays hidden).
 */
export interface AiContextUsage {
  contextLength: number | null;
  /** Max. tokens of the answer (null: the server keeps 1024 free). */
  maxTokens: number | null;
  /** System prompt (settings, model, user, chat, memory). */
  system: number;
  /** The conversation before the question, oldest first (what each message costs, pictures included). */
  history: { role: 'user' | 'assistant'; chars: number }[];
  /** What goes with the new question besides its text: attachments, the open note, the picked notes (K1). */
  attached: number;
  /** `contextLength` is no setting, only what the model offers: the server sends everything, nothing is cut (B-22). */
  notCut?: boolean;
  /** `contextLength` is a start value; the model has not reported its real window yet. */
  estimated?: boolean;
  /**
   * Measured with the last answer of this model (2.21): tokens beyond the estimate (tools, the provider's prompt,
   * knowledge) and what that answer's last call held in all.
   */
  measured?: { overhead: number; context: number };
}

/** Characters per token of the estimate (as the server's budget). */
export const CHARS_PER_TOKEN = 4;

export interface AiContextFill {
  /** Tokens sent (system, kept history, question). */
  used: number;
  limit: number;
  /** 0…1 of the window. */
  share: number;
  /** Older messages that will not fit any more (the server leaves them out, Q-82). */
  trimmed: number;
  /** Tokens per part: system prompt, attachments and notes, conversation (kept messages), the typed text. */
  parts: { system: number; attached: number; history: number; input: number; tools?: number };
  /** Messages of the conversation that go along. */
  messages: number;
  /**
   * Tokens the whole conversation (also the messages left out) and the room kept for the answer would take: more
   * than the window once messages drop out (B-7, what the full ring stands for).
   */
  needed: number;
  level: 'ok' | 'warn' | 'full';
  /** The window is not set (B-22): nothing is trimmed, the share may pass 100 %. */
  notCut?: boolean;
  /** … and it is only a start value, not reported by the model. */
  estimated?: boolean;
}

/**
 * The fill of the context window with `inputChars` typed: the same cut as `buildRequest` (newest messages within
 * (window − answer) × 4 − system; the newest question always; the conversation starts with a question).
 */
export function contextFill(u: AiContextUsage, inputChars: number): AiContextFill | null {
  if (!u.contextLength) return null;
  const question = u.attached + inputChars;
  const all = [...u.history.map((m) => ({ role: m.role, chars: m.chars, history: true })), { role: 'user' as const, chars: question, history: false }];
  const room = Math.max(512, u.contextLength - (u.maxTokens ?? 1024));
  // Without a set window the server sends everything (`buildRequest`): the ring must not pretend to cut (B-22).
  const budget = u.notCut ? Infinity : room * CHARS_PER_TOKEN - u.system;
  let used = 0;
  let from = all.length;
  while (from > 0) {
    const cost = all[from - 1].chars;
    if (used + cost > budget && from < all.length) break;
    used += cost;
    from--;
  }
  const kept = all.slice(from);
  // Nothing is cut without a set window: also not an answer the kept history happens to start with.
  while (!u.notCut && kept.length > 1 && kept[0].role !== 'user') kept.shift();
  const trimmed = all.length - kept.length;
  const historyChars = kept.filter((m) => m.history).reduce((n, m) => n + m.chars, 0);
  const tok = (chars: number) => Math.ceil(chars / CHARS_PER_TOKEN);
  const parts = { system: tok(u.system), attached: tok(u.attached), history: tok(historyChars), input: tok(inputChars), ...(u.measured?.overhead ? { tools: u.measured.overhead } : {}) };
  const usedTokens = parts.system + parts.attached + parts.history + parts.input + (parts.tools ?? 0);
  const share = usedTokens / u.contextLength;
  const allHistory = u.history.reduce((n, m) => n + m.chars, 0);
  const needed = parts.system + parts.attached + tok(allHistory) + parts.input + (parts.tools ?? 0) + Math.max(0, u.contextLength - room);
  return {
    used: usedTokens,
    limit: u.contextLength,
    share,
    trimmed,
    parts,
    messages: kept.filter((m) => m.history).length,
    needed,
    level: trimmed > 0 || share >= 0.95 ? 'full' : share >= 0.8 ? 'warn' : 'ok',
    ...(u.notCut ? { notCut: true } : {}),
    ...(u.estimated ? { estimated: true } : {}),
  };
}
