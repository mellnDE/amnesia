import { createSseParser, isImageOnlyType, type AiEffort, type AiImageCaps, type AiProviderType, type AiRateLimits } from '@vault/shared';
import { guardedFetch, WebError } from './web.js';

/**
 * Adapters for the LLM APIs: OpenAI-compatible (OpenAI, llama.cpp server, vLLM, LM Studio, OpenRouter …),
 * Anthropic, Ollama and the ChatGPT plan (Responses API with a "Sign in with ChatGPT" token). Plain fetch with streaming; every adapter turns the provider's stream into
 * `delta`, `reasoning` (thoughts of reasoning models) and `usage` events and throws ProviderError on failure.
 * With `tools`, a turn that calls tools ends with a `tool_calls` event; its `replay` (the provider's own form of
 * the turn) goes back unchanged as an assistant message, followed by one `tool` message per call.
 */

export interface ConnectionConfig {
  type: AiProviderType;
  baseUrl: string;
  apiKey: string | null;
  headers: Record<string, string>;
  /** Non-admin user-owned connections route HTTP requests through SSRF-guarded DNS lookup & block redirects. */
  guarded?: boolean;
  /** Claude Code: the answer comes from the local CLI instead of an HTTP API. */
  local?: { stream: (req: StreamRequest, signal: AbortSignal) => AsyncGenerator<ProviderEvent> };
}

export interface ProviderMessage {
  role: 'user' | 'assistant' | 'tool';
  text: string;
  images: { mime: string; base64: string }[];
  /** Assistant turn that called tools: the provider's own message (or items), sent back unchanged. */
  replay?: unknown;
  /** Tool result: the call it answers. */
  toolCallId?: string;
  toolName?: string;
}

/** A function the model may call (native function calling). */
export interface ToolDef {
  name: string;
  description: string;
  /** JSON schema of the arguments. */
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface StreamRequest {
  model: string;
  system: string;
  messages: ProviderMessage[];
  temperature: number | null;
  topP: number | null;
  maxTokens: number | null;
  contextLength: number | null;
  /** Thinking on / off for models that can switch it (null = the model's default; not sent). */
  think: boolean | null;
  /** How hard to think while thinking is on (null = the provider's default). */
  effort?: AiEffort | null;
  /** Functions the model may call; a turn that calls them ends with a `tool_calls` event. */
  tools?: ToolDef[];
  /** Providers with their own tool loop (Claude Code): how many turns with tool calls it may take at most. */
  toolTurns?: number;
  /** S-221: whether the provider's own built-in image generator (Antigravity) is allowed for this answer (default true). */
  allowProviderImages?: boolean;
  /** Ollama: how long the model stays loaded after the request (live mode, beta.4; default: the server's 5 min). */
  keepAlive?: string;
  /** The window the history was cut to without a set length (2.24, K1-01): budgets of tool results only; not sent. */
  budgetWindow?: number;
  /** Older messages of the conversation left out to fit the context window (2.18.2, Q-82; not sent). */
  contextTrimmed?: number;
  /**
   * Ollama only: a plain text completion instead of a chat (`/api/generate` with `raw`: no chat template, no system
   * prompt, no thoughts) – the model goes on with `prompt` until a `stop` (writing suggestions). Others ignore it.
   */
  completion?: { prompt: string; stop: string[] };
  /**
   * Ollama only (2.25.1, D2): a JSON schema the answer must follow (`format`) – structured short tasks such as the goal
   * check, so that small models answer in shape. Others ignore it (the caller parses tolerantly).
   */
  format?: Record<string, unknown>;
}

/** Thinking budget of Anthropic's extended thinking per level. */
export const ANTHROPIC_BUDGET: Record<AiEffort, number> = { low: 2048, medium: 8000, high: 24_000, xhigh: 28_000, max: 32_000 };
/** OpenAI-style APIs know low/medium/high. */
// OpenAI knows low/medium/high: the levels above (Claude's xhigh/max) ask for its highest.
const openaiEffort = (e: AiEffort) => (e === 'max' || e === 'xhigh' ? 'high' : e);

export type ProviderEvent =
  | { type: 'delta'; text: string }
  | { type: 'reasoning'; text: string }
  /**
   * `context`: the input of the last call to the model (2.21: the real fill of the window; differs from `tokensIn` when
   * a provider runs several calls itself, like the Claude CLI); `cached`: of that, read from the provider's cache.
   */
  | { type: 'usage'; tokensIn?: number; tokensOut?: number; context?: number; cached?: number; cachedIn?: number }
  /** HTTP rate-limit headers parsed from an Anthropic, OpenAI or ChatGPT response. */
  | { type: 'rate_limits'; limits: AiRateLimits }
  /** The model calls tools; `replay` is its turn in the provider's own form. */
  | { type: 'tool_calls'; calls: ToolCall[]; replay: unknown }
  /**
   * A call inside the provider's own tool loop (Claude Code, 2.16.0): it waits until `reply` hands the result back.
   * `turn` counts the model's turns with calls (from 0), `index` the calls within that turn.
   */
  | { type: 'tool_call'; call: ToolCall; turn: number; index: number; reply: (result: string, isError?: boolean, images?: ProviderMessage['images']) => void }
  /** Generation stopped at the token limit (max. tokens or a full context window), not because the model was done. */
  | { type: 'truncated' }
  /** Files the provider made itself (pictures of the Antigravity CLI's image tool, 2.32): attached to the answer. */
  | { type: 'files'; files: { name: string; data: Buffer; from?: string }[] }
  /**
   * A tool of the CLI's own that ran without us (Antigravity's sub-agent "image-generator", 2.32 G-25): shown as a step,
   * nothing to answer. `state` follows its updates.
   */
  | { type: 'native_tool'; id: string; name: string; title: string; state: 'running' | 'done' | 'error' };

/** Arguments of a tool call: an object, or JSON text of one (streamed in pieces by most APIs). */
function toolArgs(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

/** Tools in the OpenAI form (chat completions, Ollama). */
const functionTools = (tools: ToolDef[]) => tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));

