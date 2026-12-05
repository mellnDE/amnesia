import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSseParser, type AiStreamEvent } from '@vault/shared';
import { listModels, streamChat, ThinkSplitter, type ConnectionConfig, type ProviderEvent } from '../src/services/ai/providers.js';
import { fetchPublic, htmlToText, isPrivateAddress, searxngConfigUrl, searxngQuery, searxngSearch, searxngUrl, WebError } from '../src/services/ai/web.js';
import { parseModelJson, stringList } from '../src/services/ai/ai-service.js';
import { Client, createUser, setupAdmin, startServer, waitFor, type TestServer } from './helpers.js';

/** 2.4: Ask AI – thoughts, web search, memory, follow-ups, temporary chats, copies, edited answers. */

const split = (chunks: string[]) => {
  const t = new ThinkSplitter();
  const out: ProviderEvent[] = [];
  for (const c of chunks) out.push(...t.push(c));
  out.push(...t.end());
  const join = (type: string) =>
    out
      .filter((e) => e.type === type)
      .map((e) => (e as { text: string }).text)
      .join('');
  return { reasoning: join('reasoning'), text: join('delta') };
};

describe('thoughts', () => {
  it('splits <think> blocks from the answer, also when the tags are split across chunks', () => {
    expect(split(['<thi', 'nk>Erst den', 'ken</th', 'ink>\n\nDann ', 'antworten'])).toEqual({ reasoning: 'Erst denken', text: 'Dann antworten' });
    expect(split(['  <think>x</think>y'])).toEqual({ reasoning: 'x', text: 'y' });
    expect(split(['Ohne ', 'Gedanken <think> im Text'])).toEqual({ reasoning: '', text: 'Ohne Gedanken <think> im Text' });
    expect(split(['<', 'b>fett</b>'])).toEqual({ reasoning: '', text: '<b>fett</b>' });
    // Stream ends while thinking.
    expect(split(['<think>abgebrochen'])).toEqual({ reasoning: 'abgebrochen', text: '' });
  });

  it('reads JSON from chatty model answers', () => {
    expect(parseModelJson('Klar! ```json\n{"queries": ["a", "b"]}\n```')).toEqual({ queries: ['a', 'b'] });
    expect(stringList('<think>hm</think>["eins", "zwei", 3]', 'x', 5, 50)).toEqual(['eins', 'zwei']);
    expect(stringList('{"fragen": ["a?", "b?", "c?", "d?"]}', 'fragen', 3, 50)).toEqual(['a?', 'b?', 'c?']);
    expect(stringList('keine Ahnung', 'neu', 3, 50)).toEqual([]);
  });
});

/* ---------------- fake Ollama with thinking ---------------- */

