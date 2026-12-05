import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { capsFromSchema, createSseParser, fitImageParams, imageCatalog, isImageModelId, type AiImageEvent, type AiStreamEvent } from '@vault/shared';
import { maskAlpha, maskBw, withMaskAlpha } from '../src/services/ai/images/util.js';
import { comfyGraph, fillWorkflow, workflowPlaceholders } from '../src/services/ai/images/local.js';
import { outputUrls } from '../src/services/ai/images/hosted.js';
import { imageFileName } from '../src/services/ai/images/service.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/** 2.17.0: image generation – image models of ten kinds of services, the image tools of chat models, editor, gallery, vault. */

describe('fitting parameters and capabilities', () => {
  it('fits sizes, ratios and fields to what a model can', () => {
    const gpt = imageCatalog('openai', 'gpt-image-1');
    expect(fitImageParams(gpt, { size: '1536x1024', n: 20, quality: 'high', negative: 'x', steps: 30, background: 'transparent', format: 'jpeg' }, 4)).toEqual({ size: '1536x1024', n: 4, quality: 'high', background: 'transparent', format: 'png' });
    // A ratio picks the closest listed size; a size the list does not know as well.
    expect(fitImageParams(gpt, { aspect: '16:9' }).size).toBe('1536x1024');
    expect(fitImageParams(gpt, { size: '700x1000' }).size).toBe('1024x1536');
    // gpt-image-2 takes any size divisible by 16 within its limits.
    expect(fitImageParams(imageCatalog('openai', 'gpt-image-2'), { size: '1537x865' }).size).toBe('1536x864');
    const gemini = imageCatalog('google', 'gemini-3-pro-image');
    expect(fitImageParams(gemini, { size: '1920x1080', resolution: '2K' })).toEqual({ n: 1, aspect: '16:9', resolution: '2K' });
    const sd = imageCatalog('sdwebui', 'sdxl');
    expect(fitImageParams(sd, { aspect: '1:1', steps: 500, guidance: 7.5, negative: ' unscharf ', seed: 5 })).toEqual({ n: 1, size: '1024x1024', steps: 150, guidance: 7.5, negative: 'unscharf', seed: 5 });
    expect(fitImageParams(sd, { size: '13x5000' }).size).toBe('64x2048');
  });

  it('knows image models by name and reads hosted models from their schema', () => {
    expect(isImageModelId('openai', 'gpt-image-1')).toBe(true);
    expect(isImageModelId('openai', 'gpt-4o')).toBe(false);
    expect(isImageModelId('google', 'gemini-2.5-flash-image')).toBe(true);
    expect(isImageModelId('google', 'gemini-2.5-pro')).toBe(false);
    expect(isImageModelId('bfl', 'whatever')).toBe(true);
    const caps = capsFromSchema({ prompt: {}, aspect_ratio: { allOf: [{ enum: ['1:1', '16:9', 'match_input_image'] }] }, num_outputs: { maximum: 4 }, seed: {}, output_format: { enum: ['webp', 'jpg'] }, input_image: {}, negative_prompt: {} });
    expect(caps).toMatchObject({ size: 'aspect', aspects: ['1:1', '16:9'], maxN: 4, seed: true, negative: true, formats: ['webp', 'jpeg'], edit: true, maxInputs: 1, mask: false });
  });

  it('turns a mask (white = repaint) into what each provider wants', async () => {
    // Left half white: repaint there.
    const mask = await sharp({ create: { width: 40, height: 20, channels: 3, background: '#000' } })
      .composite([{ input: await sharp({ create: { width: 20, height: 20, channels: 3, background: '#fff' } }).png().toBuffer(), left: 0, top: 0 }])
      .png()
      .toBuffer();
    const alpha = await sharp(await maskAlpha(mask, 80, 40)).raw().toBuffer({ resolveWithObject: true });
    expect(alpha.info).toMatchObject({ width: 80, height: 40, channels: 4 });
    const a = (x: number, y: number) => alpha.data[(y * 80 + x) * 4 + 3];
    expect([a(5, 5), a(75, 5)]).toEqual([0, 255]);
    const bw = await sharp(await maskBw(mask, 80, 40)).greyscale().raw().toBuffer({ resolveWithObject: true });
    expect([bw.data[5 * 80 + 5], bw.data[5 * 80 + 75]]).toEqual([255, 0]);
    const img = await sharp({ create: { width: 80, height: 40, channels: 3, background: '#f00' } }).png().toBuffer();
    expect((await sharp(await withMaskAlpha(img, mask)).metadata()).hasAlpha).toBe(true);
  });

  it('fills ComfyUI workflows by type and builds the graphs for checkpoints', () => {
    const wf = { '3': { class_type: 'KSampler', inputs: { seed: '{{seed}}', steps: '{{ steps }}', text: 'Ein {{prompt}}!' } } };
    expect(workflowPlaceholders(wf).sort()).toEqual(['prompt', 'seed', 'steps']);
    expect(fillWorkflow(wf, { seed: 7, steps: 20, prompt: 'Fuchs' })).toEqual({ '3': { class_type: 'KSampler', inputs: { seed: 7, steps: 20, text: 'Ein Fuchs!' } } });
    const g = comfyGraph('sdxl.safetensors', { prompt: 'p', seed: 1, steps: 2, cfg: 3, sampler: 'euler', scheduler: 'normal', denoise: 1, width: 64, height: 64, batch: 2 }, 'txt2img') as any;
    expect(g['5']).toEqual({ class_type: 'EmptyLatentImage', inputs: { width: 64, height: 64, batch_size: 2 } });
    const inpaint = comfyGraph('sdxl.safetensors', { prompt: 'p', image: 'a.png', batch: 1 }, 'inpaint') as any;
    expect(inpaint['11']).toMatchObject({ class_type: 'VAEEncodeForInpaint', inputs: { mask: ['10', 1] } });
    expect(inpaint['3'].inputs.latent_image).toEqual(['11', 0]);
  });

  it('finds the pictures in any shape of output and names files after the prompt', () => {
    expect(outputUrls('https://x/a.png')).toEqual(['https://x/a.png']);
    expect(outputUrls(['https://x/a.png', 'https://x/b.png'])).toHaveLength(2);
    expect(outputUrls({ images: [{ url: 'https://x/a.png' }] })).toEqual(['https://x/a.png']);
    expect(outputUrls({ image: { url: 'https://x/c.png' } })).toEqual(['https://x/c.png']);
    expect(outputUrls('kein bild')).toEqual([]);
    expect(imageFileName('Ein roter Fuchs im Schnee, Ölgemälde – groß!', 0, 'image/jpeg')).toBe('ein-roter-fuchs-im-schnee-olgemalde-1.jpg');
  });
});

