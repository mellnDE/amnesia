import { headersFor, json, ProviderError, request, trim, type ConnectionConfig, type ProviderModel } from '../providers.js';
import { sleep, type ImageAdapter, type ImageEvent } from './types.js';
import { dims, fromBase64, maskBw, randomSeed, toPng, widthHeight, withMaskAlpha } from './util.js';

/**
 * Stable Diffusion servers in the home lab: ComfyUI (a graph per request: built in for checkpoints, or the admin's
 * workflows with placeholders) and the AUTOMATIC1111 / Forge / SD.Next WebUI (`/sdapi/v1`). Both are reached on the
 * address the admin set (local network allowed, as for every admin connection).
 */

/* ---------------- ComfyUI ---------------- */

/** Names of a combo input in /object_info (old form `[[…]]`, newer `["COMBO", { options: […] }]`). */
function comboNames(spec: unknown): string[] {
  if (!Array.isArray(spec)) return [];
  if (Array.isArray(spec[0])) return spec[0].filter((x): x is string => typeof x === 'string');
  const opts = (spec[1] as { options?: unknown })?.options;
  return Array.isArray(opts) ? opts.filter((x): x is string => typeof x === 'string') : [];
}

/** The placeholders a workflow uses ({{prompt}}, {{seed}} …). */
export function workflowPlaceholders(workflow: unknown): string[] {
  const found = new Set<string>();
  JSON.stringify(workflow).replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (_, k: string) => (found.add(k.toLowerCase()), ''));
  return [...found];
}

/** Fills the placeholders: a string that is only a placeholder takes the value's type (numbers stay numbers). */
export function fillWorkflow(node: unknown, values: Record<string, unknown>): unknown {
  if (typeof node === 'string') {
    const whole = /^\{\{\s*([a-z_]+)\s*\}\}$/i.exec(node);
    if (whole) return values[whole[1].toLowerCase()] ?? node;
    return node.replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (m, k: string) => (values[k.toLowerCase()] === undefined ? m : String(values[k.toLowerCase()])));
  }
  if (Array.isArray(node)) return node.map((x) => fillWorkflow(x, values));
  if (node && typeof node === 'object') return Object.fromEntries(Object.entries(node).map(([k, v]) => [k, fillWorkflow(v, values)]));
  return node;
}

/** The built-in graph for a checkpoint: text to picture, picture to picture, or inpainting (mask from the picture's transparency). */
export function comfyGraph(ckpt: string, v: Record<string, any>, mode: 'txt2img' | 'img2img' | 'inpaint'): Record<string, unknown> {
  const g: Record<string, any> = {
    '4': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: ckpt } },
    '6': { class_type: 'CLIPTextEncode', inputs: { text: v.prompt, clip: ['4', 1] } },
    '7': { class_type: 'CLIPTextEncode', inputs: { text: v.negative ?? '', clip: ['4', 1] } },
    '3': {
      class_type: 'KSampler',
      inputs: { seed: v.seed, steps: v.steps, cfg: v.cfg, sampler_name: v.sampler, scheduler: v.scheduler, denoise: v.denoise, model: ['4', 0], positive: ['6', 0], negative: ['7', 0], latent_image: ['5', 0] },
    },
    '8': { class_type: 'VAEDecode', inputs: { samples: ['3', 0], vae: ['4', 2] } },
    '9': { class_type: 'SaveImage', inputs: { filename_prefix: 'vault', images: ['8', 0] } },
  };
  if (mode === 'txt2img') g['5'] = { class_type: 'EmptyLatentImage', inputs: { width: v.width, height: v.height, batch_size: v.batch } };
  else {
    g['10'] = { class_type: 'LoadImage', inputs: { image: v.image } };
    g['11'] =
      mode === 'inpaint'
        ? { class_type: 'VAEEncodeForInpaint', inputs: { pixels: ['10', 0], vae: ['4', 2], mask: ['10', 1], grow_mask_by: 6 } }
        : { class_type: 'VAEEncode', inputs: { pixels: ['10', 0], vae: ['4', 2] } };
    g['5'] = v.batch > 1 ? { class_type: 'RepeatLatentBatch', inputs: { samples: ['11', 0], amount: v.batch } } : undefined;
    if (!g['5']) {
      delete g['5'];
      g['3'].inputs.latent_image = ['11', 0];
    }
  }
  return g;
}

