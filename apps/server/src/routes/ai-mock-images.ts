import type { FastifyInstance, FastifyRequest } from 'fastify';
import sharp from 'sharp';

/**
 * Fake image services for the tests (only with AI_MOCK=1, 2.17.0). Each one answers in the form of the provider's
 * published API reference (docs/IMAGE-APIS.md), with a picture of one colour in the size asked for:
 *  - OpenAI (and compatible): /_test/img/openai/v1 – models, images/generations, images/edits (multipart), streaming
 *  - Ollama: /_test/img/ollama – api/tags, api/generate (NDJSON with progress)
 *  - Google: /_test/img/google/v1beta – models, models/<m>:generateContent
 *  - Black Forest Labs: /_test/img/bfl/v1/<model> with polling (get_result)
 *  - Stability AI: /_test/img/stability/v2beta/stable-image/… (multipart)
 *  - fal.ai: /_test/img/fal/<model> (queue: status, result, cancel)
 *  - Replicate: /_test/img/replicate/v1/… (predictions, model schema)
 *  - ComfyUI: /_test/img/comfy – object_info, upload/image, prompt, history, view, interrupt
 *  - AUTOMATIC1111 WebUI: /_test/img/sd/sdapi/v1 – sd-models, samplers, schedulers, txt2img, img2img, progress
 * Words in the prompt: "kaputt" → an error of the service, "langsam" → takes a few seconds (stop tests),
 * "kein-bild" → something that is no picture (SVG), "moderiert" → refused by the provider's filter.
 * GET /_test/img/last returns the last request per service (fields; files as name, type, size, width, height).
 */

const COLOURS = ['#e4572e', '#29335c', '#f3a712', '#669bbc', '#a8c686', '#8e7dbe'];

async function picture(width: number, height: number, prompt: string, format: 'png' | 'jpeg' | 'webp' = 'png'): Promise<Buffer> {
  let h = 0;
  for (const c of prompt) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const img = sharp({ create: { width: Math.max(16, Math.min(4096, width)), height: Math.max(16, Math.min(4096, height)), channels: 3, background: COLOURS[h % COLOURS.length] } });
  return format === 'jpeg' ? img.jpeg().toBuffer() : format === 'webp' ? img.webp().toBuffer() : img.png().toBuffer();
}

