// 2.25 (R3-O04): whether the task model and the main (default chat) model push each other out of an Ollama server's VRAM.
// Ollama reports no total VRAM, so the check looks at what it keeps loaded (`/api/ps`): a model used a moment ago that
// is gone while the other one is loaded was pushed out. Each task run on Ollama looks once (at most every minute per
// connection); the admin's status shows the last such sighting.
import { headersFor, request, trim, type ConnectionConfig } from './providers.js';

/** Ollama keeps a model loaded 5 min after its last use by default: a use within this time should still be loaded. */
export const RECENT_USE_MS = 4 * 60_000;
/** A sighting stays shown for a day (the admin may look long after the chats that showed it). */
export const SIGHTING_TTL_MS = 24 * 60 * 60_000;
const CHECK_EVERY_MS = 60_000;
const TIMEOUT_MS = 2_500;

export interface PsModel {
  name?: unknown;
  model?: unknown;
  size?: unknown;
  size_vram?: unknown;
}

/** Ollama names without a tag mean ":latest". */
const ollamaName = (n: string) => (/:[^/]+$/.test(n) ? n : `${n}:latest`);

export function psEntry(ps: unknown, model: string): { bytes: number } | null {
  const list = (ps as { models?: PsModel[] } | null)?.models;
  if (!Array.isArray(list)) return null;
  const want = ollamaName(model);
  const hit = list.find((m) => [m?.name, m?.model].some((n) => typeof n === 'string' && ollamaName(n) === want));
  if (!hit) return null;
  const bytes = typeof hit.size_vram === 'number' && hit.size_vram > 0 ? hit.size_vram : typeof hit.size === 'number' ? hit.size : 0;
  return { bytes };
}

export interface VramSide {
  /** Ollama's model name. */
  model: string;
  /** Last use (ms since epoch; null: not used yet). */
  lastUse: number | null;
}

/**
 * Pure verdict on one `/api/ps` answer: `displaced` when one of the two is loaded and the other, used within
 * RECENT_USE_MS, is not; `together` when both are loaded; null when nothing can be said (neither loaded, or the missing
 * one was not used lately).
 */
export function vramVerdict(ps: unknown, main: VramSide, task: VramSide, now = Date.now()): { state: 'displaced' | 'together'; mainBytes: number | null; taskBytes: number | null } | null {
  const m = psEntry(ps, main.model);
  const t = psEntry(ps, task.model);
  if (m && t) return { state: 'together', mainBytes: m.bytes, taskBytes: t.bytes };
  const recent = (s: VramSide) => s.lastUse !== null && now - s.lastUse < RECENT_USE_MS;
  if ((m && !t && recent(task)) || (t && !m && recent(main))) return { state: 'displaced', mainBytes: m?.bytes ?? null, taskBytes: t?.bytes ?? null };
  return null;
}

export interface VramSighting {
  /** Task and main model (row ids) the sighting is about. */
  taskId: string;
  mainId: string;
  mainBytes: number | null;
  taskBytes: number | null;
  at: number;
}

/** Remembers the last sighting per connection; asks `/api/ps` at most once a minute per connection. */
export class VramWatch {
  private seen = new Map<string, VramSighting>();
  private asked = new Map<string, number>();

  constructor(private readonly fetchJson: (url: string, init: RequestInit & { signal: AbortSignal }) => Promise<unknown> = async (url, init) => (await request(url, init)).json()) {}

  /** Asks Ollama now (no rate limit) and notes the result; null when it cannot be reached. */
  async look(connectionId: string, c: ConnectionConfig, ids: { taskId: string; mainId: string }, main: VramSide, task: VramSide): Promise<VramSighting | null> {
    this.asked.set(connectionId, Date.now());
    let ps: unknown;
    try {
      ps = await this.fetchJson(`${trim(c.baseUrl)}/api/ps`, { headers: headersFor(c), signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      return null;
    }
    const v = vramVerdict(ps, main, task);
    if (!v) return null;
    const key = connectionId;
    if (v.state === 'together') {
      // Both fit now (smaller context, other models): an older sighting of the same pair no longer holds.
      const old = this.seen.get(key);
      if (old && old.taskId === ids.taskId && old.mainId === ids.mainId) this.seen.delete(key);
      return null;
    }
    const s: VramSighting = { ...ids, mainBytes: v.mainBytes, taskBytes: v.taskBytes, at: Date.now() };
    const old = this.seen.get(key);
    // Keep sizes seen before: each sighting sees only one of the two loaded.
    if (old && old.taskId === s.taskId && old.mainId === s.mainId) {
      s.mainBytes ??= old.mainBytes;
      s.taskBytes ??= old.taskBytes;
    }
    this.seen.set(key, s);
    return s;
  }

  /** After a task run: looks once (in the background) unless this connection was asked within the last minute. */
  maybeLook(connectionId: string, c: ConnectionConfig, ids: { taskId: string; mainId: string }, main: VramSide, task: VramSide) {
    if (Date.now() - (this.asked.get(connectionId) ?? 0) < CHECK_EVERY_MS) return;
    void this.look(connectionId, c, ids, main, task);
  }

  /** The last sighting for this pair on this connection, if not older than a day. */
  sighting(connectionId: string, taskId: string, mainId: string): VramSighting | null {
    const s = this.seen.get(connectionId);
    if (!s || s.taskId !== taskId || s.mainId !== mainId || Date.now() - s.at > SIGHTING_TTL_MS) return null;
    return s;
  }
}

/** Characters per token for the small task window: on the safe side for German text (CHARS_PER_TOKEN 4 is the ring's average). */
export const TASK_CHARS_PER_TOKEN = 3;
/** Room for the chat template and a little error in the estimate. */
const TEMPLATE_TOKENS = 256;

/**
 * The prompt of a short task cut to fit a window of `window` tokens next to `systemChars` and the answer's `maxTokens`
 * (2.25, R3-O04): unchanged when it fits; otherwise the middle goes (the start and above all the end – the newest part of
 * a transcript, the user's message after the list of memories – stay). Null: not even the system prompt fits.
 */
export function fitShortPrompt(window: number, systemChars: number, prompt: string, maxTokens: number): string | null {
  const room = (window - maxTokens - TEMPLATE_TOKENS) * TASK_CHARS_PER_TOKEN - systemChars;
  if (room < 200) return null;
  if (prompt.length <= room) return prompt;
  const mark = '\n…\n';
  const head = Math.floor((room - mark.length) / 3);
  const tail = room - mark.length - head;
  return prompt.slice(0, head) + mark + prompt.slice(prompt.length - tail);
}
