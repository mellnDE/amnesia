import { headersFor, json, ndjson, ProviderError, request, trim } from '../providers.js';
import type { ImageAdapter } from './types.js';
import { fromBase64, randomSeed, widthHeight } from './util.js';

/**
 * Ollama's image models (experimental; so far only on macOS): `POST /api/generate` with `width`, `height` and
 * `steps` at the top level and the seed in `options` (fields as in the official ollama-js client). The stream
 * reports `completed` / `total` steps; the last line carries the picture in `image` (base64 PNG).
 */
export const ollamaImages: ImageAdapter = {
  async *generate(c, req, signal) {
    const [width, height] = widthHeight(req.params);
    for (let n = 0; n < (req.params.n ?? 1); n++) {
      const seed = req.params.seed ?? randomSeed();
      const body: Record<string, unknown> = { ...req.extra, model: req.model, prompt: req.prompt, width, height, stream: true, options: { seed: seed + n } };
      if (req.params.steps) body.steps = req.params.steps;
      yield { type: 'progress', phase: 'generate', progress: 0 };
      const res = await request(`${trim(c.baseUrl)}/api/generate`, { method: 'POST', headers: json(headersFor(c)), body: JSON.stringify(body), signal });
      let got = false;
      for await (const j of ndjson(res)) {
        if (!j) continue;
        if (j.error) throw new ProviderError(String(j.error));
        if (typeof j.total === 'number' && j.total > 0 && typeof j.completed === 'number') yield { type: 'progress', phase: 'generate', progress: j.completed / j.total };
        if (typeof j.image === 'string' && j.image) {
          got = true;
          yield { type: 'image', data: fromBase64(j.image), seed: seed + n };
        }
        if (j.done) break;
      }
      if (!got) throw new ProviderError('Ollama hat kein Bild geliefert. Ist das ein Bildmodell (z. B. x/z-image-turbo) und läuft Ollama auf macOS?');
    }
  },
};