export interface ProviderModel {
  id: string;
  name: string;
  vision: boolean;
  thinking: boolean;
  /** The provider reported the capabilities (not guessed from the name). */
  known?: boolean;
  /** Reasoning levels the provider reports (Claude Code); undefined = the default levels. */
  efforts?: AiEffort[];
  /** Makes pictures (2.17.0): reported by the provider (Ollama, image services) or known by its name. */
  image?: boolean;
  /** Capabilities the provider reported (samplers of a Stable Diffusion server, a model's input schema). */
  caps?: Partial<AiImageCaps>;
}

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    /** Error code of the provider (e.g. "subscription_sharing_usage_limit_exceeded"). */
    readonly code?: string,
    /** HTTP rate-limit headers reported on the failed response (e.g. HTTP 429). */
    readonly rateLimits?: AiRateLimits | null,
  ) {
    super(message);
  }
}

function parseIntHeader(headers: Headers, ...names: string[]): number | undefined {
  for (const name of names) {
    const raw = headers.get(name);
    if (raw === null || raw.trim() === '') continue;
    const n = Number(raw.trim());
    if (Number.isFinite(n) && n >= 0) return Math.floor(n);
  }
  return undefined;
}

export function parseResetTimestamp(raw: string | null | undefined, nowMs = Date.now()): string | undefined {
  const s = raw?.trim();
  if (!s) return undefined;
  if (/^\d+(?:\.\d+)?$/.test(s)) {
    const n = Number(s);
    if (!Number.isFinite(n) || n < 0) return undefined;
    if (n > 1e12) return new Date(n).toISOString();
    if (n > 1e9) return new Date(n * 1000).toISOString();
    return new Date(nowMs + n * 1000).toISOString();
  }
  if (/^(?:\d+(?:\.\d+)?(?:ms|d|h|m|s))+$/i.test(s)) {
    let totalMs = 0;
    const re = /(\d+(?:\.\d+)?)(ms|d|h|m|s)/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(s)) !== null) {
      const val = Number(m[1]);
      const unit = m[2].toLowerCase();
      if (unit === 'ms') totalMs += val;
      else if (unit === 's') totalMs += val * 1000;
      else if (unit === 'm') totalMs += val * 60_000;
      else if (unit === 'h') totalMs += val * 3_600_000;
      else if (unit === 'd') totalMs += val * 86_400_000;
    }
    return new Date(nowMs + Math.round(totalMs)).toISOString();
  }
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

function firstHeader(headers: Headers, ...names: string[]): string | null {
  for (const name of names) {
    const v = headers.get(name);
    if (v !== null && v.trim() !== '') return v.trim();
  }
  return null;
}

/** Parses HTTP rate-limit headers from Anthropic, OpenAI, and ChatGPT/Codex responses. */
export function parseRateLimitHeaders(headers: Headers, source?: string, nowMs = Date.now()): AiRateLimits | null {
  const rpmLimit = parseIntHeader(headers, 'anthropic-ratelimit-requests-limit', 'x-ratelimit-limit-requests', 'x-codex-ratelimit-limit-requests', 'x-codex-limit-requests');
  const rpmRemaining = parseIntHeader(headers, 'anthropic-ratelimit-requests-remaining', 'x-ratelimit-remaining-requests', 'x-codex-ratelimit-remaining-requests', 'x-codex-remaining-requests');
  const rpmResetRaw = firstHeader(
    headers,
    'anthropic-ratelimit-requests-reset',
    'x-ratelimit-reset-requests',
    'x-codex-ratelimit-reset-requests',
    'x-codex-reset-requests',
    'x-codex-primary-reset-at',
    'x-codex-primary-reset-after-seconds',
    'retry-after',
  );
  const tpmLimit = parseIntHeader(headers, 'anthropic-ratelimit-tokens-limit', 'x-ratelimit-limit-tokens', 'x-codex-ratelimit-limit-tokens', 'x-codex-limit-tokens');
  const tpmRemaining = parseIntHeader(headers, 'anthropic-ratelimit-tokens-remaining', 'x-ratelimit-remaining-tokens', 'x-codex-ratelimit-remaining-tokens', 'x-codex-remaining-tokens');
  const tpmResetRaw = firstHeader(headers, 'anthropic-ratelimit-tokens-reset', 'x-ratelimit-reset-tokens', 'x-codex-ratelimit-reset-tokens', 'x-codex-reset-tokens');

  const rpmResetAt = parseResetTimestamp(rpmResetRaw, nowMs);
  const tpmResetAt = parseResetTimestamp(tpmResetRaw, nowMs);

  const hasAny =
    rpmLimit !== undefined ||
    rpmRemaining !== undefined ||
    rpmResetAt !== undefined ||
    tpmLimit !== undefined ||
    tpmRemaining !== undefined ||
    tpmResetAt !== undefined;
  if (!hasAny) return null;

  const detectedSource =
    source ??
    (headers.has('anthropic-ratelimit-requests-limit') || headers.has('anthropic-ratelimit-tokens-limit')
      ? 'anthropic'
      : headers.has('x-codex-limit-requests') || headers.has('x-codex-ratelimit-limit-requests') || headers.has('x-codex-primary-reset-at') || headers.has('x-codex-primary-reset-after-seconds')
        ? 'chatgpt'
        : 'openai');

  return {
    ...(rpmLimit !== undefined ? { rpmLimit } : {}),
    ...(rpmRemaining !== undefined ? { rpmRemaining } : {}),
    ...(rpmResetAt !== undefined ? { rpmResetAt } : {}),
    ...(tpmLimit !== undefined ? { tpmLimit } : {}),
    ...(tpmRemaining !== undefined ? { tpmRemaining } : {}),
    ...(tpmResetAt !== undefined ? { tpmResetAt } : {}),
    source: detectedSource,
    checkedAt: new Date(nowMs).toISOString(),
  };
}

