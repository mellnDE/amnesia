import { z } from 'zod';
import type { AiProviderType } from './ai.js';

/**
 * Image generation (2.17.0): what an image model can do (its capabilities, from a catalogue by provider and model
 * name, from the provider itself and corrected by the admin), the parameters of a request and how they are made to
 * fit a model. Shared by the server (requests to the providers) and the clients (only the fields a model knows).
 */

/** Connection types that only make pictures (they have no chat models). */
export const AI_IMAGE_ONLY_TYPES = ['bfl', 'stability', 'fal', 'replicate', 'comfyui', 'sdwebui'] as const;
/** Connection types that can make pictures at all. */
export const AI_IMAGE_TYPES: readonly AiProviderType[] = ['openai', 'chatgpt', 'ollama', 'google', ...AI_IMAGE_ONLY_TYPES];

export const isImageOnlyType = (t: string) => (AI_IMAGE_ONLY_TYPES as readonly string[]).includes(t);

export interface AiImageCaps {
  /** How the size is chosen: from a list (`WxH`, `auto`), by aspect ratio (and resolution), or freely. */
  size: 'list' | 'aspect' | 'free';
  sizes?: string[];
  /** `list`: any `WxH` within minSide/maxSide and divisible by `step` is allowed as well. */
  custom?: boolean;
  aspects?: string[];
  /** `aspect`: resolutions besides the ratio ("1K", "2K" …). */
  resolutions?: string[];
  minSide?: number;
  maxSide?: number;
  step?: number;
  /** Pictures per request. */
  maxN: number;
  /** Takes pictures as input (edit, variations, references). */
  edit: boolean;
  maxInputs: number;
  /** Generates only with an input picture (fill / inpainting models). */
  requiresInput?: boolean;
  /** Repaints only inside a mask (inpainting). */
  mask: boolean;
  qualities?: string[];
  /** Transparent background. */
  transparent?: boolean;
  formats?: string[];
  negative?: boolean;
  seed?: boolean;
  steps?: [number, number];
  guidance?: [number, number];
  samplers?: string[];
  schedulers?: string[];
  /** How much an input picture may change (img2img, 0…1). */
  strength?: boolean;
  styles?: string[];
  moderation?: boolean;
  /** Tolerance of the provider's safety filter (Black Forest Labs). */
  safety?: [number, number];
  /** The provider rewrites the prompt itself when asked. */
  promptUpsampling?: boolean;
  maxPrompt: number;
}

const sizeRe = /^(auto|\d{2,5}x\d{2,5})$/;
const aspectRe = /^\d{1,2}:\d{1,2}$/;

export const aiImageParamsSchema = z
  .object({
    /** `WxH` or `auto`. */
    size: z.string().max(20).regex(sizeRe),
    aspect: z.string().max(10).regex(aspectRe),
    resolution: z.string().max(10),
    n: z.number().int().min(1).max(10),
    quality: z.string().max(20),
    background: z.enum(['auto', 'transparent', 'opaque']),
    format: z.enum(['png', 'jpeg', 'webp']),
    /** null = a new random one. */
    seed: z.number().int().min(0).max(4_294_967_295).nullable(),
    negative: z.string().max(4000),
    steps: z.number().int().min(1).max(150),
    guidance: z.number().min(0).max(100),
    sampler: z.string().max(100),
    scheduler: z.string().max(100),
    style: z.string().max(60),
    strength: z.number().min(0).max(1),
    moderation: z.enum(['auto', 'low']),
    safety: z.number().int().min(0).max(7),
    promptUpsampling: z.boolean(),
  })
  .partial();
export type AiImageParams = z.infer<typeof aiImageParamsSchema>;

