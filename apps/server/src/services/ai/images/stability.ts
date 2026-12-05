import { STABILITY_MODELS } from '@vault/shared';
import { headersFor, ProviderError, request, trim } from '../providers.js';
import type { ImageAdapter } from './types.js';
import { dims, maskBw, randomSeed, toPng } from './util.js';

/**
 * Stability AI (v2beta, multipart): `/v2beta/stable-image/generate/{ultra,core,sd3}`, with a mask
 * `/v2beta/stable-image/edit/inpaint` (white = repaint). `Accept: application/json` answers `{ image, finish_reason, seed }`.
 */
export const stabilityImages: ImageAdapter = {
  async models() {
    return STABILITY_MODELS.map((id) => ({ id, name: id, vision: false, thinking: false, image: true }));
  },
  async *generate(c, req, signal) {
    const base = trim(c.baseUrl).replace(/\/v2beta$/, '');
    const p = req.params;
    const endpoint = req.model === 'stable-image-ultra' ? 'ultra' : req.model === 'stable-image-core' ? 'core' : 'sd3';
    const masked = !!(req.mask && req.inputs.length);
    if (req.inputs.length && !masked && endpoint === 'core') throw new ProviderError('Stable Image Core kann Bilder nur mit einer Maske bearbeiten.');
    let maskPng: Buffer | null = null;
    if (masked) {
      const { width, height } = await dims(req.inputs[0].data);
      maskPng = await maskBw(req.mask!, width, height);
    }
    for (let n = 0; n < (p.n ?? 1); n++) {
      const seed = p.seed ?? randomSeed();
      const form = new FormData();
      const add = (k: string, v: unknown) => v !== undefined && v !== null && v !== '' && form.append(k, String(v));
      for (const [k, v] of Object.entries(req.extra)) add(k, typeof v === 'object' ? JSON.stringify(v) : v);
      add('prompt', req.prompt);
      add('negative_prompt', p.negative);
      add('seed', (seed + n) % 4_294_967_294);
      add('output_format', p.format);
      add('style_preset', p.style);
      let path: string;
      if (masked) {
        path = 'edit/inpaint';
        form.append('image', new Blob([new Uint8Array(await toPng(req.inputs[0].data))], { type: 'image/png' }), 'bild.png');
        form.append('mask', new Blob([new Uint8Array(maskPng!)], { type: 'image/png' }), 'maske.png');
      } else {
        path = `generate/${endpoint}`;
        add('aspect_ratio', req.inputs.length ? undefined : p.aspect);
        if (endpoint === 'sd3') {
          add('model', req.model);
          add('cfg_scale', p.guidance);
        }
        if (req.inputs.length) {
          if (endpoint === 'sd3') add('mode', 'image-to-image');
          form.append('image', new Blob([new Uint8Array(await toPng(req.inputs[0].data))], { type: 'image/png' }), 'bild.png');
          add('strength', p.strength ?? 0.6);
        }
      }
      yield { type: 'progress', phase: 'generate', progress: n / (p.n ?? 1) };
      const res = await request(`${base}/v2beta/stable-image/${path}`, { method: 'POST', headers: { ...headersFor(c), Accept: 'application/json' }, body: form, signal });
      const j = (await res.json()) as { image?: string; finish_reason?: string; seed?: number };
      if (j.finish_reason === 'CONTENT_FILTERED') throw new ProviderError('Stability AI hat das Bild gefiltert (Inhaltsrichtlinien).', undefined, 'content_filtered');
      if (!j.image) throw new ProviderError('Stability AI hat kein Bild geliefert');
      yield { type: 'image', data: Buffer.from(j.image, 'base64'), seed: typeof j.seed === 'number' ? j.seed : seed + n };
    }
  },
};
