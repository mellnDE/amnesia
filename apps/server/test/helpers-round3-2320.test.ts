import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { answerBlocks, foldAnswerBlocks, isAnnouncement, visibleAnswerText, type AiStep, type AiToolStep, type NotificationDTO } from '@vault/shared';
import { ChatWorkspaces, pickFiles } from '../src/services/ai/code-tools.js';
import { nativeName } from '../src/services/ai/antigravity.js';
import { nativeStep, pictureStep } from '../src/services/ai/native-steps.js';
import { UserEvents } from '../src/services/notifications.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/**
 * 2.32, third round on helpers (register F-18 … F-20, G-25, N-14 … N-17): text before a helper's call stays the
 * answer, show_files after a helper's picture, steps of the Antigravity CLI's own tools, notifications of a finished
 * answer only when no tab shows the chat (after its title, one per chat), the context window on the helper's card.
 */

describe('text before tool calls (F-19)', () => {
  const story = `## Der Chip und die Rose\n\nDie Neonlichter von Taipei schimmerten durch die Fenster.\n\n„Sie haben mich beobachtet“, sagte sie leise.\n\nJetzt übergebe ich den Bildprompt an den Designer:`;
  const msg = (first: string) => {
    const end = 'Fertig! Die Geschichte steht oben.';
    const content = first + end;
    const steps: AiStep[] = [
      { kind: 'text', from: 0, to: first.length },
      { kind: 'tool', id: 'c1', source: 'helpers', sourceName: 'Helfer', tool: 'ask_helper', args: '{}', state: 'done' },
      { kind: 'text', from: first.length, to: content.length },
    ];
    return { content, reasoning: '', reasoningMs: null, extra: { steps } };
  };

  it('a short announcement folds into the steps, a story stays the answer', () => {
    expect(isAnnouncement('Ich rufe vault_list auf.')).toBe(true);
    expect(isAnnouncement(story)).toBe(false);
    expect(isAnnouncement('- Punkt eins')).toBe(false);
    expect(isAnnouncement('x'.repeat(320))).toBe(false);

    const short = foldAnswerBlocks(answerBlocks(msg('Ich frage den Designer.')));
    expect(short.map((b) => b.kind)).toEqual(['thoughts', 'text']);

    const long = msg(story);
    const blocks = foldAnswerBlocks(answerBlocks(long));
    expect(blocks.map((b) => b.kind)).toEqual(['text', 'thoughts', 'text']);
    // Copying and reading aloud take the story too.
    expect(visibleAnswerText(long, blocks)).toContain('Der Chip und die Rose');
  });
});

