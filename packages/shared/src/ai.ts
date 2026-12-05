import { AI_EFFORTS, clampEffort, type AiEffort } from './ai-effort.js';
import { aiNoteContextSchema } from './ai-context.js';
import { aiNoteRefSchema, AI_NOTE_REFS_MAX, type AiContextNote, type AiKnowledgeInfo, type AiNoteLeftOut, type AiSourceNote, type AiVaultSearchInfo } from './ai-knowledge.js';
import type { AiArena, AiFeedback, AiFeedbackStats } from './ai-feedback.js';
import { AI_VOICE_DEFAULTS, aiVoiceSettingsPatchSchema, aiVoiceSettingsSchema, type AiLiveAnswer, type AiLiveConfig, type AiLiveTurn } from './ai-live.js';
import { z } from 'zod';
import type { UserSummary } from './api.js';
import type { AiChatAttention, AiChatErrorReason } from './ai-attention.js';
import type { AiCourseAreasCard } from './course-map.js';
import { aiImageAskSchema, aiImageModelConfigSchema, type AiImageAsk, type AiImageCaps, type AiImageMeta, type AiImageModelConfig, type AiImageParams } from './ai-images.js';
import { AI_SUGGEST_ACTIONS, type AiTagSuggestion } from './ai-notes.js';
import { AI_EMBEDDING_DEFAULTS, AI_GHOST_DEFAULTS, aiEmbeddingSettingsSchema, aiGhostSettingsSchema } from './ai-embeddings.js';
import { mcpAppsAllowlistSchema, type AiMcpApp, type AiMcpAppContext } from './ai-mcp-apps.js';
import { aiUiInputSchema, UI_LIMITS, type AiPendingAsk, type AiUiInput, type AiUiVersions } from './ai-ui.js';
import { aiUiContextSchema, type AiUiContextEntry } from './ai-ui-context.js';
import type { AiAutoMark, AiChatQueueState, AiGoalDTO, AiScheduleCard, AiScheduleScope } from './ai-agents.js';
import { AI_AUTOMATION_DEFAULTS, aiAutomationSettingsSchema, type AiAutomationInfo } from './ai-automation.js';

/**
 * Ask AI: LLM connections (set up by the server admin), models, chats with a message tree
 * (variants through regenerate / edit), folders, presets and attachments.
 */

export const AI_PROVIDER_TYPES = ['openai', 'anthropic', 'ollama', 'chatgpt', 'claude-code', 'antigravity', 'google', 'bfl', 'stability', 'fal', 'replicate', 'comfyui', 'sdwebui'] as const;
export type AiProviderType = (typeof AI_PROVIDER_TYPES)[number];

/** Provider types a user with capability `ai.connections` may connect personally. */
export const USER_CONNECTION_TYPES = ['claude-code', 'antigravity', 'chatgpt', 'anthropic', 'google', 'openai'] as const;
export type UserConnectionType = (typeof USER_CONNECTION_TYPES)[number];

/** How hard a model thinks (reasoning effort); "xhigh"/"max" only where the model offers it (ai-effort.ts). */
export { AI_EFFORTS, clampEffort, type AiEffort };
/** Levels of models that think but say nothing about their levels. */
export const AI_DEFAULT_EFFORTS: AiEffort[] = ['low', 'medium', 'high'];

export const AI_PROVIDER_LABELS: Record<AiProviderType, string> = {
  openai: 'OpenAI-kompatibel (OpenAI, llama.cpp, vLLM, LM Studio, OpenRouter …)',
  anthropic: 'Anthropic',
  ollama: 'Ollama',
  chatgpt: 'ChatGPT-Abo (Sign in with ChatGPT)',
  'claude-code': 'Claude-Abo (über Claude Code)',
  antigravity: 'Gemini-Abo (über Antigravity CLI)',
  google: 'Google Gemini (Chat und Nano-Banana-Bilder)',
  bfl: 'Black Forest Labs (FLUX, nur Bilder)',
  stability: 'Stability AI (nur Bilder)',
  fal: 'fal.ai (nur Bilder)',
  replicate: 'Replicate (nur Bilder)',
  comfyui: 'ComfyUI (lokal, nur Bilder)',
  sdwebui: 'AUTOMATIC1111 / Forge / SD.Next (lokal, nur Bilder)',
};

/** Default base URL per provider type (shown as placeholder in the admin form). */
export const AI_DEFAULT_URLS: Record<AiProviderType, string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com',
  ollama: 'http://localhost:11434',
  chatgpt: 'https://api.openai.com/v1',
  // Not used: Claude Code runs on the server and talks to Anthropic itself.
  'claude-code': 'https://claude.ai',
  // Not used: the Antigravity CLI runs on the server and talks to Google itself.
  antigravity: 'https://antigravity.google',
  google: 'https://generativelanguage.googleapis.com',
  bfl: 'https://api.bfl.ai',
  stability: 'https://api.stability.ai',
  fal: 'https://queue.fal.run',
  replicate: 'https://api.replicate.com',
  comfyui: 'http://localhost:8188',
  sdwebui: 'http://localhost:7860',
};

/**
 * ChatGPT plan through OpenAI's "Sign in with ChatGPT" (open-source flow): the admin signs in once, the
 * connection then uses the plan's allowance. OpenAI only redirects to this loopback address after the
 * sign-in; it is not reachable from the server, so the admin pastes the address from the browser.
 */
export const CHATGPT_REDIRECT_URI = 'http://127.0.0.1:1455/auth/callback';
/** Where users see their plan's usage (OpenAI offers no API for the 5-hour and weekly limits). */
export const CHATGPT_USAGE_URL = 'https://chatgpt.com/settings/usage';

export type AiOAuthStatus = 'signed_out' | 'connected' | 'reauth';

/** One limit window of a plan (Claude: 5 hours and 7 days), as reported with the answers. */
export interface AiPlanWindow {
  /** Used share in percent (0…100), null when unknown. */
  utilization: number | null;
  resetsAt: string | null;
  /** "allowed", "allowed_warning" or "rejected". */
  status: string;
}

/** Live HTTP rate-limit snapshot parsed from provider response headers (Anthropic, OpenAI, ChatGPT). */
export interface AiRateLimits {
  rpmLimit?: number;
  rpmRemaining?: number;
  rpmResetAt?: string;
  tpmLimit?: number;
  tpmRemaining?: number;
  tpmResetAt?: string;
  source?: string;
  checkedAt: string;
}

export interface AiPlanLimits {
  fiveHour: AiPlanWindow | null;
  sevenDay: AiPlanWindow | null;
  /** Further windows of the plan, e.g. the weekly limit of Opus or Sonnet alone. */
  extra?: { label: string; window: AiPlanWindow }[];
  updatedAt: string;
  /** HTTP rate-limit headers reported by the provider API. */
  rateLimits?: AiRateLimits;
}

/** Server-tracked request & token summary per connection (today, 7d, 30d). */
export interface AiConnectionUsageSummary {
  todayRequests: number;
  todayTokens: number;
  weekRequests: number;
  weekTokens: number;
  monthRequests: number;
  monthTokens: number;
}

/** Sign-in state of a plan connection (ChatGPT, Claude Code) – never the tokens. */
export interface AiOAuthInfo {
  status: AiOAuthStatus;
  email: string;
  connectedAt: string | null;
  /** The plan's limit was reached (HTTP 429) at this time; cleared with the next successful answer. */
  limitHitAt: string | null;
  /** Claude Code: usage of the 5-hour and the weekly limit (when Claude Code reported it). */
  limits?: AiPlanLimits | null;
  /** Claude Code: plan of the account ("max", "pro" …) when known. */
  plan?: string;
}

export const aiOAuthCompleteSchema = z.object({ callbackUrl: z.string().trim().min(1).max(4000) });

/**
 * Claude plan through the real Claude Code CLI: the server loads it into the data volume on request (about
 * 250 MB, not part of the image) and runs it for answers. Anthropic only allows a plan for its owner, so such
 * a connection belongs to one user and only that user sees its models.
 */
export const CLAUDE_CODE_SIZE_MB = 250;
export const CLAUDE_USAGE_URL = 'https://claude.ai/settings/usage';

export interface ClaudeCodeStatus {
  /** Installed version, null = not installed. */
  installed: string | null;
  /** Newest version at npm (null = not checked or not reachable). */
  latest: string | null;
  updateAvailable: boolean;
  /** An installation or update is running. */
  installing: boolean;
  /** Error of the last installation. */
  error: string | null;
  checkedAt: string | null;
  /** Test mode (AI_CLAUDE_SHARE_ALL=1 on the server): a Claude connection may belong to everyone. */
  shareAllAllowed: boolean;
}

/** The code Anthropic shows after signing in (handed to Claude Code, never stored). */
/**
 * Plans through an official CLI on the server (2.32 G): Claude Code and the Antigravity CLI (Gemini plan). Such a
 * connection belongs to one user (or to everyone in the server's test mode), its sign-in lives in the CLI.
 */
export const CLI_PLAN_TYPES = ['claude-code', 'antigravity'] as const;
export type CliPlanType = (typeof CLI_PLAN_TYPES)[number];
export const isCliPlan = (type: string | null | undefined): type is CliPlanType => type === 'claude-code' || type === 'antigravity';
/** Connections over a subscription instead of a key (the CLIs and the ChatGPT plan). */
export const isPlanConnection = (type: string | null | undefined) => isCliPlan(type) || type === 'chatgpt';
/** Download of the Antigravity CLI (about 94 MB packed, 265 MB on disk; not part of the image). */
export const ANTIGRAVITY_SIZE_MB = 265;
export const ANTIGRAVITY_USAGE_URL = 'https://antigravity.google/docs/plans';
/** Status of a CLI of a plan (Claude Code, Antigravity) – same shape for both. */
export type CliPlanStatus = ClaudeCodeStatus;

export const aiClaudeLoginSchema = z.object({ code: z.string().trim().min(1).max(4000) });

const id = z.string().min(1).max(64);
const httpUrl = z
  .string()
  .trim()
  .max(500)
  .regex(/^https?:\/\/[^\s]+$/, 'URL muss mit http:// oder https:// beginnen');

/** Generation parameters; null = not set (falls back to the next level: chat → preset → user → model → server). */
export const aiParamsSchema = z.object({
  temperature: z.number().min(0).max(2).nullable(),
  topP: z.number().min(0).max(1).nullable(),
  maxTokens: z.number().int().min(1).max(1_000_000).nullable(),
  /** Context window in tokens (older messages are left out beyond it). */
  contextLength: z.number().int().min(256).max(10_000_000).nullable(),
});
export type AiParams = z.infer<typeof aiParamsSchema>;
export const aiParamsPatchSchema = aiParamsSchema.partial();
export const EMPTY_AI_PARAMS: AiParams = { temperature: null, topP: null, maxTokens: null, contextLength: null };

/* ---------------- admin: connections ---------------- */

export const aiConnectionInputSchema = z.object({
  name: z.string().trim().min(1, 'Name darf nicht leer sein').max(80),
  type: z.enum(AI_PROVIDER_TYPES),
  baseUrl: httpUrl,
  /** undefined = keep the stored key, '' = remove it. */
  apiKey: z.string().trim().max(1000).optional(),
  enabled: z.boolean().default(true),
  /** Extra request headers (e.g. for proxies). */
  headers: z.record(z.string().trim().min(1).max(100).regex(/^[A-Za-z0-9-]+$/), z.string().max(1000)).default({}),
  /** Claude Code: the user the plan belongs to (default: the admin who creates the connection). */
  ownerId: z.string().min(1).max(64).nullable().optional(),
  /** Claude Code, test mode only (AI_CLAUDE_SHARE_ALL=1): the plan belongs to everyone ("Gehört zu: Alle"). */
  sharedAll: z.boolean().optional(),
});
export const aiConnectionPatchSchema = aiConnectionInputSchema.partial().extend({
  /** Who may use the connection's models (2.25.1): everyone with Ask AI, or only the users and groups listed. */
  access: z.enum(['all', 'restricted']).optional(),
  users: z.array(z.string().min(1).max(64)).max(1000).optional(),
  groups: z.array(z.string().min(1).max(64)).max(1000).optional(),
});
export type AiConnectionPatch = z.infer<typeof aiConnectionPatchSchema>;
export type AiConnectionInput = z.infer<typeof aiConnectionInputSchema>;

export interface AiConnectionDTO {
  id: string;
  name: string;
  type: AiProviderType;
  baseUrl: string;
  enabled: boolean;
  hasKey: boolean;
  /** Last characters of the key ("…a1b2"), never the key itself. */
  keyHint: string;
  headers: Record<string, string>;
  modelCount: number;
  createdAt: string;
  /** ChatGPT and Claude Code connections: sign-in state. */
  oauth: AiOAuthInfo | null;
  /** Plan or personal connection: the only user who may use this connection. */
  owner: { id: string; name: string } | null;
  ownerId?: string | null;
  isOwn?: boolean;
  /** Plan connection in test mode: shared with everyone (only while the server allows it). */
  sharedAll: boolean;
  /** Who may use the connection's models (2.25.1); applies on top of each model's own access. */
  access: 'all' | 'restricted';
  users: string[];
  groups: string[];
  /** Live HTTP rate-limit snapshot (Anthropic, OpenAI, ChatGPT). */
  rateLimits?: AiRateLimits | null;
  /** Server-tracked usage summary (requests & tokens). */
  usage?: AiConnectionUsageSummary;
}

