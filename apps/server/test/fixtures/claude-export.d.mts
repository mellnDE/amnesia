export function claudeConversation(opts?: {
  id?: string;
  messages?: number;
  answerChars?: number;
  toolEvery?: number;
  thinking?: boolean;
  attachEvery?: number;
  seed?: number;
  start?: number;
}): Record<string, unknown>;

export function claudeSimple(opts?: { id?: string; pairs?: number }): Record<string, unknown>;

export function claudeExport(conversations: unknown[], opts?: { zip?: boolean }): Uint8Array;
