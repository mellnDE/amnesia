import { BFL_MODELS } from '@vault/shared';
import { headersFor, json, ProviderError, request, trim } from '../providers.js';
import { sleep, type ImageAdapter } from './types.js';
import { maskBw, dims, randomSeed, widthHeight } from './util.js';

/**
 * Black Forest Labs: `POST /v1/<model>` (header `x-key`) returns `{ id, polling_url }`; the job is polled at
 * `polling_url` until `status` is `Ready` (`result.sample`: a signed URL, valid for 10 minutes). Input pictures go as
 * base64 in `input_image`, `input_image_2` … (FLUX.2, Kontext), `image_prompt` (FLUX 1.1) or `image` with `mask` (Fill).
 */

const FAILED = new Set(['Error', 'Failed', 'Request Moderated', 'Content Moderated', 'Task not found', 'No Card Generated']);

function body(req: Parameters<ImageAdapter['generate']>[1], seed: number, mask: string | null): Record<string, unknown> {
  const p = req.params;
  const m = req.model;
  const b: Record<string, unknown> = { ...req.extra, prompt: req.prompt };
  const b64 = req.inputs.map((i) => i.data.toString('base64'));
  if (req.caps.size === 'aspect') {
    if (p.aspect) b.aspect_ratio = p.aspect;
    if (p.resolution) b.resolution = p.resolution;
  } else if (m !== 'flux-pro-1.0-fill') {
    const [w, h] = widthHeight(p);
    b.width = w;
    b.height = h;
  }
  if (req.caps.seed) b.seed = seed;
  if (p.steps) b.steps = p.steps;
  if (p.guidance !== undefined) b.guidance = p.guidance;
  if (p.safety !== undefined) b.safety_tolerance = p.safety;
  if (p.format) b.output_format = p.format;
  if (p.promptUpsampling !== undefined) {
    // FLUX.2 pro/max rewrite by default and take `disable_pup` instead.
    if (/^flux-2-(pro|max)/.test(m)) b.disable_pup = !p.promptUpsampling;
    else b.prompt_upsampling = p.promptUpsampling;
  }
  if (m === 'flux-pro-1.1-ultra' && p.style) b.raw = p.style === 'raw';
  if (m === 'flux-pro-1.0-fill') {
    b.image = b64[0];
    if (mask) b.mask = mask;
  } else if (/^flux-3-image/.test(m)) {
    if (b64.length) b.images = b64;
  } else if (/^flux-(2|kontext)/.test(m)) {
    b64.forEach((d, i) => (b[i ? `input_image_${i + 1}` : 'input_image'] = d));
  } else if (b64.length) {
    b.image_prompt = b64[0];
    if (p.strength !== undefined) b.image_prompt_strength = p.strength;
  }
  return b;
}

export const bflImages: ImageAdapter = {
  async models() {
    return BFL_MODELS.map((id) => ({ id, name: id, vision: false, thinking: false, image: true }));
  },
  async *generate(c, req, signal, ctx) {
    const base = trim(c.baseUrl).replace(/\/v1$/, '');
    let mask: string | null = null;
    if (req.mask && req.inputs.length) {
      const { width, height } = await dims(req.inputs[0].data);
      mask = (await maskBw(req.mask, width, height)).toString('base64');
    }
    for (let n = 0; n < (req.params.n ?? 1); n++) {
      const seed = req.params.seed ?? randomSeed();
      yield { type: 'progress', phase: 'queue', progress: n / (req.params.n ?? 1) };
      const res = await request(`${base}/v1/${encodeURIComponent(req.model)}`, { method: 'POST', headers: json(headersFor(c)), body: JSON.stringify(body(req, seed + n, mask)), signal });
      const job = (await res.json()) as { id?: string; polling_url?: string };
      if (!job.id) throw new ProviderError('Black Forest Labs hat keinen Auftrag angelegt');
      const poll = job.polling_url ?? `${base}/v1/get_result?id=${encodeURIComponent(job.id)}`;
      for (;;) {
        await sleep(ctx.pollMs, signal);
        const r = (await (await request(poll, { headers: headersFor(c), signal })).json()) as { status?: string; result?: { sample?: string }; progress?: number | null };
        if (r.status === 'Ready') {
          if (!r.result?.sample) throw new ProviderError('Black Forest Labs hat kein Bild geliefert');
          yield { type: 'progress', phase: 'download' };
          yield { type: 'image', data: await ctx.fetchResult(r.result.sample, signal), ...(req.caps.seed ? { seed: seed + n } : {}) };
          break;
        }
        if (r.status && FAILED.has(r.status)) throw new ProviderError(`Black Forest Labs: ${r.status}`, undefined, r.status.toLowerCase().replace(/\s+/g, '_'));
        yield { type: 'progress', phase: 'generate', ...(typeof r.progress === 'number' ? { progress: r.progress > 1 ? r.progress / 100 : r.progress } : {}) };
      }
    }
  },
};
