import { z } from 'zod';

/*
 * 2.19 (KI-E): similar notes over embeddings (K4, like Smart Connections) and writing suggestions in the editor
 * (K9, ghost text). Own module: `ai.ts` only imports from here.
 */

/* ---------------- similar notes (K4) ---------------- */

/** Admin settings of the embedding index (part of the AI server settings, `embeddings`). */
export const aiEmbeddingSettingsSchema = z.object({
  /** Off by default: nothing is embedded until the admin switches it on. */
  enabled: z.boolean(),
  /** The connection the embedding model runs on (Ollama `/api/embed` or OpenAI-compatible `/v1/embeddings`). */
  connectionId: z.string().max(64),
  /** Model name as the provider knows it ("nomic-embed-text", "bge-m3", "text-embedding-3-small" …). */
  model: z.string().trim().max(200),
  /** Every vault, or only `vaultIds`. A vault taken out loses its vectors. */
  allVaults: z.boolean(),
  vaultIds: z.array(z.string().min(1).max(64)).max(1000),
});
export type AiEmbeddingSettings = z.infer<typeof aiEmbeddingSettingsSchema>;
export const AI_EMBEDDING_DEFAULTS: AiEmbeddingSettings = { enabled: false, connectionId: '', model: '', allVaults: true, vaultIds: [] };

/** Notes listed at most in the panel "Ähnliche Notizen". */
export const SIMILAR_NOTES_MAX = 20;

/** One similar note: cosine of its best section to the note (0…1), and that section. */
export interface SimilarNote {
  path: string;
  title: string;
  score: number;
  /** Plain text of the best section (cut), and its heading ('' = before the first heading). */
  snippet: string;
  heading: string;
}

/**
 * The panel's answer: `off` (not switched on for this vault), `protected` (a protected note is never embedded),
 * `pending` (the note is not embedded yet), `ready` (with `items`, already linked notes left out).
 */
export interface SimilarNotesDTO {
  state: 'off' | 'protected' | 'pending' | 'ready';
  items: SimilarNote[];
}

/** Progress of the index per vault (admin page). */
export interface EmbeddingVaultStatus {
  vaultId: string;
  name: string;
  /** Switched on for this vault (all vaults, or picked). */
  on: boolean;
  /** Notes in the vault (indexed), embedded with the current model, protected ones left out, sections, bytes of vectors. */
  notes: number;
  embedded: number;
  protectedNotes: number;
  chunks: number;
  bytes: number;
}

export interface EmbeddingStatusDTO {
  enabled: boolean;
  model: string;
  /** A run is going on (`done` of `total` notes of this run). */
  running: boolean;
  paused: boolean;
  done: number;
  total: number;
  /** Last error of the embedding service (cleared by the next success). */
  error: string | null;
  lastRunAt: string | null;
  vaults: EmbeddingVaultStatus[];
  /** The embedding model runs on the own server or in the local network (null: none set); else the page warns (K6). */
  embeddingLocal?: boolean | null;
  /** Models that may be picked for writing suggestions (every enabled chat model, B-19). */
  ghostModels?: GhostModelChoice[];
}

/** A model in the admin's picker of writing suggestions. */
export interface GhostModelChoice {
  id: string;
  /** Requests stay on the own server or in the local network; else the text goes to that service. */
  local: boolean;
  /** Who can get suggestions from it: everyone, an access list, only the owner of a Claude plan, or nobody (its list leaves the owner out). */
  reach: 'all' | 'some' | 'owner' | 'nobody';
  /** Over a subscription (Claude, ChatGPT): every pause in typing uses its allowance. */
  plan: boolean;
}

/** Models of a connection that look like embedding models (admin picker); `known`: the provider says so. */
export interface EmbeddingModelOption {
  id: string;
  known: boolean;
}

/** Names of common embedding models (when the provider does not tell the capability). */
export function looksLikeEmbeddingModel(id: string): boolean {
  return /embed|bge|e5-|gte-|minilm|nomic|arctic|mxbai|granite-embedding|jina/i.test(id);
}

/* ---------------- writing suggestions (K9) ---------------- */

/** Admin settings of the ghost text (part of the AI server settings, `ghostText`). */
export const aiGhostSettingsSchema = z.object({
  /** Off by default; users switch it on for themselves as well (Einstellungen → Ask AI → Schreibvorschläge). */
  enabled: z.boolean(),
  /** The model (an enabled chat model, also a cloud one, B-19); '' = none chosen yet (then it is off). */
  modelId: z.string().max(64),
  /** Suggestions per user and minute (own limit, besides the chat's). */
  ratePerMinute: z.number().int().min(1).max(240),
});
export type AiGhostSettings = z.infer<typeof aiGhostSettingsSchema>;
export const AI_GHOST_DEFAULTS: AiGhostSettings = { enabled: false, modelId: '', ratePerMinute: 30 };

/** Suggestions per user and minute at most with a model that is not local: each one costs money or plan allowance (B-19). */
export const GHOST_CLOUD_RATE = 10;

/** Text before the cursor that goes with a suggestion (characters). */
export const GHOST_CONTEXT_CHARS = 1500;
/** Longest suggestion kept (characters); it ends at the end of its first sentence anyway. */
export const GHOST_MAX_CHARS = 120;

/**
 * Whether the text before the cursor gives a suggestion something to go on (B-18): at least three words outside the
 * frontmatter and outside headings. A title or a word or two reads like a request to a model – that is where the chat
 * answers ("Gerne, hier ist …") come from – and shows neither the topic's direction nor the style.
 */
export function ghostContextEnough(before: string): boolean {
  let body = before;
  if (/^---\r?\n/.test(body)) {
    const end = body.search(/\n---[ \t]*(?:\r?\n|$)/);
    // Without a second `---` it is no frontmatter: a rule, then text.
    if (end >= 0) body = body.slice(end + 4);
  }
  let words = 0;
  for (const line of body.split('\n')) {
    if (/^ {0,3}#{1,6}(?:\s|$)/.test(line)) continue;
    for (const word of line.match(/[\p{L}\p{N}\p{M}]+/gu) ?? []) {
      // Scripts without spaces: about two characters a word (CJK), about four (Thai and its neighbours).
      if (/\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}/u.test(word)) words += Math.floor([...word].length / 2);
      else if (/\p{Script=Thai}|\p{Script=Lao}|\p{Script=Khmer}|\p{Script=Myanmar}/u.test(word)) words += Math.floor([...word].length / 4);
      else words += 1;
    }
    if (words >= 3) return true;
  }
  return false;
}
/** Pauses a user can choose (ms) before a suggestion is asked for. */
export const GHOST_DELAYS = [300, 600, 1000] as const;
