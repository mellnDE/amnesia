import type { AiChatDTO, AiClientConfig, AiEffort, AiToolSwitches } from '@vault/shared';

/** What the input is set to: thinking, level, web search and the tool switches (2.14.0: kept per chat). */
export interface Composer {
  think: boolean | null;
  effort: AiEffort | null;
  webSearch: boolean;
  mcpOverride: Record<string, boolean>;
  toolsOverride: AiToolSwitches;
}

/**
 * The input of a chat as its last question was sent (along the shown branch): opened again later (or after a reload),
 * it starts with the same thinking, level, web search and tools – not with the defaults.
 */
export function composerFromChat(chat: Pick<AiChatDTO, 'messages' | 'currentLeafId'>, config: Pick<AiClientConfig, 'webSearch' | 'mcp'> | null): Composer | null {
  const byId = new Map(chat.messages.map((m) => [m.id, m]));
  for (let m = chat.currentLeafId ? byId.get(chat.currentLeafId) : chat.messages.at(-1); m; m = m.parentId ? byId.get(m.parentId) : undefined) {
    if (m.role !== 'user' || !m.extra.options) continue;
    const o = m.extra.options;
    return {
      think: typeof o.think === 'boolean' ? o.think : null,
      effort: o.effort ?? null,
      webSearch: !!o.webSearch && !!config?.webSearch,
      mcpOverride: o.mcp ? Object.fromEntries((config?.mcp?.servers ?? []).map((s) => [s.id, o.mcp!.includes(s.id)])) : {},
      toolsOverride: o.tools ?? {},
    };
  }
  return null;
}