export const trim = (u: string) => u.trim().replace(/\/+$/, '');

/** OpenAI-style base: ".../v1" is added when the URL has no version segment (llama.cpp: http://host:8080). */
export function openaiBase(url: string): string {
  const u = trim(url);
  return /\/(v\d+[a-z]*|openai)$/i.test(u) ? u : `${u}/v1`;
}

/** Google's OpenAI-compatible endpoint (chat with Gemini through the OpenAI adapter). */
export const googleOpenAiBase = (url: string) => `${trim(url).replace(/\/v1(beta)?(\/openai)?$/i, '')}/v1beta/openai`;
/** Google's own API (models, image generation). */
export const googleBase = (url: string) => `${trim(url).replace(/\/v1(beta)?(\/openai)?$/i, '')}/v1beta`;

function anthropicBase(url: string): string {
  return trim(url).replace(/\/v1$/i, '');
}

/** Rough guess whether a model accepts images (the admin can correct it). */
export function guessVision(id: string): boolean {
  return /gpt-4o|gpt-4\.1|gpt-4-turbo|gpt-5|chatgpt-4o|\bo[134]\b|o[134]-|vision|llava|bakllava|gemma-?3|qwen.*vl|pixtral|minicpm-v|moondream|claude-(3|sonnet|opus|haiku)|llama-?3\.2.*vision|llama-?4/i.test(id);
}

/** Rough guess whether a model thinks before answering (the admin can correct it). */
export function guessThinking(id: string): boolean {
  return /deepseek-r1|qwq|qwen3(?!-vl.*instruct)|\bo[134]\b|o[134]-|gpt-(?:[5-9]|[1-9]\d)|gpt-oss|magistral|phi-?4-reasoning|claude-(3-7|sonnet-4|opus-4|haiku-4)|claude-[a-z]+-[4-9]|gemini-(2\.5|[3-9])|reason|think/i.test(id);
}

/**
 * Splits thoughts in <think>…</think> at the start of a text stream (DeepSeek R1, QwQ and others through
 * OpenAI-compatible servers) from the answer. Tags may be split across chunks.
 */
export class ThinkSplitter {
  private buf = '';
  private state: 'start' | 'think' | 'text' = 'start';

  push(chunk: string): ProviderEvent[] {
    if (this.state === 'text') return chunk ? [{ type: 'delta', text: chunk }] : [];
    this.buf += chunk;
    const out: ProviderEvent[] = [];
    if (this.state === 'start') {
      const lead = this.buf.trimStart();
      if (lead.startsWith('<think>')) {
        this.state = 'think';
        this.buf = lead.slice('<think>'.length);
      } else if ('<think>'.startsWith(lead)) {
        return out; // maybe the beginning of the tag
      } else {
        this.state = 'text';
        const text = this.buf;
        this.buf = '';
        return text ? [{ type: 'delta', text }] : [];
      }
    }
    // state 'think'
    const end = this.buf.indexOf('</think>');
    if (end >= 0) {
      const thought = this.buf.slice(0, end);
      const rest = this.buf.slice(end + '</think>'.length).replace(/^\s+/, '');
      this.buf = '';
      this.state = 'text';
      if (thought) out.push({ type: 'reasoning', text: thought });
      if (rest) out.push({ type: 'delta', text: rest });
      return out;
    }
    // Keep a possible partial closing tag.
    const keep = Math.min(this.buf.length, '</think>'.length - 1);
    const safe = this.buf.slice(0, this.buf.length - keep);
    this.buf = this.buf.slice(this.buf.length - keep);
    if (safe) out.push({ type: 'reasoning', text: safe });
    return out;
  }

  end(): ProviderEvent[] {
    const rest = this.buf;
    this.buf = '';
    if (!rest) return [];
    return [this.state === 'think' ? { type: 'reasoning', text: rest } : { type: 'delta', text: rest }];
  }
}

export async function errorInfo(res: Response): Promise<{ message: string; code?: string }> {
  const body = await res.text().catch(() => '');
  try {
    const j = JSON.parse(body);
    const msg = j?.error?.message ?? j?.error ?? j?.message ?? j?.detail;
    const code = typeof j?.error?.code === 'string' ? j.error.code : typeof j?.code === 'string' ? j.code : undefined;
    if (typeof msg === 'string' && msg) return { message: msg, code };
    if (code) return { message: code, code };
  } catch {
    // not JSON
  }
  return { message: body.slice(0, 300) || res.statusText || `HTTP ${res.status}` };
}

export async function request(url: string, init: RequestInit & { signal?: AbortSignal }, guarded = false): Promise<Response> {
  let res: Response;
  try {
    res = guarded ? await guardedFetch(url, { ...init, redirect: 'error' }) : await fetch(url, init);
  } catch (e) {
    if (e instanceof WebError) throw new ProviderError(e.message);
    if ((e as Error).name === 'AbortError' || init.signal?.aborted) throw e;
    const cause = (e as { cause?: { code?: string; message?: string } }).cause;
    throw new ProviderError(`Verbindung fehlgeschlagen: ${cause?.code ?? cause?.message ?? (e as Error).message}`);
  }
  if (!res.ok) {
    const { message, code } = await errorInfo(res);
    throw new ProviderError(`${res.status}: ${message}`, res.status, code, parseRateLimitHeaders(res.headers));
  }
  return res;
}

