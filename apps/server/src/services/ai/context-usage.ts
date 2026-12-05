// How full the context window of the next answer would be (2.19, K7: the ring at the input). Built with
// `buildRequest` itself, so the numbers are those of the real request: system prompt (settings, model, user, chat,
// memory), the conversation along the visible path and what goes with the new question (attachments, the open note).
// Tool descriptions, skills and knowledge added while answering are not known before sending.
import type { AiContextUsage, AiMessageDTO, AiNoteContext } from '@vault/shared';
import { params, pick } from './ai-util.js';
import { buildRequest, IMAGE_CONTEXT_CHARS, type PromptSource } from './prompt-builder.js';

const QUESTION = '__context_question__';
const ANSWER = '__context_answer__';

/**
 * The window a model is expected to have, for the display only (B-22): sending never uses it. A start value until the
 * CLI reports the real one (`ClaudeCode.reportedWindow`): 200 000 tokens for a Claude plan and models named Claude,
 * 1 000 000 with "[1m]" in the name. Ollama stays unknown even for such a name: its window is its own `num_ctx`
 * (asked from Ollama itself, like an OpenAI-compatible server's window: `ModelWindows` in model-window.ts).
 */
export function knownContextWindow(connectionType: string, modelId: string): number | null {
  if (connectionType === 'ollama') return null;
  // Gemini plan (2.32 G): a start value until the CLI reports the window (`usage_update.size`).
  if (connectionType === 'antigravity') return agyKnownWindow(modelId);
  if (!(connectionType === 'claude-code' || connectionType === 'anthropic' || /\bclaude\b/i.test(modelId))) return null;
  return /\[1m\]/i.test(modelId) || nativeMillion(modelId) ? 1_000_000 : 200_000;
}

/**
 * Windows of the Gemini plan's models until the CLI reports one (`usage_update.size`, real test 2026-11-27: 1,048,576
 * for Gemini 4 Neon and 3.8 Flash): Gemini 1M; Claude through the plan like Claude's own; GPT-OSS 128K. Shown as estimated.
 */
export function agyKnownWindow(modelId: string): number | null {
  const id = modelId.toLowerCase();
  if (/gemini/.test(id)) return 1_048_576;
  if (/claude/.test(id)) return nativeMillion(id) ? 1_000_000 : 200_000;
  if (/gpt-oss/.test(id)) return 128_000;
  return null;
}

/**
 * Claude models with a 1M window of their own (Claude Code docs, model-config): Opus 4.7+, Sonnet 5+, Haiku 5.5+,
 * Fable; the CLI aliases point at such models today. Older ones (Opus/Sonnet 4.6) get 1M only with "[1m]".
 */
function nativeMillion(modelId: string): boolean {
  const id = modelId.toLowerCase().replace(/\[1m\]$/, '');
  if (['opus', 'sonnet', 'haiku', 'fable', 'best'].includes(id)) return true;
  const m = /claude-(opus|sonnet|haiku|fable)-(\d+)(?:-(\d{1,2})(?!\d))?/.exec(id);
  if (!m) return false;
  const v = Number(m[2]) + Number(m[3] ?? 0) / 10;
  return m[1] === 'fable' || (m[1] === 'opus' && v >= 4.7) || (m[1] === 'sonnet' && v >= 5) || (m[1] === 'haiku' && v >= 5.5);
}

/**
 * `src.messages` are the chat's messages; the new question hangs below `parentId` with `attachments` (ids) and the
 * note `context`. `contextLength` is the model's (or the server's) window; the chat's own setting wins, `knownWindow` (the window sending cuts to, 2.24 K1-01) stands in when neither is set (`estimated` unless `windowReported`).
 */
export async function contextUsage(src: PromptSource, input: { parentId: string | null; attachments: string[]; context?: AiNoteContext; contexts?: AiNoteContext[]; knownWindow?: number | null; windowReported?: boolean }): Promise<AiContextUsage> {
  const chatParams = params(src.chat.params_json);
  const set = pick(chatParams.contextLength, src.contextLength);
  const contextLength = set ?? input.knownWindow ?? null;
  if (!contextLength) return { contextLength: null, maxTokens: null, system: 0, history: [], attached: 0 };
  const question: AiMessageDTO = {
    id: QUESTION,
    parentId: input.parentId,
    role: 'user',
    content: '',
    reasoning: '',
    reasoningMs: null,
    // The open note and the picked notes (K1, `noteContextBlocks` in buildRequest) as they would go along.
    extra: { ...(input.context ? { context: input.context } : {}), ...(input.contexts?.length ? { contexts: input.contexts } : {}) },
    modelId: null,
    modelName: null,
    attachments: input.attachments.map((id) => ({ id, name: '', mime: '', size: 0, kind: 'text' as const })),
    status: 'done',
    error: null,
    tokensIn: null,
    tokensOut: null,
    durationMs: null,
    createdAt: new Date().toISOString(),
  };
  const answer: AiMessageDTO = { ...question, id: ANSWER, parentId: QUESTION, role: 'assistant', extra: {}, attachments: [] };
  // Without a window the request keeps every message: the cut is made by the client (`contextFill`) as the server would.
  const { contextLength: _drop, ...rest } = chatParams;
  const req = await buildRequest({
    ...src,
    chat: { ...src.chat, params_json: JSON.stringify(rest) },
    contextLength: null,
    answer,
    messages: [...src.messages, question],
    // Pictures count with their fixed share; their bytes are not read for an estimate.
    imageBase64: () => '',
  });
  const cost = (m: (typeof req.messages)[number]) => m.text.length + m.images.length * IMAGE_CONTEXT_CHARS;
  const last = req.messages.at(-1);
  const history = req.messages.slice(0, -1).map((m) => ({ role: m.role === 'assistant' ? ('assistant' as const) : ('user' as const), chars: cost(m) }));
  // Measured with the newest answer of the same model (2.21): what the estimate misses (tools, the provider's prompt).
  const byId = new Map(src.messages.map((m) => [m.id, m]));
  let measured: AiContextUsage['measured'];
  for (let m = input.parentId ? byId.get(input.parentId) : undefined; m; m = m.parentId ? byId.get(m.parentId) : undefined) {
    if (m.role !== 'assistant' || !m.extra.usage?.context) continue;
    if (!src.model.id || m.modelId === src.model.id) measured = { overhead: m.extra.usage.overhead ?? 0, context: m.extra.usage.context };
    break;
  }
  return { contextLength, maxTokens: req.maxTokens ?? null, system: req.system.length, history, attached: last ? cost(last) : 0, // Since 2.24 (K1-01) sending cuts to this window too: only whether it is estimated is said.
    ...(set || input.windowReported ? {} : { estimated: true }), ...(measured ? { measured } : {}) };
}
