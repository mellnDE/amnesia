// Realistic Claude.ai data exports for import tests (2.25, W1-11): conversations.json with chat_messages, content
// blocks (text, thinking, tool_use, tool_result), attachments with extracted_content and files. Deterministic (seeded).
//
// As a script: node apps/server/test/fixtures/claude-export.mjs <out.zip|out.json> [messages=2000] [chats=3]
//   e.g. node apps/server/test/fixtures/claude-export.mjs /tmp/claude-big.zip 2000 3
import fs from 'node:fs';
import { zipSync, strToU8 } from 'fflate';

function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 0x100000000);
}

const WORDS = 'der die das und mit für eine einen Garten Regentonne Fallrohr Filter Wasser Holz Lasur Öl Schutz Beet Pflanze Boden Kompost Erde schnell langsam immer Fehler Server Datenbank Abfrage Index Funktion Rückgabe Wert Liste Schleife Zeile Datei Ordner Notiz Vault Suche'.split(' ');
const words = (r, n) => Array.from({ length: n }, () => WORDS[Math.floor(r() * WORDS.length)]).join(' ');
const uuid = (r) => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, () => Math.floor(r() * 16).toString(16));

/** Paragraphs of prose, some lists and a code block: about `chars` characters. */
function longText(r, chars) {
  const out = [];
  let n = 0;
  while (n < chars) {
    const kind = r();
    let p;
    if (kind < 0.15) p = Array.from({ length: 4 }, () => `- ${words(r, 8)}`).join('\n');
    else if (kind < 0.25) p = '```ts\n' + Array.from({ length: 8 }, (_, i) => `const v${i} = ${JSON.stringify(words(r, 3))};`).join('\n') + '\n```';
    else p = words(r, 40 + Math.floor(r() * 60)) + '.';
    out.push(p);
    n += p.length + 2;
  }
  return out.join('\n\n');
}

/**
 * One Claude conversation in the shape of the export: `messages` messages alternating human/assistant,
 * answers of about `answerChars` characters, every `toolEvery`-th answer with tool_use/tool_result blocks.
 */
export function claudeConversation({ id = 'big', messages = 2000, answerChars = 1500, toolEvery = 5, thinking = true, attachEvery = 50, seed = 1, start = Date.UTC(2025, 0, 1) } = {}) {
  const r = rng(seed);
  const t = (i) => new Date(start + i * 60_000).toISOString().replace('Z', '000+00:00');
  const chat_messages = [];
  for (let i = 0; i < messages; i++) {
    const human = i % 2 === 0;
    const at = t(i);
    const content = [];
    let text;
    if (human) {
      text = `Frage ${i / 2 + 1}: ${words(r, 12 + Math.floor(r() * 30))}?`;
      content.push({ start_timestamp: at, stop_timestamp: at, type: 'text', text, citations: [] });
    } else {
      text = longText(r, answerChars);
      if (thinking) content.push({ start_timestamp: at, stop_timestamp: at, type: 'thinking', thinking: words(r, 60), summaries: [{ summary: words(r, 6) }], cut_off: false });
      if (toolEvery && (i >> 1) % toolEvery === 0) {
        const code = longText(r, 800);
        content.push({ start_timestamp: at, stop_timestamp: at, type: 'tool_use', name: 'artifacts', input: { id: `art-${i}`, type: 'application/vnd.ant.code', title: words(r, 3), command: 'create', content: code, language: 'typescript' }, message: 'artifacts', integration_name: null, integration_icon_url: null, context: null, display_content: null });
        content.push({ start_timestamp: at, stop_timestamp: at, type: 'tool_result', name: 'artifacts', content: [{ type: 'text', text: 'OK', uuid: uuid(r) }], is_error: false, message: null, display_content: null });
        content.push({ start_timestamp: at, stop_timestamp: at, type: 'tool_use', name: 'web_search', input: { query: words(r, 4) }, message: 'Searching the web' });
        content.push({ start_timestamp: at, stop_timestamp: at, type: 'tool_result', name: 'web_search', content: Array.from({ length: 5 }, () => ({ type: 'knowledge', title: words(r, 5), url: 'https://example.com/' + uuid(r), metadata: { type: 'webpage_metadata', site_domain: 'example.com' }, is_missing: false, text: words(r, 80) })), is_error: false });
      }
      content.push({ start_timestamp: at, stop_timestamp: at, type: 'text', text, citations: [] });
    }
    const attachments = human && attachEvery && (i >> 1) % attachEvery === 0 ? [{ file_name: `notizen-${i}.txt`, file_size: 4000, file_type: 'txt', extracted_content: longText(r, 4000) }] : [];
    const files = human && attachEvery && (i >> 1) % attachEvery === 1 ? [{ file_name: `bild-${i}.png` }] : [];
    chat_messages.push({ uuid: uuid(r), text, content, sender: human ? 'human' : 'assistant', created_at: at, updated_at: at, attachments, files });
  }
  return { uuid: id, name: `Großer Chat ${id}`, summary: '', created_at: t(0), updated_at: t(messages), account: { uuid: 'acc-1' }, chat_messages };
}

/** The "simple" shape of W1-11: question/answer pairs with only sender/text (no content blocks), short texts. */
export function claudeSimple({ id = 'simple', pairs = 30 } = {}) {
  const chat_messages = [];
  for (let i = 0; i < pairs; i++) {
    chat_messages.push({ sender: 'human', text: `Frage ${i + 1}` });
    chat_messages.push({ sender: 'assistant', text: `Antwort ${i + 1}` });
  }
  return { uuid: id, name: `Chat ${id}`, chat_messages };
}

export function claudeExport(conversations, { zip = true } = {}) {
  const json = strToU8(JSON.stringify(conversations));
  return zip ? zipSync({ 'conversations.json': json, 'users.json': strToU8('[]'), 'projects.json': strToU8('[]') }) : json;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const out = process.argv[2];
  if (!out) {
    console.error('usage: node apps/server/test/fixtures/claude-export.mjs <out.zip|out.json> [messages] [chats]');
    process.exit(1);
  }
  const messages = Number(process.argv[3] ?? 2000);
  const chats = Number(process.argv[4] ?? 3);
  const convs = [...Array.from({ length: chats }, (_, i) => claudeConversation({ id: `big-${i}`, messages, seed: i + 1 })), claudeSimple({ pairs: 200 })];
  const data = claudeExport(convs, { zip: out.endsWith('.zip') });
  fs.writeFileSync(out, data);
  console.log(`${out}: ${(data.length / 1024 / 1024).toFixed(1)} MB, ${convs.length} chats`);
}