export function headersFor(c: ConnectionConfig): Record<string, string> {
  const h: Record<string, string> = { ...c.headers };
  if (c.type === 'anthropic') {
    if (c.apiKey) h['x-api-key'] = c.apiKey;
    h['anthropic-version'] = '2023-06-01';
  } else if (!c.apiKey) {
    // no key: only the extra headers
  } else if (c.type === 'google') h['x-goog-api-key'] = c.apiKey;
  else if (c.type === 'bfl') h['x-key'] = c.apiKey;
  else if (c.type === 'fal') h.Authorization = `Key ${c.apiKey}`;
  // A local Stable Diffusion server started with --api-auth user:password (ComfyUI behind a proxy likewise).
  else if ((c.type === 'sdwebui' || c.type === 'comfyui') && c.apiKey.includes(':')) h.Authorization = `Basic ${Buffer.from(c.apiKey).toString('base64')}`;
  else h.Authorization = `Bearer ${c.apiKey}`;
  return h;
}

/** Text chunks of a response body. */
export async function* chunks(res: Response): AsyncGenerator<string> {
  if (!res.body) return;
  const dec = new TextDecoder();
  for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) yield dec.decode(part, { stream: true });
  const rest = dec.decode();
  if (rest) yield rest;
}

/** Server-sent events of a response body as [event, data] pairs. */
export async function* sse(res: Response): AsyncGenerator<[string, string]> {
  const queue: [string, string][] = [];
  const p = createSseParser((e, d) => queue.push([e, d]));
  for await (const c of chunks(res)) {
    p.push(c);
    while (queue.length) yield queue.shift()!;
  }
  p.end();
  while (queue.length) yield queue.shift()!;
}

/** Server-sent events whose data is JSON, as [event, parsed data]; other data is skipped. `stopAt` (e.g. "[DONE]") ends them. */
export async function* sseJson(res: Response, stopAt?: string): AsyncGenerator<[string, any]> {
  for await (const [event, data] of sse(res)) {
    if (stopAt !== undefined && data.trim() === stopAt) return;
    let j: any;
    try {
      j = JSON.parse(data);
    } catch {
      continue;
    }
    yield [event, j];
  }
}

/** Lines of a newline-delimited JSON body (Ollama). */
export async function* ndjson(res: Response): AsyncGenerator<any> {
  let buf = '';
  const parse = (line: string) => {
    try {
      return JSON.parse(line);
    } catch {
      return null;
    }
  };
  for await (const c of chunks(res)) {
    buf += c;
    let nl: number;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) yield parse(line);
    }
  }
  if (buf.trim()) yield parse(buf.trim());
}

export const json = (h: Record<string, string>) => ({ ...h, 'Content-Type': 'application/json' });

/* ---------------- models ---------------- */