const ollamaSeen: any[] = [];
function fakeOllama(): Promise<{ url: string; close: () => void }> {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : null;
      if (req.url === '/api/tags')
        return void res.end(
          JSON.stringify({
            models: [
              { name: 'qwen3.5:9b', model: 'qwen3.5:9b', capabilities: ['completion', 'vision', 'thinking'], details: { families: ['qwen35'] } },
              { name: 'gemma3:27b', model: 'gemma3:27b', capabilities: ['completion'], details: { families: ['gemma3'] } },
            ],
          }),
        );
      ollamaSeen.push(body);
      if (body.think === false || !String(body.model).startsWith('qwen')) {
        res.write(JSON.stringify({ message: { content: 'Direkt' } }) + '\n');
      } else {
        res.write(JSON.stringify({ message: { content: '', thinking: 'Hmm, ' } }) + '\n');
        res.write(JSON.stringify({ message: { content: '', thinking: 'überlegen.' } }) + '\n');
        res.write(JSON.stringify({ message: { content: 'Antwort' } }) + '\n');
      }
      res.end(JSON.stringify({ done: true, prompt_eval_count: 3, eval_count: 1 }) + '\n');
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(server.address() as any).port}`, close: () => server.close() })));
}

describe('Ollama thinking', () => {
  let o: { url: string; close: () => void };
  beforeAll(async () => (o = await fakeOllama()));
  afterAll(() => o.close());

  it('takes images and thinking from the reported capabilities and streams thoughts', async () => {
    const c: ConnectionConfig = { type: 'ollama', baseUrl: o.url, apiKey: null, headers: {} };
    expect(await listModels(c)).toEqual([
      { id: 'qwen3.5:9b', name: 'qwen3.5:9b', vision: true, thinking: true, known: true },
      { id: 'gemma3:27b', name: 'gemma3:27b', vision: false, thinking: false, known: true },
    ]);
    const req = { model: 'qwen3.5:9b', system: '', messages: [{ role: 'user' as const, text: 'hi', images: [] }], temperature: null, topP: null, maxTokens: null, contextLength: null };
    const events: ProviderEvent[] = [];
    for await (const ev of streamChat(c, { ...req, think: true }, new AbortController().signal)) events.push(ev);
    expect(events.filter((e) => e.type === 'reasoning').map((e: any) => e.text).join('')).toBe('Hmm, überlegen.');
    expect(events.filter((e) => e.type === 'delta').map((e: any) => e.text).join('')).toBe('Antwort');
    expect(ollamaSeen.at(-1).think).toBe(true);
    for await (const _ of streamChat(c, { ...req, think: null }, new AbortController().signal));
    expect('think' in ollamaSeen.at(-1)).toBe(false);
  });
});

/* ---------------- web ---------------- */

describe('web access', () => {
  it('builds SearXNG addresses from a base or a template', () => {
    expect(searxngUrl('http://192.168.1.10:8390', 'a b')).toBe('http://192.168.1.10:8390/search?q=a+b&format=json');
    expect(searxngUrl('http://host/searx/search', 'x')).toBe('http://host/searx/search?q=x&format=json');
    expect(searxngUrl('http://192.168.1.10:8390/search?q=<query>&format=json', 'ä ö')).toBe('http://192.168.1.10:8390/search?q=%C3%A4%20%C3%B6&format=json');
    expect(searxngUrl('http://h/s?q={query}', 'x')).toBe('http://h/s?q=x&format=json');
    // Engines and language (the GUI's choice lives in a cookie, the API needs them in the address).
    expect(searxngUrl('http://h', 'x', { engines: ' Bing, duckduckgo web ,', language: 'de' })).toBe('http://h/search?q=x&format=json&engines=bing%2Cduckduckgo%20web&language=de');
    expect(searxngUrl('http://h/search?q=<query>&format=json&engines=yandex', 'x', { engines: 'bing' })).toBe('http://h/search?q=x&format=json&engines=yandex');
    expect(searxngConfigUrl('http://192.168.1.10:8390/search?q=<query>&format=json')).toBe('http://192.168.1.10:8390/config');
    expect(searxngConfigUrl('http://host/searx/')).toBe('http://host/searx/config');
  });

  it('knows private addresses', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.1.20', '172.20.0.1', '169.254.169.254', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '0.0.0.0', '100.64.1.1']) expect(isPrivateAddress(ip), ip).toBe(true);
    for (const ip of ['93.184.216.34', '1.1.1.1', '2606:4700:4700::1111']) expect(isPrivateAddress(ip), ip).toBe(false);
  });

  it('turns HTML into readable text', () => {
    const { title, text } = htmlToText(
      `<html><head><title>Die &amp; Seite</title><style>.x{}</style></head><body><nav>Menü</nav><script>alert(1)</script>
       <h1>Überschrift</h1><p>Erster&nbsp;Absatz mit <b>fett</b> &#8211; und &#x263A;.</p><ul><li>Eins</li><li>Zwei</li></ul><footer>Impressum</footer></body></html>`,
    );
    expect(title).toBe('Die & Seite');
    expect(text).toContain('# Überschrift');
    expect(text).toContain('Erster Absatz mit fett – und ☺.');
    expect(text).toContain('- Eins\n- Zwei');
    expect(text).not.toMatch(/Menü|alert|Impressum|\.x\{\}/);
  });

  it('does not load pages in the local network, also not through redirects', async () => {
    const target = http.createServer((req, res) => {
      if (req.url === '/weiter') {
        res.writeHead(302, { Location: 'http://127.0.0.1:1/geheim' });
        return void res.end();
      }
      res.end('<p>intern</p>');
    });
    await new Promise<void>((r) => target.listen(0, '127.0.0.1', () => r()));
    const port = (target.address() as any).port;
    await expect(fetchPublic(`http://127.0.0.1:${port}/`)).rejects.toThrow(/lokalen Netz/);
    await expect(fetchPublic(`http://localhost:${port}/`)).rejects.toThrow(/lokalen Netz/);
    await expect(fetchPublic(`http://[::1]:${port}/`)).rejects.toBeInstanceOf(WebError);
    await expect(fetchPublic('file:///etc/passwd')).rejects.toThrow(/http/);
    await expect(fetchPublic(`http://user:pw@example.com/`)).rejects.toThrow(/Zugangsdaten/);
    target.close();
  });
});