describe('show_files after a helper\'s picture (F-20)', () => {
  it('names of pictures under the answer are found, also with another extension', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-'));
    const ws = new ChatWorkspaces(dir);
    const r = pickFiles(ws, 'chat1', ['taipei_balcony.webp'], ['taipei_balcony.webp']);
    expect(r.isError).toBeFalsy();
    expect(r.text).toContain('show_files nicht nötig');
    expect(r.show).toEqual([]);
    expect(pickFiles(ws, 'chat1', ['taipei_balcony.png'], ['taipei_balcony.webp']).isError).toBeFalsy();
    // Unknown names stay an error.
    const bad = pickFiles(ws, 'chat1', ['anderes.png'], ['taipei_balcony.webp']);
    expect(bad.isError).toBe(true);
    expect(bad.summary).toBe('Datei nicht gefunden');
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('steps of the Antigravity CLI\'s own tools (G-25)', () => {
  it('a sub-agent is named by itself, its states and pictures go to one step', () => {
    expect(nativeName({ name: 'invoke_subagent', rawInput: { subagent: 'image-generator' } })).toBe('image-generator');
    expect(nativeName({ name: 'run_command' })).toBe('run_command');
    const started = new Map<string, number>();
    let steps: AiToolStep[] = [];
    steps = nativeStep(steps, { id: 'img-1', name: 'image-generator', title: 'Bild erzeugen', state: 'running' }, started);
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({ source: 'agy', tool: 'image-generator', state: 'running' });
    steps = pictureStep(steps, ['wal.webp'], true);
    steps = nativeStep(steps, { id: 'img-1', name: 'image-generator', title: 'Bild erzeugen', state: 'done' }, started);
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({ state: 'done', summary: 'Bild erzeugt: wal.webp' });
    expect(typeof steps[0].ms).toBe('number');
    // A failed try says so.
    const failed = nativeStep([] as AiToolStep[], { id: 'x', name: 'image-generator', title: 'Bild erzeugen', state: 'error' }, started);
    expect(failed[0]).toMatchObject({ state: 'error', summary: 'Fehlgeschlagen: Bild erzeugen' });
    // Without a reported tool (an older CLI) the pictures get a step of their own – in a helper, not in the main answer.
    expect(pictureStep([] as AiToolStep[], ['a.webp'], true)[0]).toMatchObject({ tool: 'image-generator', summary: 'Bild erzeugt: a.webp' });
    expect(pictureStep([] as AiToolStep[], ['a.webp'], false)).toEqual([]);
  });
});

describe('the chat a tab shows (N-14)', () => {
  it('is kept per tab while its stream is open', () => {
    const bus = new UserEvents({ perUser: 5, total: 10, heartbeatMs: 60_000, maxBuffered: 1e6 });
    const sink = { write: () => true, end: () => undefined, buffered: () => 0 };
    const a = bus.connect('u1', 's1', sink, 'tab-aaaaaaaa')!;
    bus.connect('u1', 's1', sink, 'tab-bbbbbbbb');
    expect(bus.setViewing('u1', 'tab-aaaaaaaa', 'chat1')).toBe(true);
    expect(bus.setViewing('u2', 'tab-aaaaaaaa', 'chat1')).toBe(false);
    expect(bus.setViewing('u1', 'tab-unknown1', 'chat1')).toBe(false);
    expect(bus.viewing('u1', 'chat1')).toBe(true);
    expect(bus.viewing('u2', 'chat1')).toBe(false);
    a.close();
    expect(bus.viewing('u1', 'chat1')).toBe(false);
    bus.close();
  });
});

describe('notification of a finished answer (N-14 … N-16) and the card (F-18)', () => {
  let server: TestServer;
  let alice: Client;
  let model = '';
  let stopStream: (() => void) | null = null;

  beforeAll(async () => {
    server = await startServer({ ai: { secretKey: null, mockProvider: true } });
    const admin = await setupAdmin(server);
    alice = await createUser(admin, server, 'alice', { capabilities: ['ai.use'] });
    const conn = (await admin.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${server.url}/api/v1/_test/llm` })).body.connection;
    const list = (await admin.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
    for (const m of list) await admin.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
    model = list.find((m) => m.modelId === 'mock-model')!.id;
    await admin.put('/admin/ai/settings', { enabled: true, followUps: false, autoTitle: false, memory: false, rateLimitPerMinute: 600 });
  });
  afterAll(() => {
    stopStream?.();
    server.close();
  });

  /** Keeps a tab's /events stream open (until stopped); resolves once it said hello. */
  async function openTab(tab: string) {
    const ctl = new AbortController();
    const res = await fetch(`${server.url}/api/v1/events?tab=${tab}`, { headers: { Authorization: `Bearer ${alice.token}` }, signal: ctl.signal });
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let buf = '';
    while (!buf.includes('event: hello')) buf += dec.decode((await reader.read()).value, { stream: true });
    // Keep draining in the background.
    void (async () => {
      try {
        for (;;) if ((await reader.read()).done) return;
      } catch {
        // aborted
      }
    })();
    stopStream = () => ctl.abort();
  }

  async function ask(chat: string, content: string) {
    const res = await fetch(`${server.url}/api/v1/ai/chats/${chat}/messages`, { method: 'POST', headers: { Authorization: `Bearer ${alice.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ parentId: null, content }) });
    await res.text();
  }

  const chatDone = async (chat: string) => {
    // The listener runs after the answer (and its title): give it a moment.
    await new Promise((r) => setTimeout(r, 250));
    return ((await alice.get('/notifications')).body.notifications as NotificationDTO[]).filter((n) => n.kind === 'chat.done' && n.link === `#/ai/${chat}`);
  };

  it('none while a tab shows the chat; else one per chat with its title; showing the chat clears it', async () => {
    const tab = 'tab-round3-aa';
    await openTab(tab);
    const chat = (await alice.post('/ai/chats', {})).body.chat.id as string;
    // Bad input is refused.
    expect((await alice.post('/notifications/viewing', { tab: 'x', chatId: chat })).status).toBe(400);
    expect((await alice.post('/notifications/viewing', { tab, chatId: chat })).body.ok).toBe(true);
    await ask(chat, 'Erste Frage zum Wal bitte');
    expect(await chatDone(chat)).toHaveLength(0);

    // The tab shows something else: noted, named after the chat (not "Neuer Chat").
    await alice.post('/notifications/viewing', { tab, chatId: null });
    await ask(chat, 'Zweite Frage');
    const one = await chatDone(chat);
    expect(one).toHaveLength(1);
    expect(one[0].params.name).not.toBe('Neuer Chat');
    expect(String(one[0].params.name)).toContain('Erste Frage');

    // A newer answer replaces the note of the one before.
    await ask(chat, 'Dritte Frage');
    const again = await chatDone(chat);
    expect(again).toHaveLength(1);
    expect(again[0].id).not.toBe(one[0].id);

    // Showing the chat clears its notes.
    await alice.post('/notifications/viewing', { tab, chatId: chat });
    expect(await chatDone(chat)).toHaveLength(0);

    // Without an open stream of that tab nothing is kept.
    expect((await alice.post('/notifications/viewing', { tab: 'tab-nostream1', chatId: chat })).body.ok).toBe(false);
  });

  it('the helper names its model\'s context window', async () => {
    const h = (await alice.post('/ai/helpers', { name: 'Designer', modelId: model, description: 'Bilder' })).body.helper;
    expect(h).toHaveProperty('contextWindow');
    expect(h.contextWindow === null || typeof h.contextWindow === 'number').toBe(true);
  });
});