export async function listModels(c: ConnectionConfig, signal?: AbortSignal): Promise<ProviderModel[]> {
  const sig = signal ?? AbortSignal.timeout(15_000);
  const h = headersFor(c);
  if (c.type === 'google') {
    // Gemini's own model list: chat models and the image models (Nano Banana).
    const res = await request(`${googleBase(c.baseUrl)}/models?pageSize=1000`, { headers: h, signal: sig }, c.guarded);
    const body = (await res.json()) as { models?: { name: string; displayName?: string; supportedGenerationMethods?: string[] }[] };
    return (body.models ?? [])
      .filter((m) => !m.supportedGenerationMethods || m.supportedGenerationMethods.includes('generateContent'))
      .map((m) => {
        const id = m.name.replace(/^models\//, '');
        return { id, name: m.displayName ?? id, vision: /gemini|gemma-3/i.test(id), thinking: guessThinking(id), image: /image|nano-banana/i.test(id) };
      });
  }
  if (c.type === 'ollama') {
    const res = await request(`${trim(c.baseUrl)}/api/tags`, { headers: h, signal: sig }, c.guarded);
    const body = (await res.json()) as { models?: { name: string; model?: string; capabilities?: string[]; details?: { families?: string[] | null } }[] };
    // Newer Ollama versions list the capabilities; older ones only the families.
    return (body.models ?? []).map((m) => ({
      id: m.model ?? m.name,
      name: m.name,
      vision: m.capabilities ? m.capabilities.includes('vision') : !!m.details?.families?.includes('clip') || guessVision(m.name),
      thinking: m.capabilities ? m.capabilities.includes('thinking') : guessThinking(m.name),
      known: !!m.capabilities,
      // Image models (experimental in Ollama, so far only on macOS) report the capability "image".
      ...(m.capabilities?.includes('image') ? { image: true } : {}),
    }));
  }
  if (c.type === 'anthropic') {
    const res = await request(`${anthropicBase(c.baseUrl)}/v1/models?limit=1000`, { headers: h, signal: sig }, c.guarded);
    const body = (await res.json()) as { data?: { id: string; display_name?: string }[] };
    return (body.data ?? []).map((m) => ({ id: m.id, name: m.display_name ?? m.id, vision: true, thinking: guessThinking(m.id) }));
  }
  if (c.type === 'chatgpt') {
    // Models of the signed-in plan: slug (sent as model) and display name; hidden ones are left out.
    const res = await request(`${openaiBase(c.baseUrl)}/models`, { headers: h, signal: sig }, c.guarded);
    const body = (await res.json()) as { models?: { slug?: string; id?: string; display_name?: string; visibility?: string }[]; data?: { id: string }[] };
    const list = body.models?.filter((m) => !m.visibility || m.visibility === 'list').map((m) => ({ id: m.slug ?? m.id ?? '', name: m.display_name ?? m.slug ?? m.id ?? '' })) ?? body.data?.map((m) => ({ id: m.id, name: m.id })) ?? [];
    return list.filter((m) => m.id).map((m) => ({ id: m.id, name: m.name, vision: true, thinking: guessThinking(m.id) }));
  }
  const res = await request(`${openaiBase(c.baseUrl)}/models`, { headers: h, signal: sig }, c.guarded);
  const body = (await res.json()) as { data?: { id: string; name?: string }[]; models?: { id?: string; name?: string; model?: string }[] };
  const list = body.data ?? body.models?.map((m) => ({ id: m.id ?? m.model ?? m.name ?? '', name: m.name })) ?? [];
  return list.filter((m) => m.id).map((m) => ({ id: m.id, name: m.name && m.name !== m.id ? m.name : m.id, vision: guessVision(m.id), thinking: guessThinking(m.id) }));
}

/* ---------------- chat ---------------- */

export async function* streamChat(c: ConnectionConfig, req: StreamRequest, signal: AbortSignal): AsyncGenerator<ProviderEvent> {
  if (isImageOnlyType(c.type)) throw new ProviderError('Diese Verbindung erzeugt nur Bilder und kann nicht chatten.');
  // Gemini chats through Google's OpenAI-compatible endpoint (the key as bearer token there).
  if (c.type === 'google') c = { ...c, type: 'openai', baseUrl: googleOpenAiBase(c.baseUrl) };
  const raw = c.local
    ? c.local.stream(req, signal)
    : c.type === 'anthropic' ? streamAnthropic(c, req, signal) : c.type === 'ollama' ? streamOllama(c, req, signal) : c.type === 'chatgpt' ? streamResponses(c, req, signal) : streamOpenAI(c, req, signal);
  const think = new ThinkSplitter();
  for await (const ev of raw) {
    if (ev.type === 'delta') yield* think.push(ev.text);
    else yield ev;
  }
  yield* think.end();
}

async function* streamOpenAI(c: ConnectionConfig, req: StreamRequest, signal: AbortSignal): AsyncGenerator<ProviderEvent> {
  const messages: unknown[] = [];
  if (req.system) messages.push({ role: 'system', content: req.system });
  // Pictures of tool results: tool messages take only text, so they follow as one user message after the results.
  let toolImages: ProviderMessage['images'] = [];
  const flush = () => {
    if (toolImages.length) messages.push({ role: 'user', content: [{ type: 'text', text: 'Bilder aus den Werkzeug-Ergebnissen:' }, ...toolImages.map((i) => ({ type: 'image_url', image_url: { url: `data:${i.mime};base64,${i.base64}` } }))] });
    toolImages = [];
  };
  for (const m of req.messages) {
    if (m.role !== 'tool') flush();
    if (m.role === 'tool') {
      messages.push({ role: 'tool', tool_call_id: m.toolCallId, content: m.text });
      toolImages.push(...m.images);
    } else if (m.replay) messages.push(m.replay);
    else if (!m.images.length) messages.push({ role: m.role, content: m.text });
    else
      messages.push({
        role: m.role,
        content: [{ type: 'text', text: m.text }, ...m.images.map((i) => ({ type: 'image_url', image_url: { url: `data:${i.mime};base64,${i.base64}` } }))],
      });
  }
  flush();
  const base = openaiBase(c.baseUrl);
  const body: Record<string, unknown> = { model: req.model, messages, stream: true };
  if (req.temperature !== null) body.temperature = req.temperature;
  if (req.topP !== null) body.top_p = req.topP;
  if (req.maxTokens !== null) body.max_tokens = req.maxTokens;
  // Reasoning level (OpenAI, OpenRouter, vLLM …; others ignore it). Only for models marked as thinking.
  if (req.think && req.effort) body.reasoning_effort = openaiEffort(req.effort);
  // Only OpenAI itself is known to accept this; other servers send usage on their own or not at all.
  if (/api\.openai\.com/.test(base)) body.stream_options = { include_usage: true };
  if (req.tools?.length) body.tools = functionTools(req.tools);
  const res = await request(`${base}/chat/completions`, { method: 'POST', headers: json(headersFor(c)), body: JSON.stringify(body), signal }, c.guarded);
  const rateLimits = parseRateLimitHeaders(res.headers, c.type);
  if (rateLimits) yield { type: 'rate_limits', limits: rateLimits };
  // The turn as far as needed to send it back after tool calls (arguments arrive in pieces, by index).
  const calls: { id: string; name: string; args: string }[] = [];
  let content = '';
  let thoughts = '';
  let thoughtKey: string | null = null;
  for await (const [, j] of sseJson(res, '[DONE]')) {
    if (j.error) throw new ProviderError(typeof j.error === 'string' ? j.error : (j.error.message ?? 'Fehler des Modells'));
    const delta = j.choices?.[0]?.delta;
    // Thoughts: "reasoning_content" (DeepSeek, vLLM, llama.cpp) or "reasoning" (Ollama, OpenRouter).
    const thought = delta?.reasoning_content ?? delta?.reasoning;
    if (typeof thought === 'string' && thought) {
      thoughtKey ??= typeof delta?.reasoning_content === 'string' ? 'reasoning_content' : 'reasoning';
      thoughts += thought;
      yield { type: 'reasoning', text: thought };
    }
    const text = delta?.content;
    if (typeof text === 'string' && text) {
      content += text;
      yield { type: 'delta', text };
    }
    for (const tc of Array.isArray(delta?.tool_calls) ? delta.tool_calls : []) {
      // Without an index (some servers): by id, else a new call.
      let i = typeof tc.index === 'number' ? tc.index : tc.id ? calls.findIndex((x) => x.id === tc.id) : calls.length - 1;
      if (i < 0) i = calls.length;
      const call = (calls[i] ??= { id: '', name: '', args: '' });
      if (tc.id) call.id = tc.id;
      if (tc.function?.name && !call.name) call.name = tc.function.name;
      if (typeof tc.function?.arguments === 'string') call.args += tc.function.arguments;
      else if (tc.function?.arguments && typeof tc.function.arguments === 'object') call.args = JSON.stringify(tc.function.arguments);
    }
    if (j.choices?.[0]?.finish_reason === 'length') yield { type: 'truncated' };
    if (j.usage) yield { type: 'usage', tokensIn: j.usage.prompt_tokens, tokensOut: j.usage.completion_tokens, ...(j.usage.prompt_tokens_details?.cached_tokens ? { cachedIn: j.usage.prompt_tokens_details.cached_tokens } : {}) };
  }
  const made = calls.filter((x) => x?.name).map((x, i) => ({ ...x, id: x.id || `call_${i}` }));
  if (made.length) {
    yield {
      type: 'tool_calls',
      calls: made.map((x) => ({ id: x.id, name: x.name, args: toolArgs(x.args) })),
      replay: {
        role: 'assistant',
        content: content || null,
        tool_calls: made.map((x) => ({ id: x.id, type: 'function', function: { name: x.name, arguments: x.args || '{}' } })),
        // Servers that send thoughts want them back with the tool calls (DeepSeek); under the key they used.
        ...(thoughtKey ? { [thoughtKey]: thoughts } : {}),
      },
    };
  }
}

/**
 * OpenAI Responses API with the ChatGPT plan: history in `input`, system prompt as `instructions`, always
 * streamed and not stored. Temperature, top_p and token limits are not accepted on this route.
 * Only `response.completed` counts as success; failures can also arrive mid-stream.
 */
async function* streamResponses(c: ConnectionConfig, req: StreamRequest, signal: AbortSignal): AsyncGenerator<ProviderEvent> {
  const input = req.messages.flatMap((m): unknown[] =>
    m.role === 'tool'
      ? [
          { type: 'function_call_output', call_id: m.toolCallId, output: m.text },
          ...(m.images.length ? [{ role: 'user', content: [{ type: 'input_text', text: 'Bilder aus dem Werkzeug-Ergebnis:' }, ...m.images.map((i) => ({ type: 'input_image', image_url: `data:${i.mime};base64,${i.base64}` }))] }] : []),
        ]
      : m.replay
        ? (m.replay as unknown[])
        : m.role === 'assistant'
          ? [{ role: 'assistant', content: [{ type: 'output_text', text: m.text }] }]
          : [{ role: 'user', content: [{ type: 'input_text', text: m.text || ' ' }, ...m.images.map((i) => ({ type: 'input_image', image_url: `data:${i.mime};base64,${i.base64}` }))] }],
  );
  const body: Record<string, unknown> = { model: req.model, input, store: false, stream: true };
  if (req.system) body.instructions = req.system;
  if (req.think) body.reasoning = { summary: 'auto', ...(req.effort ? { effort: openaiEffort(req.effort) } : {}) };
  if (req.tools?.length) {
    body.tools = req.tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.parameters }));
    // Nothing is stored: the thoughts travel back encrypted with the tool results.
    if (req.think) body.include = ['reasoning.encrypted_content'];
  }
  const res = await request(`${openaiBase(c.baseUrl)}/responses`, { method: 'POST', headers: { ...json(headersFor(c)), Accept: 'text/event-stream' }, body: JSON.stringify(body), signal }, c.guarded);
  const rateLimits = parseRateLimitHeaders(res.headers, c.type);
  if (rateLimits) yield { type: 'rate_limits', limits: rateLimits };
  let completed = false;
  /** Output items of the turn (thoughts, text, calls), sent back after tool calls – without ids (not stored). */
  const items: Record<string, unknown>[] = [];
  for await (const [event, j] of sseJson(res)) {
    const type = j.type ?? event;
    if (type === 'response.output_text.delta' && typeof j.delta === 'string') yield { type: 'delta', text: j.delta };
    else if ((type === 'response.reasoning_summary_text.delta' || type === 'response.reasoning_text.delta') && typeof j.delta === 'string') yield { type: 'reasoning', text: j.delta };
    else if (type === 'response.output_item.done' && j.item && typeof j.item === 'object') {
      const { id: _id, status: _status, ...item } = j.item;
      items.push(item);
    } else if (type === 'response.completed') {
      const u = j.response?.usage;
      if (u) yield { type: 'usage', tokensIn: u.input_tokens, tokensOut: u.output_tokens, ...(u.input_tokens_details?.cached_tokens ? { cachedIn: u.input_tokens_details.cached_tokens } : {}) };
      completed = true;
      break;
    } else if (type === 'response.failed' || type === 'error') {
      const err = j.response?.error ?? j.error ?? j;
      throw new ProviderError(err?.message ?? err?.code ?? 'Fehler des Modells', undefined, typeof err?.code === 'string' ? err.code : undefined);
    } else if (type === 'response.incomplete') {
      if (j.response?.incomplete_details?.reason === 'max_output_tokens') {
        const u = j.response?.usage;
        if (u) yield { type: 'usage', tokensIn: u.input_tokens, tokensOut: u.output_tokens, ...(u.input_tokens_details?.cached_tokens ? { cachedIn: u.input_tokens_details.cached_tokens } : {}) };
        yield { type: 'truncated' };
        completed = true;
        break;
      }
      throw new ProviderError(`Antwort unvollständig (${j.response?.incomplete_details?.reason ?? 'unbekannt'})`, undefined, 'incomplete');
    }
  }
  if (!completed) throw new ProviderError('Die Antwort wurde abgebrochen', undefined, 'interrupted');
  const calls = items.filter((i) => i.type === 'function_call' && typeof i.name === 'string');
  if (calls.length) yield { type: 'tool_calls', calls: calls.map((i, n) => ({ id: String(i.call_id ?? `call_${n}`), name: String(i.name), args: toolArgs(i.arguments) })), replay: items };
}