const range = z.tuple([z.number(), z.number()]);
const names = z.array(z.string().trim().min(1).max(100)).max(200);
/** Capabilities as the admin corrects them (any field). */
export const aiImageCapsSchema = z
  .object({
    size: z.enum(['list', 'aspect', 'free']),
    sizes: z.array(z.string().max(20).regex(sizeRe)).max(50),
    custom: z.boolean(),
    aspects: z.array(z.string().max(10).regex(aspectRe)).max(30),
    resolutions: z.array(z.string().max(10)).max(10),
    minSide: z.number().int().min(16).max(16384),
    maxSide: z.number().int().min(16).max(16384),
    step: z.number().int().min(1).max(256),
    maxN: z.number().int().min(1).max(10),
    edit: z.boolean(),
    maxInputs: z.number().int().min(0).max(16),
    requiresInput: z.boolean(),
    mask: z.boolean(),
    qualities: names,
    transparent: z.boolean(),
    formats: z.array(z.enum(['png', 'jpeg', 'webp'])).max(3),
    negative: z.boolean(),
    seed: z.boolean(),
    steps: range,
    guidance: range,
    samplers: names,
    schedulers: names,
    strength: z.boolean(),
    styles: names,
    moderation: z.boolean(),
    safety: range,
    promptUpsampling: z.boolean(),
    maxPrompt: z.number().int().min(100).max(100_000),
  })
  .partial();

/** What is stored per image model: what the provider reported (`auto`), the admin's corrections, defaults and extra fields. */
export const aiImageModelConfigSchema = z
  .object({
    caps: aiImageCapsSchema,
    defaults: aiImageParamsSchema,
    /** Further fields sent with every request (fal, Replicate, ComfyUI); the parameters above win. */
    extra: z.record(z.string().min(1).max(100), z.unknown()).refine((o) => JSON.stringify(o).length <= 20_000, 'Zu viele Zusatzfelder'),
  })
  .partial();
export type AiImageModelConfig = z.infer<typeof aiImageModelConfigSchema> & { auto?: Partial<AiImageCaps> };

/* ---------------- catalogue ---------------- */

const GPT_SIZES = ['auto', '1024x1024', '1536x1024', '1024x1536'];
const GPT2_SIZES = [...GPT_SIZES, '2048x2048', '2048x1152', '1152x2048', '2560x1440', '1440x2560', '3840x2160', '2160x3840'];
const COMMON_ASPECTS = ['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3', '21:9'];
const GEMINI_ASPECTS = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'];
const STABILITY_ASPECTS = ['1:1', '16:9', '9:16', '21:9', '9:21', '3:2', '2:3', '5:4', '4:5'];
const STABILITY_STYLES = ['enhance', 'anime', 'photographic', 'digital-art', 'comic-book', 'fantasy-art', 'line-art', 'analog-film', 'neon-punk', 'isometric', 'low-poly', 'origami', 'modeling-compound', 'cinematic', '3d-model', 'pixel-art', 'tile-texture'];
const BFL_ASPECTS = ['21:9', '16:9', '3:2', '4:3', '5:4', '1:1', '4:5', '3:4', '2:3', '9:16', '9:21'];
const FORMATS3 = ['png', 'jpeg', 'webp'];

/** Black Forest Labs' models (fixed list: the API has no model listing). */
export const BFL_MODELS = [
  'flux-2-pro',
  'flux-2-max',
  'flux-2-flex',
  'flux-2-klein-9b',
  'flux-2-klein-4b',
  'flux-kontext-pro',
  'flux-kontext-max',
  'flux-pro-1.1',
  'flux-pro-1.1-ultra',
  'flux-dev',
  'flux-pro-1.0-fill',
  'flux-3-image',
  'flux-3-image-klein',
];
/** Stability AI's models: the three generate endpoints (SD 3.5 in three sizes). */
export const STABILITY_MODELS = ['stable-image-ultra', 'stable-image-core', 'sd3.5-large', 'sd3.5-large-turbo', 'sd3.5-medium'];
/** Suggestions when adding a model of fal.ai or Replicate by hand. */
export const FAL_SUGGESTIONS = ['fal-ai/flux/dev', 'fal-ai/flux/schnell', 'fal-ai/flux-pro/v1.1', 'fal-ai/flux-pro/kontext', 'fal-ai/recraft/v3/text-to-image', 'fal-ai/nano-banana', 'fal-ai/ideogram/v3', 'fal-ai/stable-diffusion-v35-large'];
export const REPLICATE_SUGGESTIONS = ['black-forest-labs/flux-schnell', 'black-forest-labs/flux-dev', 'black-forest-labs/flux-1.1-pro', 'black-forest-labs/flux-kontext-pro', 'ideogram-ai/ideogram-v3-turbo', 'recraft-ai/recraft-v3', 'stability-ai/stable-diffusion-3.5-large', 'google/imagen-4'];

