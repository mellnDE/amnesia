import { headersFor, json, openaiBase, ProviderError, request, sseJson, trim, type ConnectionConfig } from '../providers.js';
import type { AdapterContext, ImageAdapter, ImageEvent, ImageRequest } from './types.js';
import { dataUri, dims, fromBase64, maskAlpha, toPng } from './util.js';

/**
 * OpenAI Images API and compatible services (xAI, Together, LocalAI, Gemini's OpenAI endpoint …):
 * `POST /images/generations` (JSON) and `POST /images/edits` (multipart: `image` / `image[]`, `mask` whose transparent
 * part is repainted). GPT image models always answer in base64 and can stream partial pictures; older and other
 * models are asked for `response_format: b64_json` and may still send a URL.
 */

const gptImage = (model: string) => /gpt-image|chatgpt-image/i.test(model);

function commonFields(req: ImageRequest, edit: boolean): Record<string, unknown> {
  const p = req.params;
  const gpt = gptImage(req.model);
  const body: Record<string, unknown> = { ...req.extra, model: req.model, prompt: req.prompt };
  if (p.n && p.n > 1) body.n = p.n;
  if (p.size) body.size = p.size;
  if (p.quality) body.quality = p.quality;
  if (gpt) {
    if (p.background) body.background = p.background;
    if (p.format) body.output_format = p.format;
    if (p.moderation && !edit) body.moderation = p.moderation;
  } else {
    body.response_format = 'b64_json';
    if (p.style) body.style = p.style;
  }
  return body;
}

async function* readResult(res: Response, signal: AbortSignal, ctx: AdapterContext): AsyncGenerator<ImageEvent> {
  const body = (await res.json()) as { data?: { b64_json?: string; url?: string; revised_prompt?: string }[] };
  if (!body.data?.length) throw new ProviderError('Der Dienst hat kein Bild geliefert');
  for (const d of body.data) {
    if (d.b64_json) yield { type: 'image', data: fromBase64(d.b64_json), ...(d.revised_prompt ? { revisedPrompt: d.revised_prompt } : {}) };
    else if (d.url) {
      yield { type: 'progress', phase: 'download' };
      yield { type: 'image', data: await ctx.fetchResult(d.url, signal), ...(d.revised_prompt ? { revisedPrompt: d.revised_prompt } : {}) };
    }
  }
}

/** Streamed answer (GPT image models): partial pictures, then the finished one (`*.completed`). */
async function* readStream(res: Response): AsyncGenerator<ImageEvent> {
  let got = false;
  for await (const [event, j] of sseJson(res, '[DONE]')) {
    const type = String(j.type ?? event);
    if (j.error) throw new ProviderError(j.error.message ?? 'Fehler des Dienstes', undefined, j.error.code);
    if (type.endsWith('.partial_image') && j.b64_json) yield { type: 'preview', data: fromBase64(j.b64_json) };
    else if (type.endsWith('.completed') && j.b64_json) {
      got = true;
      yield { type: 'image', data: fromBase64(j.b64_json) };
    }
  }
  if (!got) throw new ProviderError('Der Dienst hat kein Bild geliefert');
}