async function* streamAnthropic(c: ConnectionConfig, req: StreamRequest, signal: AbortSignal): AsyncGenerator<ProviderEvent> {
  const messages: { role: string; content: any }[] = [];
  for (const m of req.messages) {
    if (m.role === 'tool') {
      // The results of one turn's calls go together in one user message.
      const block = {
        type: 'tool_result',
        tool_use_id: m.toolCallId,
        content: m.images.length ? [{ type: 'text', text: m.text || ' ' }, ...m.images.map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.mime, data: i.base64 } }))] : m.text || ' ',
      };
      const last = messages.at(-1);
      if (last?.role === 'user' && Array.isArray(last.content) && last.content.every((b: any) => b.type === 'tool_result')) last.content.push(block);
      else messages.push({ role: 'user', content: [block] });
    } else if (m.replay) messages.push({ role: 'assistant', content: m.replay });
    else
      messages.push({
        role: m.role,
        content: m.images.length
          ? [...m.images.map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.mime, data: i.base64 } })), { type: 'text', text: m.text || ' ' }]
          : m.text || ' ',
      });
  }
  const budget = ANTHROPIC_BUDGET[req.effort ?? 'medium'];
  const body: Record<string, unknown> = { model: req.model, messages, stream: true, max_tokens: req.maxTokens ?? (req.think ? Math.max(16_000, budget + 8000) : 8192) };
  if (req.system) body.system = req.system;
  if (req.think) {
    // Extended thinking: needs a budget below max_tokens and the default temperature.
    const max = body.max_tokens as number;
    body.thinking = { type: 'enabled', budget_tokens: Math.max(1024, Math.min(budget, max - 1024)) };
    if (max <= 1024) body.max_tokens = 2048;
  } else {
    if (req.temperature !== null) body.temperature = Math.min(1, req.temperature);
    if (req.topP !== null && req.temperature === null) body.top_p = req.topP;
  }
  const headers = headersFor(c);
  if (req.tools?.length) {
    body.tools = req.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
    // Thinking between the tool calls, not only before the first one.
    if (req.think) headers['anthropic-beta'] = [headers['anthropic-beta'], 'interleaved-thinking-2025-05-14'].filter(Boolean).join(',');
  }
  const res = await request(`${anthropicBase(c.baseUrl)}/v1/messages`, { method: 'POST', headers: json(headers), body: JSON.stringify(body), signal }, c.guarded);
  const rateLimits = parseRateLimitHeaders(res.headers, c.type);
  if (rateLimits) yield { type: 'rate_limits', limits: rateLimits };
  /** The turn's content blocks by index (thinking with signature, text, tool_use with its JSON in pieces). */
  const blocks: Record<string, any>[] = [];
  let stop: string | null = null;
  for await (const [event, j] of sseJson(res)) {
    const type = j.type ?? event;
    const block = typeof j.index === 'number' ? blocks[j.index] : undefined;
    if (type === 'content_block_start' && typeof j.index === 'number' && j.content_block) blocks[j.index] = { ...j.content_block, json: '' };
    else if (type === 'content_block_delta' && j.delta?.type === 'text_delta') {
      if (block) block.text = (block.text ?? '') + j.delta.text;
      yield { type: 'delta', text: j.delta.text };
    } else if (type === 'content_block_delta' && j.delta?.type === 'thinking_delta') {
      if (block) block.thinking = (block.thinking ?? '') + j.delta.thinking;
      yield { type: 'reasoning', text: j.delta.thinking };
    } else if (type === 'content_block_delta' && j.delta?.type === 'signature_delta') {
      if (block) block.signature = (block.signature ?? '') + j.delta.signature;
    } else if (type === 'content_block_delta' && j.delta?.type === 'input_json_delta') {
      if (block) block.json += j.delta.partial_json ?? '';
    } else if (type === 'message_start' && j.message?.usage) {
      // Cache reads and writes are input, too (counted apart by Anthropic).
      const u = j.message.usage;
      const cached = u.cache_read_input_tokens ?? 0;
      yield { type: 'usage', tokensIn: (u.input_tokens ?? 0) + cached + (u.cache_creation_input_tokens ?? 0), ...(cached ? { cached, cachedIn: cached } : {}) };
    }
    else if (type === 'message_delta') {
      if (j.delta?.stop_reason) stop = j.delta.stop_reason;
      if (j.delta?.stop_reason === 'max_tokens') yield { type: 'truncated' };
      if (j.usage) yield { type: 'usage', tokensOut: j.usage.output_tokens };
    } else if (type === 'error') throw new ProviderError(j.error?.message ?? 'Fehler des Modells');
    else if (type === 'message_stop') break;
  }
  const uses = blocks.filter((b) => b?.type === 'tool_use');
  if (stop === 'tool_use' && uses.length) {
    // Sent back as they came (thinking blocks with their signature are required), without empty text blocks.
    const replay = blocks
      .filter((b) => b && !(b.type === 'text' && !b.text))
      .map(({ json: raw, ...b }) => (b.type === 'tool_use' ? { type: 'tool_use', id: b.id, name: b.name, input: raw ? toolArgs(raw) : (b.input ?? {}) } : b));
    yield { type: 'tool_calls', calls: uses.map((b) => ({ id: String(b.id), name: String(b.name), args: b.json ? toolArgs(b.json) : toolArgs(b.input) })), replay };
  }
}