/** The ChatGPT plan makes pictures through the Responses API's tool; this is its model entry. */
export const CHATGPT_IMAGE_MODEL = 'image_generation';

/** Whether a model of a connection that also chats makes pictures (by its name; Ollama reports it). */
export function isImageModelId(type: AiProviderType, id: string): boolean {
  if (isImageOnlyType(type)) return true;
  if (type === 'chatgpt') return id === CHATGPT_IMAGE_MODEL || /^(gpt-image|chatgpt-image)/i.test(id);
  if (type === 'google') return /image|nano-banana|imagen/i.test(id);
  if (type === 'openai') return /gpt-image|chatgpt-image|dall-e|imagen|grok.*imag|flux|stable-diffusion|sdxl|\bsd-?[123]|z-image|qwen-image|seedream|hidream|playground-v|recraft|ideogram/i.test(id);
  return /z-image|flux|stable-diffusion|sdxl/i.test(id);
}

const base = (c: Partial<AiImageCaps>): AiImageCaps => ({ size: 'free', maxN: 1, edit: false, maxInputs: 0, mask: false, maxPrompt: 4000, minSide: 256, maxSide: 2048, step: 16, ...c });

/** The capabilities known for a model by its connection type and name (before what the provider reports and the admin's corrections). */
export function imageCatalog(type: AiProviderType, id: string): AiImageCaps {
  const m = id.toLowerCase();
  if (type === 'openai' || type === 'chatgpt') {
    if (/gpt-image|chatgpt-image/.test(m) || (type === 'chatgpt' && m === CHATGPT_IMAGE_MODEL)) {
      const v2 = /gpt-image-2/.test(m);
      const v25 = /gpt-image-2\.5/.test(m);
      return base({
        size: 'list',
        sizes: v2 ? GPT2_SIZES : GPT_SIZES,
        ...(v2 ? { custom: true, minSide: 256, maxSide: 3840, step: 16 } : {}),
        maxN: type === 'chatgpt' ? 1 : 10,
        edit: true,
        maxInputs: 16,
        mask: true,
        qualities: v25 ? ['auto', 'low', 'medium', 'high', 'xhigh', 'max'] : ['auto', 'low', 'medium', 'high'],
        transparent: true,
        formats: FORMATS3,
        moderation: true,
        maxPrompt: 32_000,
      });
    }
    if (/dall-e-3/.test(m)) return base({ size: 'list', sizes: ['1024x1024', '1792x1024', '1024x1792'], maxN: 1, qualities: ['standard', 'hd'], styles: ['vivid', 'natural'], maxPrompt: 4000 });
    if (/dall-e-2/.test(m)) return base({ size: 'list', sizes: ['256x256', '512x512', '1024x1024'], maxN: 10, edit: true, maxInputs: 1, mask: true, maxPrompt: 1000 });
    // Other OpenAI-compatible servers (xAI, Together, LocalAI …): the common fields; the admin corrects the rest.
    return base({ size: 'list', sizes: ['1024x1024', '1536x1024', '1024x1536', '1792x1024', '1024x1792', '512x512'], custom: true, maxN: 4, maxPrompt: 4000 });
  }
  if (type === 'ollama') return base({ size: 'free', minSide: 256, maxSide: 2048, step: 16, maxN: 1, seed: true, steps: [1, 100], maxPrompt: 4000 });
  if (type === 'google') {
    const v3 = /gemini-3|nano-banana-2/.test(m);
    return base({
      size: 'aspect',
      aspects: /3\.1-flash/.test(m) ? [...GEMINI_ASPECTS, '1:4', '4:1', '1:8', '8:1'] : GEMINI_ASPECTS,
      ...(v3 ? { resolutions: /3\.1-flash-lite/.test(m) ? ['1K'] : /3\.1-flash-image/.test(m) ? ['512', '1K', '2K', '4K'] : ['1K', '2K', '4K'] } : {}),
      maxN: 4,
      edit: true,
      maxInputs: v3 ? 14 : 3,
      seed: true,
      maxPrompt: 30_000,
    });
  }
  if (type === 'bfl') {
    if (/^flux-2-(pro|max)/.test(m)) return base({ size: 'free', minSide: 64, maxSide: 2048, step: 16, edit: true, maxInputs: 8, seed: true, safety: [0, 7], formats: FORMATS3, promptUpsampling: true, maxPrompt: 10_000 });
    if (/^flux-2-flex/.test(m)) return base({ size: 'free', minSide: 64, maxSide: 2048, step: 16, edit: true, maxInputs: 8, seed: true, steps: [1, 50], guidance: [1.5, 10], safety: [0, 7], formats: FORMATS3, promptUpsampling: true, maxPrompt: 10_000 });
    if (/^flux-2-klein/.test(m)) return base({ size: 'free', minSide: 64, maxSide: 2048, step: 16, edit: true, maxInputs: 4, seed: true, safety: [0, 7], formats: FORMATS3, maxPrompt: 10_000 });
    if (/^flux-kontext/.test(m)) return base({ size: 'aspect', aspects: BFL_ASPECTS, edit: true, maxInputs: 4, seed: true, safety: [0, 6], formats: FORMATS3, promptUpsampling: true, maxPrompt: 10_000 });
    if (m === 'flux-pro-1.1-ultra') return base({ size: 'aspect', aspects: BFL_ASPECTS, edit: true, maxInputs: 1, strength: true, seed: true, safety: [0, 6], formats: FORMATS3, styles: ['standard', 'raw'], promptUpsampling: true, maxPrompt: 10_000 });
    if (m === 'flux-pro-1.0-fill') return base({ size: 'free', edit: true, maxInputs: 1, requiresInput: true, mask: true, seed: true, steps: [15, 50], guidance: [1.5, 100], safety: [0, 6], formats: FORMATS3, promptUpsampling: true, maxPrompt: 10_000 });
    if (m === 'flux-dev') return base({ size: 'free', minSide: 256, maxSide: 1440, step: 32, edit: true, maxInputs: 1, seed: true, steps: [1, 50], guidance: [1.5, 5], safety: [0, 6], formats: FORMATS3, promptUpsampling: true, maxPrompt: 10_000 });
    if (/^flux-3-image-klein/.test(m)) return base({ size: 'aspect', aspects: ['21:9', '2:1', '16:9', '3:2', '7:5', '4:3', '5:4', '1:1', '4:5', '3:4', '5:7', '2:3', '9:16', '1:2', '9:21'], resolutions: ['768sq', '1k', '1.5k', '2k', '4k'], edit: true, maxInputs: 4, seed: true, steps: [1, 16], safety: [0, 7], formats: ['png', 'jpeg'], maxPrompt: 10_000 });
    if (/^flux-3-image/.test(m)) return base({ size: 'aspect', aspects: ['21:9', '2:1', '16:9', '3:2', '7:5', '4:3', '5:4', '1:1', '4:5', '3:4', '5:7', '2:3', '9:16', '1:2', '9:21'], resolutions: ['768sq', '1k', '1.5k', '2k', '4k'], edit: true, maxInputs: 4, safety: [0, 7], maxPrompt: 10_000 });
    // flux-pro-1.1 and unknown ones
    return base({ size: 'free', minSide: 256, maxSide: 1440, step: 32, edit: true, maxInputs: 1, seed: true, safety: [0, 6], formats: FORMATS3, promptUpsampling: true, maxPrompt: 10_000 });
  }
  if (type === 'stability') {
    const common = { size: 'aspect' as const, aspects: STABILITY_ASPECTS, negative: true, seed: true, formats: FORMATS3, styles: STABILITY_STYLES, mask: true, edit: true, maxInputs: 1, maxPrompt: 10_000 };
    if (m === 'stable-image-ultra') return base({ ...common, strength: true });
    if (m === 'stable-image-core') return base(common);
    return base({ ...common, strength: true, guidance: [1, 10] });
  }
  if (type === 'comfyui' || type === 'sdwebui')
    return base({ size: 'free', minSide: 64, maxSide: 2048, step: 8, maxN: type === 'sdwebui' ? 8 : 4, edit: true, maxInputs: 1, mask: true, negative: true, seed: true, steps: [1, 150], guidance: [0, 30], strength: true, maxPrompt: 10_000 });
  // fal.ai, Replicate: from the model's input schema (see capsFromSchema); until then the common fields.
  return base({ size: 'aspect', aspects: COMMON_ASPECTS, maxN: 4, seed: true, maxPrompt: 10_000 });
}

