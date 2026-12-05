// The context window a model really runs with when the server sets none (2.20, for the ring at the input): Ollama's
// `num_ctx` (Modelfile, or what a loaded model runs with) and what an OpenAI-compatible server reports in `/v1/models`
// (vLLM `max_model_len`, LM Studio `loaded_context_length`, OpenRouter/Together `context_length`, Groq `context_window`).
// Only for the display: sending never uses it. The model's theoretical maximum (Ollama `model_info.*.context_length`,
// llama.cpp `n_ctx_train`) is left out on purpose: the ring must show what is used, not what the weights allow.
import { headersFor, openaiBase, request, trim, type ConnectionConfig } from './providers.js';

const TTL_MS = 60_000;
/** Nothing known yet (e.g. an Ollama model not loaded yet): asked again soon, the first answer loads it. */
const TTL_NONE_MS = 10_000;
const TIMEOUT_MS = 2_500;

const positive = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : typeof v === 'string' && /^\d+$/.test(v) && +v > 0 ? +v : null);

/** Ollama names without a tag mean ":latest" (`qwen3.5` = `qwen3.5:latest`). */
const ollamaName = (n: string) => (/:[^/]+$/.test(n) ? n : `${n}:latest`);

/**
 * Ollama's window for requests without `num_ctx` (what the server sends while no context length is set): the
 * Modelfile's `num_ctx` (`/api/show` → `parameters`) decides; otherwise the `context_length` of the loaded model
 * (`/api/ps`), which Ollama chose itself (OLLAMA_CONTEXT_LENGTH or its default). Not loaded and no Modelfile value:
 * unknown, since Ollama's default depends on its configuration and version.
 */
export function ollamaWindow(show: unknown, ps: unknown, model: string): number | null {
  const parameters = (show as { parameters?: unknown } | null)?.parameters;
  const own = typeof parameters === 'string' ? /^\s*num_ctx\s+(\d+)\s*$/m.exec(parameters) : null;
  if (own && +own[1] > 0) return +own[1];
  const loaded = (ps as { models?: { name?: unknown; model?: unknown; context_length?: unknown }[] } | null)?.models;
  if (!Array.isArray(loaded)) return null;
  const want = ollamaName(model);
  const hit = loaded.find((m) => [m?.name, m?.model].some((n) => typeof n === 'string' && ollamaName(n) === want));
  return hit ? positive(hit.context_length) : null;
}

/**
 * The largest window an Ollama model can take (2.24, K1-05): `model_info.<arch>.context_length` of `/api/show` (what the
 * weights allow). A context length set by a user is clamped to it, so `num_ctx` never goes beyond.
 */
export function ollamaMax(show: unknown): number | null {
  const info = (show as { model_info?: Record<string, unknown> } | null)?.model_info;
  if (!info || typeof info !== 'object') return null;
  const key = Object.keys(info).find((k) => k.endsWith('.context_length'));
  return key ? positive(info[key]) : null;
}

/** The window an OpenAI-compatible server reports for a model in its `/v1/models` list (null: none). */
export function openaiWindow(list: unknown, model: string): number | null {
  const body = list as { data?: unknown[]; models?: unknown[] } | null;
  const entries = (Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : []) as Record<string, unknown>[];
  const m = entries.find((e) => e && (e.id === model || e.model === model));
  if (!m) return null;
  const top = m.top_provider as { context_length?: unknown } | undefined;
  return positive(m.max_model_len) ?? positive(m.loaded_context_length) ?? positive(m.context_length) ?? positive(top?.context_length) ?? positive(m.context_window) ?? null;
}

/** Asks the provider (Ollama, OpenAI-compatible) for the window it runs a model with; cached for a minute (nothing known: 10 s). */
export class ModelWindows {
  private cache = new Map<string, { at: number; ttl: number; value: Promise<{ served: number | null; max: number | null }> }>();

  constructor(private readonly fetchJson: (url: string, init: RequestInit & { signal: AbortSignal }) => Promise<unknown> = async (url, init) => (await request(url, init)).json()) {}

  /** null: the provider reports nothing usable, cannot be reached, or the connection type has no such report. */
  window(connectionId: string, c: ConnectionConfig, model: string): Promise<number | null> {
    return this.limits(connectionId, c, model).then((l) => l.served);
  }

  /**
   * The window the provider runs a model with (`served`) and the largest it can take (`max`, 2.24 K1-05: Ollama's
   * `model_info`, an OpenAI-compatible server's reported window). Same cache as `window`.
   */
  limits(connectionId: string, c: ConnectionConfig, model: string): Promise<{ served: number | null; max: number | null }> {
    if (c.type !== 'ollama' && c.type !== 'openai') return Promise.resolve({ served: null, max: null });
    const key = `${connectionId}\0${model}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < hit.ttl) return hit.value;
    const entry = { at: Date.now(), ttl: TTL_MS, value: this.ask(c, model).catch(() => ({ served: null, max: null })) };
    void entry.value.then((v) => {
      if (v.served === null) entry.ttl = TTL_NONE_MS;
    });
    this.cache.set(key, entry);
    return entry.value;
  }

  /** Forgets what a connection reported (after a sync or a change of the connection). */
  forget(connectionId: string) {
    for (const k of this.cache.keys()) if (k.startsWith(`${connectionId}\0`)) this.cache.delete(k);
  }

  private async ask(c: ConnectionConfig, model: string): Promise<{ served: number | null; max: number | null }> {
    const headers = headersFor(c);
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    if (c.type === 'ollama') {
      const base = trim(c.baseUrl);
      const [show, ps] = await Promise.all([
        this.fetchJson(`${base}/api/show`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ model }), signal }).catch(() => null),
        this.fetchJson(`${base}/api/ps`, { headers, signal }).catch(() => null),
      ]);
      return { served: ollamaWindow(show, ps, model), max: ollamaMax(show) };
    }
    const reported = openaiWindow(await this.fetchJson(`${openaiBase(c.baseUrl)}/models`, { headers, signal }), model);
    return { served: reported, max: reported };
  }
}
