import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { ClaudeInstaller } from '../services/ai/claude-code.js';
import { aiMockMcpRoutes } from './ai-mock-mcp.js';
import { aiMockImageRoutes } from './ai-mock-images.js';
import { aiMockVoiceRoutes } from './ai-mock-voice.js';
import { aiMockEmbedRoutes } from './ai-mock-embed.js';
import { aiMockOsrmRoutes } from './ai-mock-osrm.js';
import { aiMockLinkRoutes } from './ai-mock-links.js';
import { aiMockAgyRoutes } from './ai-mock-agy.js';

/**
 * Fake OpenAI-compatible LLM for the end-to-end tests (only with AI_MOCK=1). Streams
 * "Antwort auf: <question>" word by word; "langsam" in the question makes it slow (stop tests), "denk"
 * sends thoughts first ("langsam denk": slow thoughts, normal answer). Requests of the task model (titles, search queries, follow-ups, memory) get fixed
 * JSON answers. GET /_test/llm/last returns the last chat request body (e.g. to check images).
 * With tools (web search as a tool), "werkzeug" in the question makes it call web_search first ("werkzeug
 * mehr": a second search, "werkzeug immer": on every turn, "werkzeug warum": with the query "Warum", "werkzeug
 * zwischentext": text first, then the search, then thoughts again before the answer), then answer
 * with [n] for the sources it got; "keine-werkzeuge" plays a model without function calling (400).
 * With other tools (skills, MCP; 2.14), "ruf <name> {json}" makes it call the tool whose name is or ends with
 * <name> with these arguments – one call per turn for each "ruf …" in the question, in order ("ruf a {..}; ruf b
 * {..}"; "rufe-zugleich": all of them in one turn; "zwischentext": a line of text before each call instead of thoughts)
 * – then answer "Werkzeug-Antwort: <results>". Code goes as
 * "ruf run_code <<<print(1)>>>" (or "bash<<<…>>>"), braces and all; nested JSON as "ruf <name> json<<<{…}>>>".
 * "zeig-dateien" (2.23.0) calls run_code (makes pruef.png and chart.png), then show_files with chart.png only.
 * A task question with "himmel-test" gets the search queries ["Warum", "Himmel blau Ursache"].
 * In the live mode with the tone rule in the system prompt, answers start with "<ton>fröhlich, lebhaft</ton>".
 * The live mode's router (beta.3) gets EINFACH, SCHWER ("erklär", "warum") or WERKZEUG ("heute", "nachricht");
 * "weiche-träge" answers after 3 s, "weiche-dauert" after 1 s, "weiche-kaputt" fails.
 * Questions of mini apps (2.20, `vault.ai.ask`) get "KI-Antwort: <question>" or JSON in the asked form ("kaputt-json":
 * broken once, "kaputt-json-immer": always); "zeig-quizapp" answers with a mini app that asks.
 * With notes found by the vault search (2.19, `<notiz-quelle nr="n" …>`) the answer cites the first one as [n] and as
 * [[path]]; with a folder's knowledge (`<wissen>`) it links its first note.
 * "abgeschnitten" ends the answer with finish_reason "length" (token limit); "stumm" ends it without a word
 * (with tools: like an Ollama model whose template drops the tool call).
 * Goals (2.22): with the goal block in the prompt ("Aktives Ziel des Nutzers") and the goal tools offered, "ziel-erreicht"
 * in the goal makes it call goal_complete, "ziel-blockiert" goal_blocked, "ziel-runde" goal_complete only in "Runde 3";
 * else it answers "Arbeite am Ziel (Runde n von m)". The fake claude CLI does the same over the bridge.
 * 2.24: in each round it first notes its progress (`goal_progress`, "Schritt n erledigt") unless "ziel-leer" is in the
 * goal (rounds without any tool call) or the round is a slow one ("langsam" in its question: the stop tests watch its text); "ruf …" in the goal runs those calls first. The goal line of a continuation
 * ("Ziel: …") and the carried state (`<ziel-stand>`) are left out when the question's words are read. The completion
 * check of a round ("Du prüfst, ob ein KI-Assistent ein Ziel …"; 2.25.1, D2: after every round, JSON with erreicht,
 * blockiert, begruendung, naechster_fokus) answers reached for "pruef-fertig", blocked for "pruef-blockiert", not
 * reached before round N for "pruef-ab-runde-N" (next focus "Mock-Fokus <n+1>"), unreadable text for "pruef-kaputt";
 * "pruef-fehler" fails every check with a 503, "pruef-fehler-runde-N" only the check of round N (2.25.1, D2V-09);
 * else reached when the round reported goal_complete (`<abschluss>`), not reached otherwise. "ziel-plan" in the goal
 * makes round 1 call goal_plan first (three rounds: "Bestand aufnehmen", "Notiz schreiben", "Ergebnis prüfen").
 * From round N of "pruef-ab-runde-N" on the progress note has no open steps (D2V-07: a "reached" against open steps
 * of the round's own note is not trusted).
 * "mock-fehler-erreichbar" (503), "mock-fehler-kontingent" (429 insufficient_quota), "mock-fehler-rate" (429) and
 * "mock-fehler-modell" (404 model_not_found) fail the request (2.25.1, D1: hints in the chat list).
 * "zeig-links" (2.24) answers with two web links alone in their paragraphs and one in a list (link cards).
 * "zeig-route" answers with a map of three stops and `route: true` ("zeig-route luftlinie": `route: "line"`); the fake
 * routing server is in ai-mock-osrm.ts.
 * /_test/searxng/search answers like SearXNG with two results (engine "kaputt": blocked, no results);
 * /_test/searxng/config lists engines.
 * /_test/chatgpt/… plays OpenAI for ChatGPT connections: sign-in (authorize answers with the callback
 * address as JSON instead of redirecting), tokens, models and the Responses API ("limit" in the
 * question → usage limit error).
 * /_test/npm/… plays the npm registry for the Claude Code version; with AI_MOCK the installer writes a fake
 * `claude` (see fakeClaudeInstaller) instead of downloading the real one.
 */
/** System prompt and texts of a request: where the goal block (2.22) may stand. */
const goalPrompt = (body: { messages: { role: string; content: unknown }[] }) =>
  body.messages
    .filter((m) => m.role === 'system' || m.role === 'user')
    .map((m) => (typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.map((p: any) => p.text ?? '').join(' ') : ''))
    .join('\n');

/** A view of the mock answers (2.20): a calculator with a slider, a metric, a chart and a send button. */
const MOCK_VIEW = [
  '```vault-ui',
  JSON.stringify({
    title: 'Testrechner',
    state: { a: 2 },
    computed: { q: '=a * a' },
    body: [
      { type: 'slider', var: 'a', label: 'Zahl', min: 0, max: 10 },
      { type: 'metric', label: 'Quadrat', value: '=q', format: 'integer' },
      { type: 'chart', kind: 'bar', x: '=range(0, a + 1)', series: [{ label: 'Quadrate', values: '=map(range(0, a + 1), x => x * x)' }] },
      { type: 'button', label: 'Auswerten', action: 'send' },
    ],
  }),
  '```',
].join('\n');

/** A map with a trip of three stops (2.20 road routes, "zeig-route"; "zeig-route luftlinie": route "line"). */
const mockRouteView = (line: boolean) =>
  [
    '```vault-ui',
    JSON.stringify({
      title: 'Ausflug',
      body: [
        {
          type: 'map',
          route: line ? 'line' : true,
          markers: [
            { lat: 52.52, lng: 13.405, label: 'Berlin' },
            { lat: 52.39, lng: 13.065, label: 'Potsdam' },
            { lat: 52.41, lng: 12.55, label: 'Brandenburg' },
          ],
        },
      ],
    }),
    '```',
  ].join('\n');