/**
 * Loads a model before the first question (live mode, beta.3): Ollama loads it on an empty chat and keeps it for
 * `keepAlive` (a cold start took 10–20 s). Other services keep their models loaded: nothing to do (false).
 */
export async function warmModel(c: ConnectionConfig, model: string, keepAlive = '15m', signal: AbortSignal = AbortSignal.timeout(120_000), contextLength: number | null = null): Promise<boolean> {
  if (c.type !== 'ollama') return false;
  // With the context length of the questions to come: another num_ctx makes Ollama load the model again (L-19).
  const body = { model, messages: [], keep_alive: keepAlive, ...(contextLength ? { options: { num_ctx: contextLength } } : {}) };
  // An HTTP error throws (`request`); Ollama may also report one inside a 200 stream.
  const res = await request(`${trim(c.baseUrl)}/api/chat`, { method: 'POST', headers: json(headersFor(c)), body: JSON.stringify(body), signal }, c.guarded);
  for (const line of (await res.text()).split('\n')) {
    let j: { error?: unknown } | null = null;
    try {
      j = JSON.parse(line);
    } catch {
      continue;
    }
    if (j?.error) throw new ProviderError(String(j.error));
  }
  return true;
}

/** A raw text completion (`StreamRequest.completion`): the text as it comes, then the usage. */
async function* streamOllamaCompletion(c: ConnectionConfig, req: StreamRequest, completion: NonNullable<StreamRequest['completion']>, signal: AbortSignal): AsyncGenerator<ProviderEvent> {
  const options: Record<string, unknown> = { stop: completion.stop };
  if (req.temperature !== null) options.temperature = req.temperature;
  if (req.topP !== null) options.top_p = req.topP;
  if (req.maxTokens !== null) options.num_predict = req.maxTokens;
  if (req.contextLength !== null) options.num_ctx = req.contextLength;
  const body: Record<string, unknown> = { model: req.model, prompt: completion.prompt, raw: true, stream: true, options };
  if (req.keepAlive) body.keep_alive = req.keepAlive;
  const res = await request(`${trim(c.baseUrl)}/api/generate`, { method: 'POST', headers: json(headersFor(c)), body: JSON.stringify(body), signal }, c.guarded);
  for await (const j of ndjson(res)) {
    if (!j) continue;
    if (j.error) throw new ProviderError(String(j.error));
    if (typeof j.response === 'string' && j.response) yield { type: 'delta', text: j.response };
    if (j.done) {
      if (j.done_reason === 'length') yield { type: 'truncated' };
      yield { type: 'usage', tokensIn: j.prompt_eval_count, tokensOut: j.eval_count };
      break;
    }
  }
}

