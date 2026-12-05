import { toolFamilyOf, type AiAskOptions, type AiToolFamily, type AiToolSwitches } from '@vault/shared';
import type { Database } from '../../db.js';
import { GroupPolicies } from '../group-policies.js';
import type { ToolEntry } from './tools.js';

/**
 * Tool families of groups (2.25): what a user's groups allow, applied on the server for every answer – chats, goals,
 * queued questions, scheduled runs, live mode and the catalog of scheduled tasks. The admin's global switches stay the
 * upper bound (they are checked where the tools are made); this only takes away.
 */
export function toolAllowed(db: Database, userId: string, entry: Pick<ToolEntry, 'source' | 'tool'>): boolean {
  const policies = GroupPolicies.for(db);
  // A skill's script is Python in the sandbox (R3-AV03): with an own skill it would be any code, so it needs "Code" too.
  if (entry.source === 'skills' && entry.tool === 'run_skill_script' && !policies.allows(userId, 'code')) return false;
  return policies.allows(userId, toolFamilyOf(entry.source, entry.tool));
}

export function familyAllowed(db: Database, userId: string, family: AiToolFamily): boolean {
  return GroupPolicies.for(db).allows(userId, family);
}

/**
 * The options of a question without what the user's groups do not allow: switches off, web search and the vault
 * search before the answer off, no MCP servers, no skills. Unchanged (same object) when everything is allowed.
 */
export function restrictOptions(db: Database, userId: string, options: AiAskOptions): AiAskOptions {
  const blocked = GroupPolicies.for(db).blocked(userId);
  if (!blocked.length) return options;
  const off = new Set<AiToolFamily>(blocked);
  const o: AiAskOptions = { ...options };
  const tools = { ...(o.tools ?? {}) } as Record<string, boolean>;
  for (const key of ['code', 'vault', 'vaultWrite', 'skills', 'images', 'ui', 'apps', 'files'] as const) if (off.has(key)) tools[key] = false;
  o.tools = tools as AiToolSwitches;
  if (off.has('web')) delete o.webSearch;
  if (off.has('vault')) {
    delete o.vaultKnowledge;
    delete o.vaultScope;
  }
  if (off.has('mcp')) o.mcp = [];
  if (off.has('skills')) delete o.skills;
  return o;
}