/* ---------------- admin: models ---------------- */

export const AI_MODEL_ACCESS = ['all', 'restricted'] as const;

export const aiModelPatchSchema = z.object({
  displayName: z.string().trim().max(100),
  enabled: z.boolean(),
  isDefault: z.boolean(),
  vision: z.boolean(),
  /** Can think before answering (reasoning; Ollama "think", Anthropic extended thinking). */
  thinking: z.boolean(),
  systemPrompt: z.string().max(20_000),
  params: aiParamsPatchSchema,
  access: z.enum(AI_MODEL_ACCESS),
  users: z.array(id).max(1000),
  groups: z.array(id).max(1000),
  sort: z.number().int().min(0).max(100_000),
  /** `image`: makes pictures (2.17.0); set by the sync, the admin can correct it. */
  kind: z.enum(['chat', 'image']),
  /** Image models: corrected capabilities, defaults and extra fields. */
  image: aiImageModelConfigSchema,
}).partial();
export type AiModelPatch = z.infer<typeof aiModelPatchSchema>;

export interface AiModelDTO {
  id: string;
  connectionId: string;
  connectionName: string;
  connectionType: AiProviderType;
  /** Id at the provider (e.g. "gpt-4o", "claude-sonnet-4-5", "llama3.1:8b"). */
  modelId: string;
  displayName: string;
  enabled: boolean;
  isDefault: boolean;
  vision: boolean;
  thinking: boolean;
  /** Reasoning levels the model offers (empty = it does not think). */
  efforts: AiEffort[];
  systemPrompt: string;
  params: AiParams;
  access: (typeof AI_MODEL_ACCESS)[number];
  users: string[];
  groups: string[];
  sort: number;
  kind: 'chat' | 'image';
  /** Image models: what is stored (reported capabilities, corrections, defaults, extra fields) … */
  image: AiImageModelConfig | null;
  /** … and the capabilities that apply. */
  imageCaps: AiImageCaps | null;
  isOwn?: boolean;
}

/** A model added by hand (fal.ai, Replicate, names the provider does not list). */
export const aiModelAddSchema = z.object({ modelId: z.string().trim().min(1).max(200), displayName: z.string().trim().max(100).optional(), kind: z.enum(['chat', 'image']).optional() });

/** A ComfyUI workflow (API format) with placeholders such as {{prompt}}; each one is an image model of its connection. */
export const aiComfyWorkflowSchema = z.object({
  name: z.string().trim().min(1).max(80),
  workflow: z.record(z.string(), z.unknown()).refine((w) => JSON.stringify(w).length <= 1_000_000, 'Workflow ist zu groß'),
});
export interface AiComfyWorkflowDTO {
  id: string;
  name: string;
  /** Placeholders found in it. */
  placeholders: string[];
  createdAt: string;
}

/** Whose quota a model draws from (2.35, P2): the account behind the connection, not the maker of the model. */
export type AiQuota = 'anthropic' | 'google' | 'openai' | 'local' | 'api';
/** Family of a model by its id (Claude, Gemini, GPT …) – an Opus over Antigravity is `anthropic` with quota `google`. */
export type AiVendor = 'anthropic' | 'google' | 'openai' | 'meta' | 'qwen' | 'mistral' | 'deepseek' | 'other';
/** Where a model comes from (2.35, P2): shown as symbols instead of "(Abo)" in its name. */
export interface AiModelSource {
  vendor: AiVendor;
  quota: AiQuota;
  /** A plan through a client (Claude Code, Antigravity, ChatGPT), an API key, or a server of one's own. */
  access: 'plan' | 'api' | 'local';
  client: 'claude-code' | 'antigravity' | 'chatgpt' | null;
  /** Name of the connection – only when the user has more than one with the same quota. */
  account?: string;
}

/** Family of a model by its id ("claude-opus-5-5", "gemini-4-neon", "gpt-oss:120b", "qwen3.8-27b" …). */
export function modelVendor(modelId: string): AiVendor {
  const id = modelId.toLowerCase().replace(/^[a-z0-9-]+\//, '');
  if (/^(claude|opus|sonnet|haiku|fable)\b/.test(id) || /(^|[/:-])claude/.test(modelId.toLowerCase())) return 'anthropic';
  if (/^(gemini|gemma|imagen|veo)/.test(id) || /(^|\/)google\//.test(modelId.toLowerCase())) return 'google';
  if (/^(gpt|o\d|chatgpt|dall-e|codex)/.test(id) || /(^|\/)openai\//.test(modelId.toLowerCase())) return 'openai';
  if (/^(llama|meta-llama)/.test(id)) return 'meta';
  if (/^(qwen|qwq)/.test(id)) return 'qwen';
  if (/^(mistral|ministral|mixtral|magistral|devstral|codestral|pixtral)/.test(id)) return 'mistral';
  if (/^deepseek/.test(id)) return 'deepseek';
  return 'other';
}

/** A server on the own machine or network (Ollama, llama.cpp, LM Studio …): no one's quota. */
export function isLocalUrl(url: string): boolean {
  let host = '';
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, '');
  } catch {
    return false;
  }
  if (!host) return false;
  if (host === 'localhost' || host === '::1' || host === '0.0.0.0' || host === 'host.docker.internal' || !host.includes('.')) return true;
  if (/^::ffff:/.test(host) || /^fe80:/.test(host) || /^169\.254\./.test(host)) return true;
  if (/\.(local|lan|internal|home|localhost)$/.test(host)) return true;
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true;
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)) return true; // Tailscale / CGNAT
  return /^f[cd][0-9a-f]{2}:/.test(host);
}

// Ollama on ollama.com (its cloud) is someone's quota; on one's own machine it is not (P2-05).
const LOCAL_TYPES = new Set(['comfyui', 'sdwebui']);