async function comfyUpload(c: ConnectionConfig, base: string, data: Buffer, name: string, signal: AbortSignal): Promise<string> {
  const form = new FormData();
  form.append('image', new Blob([new Uint8Array(data)], { type: 'image/png' }), name);
  form.append('type', 'input');
  form.append('overwrite', 'true');
  const res = await request(`${base}/upload/image`, { method: 'POST', headers: headersFor(c), body: form, signal });
  const j = (await res.json()) as { name?: string; subfolder?: string };
  if (!j.name) throw new ProviderError('ComfyUI hat das Bild nicht angenommen');
  return j.subfolder ? `${j.subfolder}/${j.name}` : j.name;
}

/** Progress of a prompt over ComfyUI's websocket (best effort: without it the job is only polled). */
function comfyProgress(base: string, clientId: string, onProgress: (p: number) => void): () => void {
  const WS = (globalThis as { WebSocket?: new (url: string) => { onmessage: ((e: { data: unknown }) => void) | null; close(): void; onerror: unknown } }).WebSocket;
  if (!WS) return () => {};
  try {
    const ws = new WS(`${base.replace(/^http/, 'ws')}/ws?clientId=${encodeURIComponent(clientId)}`);
    ws.onerror = () => undefined;
    ws.onmessage = (e) => {
      if (typeof e.data !== 'string') return;
      try {
        const m = JSON.parse(e.data);
        if (m.type === 'progress' && m.data?.max) onProgress(m.data.value / m.data.max);
      } catch {
        // not ours
      }
    };
    return () => ws.close();
  } catch {
    return () => {};
  }
}