export const openaiImages: ImageAdapter = {
  async *generate(c, req, signal, ctx) {
    const base = openaiBase(c.baseUrl);
    const gpt = gptImage(req.model);
    // Partial pictures only for one picture at a time (the stream carries one).
    const stream = gpt && (req.params.n ?? 1) === 1 && req.extra.stream !== false;
    yield { type: 'progress', phase: 'generate' };
    if (!req.inputs.length) {
      const body = commonFields(req, false);
      if (stream) Object.assign(body, { stream: true, partial_images: 2 });
      const res = await request(`${base}/images/generations`, { method: 'POST', headers: json(headersFor(c)), body: JSON.stringify(body), signal });
      yield* stream ? readStream(res) : readResult(res, signal, ctx);
      return;
    }
    const form = new FormData();
    for (const [k, v] of Object.entries(commonFields(req, true))) form.append(k, typeof v === 'string' ? v : JSON.stringify(v));
    if (stream) {
      form.append('stream', 'true');
      form.append('partial_images', '2');
    }
    // dall-e-2 took one square PNG; GPT image models take several pictures as `image[]`.
    const field = req.inputs.length > 1 ? 'image[]' : 'image';
    for (const [i, img] of req.inputs.entries()) {
      const png = gpt ? img.data : await toPng(img.data);
      form.append(field, new Blob([new Uint8Array(png)], { type: gpt ? img.mime : 'image/png' }), `bild-${i + 1}.${gpt ? img.mime.split('/')[1].replace('jpeg', 'jpg') : 'png'}`);
    }
    if (req.mask) {
      const { width, height } = await dims(req.inputs[0].data);
      form.append('mask', new Blob([new Uint8Array(await maskAlpha(req.mask, width, height))], { type: 'image/png' }), 'maske.png');
    }
    const res = await request(`${base}/images/edits`, { method: 'POST', headers: headersFor(c), body: form, signal });
    yield* stream ? readStream(res) : readResult(res, signal, ctx);
  },
};

/**
 * ChatGPT plan: the Responses API with the tool `image_generation` (forced by `tool_choice`). The chat model that
 * calls it is the admin's choice in the model's extra field `chatModel`. Partial pictures come as
 * `response.image_generation_call.partial_image`, the result as an output item `image_generation_call`.
 */
export const chatgptImages: ImageAdapter = {
  async *generate(c, req, signal) {
    const p = req.params;
    const chatModel = typeof req.extra.chatModel === 'string' && req.extra.chatModel ? req.extra.chatModel : 'gpt-5';
    const tool: Record<string, unknown> = { type: 'image_generation', partial_images: 2 };
    if (p.size) tool.size = p.size;
    if (p.quality) tool.quality = p.quality;
    if (p.background) tool.background = p.background;
    if (p.format) tool.output_format = p.format;
    if (p.moderation) tool.moderation = p.moderation;
    if (typeof req.extra.imageModel === 'string' && req.extra.imageModel) tool.model = req.extra.imageModel;
    if (req.mask && req.inputs.length) {
      const { width, height } = await dims(req.inputs[0].data);
      tool.input_image_mask = { image_url: dataUri('image/png', await maskAlpha(req.mask, width, height)) };
    }
    const content = [{ type: 'input_text', text: req.prompt }, ...req.inputs.map((i) => ({ type: 'input_image', image_url: dataUri(i.mime, i.data) }))];
    for (let n = 0; n < (p.n ?? 1); n++) {
      yield { type: 'progress', phase: 'generate', progress: n / (p.n ?? 1) };
      const body = {
        model: chatModel,
        instructions: 'Erzeuge genau das beschriebene Bild mit dem Werkzeug image_generation. Antworte ohne weiteren Text.',
        input: [{ role: 'user', content }],
        tools: [tool],
        tool_choice: { type: 'image_generation' },
        store: false,
        stream: true,
      };
      const res = await request(`${trim(c.baseUrl)}/responses`, { method: 'POST', headers: json(headersFor(c)), body: JSON.stringify(body), signal });
      let got = false;
      for await (const [event, j] of sseJson(res)) {
        const type = j.type ?? event;
        if (type === 'response.image_generation_call.partial_image' && j.partial_image_b64) yield { type: 'preview', data: fromBase64(j.partial_image_b64) };
        else if (type === 'response.output_item.done' && j.item?.type === 'image_generation_call' && j.item.result) {
          got = true;
          yield { type: 'image', data: fromBase64(j.item.result), ...(j.item.revised_prompt ? { revisedPrompt: String(j.item.revised_prompt) } : {}) };
        } else if (type === 'response.failed' || type === 'error') {
          const err = j.response?.error ?? j.error ?? j;
          throw new ProviderError(err?.message ?? err?.code ?? 'Fehler des Dienstes', undefined, typeof err?.code === 'string' ? err.code : undefined);
        } else if (type === 'response.completed') break;
      }
      if (!got) throw new ProviderError('Das ChatGPT-Abo hat kein Bild geliefert (das Werkzeug image_generation steht dort womöglich nicht zur Verfügung).');
    }
  },
};