async function* streamOllama(c: ConnectionConfig, req: StreamRequest, signal: AbortSignal): AsyncGenerator<ProviderEvent> {
  if (req.completion) return yield* streamOllamaCompletion(c, req, req.completion, signal);
  const messages: unknown[] = [];
  if (req.system) messages.push({ role: 'system', content: req.system });
  for (const m of req.messages) {
    if (m.role === 'tool') messages.push({ role: 'tool', content: m.text, tool_name: m.toolName, ...(m.images.length ? { images: m.images.map((i) => i.base64) } : {}) });
    else if (m.replay) messages.push(m.replay);
    else messages.push({ role: m.role, content: m.text, ...(m.images.length ? { images: m.images.map((i) => i.base64) } : {}) });
  }
  const options: Record<string, number> = {};
  if (req.temperature !== null) options.temperature = req.temperature;
  if (req.topP !== null) options.top_p = req.topP;
  if (req.maxTokens !== null) options.num_predict = req.maxTokens;
  if (req.contextLength !== null) options.num_ctx = req.contextLength;
  const body: Record<string, unknown> = { model: req.model, messages, stream: true, options };
  if (req.keepAlive) body.keep_alive = req.keepAlive;
  // gpt-oss takes a level instead of on/off.
  if (req.think !== null) body.think = req.think && req.effort && /gpt-oss/i.test(req.model) ? openaiEffort(req.effort) : req.think;
  if (req.tools?.length) body.tools = functionTools(req.tools);
  if (req.format) body.format = req.format;
  const res = await request(`${trim(c.baseUrl)}/api/chat`, { method: 'POST', headers: json(headersFor(c)), body: JSON.stringify(body), signal }, c.guarded);
  const calls: any[] = [];
  let content = '';
  let thoughts = '';
  for await (const j of ndjson(res)) {
    if (!j) continue;
    if (j.error) throw new ProviderError(String(j.error));
    const thought = j.message?.thinking;
    if (typeof thought === 'string' && thought) {
      thoughts += thought;
      yield { type: 'reasoning', text: thought };
    }
    const text = j.message?.content;
    if (typeof text === 'string' && text) {
      content += text;
      yield { type: 'delta', text };
    }
    // Ollama sends each call complete (arguments as an object).
    for (const tc of Array.isArray(j.message?.tool_calls) ? j.message.tool_calls : []) if (tc?.function?.name) calls.push(tc);
    if (j.done) {
      if (calls.length) {
        yield {
          type: 'tool_calls',
          calls: calls.map((tc, i) => ({ id: String(tc.id ?? `call_${i}`), name: String(tc.function.name), args: toolArgs(tc.function.arguments) })),
          replay: { role: 'assistant', content, ...(thoughts ? { thinking: thoughts } : {}), tool_calls: calls },
        };
      }
      // "length": num_predict (also the Modelfile's) or the context window (num_ctx) is used up.
      if (j.done_reason === 'length') yield { type: 'truncated' };
      yield { type: 'usage', tokensIn: j.prompt_eval_count, tokensOut: j.eval_count };
      break;
    }
  }
}