/** Source of a model of a connection (2.35, P2): quota, access and client from the connection, family from the id. */
export function modelSource(type: string, baseUrl: string, modelId: string): AiModelSource {
  const vendor = modelVendor(modelId);
  const client = type === 'claude-code' || type === 'antigravity' || type === 'chatgpt' ? type : null;
  let quota: AiQuota;
  if (type === 'claude-code' || type === 'anthropic') quota = 'anthropic';
  else if (type === 'antigravity' || type === 'google') quota = 'google';
  else if (type === 'chatgpt') quota = 'openai';
  else if (LOCAL_TYPES.has(type) || isLocalUrl(baseUrl) || (type === 'ollama' && !baseUrl)) quota = 'local';
  else if (type === 'openai' && /(^|\.)openai\.com$/i.test(hostOf(baseUrl))) quota = 'openai';
  else quota = 'api';
  return { vendor, quota, access: client ? 'plan' : quota === 'local' ? 'local' : 'api', client };
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

/** A model name of the history without the "(Abo)" names had before 2.35 (the source is shown as a symbol now). */
export const planlessName = (name: string): string => name.replace(/\s*\(Abo\)\s*$/, '');

/** A model as users see it (no URLs, keys or access lists). */
export interface AiModelInfo {
  id: string;
  name: string;
  modelId: string;
  vision: boolean;
  /** Thinking can be switched on and off. */
  thinking: boolean;
  /** Reasoning levels offered by the slider (empty = it does not think). */
  efforts: AiEffort[];
  isDefault: boolean;
  provider: AiProviderType;
  /** Whose quota and how (2.35): symbols in the picker instead of "(Abo)". */
  source?: AiModelSource;
  /** Model belongs to a personal connection of the signed-in user. */
  isOwn?: boolean;
  kind: 'chat' | 'image';
  /** Image models: capabilities and the admin's defaults. */
  image?: { caps: AiImageCaps; defaults: AiImageParams };
}

/* ---------------- admin: server settings ---------------- */

/** Travel modes of the routing server (OSRM profile names). */
export const AI_ROUTING_PROFILES = ['driving', 'cycling', 'foot'] as const;
export type AiRoutingProfile = (typeof AI_ROUTING_PROFILES)[number];

/** Road routes (2.20): base URL of an OSRM-compatible server, set by the admin only (coordinates of the stops go there). */
export const aiRoutingSettingsSchema = z.object({
  url: z
    .string()
    .trim()
    .max(500)
    .refine((v) => v === '' || /^https?:\/\/[^\s/]/i.test(v), 'Nur http(s)-Adressen'),
  profile: z.enum(AI_ROUTING_PROFILES),
});

/** 2.26: limits of the web search as a tool (admin settings `webSearch.searchSteps` / `searchesPerStep`). */
export const AI_SEARCH_STEPS_MAX = 20;
export const AI_SEARCHES_PER_STEP_MAX = 10;

export const aiServerSettingsSchema = z.object({
  enabled: z.boolean(),
  /** Model used for automatic chat titles ('' = the chat's model). */
  titleModel: z.string().max(64),
  /**
   * Context length (`num_ctx`) the task model's short tasks send to Ollama (2.25, R3-O04) while that model has none of its
   * own in the app: keeps a small task model from taking Ollama's default window (65 536 → ~10 GB VRAM). 0 = send none.
   */
  taskContextLength: z.number().int().min(0).max(262_144),
  systemPrompt: z.string().max(20_000),
  params: aiParamsSchema,
  files: z.object({
    enabled: z.boolean(),
    maxSizeMb: z.number().int().min(1).max(100),
    maxPerMessage: z.number().int().min(1).max(20),
    /** Space of one user's file library (2.23, MB; 0 = no limit). */
    libraryMaxMb: z.number().int().min(0).max(1_000_000),
  }),
  images: z.boolean(),
  autoTitle: z.boolean(),
  /** Chats untouched for this many days are deleted (0 = keep forever). */
  retentionDays: z.number().int().min(0).max(3650),
  /** Messages per user and minute. */
  rateLimitPerMinute: z.number().int().min(1).max(600),
  /** Simultaneous answers per user. */
  maxParallel: z.number().int().min(1).max(10),
  /** Waiting messages in the style of Claude Code ("Grübelt …"). */
  statusMessages: z.boolean(),
  /** Notice under the chat input. */
  banner: z.string().max(500),
  /** Web search through a SearXNG instance (JSON format must be enabled there). */
  webSearch: z.object({
    enabled: z.boolean(),
    /** Base URL ("http://searxng:8080") or a template with <query> / {query}. */
    url: z.string().trim().max(500),
    /** Results given to the model. */
    results: z.number().int().min(1).max(20),
    /** Loads the text of the best results (otherwise only the snippets). */
    fetchPages: z.boolean(),
    pagesToFetch: z.number().int().min(1).max(10),
    /** Lets the task model turn the question into search queries. */
    queryGeneration: z.boolean(),
    /** "tool": the model searches itself, as often as it needs (function calling, also while thinking); "before": one search before the answer. */
    mode: z.enum(['tool', 'before']),
    /** Comma-separated SearXNG engines (empty: the instance's defaults; choices in its web UI live in a cookie). */
    engines: z.string().trim().max(1000),
    /** Search language passed to SearXNG ("de", "auto" …; empty: the instance's default). */
    language: z.string().trim().max(20),
    /** 2.26: steps of an answer in which the model may search ("tool" mode); later searches are turned down. */
    searchSteps: z.number().int().min(1).max(AI_SEARCH_STEPS_MAX),
    /** 2.26: searches per step ("tool" mode). */
    searchesPerStep: z.number().int().min(1).max(AI_SEARCHES_PER_STEP_MAX),
  }),
  /** Users may let the AI remember facts about them. */
  memory: z.boolean(),
  /** Suggested follow-up questions under the last answer. */
  followUps: z.boolean(),
  /** Prompt suggestions in an empty chat. */
  suggestions: z.array(z.string().trim().min(1).max(300)).max(12),
  /** Skills (Agent Skills format, 2.14). */
  skills: z.object({
    enabled: z.boolean(),
    /** Users may import and write skills of their own (besides the admin's global ones). */
    userSkills: z.boolean(),
  }),
  /** MCP servers (2.14). */
  mcp: z.object({
    enabled: z.boolean(),
    /** Servers of users (right "ai.mcp") may be in the local network (else only public addresses). */
    userPrivateHosts: z.boolean(),
    /** Tools may show interactive views (MCP Apps, 2.20). */
    appsEnabled: z.boolean(),
    /** https origins MCP app views may reach (`_meta.ui.csp`); empty: no network at all (2.20). */
    appsCspAllowlist: mcpAppsAllowlistSchema,
  }),
  /** Tool calls of the model (web search, skills, MCP; 2.14). */
  tools: z.object({
    /** Turns of an answer in which tools run (the model may call several per turn). */
    maxTurns: z.number().int().min(1).max(50),
    maxCallsPerTurn: z.number().int().min(1).max(10),
    /** Time limit of one call (MCP servers can set their own). */
    timeoutSec: z.number().int().min(5).max(600),
    /** How long a call waits for the user's OK before it counts as turned down. */
    approvalMinutes: z.number().int().min(1).max(60),
    /** The model may run Python/bash in the sandbox (`run_code`; 2.14.0 follow-up). */
    codeEnabled: z.boolean(),
    /** Whether a code run waits for the user's OK ("ask", default) or runs right away ("auto"). */
    codeApproval: z.enum(['ask', 'auto']),
    /** The model may search and read the user's notes (read only). */
    vaultEnabled: z.boolean(),
    /** It may also create vaults and write notes (each time with the user's OK; 2.14.0). */
    vaultWriteEnabled: z.boolean(),
    /** Interactive views in answers (2.20, ```vault-ui) and the question card `ask_user`. */
    uiEnabled: z.boolean().default(true),
    /** Mini apps with code of the model (2.20, ```vault-app), run in a sandboxed iframe without network. */
    appsEnabled: z.boolean().default(true),
    /** Mini apps may ask the AI (2.20, `vault.ai.ask`): one question without tools or history, after the user's consent per app. */
    appsAiEnabled: z.boolean().default(true),
    /** Model of the tier "stark" of `vault.ai.ask` ('' = like "standard": the chat's model, else the user's default). */
    appsAiModel: z.string().max(64).default(''),
  }),
  /** Image generation (2.17.0). */
  imageGen: z.object({
    enabled: z.boolean(),
    /** Model of the image tool and of the editor ('' = the first image model the user may use). */
    defaultModel: z.string().max(64),
    /** Chat models may make pictures through the tools `image_generate` / `image_edit`. */
    tool: z.boolean(),
    toolApproval: z.enum(['ask', 'auto']),
    maxPerRequest: z.number().int().min(1).max(10),
    /** Pictures per user and day (0 = no limit). */
    dailyLimit: z.number().int().min(0).max(100_000),
    timeoutSec: z.number().int().min(10).max(1800),
    /** The prompt helper (task model) rewrites prompts: never, when the user asks, always. */
    enhance: z.enum(['off', 'optional', 'always']),
    /** A chat model that can see gets the pictures it made (to check and improve them). */
    visionFeedback: z.boolean(),
    maskEditor: z.boolean(),
    /** Largest picture kept (MB). */
    maxSizeMb: z.number().int().min(1).max(100),
  }),
  /** Live voice mode (2.18 beta). */
  voice: aiVoiceSettingsSchema,
  /** Similar notes over embeddings (2.19, K4). */
  embeddings: aiEmbeddingSettingsSchema,
  /** Writing suggestions in the editor (2.19, K9). */
  ghostText: aiGhostSettingsSchema,
  /** Road routes for maps of interactive views (2.20): an OSRM-compatible server ('' = off, straight lines only). */
  routing: aiRoutingSettingsSchema,
  /** Goals and scheduled tasks (2.22). */
  automation: aiAutomationSettingsSchema.default(AI_AUTOMATION_DEFAULTS),
});
export type AiServerSettings = z.infer<typeof aiServerSettingsSchema>;

/** Whether the server of the admin's task model answers (2.24, R2-01; `GET /admin/ai/task-model-status`). */
export interface AiTaskModelStatus {
  modelId: string;
  name: string;
  connection: string;
  /** null: not checkable (Claude plan through the CLI). */
  reachable: boolean | null;
  checkedAt?: string;
  /** Error code of the failed connect (ECONNREFUSED, ETIMEDOUT, ENOTFOUND …). */
  error?: string;
  /**
   * 2.25 (R3-O04): the task model and the default chat model run on the same Ollama server and do not fit into its
   * VRAM together – seen in `/api/ps` (one was pushed out right after the other was used). Sizes in bytes where known.
   */
  vram?: AiTaskModelVram;
}
export interface AiTaskModelVram {
  mainName: string;
  /** Bytes the models took when last seen loaded (null: not seen). */
  mainBytes: number | null;
  taskBytes: number | null;
  /** When this was seen (ISO). */
  seenAt: string;
}
export const aiServerSettingsPatchSchema = aiServerSettingsSchema.partial().extend({
  params: aiParamsPatchSchema.optional(),
  files: aiServerSettingsSchema.shape.files.partial().optional(),
  webSearch: aiServerSettingsSchema.shape.webSearch.partial().optional(),
  tools: aiServerSettingsSchema.shape.tools.partial().optional(),
  skills: aiServerSettingsSchema.shape.skills.partial().optional(),
  mcp: aiServerSettingsSchema.shape.mcp.partial().optional(),
  imageGen: aiServerSettingsSchema.shape.imageGen.partial().optional(),
  // Old field names (`ttsStyle`, `toneMode`) are taken over into `tone` (2.18.1, L-48).
  voice: aiVoiceSettingsPatchSchema.optional(),
  embeddings: aiEmbeddingSettingsSchema.partial().optional(),
  ghostText: aiGhostSettingsSchema.partial().optional(),
  routing: aiRoutingSettingsSchema.partial().optional(),
  automation: aiAutomationSettingsSchema.partial().optional(),
});

/** A change of the server settings: sections may be given in part. */
export type AiServerSettingsPatch = Partial<Omit<AiServerSettings, 'params' | 'files' | 'webSearch' | 'tools' | 'skills' | 'mcp' | 'imageGen' | 'voice' | 'embeddings' | 'ghostText' | 'routing' | 'automation'>> & {
  automation?: Partial<AiServerSettings['automation']>;
  routing?: Partial<AiServerSettings['routing']>;
  embeddings?: Partial<AiServerSettings['embeddings']>;
  ghostText?: Partial<AiServerSettings['ghostText']>;
  voice?: Partial<AiServerSettings['voice']>;
  imageGen?: Partial<AiServerSettings['imageGen']>;
  mcp?: Partial<AiServerSettings['mcp']>;
  skills?: Partial<AiServerSettings['skills']>;
  params?: Partial<AiParams>;
  files?: Partial<AiServerSettings['files']>;
  webSearch?: Partial<AiServerSettings['webSearch']>;
  tools?: Partial<AiServerSettings['tools']>;
};

export const AI_SERVER_DEFAULTS: AiServerSettings = {
  enabled: true,
  titleModel: '',
  taskContextLength: 8192,
  systemPrompt: '',
  params: { temperature: null, topP: null, maxTokens: null, contextLength: null },
  files: { enabled: true, maxSizeMb: 10, maxPerMessage: 5, libraryMaxMb: 0 },
  images: true,
  autoTitle: true,
  retentionDays: 0,
  rateLimitPerMinute: 20,
  maxParallel: 2,
  statusMessages: true,
  banner: 'KI kann Fehler machen. Wichtige Angaben bitte prüfen.',
  webSearch: { enabled: false, url: '', results: 6, fetchPages: true, pagesToFetch: 3, queryGeneration: true, mode: 'tool', engines: '', language: '', searchSteps: 8, searchesPerStep: 3 },
  memory: true,
  followUps: true,
  suggestions: ['Fasse einen Text für mich zusammen', 'Erkläre mir ein Konzept einfach', 'Hilf mir, eine E-Mail zu formulieren', 'Gib mir Ideen für ein Projekt'],
  skills: { enabled: true, userSkills: true },
  mcp: { enabled: true, userPrivateHosts: false, appsEnabled: true, appsCspAllowlist: [] },
  tools: { maxTurns: 20, maxCallsPerTurn: 5, timeoutSec: 60, approvalMinutes: 10, codeEnabled: true, codeApproval: 'ask', vaultEnabled: true, vaultWriteEnabled: true, uiEnabled: true, appsEnabled: true, appsAiEnabled: true, appsAiModel: '' },
  imageGen: { enabled: true, defaultModel: '', tool: true, toolApproval: 'ask', maxPerRequest: 4, dailyLimit: 0, timeoutSec: 300, enhance: 'optional', visionFeedback: false, maskEditor: true, maxSizeMb: 25 },
  voice: AI_VOICE_DEFAULTS,
  embeddings: AI_EMBEDDING_DEFAULTS,
  ghostText: AI_GHOST_DEFAULTS,
  routing: { url: '', profile: 'driving' },
  automation: AI_AUTOMATION_DEFAULTS,
};

/** What clients need to know about Ask AI (part of /ai/models). */
/**
 * Writing suggestions for this user. Not local: `recipient` (model and connection) and `consentKey`, which the user must
 * have agreed to (`editor.ghostCloudConsent`, `ghostConsented`); another model or connection has another key.
 * `plan`: over a subscription, each suggestion uses its allowance.
 */
export interface AiGhostInfo {
  model: string;
  local: boolean;
  recipient?: string;
  consentKey?: string;
  plan?: boolean;
}

/** Suggestions may be asked for: a local model, or the user agreed to exactly this recipient. */
export const ghostConsented = (ghost: AiGhostInfo, consent: string) => ghost.local || (!!ghost.consentKey && ghost.consentKey === consent);

export interface AiClientConfig {
  models: AiModelInfo[];
  /** Tool families the user's groups do not allow (2.25, `AI_TOOL_FAMILIES`): their switches are hidden. */
  blockedTools?: string[];
  defaultModel: string | null;
  files: { enabled: boolean; maxSizeMb: number; maxPerMessage: number };
  images: boolean;
  statusMessages: boolean;
  banner: string;
  /** Web search is set up (users switch it on per message). */
  webSearch: boolean;
  /** Users may use the memory. */
  memory: boolean;
  followUps: boolean;
  suggestions: string[];
  /** Skills are on (2.14); `userSkills`: users may add their own. */
  skills: { enabled: boolean; userSkills: boolean; scripts: boolean };
  /** MCP servers the user may use (2.14); `own`: the user may add remote servers of their own. */
  mcp: { servers: AiMcpUserServer[]; own: boolean; /** Tools may show interactive views (MCP Apps, 2.20). */ apps?: boolean };
  /** Built-in tools (2.14.0 follow-up): `code` = running code is on and the sandbox answers; `vault` = notes tools on; `routing` = road routes for maps of views (2.20). */
  tools: { code: boolean; codeOff: string | null; vault: boolean; ui?: boolean; apps?: boolean; appsAi?: boolean; routing?: boolean };
  /** Image generation (2.17.0): null = off or no image model for this user. */
  imageGen: { tool: boolean; maskEditor: boolean; enhance: 'off' | 'optional' | 'always'; defaultModel: string | null; maxPerRequest: number; dailyLimit: number; usedToday: number } | null;
  /** Live voice mode (2.18 beta): null = off. */
  live: AiLiveConfig | null;
  /** Writing suggestions in the editor (2.19, K9): null = off by the admin or no model this user may use; `model` its name, `local`: the text stays in the own network. */
  ghostText?: AiGhostInfo | null;
  /** Similar notes (2.19, K4) are switched on (for some vaults). */
  similarNotes?: boolean;
  /** Goals and scheduled tasks (2.22). */
  automation?: AiAutomationInfo;
  /** User may create and manage their own AI connections (`ai.connections`). */
  canManageOwnConnections?: boolean;
  /** URL where users view their ChatGPT plan usage. */
  chatgptUsageUrl?: string;
}

/* ---------------- chats ---------------- */

export interface AiAttachment {
  id: string;
  name: string;
  mime: string;
  size: number;
  /** `file`: made by a tool (a skill's script), only for download. */
  kind: 'image' | 'text' | 'file';
  /**
   * Path in the chat's workspace of a file `run_code` made (2.23.0): the same path in the same answer replaces the
   * earlier attachment, and `show_files` picks among these which stay under the answer.
   */
  path?: string;
}

/** The files of a chat (2.14.0, dialog "Dateien"). */
export interface AiChatFiles {
  /** Sent with questions. */
  uploaded: (AiAttachment & { createdAt: string })[];
  /** Made by tools for answers (scripts, code). */
  made: (AiAttachment & { createdAt: string })[];
  /** The folder of code runs (kept between questions). */
  workspace: { path: string; size: number }[];
}

export type AiMessageStatus = 'done' | 'streaming' | 'error' | 'stopped';

/** A web page found by the web search (cited as [n] in the answer). */
export interface AiSource {
  n: number;
  title: string;
  url: string;
  snippet: string;
  /** The text of the page was given to the model (not only the snippet). */
  fetched: boolean;
  /** A note of the user's vaults (2.19, K2/K3: "Aus dem Vault"); `url` is empty then. */
  note?: AiSourceNote;
}

/** Options of a question (kept for regenerating). */
export interface AiAskOptions {
  webSearch?: boolean;
  /** null/undefined = the model's default. */
  think?: boolean | null;
  /** Reasoning level while thinking (undefined = the user's default). */
  effort?: AiEffort;
  /** Skills called with /name (2.14): their instructions go with this and the following questions. */
  skills?: { id: string; name: string }[];
  /** MCP servers switched on for this question (2.14; missing = those on by default). */
  mcp?: string[];
  /** Built-in tools switched on or off for this question (missing = the user's default). */
  tools?: AiToolSwitches;
  /** A question to an image model (2.17.0): parameters, pictures to edit, mask (stored as a file: its id). */
  image?: Omit<AiImageAsk, 'mask'> & { maskId?: string };
  /** Search the vaults before the answer (2.19, K2); `vaultScope`: only this vault (the AI panel's). */
  vaultKnowledge?: boolean;
  vaultScope?: string;
  /**
   * The scope of a scheduled task's run (2.24; set by the server only, never by a request): vault tools, knowledge and
   * notes outside it are invisible. Missing or `all` = every vault the user may read.
   */
  scope?: AiScheduleScope;
}

/** Built-in tools of a question: running code, the notes of the vaults, skills the model loads itself. */
export interface AiToolSwitches {
  code?: boolean;
  vault?: boolean;
  /** Writing into the vaults (2.24: scheduled tasks; missing = with `vault`). */
  vaultWrite?: boolean;
  skills?: boolean;
  /** Making pictures (2.17.0). */
  images?: boolean;
  /** Interactive views and questions to the user (2.20). */
  ui?: boolean;
  /** Mini apps with code (2.20). */
  apps?: boolean;
  /** Searching and reading the file library "Dateien" (2.24: `files_search`, `files_read`). */
  files?: boolean;
}
export const aiToolSwitchesSchema = z.object({ code: z.boolean().optional(), vault: z.boolean().optional(), vaultWrite: z.boolean().optional(), skills: z.boolean().optional(), images: z.boolean().optional(), ui: z.boolean().optional(), apps: z.boolean().optional(), files: z.boolean().optional() });

/** What happened besides the text of an answer. */
export interface AiMessageExtra {
  /** Names of attachments deleted in the library "Dateien" (2.23): the message shows "Datei gelöscht" instead. */
  filesDeleted?: string[];
  sources?: AiSource[];
  searchQueries?: string[];
  /** The web search failed or found nothing (shown under the answer). */
  searchError?: string;
  /** The note (and selection) a question is about (2.15.0, AI panel in the vault). */
  context?: AiNoteContext;
  /** Notes and folders picked as context (2.19, K1: `@`, `[[`, dragged from the tree), as they were when asked. */
  contexts?: AiNoteContext[];
  /** The vault search before the answer (2.19, K2); its notes are in `sources` with `note`. */
  vaultSearch?: AiVaultSearchInfo;
  /** The knowledge of the chat's folder that went along (2.19, K3). */
  knowledge?: AiKnowledgeInfo;
  /** The tool turns were used up: the answer says where it stands, "Weiter" continues (2.15.0). */
  toolLimit?: boolean;
  /** The answer stopped at the token limit (max. tokens or the context window), not by itself. */
  truncated?: boolean;
  /** Cut off by a restart of the server, not stopped by the user (2.18.2, Q-128): "Weitermachen" or try again. */
  interrupted?: boolean;
  /** Why the answer failed (2.25.1, D1: the hint in the chat list); owner only. */
  errorReason?: AiChatErrorReason;
  /** Older messages of the conversation that did not fit the context window and were not sent (2.18.2, Q-82). */
  contextTrimmed?: number;
  /** Order of the answer's parts when the model thinks again after writing or searches in between (2.12). */
  steps?: AiStep[];
  /** A tool call waits for the user's OK (2.14): shown as a card in the answer until decided. */
  pendingApproval?: AiPendingApproval;
  followUps?: string[];
  /** Memories saved after this answer. */
  memories?: AiMemoryNote[];
  /** Options of a question. */
  options?: AiAskOptions;
  edited?: boolean;
  /** An answer of an image model (2.17.0): prompt, parameters, seeds. */
  image?: AiImageMeta;
  /** Spoken in the live mode (2.18 beta): a question (tone, what the camera showed) or an answer (interrupted). */
  live?: AiLiveTurn & AiLiveAnswer;
  /** The second answer of a comparison of two models (2.19, K11): the first one and which was picked. */
  arena?: AiArena;
  /** Kept values of the interactive views of an answer (2.20), by block number. */
  uiState?: Record<string, Record<string, unknown>>;
  /** Versions of a view made by "Bearbeiten lassen" (2.20), by block number. */
  uiVersions?: Record<string, AiUiVersions>;
  /** Consent of the user that a mini app of this answer may ask the AI (2.20, `vault.ai.ask`), by block number. */
  appAi?: Record<string, boolean>;
  /** A question sent by a view (2.20): shown as a chip; the content holds the values for the model. */
  uiInput?: AiUiInput;
  /** Values the user set in the cards of the latest answers, sent silently with the question (2.20); no chip. */
  uiContext?: AiUiContextEntry[];
  /** The passage of an earlier answer the question quotes (2.21). */
  quote?: AiQuote;
  /**
   * What the answer's last call to the model held (2.21): `context` input tokens as the provider counted them (the real
   * fill of the window; the ring takes it), `cached` of that from the cache, `turns` calls with tools before.
   */
  usage?: AiAnswerUsage;
  /** The model asks the user (tool `ask_user`, 2.20): the form card, also after it was answered. */
  pendingAsk?: AiPendingAsk;
  /** What the MCP app views of this answer set as model context (`ui/update-model-context`, 2.20), by tool step id. */
  mcpAppContext?: Record<string, AiMcpAppContext>;
  /** A question the server sent on its own (2.22): the next turn of a goal, a queued message, a scheduled task. */
  auto?: AiAutoMark;
  /** A question that interrupted the answer before it (2.22): shown with "Korrektur". */
  correction?: boolean;
}

export interface AiMessageDTO {
  id: string;
  parentId: string | null;
  role: 'user' | 'assistant';
  content: string;
  /** Thoughts of a reasoning model before the answer ('' = none). */
  reasoning: string;
  reasoningMs: number | null;
  extra: AiMessageExtra;
  /** Model of an answer (id of the admin's model entry). */
  modelId: string | null;
  modelName: string | null;
  attachments: AiAttachment[];
  status: AiMessageStatus;
  error: string | null;
  tokensIn: number | null;
  tokensOut: number | null;
  durationMs: number | null;
  createdAt: string;
  /** The user's rating of an answer (2.19, K12). */
  feedback?: AiFeedback;
}

export interface AiChatSummary {
  id: string;
  title: string;
  folderId: string | null;
  pinned: boolean;
  archived: boolean;
  /** Not listed, never remembered, deleted soon. */
  temporary: boolean;
  modelId: string | null;
  createdAt: string;
  updatedAt: string;
  /** Tags of the chat (2.19, K10), sorted; missing = none. */
  tags?: string[];
  /** The chat is a fork (2.25, C1): where it came from; missing = not a fork. */
  forkOf?: AiForkOf;
  /** How many forks were made of this chat (2.25, C1; by anyone); missing = 0. */
  forkCount?: number;
  /** 2.25 (Paket B): 'viewer' for someone else's chat the caller may read (shared, or in a shared folder); missing = own. */
  access?: 'owner' | 'viewer';
  /** 2.25 (Paket B): owner of someone else's chat (missing = own chat). */
  owner?: UserSummary;
  /** 2.25 (Paket B): own chat shared with this many users/groups (missing = 0). */
  sharedWith?: number;
  /** 2.25.1 (D1): waits for the user's OK or its last answer failed – the hint in the chat list; missing = nothing. */
  attention?: AiChatAttention;
}

/** Where a fork came from (2.25, C1). */
export interface AiForkOf {
  /** The original; null once it was deleted ("Original gelöscht"). */
  chatId: string | null;
  /** The last copied message of the original (null: the original had no messages). */
  messageId: string | null;
  /** Its copy in this chat: where the "Fork ab hier" line goes (null: nothing copied). */
  atMessageId: string | null;
  /** The whole visible chat was forked ("Forken"), not "Ab hier forken" before its end. */
  whole: boolean;
  /** How many messages were copied ("ab Nachricht 2"). */
  copied: number;
  /** Title of the original – only while the caller may read it. */
  title?: string;
  /** The original was deleted. */
  deleted?: boolean;
  createdAt: string;
}

/** Owner of a chat in the fork bar (2.25, C1): only the name. */
export interface AiChatOwner {
  id: string;
  name: string;
}

/** A chat in the fork bar (2.25, C1, `GET /ai/chats/:id/forks`). */
export interface AiChatForkItem {
  /** Null for a chat the caller may not read (someone else's fork: only name and date). */
  id: string | null;
  /** Only for a chat the caller may read. */
  title?: string;
  owner: AiChatOwner;
  createdAt: string;
  /** The chat asked for (`:id`). */
  current: boolean;
  /** The caller's own chat. */
  mine: boolean;
}

/** Original and forks of a chat (2.25, C1; 2.35 the whole line): the original is the first chat of the line of `:id` (or `:id` itself). */
export interface AiChatForks {
  /** Missing when `:id` is a fork whose original was deleted, or when it is neither a fork nor has forks. */
  original?: AiChatForkItem;
  /** Forks of the original, oldest first: the caller's and readable ones with title, others' only with name and date. */
  forks: (AiChatForkItem & { whole: boolean; copied: number; /** Place in the line's tree (2.35): "1.2" = second fork of the first fork. */ path?: string })[];
}

export const aiForkChatSchema = z.object({ messageId: id.optional() }).strict();

/** A chat about a note of a vault (2.15.0, AI panel): `path` is the note of its latest question there. */
export interface AiVaultChat extends AiChatSummary {
  path: string;
  /** The first question about the vault (shown while the chat has no title yet). */
  question: string;
}

/** A chat found by Spotlight or the sidebar: the snippet is HTML (escaped text, the match in <mark>). */
export interface AiChatSearchHit {
  id: string;
  title: string;
  snippet: string;
  updatedAt: string;
  /** The first message holding the match (2.18.2, Q-47: the jump to it); null when only the title matched. */
  messageId: string | null;
  /** Found in the archive (`archived=1`). */
  archived: boolean;
  /** 2.25 (Paket B): someone else's chat the caller may read (its owner); missing = own chat. */
  owner?: UserSummary;
}

export interface AiChatDTO extends AiChatSummary {
  messages: AiMessageDTO[];
  currentLeafId: string | null;
  systemPrompt: string;
  params: AiParams;
  /** The preset applied to this chat last (2.21; null: none, or it was deleted). */
  presetId: string | null;
  /** 2.32 (C): the chat's memory – 'inherit' follows its folder's switch, 'on'/'off' override it. */
  memory: AiChatMemoryMode;
  /** The chat's goal (2.22; null: none). */
  goal?: AiGoalDTO | null;
  /** Questions waiting until the running answer ends (2.22). */
  queue?: AiChatQueueState;
  /**
   * 2.25 (S-181, owner only): the chat lies in a shared folder whose instructions or knowledge come from someone else –
   * reading tools on the asker's own data ask once per chat. Missing: none of that.
   */
  foreignFolder?: AiForeignFolder;
}

/** Instructions/knowledge of a shared folder by someone else (2.25, S-181). */
export interface AiForeignFolder {
  folderId: string;
  folderName: string;
  /** Who changed them last (null: the account is gone). */
  by: UserSummary | null;
  at: string;
  what: 'instructions' | 'knowledge' | 'both';
  /** The chat allowed the reading tools for this version already. */
  consent: boolean;
}

export const AI_CHAT_MEMORY_MODES = ['inherit', 'on', 'off'] as const;
export type AiChatMemoryMode = (typeof AI_CHAT_MEMORY_MODES)[number];

/**
 * 2.32 (C): whether a chat uses the memory – the server and personal switches (`enabled`), never a temporary chat,
 * then the chat's own choice, else its folder's switch (live; missing = on).
 */
export function chatMemoryActive(enabled: boolean, chat: { temporary?: boolean; memory?: AiChatMemoryMode }, folder: { memory?: boolean | null } | null | undefined): boolean {
  if (!enabled || chat.temporary) return false;
  if (chat.memory === 'on') return true;
  if (chat.memory === 'off') return false;
  return folder?.memory !== false;
}

export const aiCreateChatSchema = z.object({
  title: z.string().trim().max(200).optional(),
  folderId: id.nullable().optional(),
  modelId: id.nullable().optional(),
  temporary: z.boolean().optional(),
});

/** Longest chat title and folder name (the rename dialogs stop there, Q-129). */
export const AI_CHAT_TITLE_MAX = 200;
export const AI_FOLDER_NAME_MAX = 100;
export const aiUpdateChatSchema = z
  .object({
    title: z.string().trim().min(1).max(AI_CHAT_TITLE_MAX),
    folderId: id.nullable(),
    pinned: z.boolean(),
    archived: z.boolean(),
    modelId: id.nullable(),
    systemPrompt: z.string().max(20_000),
    params: aiParamsPatchSchema,
    currentLeafId: id,
    /** The chat's tags (2.19, K10): replaces them; normalized by the server (`normalizeChatTags`). */
    tags: z.array(z.string().max(100)).max(50),
    /** The preset applied (2.21): shown in the chat's settings; null = none. */
    presetId: id.nullable(),
    /** 2.32 (C): the chat's memory ('inherit' = the folder's switch). */
    memory: z.enum(AI_CHAT_MEMORY_MODES),
  })
  .partial();

export { aiNoteContextSchema, type AiNoteContextInput } from './ai-context.js';

/** The note of a question as stored with it (the text as it was when asked). */
export interface AiNoteContext {
  vaultId: string;
  vaultName: string;
  path: string;
  title: string;
  /** The note's text (cut); missing when only the selection goes along. */
  text?: string;
  selection?: string;
  /** 2.19 (K1): a folder (its notes in `notes`); missing = a note. */
  kind?: 'note' | 'folder';
  /** The notes of a folder that went along. */
  notes?: AiContextNote[];
  /** Not sent: read-protected (also unlocked), gone, or over the budget (the chip says "ausgelassen"). */
  leftOut?: AiNoteLeftOut;
  /** Notes of a folder left out: read-protected ones, and those over the budget. */
  protectedNotes?: number;
  moreNotes?: number;
  /** The text was shortened to the budget. */
  cut?: boolean;
}

export interface AiAnswerUsage {
  context?: number;
  cached?: number;
  turns?: number;
  /**
   * Tokens the first call held beyond what the context ring estimates (tool descriptions, the provider's own prompt,
   * knowledge, a tokenizer below 4 characters per token): the ring adds it for the next question with this model.
   */
  overhead?: number;
  /** Of the answer's whole input (`tokensIn`, all calls) the part read from the provider's cache (2.28): cheap. */
  cachedIn?: number;
}

/** A passage of an earlier answer the question is about (2.21: select text in an answer, "Fragen"). */
export const AI_QUOTE_MAX = 4000;
export const aiQuoteSchema = z.object({ text: z.string().trim().min(1).max(AI_QUOTE_MAX), messageId: id.optional() });
export type AiQuote = z.infer<typeof aiQuoteSchema>;

export const aiSendMessageSchema = z.object({
  /** Message the new one answers to (null = first message; a user message's parent for an edit). */
  parentId: id.nullable(),
  content: z.string().max(200_000),
  attachments: z.array(id).max(20).default([]),
  modelId: id.optional(),
  webSearch: z.boolean().optional(),
  think: z.boolean().nullable().optional(),
  effort: z.enum(AI_EFFORTS).optional(),
  /** Skills called with /name (ids). */
  skills: z.array(id).max(3).optional(),
  /** MCP servers switched on for this question (ids; missing = those on by default). */
  mcp: z.array(id).max(50).optional(),
  /** Built-in tools on or off for this question (missing = the user's default). */
  tools: aiToolSwitchesSchema.optional(),
  /** The note (and selection) the question is about (2.15.0). */
  context: aiNoteContextSchema.optional(),
  /** More notes and folders as context (2.19, K1); read with the user's rights, protected ones left out. */
  notes: z.array(aiNoteRefSchema).max(AI_NOTE_REFS_MAX).optional(),
  /** Search the vaults before answering (2.19, K2); missing = the folder's preset, else off. */
  vaultKnowledge: z.boolean().optional(),
  /** Only this vault (the AI panel); missing = every vault the user may read. */
  vaultScope: z.string().min(1).max(64).optional(),
  /** A question to an image model (2.17.0). */
  image: aiImageAskSchema.optional(),
  /** Sent by an interactive view (2.20): what the chip shows. */
  uiInput: aiUiInputSchema.optional(),
  /** Current values of the cards of the latest answers (2.20, silent context; capped at UI_CONTEXT_MAX characters). */
  uiContext: aiUiContextSchema.optional(),
  /** The quoted passage of an earlier answer (2.21): shown over the question, given to the model as data. */
  quote: aiQuoteSchema.optional(),
});
export type AiSendMessageInput = z.infer<typeof aiSendMessageSchema>;

/** `compare` (2.19, K11): the new answer is shown next to the one asked about, to pick the better one. */
export const aiRegenerateSchema = z.object({ modelId: id.optional(), compare: z.boolean().optional() });

/** Text actions on a selection in a note (2.15.0): the result replaces or follows the selection; nothing is stored. */
export const AI_TEXT_ACTIONS = ['translate', 'rephrase', 'fix', 'bullets', 'summarize', 'continue'] as const;
export type AiTextAction = (typeof AI_TEXT_ACTIONS)[number];
/** Styles of "Umformulieren". */
export const AI_REPHRASE_STYLES = ['clearer', 'formal', 'casual', 'shorter', 'longer'] as const;
export const aiTransformSchema = z.object({
  /** `tags`/`title` (2.19, K5): suggestions for the whole note; `text` is its beginning, nothing is changed. */
  action: z.enum([...AI_TEXT_ACTIONS, ...AI_SUGGEST_ACTIONS]),
  text: z.string().min(1).max(20_000),
  /** Target language (translate) or style (rephrase). */
  option: z.string().max(60).optional(),
  modelId: id.optional(),
  /** The note the text comes from (2.18.2, S-67): read-protected notes never go to a model, even unlocked. */
  vaultId: z.string().min(1).max(64),
  path: z.string().min(1).max(1000),
  /** A writing suggestion (2.19, K9, with `continue`): `text` is what stands before the cursor; the admin's model, own limit. */
  ghost: z.boolean().optional(),
});
export type AiTransformInput = z.infer<typeof aiTransformSchema>;
/** Events of a text action: the text as it comes, then the cleaned result. */
export type AiTransformEvent =
  | { type: 'delta'; text: string }
  /** `tags`: the suggested tags (vault spelling, `known`); `title`: `text` is the cleaned title (2.19, K5). */
  | { type: 'done'; text: string; model: string; tags?: AiTagSuggestion[] }
  | { type: 'error'; message: string };

/** Correction of a stored answer (like Open WebUI's "edit response"). */
export const aiEditMessageSchema = z.object({ content: z.string().max(200_000) });

/** Adds a web page as an attachment (its text). */
export const aiFetchUrlSchema = z.object({ url: z.string().trim().max(2000).regex(/^https?:\/\/\S+$/, 'URL muss mit http:// oder https:// beginnen') });

/* ---------------- skills (2.14) ---------------- */

/** Name of a skill (Agent Skills spec): lowercase letters, digits and single hyphens, at most 64 characters. */
export const AI_SKILL_NAME = /^(?!.*--)[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

export interface AiSkillFile {
  /** Path inside the skill (`scripts/run.py`). */
  path: string;
  size: number;
}

export interface AiSkillDTO {
  id: string;
  name: string;
  description: string;
  /** `own`: the user's; `global`: the admin's, for everyone allowed. */
  scope: 'own' | 'global';
  /** Switched on by its owner (the admin for global skills). */
  enabled: boolean;
  /** The user did not switch it off for themselves. */
  active: boolean;
  files: AiSkillFile[];
  hasScripts: boolean;
  source: 'upload' | 'url' | 'manual';
  /** The other fields of the frontmatter (license, compatibility, metadata, allowed-tools). */
  meta: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface AiSkillDetail extends AiSkillDTO {
  /** The instructions (SKILL.md without its frontmatter). */
  body: string;
}

/** A global skill as the admin sees it, with its access. */
export interface AiSkillAdminDTO extends AiSkillDetail {
  access: 'all' | 'restricted';
  users: string[];
  groups: string[];
}

export const aiSkillSchema = z.object({
  name: z.string().trim().regex(AI_SKILL_NAME, 'Name: nur a–z, 0–9 und einzelne Bindestriche (höchstens 64 Zeichen)'),
  description: z.string().trim().min(1, 'Beschreibung fehlt').max(1024),
  body: z.string().max(200_000),
  enabled: z.boolean().optional(),
});
export const aiSkillPatchSchema = aiSkillSchema.partial().extend({
  access: z.enum(['all', 'restricted']).optional(),
  users: z.array(id).max(1000).optional(),
  groups: z.array(id).max(1000).optional(),
});
export type AiSkillPatch = z.infer<typeof aiSkillPatchSchema>;
export const aiSkillUrlSchema = z.object({
  url: z.string().trim().max(2000).regex(/^https?:\/\/\S+$/, 'URL muss mit http:// oder https:// beginnen'),
  replace: z.boolean().optional(),
});

export interface AiSkillImportResult {
  skills: AiSkillDTO[];
  warnings: string[];
}

/* ---------------- MCP servers (2.14) ---------------- */

export const AI_MCP_TRANSPORTS = ['http', 'sse', 'stdio'] as const;
export type AiMcpTransport = (typeof AI_MCP_TRANSPORTS)[number];
/** none; bearer = a fixed token; oauth = one sign-in for everyone (the admin's, or the owner's own server); oauth_user = each user signs in. */
export const AI_MCP_AUTHS = ['none', 'bearer', 'oauth', 'oauth_user'] as const;
export type AiMcpAuth = (typeof AI_MCP_AUTHS)[number];
export type AiMcpApproval = 'auto' | 'ask' | 'never';
/** The admin's rule for one tool of a server: hidden, and whether calls run right away, ask first or never run. */
export interface AiMcpToolPolicy {
  off?: boolean;
  approval?: AiMcpApproval;
}

export interface AiMcpServerDTO {
  id: string;
  name: string;
  /** `global`: set up by the admin; `own`: a user's own remote server. */
  scope: 'global' | 'own';
  transport: AiMcpTransport;
  url: string;
  command: string;
  args: string[];
  /** Names of the environment variables and headers (the values stay on the server). */
  envKeys: string[];
  headerKeys: string[];
  hasBearer: boolean;
  auth: AiMcpAuth;
  oauth: { clientId: string; scopes: string; hasSecret: boolean };
  enabled: boolean;
  access: 'all' | 'restricted';
  users: string[];
  groups: string[];
  /** Switched on for new questions (users switch it per question in the input). */
  defaultOn: boolean;
  timeoutSec: number;
  policy: Record<string, AiMcpToolPolicy>;
  createdAt: string;
  updatedAt: string;
}

export interface AiMcpToolInfo {
  name: string;
  title?: string;
  description: string;
  readOnly: boolean;
  destructive: boolean;
  /** What applies: the admin's rule, else from the server's hints (read-only → auto, else ask). */
  approval: AiMcpApproval;
  off: boolean;
  /** The user's own rule for a shared server (2.14.0): only off, stricter, or "auto" where the admin does not forbid. */
  pref?: AiMcpToolPolicy;
}

export const aiMcpUserPrefsSchema = z.object({
  policy: z.record(z.string().max(200), z.object({ off: z.boolean().optional(), approval: z.enum(['auto', 'ask', 'never']).optional() })).refine((p) => Object.keys(p).length <= 500),
});

export interface AiMcpPromptInfo {
  name: string;
  title?: string;
  description?: string;
  arguments: { name: string; description?: string; required?: boolean }[];
}

export interface AiMcpResourceInfo {
  uri: string;
  name: string;
  title?: string;
  description?: string;
  mimeType?: string;
}

/** Result of "Verbindung testen": what the server offers, or why it failed. */
export interface AiMcpTestResult {
  ok: boolean;
  error?: string;
  /** The user (or the admin for a shared sign-in) has to sign in first. */
  needsLogin?: boolean;
  server?: { name: string; version: string };
  instructions?: string;
  tools: AiMcpToolInfo[];
  prompts: AiMcpPromptInfo[];
  resources: AiMcpResourceInfo[];
}

/** A server as a user sees it (input field, settings). */
export interface AiMcpUserServer {
  id: string;
  name: string;
  scope: 'global' | 'own';
  transport: AiMcpTransport;
  defaultOn: boolean;
  /** Each user signs in (oauth_user, or the own server with OAuth): `signedIn` says whether this user has. */
  needsSignIn: boolean;
  signedIn: boolean;
}

/** Prompts of all servers the user may use, for the /-menu. */
export interface AiMcpPromptEntry extends AiMcpPromptInfo {
  serverId: string;
  serverName: string;
}

/** Fields of an MCP server. No defaults here (Zod would apply them in a patch, too): the service fills them in. */
const mcpServerFields = {
  name: z.string().trim().min(1).max(80),
  transport: z.enum(AI_MCP_TRANSPORTS),
  url: z.string().trim().max(2000),
  command: z.string().trim().max(500),
  args: z.array(z.string().max(2000)).max(50),
  /** Replaces all variables; missing = unchanged. */
  env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).max(100), z.string().max(10_000)),
  headers: z.record(z.string().regex(/^[A-Za-z0-9-]+$/).max(100), z.string().max(10_000)),
  /** Bearer token ('' removes it; missing = unchanged). */
  bearer: z.string().max(10_000),
  auth: z.enum(AI_MCP_AUTHS),
  oauthClientId: z.string().trim().max(500),
  oauthClientSecret: z.string().max(2000),
  oauthScopes: z.string().trim().max(1000),
  enabled: z.boolean(),
  access: z.enum(['all', 'restricted']),
  users: z.array(id).max(1000),
  groups: z.array(id).max(1000),
  /** On for new questions (users switch it per question). */
  defaultOn: z.boolean(),
  timeoutSec: z.number().int().min(5).max(600),
  policy: z.record(z.string().max(200), z.object({ off: z.boolean().optional(), approval: z.enum(['auto', 'ask', 'never']).optional() })),
};
export const aiMcpServerSchema = z.object(mcpServerFields).partial().required({ name: true, transport: true });
export type AiMcpServerInput = z.infer<typeof aiMcpServerSchema>;
export const aiMcpServerPatchSchema = z.object(mcpServerFields).partial();
export const aiMcpPromptSchema = z.object({ name: z.string().min(1).max(200), arguments: z.record(z.string().max(200), z.string().max(20_000)).default({}) });
export const aiMcpResourceSchema = z.object({ uri: z.string().min(1).max(4000) });

/* ---------------- memory ---------------- */

/**
 * Fixed main categories of the memory (2.21), in the order of the prompt and the settings page; the topic below is
 * free ("Vault Server", "Familie"). Answer style first: it applies to every answer.
 */
export const AI_MEMORY_CATEGORIES = ['antwortstil', 'person', 'arbeit', 'vorlieben', 'sonstiges'] as const;
export type AiMemoryFixedCategory = (typeof AI_MEMORY_CATEGORIES)[number];
/** A fixed category or one of the user's own (2.24: "u:<id>" of `ai_memory_categories`). */
export type AiMemoryCategory = AiMemoryFixedCategory | `u:${string}`;
export const AI_MEMORY_CATEGORY_LABELS: Record<AiMemoryFixedCategory, string> = { antwortstil: 'Antwortstil', person: 'Person', arbeit: 'Arbeit & Projekte', vorlieben: 'Vorlieben', sonstiges: 'Sonstiges' };
export const AI_MEMORY_TOPIC_MAX = 40;

/* 2.24: own categories of the memory ("Aquaristik", "Laufen") besides the fixed ones. */
export const AI_MEMORY_OWN_CATEGORY_MAX = 50;
export const AI_MEMORY_CATEGORY_NAME_MAX = 40;
export const AI_MEMORY_CATEGORY_DESC_MAX = 300;
/** Key of an own category as stored with an entry. */
export const ownMemoryCategoryKey = (id: string): AiMemoryCategory => `u:${id}`;
export const isFixedMemoryCategory = (key: unknown): key is AiMemoryFixedCategory => typeof key === 'string' && (AI_MEMORY_CATEGORIES as readonly string[]).includes(key);
/** Shape of a category key in requests (fixed key or "u:<id>"); whether an own one exists is checked by the server. */
export const AI_MEMORY_CATEGORY_KEY = /^(antwortstil|person|arbeit|vorlieben|sonstiges|u:[A-Za-z0-9_-]{1,64})$/;

/** A category of the user's memory: fixed ones with their (German) label, own ones with name and description. */
export interface AiMemoryCategoryDTO {
  key: AiMemoryCategory;
  name: string;
  description: string;
  /** Own category (id set): can be renamed, described and deleted. */
  own: boolean;
  id?: string;
}
export const aiMemoryCategorySchema = z.object({
  name: z.string().trim().min(1, 'Name darf nicht leer sein').max(AI_MEMORY_CATEGORY_NAME_MAX),
  description: z.string().trim().max(AI_MEMORY_CATEGORY_DESC_MAX).optional(),
});
export const aiMemoryCategoryPatchSchema = aiMemoryCategorySchema.partial();

/**
 * All categories in the order of the settings page and the prompt: the fixed ones, the user's own between
 * "Vorlieben" and "Sonstiges", "Sonstiges" last.
 */
export function memoryCategoryList(own: { id: string; name: string; description?: string }[] = []): AiMemoryCategoryDTO[] {
  const fixed = (key: AiMemoryFixedCategory): AiMemoryCategoryDTO => ({ key, name: AI_MEMORY_CATEGORY_LABELS[key], description: '', own: false });
  return [
    ...AI_MEMORY_CATEGORIES.filter((c) => c !== 'sonstiges').map(fixed),
    ...own.map((c) => ({ key: ownMemoryCategoryKey(c.id), id: c.id, name: c.name, description: c.description ?? '', own: true })),
    fixed('sonstiges'),
  ];
}

/**
 * Category and topic from what a model wrote ("arbeit/Vault Server", "Arbeit & Projekte › Garten", "person",
 * 2.24 also "Aquaristik/Becken" or "u:<id>/Becken" for the user's own `categories`): an unknown category is
 * "sonstiges", the topic is cut to its length and loses characters that would mark something up.
 */
export function memoryCategory(raw: unknown, own: { key: AiMemoryCategory; name: string }[] = []): { category: AiMemoryCategory; topic: string } {
  const text = typeof raw === 'string' ? raw : '';
  // An own key ("u:abc") holds the separator ":" itself.
  const ownKey = own.find((c) => text.toLowerCase() === c.key.toLowerCase() || text.toLowerCase().startsWith(`${c.key.toLowerCase()}/`));
  // Only the first separator splits: the topic may hold one itself.
  const at = ownKey ? (text.length > ownKey.key.length ? ownKey.key.length : -1) : text.search(/[/›>:]/);
  const head = at < 0 ? text : text.slice(0, at);
  const rest = at < 0 ? [] : [text.slice(at + 1)];
  const key = head.trim().toLowerCase();
  const byName = (name: string) => name.toLowerCase() === key || name.toLowerCase().startsWith(`${key} `);
  const category: AiMemoryCategory =
    ownKey?.key ??
    ((AI_MEMORY_CATEGORIES as readonly string[]).includes(key)
      ? (key as AiMemoryCategory)
      : (own.find((c) => c.name.toLowerCase() === key)?.key ??
        (Object.entries(AI_MEMORY_CATEGORY_LABELS).find(([, l]) => byName(l))?.[0] as AiMemoryCategory | undefined) ??
        own.find((c) => byName(c.name))?.key ??
        'sonstiges'));
  const topic = rest
    .join(' ')
    .replace(/[<>`*_#[\]\n\r\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, AI_MEMORY_TOPIC_MAX)
    .trim();
  return { category, topic };
}

export interface AiMemoryDTO {
  id: string;
  content: string;
  /** Main category and free topic (2.21; entries from before are "sonstiges" until sorted in). */
  category: AiMemoryCategory;
  topic: string;
  /** manual = written by the user, auto = learned from a chat. */
  source: 'manual' | 'auto';
  createdAt: string;
  updatedAt: string;
}
export const AI_MEMORY_MAX = 200;
export const aiMemorySchema = z.object({
  content: z.string().trim().min(1, 'Eintrag darf nicht leer sein').max(1000),
  /** Missing: the task model sorts it in (else "sonstiges"). */
  /** Fixed key or "u:<id>" (2.24); an unknown own key becomes "sonstiges" on the server. */
  category: z
    .string()
    .regex(AI_MEMORY_CATEGORY_KEY)
    .transform((v) => v as AiMemoryCategory)
    .optional(),
  topic: z.string().trim().max(AI_MEMORY_TOPIC_MAX).optional(),
});
export const aiMemoryPatchSchema = aiMemorySchema.partial();
/** What an answer saved or changed in the memory (shown under it). */
export interface AiMemoryNote {
  id: string;
  content: string;
  category?: AiMemoryCategory;
  topic?: string;
  /** An older entry this one replaced (2.21: "ersetzt" instead of a near duplicate). */
  replaced?: string;
}

/**
 * Presets of a folder (like a ChatGPT project): a template for the chats started in it. A new chat copies
 * model, system prompt and parameters; the input takes thinking, level and web search when the folder opens.
 * Missing / null = as usual (the personal setting). Later changes do not touch existing chats.
 */
export const aiFolderSettingsSchema = z
  .object({
    modelId: id.nullable(),
    think: z.boolean().nullable(),
    effort: z.enum(AI_EFFORTS).nullable(),
    webSearch: z.boolean().nullable(),
    systemPrompt: z.string().max(20_000),
    params: aiParamsPatchSchema,
    /** Skills always active in the folder's chats (2.14). */
    skills: z.array(id).max(10),
    /** MCP servers switched on in the folder's chats (2.14; missing or null = those on by default). */
    mcp: z.array(id).max(50).nullable(),
    /** "Vault-Wissen" in the folder's chats (2.19, K2; null = the personal setting). */
    vaultKnowledge: z.boolean().nullable(),
    /**
     * 2.32 (C): the memory in the folder's chats – unlike the presets above it applies live to every chat in the folder
     * (false: the chats neither read nor learn; missing/null/true: on). A chat may override it (`AiChatDTO.memory`).
     */
    memory: z.boolean().nullable(),
    /**
     * 2.32 (D): where new files of the folder's chats land in "Dateien" – 'root' (as before) or 'folder' (a library
     * folder named after this folder, made on first need). Live like `memory`; null/missing = root.
     */
    files: z.enum(['root', 'folder']).nullable(),
    /** 2.32 (F): the helpers offered in the folder's chats (ids; missing/null/empty = all of the asker's). Live. */
    helpers: z.array(id).max(50).nullable(),
  })
  .partial();
export type AiFolderSettings = z.infer<typeof aiFolderSettingsSchema>;

export interface AiFolderDTO {
  id: string;
  name: string;
  sort: number;
  createdAt: string;
  settings: AiFolderSettings;
  /** 2.25 (Paket B): own folder shared with this many users/groups (missing = 0). */
  sharedWith?: number;
  /** 2.25 (S-181): who changed the instructions last and when (only with instructions; by null: account gone). */
  instructionsBy?: UserSummary | null;
  instructionsAt?: string;
}
export const aiFolderSchema = z.object({ name: z.string().trim().min(1).max(AI_FOLDER_NAME_MAX), sort: z.number().int().min(0).max(100_000).optional(), settings: aiFolderSettingsSchema.optional() });
export const aiFolderPatchSchema = aiFolderSchema.partial();
/** The order of a user's folders (2.21: dragged in the column, "Nach oben/unten"); ids not given keep their place after. */
export const aiFolderOrderSchema = z.object({ ids: z.array(z.string().min(1).max(64)).max(500) });

export interface AiPresetDTO {
  id: string;
  name: string;
  modelId: string | null;
  systemPrompt: string;
  params: AiParams;
  /** 2.21: a line under the name in the menu, a symbol (an emoji or two letters) before it. */
  description: string;
  symbol: string;
  /** Like a folder's presets (2.21): thinking, level, web search; null = the user's default. */
  think: boolean | null;
  effort: AiEffort | null;
  webSearch: boolean | null;
  /** Taken by every new chat (2.21; one per user). */
  isDefault: boolean;
}
export const AI_PRESET_DESCRIPTION_MAX = 120;
export const AI_PRESET_SYMBOL_MAX = 8;
const presetFields = {
  name: z.string().trim().min(1).max(100),
  modelId: id.nullable(),
  systemPrompt: z.string().max(20_000),
  params: aiParamsPatchSchema,
  description: z.string().trim().max(AI_PRESET_DESCRIPTION_MAX),
  symbol: z.string().trim().max(AI_PRESET_SYMBOL_MAX),
  think: z.boolean().nullable(),
  effort: z.enum(AI_EFFORTS).nullable(),
  webSearch: z.boolean().nullable(),
  isDefault: z.boolean(),
};
export const aiPresetSchema = z.object({
  ...presetFields,
  modelId: presetFields.modelId.default(null),
  systemPrompt: presetFields.systemPrompt.default(''),
  params: presetFields.params.default({}),
  description: presetFields.description.default(''),
  symbol: presetFields.symbol.default(''),
  think: presetFields.think.default(null),
  effort: presetFields.effort.default(null),
  webSearch: presetFields.webSearch.default(null),
  isDefault: presetFields.isDefault.default(false),
});
/** A change names only what changes (2.21: `aiPresetSchema.partial()` filled in the defaults and cleared the rest). */
export const aiPresetPatchSchema = z.object(presetFields).partial();
export type AiPresetInput = z.input<typeof aiPresetPatchSchema>;
/** The order of the user's presets (2.21, dragged in "Presets verwalten"). */
export const aiPresetOrderSchema = z.object({ ids: z.array(id).max(200) });

export const aiSaveNoteSchema = z.object({ vaultId: id, path: z.string().min(1).max(500) });

/** Events of a streamed answer (server-sent events, `event: <type>` + JSON `data`). */
export type AiStreamEvent =
  | { type: 'meta'; userMessage: AiMessageDTO | null; message: AiMessageDTO }
  | { type: 'delta'; text: string }
  | { type: 'reasoning'; text: string }
  /** Progress before or during the answer: web search, a tool call, waiting for the user's OK. */
  | { type: 'status'; phase: AiStatusPhase; queries?: string[]; count?: number; tool?: string; progress?: number }
  /** A picture as it forms (2.17.0; providers that send intermediate pictures). */
  | { type: 'image_preview'; data: string; mime: string }
  /** A tool call started or ended (2.14): the step, by its id. */
  | { type: 'tool'; step: AiToolStep }
  /** A tool call waits for the user's OK (null: decided). */
  | { type: 'approval'; approval: AiPendingApproval | null }
  /** The model asks the user (`ask_user`, 2.20); again with the answer once given. */
  | { type: 'ask'; ask: AiPendingAsk | null }
  | { type: 'sources'; sources: AiSource[] }
  | { type: 'followups'; messageId: string; items: string[] }
  | { type: 'memory'; messageId: string; items: AiMemoryNote[] }
  | { type: 'done'; message: AiMessageDTO }
  | { type: 'error'; message: string; final?: AiMessageDTO }
  | { type: 'title'; chatId: string; title: string };

/* ---------------- helpers shared by server and clients ---------------- */

/**
 * Incremental parser for server-sent events. Feed text chunks; calls `onEvent` for every complete event
 * (`event:` name, default "message", and the joined `data:` lines).
 */
export function createSseParser(onEvent: (event: string, data: string) => void): { push(chunk: string): void; end(): void } {
  let buf = '';
  let event = '';
  let data: string[] = [];
  const dispatch = () => {
    if (data.length) onEvent(event || 'message', data.join('\n'));
    event = '';
    data = [];
  };
  const line = (l: string) => {
    if (l === '') return dispatch();
    if (l.startsWith(':')) return;
    const i = l.indexOf(':');
    const field = i < 0 ? l : l.slice(0, i);
    let value = i < 0 ? '' : l.slice(i + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') event = value;
    else if (field === 'data') data.push(value);
  };
  return {
    push(chunk) {
      buf += chunk;
      let nl: number;
      while ((nl = buf.search(/\r\n|\r|\n/)) >= 0) {
        const sep = buf[nl] === '\r' && buf[nl + 1] === '\n' ? 2 : 1;
        line(buf.slice(0, nl));
        buf = buf.slice(nl + sep);
      }
    },
    end() {
      if (buf) line(buf);
      buf = '';
      dispatch();
    },
  };
}

/** Path from the root to `leafId` through the parent links (empty if unknown). */
export function messagePath<T extends { id: string; parentId: string | null }>(messages: T[], leafId: string | null): T[] {
  const byId = new Map(messages.map((m) => [m.id, m]));
  const out: T[] = [];
  const seen = new Set<string>();
  let cur = leafId ? byId.get(leafId) : undefined;
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    out.unshift(cur);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return out;
}

/** Newest leaf below `id` (following the newest child at every level). */
export function newestLeaf<T extends { id: string; parentId: string | null; createdAt: string }>(messages: T[], id: string): string {
  let cur = id;
  for (;;) {
    const kids = messages.filter((m) => m.parentId === cur).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    if (!kids.length) return cur;
    cur = kids[kids.length - 1].id;
  }
}

/** Variants of a message: siblings with the same parent and role, oldest first. */
export function siblings<T extends { id: string; parentId: string | null; role: string; createdAt: string }>(messages: T[], m: T): T[] {
  return messages.filter((x) => x.parentId === m.parentId && x.role === m.role).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/* ---------------- admin: usage statistics ---------------- */

/** `image` counts generated pictures in `tokens_out` (the daily limit); `prompt` is the prompt helper's text request. */
export type AiUsageKind = 'chat' | 'title' | 'followups' | 'memory' | 'websearch' | 'inline' | 'image' | 'prompt' | 'ghost' | 'app' | 'goal' | 'ocr' | 'subagent';
// 'goal' (2.24): the completion check of a goal's round. 'subagent' (2.32, F): a helper's run within an answer.
export const AI_USAGE_KINDS: AiUsageKind[] = ['chat', 'title', 'followups', 'memory', 'websearch', 'inline', 'image', 'prompt', 'ghost', 'app', 'goal', 'ocr', 'subagent'];

export interface AiUsageTotals {
  requests: number;
  tokensIn: number;
  tokensOut: number;
  errors: number;
  /** Average duration of answers (chat requests, ms). */
  avgMs: number;
}

export interface AiUsageRow extends AiUsageTotals {
  key: string;
  label: string;
  /** Model rows: the connection; connection rows: the provider type. */
  sub?: string;
}

/** Usage over a period (no contents, only who used which model how much). */
export interface AiUsageStats {
  days: number;
  since: string | null;
  totals: AiUsageTotals & { users: number; chats: number };
  /** One entry per day of the period (oldest first). */
  perDay: { day: string; requests: number; tokens: number }[];
  byUser: AiUsageRow[];
  byModel: AiUsageRow[];
  byConnection: AiUsageRow[];
  byKind: AiUsageRow[];
  /** Requests per user and model. */
  matrix: { user: string; model: string; requests: number; tokens: number }[];
  /** Ratings of answers per model (2.19, K12). */
  feedback?: AiFeedbackStats;
}

/** Personal AI usage statistics for a single user (`GET /ai/own/usage`). */
export interface AiOwnUsageStats {
  days: number;
  today: { requests: number; tokens: number };
  week: { requests: number; tokens: number };
  month: { requests: number; tokens: number };
  totals: AiUsageTotals;
  byConnection: AiUsageRow[];
  byModel: AiUsageRow[];
}

export interface AiAdminConfig {
  settings: AiServerSettings;
  connections: AiConnectionDTO[];
  models: AiModelDTO[];
  chatgptShareAll?: boolean;
}

/**
 * One part of an answer, in order: thoughts and text as ranges of `reasoning` and `content`, web searches of the
 * model in between. Lets the client show each round of thinking where it happened (like ChatGPT).
 */
export type AiStep =
  | { kind: 'reasoning'; from: number; to: number; ms?: number }
  | { kind: 'text'; from: number; to: number }
  /** `ms` (2.16.0): from the end of the step before to the end of the searches (the model's time included). */
  | { kind: 'search'; queries: string[]; ms?: number }
  | AiToolStep;

/** What happens before or during an answer (status line). */
export type AiStatusPhase = 'query' | 'search' | 'fetch' | 'tool' | 'run' | 'approval' | 'image';

/** A call of a tool (skill, MCP server) in an answer (2.14). */
export interface AiToolStep {
  kind: 'tool';
  /** The call's id (unique within the answer). */
  id: string;
  /** `skills`, `mcp:<server id>` … */
  source: string;
  /** Shown name of the source (server, "Skills"). */
  sourceName: string;
  tool: string;
  /** Arguments as JSON text (shortened). */
  args: string;
  state: 'running' | 'done' | 'error' | 'denied';
  /** Runs code (scripts of skills): status figure `run`. */
  run?: boolean;
  ms?: number;
  /** Time of the model before the call (2.16.0): from the end of the step before to the call. */
  waitMs?: number;
  /** One line about the result. */
  summary?: string;
  /** Files the call made (a script's outputs), attached to the answer. */
  files?: AiAttachment[];
  /** Code that ran (`run_code`). */
  code?: AiToolCode;
  /** What the code printed (shortened). */
  output?: string;
  /** Notes the call found or read (vault tools): open the note. */
  notes?: AiToolNote[];
  /** The tool's interactive view (MCP Apps, 2.20). */
  app?: AiMcpApp;
  /** 2.32 (F): a helper's run (`ask_helper`) – its task, its own tool steps and its answer. */
  helper?: AiHelperRun;
}

/** What a helper did within one call of `ask_helper` (2.32, F); kept with the step of the answer. */
export interface AiHelperRun {
  name: string;
  /** Shown name of its model (null: the model is gone). */
  model: string | null;
  /** The task the chat's model wrote for it. */
  task: string;
  /** Its tool calls (no helpers of its own: depth 1). */
  steps: AiToolStep[];
  /** Its answer (what went back to the chat's model), shortened for the step. */
  text?: string;
  tokensIn?: number | null;
  tokensOut?: number | null;
  /** The helper's icon and colour when it ran (2.32, F-17): the history keeps them. */
  icon?: string | null;
  color?: AiHelperColor | null;
}

export interface AiToolCode {
  /** `markdown`: the content of a note the model writes (note_write). */
  language: 'python' | 'bash' | 'markdown';
  text: string;
  /** Characters of the whole code when `text` is shortened for the card and the step (2.23.0). */
  length?: number;
}

export interface AiToolNote {
  vaultId: string;
  vaultName: string;
  path: string;
  title: string;
}

/** A tool call that waits for the user (approval card). */
export interface AiPendingApproval {
  /** Id of the call (= the step's id). */
  id: string;
  source: string;
  sourceName: string;
  tool: string;
  /** Description of the tool (what it does). */
  description: string;
  args: string;
  /** Runs code (a skill's script). */
  run?: boolean;
  /** The code a `run_code` call would run (shown instead of the arguments). */
  code?: AiToolCode;
  /** A note the model wants to write (note_write): where and how; its content is `code`. */
  note?: { vault: string; path: string; mode: 'create' | 'replace' | 'append' };
  /** A vault the model wants to create (vault_create). */
  newVault?: string;
  /** 2.26 (T5): a course the model wants to create (course_create): its outline. */
  course?: AiCourseCard;
  /** 2.28 (C-7): areas of the course map the model wants to change (`course_areas`): steps and courses moved. */
  areas?: AiCourseAreasCard;
  /** Several notes or a vault at once (2.15.0: note_move, note_copy, note_delete, vault_rename): what and where. */
  change?: AiToolChange;
  /** An MCP tool its server marks as destructive (`destructiveHint`): in the live mode only the card allows it (R-15). */
  destructive?: boolean;
  /** A scheduled task the AI wants to set up (2.22, `schedule_task`). */
  schedule?: AiScheduleCard;
  /**
   * 2.25 (S-181): a reading tool in a shared folder with someone else's instructions – the card names them and offers
   * "Für diesen Chat erlauben" instead of "always" (void again once someone changes the folder).
   */
  foreignFolder?: { folderName: string; by: string | null };
  /** 2.32 (F): the call is one of this helper's (the card names it). */
  helper?: string;
}

/** The outline of a course for its approval card (2.26, T5). */
export interface AiCourseCard {
  name: string;
  chapters: { title: string; lessons: string[] }[];
  lessons: number;
  /** Lessons with a quiz or flash cards (```vault-ui with "quiz"/"flashcard"). */
  quizzes: number;
}

/** What a bulk tool would change, for the approval card (`items` are "from → to" or paths, at most 50). */
export interface AiToolChange {
  kind: 'move' | 'copy' | 'transfer' | 'delete' | 'rename';
  vault: string;
  toVault?: string;
  items: string[];
  /** Items beyond the ones listed. */
  more?: number;
  /** The new name (rename). */
  name?: string;
}

/** `allow`: this once; `chat`: in this chat from now on; `always`: in every chat (2.14.0: `chat` added). */
export const aiToolApprovalSchema = z.object({ callId: z.string().min(1).max(200), decision: z.enum(['allow', 'chat', 'always', 'deny']) });
export type AiToolDecision = z.infer<typeof aiToolApprovalSchema>['decision'];

/** "Always allow" of a user for one tool. */
export interface AiToolGrantDTO {
  source: string;
  sourceName: string;
  /** The stored key (e.g. `note_move:<vault id>`); what revoking names. */
  tool: string;
  createdAt: string;
  /** Readable form of the key in German, vault ids resolved (2.18.1, N-4); missing for keys without one. */
  label?: string;
  /** The same as a `t()` text with its values, so the client can show it in its language. */
  labelText?: AiToolGrantLabel;
}

/** A readable grant: German text (a key of `t()`) and the values of its placeholders. */
export interface AiToolGrantLabel {
  text: string;
  vars?: Record<string, string>;
}

/**
 * Whether the trailing white space of `s` holds two line breaks (a blank line). A loop from the end: the former
 * `/\n\s*\n\s*$/` was cubic on long white-space runs of model text (S-68).
 */
export function endsWithBlankLine(s: string): boolean {
  let breaks = 0;
  for (let i = s.length - 1; i >= 0 && /\s/.test(s[i]); i--) if (s[i] === '\n' && ++breaks === 2) return true;
  return false;
}

/**
 * A piece of thoughts or text as it is stored: a piece that starts a new part after another one (text after
 * thinking again, thoughts after text) begins a new paragraph, so the parts never run into each other.
 */
export function stepPiece(steps: readonly AiStep[], kind: 'reasoning' | 'text', sofar: string, text: string): string {
  if (!sofar || steps.at(-1)?.kind === kind) return text;
  const gap = endsWithBlankLine(sofar) ? '' : sofar.endsWith('\n') ? '\n' : '\n\n';
  return gap + (gap ? text.replace(/^[ \t]*\n+/, '') : text);
}

/** Adds a piece (`from`–`to` of its string) to the steps: extends the current part or starts a new one. */
export function addStep(steps: AiStep[], kind: 'reasoning' | 'text', from: number, to: number): AiStep[] {
  const last = steps.at(-1);
  if (last && last.kind === kind) return [...steps.slice(0, -1), { ...last, to }];
  return [...steps, { kind, from, to }];
}

/** A tool step started or changed: replaced by its id, else appended. */
export function upsertToolStep(steps: readonly AiStep[], step: AiToolStep): AiStep[] {
  const i = steps.findIndex((s) => s.kind === 'tool' && s.id === step.id);
  return i < 0 ? [...steps, step] : steps.map((s, j) => (j === i ? step : s));
}

/** Parts of an answer to show: runs of thoughts and searches as one block (in order), text in between. */
export type AiThoughtItem = { kind: 'thought'; text: string } | { kind: 'search'; queries: string[]; ms?: number } | { kind: 'tool'; step: AiToolStep } | { kind: 'note'; text: string };
export type AiAnswerBlock = { kind: 'thoughts'; items: AiThoughtItem[]; text: string; ms: number | null } | { kind: 'text'; text: string };

/** The blocks of an answer (old answers without steps: thoughts, then text). */
export function answerBlocks(m: { content: string; reasoning: string; reasoningMs: number | null; extra: { steps?: AiStep[] } }): AiAnswerBlock[] {
  const steps: AiStep[] = m.extra.steps?.length
    ? m.extra.steps
    : [...(m.reasoning ? [{ kind: 'reasoning', from: 0, to: m.reasoning.length } as AiStep] : []), ...(m.content ? [{ kind: 'text', from: 0, to: m.content.length } as AiStep] : [])];
  const blocks: AiAnswerBlock[] = [];
  for (const s of steps) {
    if (s.kind === 'text') {
      const text = m.content.slice(s.from, s.to).trim();
      if (text) blocks.push({ kind: 'text', text });
      continue;
    }
    let last = blocks.at(-1);
    if (last?.kind !== 'thoughts') blocks.push((last = { kind: 'thoughts', items: [], text: '', ms: null }));
    if (s.kind === 'search') last.items.push({ kind: 'search', queries: s.queries, ...(s.ms != null ? { ms: s.ms } : {}) });
    else if (s.kind === 'tool') last.items.push({ kind: 'tool', step: s });
    else {
      const piece = m.reasoning.slice(s.from, s.to).trim();
      if (piece) {
        last.items.push({ kind: 'thought', text: piece });
        last.text = last.text ? `${last.text}\n\n${piece}` : piece;
      }
      if (s.ms != null) last.ms = (last.ms ?? 0) + s.ms;
    }
  }
  // One round of thinking (old answers): its time is the message's.
  const thoughts = blocks.filter((b) => b.kind === 'thoughts');
  if (thoughts.length === 1 && thoughts[0].ms == null) thoughts[0].ms = m.reasoningMs;
  return blocks;
}

/** Longest text before tool calls that still folds into the steps ("Ich rufe vault_list auf."). */
export const ANNOUNCEMENT_MAX = 300;

/** A short line before tool calls: no paragraphs, headings, lists or tables (2.32, F-19). */
export function isAnnouncement(text: string): boolean {
  const t = text.trim();
  return t.length < ANNOUNCEMENT_MAX && !/\n\s*\n/.test(t) && !/^\s*(#{1,6}\s|[-*+]\s|\d+[.)]\s|\||>|```)/m.test(t);
}

/**
 * Like ChatGPT (2.15.0): text the model writes before it calls tools stays the answer only until newer text follows;
 * then it folds into the steps as a note, so the finished answer shows its final text alone. Step groups that meet
 * this way become one. Rounds of thinking without tools stay as they are. Only short announcements fold (2.32, F-19):
 * a story or a table written before a helper's call stays part of the answer.
 */
export function foldAnswerBlocks(blocks: readonly AiAnswerBlock[]): AiAnswerBlock[] {
  const working = (b: AiAnswerBlock) => b.kind === 'thoughts' && b.items.some((i) => i.kind === 'tool' || i.kind === 'search');
  const out: AiAnswerBlock[] = [];
  const group = () => {
    const last = out.at(-1);
    if (last?.kind === 'thoughts') return last;
    const fresh: AiAnswerBlock = { kind: 'thoughts', items: [], text: '', ms: null };
    out.push(fresh);
    return fresh;
  };
  blocks.forEach((b, i) => {
    if (b.kind === 'text') {
      const j = blocks.findIndex((x, k) => k > i && working(x));
      const fold = j > 0 && isAnnouncement(b.text) && blocks.some((x, k) => k > j && x.kind === 'text');
      if (fold) group().items.push({ kind: 'note', text: b.text });
      else out.push(b);
      return;
    }
    const last = out.at(-1);
    if (last?.kind !== 'thoughts') return void out.push({ ...b, items: [...b.items] });
    last.items.push(...b.items);
    if (b.text) last.text = last.text ? `${last.text}\n\n${b.text}` : b.text;
    if (b.ms != null) last.ms = (last.ms ?? 0) + b.ms;
  });
  return out;
}

/** The text an answer shows (without the notes folded into its steps): for copying and reading aloud. */
export const shownAnswerText = (blocks: readonly AiAnswerBlock[]) => blocks.flatMap((b) => (b.kind === 'text' ? [b.text] : [])).join('\n\n');

/**
 * The text an answer shows (2.18.2, Q-44): without the text written before tool calls that folded into its steps
 * ("Ich rufe vault_list auf."). The view, copying, editing, the export and "save as note" all use it. `blocks` are
 * the folded blocks a view already has.
 */
export function visibleAnswerText(m: Parameters<typeof answerBlocks>[0], blocks: readonly AiAnswerBlock[] = foldAnswerBlocks(answerBlocks(m))): string {
  const folded = blocks.some((b) => b.kind === 'thoughts' && b.items.some((i) => i.kind === 'note'));
  return folded ? shownAnswerText(blocks) : m.content;
}

/**
 * One answer as the text of a note (2.18.2, Q-76, "Als Notiz speichern …" under an answer): what it shows, then its
 * sources as "- \\[n\\] Titel – URL" like the chat export ("- [1]" would be a task in Obsidian).
 */
export function answerNoteMarkdown(m: Parameters<typeof answerBlocks>[0] & { extra: { sources?: AiSource[] } }): string {
  // A note of the vaults (2.19, K2) as a wikilink, like Obsidian writes it ([[Pfad|Titel]]).
  const sources = (m.extra.sources ?? []).map((s) =>
    s.note
      ? `- \\[${s.n}\\] [[${s.note.path.replace(/\.md$/i, '').replace(/[\]|]/g, '')}|${s.title.replace(/\s+/g, ' ').trim().replace(/[\]|]/g, '')}]]`
      : `- \\[${s.n}\\] ${[s.title.replace(/\s+/g, ' ').trim().replace(/[\\[\]!#*_`<>|]/g, '\\$&'), s.url].filter(Boolean).join(' – ')}`,
  );
  return [visibleAnswerText(m).trim(), ...(sources.length ? ['', ...sources] : [])].join('\n') + '\n';
}

/**
 * What "Kopieren" under an answer copies (2.18.2, Q-127): the shown text; when it cites sources ([n]), the cited
 * ones follow as "[n] Titel – URL" (plain text, the clipboard may go anywhere).
 */
export function answerCopyText(m: Parameters<typeof answerBlocks>[0] & { extra: { sources?: AiSource[] } }, shown = visibleAnswerText(m)): string {
  const cited = new Set([...shown.matchAll(/\[(\d{1,3})\]/g)].map((x) => Number(x[1])));
  const sources = (m.extra.sources ?? []).filter((s) => cited.has(s.n)).map((s) => `[${s.n}] ${[s.title.replace(/\s+/g, ' ').trim(), s.note ? `${s.note.vaultName}/${s.note.path}` : s.url].filter(Boolean).join(' – ')}`);
  return sources.length ? `${shown.trim()}\n\n${sources.join('\n')}` : shown;
}

/* ---------------- mini apps ask the AI (2.20, `vault.ai.ask`) ---------------- */

/** Limits of `vault.ai.ask`: per question, and per app and user (minute, day). */
export const APP_ASK_LIMITS = { prompt: 4000, system: 2000, json: 4000, answerTokens: 1000, perMinute: 10, perDay: 200, dataChars: 12_000 } as const;
/** Tiers instead of model ids: "schnell" = task model, "standard" = the chat's (else the user's default), "stark" = the admin's. */
export const APP_ASK_TIERS = ['schnell', 'standard', 'stark'] as const;
export type AppAskTier = (typeof APP_ASK_TIERS)[number];

/**
 * Which app asks: a block of an answer, an app of "Meine Apps" or a block of a note. A note's block brings its source
 * (the server checks the note holds it when `path` is given); the other two are read on the server.
 */
export const aiAppAskTargetSchema = z.union([
  z.object({ messageId: z.string().min(1).max(64), block: z.number().int().min(0).max(99) }).strict(),
  z.object({ appId: z.string().min(1).max(64) }).strict(),
  z.object({ vaultId: z.string().min(1).max(64), path: z.string().min(1).max(1024).optional(), source: z.string().min(1).max(UI_LIMITS.appSource) }).strict(),
]);
export type AiAppAskTarget = z.infer<typeof aiAppAskTargetSchema>;

export const aiAppAskSchema = z.object({
  target: aiAppAskTargetSchema,
  prompt: z.string().trim().min(1).max(APP_ASK_LIMITS.prompt),
  /** A JSON schema or an example of the answer; `true`: any JSON. */
  json: z.unknown().optional(),
  model: z.enum(APP_ASK_TIERS).optional(),
  system: z.string().max(APP_ASK_LIMITS.system).optional(),
  /** Name of a data source the app declared (`vault-data`): its rows go with the question. */
  data: z.string().min(1).max(64).optional(),
  /** The vault open in the browser: the default of sources without "vault". */
  vaultId: z.string().max(64).optional(),
});
export type AiAppAskInput = z.infer<typeof aiAppAskSchema>;
export const aiAppAskInfoSchema = z.object({ target: aiAppAskTargetSchema, model: z.enum(APP_ASK_TIERS).optional() });
export const aiAppAskConsentSchema = z.object({ target: aiAppAskTargetSchema, allow: z.boolean() });

/** What the consent bar shows: the model of the tier, the stored consent (null: not asked yet), the declared sources. */
export interface AiAppAskInfo {
  model: string;
  tier: AppAskTier;
  consent: boolean | null;
  /** Names of the data sources the app declared (they may go with a question). */
  sources: string[];
  /** The model runs on a subscription (Claude/ChatGPT plan). */
  plan: boolean;
}
/** The answer: text, or the parsed and checked JSON when `json` was given. */
export interface AiAppAskResult {
  answer: unknown;
  model: string;
}


/* ---------------- helpers (subagents, 2.32 F) ---------------- */

/** Limits of helpers: profiles per user, calls per answer, rounds of one helper (the user's setting stays within). */
export const AI_HELPER_LIMITS = { profiles: 20, callsPerAnswer: 3, turnsMax: 20, nameMax: 32, descriptionMax: 500, instructionsMax: 8000, taskMax: 8000 } as const;
/** A helper's name as it is written after "@" (letters of any language, digits, "-" and "_"). */
export const AI_HELPER_NAME = /^[\p{L}\p{N}_-]{1,32}$/u;
/** Colours of helpers (2.32, F-17): the tones of course areas, each tuned for light and dark (null: the default teal). */
export const AI_HELPER_COLORS = ['violet', 'blue', 'teal', 'green', 'amber', 'orange', 'red', 'pink', 'gray'] as const;
export type AiHelperColor = (typeof AI_HELPER_COLORS)[number];
/** A helper's icon: a lucide name like the vaults' (unknown names fall back to the robot on the client). */
const helperIcon = z.string().max(60).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

/**
 * A helper profile of a user (2.32, F): the chat's model may hand a self-contained task to it (`ask_helper`). Its model
 * is checked with the asker's rights at every call; `usable: false` – the model is off or withdrawn.
 */
export interface AiHelperDTO {
  id: string;
  name: string;
  modelId: string;
  /** Shown name of the model (null: gone). */
  modelName: string | null;
  usable: boolean;
  /** Its model's context window in tokens (null: not known), shown on the hover card (2.32, F-18). */
  contextWindow: number | null;
  /** What it is good at: the chat's model reads it to choose. */
  description: string;
  /** Its own instructions (system prompt), optional. */
  instructions: string;
  /** Lucide icon name (null: the robot) and tone (null: teal), 2.32 F-17. */
  icon: string | null;
  color: AiHelperColor | null;
  createdAt: string;
}

const helperFields = {
  name: z.string().trim().regex(AI_HELPER_NAME),
  modelId: id,
  description: z.string().trim().min(1).max(AI_HELPER_LIMITS.descriptionMax),
  icon: helperIcon.nullable().optional(),
  color: z.enum(AI_HELPER_COLORS).nullable().optional(),
};
const helperInstructions = z.string().max(AI_HELPER_LIMITS.instructionsMax);
export const aiHelperInputSchema = z.object({ ...helperFields, instructions: helperInstructions.default('') });
export type AiHelperInput = z.input<typeof aiHelperInputSchema>;
/** Without defaults: a field left out stays as it is (a PATCH of the name no longer emptied the instructions). */
export const aiHelperPatchSchema = z.object({ ...helperFields, instructions: helperInstructions }).partial();