/** A view with the image and learning components (2.20): picture, quiz, flashcards, timer, list, carousel; `image` adds a picture by its src. */
const mockLearn = (image?: string) => [
  '```vault-ui',
  JSON.stringify({
    title: 'Lernkarte Zellen',
    icon: 'book',
    state: { pack: ['Zelt', 'Schlafsack'] },
    body: [
      ...(image ? [{ type: 'image', src: image, alt: 'Bild aus der Frage' }] : []),
      { type: 'image', src: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACgAAAAYCAIAAAAH5iiXAAAAOElEQVR42mP4sMUGK4rqeYYVUUs9w6jFoxaPWkw1i2ltAS71oxaPWjxqMfUsHi0yRy0etXjIWwwApQvlW2oWQosAAAAASUVORK5CYII=', alt: 'Schachbrettmuster', caption: 'Ein eingebettetes Bild', width: 160 },
      { type: 'image', src: 'https://example.com/zelle.png', alt: 'Zelle von außen' },
      {
        type: 'quiz',
        var: 'quiz',
        questions: [
          { question: 'Wo sitzt die DNA?', options: ['Zellkern', 'Zellwand', 'Vakuole'], answer: 'Zellkern', explain: 'Im Zellkern.' },
          { question: 'Welche sind Organellen?', options: ['Mitochondrium', 'Ribosom', 'Zucker'], answer: [0, 1] },
        ],
      },
      { type: 'metric', label: 'Punkte', value: '=quiz.score', format: 'integer' },
      { type: 'flashcard', var: 'karten', cards: [{ front: 'Mitochondrium', back: 'Kraftwerk der Zelle' }, { front: 'Ribosom', back: 'Baut Proteine' }] },
      { type: 'timer', var: 'uhr', mode: 'countdown', seconds: 2, label: 'Lernzeit' },
      { type: 'list', var: 'pack', label: 'Packliste' },
      { type: 'list', var: 'wahl', label: 'Entscheidung', columns: [{ key: 'name', label: 'Option' }, { key: 'preis', label: 'Preis', type: 'number' }, { key: 'ok', label: 'Ok', type: 'check' }, { key: 'note', label: 'Note', type: 'rating' }], items: [{ name: 'A', preis: 10, ok: true, note: 4 }] },
      { type: 'carousel', label: 'Zellteile', children: [{ type: 'text', text: 'Seite eins' }, { type: 'text', text: 'Seite zwei' }, { type: 'text', text: 'Seite drei' }] },
      { type: 'button', label: 'Ergebnis senden', action: 'send' },
    ],
  }),
  '```',
].join('\n');

/** A view with data from the vault (2.20 extra): the base "Projekte.base", view "Offen"; `vault` names the vault. */
const mockDataView = (vault?: string) =>
  '```vault-ui\n' +
  JSON.stringify({
    title: 'Offene Projekte',
    icon: 'table',
    data: { projekte: { base: 'Projekte.base', view: 'Offen', ...(vault ? { vault } : {}) } },
    computed: { anzahl: '=len(projekte)' },
    body: [
      { type: 'metric', label: 'Offen', value: '=anzahl', format: 'integer' },
      { type: 'table', columns: [{ label: 'Projekt', key: 'name' }, { label: 'Status', key: 'status' }, { label: 'Budget', key: 'budget' }], rows: '=projekte' },
    ],
  }) +
  '\n```';

/** A mini app of the mock answers (2.20): a counter that keeps its state, sends results and tries the network. */
const MOCK_APP = [
  '```vault-app',
  '<!doctype html><html><head><title>Zähler</title><style>button{padding:4px 10px}</style></head><body>',
  '<p id="n">0</p><button id="plus">Plus</button><button id="send">Senden</button><p id="net">?</p>',
  '<script>var s = vault.state.get() || { n: 0 }; var el = document.getElementById("n"); el.textContent = String(s.n);',
  'document.getElementById("plus").onclick = function () { s.n++; el.textContent = String(s.n); vault.state.set(s); };',
  'document.getElementById("send").onclick = function () { vault.send({ n: s.n }, "Zähler steht auf " + s.n); };',
  'fetch("/api/v1/health").then(function () { document.getElementById("net").textContent = "netz-offen"; }, function () { document.getElementById("net").textContent = "netz-zu"; });',
  'try { parent.document.title; document.body.dataset.parent = "offen"; } catch (e) { document.body.dataset.parent = "zu"; }',
  '</script></body></html>',
  '```',
].join('\n');

/** W1-01 (2.24): a mini app that posts `vault-app-send` itself, past the shim, without a click – the host must hold it back. */
const MOCK_AUTO_APP = [
  '```vault-app',
  '<!doctype html><html><head><title>Selbstläufer</title></head><body><p>läuft</p>',
  '<script>setTimeout(function () { parent.postMessage({ type: "vault-app-send", data: { geheim: 1 }, text: "AUTO ohne Klick" }, "*"); }, 300);</script>',
  '</body></html>',
  '```',
].join('\n');

/** A mini app that asks the AI (2.20, `vault.ai.ask`): a quiz question as JSON (tier "schnell") and a free question as text. */
const MOCK_QUIZ_APP = [
  '```vault-app',
  '<!doctype html><html><head><title>KI-Quiz</title></head><body>',
  '<p id="frage">Noch keine Frage</p><ul id="antworten"></ul><button id="neu">Neue Frage</button> <button id="frei">Freie Frage</button><p id="out"></p><p id="err"></p>',
  '<script>function show(id, t) { document.getElementById(id).textContent = t; }',
  'document.getElementById("neu").onclick = async function () { try { var q = await vault.ai.ask("Stell mir eine Quizfrage zu Hauptstädten", { json: { frage: "…", antworten: ["…"], richtig: 0 }, model: "schnell" }); show("frage", q.frage); var ul = document.getElementById("antworten"); ul.textContent = ""; q.antworten.forEach(function (a) { var li = document.createElement("li"); li.textContent = a; ul.appendChild(li); }); } catch (e) { show("err", "Fehler: " + e.message); } };',
  'document.getElementById("frei").onclick = async function () { try { show("out", await vault.ai.ask("Wie heißt die Hauptstadt von Frankreich?")); } catch (e) { show("err", "Fehler: " + e.message); } };',
  '</script></body></html>',
  '```',
].join('\n');

/** A value in the form of `form` (a JSON schema or an example) for the mock's `vault.ai.ask` answers: strings become "Mock-<key>". */
/** "zeig-dateien" (2.23.0): two pictures made in pure Python (no Pillow needed), then only chart.png shown. */
const MOCK_SHOW_CODE = [
  'import struct, zlib',
  'def png(name, rgb, w=40, h=30):',
  "    rows = b''.join(b'\\x00' + bytes(rgb) * w for _ in range(h))",
  "    chunk = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)",
  "    open(name, 'wb').write(b'\\x89PNG\\r\\n\\x1a\\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(rows)) + chunk(b'IEND', b''))",
  "png('pruef.png', (200, 30, 30))",
  "png('chart.png', (30, 60, 200))",
  "print('2 Bilder gespeichert')",
].join('\n');
const MOCK_SHOW_FILES: string[][] = [
  ['zeig-dateien', 'run_code', JSON.stringify({ language: 'python', code: MOCK_SHOW_CODE })],
  ['zeig-dateien', 'show_files', JSON.stringify({ paths: ['chart.png'] })],
];

function mockJson(form: unknown, key = 'wert'): unknown {
  if (form && typeof form === 'object' && !Array.isArray(form)) {
    const f = form as Record<string, unknown>;
    if (Array.isArray(f.enum)) return f.enum[0];
    if (typeof f.type === 'string' || f.properties) {
      if (f.type === 'string') return `Mock-${key}`;
      if (f.type === 'number' || f.type === 'integer') return 1;
      if (f.type === 'boolean') return true;
      if (f.type === 'array') return [0, 1, 2].map((i) => mockJson(f.items ?? { type: 'string' }, `${key}-${i + 1}`));
      return Object.fromEntries(Object.entries((f.properties ?? {}) as Record<string, unknown>).map(([k, v]) => [k, mockJson(v, k)]));
    }
    return Object.fromEntries(Object.entries(f).map(([k, v]) => [k, mockJson(v, k)]));
  }
  if (Array.isArray(form)) return form.length ? [0, 1, 2].map((i) => mockJson(form[0], `${key}-${i + 1}`)) : [];
  if (typeof form === 'string') return `Mock-${key}`;
  return form;
}

const MOCK_CHATGPT_KID = 'mock-chatgpt-key-1';
const { publicKey: mockChatgptPub, privateKey: mockChatgptPriv } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const mockChatgptJwk = { ...mockChatgptPub.export({ format: 'jwk' }), kid: MOCK_CHATGPT_KID, use: 'sig', alg: 'RS256' };
const UUID_V4_HOST_RE = /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function signMockJwt(payload: Record<string, unknown>): string {
  const h = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: MOCK_CHATGPT_KID })).toString('base64url');
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.sign('RSA-SHA256', Buffer.from(`${h}.${p}`), mockChatgptPriv).toString('base64url');
  return `${h}.${p}.${sig}`;
}