let server: TestServer;
let admin: Client;
let alice: Client;
let bob: Client;
const conns: Record<string, string> = {};
const models: Record<string, string> = {};
let chatModel = '';
let vault = '';

const base = (p: string) => `${server.url}/api/v1/_test/img/${p}`;
const last = async (service: string) => (await admin.get('/_test/img/last')).body[service];

async function connection(name: string, type: string, baseUrl: string, apiKey = 'geheim-1234') {
  conns[name] = (await admin.post('/admin/ai/connections', { name, type, baseUrl, apiKey })).body.connection.id;
  return conns[name];
}
async function enable(conn: string, modelId: string, key = modelId) {
  const list = (await admin.post(`/admin/ai/connections/${conns[conn]}/sync`)).body.models as { id: string; modelId: string; kind: string }[];
  const m = list.find((x) => x.modelId === modelId)!;
  expect(m, modelId).toBeTruthy();
  await admin.patch(`/admin/ai/models/${m.id}`, { enabled: true });
  models[key] = m.id;
  return m;
}

async function stream<T>(c: Client, path: string, body: unknown, onEvent: (ev: T, mid: string) => unknown = () => undefined): Promise<T[]> {
  const res = await fetch(`${server.url}/api/v1${path}`, { method: 'POST', headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (res.headers.get('content-type')?.includes('json')) throw Object.assign(new Error('http'), { status: res.status, body: await res.json() });
  const events: T[] = [];
  const queue: Promise<unknown>[] = [];
  let mid = '';
  const p = createSseParser((_e, d) => {
    const ev = JSON.parse(d) as T & { type: string; message?: { id: string } };
    if (ev.type === 'meta' && ev.message) mid = ev.message.id;
    events.push(ev);
    queue.push(Promise.resolve(onEvent(ev, mid)));
  });
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    p.push(dec.decode(value, { stream: true }));
  }
  p.end();
  await Promise.all(queue);
  return events;
}
async function ask(c: Client, body: Record<string, unknown>, onEvent?: (ev: AiStreamEvent, mid: string) => unknown, chat?: string) {
  const id = chat ?? ((await c.post('/ai/chats', {})).body.chat.id as string);
  const events = await stream<AiStreamEvent>(c, `/ai/chats/${id}/messages`, { parentId: null, ...body }, onEvent);
  return { chat: id, events, message: (events.find((e) => e.type === 'done') as Extract<AiStreamEvent, { type: 'done' }> | undefined)?.message, error: events.find((e) => e.type === 'error') as Extract<AiStreamEvent, { type: 'error' }> | undefined };
}
const image = (c: Client, body: Record<string, unknown>) => stream<AiImageEvent>(c, '/ai/images', body);
const doneOf = (events: AiImageEvent[]) => events.find((e) => e.type === 'done') as Extract<AiImageEvent, { type: 'done' }> | undefined;
const errorOf = (events: AiImageEvent[]) => (events.find((e) => e.type === 'error') as Extract<AiImageEvent, { type: 'error' }> | undefined)?.message;
async function sizeOf(c: Client, fileId: string) {
  const r = await c.req('GET', `/ai/files/${fileId}`, undefined, true);
  return { type: r.headers.get('content-type'), ...(await sharp(r.body as Buffer).metadata()) };
}

beforeAll(async () => {
  server = await startServer({ ai: { secretKey: null, mockProvider: true, chatgptAuthUrl: `http://127.0.0.1:9/x` } });
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice', { capabilities: ['ai.use', 'vault.create'] });
  bob = await createUser(admin, server, 'bob', { capabilities: ['ai.use'] });
  await admin.put('/admin/ai/settings', { enabled: true, followUps: false, memory: false, autoTitle: false, rateLimitPerMinute: 600, imageGen: { toolApproval: 'auto' } });
  // A chat model (the mock LLM) for the image tools and the titles.
  await connection('Mock', 'openai', `${server.url}/api/v1/_test/llm/v1`);
  chatModel = (await enable('Mock', 'mock-model')).id;
  await admin.patch(`/admin/ai/models/${chatModel}`, { isDefault: true, vision: true });
  await connection('OpenAI Bilder', 'openai', base('openai/v1'));
  await enable('OpenAI Bilder', 'gpt-image-1', 'gpt');
  await enable('OpenAI Bilder', 'dall-e-3', 'dalle');
  vault = (await alice.post('/vaults', { name: 'Bilder-Vault' })).body.vault.id;
  await alice.post(`/vaults/${vault}/files`, { path: 'Notizen/Reise.md', type: 'file', content: '# Reise\n' });
  await alice.req('PUT', `/vaults/${vault}/raw?path=${encodeURIComponent('Fotos/strand.png')}`, await sharp({ create: { width: 300, height: 200, channels: 3, background: '#0af' } }).png().toBuffer());
});
afterAll(async () => {
  await server?.close();
});

describe('image models (2.17.0)', () => {
  it('sync marks image models; users see them with their capabilities, the default stays a chat model', async () => {
    const all = (await admin.get('/admin/ai')).body.models as { modelId: string; kind: string; imageCaps: any; connectionId: string }[];
    expect(all.find((m) => m.modelId === 'gpt-image-1')).toMatchObject({ kind: 'image', imageCaps: { size: 'list', mask: true, edit: true } });
    expect(all.find((m) => m.modelId === 'mock-chat')).toMatchObject({ kind: 'chat' });
    const cfg = (await alice.get('/ai/config')).body;
    expect(cfg.defaultModel).toBe(chatModel);
    expect(cfg.models.find((m: any) => m.id === models.gpt)).toMatchObject({ kind: 'image', vision: false, image: { caps: { maxN: 10 } } });
    expect(cfg.imageGen).toMatchObject({ tool: true, maskEditor: true, defaultModel: models.gpt, usedToday: 0 });
    // Keys never leave the server.
    expect(JSON.stringify((await admin.get('/admin/ai')).body)).not.toContain('geheim-1234');
  });

  it('answers in the chat with a picture: streamed with partial pictures, kept as it came, in the gallery', async () => {
    const { events, message } = await ask(alice, { content: 'Ein roter Fuchs im Schnee', modelId: models.gpt, image: { params: { size: '1536x1024', quality: 'high', format: 'png' } } });
    expect(events.some((e) => e.type === 'image_preview')).toBe(true);
    expect(events.some((e) => e.type === 'status' && e.phase === 'image')).toBe(true);
    expect(message?.status).toBe('done');
    expect(message?.attachments).toEqual([expect.objectContaining({ kind: 'image', mime: 'image/png', name: 'ein-roter-fuchs-im-schnee-1.png' })]);
    expect(message?.extra.image).toMatchObject({ prompt: 'Ein roter Fuchs im Schnee', params: { size: '1536x1024', quality: 'high', format: 'png', n: 1 } });
    expect(await last('openai')).toMatchObject({ path: 'generations', body: { model: 'gpt-image-1', prompt: 'Ein roter Fuchs im Schnee', size: '1536x1024', quality: 'high', output_format: 'png', stream: true, partial_images: 2 }, auth: 'Bearer geheim-1234' });
    // GPT image models get no response_format.
    expect((await last('openai')).body.response_format).toBeUndefined();
    expect(await sizeOf(alice, message!.attachments[0].id)).toMatchObject({ type: 'image/png', width: 1536, height: 1024 });
    const gallery = (await alice.get('/ai/images')).body;
    expect(gallery.images[0]).toMatchObject({ id: message!.attachments[0].id, prompt: 'Ein roter Fuchs im Schnee', width: 1536, height: 1024, modelId: models.gpt });
    // Only for the owner.
    expect((await bob.get('/ai/images')).body.images).toHaveLength(0);
    expect((await bob.req('GET', `/ai/files/${message!.attachments[0].id}`)).status).toBe(404);
  });

  it('edits a picture of the chat with a mask (multipart, mask as transparency in its size)', async () => {
    const first = await ask(alice, { content: 'Ein Leuchtturm', modelId: models.gpt, image: { params: { size: '1024x1024' } } });
    const src = first.message!.attachments[0].id;
    const mask = (await sharp({ create: { width: 100, height: 100, channels: 3, background: '#fff' } }).png().toBuffer()).toString('base64');
    const edit = await ask(alice, { content: 'Mach den Himmel violett', modelId: models.gpt, image: { refs: [src], mask } }, undefined, first.chat);
    expect(edit.message?.status).toBe('done');
    expect(edit.message?.extra.image).toMatchObject({ inputs: [src], masked: true });
    const req = await last('openai');
    expect(req.path).toBe('edits');
    expect(req.body).toMatchObject({ model: 'gpt-image-1', prompt: 'Mach den Himmel violett' });
    expect(req.files.image[0]).toMatchObject({ width: 1024, height: 1024 });
    expect(req.files.mask[0]).toMatchObject({ type: 'image/png', width: 1024, height: 1024, alpha: true });
    expect((await alice.get(`/ai/images/${edit.message!.attachments[0].id}`)).body.image).toMatchObject({ sourceId: src });
    // Pictures of someone else cannot be taken.
    expect((await fetch(`${server.url}/api/v1/ai/chats/${(await bob.post('/ai/chats', {})).body.chat.id}/messages`, { method: 'POST', headers: { Authorization: `Bearer ${bob.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ parentId: null, content: 'x', modelId: models.gpt, image: { refs: [src] } }) })).status).toBe(404);
  });

  it('asks older models for base64 and keeps their rewritten prompt; errors and non-pictures are refused', async () => {
    const r = await ask(alice, { content: 'Ein Hund', modelId: models.dalle, image: { params: { style: 'natural', quality: 'hd', n: 3 } } });
    expect((await last('openai')).body).toMatchObject({ model: 'dall-e-3', response_format: 'b64_json', style: 'natural', quality: 'hd' });
    // dall-e-3 makes one picture per request.
    expect((await last('openai')).body.n).toBeUndefined();
    expect(r.message?.extra.image?.revisedPrompt).toBe('Überarbeitet: Ein Hund');
    const bad = await ask(alice, { content: 'kaputt', modelId: models.gpt });
    expect(bad.error?.message).toContain('Mock-Fehler des Bilddienstes');
    const svg = await ask(alice, { content: 'kein-bild', modelId: models.dalle });
    expect(svg.error?.message).toContain('kein Bild');
  });

  it('makes pictures without a chat (editor) and from a picture of a vault, with the user’s rights', async () => {
    const ev = await image(alice, { prompt: 'Möwe', vaultRef: { vaultId: vault, path: 'Fotos/strand.png' }, modelId: models.gpt });
    expect(doneOf(ev)?.images[0]).toMatchObject({ prompt: 'Möwe', chatId: null });
    expect((await last('openai')).files.image[0]).toMatchObject({ width: 300, height: 200 });
    // bob is no member of alice's vault.
    await expect(image(bob, { prompt: 'Möwe', vaultRef: { vaultId: vault, path: 'Fotos/strand.png' } })).rejects.toMatchObject({ status: 404 });
    // An image model only (no chat model) for /ai/images.
    await expect(image(alice, { prompt: 'x', modelId: chatModel })).rejects.toMatchObject({ status: 403 });
  });

  it('saves a picture into the vault: attachment folder of the note, unique names, embedded', async () => {
    const pic = doneOf(await image(alice, { prompt: 'Ein Strand bei Sonnenuntergang', modelId: models.gpt }))!.images[0];
    await alice.put(`/vaults/${vault}/settings`, { files: { attachmentLocation: 'subfolder', attachmentSubfolder: 'Anhänge' } });
    const a = (await alice.post(`/ai/files/${pic.id}/save`, { vaultId: vault, notePath: 'Notizen/Reise.md', embed: true })).body;
    expect(a).toEqual({ path: 'Notizen/Anhänge/ein-strand-bei-sonnenuntergang-1.png', embedded: true });
    const b = (await alice.post(`/ai/files/${pic.id}/save`, { vaultId: vault, notePath: 'Notizen/Reise.md' })).body;
    expect(b.path).toBe('Notizen/Anhänge/ein-strand-bei-sonnenuntergang-1 1.png');
    const note = (await alice.get(`/vaults/${vault}/content?path=${encodeURIComponent('Notizen/Reise.md')}`)).body;
    expect(JSON.stringify(note)).toContain('![[ein-strand-bei-sonnenuntergang-1.png]]');
    const raw = await alice.req('GET', `/vaults/${vault}/raw?path=${encodeURIComponent(a.path)}`, undefined, true);
    expect((await sharp(raw.body as Buffer).metadata()).format).toBe('png');
    // Others cannot write into alice's vault.
    expect((await bob.post(`/ai/files/${pic.id}/save`, { vaultId: vault })).status).toBe(404);
  });

  it('embeds a saved picture in the vault link format (2.18.2, Q-1)', async () => {
    const pic = doneOf(await image(alice, { prompt: 'Ein Leuchtturm', modelId: models.gpt }))!.images[0];
    const noteText = async () => JSON.stringify((await alice.get(`/vaults/${vault}/content?path=${encodeURIComponent('Notizen/Reise.md')}`)).body);
    try {
      await alice.put(`/vaults/${vault}/settings`, { files: { attachmentLocation: 'folder', attachmentFolder: 'Bilder', linkFormat: 'absolute' } });
      const a = (await alice.post(`/ai/files/${pic.id}/save`, { vaultId: vault, notePath: 'Notizen/Reise.md', embed: true, name: 'Turm am Meer' })).body;
      expect(a.path).toBe('Bilder/Turm am Meer.png');
      expect(await noteText()).toContain('![[Bilder/Turm am Meer.png]]');
      await alice.put(`/vaults/${vault}/settings`, { files: { linkFormat: 'relative', useWikilinks: false } });
      await alice.post(`/ai/files/${pic.id}/save`, { vaultId: vault, notePath: 'Notizen/Reise.md', embed: true, name: 'Turm am Meer' });
      expect(await noteText()).toContain('![](../Bilder/Turm%20am%20Meer%201.png)');
    } finally {
      await alice.put(`/vaults/${vault}/settings`, { files: { attachmentLocation: 'same', linkFormat: 'shortest', useWikilinks: true } });
    }
  });

  it('deletes a picture from the gallery and from the answer that carries it', async () => {
    const r = await ask(alice, { content: 'Ein Turm', modelId: models.gpt });
    const id = r.message!.attachments[0].id;
    expect((await alice.del(`/ai/images/${id}`)).status).toBe(200);
    expect((await alice.get(`/ai/chats/${r.chat}`)).body.chat.messages.find((m: any) => m.role === 'assistant').attachments).toEqual([]);
    expect((await alice.req('GET', `/ai/files/${id}`)).status).toBe(404);
  });

  it('keeps to the day’s limit', async () => {
    const used = (await alice.get('/ai/config')).body.imageGen.usedToday;
    await admin.put('/admin/ai/settings', { imageGen: { dailyLimit: used + 1 } });
    expect(doneOf(await image(alice, { prompt: 'eins', modelId: models.gpt }))).toBeTruthy();
    const second = await image(alice, { prompt: 'zwei', modelId: models.gpt });
    expect(errorOf(second)).toContain('Tageslimit');
    await admin.put('/admin/ai/settings', { imageGen: { dailyLimit: 0 } });
  });
});

describe('the other image services (2.17.0)', () => {
  it('Ollama: the capability "image", /api/generate with width, height, steps and seed', async () => {
    await connection('Ollama', 'ollama', base('ollama'), '');
    const m = await enable('Ollama', 'x/z-image-turbo:latest', 'ollama');
    expect(m.kind).toBe('image');
    const ev = await image(alice, { prompt: 'Berg', modelId: models.ollama, params: { aspect: '16:9', steps: 6, seed: 42 } });
    expect(ev.filter((e) => e.type === 'status' && e.progress !== undefined).length).toBeGreaterThan(1);
    expect(doneOf(ev)?.images[0]).toMatchObject({ width: 1360, height: 768, seed: 42 });
    expect((await last('ollama')).body).toMatchObject({ model: 'x/z-image-turbo:latest', prompt: 'Berg', width: 1360, height: 768, steps: 6, options: { seed: 42 }, stream: true });
  });

  it('Google Gemini: generateContent with responseModalities and imageConfig; its text comes along', async () => {
    await connection('Gemini', 'google', `${server.url}/api/v1/_test/img/google`);
    const m = await enable('Gemini', 'gemini-3-pro-image', 'gemini');
    expect(m.kind).toBe('image');
    const r = await ask(alice, { content: 'Ein Kater', modelId: models.gemini, image: { params: { aspect: '9:16', resolution: '2K' } } });
    expect(r.message?.content).toBe('Hier ist dein Bild.');
    const req = await last('google');
    expect(req.path).toBe('gemini-3-pro-image:generateContent');
    expect(req.key).toBe('geheim-1234');
    expect(req.body.generationConfig).toEqual({ responseModalities: ['TEXT', 'IMAGE'], imageConfig: { aspectRatio: '9:16', imageSize: '2K' } });
    expect(await sizeOf(alice, r.message!.attachments[0].id)).toMatchObject({ width: 768, height: 1360 });
    const blocked = await ask(alice, { content: 'moderiert', modelId: models.gemini });
    expect(blocked.error?.message).toContain('IMAGE_SAFETY');
  });

  it('Black Forest Labs: job and polling with x-key, the picture from its URL; inpainting with Fill', async () => {
    await connection('BFL', 'bfl', base('bfl'));
    await enable('BFL', 'flux-2-pro', 'flux');
    const ev = await image(alice, { prompt: 'Wald', modelId: models.flux, params: { size: '1024x768', seed: 3, safety: 2, promptUpsampling: false } });
    expect(doneOf(ev)?.images[0]).toMatchObject({ mime: 'image/jpeg', width: 1024, height: 768, seed: 3 });
    expect(await last('bfl')).toMatchObject({ model: 'flux-2-pro', key: 'geheim-1234', body: { prompt: 'Wald', width: 1024, height: 768, seed: 3, safety_tolerance: 2, disable_pup: true } });
    await enable('BFL', 'flux-pro-1.0-fill', 'fill');
    const pic = doneOf(ev)!.images[0].id;
    const mask = (await sharp({ create: { width: 10, height: 10, channels: 3, background: '#fff' } }).png().toBuffer()).toString('base64');
    expect(doneOf(await image(alice, { prompt: 'Reh', modelId: models.fill, refs: [pic], mask }))).toBeTruthy();
    expect((await last('bfl')).body).toMatchObject({ prompt: 'Reh', image: expect.stringMatching(/Zeichen/), mask: expect.stringMatching(/Zeichen/) });
    // Fill needs a picture.
    expect(errorOf(await image(alice, { prompt: 'Reh', modelId: models.fill }))).toContain('braucht ein Bild');
    expect(errorOf(await image(alice, { prompt: 'moderiert', modelId: models.flux }))).toContain('Content Moderated');
  });

  it('Stability AI: multipart with Accept json; a mask goes to edit/inpaint', async () => {
    await connection('Stability', 'stability', `${server.url}/api/v1/_test/img/stability`);
    await enable('Stability', 'sd3.5-large', 'sd35');
    const ev = await image(alice, { prompt: 'Burg', modelId: models.sd35, params: { aspect: '16:9', negative: 'Nebel', style: 'cinematic', guidance: 5, seed: 9 } });
    expect(doneOf(ev)?.images[0].seed).toBe(9);
    expect(await last('stability')).toMatchObject({ path: 'generate/sd3', accept: 'application/json', auth: 'Bearer geheim-1234', body: { prompt: 'Burg', model: 'sd3.5-large', aspect_ratio: '16:9', negative_prompt: 'Nebel', style_preset: 'cinematic', cfg_scale: '5', seed: '9' } });
    const pic = doneOf(ev)!.images[0].id;
    const mask = (await sharp({ create: { width: 10, height: 10, channels: 3, background: '#fff' } }).png().toBuffer()).toString('base64');
    expect(doneOf(await image(alice, { prompt: 'Drache', modelId: models.sd35, refs: [pic], mask }))).toBeTruthy();
    const inpaint = await last('stability');
    expect(inpaint.path).toBe('edit/inpaint');
    expect(inpaint.files.mask[0]).toMatchObject({ type: 'image/png' });
    expect(errorOf(await image(alice, { prompt: 'moderiert', modelId: models.sd35 }))).toContain('gefiltert');
  });

  it('fal.ai: model added by hand, queue with status and result, the picture from its URL', async () => {
    await connection('fal', 'fal', base('fal'));
    const m = (await admin.post(`/admin/ai/connections/${conns.fal}/models`, { modelId: 'fal-ai/flux/dev', displayName: 'FLUX dev' })).body.model;
    expect(m).toMatchObject({ kind: 'image', modelId: 'fal-ai/flux/dev', enabled: false });
    expect((await admin.post(`/admin/ai/connections/${conns.fal}/models`, { modelId: 'fal-ai/flux/dev' })).status).toBe(400);
    // Without a reachable schema the common fields: the admin says the model takes free sizes.
    await admin.patch(`/admin/ai/models/${m.id}`, { enabled: true, image: { caps: { size: 'free', maxN: 2 } } });
    const ev = await image(alice, { prompt: 'See', modelId: m.id, params: { size: '512x768', n: 2, seed: 11 } });
    expect(doneOf(ev)?.images).toHaveLength(2);
    expect(await last('fal')).toMatchObject({ model: 'fal-ai/flux/dev', auth: 'Key geheim-1234', body: { prompt: 'See', image_size: { width: 512, height: 768 }, num_images: 2, seed: 11 } });
  });

  it('Replicate: the schema decides capabilities and fields; predictions with Prefer: wait and polling', async () => {
    await connection('Replicate', 'replicate', base('replicate'));
    const m = (await admin.post(`/admin/ai/connections/${conns.Replicate}/models`, { modelId: 'black-forest-labs/flux-schnell' })).body.model;
    expect(m.imageCaps).toMatchObject({ size: 'aspect', aspects: ['1:1', '16:9', '9:16', '3:2', '2:3'], maxN: 4, edit: true, negative: false, formats: ['webp', 'jpeg', 'png'] });
    await admin.patch(`/admin/ai/models/${m.id}`, { enabled: true });
    const ev = await image(alice, { prompt: 'langsam Insel', modelId: m.id, params: { aspect: '16:9', n: 2, negative: 'nicht senden', format: 'jpeg', seed: 1 } });
    expect(doneOf(ev)?.images.map((i) => i.mime)).toEqual(['image/jpeg', 'image/jpeg']);
    const req = await last('replicate');
    expect(req).toMatchObject({ model: 'black-forest-labs/flux-schnell', prefer: 'wait=60', auth: 'Bearer geheim-1234', input: { prompt: 'langsam Insel', aspect_ratio: '16:9', num_outputs: 2, output_format: 'jpg', seed: 1 } });
    // A field the model does not know is not sent.
    expect(req.input.negative_prompt).toBeUndefined();
  });

  it('ComfyUI: checkpoints with samplers; graphs for text, picture and inpainting; workflows with placeholders', async () => {
    await connection('Comfy', 'comfyui', base('comfy'), '');
    const m = await enable('Comfy', 'ckpt:sdxl_base.safetensors', 'comfy');
    expect(m.kind).toBe('image');
    const caps = ((await admin.get('/admin/ai')).body.models as any[]).find((x) => x.id === m.id).imageCaps;
    expect(caps.samplers).toEqual(['euler', 'dpmpp_2m']);
    const ev = await image(alice, { prompt: 'Turm', modelId: m.id, params: { size: '768x512', steps: 12, guidance: 6, sampler: 'dpmpp_2m', seed: 5, n: 2, negative: 'unscharf' } });
    expect(doneOf(ev)?.images).toHaveLength(2);
    const g = (await last('comfy')).graph;
    expect(g['4'].inputs.ckpt_name).toBe('sdxl_base.safetensors');
    expect(g['3'].inputs).toMatchObject({ seed: 5, steps: 12, cfg: 6, sampler_name: 'dpmpp_2m' });
    expect(g['5'].inputs).toEqual({ width: 768, height: 512, batch_size: 2 });
    expect(g['7'].inputs.text).toBe('unscharf');
    const pic = doneOf(ev)!.images[0].id;
    const mask = (await sharp({ create: { width: 10, height: 10, channels: 3, background: '#fff' } }).png().toBuffer()).toString('base64');
    expect(doneOf(await image(alice, { prompt: 'Fenster', modelId: m.id, refs: [pic], mask }))).toBeTruthy();
    expect((await last('comfy')).graph['11'].class_type).toBe('VAEEncodeForInpaint');
    expect((await last('comfyUploads')).at(-2).file).toMatchObject({ alpha: true });
    // Workflows: only the API format, and with {{prompt}}.
    expect((await admin.post(`/admin/ai/connections/${conns.Comfy}/workflows`, { name: 'UI', workflow: { nodes: [], links: [] } })).status).toBe(400);
    expect((await admin.post(`/admin/ai/connections/${conns.Comfy}/workflows`, { name: 'Ohne', workflow: { '1': { class_type: 'X', inputs: {} } } })).status).toBe(400);
    const wf = (
      await admin.post(`/admin/ai/connections/${conns.Comfy}/workflows`, {
        name: 'Mein Flux',
        workflow: { '6': { class_type: 'CLIPTextEncode', inputs: { text: '{{prompt}}' } }, '3': { class_type: 'KSampler', inputs: { seed: '{{seed}}', steps: 4 } }, '9': { class_type: 'SaveImage', inputs: {} } },
      })
    ).body;
    expect(wf.workflow.placeholders.sort()).toEqual(['prompt', 'seed']);
    expect(wf.model).toMatchObject({ kind: 'image', modelId: `wf:${wf.workflow.id}`, displayName: 'Mein Flux', imageCaps: { seed: true, negative: false, edit: false } });
    await admin.patch(`/admin/ai/models/${wf.model.id}`, { enabled: true });
    expect(doneOf(await image(alice, { prompt: 'Nordlicht', modelId: wf.model.id, params: { seed: 77 } }))).toBeTruthy();
    expect((await last('comfy')).graph).toMatchObject({ '6': { inputs: { text: 'Nordlicht' } }, '3': { inputs: { seed: 77, steps: 4 } } });
    expect((await admin.del(`/admin/ai/connections/${conns.Comfy}/workflows/${wf.workflow.id}`)).status).toBe(200);
    expect(((await admin.get('/admin/ai')).body.models as any[]).some((x) => x.id === wf.model.id)).toBe(false);
  });

  it('AUTOMATIC1111 WebUI: txt2img with the checkpoint as override, live preview, seeds; img2img with mask', async () => {
    await connection('WebUI', 'sdwebui', base('sd'), 'nutzer:passwort');
    const m = await enable('WebUI', 'sdxl_base.safetensors [31e35c80fc]', 'sd');
    const ev = await image(alice, { prompt: 'Hafen', modelId: m.id, params: { size: '640x512', steps: 20, guidance: 6.5, sampler: 'DPM++ 2M', scheduler: 'karras', seed: 100, n: 2 } });
    expect(doneOf(ev)?.images.map((i) => i.seed)).toEqual([100, 101]);
    expect(ev.some((e) => e.type === 'preview')).toBe(true);
    expect((await last('sd'))).toMatchObject({ path: 'txt2img', body: { prompt: 'Hafen', width: 640, height: 512, steps: 20, cfg_scale: 6.5, sampler_name: 'DPM++ 2M', scheduler: 'karras', seed: 100, batch_size: 2, override_settings: { sd_model_checkpoint: 'sdxl_base.safetensors [31e35c80fc]' } } });
    const pic = doneOf(ev)!.images[0].id;
    const mask = (await sharp({ create: { width: 10, height: 10, channels: 3, background: '#fff' } }).png().toBuffer()).toString('base64');
    expect(doneOf(await image(alice, { prompt: 'Boot', modelId: m.id, refs: [pic], mask, params: { strength: 0.5 } }))).toBeTruthy();
    expect((await last('sd'))).toMatchObject({ path: 'img2img', body: { denoising_strength: 0.5, inpainting_fill: 1, init_images: [expect.stringMatching(/Zeichen/)], mask: expect.stringMatching(/Zeichen/), width: 640, height: 512 } });
  });

  it('ChatGPT plan: the Responses API with the forced tool image_generation', async () => {
    const id = (await admin.post('/admin/ai/connections', { name: 'ChatGPT', type: 'chatgpt', baseUrl: `${server.url}/api/v1/_test/chatgpt/v1` })).body.connection.id;
    conns.ChatGPT = id;
    // Signed in by hand for the test (the sign-in itself is tested elsewhere).
    const ai = server.services.ai as any;
    server.services.db.run('UPDATE ai_connections SET api_key_enc = ? WHERE id = ?', ai.secrets.encrypt(JSON.stringify({ accessToken: 'tok', refreshToken: 'r', expiresAt: Date.now() + 3600_000 })), id);
    const m = await enable('ChatGPT', 'image_generation', 'chatgpt');
    expect(m.kind).toBe('image');
    await admin.patch(`/admin/ai/models/${m.id}`, { image: { extra: { chatModel: 'gpt-mock' } } });
    const r = await ask(alice, { content: 'Ein Segelboot', modelId: m.id, image: { params: { size: '1024x1536', quality: 'low' } } });
    expect(r.events.some((e) => e.type === 'image_preview')).toBe(true);
    expect(r.message?.extra.image?.revisedPrompt).toBe('Überarbeitet: Ein Segelboot');
    expect((await admin.get('/_test/chatgpt/last-image')).body.last).toMatchObject({ model: 'gpt-mock', tool: { type: 'image_generation', size: '1024x1536', quality: 'low', partial_images: 2 }, toolChoice: { type: 'image_generation' } });
    expect(await sizeOf(alice, r.message!.attachments[0].id)).toMatchObject({ width: 1024, height: 1536 });
    const no = await ask(alice, { content: 'kein-werkzeug', modelId: m.id });
    expect(no.error?.message).toContain('not supported');
  });

  it('refuses result addresses in the local network that are not the service itself', async () => {
    const svc = (server.services.ai as any).images;
    const conn = { type: 'bfl', baseUrl: 'https://api.bfl.ai', apiKey: 'k', headers: {} };
    await expect(svc.fetchResult(conn, 'http://10.0.0.1/bild.png', 1000, AbortSignal.timeout(5000))).rejects.toThrow(/lokalen Netz/);
    await expect(svc.fetchResult(conn, 'http://127.0.0.1:1/bild.png', 1000, AbortSignal.timeout(5000))).rejects.toThrow(/lokalen Netz/);
  });
});

describe('image tools of chat models (2.17.0)', () => {
  it('a chat model makes and edits pictures through the tools; they become the answer’s pictures', async () => {
    const r = await ask(alice, { content: 'ruf image_generate {"prompt":"Ein Leuchtturm bei Nacht","aspect":"16:9"}' });
    expect(r.message?.status).toBe('done');
    const step = r.message?.extra.steps?.find((s) => s.kind === 'tool') as any;
    expect(step).toMatchObject({ source: 'images', tool: 'image_generate', state: 'done', files: [expect.objectContaining({ kind: 'image' })] });
    expect(r.message?.attachments).toHaveLength(1);
    expect(r.message?.content).toContain('Bild erzeugt mit gpt-image-1');
    const name = r.message!.attachments[0].name;
    const edit = await ask(alice, { content: `ruf image_edit {"prompt":"mit Mond","images":["${name}"]}` }, undefined, r.chat);
    expect(edit.message?.attachments).toHaveLength(1);
    expect((await last('openai')).path).toBe('edits');
    const fromVault = await ask(alice, { content: 'ruf image_edit {"prompt":"mit Möwen","images":["vault:Bilder-Vault/Fotos/strand.png"]}' });
    expect(fromVault.message?.attachments).toHaveLength(1);
    const foreign = await ask(bob, { content: 'ruf image_edit {"prompt":"x","images":["vault:Bilder-Vault/Fotos/strand.png"]}' });
    expect(foreign.message?.content).toContain('Vault nicht gefunden');
  });

  it('waits for the OK when the admin says so, and is off with the switch', async () => {
    await admin.put('/admin/ai/settings', { imageGen: { toolApproval: 'ask' } });
    const r = await ask(alice, { content: 'ruf image_generate {"prompt":"Katze"}' }, (ev, mid) => ev.type === 'approval' && ev.approval && alice.post(`/ai/messages/${mid}/tool-approval`, { callId: ev.approval.id, decision: 'deny' }));
    expect(r.message?.attachments).toEqual([]);
    expect(r.events.some((e) => e.type === 'approval' && e.approval?.tool === 'image_generate')).toBe(true);
    await admin.put('/admin/ai/settings', { imageGen: { toolApproval: 'auto' } });
    const off = await ask(alice, { content: 'ruf image_generate {"prompt":"Katze"}', tools: { images: false } });
    expect(off.message?.content).not.toContain('Bild erzeugt');
    expect(off.message?.attachments).toEqual([]);
  });

  it('gives the picture back to a model that can see when the admin wants it', async () => {
    await admin.put('/admin/ai/settings', { imageGen: { visionFeedback: true } });
    await ask(alice, { content: 'ruf image_generate {"prompt":"Ein Apfel"}' });
    const req = (await admin.get('/_test/llm/last')).body.last;
    const tail = JSON.stringify(req.messages.slice(-2));
    expect(tail).toContain('Bilder aus den Werkzeug-Ergebnissen');
    expect(tail).toContain('data:image/jpeg;base64,');
    await admin.put('/admin/ai/settings', { imageGen: { visionFeedback: false } });
  });

  it('is gone when the image generation is off', async () => {
    await admin.put('/admin/ai/settings', { imageGen: { enabled: false } });
    expect((await alice.get('/ai/config')).body.imageGen).toBeNull();
    expect((await alice.get('/ai/config')).body.models.some((m: any) => m.kind === 'image')).toBe(false);
    await expect(image(alice, { prompt: 'x' })).rejects.toMatchObject({ status: 403 });
    await admin.put('/admin/ai/settings', { imageGen: { enabled: true } });
  });
});