const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
const size = (s: unknown, fallback: [number, number] = [1024, 1024]): [number, number] => {
  const m = /^(\d+)x(\d+)$/.exec(String(s ?? ''));
  return m ? [Number(m[1]), Number(m[2])] : fallback;
};
const aspectSize = (a: unknown): [number, number] => {
  const m = /^(\d+):(\d+)$/.exec(String(a ?? ''));
  if (!m) return [1024, 1024];
  const r = Number(m[1]) / Number(m[2]);
  return [Math.round(Math.sqrt(1024 * 1024 * r) / 16) * 16, Math.round(Math.sqrt((1024 * 1024) / r) / 16) * 16];
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Fields and files of a multipart body (files described, not kept). */
async function formOf(req: FastifyRequest): Promise<{ fields: Record<string, string | string[]>; files: Record<string, { name: string; type: string; size: number; width?: number; height?: number; alpha?: boolean; data: Buffer }[]> }> {
  const form = await new Response(new Uint8Array(req.body as Buffer), { headers: { 'content-type': String(req.headers['content-type']) } }).formData();
  const fields: Record<string, string | string[]> = {};
  const files: Record<string, { name: string; type: string; size: number; width?: number; height?: number; alpha?: boolean; data: Buffer }[]> = {};
  for (const [k, v] of form.entries()) {
    if (typeof v === 'string') {
      const cur = fields[k];
      fields[k] = cur === undefined ? v : Array.isArray(cur) ? [...cur, v] : [cur, v];
    } else {
      const data = Buffer.from(await v.arrayBuffer());
      const meta = await sharp(data)
        .metadata()
        .catch(() => null);
      (files[k] ??= []).push({ name: v.name, type: v.type, size: data.length, width: meta?.width, height: meta?.height, alpha: meta?.hasAlpha, data });
    }
  }
  return { fields, files };
}

const describe = (files: Awaited<ReturnType<typeof formOf>>['files']) => Object.fromEntries(Object.entries(files).map(([k, list]) => [k, list.map(({ data: _d, ...f }) => f)]));

export async function aiMockImageRoutes(api: FastifyInstance) {
  const last: Record<string, unknown> = {};
  const stored = new Map<string, { data: Buffer; type: string }>();
  let n = 0;
  if (!api.hasContentTypeParser('multipart/form-data')) api.addContentTypeParser('multipart/form-data', { parseAs: 'buffer', bodyLimit: 60 * 1024 * 1024 }, (_req, body, done) => done(null, body));
  const origin = (req: FastifyRequest) => `${req.protocol}://${req.headers.host}`;
  /** Keeps a picture for download by URL (BFL, fal.ai, Replicate, dall-e URLs). */
  const host = (req: FastifyRequest, data: Buffer, type = 'image/png') => {
    const id = `bild-${++n}.${type.split('/')[1]}`;
    stored.set(id, { data, type });
    return `${origin(req)}/api/v1/_test/img/file/${id}`;
  };
  const fail = (prompt: string) => (/kaputt/i.test(prompt) ? 'Mock-Fehler des Bilddienstes' : null);

  api.get('/_test/img/last', async () => last);
  api.get<{ Params: { id: string } }>('/_test/img/file/:id', async (req, reply) => {
    const f = stored.get(req.params.id);
    if (!f) return reply.code(404).send({ error: 'not found' });
    return reply.type(f.type).send(f.data);
  });

  /* ---------------- OpenAI ---------------- */
  api.get('/_test/img/openai/v1/models', async () => ({ object: 'list', data: [{ id: 'gpt-image-1' }, { id: 'dall-e-3' }, { id: 'mock-chat' }] }));
  const openaiAnswer = async (req: FastifyRequest, reply: any, body: Record<string, any>, edit: boolean) => {
    const prompt = String(body.prompt ?? '');
    if (fail(prompt)) return reply.code(400).send({ error: { message: fail(prompt), type: 'invalid_request_error' } });
    if (/moderiert/i.test(prompt)) return reply.code(400).send({ error: { message: 'Your request was rejected by the safety system.', code: 'moderation_blocked' } });
    if (/langsam/i.test(prompt)) await wait(3000);
    const [w, h] = size(body.size === 'auto' ? undefined : body.size);
    const fmt = (body.output_format as 'png' | 'jpeg' | 'webp') ?? 'png';
    const count = Number(body.n ?? 1);
    const pics = await Promise.all(Array.from({ length: count }, () => (/kein-bild/i.test(prompt) ? SVG : picture(w, h, prompt, fmt))));
    if (String(body.stream) === 'true') {
      reply.hijack();
      const res = reply.raw;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const kind = edit ? 'image_edit' : 'image_generation';
      for (let i = 0; i < Number(body.partial_images ?? 0); i++) {
        res.write(`event: ${kind}.partial_image\ndata: ${JSON.stringify({ type: `${kind}.partial_image`, b64_json: (await picture(64, 64, `${prompt}${i}`)).toString('base64'), partial_image_index: i })}\n\n`);
        await wait(20);
      }
      res.write(`event: ${kind}.completed\ndata: ${JSON.stringify({ type: `${kind}.completed`, b64_json: pics[0].toString('base64'), usage: { total_tokens: 100 } })}\n\n`);
      res.end();
      return reply;
    }
    const url = body.response_format === 'url';
    return { created: Math.floor(Date.now() / 1000), data: pics.map((p) => (url ? { url: host(req, p), revised_prompt: `Überarbeitet: ${prompt}` } : { b64_json: p.toString('base64'), ...(/dall-e/.test(String(body.model)) ? { revised_prompt: `Überarbeitet: ${prompt}` } : {}) })) };
  };
  api.post('/_test/img/openai/v1/images/generations', async (req, reply) => {
    const body = req.body as Record<string, any>;
    last.openai = { path: 'generations', body, auth: req.headers.authorization ?? null };
    return openaiAnswer(req, reply, body, false);
  });
  api.post('/_test/img/openai/v1/images/edits', async (req, reply) => {
    const { fields, files } = await formOf(req);
    last.openai = { path: 'edits', body: fields, files: describe(files), auth: req.headers.authorization ?? null };
    return openaiAnswer(req, reply, fields, true);
  });

  /* ---------------- Ollama ---------------- */
  api.get('/_test/img/ollama/api/tags', async () => ({
    models: [
      { name: 'x/z-image-turbo:latest', model: 'x/z-image-turbo:latest', capabilities: ['image'] },
      { name: 'mock-llm:latest', model: 'mock-llm:latest', capabilities: ['completion', 'tools'] },
    ],
  }));
  api.post('/_test/img/ollama/api/generate', async (req, reply) => {
    const body = req.body as Record<string, any>;
    last.ollama = { body };
    const prompt = String(body.prompt ?? '');
    if (fail(prompt)) return reply.code(500).send({ error: fail(prompt) });
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    const total = Number(body.steps ?? 4);
    for (let i = 1; i <= Math.min(total, 8); i++) {
      res.write(JSON.stringify({ model: body.model, completed: i, total, done: false }) + '\n');
      await wait(/langsam/i.test(prompt) ? 600 : 10);
    }
    res.write(JSON.stringify({ model: body.model, image: (await picture(Number(body.width ?? 1024), Number(body.height ?? 1024), prompt)).toString('base64'), done: true, done_reason: 'stop' }) + '\n');
    res.end();
    return reply;
  });

  /* ---------------- Google ---------------- */
  api.get('/_test/img/google/v1beta/models', async () => ({
    models: [
      { name: 'models/gemini-3-pro-image', displayName: 'Nano Banana Pro', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-mock', displayName: 'Gemini Mock', supportedGenerationMethods: ['generateContent'] },
    ],
  }));
  api.post<{ Params: { '*': string } }>('/_test/img/google/v1beta/models/*', async (req, reply) => {
    const body = req.body as { contents?: { parts?: { text?: string; inlineData?: { mimeType: string; data: string } }[] }[]; generationConfig?: Record<string, any> };
    last.google = { path: req.params['*'], body: { ...body, contents: body.contents?.map((c) => ({ parts: c.parts?.map((p) => (p.inlineData ? { inlineData: { mimeType: p.inlineData.mimeType, bytes: p.inlineData.data.length } } : p)) })) }, key: req.headers['x-goog-api-key'] ?? null };
    const prompt = body.contents?.[0]?.parts?.find((p) => p.text)?.text ?? '';
    if (fail(prompt)) return reply.code(400).send({ error: { code: 400, message: fail(prompt), status: 'INVALID_ARGUMENT' } });
    if (/moderiert/i.test(prompt)) return { candidates: [{ finishReason: 'IMAGE_SAFETY', content: { parts: [] } }] };
    const [w, h] = aspectSize(body.generationConfig?.imageConfig?.aspectRatio);
    return {
      candidates: [
        {
          content: { role: 'model', parts: [{ text: 'Hier ist dein Bild.' }, { inlineData: { mimeType: 'image/png', data: (await picture(w, h, prompt)).toString('base64') } }] },
          finishReason: 'STOP',
        },
      ],
    };
  });

  /* ---------------- Black Forest Labs ---------------- */
  const bflJobs = new Map<string, { polls: number; prompt: string; w: number; h: number }>();
  api.get<{ Querystring: { id?: string } }>('/_test/img/bfl/v1/get_result', async (req, reply) => {
    const job = bflJobs.get(String(req.query.id));
    if (!job) return { id: req.query.id, status: 'Task not found' };
    job.polls++;
    if (job.polls < 2) return { id: req.query.id, status: 'Pending', progress: 0.5 };
    if (/moderiert/i.test(job.prompt)) return { id: req.query.id, status: 'Content Moderated' };
    return reply.send({ id: req.query.id, status: 'Ready', result: { sample: host(req, await picture(job.w, job.h, job.prompt, 'jpeg'), 'image/jpeg'), prompt: job.prompt } });
  });
  api.post<{ Params: { model: string } }>('/_test/img/bfl/v1/:model', async (req, reply) => {
    const body = req.body as Record<string, any>;
    last.bfl = { model: req.params.model, body: Object.fromEntries(Object.entries(body).map(([k, v]) => [k, /image|mask/.test(k) && typeof v === 'string' ? `<${v.length} Zeichen>` : v])), key: req.headers['x-key'] ?? null };
    const prompt = String(body.prompt ?? '');
    if (fail(prompt)) return reply.code(422).send({ detail: [{ msg: fail(prompt) }] });
    const id = `job-${++n}`;
    const [w, h] = body.width ? [Number(body.width), Number(body.height)] : aspectSize(body.aspect_ratio);
    bflJobs.set(id, { polls: 0, prompt, w, h });
    return { id, polling_url: `${origin(req)}/api/v1/_test/img/bfl/v1/get_result?id=${id}` };
  });

  /* ---------------- Stability AI ---------------- */
  api.post<{ Params: { '*': string } }>('/_test/img/stability/v2beta/stable-image/*', async (req, reply) => {
    const { fields, files } = await formOf(req);
    last.stability = { path: req.params['*'], body: fields, files: describe(files), accept: req.headers.accept ?? null, auth: req.headers.authorization ?? null };
    const prompt = String(fields.prompt ?? '');
    if (fail(prompt)) return reply.code(400).send({ errors: [fail(prompt)], name: 'bad_request' });
    if (/moderiert/i.test(prompt)) return { image: '', finish_reason: 'CONTENT_FILTERED', seed: 1 };
    const src = files.image?.[0];
    const [w, h] = src?.width ? [src.width, src.height ?? src.width] : aspectSize(fields.aspect_ratio);
    return { image: (await picture(w, h, prompt, (fields.output_format as 'png') ?? 'png')).toString('base64'), finish_reason: 'SUCCESS', seed: Number(fields.seed ?? 42) };
  });

  /* ---------------- fal.ai ---------------- */
  const falJobs = new Map<string, { polls: number; body: Record<string, any> }>();
  api.get<{ Params: { '*': string } }>('/_test/img/fal/*', async (req, reply) => {
    const m = /requests\/([^/]+)(\/status)?$/.exec(req.params['*']);
    const job = m ? falJobs.get(m[1]) : undefined;
    if (!job) return reply.code(404).send({ detail: 'not found' });
    if (m![2]) {
      job.polls++;
      return job.polls < 2 ? { status: 'IN_QUEUE', queue_position: 0 } : { status: 'COMPLETED', metrics: { inference_time: 0.1 } };
    }
    const prompt = String(job.body.prompt ?? '');
    const [w, h] = job.body.image_size ? [Number(job.body.image_size.width), Number(job.body.image_size.height)] : aspectSize(job.body.aspect_ratio);
    const count = Number(job.body.num_images ?? 1);
    const images = [];
    for (let i = 0; i < count; i++) images.push({ url: host(req, await picture(w, h, prompt)), content_type: 'image/png', width: w, height: h });
    return { images, seed: Number(job.body.seed ?? 7) };
  });
  api.put<{ Params: { '*': string } }>('/_test/img/fal/*', async () => ({ status: 'CANCELLATION_REQUESTED' }));
  api.post<{ Params: { '*': string } }>('/_test/img/fal/*', async (req, reply) => {
    const body = req.body as Record<string, any>;
    last.fal = { model: req.params['*'], body: Object.fromEntries(Object.entries(body).map(([k, v]) => [k, /image_url|mask_url/.test(k) ? '<data-uri>' : v])), auth: req.headers.authorization ?? null };
    if (fail(String(body.prompt ?? ''))) return reply.code(422).send({ detail: fail(String(body.prompt)) });
    const id = `fal-${++n}`;
    falJobs.set(id, { polls: 0, body });
    const app = req.params['*'].split('/').slice(0, 2).join('/');
    const base = `${origin(req)}/api/v1/_test/img/fal/${app}/requests/${id}`;
    return { request_id: id, status_url: `${base}/status`, response_url: base, cancel_url: `${base}/cancel`, queue_position: 0 };
  });

  /* ---------------- Replicate ---------------- */
  const predictions = new Map<string, { polls: number; input: Record<string, any> }>();
  const prediction = async (req: FastifyRequest, id: string) => {
    const p = predictions.get(id)!;
    const prompt = String(p.input.prompt ?? '');
    const done = p.polls >= (/langsam/i.test(prompt) ? 3 : 0);
    if (!done) return { id, status: p.polls ? 'processing' : 'starting', output: null, urls: { get: `${origin(req)}/api/v1/_test/img/replicate/v1/predictions/${id}`, cancel: `${origin(req)}/api/v1/_test/img/replicate/v1/predictions/${id}/cancel` } };
    if (fail(prompt)) return { id, status: 'failed', error: fail(prompt), output: null };
    const [w, h] = p.input.width ? [Number(p.input.width), Number(p.input.height)] : aspectSize(p.input.aspect_ratio);
    const count = Number(p.input.num_outputs ?? 1);
    const output = [];
    for (let i = 0; i < count; i++) output.push(host(req, await picture(w, h, prompt, p.input.output_format === 'jpg' ? 'jpeg' : 'webp'), p.input.output_format === 'jpg' ? 'image/jpeg' : 'image/webp'));
    return { id, status: 'succeeded', output, urls: { get: `${origin(req)}/api/v1/_test/img/replicate/v1/predictions/${id}` } };
  };
  api.get<{ Params: { owner: string; name: string } }>('/_test/img/replicate/v1/models/:owner/:name', async (req) => ({
    owner: req.params.owner,
    name: req.params.name,
    latest_version: {
      id: 'v1',
      openapi_schema: {
        components: {
          schemas: {
            Input: {
              type: 'object',
              properties: {
                prompt: { type: 'string' },
                aspect_ratio: { allOf: [{ enum: ['1:1', '16:9', '9:16', '3:2', '2:3'] }] },
                num_outputs: { type: 'integer', minimum: 1, maximum: 4 },
                seed: { type: 'integer' },
                output_format: { allOf: [{ enum: ['webp', 'jpg', 'png'] }] },
                input_image: { type: 'string', format: 'uri' },
              },
            },
          },
        },
      },
    },
  }));
  api.post<{ Params: { owner: string; name: string } }>('/_test/img/replicate/v1/models/:owner/:name/predictions', async (req) => {
    const body = req.body as { input: Record<string, any> };
    last.replicate = { model: `${req.params.owner}/${req.params.name}`, input: Object.fromEntries(Object.entries(body.input ?? {}).map(([k, v]) => [k, typeof v === 'string' && v.startsWith('data:') ? '<data-uri>' : v])), prefer: req.headers.prefer ?? null, auth: req.headers.authorization ?? null };
    const id = `pred-${++n}`;
    predictions.set(id, { polls: 0, input: body.input ?? {} });
    return prediction(req, id);
  });
  api.get<{ Params: { id: string } }>('/_test/img/replicate/v1/predictions/:id', async (req, reply) => {
    const p = predictions.get(req.params.id);
    if (!p) return reply.code(404).send({ detail: 'not found' });
    p.polls++;
    return prediction(req, req.params.id);
  });
  api.post<{ Params: { id: string } }>('/_test/img/replicate/v1/predictions/:id/cancel', async (req) => ({ id: req.params.id, status: 'canceled' }));

  /* ---------------- ComfyUI ---------------- */
  const prompts = new Map<string, { polls: number; graph: Record<string, any> }>();
  let interrupted = 0;
  api.get('/_test/img/comfy/object_info/CheckpointLoaderSimple', async () => ({ CheckpointLoaderSimple: { input: { required: { ckpt_name: [['sdxl_base.safetensors', 'flux1-dev.safetensors'], {}] } } } }));
  api.get('/_test/img/comfy/object_info/KSampler', async () => ({ KSampler: { input: { required: { sampler_name: [['euler', 'dpmpp_2m']], scheduler: [['normal', 'karras']] } } } }));
  api.post('/_test/img/comfy/upload/image', async (req) => {
    const { fields, files } = await formOf(req);
    const f = files.image?.[0];
    ((last.comfyUploads ??= []) as unknown[]).push({ fields, file: f && { name: f.name, width: f.width, height: f.height, alpha: f.alpha } });
    return { name: f?.name ?? 'bild.png', subfolder: '', type: 'input' };
  });
  api.post('/_test/img/comfy/prompt', async (req, reply) => {
    const body = req.body as { prompt: Record<string, any>; client_id?: string };
    last.comfy = { graph: body.prompt, clientId: body.client_id };
    const text = JSON.stringify(body.prompt);
    if (/kaputt/i.test(text)) return reply.code(400).send({ error: { type: 'prompt_outputs_failed_validation', message: 'Mock-Fehler des Bilddienstes', details: '' }, node_errors: {} });
    const id = `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
    prompts.set(id, { polls: 0, graph: body.prompt });
    return { prompt_id: id, number: n, node_errors: {} };
  });
  api.get<{ Params: { id: string } }>('/_test/img/comfy/history/:id', async (req) => {
    const p = prompts.get(req.params.id);
    if (!p) return {};
    p.polls++;
    const slow = /langsam/i.test(JSON.stringify(p.graph));
    if (p.polls < (slow ? 100 : 2)) return {};
    const nodes = Object.values(p.graph);
    const batch = Number(nodes.find((x: any) => x.class_type === 'EmptyLatentImage')?.inputs?.batch_size ?? nodes.find((x: any) => x.class_type === 'RepeatLatentBatch')?.inputs?.amount ?? 1);
    const images = Array.from({ length: batch }, (_, i) => ({ filename: `vault_${String(i + 1).padStart(5, '0')}_.png`, subfolder: '', type: 'output' }));
    return { [req.params.id]: { prompt: [], outputs: { '9': { images } }, status: { status_str: 'success', completed: true, messages: [] } } };
  });
  api.get<{ Querystring: { filename?: string } }>('/_test/img/comfy/view', async (req, reply) => reply.type('image/png').send(await picture(512, 512, String(req.query.filename))));
  api.post('/_test/img/comfy/interrupt', async () => {
    interrupted++;
    return {};
  });
  api.get('/_test/img/comfy/interrupted', async () => ({ interrupted }));

  /* ---------------- AUTOMATIC1111 WebUI ---------------- */
  let progress = 0;
  api.get('/_test/img/sd/sdapi/v1/sd-models', async () => [{ title: 'sdxl_base.safetensors [31e35c80fc]', model_name: 'sdxl_base', hash: '31e35c80fc', filename: '/models/sdxl_base.safetensors' }]);
  api.get('/_test/img/sd/sdapi/v1/samplers', async () => [{ name: 'Euler a', aliases: ['k_euler_a'], options: {} }, { name: 'DPM++ 2M', aliases: [], options: {} }]);
  api.get('/_test/img/sd/sdapi/v1/schedulers', async () => [{ name: 'automatic', label: 'Automatic' }, { name: 'karras', label: 'Karras' }]);
  api.get('/_test/img/sd/sdapi/v1/progress', async () => ({ progress, eta_relative: 1, state: {}, current_image: progress > 0 ? (await picture(64, 64, 'vorschau')).toString('base64') : null }));
  api.post('/_test/img/sd/sdapi/v1/interrupt', async () => ({}));
  const sdRun = async (req: FastifyRequest, reply: any, path: string) => {
    const body = req.body as Record<string, any>;
    last.sd = { path, body: Object.fromEntries(Object.entries(body).map(([k, v]) => [k, k === 'init_images' ? (v as string[]).map((x) => `<${x.length} Zeichen>`) : k === 'mask' ? `<${String(v).length} Zeichen>` : v])) };
    const prompt = String(body.prompt ?? '');
    if (fail(prompt)) return reply.code(500).send({ error: 'RuntimeError', detail: fail(prompt) });
    const steps = /langsam/i.test(prompt) ? 20 : 3;
    for (let i = 1; i <= steps; i++) {
      progress = i / steps;
      await wait(60);
    }
    progress = 0;
    const count = Number(body.batch_size ?? 1);
    const images = await Promise.all(Array.from({ length: count }, () => picture(Number(body.width ?? 512), Number(body.height ?? 512), prompt)));
    const seed = Number(body.seed ?? 1);
    return { images: images.map((b) => b.toString('base64')), parameters: {}, info: JSON.stringify({ seed, all_seeds: images.map((_, i) => seed + i) }) };
  };
  api.post('/_test/img/sd/sdapi/v1/txt2img', async (req, reply) => sdRun(req, reply, 'txt2img'));
  api.post('/_test/img/sd/sdapi/v1/img2img', async (req, reply) => sdRun(req, reply, 'img2img'));
}
