// Remembered OKs for tool calls: "Immer erlauben" per user and "In diesem Chat" per chat, with readable labels.
import type { AiToolGrantDTO, UserDTO } from '@vault/shared';
import { now, type Database } from '../../db.js';
import { storableGrant, type ToolSource } from './tools.js';

type GrantRow = { source: string; tool: string; created_at: string };

export class ToolGrants {
  constructor(
    private db: Database,
    private toolSources: ToolSource[],
  ) {}

  has(userId: string, source: string, tool: string, chatId?: string): boolean {
    if (this.db.get('SELECT 1 FROM ai_tool_grants WHERE user_id = ? AND source = ? AND tool = ?', userId, source, tool)) return true;
    return !!chatId && !!this.db.get('SELECT 1 FROM ai_chat_tool_grants WHERE chat_id = ? AND source = ? AND tool = ?', chatId, source, tool);
  }

  /** Stores the user's decision when it is meant to last ("always", or "in this chat": gone with the chat). */
  remember(outcome: string, userId: string, chatId: string, source: string, grant: string) {
    // A key naming an unknown vault (`…:?name`) is never remembered: the OK counts for this call only.
    if (outcome === 'always' && storableGrant(grant)) this.db.run('INSERT OR IGNORE INTO ai_tool_grants (user_id, source, tool, created_at) VALUES (?, ?, ?, ?)', userId, source, grant, now());
    if (outcome === 'chat' && storableGrant(grant)) this.db.run('INSERT OR IGNORE INTO ai_chat_tool_grants (chat_id, source, tool, created_at) VALUES (?, ?, ?, ?)', chatId, source, grant, now());
  }

  /** "Allowed in this chat" (the chat's settings show them, with a way back). */
  inChat(user: UserDTO, chatId: string): AiToolGrantDTO[] {
    return this.db.all<GrantRow>('SELECT source, tool, created_at FROM ai_chat_tool_grants WHERE chat_id = ? ORDER BY created_at DESC', chatId).map((g) => this.dto(user, g));
  }

  revokeInChat(chatId: string, source?: string, tool?: string) {
    if (source && tool) this.db.run('DELETE FROM ai_chat_tool_grants WHERE chat_id = ? AND source = ? AND tool = ?', chatId, source, tool);
    else this.db.run('DELETE FROM ai_chat_tool_grants WHERE chat_id = ?', chatId);
  }

  /** Tools the user allowed for good ("Immer erlauben"). */
  list(user: UserDTO): AiToolGrantDTO[] {
    return this.db.all<GrantRow>('SELECT source, tool, created_at FROM ai_tool_grants WHERE user_id = ? ORDER BY created_at DESC', user.id).map((g) => this.dto(user, g));
  }

  /** Withdraws "always allow" (one tool, or all of the user's when `tool` is missing). */
  revoke(userId: string, source?: string, tool?: string) {
    if (source && tool) this.db.run('DELETE FROM ai_tool_grants WHERE user_id = ? AND source = ? AND tool = ?', userId, source, tool);
    else this.db.run('DELETE FROM ai_tool_grants WHERE user_id = ?', userId);
  }

  /** A stored grant for the lists, with a readable label from its tool source (N-4: vault ids as names). */
  private dto(user: UserDTO, g: GrantRow): AiToolGrantDTO {
    let label: AiToolGrantDTO['labelText'];
    for (const source of this.toolSources) {
      try {
        label = source.grantLabel?.(user, g.source, g.tool);
      } catch {
        label = undefined;
      }
      if (label) break;
    }
    return {
      source: g.source,
      sourceName: this.sourceName(g.source),
      tool: g.tool,
      createdAt: g.created_at,
      ...(label ? { label: label.text.replace(/\{(\w+)\}/g, (all, k: string) => label.vars?.[k] ?? all), labelText: label } : {}),
    };
  }

  /** Shown name of a tool source. */
  private sourceName(source: string): string {
    if (source === 'skills') return 'Skills';
    if (source === 'code') return 'Sandbox';
    if (source === 'vault') return 'Notizen';
    if (source === 'images') return 'Bilder';
    if (source.startsWith('mcp:')) return this.db.get<{ name: string }>('SELECT name FROM ai_mcp_servers WHERE id = ?', source.slice(4))?.name ?? 'MCP';
    return source;
  }
}