/** The capabilities that apply: catalogue, then what the provider reported, then the admin's corrections. */
export function imageCaps(type: AiProviderType, id: string, cfg: AiImageModelConfig | null | undefined): AiImageCaps {
  return { ...imageCatalog(type, id), ...(cfg?.auto ?? {}), ...(cfg?.caps ?? {}) } as AiImageCaps;
}

/** Capabilities read from a model's input schema (JSON schema properties of fal.ai and Replicate models). */
export function capsFromSchema(props: Record<string, any>): Partial<AiImageCaps> {
  const has = (...k: string[]) => k.find((x) => x in props);
  const caps: Partial<AiImageCaps> = { negative: !!has('negative_prompt'), seed: !!has('seed') };
  const en = (k: string | undefined): string[] | undefined => {
    const p = k ? props[k] : undefined;
    const list = p?.enum ?? p?.allOf?.[0]?.enum ?? p?.anyOf?.find((x: any) => x?.enum)?.enum;
    return Array.isArray(list) ? list.filter((x: unknown): x is string => typeof x === 'string').slice(0, 50) : undefined;
  };
  const aspects = en(has('aspect_ratio'))?.filter((x) => aspectRe.test(x));
  if (aspects?.length) {
    caps.size = 'aspect';
    caps.aspects = aspects;
  } else if (has('image_size', 'width')) {
    caps.size = 'free';
    caps.minSide = 256;
    caps.maxSide = 2048;
    caps.step = 16;
  }
  const n = has('num_images', 'num_outputs');
  if (n) caps.maxN = Math.max(1, Math.min(10, Number(props[n]?.maximum) || 4));
  else caps.maxN = 1;
  const steps = has('num_inference_steps', 'steps');
  if (steps) caps.steps = [Number(props[steps]?.minimum) || 1, Number(props[steps]?.maximum) || 50];
  const guidance = has('guidance_scale', 'guidance', 'cfg');
  if (guidance) caps.guidance = [Number(props[guidance]?.minimum) || 0, Number(props[guidance]?.maximum) || 20];
  const input = has('image_url', 'image_urls', 'input_image', 'image', 'image_input', 'input_images');
  caps.edit = !!input;
  caps.maxInputs = input ? (/s$/.test(input) ? Math.min(16, Number(props[input]?.maxItems) || 4) : 1) : 0;
  caps.mask = !!has('mask_url', 'mask', 'mask_image');
  caps.strength = !!has('strength', 'prompt_strength', 'image_prompt_strength');
  const formats = en(has('output_format'))?.map((f) => (f === 'jpg' ? 'jpeg' : f)).filter((f) => FORMATS3.includes(f));
  if (formats?.length) caps.formats = formats;
  const styles = en(has('style', 'style_preset'));
  if (styles?.length) caps.styles = styles;
  return caps;
}

