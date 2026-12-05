import { createHash } from 'node:crypto';
import type { AiAskOptions, AiAttachment, AiMcpApp, AiMessageExtra, AiPendingApproval, AiStreamEvent, AiToolCode, AiToolDecision, AiToolGrantLabel, AiToolNote, AiToolStep, UserDTO } from '@vault/shared';
import type { ToolDef } from './providers.js';

/**
 * Tools the model may call during an answer (2.14): the web search, skills and the tools of MCP servers. Each
 * source contributes entries for one request; the loop in `AiService.generate` runs them, asks the user first
 * where needed (approval card) and shows each call as a step of the answer.
 */

/** Whether "always allow" / "in this chat" may remember a grant key: never for one naming something unknown. */
export const storableGrant = (key: string): boolean => !/[:>]\?/.test(key);

/** What a tool gives back to the model. */
export interface ToolResult {
  text: string;
  isError?: boolean;
  /** Pictures for models that can see (MCP image content). */
  images?: { mime: string; base64: string }[];
  /** Short line for the step in the answer ("3 Treffer", "Angelegt: …"). */
  summary?: string;
  /**
   * Files made by the call (a script's outputs): attached to the answer for download. With `path` (a file of the
   * chat's workspace, 2.23.0) it is provisional: the same path in the same answer replaces the earlier attachment.
   */
  files?: { name: string; data: Buffer; path?: string }[];
  /**
   * `show_files` (2.23.0): the workspace files that stay under the answer; the other provisional ones (with `path`)
   * are taken off the answer (they stay in the workspace).
   */
  show?: { path: string; data: Buffer }[];
  /** What code printed, for the step (shortened). */
  output?: string;
  /** Notes found or read (vault tools), shown as links with the step. */
  notes?: AiToolNote[];
  /** Files the tool stored itself (pictures it made, 2.17.0): attached to the answer as they are. */
  attached?: AiAttachment[];
  /** The tool's interactive view (MCP Apps, 2.20): kept with the step. */
  app?: AiMcpApp;
}

/** Whether a call runs right away, waits for the user's OK, or is turned down. */
export type ToolApproval = 'auto' | 'ask' | 'never';

export interface ToolRunContext {
  user: UserDTO;
  chatId: string;
  messageId: string;
  signal: AbortSignal;
  extra: AiMessageExtra;
  /** Characters still free in the context window (Infinity without a set length). */
  room: number;
  /** 2.32 (F): updates the call's own step while it runs (a helper's steps); yields the event for the views. */
  progress?: (patch: Partial<AiToolStep>) => Generator<AiStreamEvent>;
  /** 2.32 (F): the call runs inside a helper (its name): no helpers of its own. */
  helper?: string;
}

export interface ToolEntry {
  /** Name as the model sees it: unique within the request, `[a-zA-Z0-9_-]{1,64}`. */
  name: string;
  /** Where it comes from: `web`, `skills`, `mcp:<server id>`. "Always allow" is stored per source and tool. */
  source: string;
  /** Shown with the call ("Websuche", the MCP server's name). */
  sourceName: string;
  /** The tool's own name at its source. */
  tool: string;
  description: string;
  parameters: Record<string, unknown>;
  approval: ToolApproval;
  /** Its source marks it as destructive (MCP `destructiveHint`): a spoken yes does not allow it (live mode, R-15). */
  destructive?: boolean;
  /** Its source marks it as only reading (MCP `readOnlyHint`): picked for new scheduled tasks (2.22). */
  readOnly?: boolean;
  /** Figure of the status galaxy while it runs (`run`: executes code). */
  mode: 'search' | 'tool' | 'run';
  /** Own time limit (MCP server setting); else `settings.tools.timeoutSec`. */
  timeoutMs?: number;
  /**
   * What "always allow" remembers for a call (default: the tool; scripts: per skill). A part naming something
   * unknown starts with `?` after `:` or `>` (`note_write:?name`); such keys are never stored (`storableGrant`).
   */
  grantKey?: (args: Record<string, unknown>) => string;
  /** The code a call runs (shown on the approval card and with the step instead of the arguments). */
  codeOf?: (args: Record<string, unknown>) => AiToolCode | undefined;
  /**
   * Checked before the user is asked (2.18.2, Q-130): a call that cannot work (no write access to the vault) fails at
   * once with this result instead of showing an approval card that fails after "Erlauben".
   */
  precheck?: (args: Record<string, unknown>) => ToolResult | null;
  /** More for the approval card (a note to write, a vault to create; may resolve paths first). */
  cardOf?: (args: Record<string, unknown>) => Pick<AiPendingApproval, 'note' | 'newVault' | 'change' | 'schedule' | 'course' | 'areas'> | Promise<Pick<AiPendingApproval, 'note' | 'newVault' | 'change' | 'schedule' | 'course' | 'areas'>>;
  /** Runs the call; status events may be yielded on the way. */
  run(args: Record<string, unknown>, ctx: ToolRunContext): AsyncGenerator<AiStreamEvent, ToolResult>;
}