export const comfyImages: ImageAdapter = {
  async models(c, signal) {
    const base = trim(c.baseUrl);
    const res = await request(`${base}/object_info/CheckpointLoaderSimple`, { headers: headersFor(c), signal });
    const info = (await res.json()) as any;
    const ckpts = comboNames(info?.CheckpointLoaderSimple?.input?.required?.ckpt_name);
    let samplers: string[] = [];
    let schedulers: string[] = [];
    try {
      const k = (await (await request(`${base}/object_info/KSampler`, { headers: headersFor(c), signal })).json()) as any;
      samplers = comboNames(k?.KSampler?.input?.required?.sampler_name);
      schedulers = comboNames(k?.KSampler?.input?.required?.scheduler);
    } catch {
      // the defaults then
    }
    return ckpts.map((name) => ({ id: `ckpt:${name}`, name: name.replace(/\.(safetensors|ckpt|pt)$/i, ''), vision: false, thinking: false, image: true, caps: { ...(samplers.length ? { samplers } : {}), ...(schedulers.length ? { schedulers } : {}) } }));
  },
  async *generate(c, req, signal, ctx) {
    const base = trim(c.baseUrl);
    const p = req.params;
    const seed = p.seed ?? randomSeed();
    const [width, height] = widthHeight(p);
    const masked = !!(req.mask && req.inputs.length);
    let image: string | undefined;
    let mask: string | undefined;
    if (req.inputs.length) {
      yield { type: 'progress', phase: 'queue' };
      const src = masked ? await withMaskAlpha(req.inputs[0].data, req.mask!) : await toPng(req.inputs[0].data);
      image = await comfyUpload(c, base, src, `vault-${Date.now()}.png`, signal);
      if (masked) {
        const { width: w, height: h } = await dims(req.inputs[0].data);
        mask = await comfyUpload(c, base, await maskBw(req.mask!, w, h), `vault-maske-${Date.now()}.png`, signal);
      }
    }
    const values: Record<string, unknown> = {
      prompt: req.prompt,
      negative: p.negative ?? '',
      width,
      height,
      seed,
      steps: p.steps ?? 25,
      cfg: p.guidance ?? 7,
      sampler: p.sampler ?? 'euler',
      scheduler: p.scheduler ?? 'normal',
      denoise: masked ? 1 : req.inputs.length ? (p.strength ?? 0.6) : 1,
      strength: p.strength ?? 0.6,
      batch: p.n ?? 1,
      image,
      mask,
    };
    let graph: Record<string, unknown>;
    if (req.model.startsWith('wf:')) {
      const wf = ctx.workflow?.(req.model.slice(3));
      if (!wf) throw new ProviderError('Workflow nicht gefunden');
      graph = fillWorkflow(wf.workflow, { ...req.extra, ...values }) as Record<string, unknown>;
    } else {
      graph = comfyGraph(req.model.replace(/^ckpt:/, ''), values, masked ? 'inpaint' : req.inputs.length ? 'img2img' : 'txt2img');
      // The admin's extra fields (e.g. {"3": {"inputs": {"denoise": 0.8}}}) are merged into the nodes.
      for (const [node, patch] of Object.entries(req.extra)) {
        const n = graph[node] as { inputs?: Record<string, unknown> } | undefined;
        const inputs = (patch as { inputs?: Record<string, unknown> })?.inputs;
        if (n?.inputs && inputs && typeof inputs === 'object') Object.assign(n.inputs, inputs);
      }
    }
    const clientId = `vault-${Math.random().toString(36).slice(2)}`;
    let progress: number | undefined;
    const close = comfyProgress(base, clientId, (v) => (progress = v));
    const off = () => void fetch(`${base}/interrupt`, { method: 'POST', headers: headersFor(c) }).catch(() => undefined);
    signal.addEventListener('abort', off, { once: true });
    try {
      const res = await request(`${base}/prompt`, { method: 'POST', headers: json(headersFor(c)), body: JSON.stringify({ prompt: graph, client_id: clientId }), signal });
      const job = (await res.json()) as { prompt_id?: string; node_errors?: Record<string, unknown>; error?: { message?: string } };
      if (!job.prompt_id) throw new ProviderError(`ComfyUI: ${job.error?.message ?? 'Der Workflow wurde nicht angenommen'}`);
      let outputs: Record<string, { images?: { filename: string; subfolder?: string; type?: string }[] }> | null = null;
      for (;;) {
        await sleep(ctx.pollMs, signal);
        const hist = (await (await request(`${base}/history/${encodeURIComponent(job.prompt_id)}`, { headers: headersFor(c), signal })).json()) as Record<string, any>;
        const h = hist[job.prompt_id];
        if (h?.status?.status_str === 'error') {
          const msg = (h.status.messages ?? []).find((m: any) => m?.[0] === 'execution_error')?.[1]?.exception_message;
          throw new ProviderError(`ComfyUI: ${msg ?? 'Fehler beim Ausführen'}`);
        }
        if (h?.outputs && (h.status?.completed ?? true)) {
          outputs = h.outputs;
          break;
        }
        yield { type: 'progress', phase: h ? 'generate' : 'queue', ...(progress !== undefined ? { progress } : {}) };
      }
      const files = Object.values(outputs ?? {}).flatMap((o) => o.images ?? []);
      // Saved pictures; previews only when a workflow saves nothing.
      const chosen = files.some((f) => f.type === 'output') ? files.filter((f) => f.type === 'output') : files;
      if (!chosen.length) throw new ProviderError('ComfyUI hat kein Bild geliefert (fehlt im Workflow ein SaveImage-Knoten?)');
      yield { type: 'progress', phase: 'download' };
      for (const [i, f] of chosen.entries()) {
        const q = new URLSearchParams({ filename: f.filename, subfolder: f.subfolder ?? '', type: f.type ?? 'output' });
        const data = Buffer.from(await (await request(`${base}/view?${q}`, { headers: headersFor(c), signal })).arrayBuffer());
        yield { type: 'image', data, seed: seed + i };
      }
    } finally {
      close();
      signal.removeEventListener('abort', off);
    }
  },
};

/* ---------------- AUTOMATIC1111 / Forge / SD.Next ---------------- */