/* ---------------- fitting the parameters to a model ---------------- */

/** Width and height of `WxH`. */
export function parseSize(s: string | undefined): [number, number] | null {
  const m = /^(\d+)x(\d+)$/.exec(s ?? '');
  return m ? [Number(m[1]), Number(m[2])] : null;
}

const ratio = (a: string) => {
  const [w, h] = a.split(':').map(Number);
  return w && h ? w / h : 1;
};

/** The aspect ratio of the list closest to `w`/`h`. */
export function nearestAspect(aspects: string[], w: number, h: number): string {
  const want = Math.log(w / h);
  return aspects.reduce((best, a) => (Math.abs(Math.log(ratio(a)) - want) < Math.abs(Math.log(ratio(best)) - want) ? a : best), aspects[0] ?? '1:1');
}

/** Width and height for an aspect ratio at about one megapixel (or the model's limits), divisible by `step`. */
export function sizeForAspect(caps: Pick<AiImageCaps, 'minSide' | 'maxSide' | 'step'>, aspect: string, megapixels = 1): [number, number] {
  const r = ratio(aspect);
  const step = caps.step ?? 16;
  const area = megapixels * 1024 * 1024;
  const fit = (v: number) => Math.min(caps.maxSide ?? 2048, Math.max(caps.minSide ?? 256, Math.round(v / step) * step));
  return [fit(Math.sqrt(area * r)), fit(Math.sqrt(area / r))];
}