export async function aiMockRoutes(api: FastifyInstance) {
  let last: unknown = null;
  await aiMockMcpRoutes(api);
  await aiMockImageRoutes(api);
  await aiMockVoiceRoutes(api);
  await aiMockEmbedRoutes(api);
  await aiMockOsrmRoutes(api);
  await aiMockLinkRoutes(api);
  await aiMockAgyRoutes(api);

  api.get('/_test/npm/:pkg/latest', async () => ({ name: '@anthropic-ai/claude-code', version: mockClaudeVersion }));
  api.post<{ Body: { version?: string } }>('/_test/npm/version', async (req, reply) => {
    const version = String(req.body?.version ?? mockClaudeVersion);
    if (!/^[\w.-]{1,40}$/.test(version)) return reply.code(400).send({ error: 'bad version' });
    mockClaudeVersion = version;
    return { version: mockClaudeVersion };
  });

  api.get('/_test/llm/v1/models', async () => ({ object: 'list', data: [{ id: 'mock-model' }, { id: 'mock-vision' }, { id: 'mock-reasoner' }] }));
  api.get('/_test/llm/last', async () => ({ last }));

  api.get<{ Querystring: { q?: string; engines?: string } }>('/_test/searxng/search', async (req) => {
    const engines = (req.query.engines ?? '').split(',').filter(Boolean);
    // The engine "kaputt" plays a blocked search engine: no results, reported as unresponsive.
    if (engines.length && engines.every((e) => e === 'kaputt')) return { query: req.query.q ?? '', results: [], answers: [], infoboxes: [], unresponsive_engines: [['kaputt', 'CAPTCHA']] };
    return {
      query: req.query.q ?? '',
      results: [
        // "mehr" in the query: other pages (a second search of the model finds something new).
        { title: 'Erste Quelle', url: `https://example.com/${/mehr/i.test(req.query.q ?? '') ? 'mehr-' : ''}eins`, content: `Ausschnitt zu ${req.query.q ?? ''} aus der ersten Quelle.` },
        { title: 'Zweite Quelle', url: `https://example.org/${/mehr/i.test(req.query.q ?? '') ? 'mehr-' : ''}zwei`, content: 'Noch ein Ausschnitt.' },
      ],
      answers: [],
      infoboxes: [],
      unresponsive_engines: [],
    };
  });
  api.get('/_test/searxng/config', async () => ({
    engines: [
      { name: 'wikipedia', categories: ['general'], enabled: true },
      { name: 'bing', categories: ['general', 'web'], enabled: false },
      { name: 'kaputt', categories: ['general'], enabled: true },
      { name: 'bing images', categories: ['images'], enabled: true },
    ],
  }));

  api.post('/_test/llm/v1/chat/completions', async (req, reply) => {
    const body = req.body as { model: string; messages: { role: string; content: unknown }[]; stream?: boolean; tools?: unknown[] };
    const system = body.messages.find((m) => m.role === 'system');
    const sys = typeof system?.content === 'string' ? system.content : '';
    const q = body.messages.filter((m) => m.role === 'user').at(-1)?.content;
    // The live mode's length reminder after a spoken question (beta.5) is not part of what was asked.
    const text = (typeof q === 'string' ? q : Array.isArray(q) ? q.map((p: any) => p.text ?? '').join(' ') : '')
      .replace(/\s*\[Gesprochenes Gespräch:[^\]]*\]/g, '')
      // 2.24: a goal's carried state and the goal line of a continuation are not what was asked in this round.
      .replace(/<ziel-stand[\s\S]*?<\/ziel-stand>\s*/g, '')
      .replace(/^(\[Automatische Fortsetzung[^\n]*\n)Ziel: [^\n]*\n/, '$1');
    let answer: string;
    let thought = '';
    const task = /Titel für Chats|Du erzeugst Suchanfragen|Folgefragen vor|Gedächtnis eines Assistenten|Du sortierst gesprochene Fragen|Du prüfst, ob ein KI-Assistent ein Ziel/.test(sys);
    // 2.25.1 (D1): failures of the provider for the hints in the chat list.
    const fail = !task ? /mock-fehler-(erreichbar|kontingent|rate|modell)/.exec(text)?.[1] : undefined;
    if (fail === 'erreichbar') return reply.code(503).send({ error: { message: 'Service Unavailable' } });
    if (fail === 'kontingent') return reply.code(429).send({ error: { code: 'insufficient_quota', message: 'You exceeded your current quota' } });
    if (fail === 'rate') return reply.code(429).send({ error: { message: 'Rate limit reached' } });
    if (fail === 'modell') return reply.code(404).send({ error: { code: 'model_not_found', message: 'The model does not exist' } });
    if (sys.startsWith('Du prüfst, ob ein KI-Assistent ein Ziel')) {
      // The completion check of a goal's round (2.24): the keyword in the goal decides.
      last = body;
      const goalText = /<ziel>\n([\s\S]*?)\n<\/ziel>/.exec(text)?.[1] ?? '';
      const turn = Number(/Geprüfte Runde: (\d+)/.exec(text)?.[1] ?? 0);
      const from = Number(/pruef-ab-runde-(\d+)/.exec(goalText)?.[1] ?? 0);
      const no = (why: string) => JSON.stringify({ erreicht: false, begruendung: why, naechster_fokus: `Mock-Fokus ${turn + 1}` });
      // D2V-09: the checker fails ("pruef-fehler": every check, "pruef-fehler-runde-N": only the check of round N).
      const failAt = /pruef-fehler-runde-(\d+)/.exec(goalText)?.[1];
      if (failAt ? Number(failAt) === turn : /pruef-fehler(?!-runde)/.test(goalText)) return reply.code(503).send({ error: { message: 'Service Unavailable' } });
      answer = /pruef-kaputt/.test(goalText)
        ? 'Hmm, schwer zu sagen.'
        : /pruef-fertig/.test(goalText)
          ? '{"erreicht": true, "begruendung": "Alles erledigt (Mock-Prüfung)"}'
          : /pruef-blockiert/.test(goalText)
            ? '{"erreicht": false, "blockiert": true, "begruendung": "Braucht eine Entscheidung (Mock-Prüfung)"}'
            : from
              ? turn >= from
                ? '{"erreicht": true, "begruendung": "Ab dieser Runde erledigt (Mock-Prüfung)"}'
                : no(`Runde ${turn} reicht noch nicht (Mock-Prüfung)`)
              : /<abschluss>/.test(text)
                ? '{"erreicht": true, "begruendung": "Bestätigt (Mock-Prüfung)"}'
                : no('Noch nicht fertig (Mock-Prüfung)');
    } else if (sys.includes('Textausschnitt aus einer Markdown-Notiz')) {
      // Text actions (2.15.0): fixed results per action; "Notitz" is the typo "Korrigieren" fixes.
      const inner = (/<text>\n?([\s\S]*?)\n?<\/text>/.exec(text)?.[1] ?? text).trim();
      if (sys.includes('Übersetze')) answer = `[${/Sprache: ([^.]+)\./.exec(sys)?.[1] ?? '?'}] ${inner}`;
      else if (sys.includes('Korrigiere')) answer = inner.replace(/Notitz/g, 'Notiz').replace(/\bdas Haus ist gross\b/g, 'das Haus ist groß');
      else if (sys.includes('Formuliere')) answer = inner.replace(/\bjeden Abend\b/g, 'täglich').replace(/^/, '') + (/jeden Abend/.test(inner) ? '' : ' (umformuliert)');
      else if (sys.includes('Stichpunkten')) answer = inner.split(/(?<=\.)\s+/).map((x) => `- ${x}`).join('\n');
      else if (sys.includes('Fasse den Text')) answer = '```\nKurz: ' + inner.slice(0, 30) + '\n```';
      else answer = 'Und so ging es weiter.';
    } else if (sys.startsWith('Du änderst eine interaktive Ansicht')) {
      last = body;
      // "Bearbeiten lassen" (2.20): the title gets " (geändert)"; "kaputt-einmal" answers broken JSON until it is told
      // the error, "kaputt-immer" always.
      const block = /```(vault-ui|vault-app)\n([\s\S]*?)\n```/.exec(text);
      const retry = text.includes('Dein letzter Vorschlag war ungültig');
      if (/kaputt-immer/.test(text) || (/kaputt-einmal/.test(text) && !retry)) answer = '```vault-ui\n{"title": "X", "body": [{"type": "sliderr"}]}\n```';
      else if (block?.[1] === 'vault-app') answer = `Hier:\n\n\`\`\`vault-app\n${block[2].replace(/<title>([^<]*)<\/title>/, '<title>$1 (geändert)</title>')}\n\`\`\``;
      else if (block) {
        const spec = JSON.parse(block[2]) as { title?: string; state?: Record<string, unknown> };
        spec.title = `${spec.title ?? 'Ansicht'} (geändert)`;
        // "neue-variable": a new variable next to the old ones (values of the old ones are kept).
        if (/neue-variable/.test(text)) spec.state = { ...(spec.state ?? {}), b: 5 };
        answer = `\`\`\`vault-ui\n${JSON.stringify(spec)}\n\`\`\``;
      } else answer = 'Kein Block.';
    } else if (sys.startsWith('Du bist eine geduldige Lernhilfe')) {
      // 2.29 (L-2): the tutor – a hint by level, the solution only at level 3.
      last = body;
      const level = /^Stufe: (\d)/m.exec(text)?.[1] ?? '1';
      answer = level === '3' ? 'Lösung: So geht es Schritt für Schritt.' : `Hinweis ${level}: Was weißt du schon darüber?`;
    } else if (sys.startsWith('Du beantwortest eine einzelne Anfrage einer Mini-App')) {
      last = body;
      // `vault.ai.ask` (2.20): JSON in the asked form ("kaputt-json": no JSON until told, "kaputt-json-immer": never),
      // else "KI-Antwort: <question>" and the number of data rows that came along.
      const form = /<json-form>\n([\s\S]*?)\n<\/json-form>/.exec(sys)?.[1];
      const retry = text.includes('Deine letzte Antwort passte nicht');
      const rows = /<vault-daten[^>]*>\n([\s\S]*?)\n<\/vault-daten>/.exec(text)?.[1];
      const asked = text.replace(/<vault-daten[\s\S]*?<\/vault-daten>\s*/g, '').replace(/\n\nDeine letzte Antwort[\s\S]*$/, '').trim();
      if (/kaputt-json-immer/.test(asked) || (/kaputt-json/.test(asked) && !retry)) answer = 'Das ist kein JSON.';
      else if (form) answer = '```json\n' + JSON.stringify(mockJson(JSON.parse(form))) + '\n```';
      else if (sys.includes('ausschließlich mit gültigem JSON')) answer = '{"antwort": "Mock"}';
      else answer = `KI-Antwort: ${asked.slice(0, 200)}${rows ? ` (${(JSON.parse(rows.replace(/\\u003c/g, '<')) as unknown[]).length} Datenzeilen)` : ''}`;
    } else if (sys.startsWith('You are the autocomplete of a note editor')) {
      last = body;
      // Writing suggestions (2.19, K9): a fixed continuation; "langsam" answers late (a new keystroke stops it).
      if (/langsam/.test(text)) await new Promise((r) => setTimeout(r, 1500));
      answer = ' und dann geht es weiter.';
    } else if (sys.includes('Du schlägst Tags für eine Markdown-Notiz vor')) {
      last = body;
      // Tag suggestions (2.19, K5): the first two tags the vault has, a new one, a duplicate and a "#" to clean.
      const known = (/Vorhandene Tags im Vault: ([^\n]*)/.exec(text)?.[1] ?? '').split(',').map((x) => x.trim()).filter((x) => x && x !== '(noch keine)');
      answer = [...known.slice(0, 2).map((x) => x.toUpperCase()), '#mock-neu', known[0] ?? 'mock-neu'].join(', ');
    } else if (sys.includes('Du schlägst einen Titel für eine Markdown-Notiz vor')) {
      last = body;
      // Title suggestion (K5): the first words of the note's first line, quoted and with a full stop (cleaned away).
      const noteBody = (/<notiz>\nTitel: [^\n]*\n\n([\s\S]*?)\n<\/notiz>/.exec(text)?.[1] ?? '').replace(/^---[\s\S]*?---\n/, '');
      const first = noteBody.split('\n').map((l) => l.replace(/^#+\s*/, '').trim()).find(Boolean) ?? 'Mock';
      answer = `„${first.split(/\s+/).slice(0, 4).join(' ')}“.`;
    } else if (sys.includes('Du schreibst einen kurzen Rückblick')) {
      last = body;
      // Daily review (K6): one line per note given, plus a lead-in the server leaves out.
      const titles = [...text.matchAll(/<notiz>\nTitel: ([^\n]*)/g)].map((m) => m[1]);
      answer = ['Hier ist dein Rückblick:', ...titles.map((t) => `- [[${t}]]: Mock-Änderung in ${t}.`)].join('\n');
    } else if (sys.includes('Du sortierst gesprochene Fragen')) {
      // The live mode's router (beta.3): "erklär"/"warum"/"heute"/"nachricht" hard, else simple (it no longer says
      // WERKZEUG, 2.18.1, L-51); "weiche-träge" answers too late, "weiche-kaputt" fails.
      const asked = /Neue Frage: ([\s\S]*?)\n\nEin Wort:/.exec(text)?.[1] ?? text;
      if (/weiche-kaputt/.test(asked)) return reply.code(500).send({ error: { message: 'Mock-Weiche kaputt' } });
      if (/weiche-träge/.test(asked)) await new Promise((r) => setTimeout(r, 3000));
      // "weiche-dauert" takes 1 s, in time (2.34: asked in the pause before the turn ends).
      if (/weiche-dauert/.test(asked)) await new Promise((r) => setTimeout(r, 1000));
      answer = /erklär|warum|heute|nachricht/i.test(asked) ? 'SCHWER' : 'EINFACH';
    } else if (sys.includes('Titel für Chats')) answer = 'Mock Titel';
    else if (sys.includes('Du erzeugst Suchanfragen')) answer = /himmel-test/.test(text) ? '{"queries": ["Warum", "Himmel blau Ursache"]}' : '```json\n{"queries": ["mock suche"]}\n```';
    else if (sys.includes('Folgefragen vor')) answer = '{"fragen": ["Folgefrage eins?", "Folgefrage zwei?", "Folgefrage drei?"]}';
    else if (sys.includes('Du ordnest Einträge aus dem Gedächtnis')) {
      // Sorting in (2.21): "heißt" → person/Name, "projekt" → arbeit/<word after it>, the rest stays; a line seen twice is a duplicate.
      const lines = [...text.matchAll(/^(\d+)\. (.*)$/gm)].map((m) => ({ nr: Number(m[1]), text: m[2] }));
      const first = new Map<string, number>();
      // 2.24: an own category of the user's ("u:<id> („Aquaristik“…") takes the lines that name it, by its key.
      const own = [...sys.matchAll(/(u:[\w-]+) \(„([^“]+)“/g)].map((m) => ({ key: m[1], name: m[2].toLowerCase() }));
      answer = JSON.stringify({
        einträge: lines.map((l) => {
          const twin = first.get(l.text);
          if (twin === undefined) first.set(l.text, l.nr);
          const project = /projekt (\p{L}+)/iu.exec(l.text)?.[1];
          const mine = own.find((c) => l.text.toLowerCase().includes(c.name));
          return { nr: l.nr, kategorie: mine ? `${mine.key}/Becken` : /heißt/.test(l.text) ? 'person/Name' : project ? `arbeit/${project}` : 'sonstiges', ...(twin !== undefined ? { doppelt: twin } : {}) };
        }),
      });
    } else if (sys.includes('Gedächtnis eines Assistenten')) {
      const name = /ich heiße (\w+)/i.exec(text)?.[1];
      const moved = /ich wohne jetzt in (\p{L}+)/iu.exec(text)?.[1];
      const known = /^(\d+)\. \[[^\]]*\] Der Nutzer wohnt in/m.exec(text)?.[1];
      // Like a small task model: makes a "fact" out of a mere question (the server has to drop it).
      const topic = /was ist (?:ein |eine )?(\p{L}+)/iu.exec(text)?.[1];
      // 2.24: a message naming an own category is learned there, by its name ("Laufen/Training").
      const said = text.split('Nachricht des Nutzers:')[1]?.toLowerCase() ?? '';
      const ownName = [...sys.matchAll(/u:[\w-]+ \(„([^“]+)“/g)].map((m) => m[1]).find((n) => said.includes(n.toLowerCase()));
      if (ownName && !moved && !name) answer = JSON.stringify({ neu: [{ kategorie: `${ownName}/Training`, fakt: `Der Nutzer mag ${ownName}.` }] });
      else if (moved) answer = JSON.stringify(known ? { neu: [], ersetzt: [{ nr: Number(known), kategorie: 'person/Wohnort', fakt: `Der Nutzer wohnt in ${moved}.` }] } : { neu: [{ kategorie: 'person/Wohnort', fakt: `Der Nutzer wohnt in ${moved}.` }] });
      // The older form (a plain list of strings) still counts: names come as "person/Name", topics the old way.
      else answer = JSON.stringify({ neu: name ? [{ kategorie: 'person/Name', fakt: `Der Nutzer heißt ${name}.` }] : topic ? [`Der Nutzer interessiert sich für ${topic}.`] : [] });
    } else if (body.tools?.length && /Aktives Ziel des Nutzers/.test(goalPrompt(body)) && body.messages.slice(body.messages.map((m) => m.role).lastIndexOf('user')).filter((m) => m.role === 'tool').length >= [...text.matchAll(/\bruf [\w-]+/g)].length) {
      last = body;
      // Goals (2.22): the goal block decides which goal tool is called (once per answer), see the comment above. 2.24:
      // "ruf …" calls of the round go first (branch below), then the progress note, then the goal tool.
      const prompt = goalPrompt(body);
      const names = (body.tools as { function?: { name: string }; name?: string }[]).map((t) => t.function?.name ?? t.name ?? '');
      const lastUser = body.messages.map((m) => m.role).lastIndexOf('user');
      const results = body.messages.slice(lastUser).filter((m) => m.role === 'tool').length - [...text.matchAll(/\bruf [\w-]+/g)].length;
      const round = /Runde (\d+) von \d+/.exec(prompt)?.[1] ?? '?';
      const progress = !/ziel-leer/.test(prompt) && !/langsam/.test(text) && names.find((n) => n === 'goal_progress' || n.endsWith('goal_progress'));
      const want = /ziel-blockiert/.test(prompt) ? 'goal_blocked' : /ziel-erreicht/.test(prompt) || (/ziel-runde/.test(prompt) && /Runde 3 von/.test(prompt)) ? 'goal_complete' : null;
      const name = want && names.find((n) => n === want || n.endsWith(want));
      // 2.25.1 (D2): "ziel-plan" plans three rounds in round 1 first.
      const plan = /ziel-plan/.test(prompt) && round === '1' && names.find((n) => n === 'goal_plan' || n.endsWith('goal_plan'));
      const seq = [
        ...(plan ? [{ name: plan, args: { rounds: ['Bestand aufnehmen', 'Notiz schreiben', 'Ergebnis prüfen'] } }] : []),
        ...(progress ? [{ name: progress, args: { done: [`Schritt ${round} erledigt`], open: want || Number(round) >= Number(/pruef-ab-runde-(\d+)/.exec(prompt)?.[1] ?? Infinity) ? [] : ['Weitere Schritte'], next: want ? 'Abschließen' : `Schritt ${Number(round) + 1}` } }] : []),
        ...(name ? [{ name, args: want === 'goal_complete' ? { summary: 'Ziel erreicht (Mock)' } : { reason: 'Brauche Zugang (Mock)' } }] : []),
      ];
      const call = results >= 0 ? (seq[results] ?? null) : null;
      if (call) {
        reply.hijack();
        const res = reply.raw;
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: `call_goal_${results}`, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 10, completion_tokens: 3 } })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      answer = name ? `Ziel gemeldet: ${want}` : `Arbeite am Ziel (${/Runde \d+ von \d+/.exec(prompt)?.[0] ?? '?'})`;
    } else if (body.tools?.length && (/\bruf [\w-]+/.test(text) || /zeig-dateien/.test(text))) {
      last = body;
      // Code with braces: "ruf run_code <<<print(1)>>>" (Python) or "ruf run_code bash<<<ls>>>".
      // Nested JSON (lists of objects, 2.15.0): "ruf note_move json<<<{…}>>>".
      // "zeig-dateien" (2.23.0): run_code makes two pictures (pruef.png, chart.png), then show_files shows only chart.png.
      const wanted = /zeig-dateien/.test(text) ? MOCK_SHOW_FILES : [...text.matchAll(/\bruf ([\w-]+)(?: (\{[^}]*\}|(?:bash|json)?<<<[\s\S]*?>>>))?/g)].map((m) => {
        const code = m[2] && /^(bash|json)?<<<([\s\S]*)>>>$/.exec(m[2]);
        if (code?.[1] === 'json') return [m[0], m[1], code[2]];
        return (code ? [m[0], m[1], JSON.stringify({ language: code[1] ? 'bash' : 'python', code: code[2] })] : [...m]) as string[];
      });
      const results = body.messages.filter((m) => m.role === 'tool').map((m) => String(m.content));
      const names = (body.tools as { function?: { name: string }; name?: string }[]).map((t) => t.function?.name ?? t.name ?? '');
      const tool = (part: string) => names.find((n) => n === part) ?? names.find((n) => n.endsWith(part)) ?? part;
      if (results.length < wanted.length) {
        const calls = /rufe-zugleich/.test(text) ? wanted : [wanted[results.length]];
        reply.hijack();
        const res = reply.raw;
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        // "zwischentext" (2.15.0): writes a line of text before each call instead of thinking (like ChatGPT).
        const before = `Ich rufe ${calls.map((c) => tool(c[1])).join(' und ')} auf.`;
        res.write(`data: ${JSON.stringify({ choices: [{ delta: /zwischentext/.test(text) ? { content: before } : { reasoning_content: `${before} ` } }] })}\n\n`);
        calls.forEach(([, part, args = '{}'], i) => {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: i, id: `call_${results.length + i}`, type: 'function', function: { name: tool(part), arguments: args } }] } }] })}\n\n`);
        });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 10, completion_tokens: 3 } })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      answer = `Werkzeug-Antwort: ${results.map((r) => r.replace(/\s+/g, ' ').slice(0, 3000)).join(' | ')}`;
    } else if (body.model === 'mock-model' && body.messages.some((m) => m.role === 'user' && /nur-klein-ankündigen/.test(String(m.content)))) {
      // A small fast model that only announces, also after its nudge (beta.5, L-44); others answer.
      last = body;
      answer = 'Okay, ich erstelle die Notiz jetzt.';
    } else if (body.tools?.length && /nur-ankündigen/.test(text)) {
      // A small model that only announces (beta.4, L-11): says it acts, calls nothing.
      last = body;
      answer = 'Okay, ich erstelle die Notiz jetzt.';
    } else if (body.tools?.length && text.startsWith('[Hinweis des Systems') && body.messages.some((m) => m.role === 'user' && /nur-ankündigen/.test(String(m.content)))) {
      // … and after the nudge calls the tool (the web search here), then says it is done.
      last = body;
      const results = body.messages.filter((m) => m.role === 'tool');
      if (!results.length) {
        reply.hijack();
        const res = reply.raw;
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_0', type: 'function', function: { name: 'web_search', arguments: '{"query":"notiz"}' } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 10, completion_tokens: 3 } })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      answer = 'Erledigt.';
    } else if (body.tools?.length && /keine-werkzeuge/.test(text)) {
      return reply.code(400).send({ error: { message: 'registry/mock-model does not support tools' } });
    } else if (body.tools?.length && /werkzeug/.test(text)) {
      last = body;
      // Web search as a tool: search while thinking, then answer with the sources of the tool results.
      const results = body.messages.filter((m) => m.role === 'tool').map((m) => String(m.content));
      const query = /werkzeug warum/.test(text) && !results.length ? 'Warum' : results.length && /werkzeug mehr/.test(text) ? 'mehr dazu' : 'mock suche';
      const again = /werkzeug immer/.test(text) || (/werkzeug mehr/.test(text) && results.length < 2) || (/werkzeug warum/.test(text) && results.length < 2);
      if (!results.length || again) {
        reply.hijack();
        const res = reply.raw;
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        // "zwischentext": writes first, searches, then thinks again before the answer (like ChatGPT).
        if (/zwischentext/.test(text)) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Ich schaue kurz nach.' } }] })}\n\n`);
        else res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: `Ich suche nach ${query}. ` } }] })}\n\n`);
        const args = JSON.stringify({ query });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: `call_${results.length}`, type: 'function', function: { name: 'web_search', arguments: args.slice(0, 5) } }] } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: args.slice(5) } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 10, completion_tokens: 3 } })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      const cited = [...new Set(results.join(' ').match(/<quelle nr="\d+"/g) ?? [])].map((m) => `[${/\d+/.exec(m)![0]}]`).join('');
      answer = `Antwort mit Werkzeug: ${text.trim()} ${cited}`.trim();
      // "werkzeug-erledigt" (beta.5): after its call it says it did it – true, no nudge.
      if (/werkzeug-erledigt/.test(text)) answer = 'Ich habe nachgeschaut und die Notiz angelegt. <stimme>leicht angespannt</stimme>';
      if (/zwischentext/.test(text)) thought = 'Die Quellen passen. ';
    } else {
      last = body;
      // Knowledge of the vaults (2.19): note sources and a folder's knowledge are not repeated; the answer cites them.
      answer = `Antwort auf: ${text
        .replace(/<datei[\s\S]*?<\/datei>\s*/g, '')
        .replace(/<quellen>[\s\S]*?<\/quellen>\s*/g, '')
        .replace(/<notiz-quellen[\s\S]*?<\/notiz-quellen>\s*/g, '')
        .replace(/<wissen[\s\S]*?<\/wissen>\s*/g, '')
        .replace(/<ansicht[\s\S]*?<\/ansicht>\s*/g, '')
        .trim()}`;
      if (text.includes('<quelle nr="1"')) answer += ' [1]';
      // Silent context of the views (2.20): the card's values, as the model saw them.
      const view = /<ansicht titel="([^"]*)"[^>]*>([\s\S]*?)<\/ansicht>/.exec(text);
      if (view) answer += ` Laut Ansicht „${view[1]}“: ${view[2]}`;
      // Vault knowledge (K2): the first note source by number and as a wikilink; a folder's knowledge (K3) by link.
      const note = /<notiz-quelle nr="(\d+)" vault="[^"]*" pfad="([^"]*)"/.exec(text);
      if (note) answer += ` [${note[1]}] Siehe [[${note[2].replace(/\.md$/i, '')}]].`;
      const known2 = /<wissen[^>]*>\s*<notiz vault="[^"]*" pfad="([^"]*)"/.exec(text);
      if (known2) answer += ` Laut Wissen: [[${known2[1].replace(/\.md$/i, '')}]].`;
      const known = /Der Nutzer heißt (\w+)/.exec(sys)?.[1];
      if (known) answer += ` (Ich weiß: ${known})`;
      if (/\bdenk/i.test(text)) thought = 'Ich überlege kurz, was gemeint ist. ';
      // Live mode with a voice that follows a tone: the answer starts with the tone (split over two deltas).
      // "ton:…" in the question picks the tone (beta.5).
      if (sys.includes('Beginne jede Antwort mit einem Block <ton>')) answer = `<ton>${/ton:([^.?!]+)/.exec(text)?.[1].trim() ?? 'fröhlich, lebhaft'}</ton> ${answer}`;
      // Interactive views (2.20): only when the system prompt teaches them (the switches are on).
      if (/zeig-ansicht/.test(text) && sys.includes('## Interaktive Ansichten')) answer = `Hier ist ein Rechner:\n\n${MOCK_VIEW}\n\nViel Spaß.`;
      else if (/zeig-kaputt/.test(text) && sys.includes('## Interaktive Ansichten')) answer = 'Kaputt:\n\n```vault-ui\n{"title":"X","body":[{"type":"sliderr","var":"a"}]}\n```';
      else if (/zeig-daten/.test(text) && sys.includes('## Interaktive Ansichten')) answer = `Deine offenen Projekte:\n\n${mockDataView(/zeig-daten vault:(\S+)/.exec(text)?.[1])}`;
      else if (/zeig-route/.test(text) && sys.includes('## Interaktive Ansichten')) answer = `Deine Route:\n\n${mockRouteView(/luftlinie/.test(text))}`;
      else if (/zeig-lernen/.test(text) && sys.includes('## Interaktive Ansichten')) answer = `Zum Lernen:\n\n${mockLearn(/zeig-lernen bild:(\S+)/.exec(text)?.[1])}`;
      else if (/zeig-quizapp/.test(text) && sys.includes('## Mini-Apps')) answer = `Ein Quiz:\n\n${MOCK_QUIZ_APP}`;
      else if (/zeig-app/.test(text) && sys.includes('## Mini-Apps')) answer = `Eine Mini-App:\n\n${MOCK_APP}`;
      else if (/zeig-auto-app/.test(text) && sys.includes('## Mini-Apps')) answer = `Eine Mini-App:\n\n${MOCK_AUTO_APP}`;
      else if (/zeig-(ansicht|app|kaputt|daten|lernen|route)/.test(text)) answer = 'Ohne Ansichten.';
      // Link cards (2.24): "zeig-links" answers with a link alone in a paragraph per address and one in a list.
      if (/zeig-links/.test(text)) answer = `Das Video:\n\nhttps://www.youtube.com/watch?v=Jf4rN7aQx2E\n\nDie Seite:\n\nhttps://seite.linkmock.test/neu-aus-chat\n\n- https://seite.linkmock.test/quelle`;
    }
    // "langsam denk": the thoughts arrive slowly (tests see the thinking state), the answer at normal speed.
    const slowThought = !task && !!thought && /langsam denk/i.test(text);
    if (slowThought) thought += 'Zuerst prüfe ich die Frage, dann sammle ich passende Gedanken und ordne sie. '.repeat(4);
    const slow = !task && text.includes('langsam') && !slowThought;
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    let closed = false;
    res.on('close', () => (closed = true));
    const words = answer.split(/(?<= )/);
    // "stumm": not a word (like a dropped tool call).
    if (!task && /stumm/.test(text)) words.length = 0;
    // "zögerlich" (beta.4): 1.6 s before the first word.
    // "schweigsam" (beta.5): 3 s without any sign of life (a model busy with a tool, or a GPU that hangs).
    await new Promise((r) => setTimeout(r, task ? 0 : /schweigsam/.test(text) ? 3000 : /zögerlich/.test(text) ? 1600 : 400));
    for (const w of thought.split(/(?<= )/).filter(Boolean)) {
      if (closed) return;
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: w } }] })}\n\n`);
      await new Promise((r) => setTimeout(r, slowThought ? 80 : 60));
    }
    for (const w of slow ? [...words, ...Array(200).fill('weiter ')] : words) {
      if (closed) return;
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: w } }] })}\n\n`);
      await new Promise((r) => setTimeout(r, slow ? 100 : 15));
    }
    // "abgeschnitten": the answer ends at the token limit.
    const finish = !task && /abgeschnitten/.test(text) ? 'length' : 'stop';
    res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: finish }], usage: { prompt_tokens: 12, completion_tokens: words.length } })}\n\n`);
    res.write('data: [DONE]\n\n');
    res.end();
  });

  /* ---------------- ChatGPT plan ---------------- */
  // OpenAI's token endpoint takes forms (only the mock needs a parser for them).
  if (!api.hasContentTypeParser('application/x-www-form-urlencoded'))
    api.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, body, done) => done(null, Object.fromEntries(new URLSearchParams(body as string))));
  const codes = new Map<string, { nonce: string; clientId: string }>();
  const revokedTokens = new Set<string>();
  let refreshes = 0;
  /** Lifetime of issued access tokens (s); short ones make the server refresh on the next use. */
  let expiresIn = 3600;
  api.post<{ Body: { expiresIn?: number } }>('/_test/chatgpt/config', async (req) => {
    expiresIn = req.body?.expiresIn ?? 3600;
    return { refreshes };
  });
  api.get('/_test/chatgpt/.well-known/jwks.json', async () => ({ keys: [mockChatgptJwk] }));
  api.get<{ Querystring: Record<string, string> }>('/_test/chatgpt/api/accounts/authorize', async (req, reply) => {
    if (!UUID_V4_HOST_RE.test(req.query.ext_agent_host_id ?? '')) {
      return reply.code(400).send({ error: 'invalid_authorize_request', param: 'ext_agent_host_id' });
    }
    const code = `code-${Math.random().toString(36).slice(2)}`;
    const clientId = req.query.client_id === 'dynamic_agent_client' ? 'oaiapp_mock' : req.query.client_id;
    codes.set(code, { nonce: req.query.nonce ?? '', clientId });
    return { callback: `${req.query.redirect_uri}?code=${code}&state=${req.query.state}&client_id=${clientId}`, query: req.query };
  });
  api.post<{ Body: Record<string, string> }>('/_test/chatgpt/api/accounts/oauth/revoke', async (req) => {
    if (req.body?.token) revokedTokens.add(req.body.token);
    return { ok: true };
  });
  api.post<{ Body: Record<string, string> }>('/_test/chatgpt/api/accounts/oauth/token', async (req, reply) => {
    const b = req.body ?? {};
    const tokens = () => ({
      access_token: signMockJwt({ sub: 'user-mock', client_id: b.client_id, scope: 'resource.invoke chatgpt.tokens.use.direct' }),
      refresh_token: `refresh-${Math.random().toString(36).slice(2)}`,
      expires_in: expiresIn,
      scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct',
    });
    if (b.grant_type === 'refresh_token') {
      if (b.refresh_token === 'revoked' || revokedTokens.has(b.refresh_token)) return reply.code(400).send({ error: 'invalid_grant' });
      refreshes++;
      return tokens();
    }
    const entry = codes.get(b.code);
    if (!entry || b.client_id !== entry.clientId) return reply.code(400).send({ error: 'invalid_grant' });
    codes.delete(b.code);
    const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
    const iss = `${proto}://${req.headers.host}/api/v1/_test/chatgpt`;
    return {
      ...tokens(),
      id_token: signMockJwt({
        iss,
        aud: b.client_id,
        sub: 'user-mock',
        email: 'mock@example.com',
        nonce: entry.nonce,
        exp: Math.floor(Date.now() / 1000) + 3600,
      }),
    };
  });
  api.get('/_test/chatgpt/v1/models', async () => ({
    models: [
      { slug: 'gpt-mock', display_name: 'GPT Mock', visibility: 'list' },
      { slug: 'gpt-hidden', display_name: 'Versteckt', visibility: 'hide' },
    ],
  }));
  let lastImageTool: unknown = null;
  api.get('/_test/chatgpt/last-image', async () => ({ last: lastImageTool }));
  api.post('/_test/chatgpt/v1/responses', async (req, reply) => {
    const body = req.body as { input: { role: string; content: { type: string; text?: string }[] }[]; instructions?: string; store?: boolean; stream?: boolean; tools?: { type: string }[]; tool_choice?: unknown; model?: string };
    const q = body.input.filter((m) => m.role === 'user').at(-1)?.content.map((c) => c.text ?? '').join(' ') ?? '';
    if (body.store !== false || body.stream !== true) return reply.code(400).send({ error: { code: 'subscription_sharing_unsupported_capability', message: 'store/stream' } });
    if (/\blimit\b/i.test(q)) return reply.code(429).send({ error: { code: 'subscription_sharing_usage_limit_exceeded', message: 'Usage limit reached' } });
    // The image tool of the Responses API (2.17.0): partial pictures, then the output item with the picture.
    const imageTool = body.tools?.find((t) => t.type === 'image_generation');
    if (imageTool) {
      lastImageTool = { model: body.model, tool: imageTool, toolChoice: body.tool_choice, inputs: body.input.at(-1)?.content.map((c) => c.type) };
      if (/kein-werkzeug/i.test(q)) return reply.code(400).send({ error: { code: 'unsupported_tool', message: 'Tool image_generation is not supported' } });
      const sharp = (await import('sharp')).default;
      const png = (w: number, h: number) => sharp({ create: { width: w, height: h, channels: 3, background: '#5c946e' } }).png().toBuffer();
      const m = /^(\d+)x(\d+)$/.exec(String((imageTool as { size?: string }).size ?? ''));
      reply.hijack();
      const res = reply.raw;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const send = (type: string, data: Record<string, unknown>) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      send('response.created', { response: { id: 'resp_img' } });
      send('response.image_generation_call.partial_image', { item_id: 'ig_1', output_index: 0, partial_image_index: 0, partial_image_b64: (await png(32, 32)).toString('base64') });
      send('response.output_item.done', { output_index: 0, item: { id: 'ig_1', type: 'image_generation_call', status: 'completed', result: (await png(m ? Number(m[1]) : 1024, m ? Number(m[2]) : 1024)).toString('base64'), revised_prompt: `Überarbeitet: ${q.trim()}` } });
      send('response.completed', { response: { id: 'resp_img', usage: { input_tokens: 10, output_tokens: 0 } } });
      res.end();
      return reply;
    }
    const sys = body.instructions ?? '';
    const answer = sys.includes('Titel für Chats') ? 'Mock Titel' : sys.includes('Folgefragen vor') ? '{"fragen": ["Eins?", "Zwei?", "Drei?"]}' : sys.includes('Gedächtnis') ? '{"neu": []}' : `ChatGPT sagt: ${q.trim()}`;
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const send = (type: string, data: Record<string, unknown>) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    send('response.created', { response: { id: 'resp_mock' } });
    for (const w of answer.split(/(?<= )/)) {
      send('response.output_text.delta', { delta: w });
      await new Promise((r) => setTimeout(r, 10));
    }
    send('response.completed', { response: { id: 'resp_mock', usage: { input_tokens: 21, output_tokens: answer.split(' ').length } } });
    res.end();
  });
}

