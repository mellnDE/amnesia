import { randomBytes } from 'node:crypto';
import { MCP_APP_LIMITS, type AiMcpApp, type AiMcpAppContext, type AiMcpAppResult, type AiMessageExtra, type AiPendingApproval, type AiStep, type AiToolDecision, type UserDTO } from '@vault/shared';
import { now, type Database } from '../../db.js';
import { badRequest, forbidden, HttpError, notFound } from '../../errors.js';
import { parseJson } from './ai-util.js';
import type { ToolGrants } from './grants.js';
import type { McpService } from './mcp.js';
import { argsPreview } from './tools.js';

/**
 * Host side of MCP Apps on the server (2.20): what a view of a tool call may ask for besides showing itself.
 * - `tools/call`: only tools of the same MCP server, with `app` in their visibility, switched on for the user; the
 *   same approval rules as calls of the model (admin rule, the user's own rule, "always" / "in this chat" grants). A
 *   call that needs the user's OK first returns an approval card with a one-time nonce bound to the exact arguments;
 *   only the answer to that card (a click in the chat, outside of the view) runs it.
 * - `ui/update-model-context`: kept per tool step in `extra.mcpAppContext` (small, data only) for the next question.
 */

/** An approval card for a call of a view waits this long. */
const NONCE_MS = 10 * 60_000;

export type McpAppToolAnswer = { result: AiMcpAppResult } | { approval: AiPendingApproval & { nonce: string } } | { denied: true };

interface Waiting {
  userId: string;
  messageId: string;
  callId: string;
  name: string;
  args: string;
  expires: number;
}

export class McpAppHost {
  private waiting = new Map<string, Waiting>();
  /** Calls of the views of one answer in the last minute. */
  private calls = new Map<string, number[]>();

  constructor(
    private o: {
      db: Database;
      mcp: McpService;
      grants: ToolGrants;
      patchExtra: (messageId: string, patch: Partial<AiMessageExtra>) => void;
    },
  ) {}

  /** The tool step with a view of an answer of the user (else 404). */
  private step(userId: string, messageId: string, callId: string): { chatId: string; extra: AiMessageExtra; app: AiMcpApp; serverId: string } {
    const m = this.o.db.get<{ role: string; extra_json: string; chat_id: string; user_id: string }>(
      'SELECT m.role, m.extra_json, m.chat_id, c.user_id FROM ai_messages m JOIN ai_chats c ON c.id = m.chat_id WHERE m.id = ?',
      messageId,
    );
    if (!m || m.user_id !== userId || m.role !== 'assistant') throw notFound('Nachricht nicht gefunden');
    const extra = parseJson<AiMessageExtra>(m.extra_json, {});
    const step = (extra.steps ?? []).find((s: AiStep) => s.kind === 'tool' && s.id === callId);
    if (!step || step.kind !== 'tool' || !step.app || !step.source.startsWith('mcp:')) throw notFound('Diese App gibt es nicht mehr');
    return { chatId: m.chat_id, extra, app: step.app, serverId: step.source.slice(4) };
  }

  /** A view calls a tool of its server. */
  async callTool(
    user: UserDTO,
    messageId: string,
    callId: string,
    input: { name: string; arguments: Record<string, unknown>; approval?: { nonce: string; decision: AiToolDecision } },
    signal: AbortSignal,
  ): Promise<McpAppToolAnswer> {
    const { chatId, serverId } = this.step(user.id, messageId, callId);
    const args = input.arguments ?? {};
    const argsJson = JSON.stringify(args);
    if (argsJson.length > MCP_APP_LIMITS.input) throw badRequest('Die Argumente sind zu groß');
    const { r, tool } = await this.o.mcp.appTool(user, serverId, input.name);
    if (tool.approval === 'never') throw forbidden('Dieses Werkzeug ist gesperrt');
    const source = `mcp:${serverId}`;
    if (input.approval) {
      const w = this.waiting.get(input.approval.nonce);
      this.waiting.delete(input.approval.nonce);
      if (!w || w.expires < Date.now() || w.userId !== user.id || w.messageId !== messageId || w.callId !== callId || w.name !== input.name || w.args !== argsJson)
        throw badRequest('Diese Freigabe gilt nicht (mehr)');
      if (input.approval.decision === 'deny') return { denied: true };
      this.o.grants.remember(input.approval.decision, user.id, chatId, source, input.name);
    } else if (tool.approval === 'ask' && !this.o.grants.has(user.id, source, input.name, chatId)) {
      this.sweep();
      const nonce = randomBytes(18).toString('base64url');
      this.waiting.set(nonce, { userId: user.id, messageId, callId, name: input.name, args: argsJson, expires: Date.now() + NONCE_MS });
      return {
        approval: {
          id: `${callId}:app`,
          source,
          sourceName: r.name,
          tool: input.name,
          description: (tool.title ? `${tool.title}: ${tool.description}` : tool.description).slice(0, 500),
          args: argsPreview(args),
          ...(tool.destructive ? { destructive: true } : {}),
          nonce,
        },
      };
    }
    this.limit(messageId);
    return { result: await this.o.mcp.runAppTool(r, user, input.name, args, AbortSignal.any([signal, AbortSignal.timeout(r.timeout_ms * 10)])) };
  }

  /** Keeps (or removes) what a view set as model context. */
  setContext(user: UserDTO, messageId: string, callId: string, value: { content?: unknown[]; structuredContent?: Record<string, unknown> } | null): Record<string, AiMcpAppContext> {
    const { extra } = this.step(user.id, messageId, callId);
    const all = { ...(extra.mcpAppContext ?? {}) };
    if (value && (value.content?.length || value.structuredContent))
      all[callId] = { ...(value.content?.length ? { content: value.content } : {}), ...(value.structuredContent ? { structuredContent: value.structuredContent } : {}), at: now() };
    else delete all[callId];
    // All views of one answer together stay small (each one alone is checked by the schema).
    if (JSON.stringify(all).length > MCP_APP_LIMITS.context * 4) throw badRequest('Der Kontext der Apps ist zu groß');
    this.o.patchExtra(messageId, { mcpAppContext: all });
    return all;
  }

  private limit(messageId: string) {
    const t = Date.now();
    const list = (this.calls.get(messageId) ?? []).filter((x) => t - x < 60_000);
    if (list.length >= MCP_APP_LIMITS.callsPerMinute) throw new HttpError(429, 'rate_limited', 'Zu viele Aufrufe der App, bitte kurz warten');
    list.push(t);
    this.calls.set(messageId, list);
    if (this.calls.size > 500) this.calls.delete(this.calls.keys().next().value!);
  }

  private sweep() {
    const t = Date.now();
    for (const [k, w] of this.waiting) if (w.expires < t) this.waiting.delete(k);
    if (this.waiting.size > 1000) this.waiting.delete(this.waiting.keys().next().value!);
  }
}
