import type { AiImageCaps, AiImageParams } from '@vault/shared';
import type { ConnectionConfig, ProviderModel } from '../providers.js';

/**
 * Image generation (2.17.0): one adapter per kind of service turns a request into the provider's own form and its
 * answer (directly, as a stream, or after polling a job) into pictures. Every adapter follows the provider's
 * published API reference (see docs/IMAGE-APIS.md); the service around it checks and stores what comes back.
 */

export interface ImageInput {
  data: Buffer;
  /** image/png, image/jpeg or image/webp. */
  mime: string;
  name: string;
}

export interface ImageRequest {
  /** The model's id at the provider (ComfyUI: `ckpt:<file>` or `wf:<workflow id>`). */
  model: string;
  prompt: string;
  /** Already fitted to the model (fitImageParams). */
  params: AiImageParams;
  caps: AiImageCaps;
  /** Pictures to edit or to take as references; the first one is the picture a mask belongs to. */
  inputs: ImageInput[];
  /** White = repaint, black = keep; as large as the first input (the service scales it). */
  mask?: Buffer;
  /** The admin's extra fields of the model (fal.ai, Replicate, ComfyUI). */
  extra: Record<string, unknown>;
  /** The input fields the model knows (from its schema; fal.ai, Replicate): others are not sent. */
  inputKeys?: string[];
}

export type ImageEvent =
  /** `progress`: 0…1 where the provider reports it. */
  | { type: 'progress'; phase: 'queue' | 'generate' | 'download'; progress?: number }
  /** A picture as it forms (OpenAI partial images, the Stable Diffusion WebUI's live preview). */
  | { type: 'preview'; data: Buffer }
  | { type: 'image'; data: Buffer; seed?: number | null; revisedPrompt?: string }
  /** Text the model wrote besides the pictures (Gemini). */
  | { type: 'text'; text: string };

export interface AdapterContext {
  /** Loads a picture the provider names by URL (its own host as configured, else only public addresses). */
  fetchResult(url: string, signal: AbortSignal): Promise<Buffer>;
  /** Pause between two polls of a job (ms). */
  pollMs: number;
  /** ComfyUI: a stored workflow by id. */
  workflow?(id: string): { name: string; workflow: Record<string, unknown> } | null;
}

export interface ImageAdapter {
  generate(c: ConnectionConfig, req: ImageRequest, signal: AbortSignal, ctx: AdapterContext): AsyncGenerator<ImageEvent>;
  /** The provider's image models (services that only make pictures). */
  models?(c: ConnectionConfig, signal: AbortSignal, ctx: AdapterContext): Promise<ProviderModel[]>;
}

/** Waits `ms`, or less when the signal aborts (then it throws). */
export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason ?? new Error('aborted'));
    const t = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    }, ms);
    const stop = () => {
      clearTimeout(t);
      reject(signal.reason ?? new Error('aborted'));
    };
    signal.addEventListener('abort', stop, { once: true });
  });
}
