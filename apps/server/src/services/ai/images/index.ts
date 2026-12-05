import type { AiProviderType } from '@vault/shared';
import type { ConnectionConfig, ProviderModel } from '../providers.js';
import { bflImages } from './bfl.js';
import { googleImages } from './google.js';
import { falImages, falSchema, replicateImages, replicateSchema } from './hosted.js';
import { comfyImages, sdwebuiImages } from './local.js';
import { ollamaImages } from './ollama.js';
import { chatgptImages, openaiImages } from './openai.js';
import { stabilityImages } from './stability.js';
import type { AdapterContext, ImageAdapter } from './types.js';

export * from './types.js';

const ADAPTERS: Partial<Record<AiProviderType, ImageAdapter>> = {
  openai: openaiImages,
  chatgpt: chatgptImages,
  ollama: ollamaImages,
  google: googleImages,
  bfl: bflImages,
  stability: stabilityImages,
  fal: falImages,
  replicate: replicateImages,
  comfyui: comfyImages,
  sdwebui: sdwebuiImages,
};

/** The adapter of a connection type (none: the type makes no pictures, e.g. Anthropic). */
export function imageAdapter(type: AiProviderType): ImageAdapter | null {
  return ADAPTERS[type] ?? null;
}

/** The image models a service lists itself (BFL, Stability, ComfyUI, WebUI); fal.ai and Replicate list none. */
export async function listImageModels(c: ConnectionConfig, signal: AbortSignal, ctx: AdapterContext): Promise<ProviderModel[]> {
  const a = imageAdapter(c.type);
  return a?.models ? a.models(c, signal, ctx) : [];
}

/** The input schema of a hosted model (fal.ai, Replicate): its properties, null when unknown. */
export async function imageInputSchema(c: ConnectionConfig, modelId: string, signal: AbortSignal, ctx: AdapterContext): Promise<Record<string, unknown> | null> {
  if (c.type === 'replicate') return replicateSchema(c, modelId, signal);
  if (c.type === 'fal') return falSchema(modelId, ctx, signal);
  return null;
}