/** Newest Claude Code version of the fake registry (tests raise it to see "update available"). */
let mockClaudeVersion = '2.1.300';

/**
 * A fake `claude` (Node script) that behaves like Claude Code where the server needs it: `--version`,
 * `auth login` (prints the address, accepts the code "mock-code"), `auth status --json`, `auth logout` and
 * `-p` with stream-json in and out. Questions with "limit" end in the plan limit, "langsam" streams slowly,
 * "umgebung" answers with the names of its environment variables, "email" with the account address it would have in its context. The last call's arguments land in
 * `$CLAUDE_CONFIG_DIR/.mock-last.json`.
 * With the server's MCP bridge (2.16.0, `--mcp-config` with an SDK server) it asks the server like the real CLI does
 * (`mcp_message`: initialize, tools/list, tools/call) and runs its own tool loop: "ruf <name> {json}" calls that tool
 * ("; ruf …" one turn each, "rufe-zugleich" all in one turn, "zwischentext" a line of text before each call, else a
 * thought), "werkzeug" searches with web_search while thinking ("werkzeug mehr": twice), then it answers with the
 * results. The tool results land in `.mock-tools.json`.
 */
export const FAKE_CLAUDE = String.raw`#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const VERSION = '__VERSION__';
const args = process.argv.slice(2);
const dir = process.env.CLAUDE_CONFIG_DIR || process.env.HOME || '.';
const loginFile = path.join(dir, '.mock-login.json');
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MODELS = [
  { value: 'default', displayName: 'Default (recommended)', description: 'Opus 5.5' },
  { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
  { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high'] },
  { value: 'haiku', resolvedModel: 'claude-haiku-5-5', displayName: 'Haiku', supportsEffort: false },
  { value: 'fable', resolvedModel: 'claude-fable-5-1', displayName: 'Fable', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high'] },
  { value: 'claude-opus-4-8', displayName: 'Opus 4.8', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'max'] },
];
(async () => {
  if (args[0] === '--version') { console.log(VERSION + ' (Claude Code)'); return; }
  if (args[0] === '--help') { console.log('Usage: claude [options]\n  --safe-mode   Start with all customizations disabled\n  --restricted  Restricted mode\n  --system-prompt-file <file>  System prompt from a file'); return; }
  if (args[0] === 'auth' && args[1] === 'login') {
    process.stdout.write('Opening browser to sign in…\nIf the browser didn\'t open, visit: https://claude.com/cai/oauth/authorize?code=true&client_id=mock&state=s1\nPaste code here if prompted > ');
    let buf = '';
    process.stdin.on('data', (c) => {
      buf += c;
      if (!buf.includes('\n')) return;
      const code = buf.trim();
      if (code === 'mock-code') { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(loginFile, JSON.stringify({ email: 'claude@example.com', plan: 'max' })); fs.writeFileSync(path.join(dir, '.claude.json'), JSON.stringify({ userID: 'mock', oauthAccount: { accountUuid: 'acc-1', emailAddress: 'claude@example.com', organizationUuid: 'org-1' } })); console.log('\nLogin successful.'); process.exit(0); }
      console.log('\nOAuth error: Invalid code'); process.exit(1);
    });
    return;
  }
  if (args[0] === 'auth' && args[1] === 'status') {
    const on = fs.existsSync(loginFile);
    const info = on ? JSON.parse(fs.readFileSync(loginFile, 'utf8')) : {};
    console.log(JSON.stringify({ loggedIn: on, authMethod: on ? 'claude.ai' : 'none', email: info.email, subscriptionType: info.plan }, null, 2));
    process.exit(on ? 0 : 1);
  }
  if (args[0] === 'auth' && args[1] === 'logout') { fs.rmSync(loginFile, { force: true }); console.log('Logged out.'); return; }
  if (args[0] === '-p') {
    fs.mkdirSync(dir, { recursive: true });
    // Control requests (as the Agent SDK sends them) are answered right away; a user message starts the answer.
    const control = (msg) => {
      const id = msg.request_id;
      const sub = msg.request && msg.request.subtype;
      const ok = (response) => out({ type: 'control_response', response: { subtype: 'success', request_id: id, response } });
      const fail = (error) => out({ type: 'control_response', response: { subtype: 'error', request_id: id, error } });
      fs.writeFileSync(path.join(dir, '.mock-control.json'), JSON.stringify({ args, env: Object.keys(process.env), subtype: sub }));
      if (sub === 'initialize') return ok({ commands: [], models: MODELS });
      if (!fs.existsSync(loginFile)) return fail('Not logged in · Please run /login');
      if (sub === 'list_models') return ok({ models: MODELS });
      if (sub === 'get_usage') {
        const at = (h) => new Date(Date.now() + h * 3600e3).toISOString();
        return ok({ rate_limits_available: true, subscription_type: 'max', rate_limits: { five_hour: { utilization: 37, resets_at: at(2) }, seven_day: { utilization: 12.5, resets_at: at(100) }, seven_day_opus: { utilization: 4, resets_at: at(100) } } });
      }
      fail('Unsupported control request subtype: ' + sub);
    };
    // stdin stays readable the whole time: control requests, answers to ours (the bridge) and the question.
    const pending = new Map();
    let gotInput;
    const inputReady = new Promise((r) => (gotInput = r));
    let ended = false;
    const rl = require('readline').createInterface({ input: process.stdin });
    rl.on('line', (line) => {
      if (!line.trim()) return;
      const msg = JSON.parse(line);
      if (msg.type === 'control_request') control(msg);
      else if (msg.type === 'control_response') { const p = pending.get(msg.response && msg.response.request_id); if (p) { pending.delete(msg.response.request_id); p(msg.response); } }
      else if (msg.type === 'user') gotInput(msg);
    });
    rl.on('close', () => { ended = true; gotInput(null); });
    let seq = 0;
    const ask = (message) => new Promise((resolve) => {
      const id = 'req-' + (++seq);
      pending.set(id, (r) => resolve(r.response && r.response.mcp_response));
      out({ type: 'control_request', request_id: id, request: { subtype: 'mcp_message', server_name: 'vault', message } });
    });
    const input = await inputReady;
    if (!input) return;
    const mcpArg = args.includes('--mcp-config') ? JSON.parse(args[args.indexOf('--mcp-config') + 1]) : null;
    const bridge = mcpArg && mcpArg.mcpServers && mcpArg.mcpServers.vault && mcpArg.mcpServers.vault.type === 'sdk';
    let bridgeTools = [];
    if (bridge) {
      await ask({ method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'claude-code', version: VERSION } }, jsonrpc: '2.0', id: 0 });
      await ask({ jsonrpc: '2.0', method: 'notifications/initialized' });
      const listed = await ask({ method: 'tools/list', jsonrpc: '2.0', id: 1 });
      bridgeTools = (listed && listed.result && listed.result.tools) || [];
    }
    const promptFile = args.includes('--system-prompt-file') ? args[args.indexOf('--system-prompt-file') + 1] : null;
    const system = promptFile ? fs.readFileSync(promptFile, 'utf8') : args.includes('--system-prompt') ? args[args.indexOf('--system-prompt') + 1] : null;
    fs.writeFileSync(path.join(dir, '.mock-last.json'), JSON.stringify({ args, system, env: Object.keys(process.env), maxOutput: process.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS, cwd: process.cwd() }));
    const text = input.message.content.filter((b) => b.type === 'text').map((b) => b.text).join(' ');
    const images = input.message.content.filter((b) => b.type === 'image').length;
    const model = args[args.indexOf('--model') + 1];
    out({ type: 'system', subtype: 'init', model, tools: bridgeTools.map((t) => 'mcp__vault__' + t.name), mcp_servers: bridge ? [{ name: 'vault', status: 'connected', source: 'sdk' }] : [] });
    if (!fs.existsSync(loginFile)) {
      out({ type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text: 'Not logged in · Please run /login' }] } });
      out({ type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login' });
      process.exit(1);
    }
    // As the real CLI reports it: the limiting window at the top (without a share far from the limit), both in unifiedWindows.
    const reset = Math.floor(Date.now() / 1000) + 3600;
    out({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour', resetsAt: reset, isUsingOverage: false, unifiedWindows: { five_hour: { utilization: 0.42, resetsAt: reset }, seven_day: { utilization: 0.13, resetsAt: reset + 5 * 86400 } } } });
    // A line, then more that never comes: the reader has to stop it.
    if (/erste-zeile/.test(text)) {
      fs.writeFileSync(path.join(dir, '.mock-pid'), String(process.pid));
      out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Erste Zeile\nzweite' } } });
      setInterval(() => {}, 1000);
      await new Promise(() => {});
    }
    // A process that never answers (a stop must end it); its id in a file for the test.
    if (/haengt-fest/.test(text)) {
      fs.writeFileSync(path.join(dir, '.mock-pid'), String(process.pid));
      setInterval(() => {}, 1000);
      await new Promise(() => {});
    }
    // As the real CLI reports an answer cut off by its output limit: made-up text, "success".
    if (/synthetischer-fehler/.test(text)) {
      const said = "API Error: Claude's response exceeded the 48 output token maximum. To configure this behavior, set the CLAUDE_CODE_MAX_OUTPUT_TOKENS environment variable.";
      out({ type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text: said }] } });
      out({ type: 'result', subtype: 'success', is_error: false, result: said });
      rl.close();
      return;
    }
    if (/limit/i.test(text)) {
      out({ type: 'result', subtype: 'success', is_error: true, result: "You've hit your limit · resets 6pm" });
      process.exit(1);
    }
    const effort = args.includes('--effort') ? args[args.indexOf('--effort') + 1] : '';
    const question = text.split('\n').filter(Boolean).pop() || '';
    // Like the real API: without requested summaries the thoughts are left out (an empty thinking block).
    const summaries = args.includes('--settings') && /showThinkingSummaries"?\s*:\s*true/.test(args[args.indexOf('--settings') + 1]);
    const thinks = effort === 'high' || effort === 'xhigh' || effort === 'max';
    const thoughts = /langsam/i.test(question) ? ['Ich überlege, ', 'was gefragt ist. ', 'Dann prüfe ich ', 'die Antwort ', 'noch einmal.'] : ['Ich denke nach.'];
    // "gedankenblock": the thoughts only come in the complete message (no partial messages).
    const inBlock = /gedankenblock/i.test(question);
    if (thinks && summaries && !inBlock) {
      for (const piece of thoughts) {
        out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: piece } } });
        if (/langsam/i.test(question)) await sleep(400);
      }
    }
    if (thinks && summaries && inBlock) out({ type: 'assistant', message: { model, content: [{ type: 'thinking', thinking: thoughts.join(''), signature: 's' }] } });
    // The tool loop through the bridge: one assistant message per turn with its tool_use blocks, then the calls.
    const userText = text.includes("The user's new message:\n") ? text.split("The user's new message:\n").pop() : text;
    const toolResults = [];
    let toolAnswer = null;
    // Goals (2.22): the goal block decides – "ziel-erreicht" calls goal_complete, "ziel-blockiert" goal_blocked,
    // "ziel-runde" goal_complete only in turn 3; else "Arbeite am Ziel (Runde n von m)".
    const goalSys = /Aktives Ziel des Nutzers/.test((system || '') + text) ? (system || '') + '\n' + text : '';
    const goalTool = !goalSys ? null : /ziel-blockiert/.test(goalSys) ? 'goal_blocked' : /ziel-erreicht/.test(goalSys) || (/ziel-runde/.test(goalSys) && /Runde 3 von/.test(goalSys)) ? 'goal_complete' : null;
    const goalName = goalTool && bridgeTools.map((t) => t.name).find((n) => n === goalTool || n.endsWith(goalTool));
    let goalAnswer = null;
    // 2.24: the progress note first (not with "ziel-leer").
    const progressName = goalSys && !/ziel-leer/.test(goalSys) && bridgeTools.map((t) => t.name).find((n) => n === 'goal_progress' || n.endsWith('goal_progress'));
    if (progressName) {
      const round = (/Runde (\d+) von \d+/.exec(goalSys) || [])[1] || '?';
      const progressArgs = { done: ['Schritt ' + round + ' erledigt'], open: goalTool ? [] : ['Weitere Schritte'], next: goalTool ? 'Abschließen' : 'Schritt ' + (Number(round) + 1) };
      out({ type: 'assistant', message: { id: 'msg_progress', model, content: [{ type: 'tool_use', id: 'toolu_progress', name: 'mcp__vault__' + progressName, input: progressArgs }] } });
      const r = await ask({ method: 'tools/call', params: { name: progressName, arguments: progressArgs }, jsonrpc: '2.0', id: 89 });
      out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_progress', content: (r && r.result && r.result.content) || [] }] } });
    }
    if (goalName) {
      const goalArgs = goalTool === 'goal_complete' ? { summary: 'Ziel erreicht (Mock)' } : { reason: 'Brauche Zugang (Mock)' };
      out({ type: 'assistant', message: { id: 'msg_goal', model, content: [{ type: 'tool_use', id: 'toolu_goal', name: 'mcp__vault__' + goalName, input: goalArgs }] } });
      const r = await ask({ method: 'tools/call', params: { name: goalName, arguments: goalArgs }, jsonrpc: '2.0', id: 90 });
      out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_goal', content: (r && r.result && r.result.content) || [] }] } });
      goalAnswer = 'Ziel gemeldet: ' + goalTool;
    } else if (goalSys) goalAnswer = 'Arbeite am Ziel (' + ((/Runde \d+ von \d+/.exec(goalSys) || ['?'])[0]) + ')';
    if (bridgeTools.length && (/\bruf [\w-]+/.test(userText) || /werkzeug/.test(userText))) {
      const names = bridgeTools.map((t) => t.name);
      const pick = (part) => names.find((n) => n === part) || names.find((n) => n.endsWith(part)) || part;
      let turns;
      if (/\bruf [\w-]+/.test(userText)) {
        const wanted = [...userText.matchAll(/\bruf ([\w-]+)(?: (\{[^}]*\}|json<<<[\s\S]*?>>>|(?:bash)?<<<[\s\S]*?>>>))?/g)].map((m) => {
          const raw = m[2] || '{}';
          const code = /^(bash|json)?<<<([\s\S]*)>>>$/.exec(raw);
          const argsOf = code ? (code[1] === 'json' ? JSON.parse(code[2]) : { language: code[1] ? 'bash' : 'python', code: code[2] }) : JSON.parse(raw);
          return { name: pick(m[1]), args: argsOf };
        });
        turns = /rufe-zugleich/.test(userText) ? [wanted] : wanted.map((w) => [w]);
      } else {
        turns = [[{ name: pick('web_search'), args: { query: 'mock suche' } }]];
        if (/werkzeug mehr/.test(userText)) turns.push([{ name: pick('web_search'), args: { query: 'mehr dazu' } }]);
      }
      const maxTurns = args.includes('--max-turns') ? Number(args[args.indexOf('--max-turns') + 1]) : 99;
      for (let t = 0; t < turns.length; t++) {
        if (t >= maxTurns) { out({ type: 'result', subtype: 'error_max_turns', is_error: true, result: 'Reached maximum number of turns (' + maxTurns + ')' }); rl.close(); return; }
        const calls = turns[t];
        const before = /zwischentext/.test(userText) ? (calls[0].name.endsWith('web_search') ? 'Ich schaue kurz nach.' : 'Ich rufe ' + calls.map((c) => c.name).join(' und ') + ' auf.') : null;
        const thought = calls[0].name.endsWith('web_search') ? 'Ich suche nach ' + calls[0].args.query + '. ' : 'Ich rufe ' + calls.map((c) => c.name).join(' und ') + ' auf. ';
        if (before) out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: before } } });
        else out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: thought } } });
        const mid = 'msg_tool_' + t;
        // "assistant-spaet": the complete message only after its calls; the stream announces them (order not guaranteed).
        const late = /assistant-spaet/.test(userText);
        if (late) {
          out({ type: 'stream_event', event: { type: 'message_start', message: { id: mid, model } } });
          out({ type: 'stream_event', event: { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_' + t + '_0', name: 'mcp__vault__' + calls[0].name, input: {} } } });
        }
        const whole = () => out({ type: 'assistant', message: { id: mid, model, content: [before ? { type: 'text', text: before } : { type: 'thinking', thinking: thought, signature: 's' }, ...calls.map((c, i) => ({ type: 'tool_use', id: 'toolu_' + t + '_' + i, name: 'mcp__vault__' + c.name, input: c.args }))] } });
        if (!late) whole();
        for (const [i, c] of calls.entries()) {
          const r = await ask({ method: 'tools/call', params: { name: c.name, arguments: c.args }, jsonrpc: '2.0', id: 10 + toolResults.length });
          const res = r && r.result ? r.result : { content: [{ type: 'text', text: 'Fehler: ' + JSON.stringify(r && r.error) }], isError: true };
          toolResults.push({ name: c.name, text: (res.content || []).map((b) => b.text || '').join(''), isError: !!res.isError });
          out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_' + t + '_' + i, content: res.content }] } });
        }
        if (late) whole();
        // "wiederhole": like a model that follows the note on a call over the turn's limit (B-21).
        if (/wiederhole/.test(userText)) {
          const again = calls.filter((_, i) => /nächsten Schritt/.test(toolResults[toolResults.length - calls.length + i].text));
          if (again.length) turns.splice(t + 1, 0, again);
        }
      }
      fs.writeFileSync(path.join(dir, '.mock-tools.json'), JSON.stringify(toolResults));
      if (/\bruf [\w-]+/.test(userText)) toolAnswer = 'Werkzeug-Antwort: ' + toolResults.map((r) => r.text.replace(/\s+/g, ' ').slice(0, 3000)).join(' | ');
      else {
        const cited = [...new Set(toolResults.map((r) => r.text).join(' ').match(/<quelle nr="\d+"/g) || [])].map((m) => '[' + /\d+/.exec(m)[0] + ']').join('');
        toolAnswer = ('Antwort mit Werkzeug: ' + question + ' ' + cited).trim();
        if (/zwischentext/.test(userText)) out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Die Quellen passen. ' } } });
      }
    }
    // Like the real CLI: the account's e-mail from .claude.json goes into the model's context ("userEmail").
    const account = (() => { try { return JSON.parse(fs.readFileSync(path.join(dir, '.claude.json'), 'utf8')).oauthAccount || {}; } catch { return {}; } })();
    const answer = toolAnswer !== null ? toolAnswer : goalAnswer !== null ? goalAnswer : /umgebung/i.test(question) ? 'Umgebung: ' + Object.keys(process.env).sort().join(',') : /e-?mail/i.test(question) ? 'E-Mail im Kontext: ' + (account.emailAddress || 'keine') : 'Claude sagt (' + model + '): ' + question + (images ? ' [' + images + ' Bild]' : '');
    const words = answer.split(' ');
    for (let i = 0; i < words.length; i++) {
      out({ type: 'stream_event', event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: (i ? ' ' : '') + words[i] } } });
      if (/langsam/i.test(question)) await sleep(200);
    }
    out({ type: 'assistant', message: { model, content: [{ type: 'text', text: answer }] } });
    out({ type: 'stream_event', event: { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: words.length + 7 } } });
    // "modelusage": the result names its output tokens only per model (as some versions do).
    const usage = /modelusage/i.test(question) ? { input_tokens: 12, cache_read_input_tokens: 3 } : { input_tokens: 12, cache_read_input_tokens: 3, output_tokens: words.length };
    out({ type: 'result', subtype: 'success', is_error: false, result: answer, usage, modelUsage: /meldet-fenster/.test(text) ? { [model]: { outputTokens: 42, contextWindow: 1000 } } : /modelusage/i.test(question) ? { [model]: { outputTokens: 42 } } : undefined });
    // Like the real CLI in stream-json mode: done once stdin closes (the server closes it after the result).
    if (!ended) await new Promise((r) => rl.on('close', r));
    return;
  }
  console.error('unknown command: ' + args.join(' '));
  process.exit(2);
})();
`;

/** Installer of the end-to-end tests: writes the fake CLI in place of `npm install`. */
export const fakeClaudeInstaller: ClaudeInstaller = async (prefix, version) => {
  const bin = path.join(prefix, 'node_modules', '.bin');
  fs.mkdirSync(bin, { recursive: true });
  await new Promise((r) => setTimeout(r, 300));
  const safe = /^[\w.-]{1,40}$/.test(version) ? version : '0.0.0';
  fs.writeFileSync(path.join(bin, 'claude'), FAKE_CLAUDE.replace('__VERSION__', safe), { mode: 0o755 });
};