/**
 * The parameters a model gets: only what it knows, within its limits (sizes, counts, ranges, lists). Unknown values
 * fall back to the defaults or are left out (the provider's own default then).
 */
export function fitImageParams(caps: AiImageCaps, p: AiImageParams, maxN = 10): AiImageParams {
  const out: AiImageParams = {};
  const inList = (v: string | undefined, list: string[] | undefined) => (v && list?.includes(v) ? v : undefined);
  const clamp = (v: number | undefined, r: [number, number] | undefined) => (v === undefined || !r ? undefined : Math.min(r[1], Math.max(r[0], v)));
  out.n = Math.max(1, Math.min(p.n ?? 1, caps.maxN, maxN));
  if (caps.size === 'list') {
    const wh = parseSize(p.size);
    if (p.size && caps.sizes?.includes(p.size)) out.size = p.size;
    else if (wh && caps.custom) {
      const step = caps.step ?? 16;
      const fit = (v: number) => Math.min(caps.maxSide ?? 4096, Math.max(caps.minSide ?? 256, Math.round(v / step) * step));
      out.size = `${fit(wh[0])}x${fit(wh[1])}`;
    } else if ((wh || p.aspect) && caps.sizes?.length) {
      // The listed size closest to the wanted ratio.
      const [w, h] = wh ?? [ratio(p.aspect!), 1];
      const listed = caps.sizes.map(parseSize).filter((x): x is [number, number] => !!x);
      const best = listed.reduce((b, s) => (Math.abs(Math.log(s[0] / s[1]) - Math.log(w / h)) < Math.abs(Math.log(b[0] / b[1]) - Math.log(w / h)) ? s : b), listed[0]);
      if (best) out.size = `${best[0]}x${best[1]}`;
    }
  } else if (caps.size === 'aspect') {
    const wh = parseSize(p.size);
    const aspects = caps.aspects ?? COMMON_ASPECTS;
    out.aspect = inList(p.aspect, aspects) ?? (wh ? nearestAspect(aspects, wh[0], wh[1]) : p.aspect ? nearestAspect(aspects, ratio(p.aspect), 1) : undefined);
    out.resolution = inList(p.resolution, caps.resolutions);
  } else {
    const wh = parseSize(p.size) ?? (p.aspect ? sizeForAspect(caps, p.aspect) : null);
    if (wh) {
      const step = caps.step ?? 16;
      const fit = (v: number) => Math.min(caps.maxSide ?? 2048, Math.max(caps.minSide ?? 256, Math.round(v / step) * step));
      out.size = `${fit(wh[0])}x${fit(wh[1])}`;
    }
  }
  out.quality = inList(p.quality, caps.qualities);
  if (caps.transparent && p.background) out.background = p.background;
  out.format = inList(p.format, caps.formats) as AiImageParams['format'];
  // Transparency needs a format with alpha.
  if (out.background === 'transparent' && out.format === 'jpeg') out.format = 'png';
  if (caps.seed && p.seed !== undefined && p.seed !== null) out.seed = p.seed;
  if (caps.negative && p.negative?.trim()) out.negative = p.negative.trim();
  out.steps = clamp(p.steps, caps.steps);
  out.guidance = clamp(p.guidance, caps.guidance);
  out.sampler = inList(p.sampler, caps.samplers);
  out.scheduler = inList(p.scheduler, caps.schedulers);
  out.style = inList(p.style, caps.styles);
  if (caps.strength && p.strength !== undefined) out.strength = p.strength;
  if (caps.moderation && p.moderation) out.moderation = p.moderation;
  out.safety = clamp(p.safety, caps.safety);
  if (caps.promptUpsampling && p.promptUpsampling !== undefined) out.promptUpsampling = p.promptUpsampling;
  for (const k of Object.keys(out) as (keyof AiImageParams)[]) if (out[k] === undefined) delete out[k];
  return out;
}

