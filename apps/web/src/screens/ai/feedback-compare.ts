// 2.19 (KI-C): thumbs on answers (K12), comparing two models (K11) and the numbers of the context ring (K7).
import { t, type AiChatDTO, type AiClientConfig, type AiContextFill, type AiFeedback, type AiMessageDTO, type AiModelInfo } from '@vault/shared';
import { api } from '../../lib/connection';
import { toastError } from '../../lib/store';
import { regenerate, useAi } from './store';

/* ---------------- ratings (K12) ---------------- */

export { FEEDBACK_REASON_LABELS } from './feedback-labels';

const patchMessage = (chatId: string, id: string, fn: (m: AiMessageDTO) => AiMessageDTO) =>
  useAi.setState((s) => (s.chat?.id === chatId ? { chat: { ...s.chat, messages: s.chat.messages.map((m) => (m.id === id ? fn(m) : m)) } } : {}));
const withFeedback = (m: AiMessageDTO, feedback: AiFeedback | undefined): AiMessageDTO => {
  const { feedback: _old, ...rest } = m;
  return feedback ? { ...rest, feedback } : rest;
};

/** Per answer: the newest rating asked for (a counter) and the requests in their order. */
const rateSeq = new Map<string, number>();
const rateQueue = new Map<string, Promise<unknown>>();

/**
 * Rates an answer at once (shown before the server answered, taken back on an error); null removes the rating.
 * "Down" keeps reasons and comment, "up" has none. Quick clicks: the requests go one after the other (the server ends
 * with the last choice) and only the newest one's answer or error changes the view.
 */
export async function rateAnswer(chat: Pick<AiChatDTO, 'id'>, message: AiMessageDTO, next: Pick<AiFeedback, 'rating' | 'reasons' | 'comment'> | null): Promise<boolean> {
  const before = message.feedback;
  const shown: AiFeedback | undefined = next ? { rating: next.rating, reasons: next.rating < 0 ? next.reasons : [], ...(next.rating < 0 && next.comment?.trim() ? { comment: next.comment.trim() } : {}) } : undefined;
  const seq = (rateSeq.get(message.id) ?? 0) + 1;
  rateSeq.set(message.id, seq);
  const newest = () => rateSeq.get(message.id) === seq;
  patchMessage(chat.id, message.id, (m) => withFeedback(m, shown));
  const send = () => (shown ? api.rateAiMessage(message.id, { rating: shown.rating, reasons: shown.reasons, ...(shown.comment ? { comment: shown.comment } : {}) }) : api.unrateAiMessage(message.id).then(() => undefined));
  const run = (rateQueue.get(message.id) ?? Promise.resolve()).catch(() => undefined).then(send);
  rateQueue.set(message.id, run);
  try {
    const saved = await run;
    if (newest()) patchMessage(chat.id, message.id, (m) => withFeedback(m, shown ? (saved as AiFeedback) : undefined));
    return true;
  } catch (e) {
    if (newest()) {
      patchMessage(chat.id, message.id, (m) => withFeedback(m, before));
      toastError(e);
    }
    return false;
  } finally {
    if (rateQueue.get(message.id) === run) rateQueue.delete(message.id);
  }
}

/* ---------------- comparing two models (K11) ---------------- */

/** Chat models the answer can be compared with (all but its own; no image models). */
export function compareModels(config: Pick<AiClientConfig, 'models'> | null, exceptId: string | null | undefined): AiModelInfo[] {
  return (config?.models ?? []).filter((m) => m.kind !== 'image' && m.id !== exceptId);
}

/** The same question once more to `modelId`, shown next to `message` (K11). */
export function compareAnswer(message: AiMessageDTO, modelId: string) {
  return regenerate(message, modelId, { compare: true });
}

/** The choice in a comparison: `this` keeps `message`, `tie`/`bad` rate both. */
export async function pickArena(chatId: string, message: AiMessageDTO, verdict: 'this' | 'tie' | 'bad') {
  try {
    const chat = await api.pickAiArena(message.id, verdict);
    if (useAi.getState().chat?.id === chatId) useAi.setState({ chat });
  } catch (e) {
    toastError(e);
  }
}

/** Comparison mode of the input: every question also goes to `modelId` (null: off). */
export function setArenaModel(modelId: string | null) {
  useAi.setState({ arenaModel: modelId });
}

/* ---------------- context ring (K7) ---------------- */

/** Circumference of the ring (r = 8.5). */
export const RING_LENGTH = 2 * Math.PI * 8.5;

/**
 * Below this share the ring shows its track only (B-7): with round caps a tiny arc looked like a loading spinner, and
 * the earlier minimum sliver drew every almost empty window the same. From 5 % the arc is longer than its caps.
 */
export const RING_MIN_SHARE = 0.05;

/** What the ring stands for: the share of the window, the whole window once older messages drop out (B-7). */
export const ringShare = (f: AiContextFill) => (f.trimmed > 0 ? 1 : f.share);

/** The warning in the tooltip when older messages do not drop out yet or never do (K5: over 100 % has its own). */
export function ringNotice(f: AiContextFill): string {
  if (f.level === 'ok' || f.trimmed > 0) return '';
  if (!f.notCut) return t('Das Kontextfenster ist bald voll: Dann gehen ältere Nachrichten nicht mehr mit.');
  return f.share > 1 ? t('Mehr als das Fenster: Der Verlauf wird hier nicht gekürzt, das Modell kann die Anfrage ablehnen.') : t('Das Fenster ist bald voll. Der Verlauf wird hier nicht gekürzt.');
}

/** How far the ring is drawn: the share of the window. */
export function ringOffset(share: number): number {
  const s = Math.min(1, Math.max(0, share));
  return RING_LENGTH * (1 - s);
}

/** Numbers with the separators of the interface language. */
export const tokenNumber = (n: number, loc: string) => new Intl.NumberFormat(loc).format(Math.round(n));

/** "~12 400 von 32 000 Tokens" and the share in percent (the ring's label and tooltip). */
export function ringLabel(f: AiContextFill, loc: string): { tokens: string; percent: number } {
  return { tokens: t('~{used} von {limit} Tokens', { used: tokenNumber(f.used, loc), limit: tokenNumber(f.limit, loc) }), percent: Math.min(999, Math.round(f.share * 100)) };
}
