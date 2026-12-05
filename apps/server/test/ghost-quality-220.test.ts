import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GHOST_CONTEXT_CHARS, GHOST_MAX_CHARS } from '@vault/shared';
import { cleanGhostText, ghostAnchor, ghostCompletion, ghostEnough, ghostInput, ghostPrompt } from '../src/services/ai/ghost-text.js';
import { streamChat, type ConnectionConfig, type ProviderEvent } from '../src/services/ai/providers.js';

// 2.20: writing suggestions "still suggest nonsense" – words glued to the text ("Mütze undHandschuhe"), the end of the
// text repeated, several sentences, a new list item on the line, emphasis, "Anfang:" from the prompt. Measured with
// real models (Haiku, qwen3.5:9b, qwen3.8-27b, ministral-3); these are the shapes of their answers.

describe('the chat prompt asks for the last words first', () => {
  it('takes the last up to three words of the line, at most 40 characters', () => {
    expect(ghostAnchor('# T\n\nEs hat leicht genieselt und')).toBe('leicht genieselt und');
    expect(ghostAnchor('- Mütze und')).toBe('- Mütze und');
    expect(ghostAnchor('Wir fahren nach ')).toBe('Wir fahren nach ');
    expect(ghostAnchor('Satz.\nZwei')).toBe('Zwei');
    expect(ghostAnchor('a\n')).toBe('');
    expect(ghostAnchor('x'.repeat(100)).length).toBe(40);
    expect(ghostAnchor(`Ein ${'langes'.repeat(10)} Wort`)).toBe('Wort');
  });

  it('puts them after the data block; the prompt asks to start with them', () => {
    const input = ghostInput('Packliste', '## Kleidung\n- Regenjacke\n- Mütze und');
    expect(input.endsWith('</text>\n</data>\nStart with: - Mütze und')).toBe(true);
    expect(ghostPrompt()).toContain('must start with exactly the words given after "Start with:"');
    // The test mock and the E2E mock know the prompt by its first sentence.
    expect(ghostPrompt().startsWith('You are the autocomplete of a note editor')).toBe(true);
  });

  it('starts a text cut to the context at a line', () => {
    const before = `${'Zeile mit Text\n'.repeat(200)}Ende`;
    const input = ghostInput('T', before);
    expect(input).toContain('<text>\nZeile mit Text\n');
    expect(input.length).toBeLessThan(GHOST_CONTEXT_CHARS + 200);
  });
});