async function names(c: ConnectionConfig, url: string, signal: AbortSignal): Promise<string[]> {
  try {
    const list = (await (await request(url, { headers: headersFor(c), signal })).json()) as { name?: string }[];
    return Array.isArray(list) ? list.map((x) => x?.name).filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export const sdwebuiImages: ImageAdapter = {
  async models(c, signal): Promise<ProviderModel[]> {
    const base = trim(c.baseUrl);
    const res = await request(`${base}/sdapi/v1/sd-models`, { headers: headersFor(c), signal });
    const list = (await res.json()) as { title?: string; model_name?: string }[];
    const samplers = await names(c, `${base}/sdapi/v1/samplers`, signal);
    const schedulers = await names(c, `${base}/sdapi/v1/schedulers`, signal);
    return (Array.isArray(list) ? list : [])
      .filter((m) => m.title)
      .map((m) => ({ id: m.title!, name: m.model_name ?? m.title!, vision: false, thinking: false, image: true, caps: { ...(samplers.length ? { samplers } : {}), ...(schedulers.length ? { schedulers } : {}) } }));
  },
  async *generate(c, req, signal, ctx) {
    const base = trim(c.baseUrl);
    const p = req.params;
    const seed = p.seed ?? randomSeed();
    const [width, height] = widthHeight(p, [512, 512]);
    const n = p.n ?? 1;
    const body: Record<string, unknown> = {
      ...req.extra,
      prompt: req.prompt,
      negative_prompt: p.negative ?? '',
      width,
      height,
      seed,
      batch_size: n,
      n_iter: 1,
      steps: p.steps ?? 25,
      cfg_scale: p.guidance ?? 7,
      send_images: true,
      save_images: false,
      override_settings: { ...((req.extra.override_settings as object) ?? {}), sd_model_checkpoint: req.model },
      override_settings_restore_afterwards: true,
    };
    if (p.sampler) body.sampler_name = p.sampler;
    if (p.scheduler) body.scheduler = p.scheduler;
    let path = 'txt2img';
    if (req.inputs.length) {
      path = 'img2img';
      const src = await toPng(req.inputs[0].data);
      const { width: w, height: h } = await dims(src);
      Object.assign(body, { init_images: [src.toString('base64')], width: w, height: h, denoising_strength: p.strength ?? (req.mask ? 0.75 : 0.6) });
      if (req.mask) Object.assign(body, { mask: (await maskBw(req.mask, w, h)).toString('base64'), mask_blur: 4, inpainting_fill: 1, inpaint_full_res: false, inpainting_mask_invert: 0 });
    }
    yield { type: 'progress', phase: 'generate', progress: 0 };
    const stop = () => void fetch(`${base}/sdapi/v1/interrupt`, { method: 'POST', headers: headersFor(c) }).catch(() => undefined);
    signal.addEventListener('abort', stop, { once: true });
    try {
      const job = request(`${base}/sdapi/v1/${path}`, { method: 'POST', headers: json(headersFor(c)), body: JSON.stringify(body), signal }).then((r) => r.json() as Promise<{ images?: string[]; info?: string }>);
      let done: { images?: string[]; info?: string } | null = null;
      let failed: unknown = null;
      job.then((r) => (done = r)).catch((e) => (failed = e ?? new Error('Fehler')));
      // While it runs: progress and the live preview of the WebUI.
      while (!done && !failed) {
        await Promise.race([sleep(ctx.pollMs, signal), job.catch(() => undefined)]);
        if (done || failed) break;
        try {
          const pr = (await (await request(`${base}/sdapi/v1/progress?skip_current_image=false`, { headers: headersFor(c), signal })).json()) as { progress?: number; current_image?: string | null };
          if (typeof pr.progress === 'number') yield { type: 'progress', phase: 'generate', progress: pr.progress } as ImageEvent;
          if (pr.current_image) yield { type: 'preview', data: fromBase64(pr.current_image) } as ImageEvent;
        } catch (e) {
          if (signal.aborted) throw e;
        }
      }
      if (failed) throw failed;
      const result = done as unknown as { images?: string[]; info?: string };
      let seeds: number[] = [];
      try {
        const info = JSON.parse(result.info ?? '{}');
        seeds = Array.isArray(info.all_seeds) ? info.all_seeds : typeof info.seed === 'number' ? [info.seed] : [];
      } catch {
        // no info
      }
      // With several pictures the WebUI may put a grid first.
      const images = (result.images ?? []).slice(-n);
      if (!images.length) throw new ProviderError('Die WebUI hat kein Bild geliefert');
      for (const [i, b64] of images.entries()) yield { type: 'image', data: fromBase64(b64), seed: seeds[i] ?? seed + i };
    } finally {
      signal.removeEventListener('abort', stop);
    }
  },
};