export interface ToolSourceContext {
  user: UserDTO;
  chatId: string;
  options: AiAskOptions;
  /** Skills called in this conversation (/name) or preset by its folder: their files stay readable. */
  skills?: string[];
}

/** What a source offers for one request: its tools and, optionally, a paragraph for the system prompt. */
export interface ToolOffer {
  tools: ToolEntry[];
  hint?: string | null;
}

/** A provider of tools for one request (registered at `AiService.toolSources`). */
export interface ToolSource {
  tools(ctx: ToolSourceContext): Promise<ToolOffer> | ToolOffer;
  /** Readable form of one of its "always allow" keys for the user's list (N-4); undefined when not its key. */
  grantLabel?(user: UserDTO, source: string, key: string): AiToolGrantLabel | undefined;
}

const NAME_MAX = 64;

/**
 * A tool name every provider accepts (OpenAI: `^[a-zA-Z0-9_-]{1,64}$`): other characters become `_`, a name that is
 * too long or already taken gets a short hash of its full form instead of its end.
 */
export function toolName(full: string, taken: Set<string>): string {
  let name = full.replace(/[^a-zA-Z0-9_-]/g, '_').replace(/_+/g, '_') || 'tool';
  if (name.length > NAME_MAX || taken.has(name)) {
    const hash = createHash('sha256').update(full).digest('hex').slice(0, 6);
    name = `${name.slice(0, NAME_MAX - 7)}_${hash}`;
    for (let i = 2; taken.has(name); i++) name = `${name.slice(0, NAME_MAX - 7 - String(i).length)}${i}_${hash}`;
  }
  taken.add(name);
  return name;
}

/** The definition sent to the provider. */
export const toolDef = (e: ToolEntry): ToolDef => ({ name: e.name, description: e.description, parameters: e.parameters });

/** Arguments of a call, short and readable (approval card, steps). */
export function argsPreview(args: Record<string, unknown>, max = 2000): string {
  let s: string;
  try {
    s = JSON.stringify(args, null, 2);
  } catch {
    s = String(args);
  }
  return s.length > max ? `${s.slice(0, max)} …` : s;
}

/** A tool result cut to the room left in the context window (never more than `max` characters). */
export function fitResult(text: string, room: number, max = 20_000): string {
  const limit = Math.max(500, Math.min(max, Number.isFinite(room) ? Math.floor(room * 0.8) : max));
  return text.length > limit ? `${text.slice(0, limit)}\n\n[… gekürzt, ${text.length - limit} Zeichen weggelassen]` : text;
}

/** How a wait for the user's OK ended. */
export type ApprovalOutcome = AiToolDecision | 'timeout' | 'aborted';

/** Tool calls waiting for the user's OK, by answer (one at a time per answer). */
export class ToolApprovals {
  private waiting = new Map<string, { userId: string; callId: string; finish: (o: ApprovalOutcome) => void }>();

  /** Resolves with the user's decision, or `timeout` / `aborted` (stop, client gone with the answer). */
  wait(messageId: string, userId: string, callId: string, signal: AbortSignal, timeoutMs: number): Promise<ApprovalOutcome> {
    return new Promise((resolve) => {
      const finish = (o: ApprovalOutcome) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        if (this.waiting.get(messageId)?.callId === callId) this.waiting.delete(messageId);
        resolve(o);
      };
      const onAbort = () => finish('aborted');
      const timer = setTimeout(() => finish('timeout'), timeoutMs);
      signal.addEventListener('abort', onAbort, { once: true });
      this.waiting.set(messageId, { userId, callId, finish });
      if (signal.aborted) onAbort();
    });
  }

  /** The user decided; false when nothing of theirs waits for this call. */
  decide(userId: string, messageId: string, callId: string, decision: AiToolDecision): boolean {
    const w = this.waiting.get(messageId);
    if (!w || w.userId !== userId || w.callId !== callId) return false;
    w.finish(decision);
    return true;
  }
}
