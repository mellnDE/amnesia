import { headersFor, json, ProviderError, request, trim, type ConnectionConfig } from '../providers.js';
import { sleep, type AdapterContext, type ImageAdapter, type ImageEvent, type ImageRequest } from './types.js';
import { dataUri, dims, fromBase64, maskBw, onlyKnown, randomSeed, widthHeight } from './util.js';

/**
 * Hosted model collections where every model has its own input schema: fal.ai (queue API) and Replicate
 * (predictions). The common fields are mapped to the names these models use; when the model's schema is known
 * (read when the admin adds it), only the fields it lists are sent. The admin's extra fields go along as they are.
 */

/** The fields of a request under the names fal.ai and Replicate models use (the schema decides which are sent). */
async function commonInput(req: ImageRequest, flavour: 'fal' | 'replicate', seed: number): Promise<Record<string, unknown>> {
  const p = req.params;
  const keys = req.inputKeys;
  const knows = (k: string) => !keys?.length || keys.includes(k);
  const input: Record<string, unknown> = { prompt: req.prompt };
  if (p.negative) input.negative_prompt = p.negative;
  if (req.caps.seed) input.seed = seed;
  if ((p.n ?? 1) > 1) input[flavour === 'fal' ? 'num_images' : 'num_outputs'] = p.n;
  if (p.steps) input.num_inference_steps = p.steps;
  if (p.guidance !== undefined) input[keys?.includes('guidance') ? 'guidance' : 'guidance_scale'] = p.guidance;
  if (p.aspect) input.aspect_ratio = p.aspect;
  if (p.size) {
    const [w, h] = widthHeight(p);
    if (flavour === 'fal' && knows('image_size')) input.image_size = { width: w, height: h };
    else {
      input.width = w;
      input.height = h;
    }
  }
  if (p.format) input.output_format = flavour === 'replicate' && p.format === 'jpeg' ? 'jpg' : p.format;
  if (p.style) input[keys?.includes('style_preset') ? 'style_preset' : 'style'] = p.style;
  if (req.inputs.length) {
    const uris = req.inputs.map((i) => dataUri(i.mime, i.data));
    const many = keys?.find((k) => ['image_urls', 'input_images', 'image_input'].includes(k));
    const one = keys?.find((k) => ['image_url', 'input_image', 'image'].includes(k));
    if (many && (uris.length > 1 || !one)) input[many] = uris;
    else if (one) input[one] = uris[0];
    else if (flavour === 'fal') input[uris.length > 1 ? 'image_urls' : 'image_url'] = uris.length > 1 ? uris : uris[0];
    else input.image = uris[0];
    if (p.strength !== undefined) input[keys?.find((k) => ['prompt_strength', 'image_prompt_strength'].includes(k)) ?? 'strength'] = p.strength;
  }
  if (req.mask && req.inputs.length) {
    const { width, height } = await dims(req.inputs[0].data);
    const mask = dataUri('image/png', await maskBw(req.mask, width, height));
    input[keys?.find((k) => ['mask_url', 'mask', 'mask_image'].includes(k)) ?? (flavour === 'fal' ? 'mask_url' : 'mask')] = mask;
  }
  // The admin's extra fields first, the request's fields win; with a schema only what the model knows.
  return { ...req.extra, ...onlyKnown(input, keys) };
}

/** URLs (or data URIs) of the pictures in a model's output, whatever its shape. */
export function outputUrls(out: unknown): string[] {
  if (typeof out === 'string') return /^(https?:|data:image\/)/.test(out) ? [out] : [];
  if (Array.isArray(out)) return out.flatMap(outputUrls);
  if (out && typeof out === 'object') {
    const o = out as Record<string, unknown>;
    if (typeof o.url === 'string') return [o.url];
    for (const k of ['images', 'image', 'output', 'outputs', 'files']) if (k in o) return outputUrls(o[k]);
  }
  return [];
}

async function* download(urls: string[], signal: AbortSignal, ctx: AdapterContext, seed: number | null): AsyncGenerator<ImageEvent> {
  if (!urls.length) throw new ProviderError('Der Dienst hat kein Bild geliefert');
  yield { type: 'progress', phase: 'download' };
  for (const [i, u] of urls.entries()) yield { type: 'image', data: u.startsWith('data:') ? fromBase64(u) : await ctx.fetchResult(u, signal), seed: seed === null ? null : seed + i };
}

/** Cancels a job when the answer is stopped (best effort). */
function cancelOnAbort(signal: AbortSignal, cancel: () => Promise<unknown>) {
  const stop = () => void cancel().catch(() => undefined);
  signal.addEventListener('abort', stop, { once: true });
  return () => signal.removeEventListener('abort', stop);
}

