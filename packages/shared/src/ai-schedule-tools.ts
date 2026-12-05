/**
 * 2.22: the tools a scheduled task may use without asking (`allowedTools`, keys `source:grantKey` like the stored tool
 * grants). Shared by the server (the list of a user's tools) and the clients (labels of keys a run turned down or the
 * AI asked for).
 */

/** `read`: only reads; `write`: changes something; `danger`: deletes or runs code. */
export type AiScheduleToolKind = 'read' | 'write' | 'danger';

/** A tool that asks first in a chat – a run without the user may only use it when the task allows it. */
export interface AiScheduleToolOption {
  /** `source:tool`: allows the tool everywhere (in every vault); runs also accept `source:grantKey`. */
  key: string;
  source: string;
  sourceName: string;
  tool: string;
  description: string;
  kind: AiScheduleToolKind;
}

/** What the server offers for the editor: tools that need allowing, and those that always run (only shown). */
export interface AiScheduleToolCatalog {
  tools: AiScheduleToolOption[];
  /** Tools that run without asking anyway (search, read …): `source:tool`, with names. */
  always: { key: string; sourceName: string; tool: string }[];
}

/** Splits a key into its source (`mcp:<id>` keeps its id), the tool and the rest of the grant (`<vault id>`, `a>b`). */
export function parseToolKey(key: string): { source: string; tool: string; rest: string } {
  const parts = key.split(':');
  const n = parts[0] === 'mcp' ? 2 : 1;
  return { source: parts.slice(0, n).join(':'), tool: parts[n] ?? '', rest: parts.slice(n + 1).join(':') };
}

const DANGER = new Set(['note_delete', 'run_code', 'run_skill_script']);
/** Built-in tools that only read (they run without asking anyway; named when the AI wants them). */
const READ = new Set(['web_search', 'vault_search', 'vault_read', 'vault_list', 'list_scheduled_tasks']);

/** How risky a tool is (marks it in the lists; only `read` tools are picked for a new task). */
export function scheduleToolKind(key: string, hints: { destructive?: boolean; readOnly?: boolean } = {}): AiScheduleToolKind {
  const { tool } = parseToolKey(key);
  if (hints.destructive || DANGER.has(tool)) return 'danger';
  if (hints.readOnly || (!key.startsWith('mcp:') && READ.has(tool))) return 'read';
  return 'write';
}