describe('a chat answer is cleaned to the continuation (2.20)', () => {
  const cases: [string, string, string][] = [
    // The repeated end goes, the model's own space stays.
    ['leicht genieselt und die Luft war frisch.', 'Es hat leicht genieselt und', ' die Luft war frisch.'],
    ['- Mütze und Handschuhe', '- Regenjacke\n- Mütze und', ' Handschuhe'],
    ['dem Zug nach Berlin.', 'Morgen fahren wir mit dem Zug nach ', 'Berlin.'],
    // The rest of an unfinished word.
    ['eine neue Bohrmaschine.', 'Schrauben, Dübel und eine neue Bohrmasch', 'ine.'],
    ['und Schal', 'Mütze u', 'nd Schal'],
    // Without the repetition: a new word gets a space (models leave it out).
    ['Handschuhe', '- Mütze und', ' Handschuhe'],
    ['die Umzugskartons besorgen.', 'Als Nächstes müssen wir', ' die Umzugskartons besorgen.'],
    // Inside a word of the text it is no repetition.
    ['e trinken', 'Kaffee', ' e trinken'],
    // The prompt's label, emphasis the note does not use.
    ['Anfang: castle, which was beautifully perched on a hill.', 'up to the castle, which was', ' beautifully perched on a hill.'],
    ['Winterreifen beim Autohaus **wechseln lassen**', '- [ ] Winterreifen beim Autohaus', ' wechseln lassen'],
    // Up to the end of the first sentence; abbreviations, numbers and a small letter after a full stop end none.
    ['glasig dünsten. Dann den Kürbis dazugeben.', 'in etwas Öl glasig', ' dünsten.'],
    ['prüfen lassen und ggf. bestellen', 'beim Autohaus', ' prüfen lassen und ggf. bestellen'],
    ['ist es z. B. Kies. Danach', 'Unten', ' ist es z. B. Kies.'],
    ['am 30. September. Und', 'Kündigung', ' am 30. September.'],
    ['geht es? Ja.', 'Wie', ' geht es?'],
  ];
  it.each(cases)('%j after %j', (out, before, want) => {
    expect(cleanGhostText(out, before)).toBe(want);
  });

  it('drops a new list item on a line that has text, a garbled repetition and the bare start', () => {
    expect(cleanGhostText(' - [ ] Termin beim Zahnarzt vereinbaren', '- [x] Steuer\n- [ ] Winterreifen beim Autohaus')).toBe('');
    expect(cleanGhostText('- die Nutzung von Handys', '- Handyregel: Die Schule möchte, dass')).toBe('');
    expect(cleanGhostText('es hilft nicht, weil die Felge verbogen ist.', 'Ich habe die Speichen nachgezogen, aber es hilft nicht.')).toBe('');
    expect(cleanGhostText('castle, which was', 'up to the castle, which was')).toBe('');
    // A line with only the start of an item may get one (the editor asks there only after text, though).
    expect(cleanGhostText('Mehl', '- ')).toBe('Mehl');
  });

  it('still drops a chat answer after the repeated start', () => {
    expect(cleanGhostText('Gerne! Hier ist die Fortsetzung:', 'Die Zwiebel in Öl glasig')).toBe('');
    expect(cleanGhostText('Öl glasig Hier ist eine mögliche Fortsetzung', 'Die Zwiebel in Öl glasig')).toBe('');
  });

  it('keeps at most GHOST_MAX_CHARS, cut at a word', () => {
    const r = cleanGhostText(`und ${'langes Wort '.repeat(30)}`, 'Text und');
    expect(r.length).toBeLessThanOrEqual(GHOST_MAX_CHARS);
    expect(r.startsWith(' langes')).toBe(true);
    expect(r.endsWith(' ')).toBe(false);
  });
});

describe('a plain completion (local Ollama)', () => {
  it('leads with the title as a heading unless the text has one or frontmatter; no space at the end', () => {
    expect(ghostCompletion('Umzug', 'Wir ziehen um nach ')).toEqual({ prompt: '# Umzug\n\nWir ziehen um nach', stop: ['\n'] });
    expect(ghostCompletion('Umzug', '# Umzug\n\nText').prompt).toBe('# Umzug\n\nText');
    expect(ghostCompletion('Buch', '---\ntags: [a]\n---\nText').prompt.startsWith('---\n')).toBe(true);
    expect(ghostCompletion('T\nX', 'Text').prompt.startsWith('# T X\n\n')).toBe(true);
  });

  it('keeps its spaces and questions, ends with the line and the first sentence', () => {
    expect(cleanGhostText(' die Luft war frisch. Danach gingen wir heim.', 'genieselt und', 'completion')).toBe(' die Luft war frisch.');
    expect(cleanGhostText(' Berlin.', 'nach ', 'completion')).toBe('Berlin.');
    expect(cleanGhostText('ine.', 'Bohrmasch', 'completion')).toBe('ine.');
    expect(cleanGhostText(' Was kann ich tun?', 'Es hilft nicht.', 'completion')).toBe(' Was kann ich tun?');
    expect(cleanGhostText('\nNeuer Absatz', 'Ende.', 'completion')).toBe('');
    expect(cleanGhostText('<think>x</think> weiter', 'Text', 'completion')).toBe(' weiter');
  });
});