/** Properties of the input schema in an OpenAPI document (the schema of the POST body of `path`, else `Input`). */
export function inputProps(doc: any, path?: string): Record<string, unknown> | null {
  const comps = doc?.components?.schemas ?? {};
  const deref = (s: any) => (s?.$ref ? comps[String(s.$ref).split('/').pop()!] : s);
  const op = path ? doc?.paths?.[path]?.post : Object.values(doc?.paths ?? {}).map((x: any) => x?.post).find((x: any) => x?.requestBody);
  const body = deref(op?.requestBody?.content?.['application/json']?.schema);
  const props = body?.properties ?? deref(comps.Input)?.properties;
  return props && typeof props === 'object' ? props : null;
}

export const falImages: ImageAdapter = {
  async *generate(c, req, signal, ctx) {
    const base = trim(c.baseUrl);
    const seed = req.params.seed ?? randomSeed();
    yield { type: 'progress', phase: 'queue' };
    const res = await request(`${base}/${req.model.replace(/^\/+/, '')}`, { method: 'POST', headers: json(headersFor(c)), body: JSON.stringify(await commonInput(req, 'fal', seed)), signal });
    const job = (await res.json()) as { request_id?: string; status_url?: string; response_url?: string; cancel_url?: string };
    if (!job.request_id) throw new ProviderError('fal.ai hat keinen Auftrag angelegt');
    const app = req.model.split('/').slice(0, 2).join('/');
    const statusUrl = job.status_url ?? `${base}/${app}/requests/${job.request_id}/status`;
    const resultUrl = job.response_url ?? `${base}/${app}/requests/${job.request_id}`;
    const cancelUrl = job.cancel_url ?? `${base}/${app}/requests/${job.request_id}/cancel`;
    const off = cancelOnAbort(signal, () => fetch(cancelUrl, { method: 'PUT', headers: headersFor(c) }));
    try {
      for (;;) {
        await sleep(ctx.pollMs, signal);
        const st = (await (await request(statusUrl, { headers: headersFor(c), signal })).json()) as { status?: string; queue_position?: number; error?: string };
        if (st.status === 'COMPLETED') {
          if (st.error) throw new ProviderError(`fal.ai: ${st.error}`);
          break;
        }
        yield { type: 'progress', phase: st.status === 'IN_QUEUE' ? 'queue' : 'generate' };
      }
      const out = (await (await request(resultUrl, { headers: headersFor(c), signal })).json()) as { seed?: number };
      yield* download(outputUrls(out), signal, ctx, typeof out.seed === 'number' ? out.seed : req.caps.seed ? seed : null);
    } finally {
      off();
    }
  },
};

/** The input schema of a fal.ai model (its public OpenAPI document). */
export async function falSchema(modelId: string, ctx: AdapterContext, signal: AbortSignal): Promise<Record<string, unknown> | null> {
  const raw = await ctx.fetchResult(`https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=${encodeURIComponent(modelId)}`, signal);
  return inputProps(JSON.parse(raw.toString('utf8')), `/${modelId}`);
}

export const replicateImages: ImageAdapter = {
  async *generate(c, req, signal, ctx) {
    const base = trim(c.baseUrl).replace(/\/v1$/, '');
    const seed = req.params.seed ?? randomSeed();
    const input = await commonInput(req, 'replicate', seed);
    // "owner/name" (official models) or "owner/name:version".
    const [name, version] = req.model.split(':');
    const url = version ? `${base}/v1/predictions` : `${base}/v1/models/${name}/predictions`;
    yield { type: 'progress', phase: 'queue' };
    const res = await request(url, { method: 'POST', headers: { ...json(headersFor(c)), Prefer: 'wait=60' }, body: JSON.stringify(version ? { version, input } : { input }), signal });
    let pred = (await res.json()) as { id?: string; status?: string; output?: unknown; error?: unknown; urls?: { get?: string; cancel?: string } };
    const get = pred.urls?.get ?? `${base}/v1/predictions/${pred.id}`;
    const off = cancelOnAbort(signal, () => fetch(pred.urls?.cancel ?? `${base}/v1/predictions/${pred.id}/cancel`, { method: 'POST', headers: headersFor(c) }));
    try {
      while (pred.status !== 'succeeded') {
        if (pred.status === 'failed' || pred.status === 'canceled') throw new ProviderError(`Replicate: ${typeof pred.error === 'string' ? pred.error : pred.status}`);
        yield { type: 'progress', phase: pred.status === 'starting' ? 'queue' : 'generate' };
        await sleep(ctx.pollMs, signal);
        pred = (await (await request(get, { headers: headersFor(c), signal })).json()) as typeof pred;
      }
      yield* download(outputUrls(pred.output), signal, ctx, req.caps.seed ? seed : null);
    } finally {
      off();
    }
  },
};

/** The input schema of a Replicate model (latest version). */
export async function replicateSchema(c: ConnectionConfig, modelId: string, signal: AbortSignal): Promise<Record<string, unknown> | null> {
  const base = trim(c.baseUrl).replace(/\/v1$/, '');
  const [name] = modelId.split(':');
  const res = await request(`${base}/v1/models/${name}`, { headers: headersFor(c), signal });
  const j = (await res.json()) as any;
  return inputProps(j?.latest_version?.openapi_schema);
}