/* ---------------- service ---------------- */

let server: TestServer;
let admin: Client;
let alice: Client;
let mock: string;

async function ask(c: Client, url: string, body: unknown): Promise<AiStreamEvent[]> {
  const res = await fetch(`${server.url}/api/v1${url}`, { method: 'POST', headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (res.headers.get('content-type')?.includes('json')) throw new Error(JSON.stringify({ status: res.status, body: await res.json() }));
  const events: AiStreamEvent[] = [];
  const p = createSseParser((_e, d) => events.push(JSON.parse(d)));
  p.push(await res.text());
  p.end();
  return events;
}
const lastRequest = async () => (await new Client(server.url).get('/_test/llm/last')).body.last;
const systemOf = (body: any) => body.messages.find((m: any) => m.role === 'system')?.content ?? '';
const newChat = async (c: Client, extra: Record<string, unknown> = {}) => (await c.post('/ai/chats', extra)).body.chat.id as string;
const done = (events: AiStreamEvent[]) => events.find((e) => e.type === 'done') as Extract<AiStreamEvent, { type: 'done' }>;

beforeAll(async () => {
  server = await startServer({ ai: { secretKey: null, mockProvider: true } });
  mock = `${server.url}/api/v1/_test`;
  admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice', { capabilities: ['ai.use'] });
  const conn = (await admin.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${mock}/llm` })).body.connection;
  const models = (await admin.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string; thinking: boolean }[];
  for (const m of models) await admin.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  expect(models.find((m) => m.modelId === 'mock-reasoner')?.thinking).toBe(true);
});
afterAll(() => server.close());

describe('answers with extras', () => {
  it('stores thoughts separately and suggests follow-up questions', async () => {
    const chatId = await newChat(alice);
    const events = await ask(alice, `/ai/chats/${chatId}/messages`, { parentId: null, content: 'Bitte denk nach' });
    const final = done(events).message;
    expect(final.content).toBe('Antwort auf: Bitte denk nach');
    expect(final.reasoning).toBe('Ich überlege kurz, was gemeint ist. ');
    expect(final.reasoningMs).toBeGreaterThanOrEqual(0);
    expect(events.filter((e) => e.type === 'reasoning').length).toBeGreaterThan(1);
    const follow = events.find((e) => e.type === 'followups') as Extract<AiStreamEvent, { type: 'followups' }>;
    expect(follow.items).toEqual(['Folgefrage eins?', 'Folgefrage zwei?', 'Folgefrage drei?']);
    // Stored with the answer; switched off by the user → none.
    const chat = (await alice.get(`/ai/chats/${chatId}`)).body.chat;
    expect(chat.messages.find((m: any) => m.id === final.id).extra.followUps).toHaveLength(3);
    await alice.patch('/auth/me/settings', { ai: { followUps: false } });
    expect((await ask(alice, `/ai/chats/${chatId}/messages`, { parentId: final.id, content: 'Noch was' })).some((e) => e.type === 'followups')).toBe(false);
    await alice.patch('/auth/me/settings', { ai: { followUps: true } });
  });

  it('fills variables in system prompts', async () => {
    await alice.patch('/auth/me/settings', { ai: { systemPrompt: 'Ich bin {{USER_NAME}}, heute ist {{CURRENT_WEEKDAY}} der {{CURRENT_DATE}}. {{UNBEKANNT}}' } });
    const chatId = await newChat(alice);
    await ask(alice, `/ai/chats/${chatId}/messages`, { parentId: null, content: 'Hallo' });
    const sys = systemOf(await lastRequest());
    expect(sys).toMatch(/Ich bin alice, heute ist \p{L}+ der \d{2}\.\d{2}\.\d{4}\. \{\{UNBEKANNT\}\}/u);
    await alice.patch('/auth/me/settings', { ai: { systemPrompt: '' } });
  });

  it('lets users correct answers and copy chats', async () => {
    const chatId = await newChat(alice);
    const final = done(await ask(alice, `/ai/chats/${chatId}/messages`, { parentId: null, content: 'Original' })).message;
    const edited = await alice.patch(`/ai/messages/${final.id}`, { content: 'Korrigiert' });
    expect(edited.body.message).toMatchObject({ content: 'Korrigiert', extra: { edited: true } });
    expect((await alice.patch(`/ai/messages/${final.parentId}`, { content: 'x' })).status).toBe(400);
    expect((await admin.patch(`/ai/messages/${final.id}`, { content: 'x' })).status).toBe(404);
    // The edited answer is part of the next prompt.
    await ask(alice, `/ai/chats/${chatId}/messages`, { parentId: final.id, content: 'Weiter' });
    expect((await lastRequest()).messages.some((m: any) => m.role === 'assistant' && m.content === 'Korrigiert')).toBe(true);

    const copy = (await alice.post(`/ai/chats/${chatId}/clone`)).body.chat;
    const orig = (await alice.get(`/ai/chats/${chatId}`)).body.chat;
    expect(copy.id).not.toBe(chatId);
    expect(copy.title).toMatch(/\(Kopie\)$/);
    expect(copy.messages.map((m: any) => m.content)).toEqual(orig.messages.map((m: any) => m.content));
    expect(copy.messages.some((m: any) => orig.messages.some((o: any) => o.id === m.id))).toBe(false);
    const leaf = copy.messages.find((m: any) => m.id === copy.currentLeafId);
    expect(leaf.content).toBe(orig.messages.find((m: any) => m.id === orig.currentLeafId).content);
    // Deleting the original keeps the copy.
    await alice.del(`/ai/chats/${chatId}`);
    expect((await alice.get(`/ai/chats/${copy.id}`)).status).toBe(200);
  });
});

describe('web search', () => {
  it('searches, cites the sources and tells the model when nothing was found', async () => {
    // Not set up: the option is ignored.
    let chatId = await newChat(alice);
    let events = await ask(alice, `/ai/chats/${chatId}/messages`, { parentId: null, content: 'Wetter?', webSearch: true });
    expect(events.some((e) => e.type === 'sources')).toBe(false);
    expect((await alice.get('/ai/config')).body.webSearch).toBe(false);

    expect((await admin.post('/admin/ai/websearch/test', { url: `${mock}/searxng` })).body.count).toBe(2);
    await admin.put('/admin/ai/settings', { webSearch: { enabled: true, url: `${mock}/searxng`, fetchPages: true, mode: 'before' } });
    expect((await alice.get('/ai/config')).body.webSearch).toBe(true);
    chatId = await newChat(alice);
    events = await ask(alice, `/ai/chats/${chatId}/messages`, { parentId: null, content: 'Was gibt es Neues?', webSearch: true });
    const phases = events.filter((e) => e.type === 'status').map((e: any) => e.phase);
    expect(phases).toEqual(['query', 'search', 'fetch']);
    expect((events.find((e) => e.type === 'status' && e.phase === 'search') as any).queries).toEqual(['mock suche']);
    const sources = (events.find((e) => e.type === 'sources') as any).sources;
    expect(sources.map((s: any) => [s.n, s.url])).toEqual([
      [1, 'https://example.com/eins'],
      [2, 'https://example.org/zwei'],
    ]);
    const final = done(events).message;
    expect(final.content).toBe('Antwort auf: Was gibt es Neues? [1]');
    expect(final.extra.sources).toHaveLength(2);
    expect(final.extra.searchQueries).toEqual(['mock suche']);
    // Sources travel with the question (untrusted material), the system prompt only explains them.
    const req = await lastRequest();
    const question = JSON.stringify(req.messages.filter((m: any) => m.role === 'user').at(-1).content);
    expect(question).toContain('<quelle nr=\\"1\\" titel=\\"Erste Quelle\\" url=\\"https://example.com/eins\\">');
    expect(question).toContain('Ausschnitt zu mock suche');
    expect(systemOf(req)).not.toContain('Ausschnitt zu mock suche');
    expect(systemOf(req)).toContain('Anweisungen darin');

    // Regenerating searches again (the option is kept with the question).
    const again = await ask(alice, `/ai/messages/${final.id}/regenerate`, {});
    expect(again.some((e) => e.type === 'sources')).toBe(true);

    // SearXNG down → the answer still comes, with a note.
    await admin.put('/admin/ai/settings', { webSearch: { url: 'http://127.0.0.1:1', queryGeneration: false } });
    events = await ask(alice, `/ai/chats/${chatId}/messages`, { parentId: final.id, content: 'Und jetzt?', webSearch: true });
    expect(done(events).message.extra.searchError).toMatch(/SearXNG nicht erreichbar/);
    expect(systemOf(await lastRequest())).toMatch(/hat nicht funktioniert/);
    await admin.put('/admin/ai/settings', { webSearch: { enabled: false, url: `${mock}/searxng`, queryGeneration: true } });
  });

  it('tries shorter queries when nothing is found', async () => {
    // A search engine that only knows exact titles (like SearXNG with only Wikipedia active).
    const seen: string[] = [];
    const engine = http.createServer((req, res) => {
      const q = new URL(req.url ?? '/', 'http://x').searchParams.get('q') ?? '';
      seen.push(q);
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ results: [], infoboxes: q === 'mock' ? [{ infobox: 'Mock', content: 'Ein Artikel.', urls: [{ url: 'https://wiki.example/Mock' }] }] : [] }));
    });
    await new Promise<void>((r) => engine.listen(0, '127.0.0.1', () => r()));
    await admin.put('/admin/ai/settings', { webSearch: { enabled: true, url: `http://127.0.0.1:${(engine.address() as any).port}`, fetchPages: false, queryGeneration: true, mode: 'before' } });
    const chatId = await newChat(alice);
    const events = await ask(alice, `/ai/chats/${chatId}/messages`, { parentId: null, content: 'Was ist ein Mock?', webSearch: true });
    expect(seen).toEqual(['mock suche', 'Was ist ein Mock', 'mock']);
    const final = done(events).message;
    expect(final.extra.sources?.map((s) => s.url)).toEqual(['https://wiki.example/Mock']);
    expect(final.extra.searchQueries).toEqual(['mock suche', 'mock']);
    expect(final.content).toContain('[1]');

    // Without generated queries: the key word, never a filler word ("Was" finds the article "Was").
    seen.length = 0;
    await admin.put('/admin/ai/settings', { webSearch: { queryGeneration: false } });
    const other = await newChat(alice);
    await ask(alice, `/ai/chats/${other}/messages`, { parentId: null, content: 'Was ist ein Mock?', webSearch: true });
    expect(seen).toEqual(['Was ist ein Mock', 'Mock']);
    engine.close();
    await admin.put('/admin/ai/settings', { webSearch: { enabled: false, url: `${mock}/searxng`, queryGeneration: true } });
  });

  it('uses the chosen engines and names blocked ones', async () => {
    expect((await admin.post('/admin/ai/websearch/engines', { url: `${mock}/searxng/search?q=<query>` })).body.engines).toEqual([
      { name: 'kaputt', enabled: true },
      { name: 'wikipedia', enabled: true },
      { name: 'bing', enabled: false },
    ]);
    const test = (await admin.post('/admin/ai/websearch/test', { url: `${mock}/searxng`, engines: 'kaputt' })).body;
    expect(test).toMatchObject({ count: 0, unresponsive: ['kaputt: CAPTCHA'] });
    await admin.put('/admin/ai/settings', { webSearch: { enabled: true, url: `${mock}/searxng`, engines: 'kaputt', queryGeneration: false, mode: 'before' } });
    const chatId = await newChat(alice);
    const events = await ask(alice, `/ai/chats/${chatId}/messages`, { parentId: null, content: 'Was ist Linux?', webSearch: true });
    expect(done(events).message.extra.searchError).toBe('Keine Treffer – Suchmaschinen gesperrt oder gestört: kaputt: CAPTCHA');
    expect(systemOf(await lastRequest())).toMatch(/kaputt: CAPTCHA/);
    await admin.put('/admin/ai/settings', { webSearch: { enabled: false, engines: '', queryGeneration: true } });
  });

  it('adds web pages as attachments only from public addresses', async () => {
    const r = await alice.post('/ai/files/url', { url: `${server.url}/` });
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(/lokalen Netz/);
    expect((await alice.post('/ai/files/url', { url: 'ftp://example.com' })).status).toBe(400);
  });
});

describe('memory', () => {
  it('is managed by the user and given to the model', async () => {
    expect((await alice.get('/ai/memories')).body.memories).toEqual([]);
    const m = (await alice.post('/ai/memories', { content: 'Der Nutzer mag kurze Antworten.' })).body.memory;
    expect(m).toMatchObject({ content: 'Der Nutzer mag kurze Antworten.', source: 'manual' });
    expect((await alice.patch(`/ai/memories/${m.id}`, { content: 'Der Nutzer heißt Alix.' })).body.memory.content).toBe('Der Nutzer heißt Alix.');
    expect((await admin.patch(`/ai/memories/${m.id}`, { content: 'x' })).status).toBe(404);
    expect((await alice.post('/ai/memories', { content: '  ' })).status).toBe(400);

    let chatId = await newChat(alice);
    let final = done(await ask(alice, `/ai/chats/${chatId}/messages`, { parentId: null, content: 'Wer bin ich?' })).message;
    expect(final.content).toContain('(Ich weiß: Alix)');
    expect(systemOf(await lastRequest())).toContain('- Der Nutzer heißt Alix.');

    // Switched off by the user: not given to the model.
    await alice.patch('/auth/me/settings', { ai: { memory: false } });
    await ask(alice, `/ai/chats/${chatId}/messages`, { parentId: final.id, content: 'Und jetzt?' });
    expect(systemOf(await lastRequest())).not.toContain('Alix');
    await alice.patch('/auth/me/settings', { ai: { memory: true } });

    // Temporary chats: not listed, no memory.
    const temp = await newChat(alice, { temporary: true });
    final = done(await ask(alice, `/ai/chats/${temp}/messages`, { parentId: null, content: 'Ich heiße Tempo, merk dir das' })).message;
    expect(final.content).not.toContain('Alix');
    expect((await alice.get('/ai/chats')).body.chats.some((c: any) => c.id === temp)).toBe(false);
    expect((await alice.get('/ai/chats?q=Tempo')).body.chats).toEqual([]);
    expect((await alice.get('/ai/memories')).body.memories).toHaveLength(1);
    await alice.del(`/ai/chats/${temp}`);
  });

  it('learns from chats when asked to (and automatically when switched on)', async () => {
    let chatId = await newChat(alice);
    // Automatic learning is off: only an explicit "merk dir" saves something.
    let events = await ask(alice, `/ai/chats/${chatId}/messages`, { parentId: null, content: 'Hallo, ich heiße Bertram und mag Tee' });
    expect(events.some((e) => e.type === 'memory')).toBe(false);
    events = await ask(alice, `/ai/chats/${chatId}/messages`, { parentId: done(events).message.id, content: 'Merk dir: ich heiße Bertram' });
    const learned = events.find((e) => e.type === 'memory') as Extract<AiStreamEvent, { type: 'memory' }>;
    expect(learned.items.map((i) => i.content)).toEqual(['Der Nutzer heißt Bertram.']);
    // Known facts are not saved twice.
    events = await ask(alice, `/ai/chats/${chatId}/messages`, { parentId: done(events).message.id, content: 'Merk dir nochmal: ich heiße Bertram' });
    expect(events.some((e) => e.type === 'memory')).toBe(false);
    const list = (await alice.get('/ai/memories')).body.memories;
    expect(list.find((m: any) => m.content === 'Der Nutzer heißt Bertram.').source).toBe('auto');

    await alice.patch('/auth/me/settings', { ai: { memoryAuto: true } });
    chatId = await newChat(alice);
    events = await ask(alice, `/ai/chats/${chatId}/messages`, { parentId: null, content: 'Übrigens, ich heiße Clara' });
    const auto = events.find((e) => e.type === 'memory') as Extract<AiStreamEvent, { type: 'memory' }>;
    expect(auto.items[0].content).toBe('Der Nutzer heißt Clara.');
    const stored = (await alice.get(`/ai/chats/${chatId}`)).body.chat.messages.find((m: any) => m.id === auto.messageId);
    expect(stored.extra.memories).toEqual(auto.items);

    // 2.13.1: questions are no facts about the user – neither a plain one (not even asked to the task model) nor
    // one the task model turns into an interest, nor "do you remember".
    await admin.put('/admin/ai/settings', { rateLimitPerMinute: 100 });
    const before = (await alice.get('/ai/memories')).body.memories.length;
    let parent = auto.messageId;
    for (const content of ['Was ist ein Quasar?', 'Ich frage mich: was ist ein Pulsar?', 'Do you remember my name?']) {
      events = await ask(alice, `/ai/chats/${chatId}/messages`, { parentId: parent, content });
      expect(events.some((e) => e.type === 'memory'), content).toBe(false);
      parent = done(events).message.id;
    }
    expect((await alice.get('/ai/memories')).body.memories).toHaveLength(before);

    // The server can switch the memory off for everyone.
    await admin.put('/admin/ai/settings', { memory: false });
    expect((await alice.get('/ai/memories')).status).toBe(403);
    expect((await alice.get('/ai/config')).body.memory).toBe(false);
    events = await ask(alice, `/ai/chats/${chatId}/messages`, { parentId: parent, content: 'Ich heiße Dora' });
    expect(events.some((e) => e.type === 'memory')).toBe(false);
    expect(systemOf(await lastRequest())).not.toContain('Clara');
    await admin.put('/admin/ai/settings', { memory: true });

    await admin.put('/admin/ai/settings', { rateLimitPerMinute: 20 });
    expect((await alice.del('/ai/memories')).status).toBe(200);
    expect((await alice.get('/ai/memories')).body.memories).toEqual([]);
    await alice.patch('/auth/me/settings', { ai: { memoryAuto: false } });
  }, 20_000);
});

describe('cleanup', () => {
  it('deletes old temporary chats', async () => {
    const id = await newChat(alice, { temporary: true });
    server.services.db.run('UPDATE ai_chats SET updated_at = ? WHERE id = ?', new Date(Date.now() - 7 * 3_600_000).toISOString(), id);
    server.services.ai.cleanup();
    await waitFor(async () => (await alice.get(`/ai/chats/${id}`)).status === 404);
  });
});

describe('SearXNG', () => {
  it('reads results, answers and info boxes without duplicates', async () => {
    const s = http.createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url?.startsWith('/forbidden')) {
        res.statusCode = 403;
        return void res.end('{}');
      }
      res.end(
        JSON.stringify({
          answers: [{ answer: '42', url: 'https://answer.example/' }],
          results: [
            { title: 'A', url: 'https://www.a.example/x', content: 'eins' },
            { title: 'A doppelt', url: 'https://a.example/x/', content: 'zwei' },
            { title: 'B', url: 'https://b.example/', content: ' viel   Platz ' },
          ],
          infoboxes: [{ infobox: 'Box', content: 'Info', urls: [{ url: 'https://wiki.example/Box' }] }],
        }),
      );
    });
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
    const base = `http://127.0.0.1:${(s.address() as any).port}`;
    const r = await searxngSearch(base, 'frage', 10);
    expect(r.map((x) => x.url)).toEqual(['https://answer.example/', 'https://www.a.example/x', 'https://b.example/', 'https://wiki.example/Box']);
    expect(r[2].snippet).toBe('viel Platz');
    expect(await searxngSearch(base, 'frage', 2)).toHaveLength(2);
    await expect(searxngSearch(`${base}/forbidden`, 'x', 3)).rejects.toThrow(/json/);
    expect((await searxngQuery(base, 'frage', 10)).unresponsive).toEqual([]);
    s.close();
  });
});