describe('the run stops when the first sentence is there', () => {
  it('not at the end of the repeated words', () => {
    const before = 'Ich habe nachgezogen, aber es hilft nicht.';
    expect(ghostEnough('es hilft nicht. Vielleicht', before)).toBe(false);
    expect(ghostEnough('es hilft nicht. Vielleicht die Felge. Oder', before)).toBe(true);
    expect(ghostEnough(' die Luft war frisch. Dann', 'und')).toBe(true);
    expect(ghostEnough(' die Luft war frisch.', 'und')).toBe(false);
  });
});

describe('Ollama completes without a chat template', () => {
  const seen: { url: string; body: any }[] = [];
  let server: http.Server;
  let url = '';
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        seen.push({ url: req.url ?? '', body: JSON.parse(raw) });
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
        res.write(JSON.stringify({ response: ' die' }) + '\n');
        res.write(JSON.stringify({ response: ' Luft.' }) + '\n');
        res.end(JSON.stringify({ response: '', done: true, done_reason: 'stop', prompt_eval_count: 7, eval_count: 2 }) + '\n');
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(server.address() as any).port}`;
  });
  afterAll(() => server.close());

  it('sends the prompt raw to /api/generate with the stop, and streams the text', async () => {
    const c: ConnectionConfig = { type: 'ollama', baseUrl: url, apiKey: null, headers: {} };
    const events: ProviderEvent[] = [];
    const req = { model: 'qwen3.5:9b', system: '', messages: [], temperature: 0.2, topP: null, maxTokens: 40, contextLength: 8192, think: false, completion: ghostCompletion('T', 'Es nieselte und') };
    for await (const ev of streamChat(c, req, new AbortController().signal)) events.push(ev);
    expect(seen.at(-1)!.url).toBe('/api/generate');
    expect(seen.at(-1)!.body).toMatchObject({ model: 'qwen3.5:9b', prompt: '# T\n\nEs nieselte und', raw: true, stream: true, options: { stop: ['\n'], temperature: 0.2, num_predict: 40, num_ctx: 8192 } });
    expect('messages' in seen.at(-1)!.body || 'system' in seen.at(-1)!.body || 'think' in seen.at(-1)!.body).toBe(false);
    expect(events.filter((e) => e.type === 'delta').map((e: any) => e.text).join('')).toBe(' die Luft.');
    expect(events.find((e) => e.type === 'usage')).toEqual({ type: 'usage', tokensIn: 7, tokensOut: 2 });
  });
});

describe('what Claude Haiku answered (2.20)', () => {
  it('takes the start a few words in, and drops talk about the task', () => {
    expect(cleanGhostText('the castle, which was perched high above the river.', 'we took tram 28 up to the castle, which was')).toBe(' perched high above the river.');
    expect(cleanGhostText('Start with: dem Zug nach Dresden', 'Morgen fahren wir mit dem Zug nach ')).toBe('Dresden');
    expect(cleanGhostText("I'm not going to continue that line.", 'up to the castle, which was')).toBe('');
    expect(cleanGhostText('Ich werde mich an die Vorgabe halten: Ich liefere nur die Fortsetzung.', '- [ ] Winterreifen beim Autohaus')).toBe('');
    expect(cleanGhostText('Ich liefere nur die Fortsetzung des Textes.', 'Die Winterreifen ')).toBe('');
  });
});

describe('where the first sentence ends', () => {
  it.each<[string, string, string]>([
    [' a bit of a slog, but it was worth it. We wandered on.', 'which was', ' a bit of a slog, but it was worth it.'],
    ['ne. Heute Abend: 2000 Schrauben.', 'eine neue Bohrmasch', 'ne.'],
    [' etwa ca. 5 Meter hoch. Dann', 'Der Zaun ist', ' etwa ca. 5 Meter hoch.'],
    [' bei Dr. Meier. Danach', 'Termin', ' bei Dr. Meier.'],
    [' d. h. Kies. Oben', 'Unten', ' d. h. Kies.'],
  ])('%j after %j', (out, before, want) => {
    expect(cleanGhostText(out, before, 'completion')).toBe(want);
  });
});
