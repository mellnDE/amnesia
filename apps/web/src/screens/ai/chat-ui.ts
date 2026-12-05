import { answerCopyText, answerNoteMarkdown, t, type AiAttachment, type AiChatDTO, type AiChatSummary, type AiClientConfig, type AiMessageDTO, type AiModelInfo } from '@vault/shared';
import type { StreamInfo } from './store';

/** Small rules of the chat view, kept apart from the components so that they can be tested (2.18.2). */

/** An answer of the chat is running: here (stream) or on the server (status after a reload). Q-48 */
export function isChatBusy(chat: Pick<AiChatDTO, 'id' | 'messages'> | null, streams: Record<string, StreamInfo>): boolean {
  if (!chat) return false;
  return Object.values(streams).some((s) => s.chatId === chat.id) || chat.messages.some((m) => m.status === 'streaming');
}

/**
 * How the caller may use a chat (2.25): the DTOs of chats shared with them (package B) carry `access`; until then
 * (and for every own chat) it is missing and means "own". The one place that reads it, so the menus follow B.
 */
export type ChatAccess = 'own' | 'read' | 'edit';
export function chatAccess(c: object): ChatAccess {
  const a = (c as { access?: unknown }).access;
  // Missing or the owner's: own. Anything else (the server's 'viewer', 'read' …) only reads – never more than meant.
  if (a === undefined || a === null || a === 'owner' || a === 'own') return 'own';
  return a === 'edit' || a === 'editor' ? 'edit' : 'read';
}

/**
 * What the menu of a chat offers. A temporary chat is deleted when it is left: only keeping its content (Q-43) –
 * "Forken" keeps it too (2.25). Someone else's chat (shared, package B) only forks, exports and saves as a note.
 */
export type ChatMenuAction = 'keep' | 'rename' | 'tags' | 'pin' | 'move' | 'files' | 'clone' | 'share' | 'fork' | 'export' | 'note' | 'archive' | 'delete';
export function chatMenuActions(c: Pick<AiChatSummary, 'temporary'>): Set<ChatMenuAction> {
  if (chatAccess(c) !== 'own') return new Set(['fork', 'export', 'note']);
  // "Dauerhaft behalten" (2.26, T1): the temporary chat becomes a normal one in place.
  if (c.temporary) return new Set(['keep', 'fork', 'export', 'note', 'delete']);
  // "Teilen …" (2.25, package B): own saved chats only (a temporary chat cannot be shared, the server says 400).
  return new Set(['rename', 'tags', 'pin', 'move', 'files', 'clone', 'share', 'fork', 'export', 'note', 'archive', 'delete']);
}

/** "Ab hier forken" at a message (2.25): any finished question or answer of a chat the caller may read. */
export function canForkAt(m: Pick<AiMessageDTO, 'status'>): boolean {
  return m.status !== 'streaming';
}

/** An answer that failed before it said anything (nothing to copy, read aloud or edit). Q-50 */
export const isEmptyError = (m: Pick<AiMessageDTO, 'status' | 'content' | 'attachments'>) => m.status === 'error' && !m.content.trim() && !m.attachments.length;

/** The actions of a finished answer. An empty error only offers "Erneut versuchen" (in its box), the time and the info (Q-50); a cut answer can go on (Q-51). */
export function answerActions(m: Pick<AiMessageDTO, 'status' | 'content' | 'attachments' | 'extra'>, isLast: boolean) {
  const empty = isEmptyError(m);
  return {
    copy: !empty,
    readAloud: !empty,
    edit: !empty,
    regenerate: !empty,
    /** "Weiter" after an answer cut at the token limit (like after the limit of tool calls). */
    continueCut: isLast && !!m.extra.truncated && m.status !== 'error',
  };
}

/**
 * Shown name of a tool's source (Q-129): the built-in ones in the language of the interface (the server names them in
 * German), MCP servers by the name their admin gave.
 */
const BUILTIN_SOURCES: Record<string, string> = { vault: 'Notizen', web: 'Websuche', code: 'Sandbox', skills: 'Skills', images: 'Bilder' };
export const toolSourceName = (s: { source: string; sourceName: string }) => (BUILTIN_SOURCES[s.source] ? t(BUILTIN_SOURCES[s.source]) : s.sourceName);

/**
 * What leaves an answer (Q-127): "Kopieren" copies the shown text with the sources it cites, "In Notiz einfügen" puts
 * it into the note with its source list (like "Als Notiz speichern").
 */
export function answerOut(m: Parameters<typeof answerNoteMarkdown>[0], shown: string): { copy: string; note: string } {
  return { copy: answerCopyText(m, shown), note: answerNoteMarkdown(m) };
}

/** An answer cut off by a restart of the server (Q-128): "Weitermachen" when it had begun and is the newest, always "Erneut versuchen". */
export function interruptedActions(m: Pick<AiMessageDTO, 'content' | 'extra'>, isLast: boolean): { interrupted: boolean; continue: boolean } {
  const interrupted = !!m.extra.interrupted;
  return { interrupted, continue: interrupted && isLast && !!m.content.trim() };
}

/** The button that lets a cut answer (token or tool-call limit) go on: "Weitermachen" (English "Continue", not "Next"). */
export const continueLabel = () => t('Weitermachen');

/** "23,7 Tokens/s" in the language of the interface (Q-52); null without numbers. */
export function tokensPerSecond(tokensOut: number | null | undefined, durationMs: number | null | undefined, loc: string): string | null {
  if (!tokensOut || !durationMs) return null;
  return `${(tokensOut / (durationMs / 1000)).toLocaleString(loc, { maximumFractionDigits: 1 })} ${t('Tokens/s')}`;
}

/** The status line of an answer that runs without a stream in this tab (after a reload): waiting for an approval says so (Q-49). */
export function fallbackStream(chatId: string, message: Pick<AiMessageDTO, 'id' | 'createdAt' | 'content' | 'extra'>): StreamInfo {
  return { chatId, messageId: message.id, startedAt: Date.parse(message.createdAt), lastDeltaAt: null, chars: message.content.length, ...(message.extra.pendingApproval ? { phase: 'approval' as const } : {}) };
}

/**
 * A picture goes to a model that does not see pictures (Q-46): the warning and a model that would see it (a chat
 * model with vision, the default one first). null when there is nothing to warn about.
 */
export function visionWarning(attachments: Pick<AiAttachment, 'kind'>[], model: AiModelInfo | undefined, models: AiModelInfo[]): { model: AiModelInfo; alternative: AiModelInfo | null } | null {
  if (!model || model.kind === 'image' || model.vision || !attachments.some((a) => a.kind === 'image')) return null;
  const seeing = models.filter((m) => m.kind !== 'image' && m.vision);
  return { model, alternative: seeing.find((m) => m.isDefault) ?? seeing[0] ?? null };
}

/** The last question of the user in the visible conversation (↑ in the empty input edits it, Q-53). */
export function lastOwnQuestion(messages: AiMessageDTO[]): AiMessageDTO | null {
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === 'user') return messages[i];
  return null;
}

/**
 * Files dropped on the chat area or the panel become attachments only where an input is shown that takes them
 * (attachments on, a model there, Q-45); elsewhere the drop is only refused and no hint shows.
 */
export function canDropFiles(config: Pick<AiClientConfig, 'files' | 'models'> | null, inputShown: boolean): boolean {
  return inputShown && !!config?.files.enabled && config.models.length > 0;
}

/** Search terms in the quotes of the interface language: „Kiel“ in German, “Kiel” in English (B-8, 2.19.1). */
export const quotedList = (list: string[]) => list.map((q) => t('„{text}“', { text: q })).join(', ');