/* ---------------- what clients see and send ---------------- */

/** A picture made by a model (gallery, answers). */
export interface AiGeneratedImage {
  /** The file (`/ai/files/:id`). */
  id: string;
  name: string;
  mime: string;
  size: number;
  width: number;
  height: number;
  prompt: string;
  /** The prompt as the model or the prompt helper rewrote it. */
  revisedPrompt: string | null;
  modelId: string | null;
  modelName: string;
  params: AiImageParams;
  seed: number | null;
  chatId: string | null;
  messageId: string | null;
  /** The picture it was made from (edit). */
  sourceId: string | null;
  createdAt: string;
}

/** What an answer of an image model carries besides its pictures. */
export interface AiImageMeta {
  prompt: string;
  revisedPrompt?: string;
  params: AiImageParams;
  seeds?: (number | null)[];
  /** Pictures it was made from (edit). */
  inputs?: string[];
  masked?: boolean;
}

/** Options of a question to an image model (kept with the question for "Neu erzeugen"). */
export const aiImageAskSchema = z.object({
  params: aiImageParamsSchema.optional(),
  /** Pictures of the chat to edit or to take as references (file ids). */
  refs: z.array(z.string().min(1).max(64)).max(16).optional(),
  /** Mask for the first picture: white = paint here (PNG, base64). */
  mask: z.string().max(12_000_000).optional(),
  /** Let the prompt helper rewrite the prompt first. */
  enhance: z.boolean().optional(),
});
export type AiImageAsk = z.infer<typeof aiImageAskSchema>;

/** A picture without a chat (editor, mask editor, gallery). */
export const aiImageRequestSchema = z.object({
  modelId: z.string().min(1).max(64).optional(),
  prompt: z.string().trim().min(1, 'Beschreibung fehlt').max(32_000),
  params: aiImageParamsSchema.optional(),
  /** Input pictures: files of the AI (ids) … */
  refs: z.array(z.string().min(1).max(64)).max(16).optional(),
  /** … or a picture of a vault. */
  vaultRef: z.object({ vaultId: z.string().min(1).max(64), path: z.string().min(1).max(1000) }).optional(),
  mask: z.string().max(12_000_000).optional(),
  enhance: z.boolean().optional(),
  /** The note the description was taken from ("Bild daraus erzeugen …", 2.18.2, S-67): refused when read-protected. */
  note: z.object({ vaultId: z.string().min(1).max(64), path: z.string().min(1).max(1000) }).optional(),
});
export type AiImageRequestInput = z.infer<typeof aiImageRequestSchema>;

/** Events of `/ai/images` (server-sent). */
export type AiImageEvent =
  | { type: 'status'; phase: 'enhance' | 'queue' | 'generate' | 'download'; progress?: number }
  | { type: 'preview'; data: string; mime: string }
  | { type: 'done'; images: AiGeneratedImage[]; revisedPrompt?: string; note?: string }
  | { type: 'error'; message: string };

/** Saves a picture of the AI into a vault (as a file; optionally embedded in a note). */
export const aiSaveImageSchema = z.object({
  vaultId: z.string().min(1).max(64),
  /** Folder in the vault ('' = by the vault's attachment setting for `notePath`, else the root). */
  folder: z.string().max(500).optional(),
  name: z.string().trim().max(200).optional(),
  /** The note the picture belongs to (attachment folder relative to it; embed). */
  notePath: z.string().max(1000).optional(),
  /** Appends `![[…]]` to the note. */
  embed: z.boolean().optional(),
});

export interface AiImageGalleryPage {
  images: AiGeneratedImage[];
  /** For the next page (null: no more). */
  next: string | null;
}
