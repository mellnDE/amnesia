import { googleBase, headersFor, json, ProviderError, request } from '../providers.js';
import type { ImageAdapter } from './types.js';

/**
 * Gemini's image models (Nano Banana): `POST /v1beta/models/<model>:generateContent` with
 * `generationConfig.responseModalities: ["TEXT", "IMAGE"]` and `imageConfig` (aspectRatio, imageSize). Input pictures
 * go as `inlineData` parts; the pictures come back as `inlineData` parts of the candidate (thought pictures, marked
 * `thought`, are left out). One picture per request: several pictures are several requests.
 */
export const googleImages: ImageAdapter = {
  async *generate(c, req, signal) {
    const p = req.params;
    const parts: unknown[] = [{ text: req.prompt }, ...req.inputs.map((i) => ({ inlineData: { mimeType: i.mime, data: i.data.toString('base64') } }))];
    for (let n = 0; n < (p.n ?? 1); n++) {
      const imageConfig: Record<string, unknown> = {};
      if (p.aspect) imageConfig.aspectRatio = p.aspect;
      if (p.resolution) imageConfig.imageSize = p.resolution;
      const generationConfig: Record<string, unknown> = { responseModalities: ['TEXT', 'IMAGE'], ...(Object.keys(imageConfig).length ? { imageConfig } : {}) };
      if (p.seed !== undefined && p.seed !== null) generationConfig.seed = (p.seed + n) % 2_147_483_647;
      const body = { ...req.extra, contents: [{ role: 'user', parts }], generationConfig };
      yield { type: 'progress', phase: 'generate', progress: n / (p.n ?? 1) };
      const res = await request(`${googleBase(c.baseUrl)}/models/${encodeURIComponent(req.model)}:generateContent`, { method: 'POST', headers: json(headersFor(c)), body: JSON.stringify(body), signal });
      const j = (await res.json()) as any;
      const cand = j.candidates?.[0];
      const out = (cand?.content?.parts ?? []) as any[];
      let got = false;
      for (const part of out) {
        if (part.thought) continue;
        const inline = part.inlineData ?? part.inline_data;
        if (inline?.data) {
          got = true;
          yield { type: 'image', data: Buffer.from(String(inline.data), 'base64'), ...(p.seed !== undefined && p.seed !== null ? { seed: (p.seed + n) % 2_147_483_647 } : {}) };
        } else if (typeof part.text === 'string' && part.text.trim() && n === 0) yield { type: 'text', text: part.text.trim() };
      }
      if (!got) {
        const why = cand?.finishReason ?? j.promptFeedback?.blockReason;
        throw new ProviderError(why ? `Gemini hat kein Bild geliefert (${why})` : 'Gemini hat kein Bild geliefert');
      }
    }
  },
};
