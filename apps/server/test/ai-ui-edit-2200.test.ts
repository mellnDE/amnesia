import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSseParser, fenced, parseUiSpec, splitUiBlocks, UI_LIMITS, type AiUiVersions } from '@vault/shared';
import { addUiVersion, checkEditedBlock, extractEditedBlock, runUiEdit, uiEditRequest, UI_EDIT_PROMPT } from '../src/services/ai/ui-edit.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/** 2.20 extra 4: "Bearbeiten lassen" – versions of a view, made by the model, switchable, the text unchanged. */

type Msg = { id: string; content: string; status: string; extra: { uiVersions?: Record<string, AiUiVersions>; uiState?: unknown } };

let srv: TestServer;
let owner: Client;
let bob: Client;

beforeAll(async () => {
  srv = await startServer({ ai: { secretKey: null, mockProvider: true } });
  owner = await setupAdmin(srv);
  bob = await createUser(owner, srv, 'bob', { capabilities: ['ai.use'] });
  const conn = (await owner.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${srv.url}/api/v1/_test/llm` })).body.connection;
  const models = (await owner.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
  for (const m of models) await owner.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  await owner.put('/admin/ai/settings', { rateLimitPerMinute: 600 });
});
afterAll(() => srv?.close());

async function ask(c: Client, content: string): Promise<{ chat: string; done: Msg; user: string }> {
  const chat = (await c.post('/ai/chats', {})).body.chat.id as string;
  const res = await fetch(`${srv.url}/api/v1/ai/chats/${chat}/messages`, { method: 'POST', headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ parentId: null, content }) });
  const events: { type: string; message?: Msg; userMessage?: { id: string } }[] = [];
  const p = createSseParser((_e, d) => events.push(JSON.parse(d)));
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    p.push(dec.decode(value, { stream: true }));
  }
  p.end();
  return { chat, done: events.find((e) => e.type === 'done')!.message!, user: events.find((e) => e.type === 'meta')!.userMessage!.id };
}

const title = (src: string) => {
  const r = parseUiSpec(src);
  return r.ok ? r.spec.title : null;
};

describe('the logic', () => {
  it('takes the block of the answer, a lone code block or bare JSON', () => {
    expect(extractEditedBlock('ui', 'Hier:\n```vault-ui\n{"body":[]}\n```\nfertig')).toBe('{"body":[]}');
    expect(extractEditedBlock('ui', '```json\n{"body":[]}\n```')).toBe('{"body":[]}');
    expect(extractEditedBlock('ui', '  {"body":[]} ')).toBe('{"body":[]}');
    expect(extractEditedBlock('app', '<p>x</p>')).toBe('<p>x</p>');
    expect(extractEditedBlock('ui', 'Gern geschehen.')).toBeNull();
    expect(checkEditedBlock('ui', null)).toContain('keinen Block');
    expect(checkEditedBlock('ui', '{"body":[{"type":"sliderr"}]}')).toContain('slider');
    expect(checkEditedBlock('app', 'x'.repeat(UI_LIMITS.appSource + 1))).toContain('zu groß');
    expect(uiEditRequest('ui', '{"body":[]}', 'größer')).toContain(fenced('ui', '{"body":[]}'));
    expect(UI_EDIT_PROMPT).toContain('NUR');
  });

  it('keeps the original first and drops the oldest change beyond the limit', () => {
    let v = addUiVersion(undefined, 'o', 's1', 'a1');
    expect(v).toEqual({ sources: ['o', 's1'], asks: ['a1'], current: 1 });
    for (let i = 2; i <= UI_LIMITS.versions + 2; i++) v = addUiVersion(v, 'ignored', `s${i}`, `a${i}`);
    expect(v.sources).toHaveLength(UI_LIMITS.versions);
    expect(v.sources[0]).toBe('o');
    expect(v.sources[1]).toBe('s4');
    expect(v.asks).toHaveLength(UI_LIMITS.versions - 1);
    expect(v.asks[0]).toBe('a4');
    expect(v.current).toBe(UI_LIMITS.versions - 1);
  });

  it('retries once with the error', async () => {
    const prompts: string[] = [];
    const r = await runUiEdit('ui', '{"body":[]}', 'x', async (_s, p) => {
      prompts.push(p);
      return prompts.length === 1 ? '```vault-ui\n{"body":[{"type":"nope"}]}\n```' : '```vault-ui\n{"title":"ok","body":[]}\n```';
    });
    expect(r).toEqual({ ok: true, source: '{"title":"ok","body":[]}' });
    expect(prompts[1]).toContain('Dein letzter Vorschlag war ungültig');
    const bad = await runUiEdit('ui', '{"body":[]}', 'x', async () => 'nichts');
    expect(bad.ok).toBe(false);
  });
});

describe('routes', () => {
  it('makes a new version, keeps the text and switches back', async () => {
    const r = await ask(bob, 'zeig-ansicht');
    const mid = r.done.id;
    const original = splitUiBlocks(r.done.content).flatMap((s) => (s.kind === 'ui' ? [s] : []))[0];
    const res = await bob.post(`/ai/messages/${mid}/ui-edit`, { block: 0, ask: 'Mach den Titel anders' });
    expect(res.status).toBe(200);
    const v = res.body.extra.uiVersions['0'] as AiUiVersions;
    expect(v.current).toBe(1);
    expect(v.asks).toEqual(['Mach den Titel anders']);
    expect(v.sources[0]).toBe(original.source);
    expect(title(v.sources[1])).toBe('Testrechner (geändert)');
    // The change starts from the version shown: a second one builds on the first.
    const second = await bob.post(`/ai/messages/${mid}/ui-edit`, { block: 0, ask: 'neue-variable' });
    expect(title(second.body.extra.uiVersions['0'].sources[2])).toBe('Testrechner (geändert) (geändert)');
    // The answer's text stays the reference.
    const chat = (await bob.get(`/ai/chats/${r.chat}`)).body.chat as { messages: Msg[] };
    const msg = chat.messages.find((m) => m.id === mid)!;
    expect(msg.content).toBe(r.done.content);
    expect(msg.extra.uiVersions?.['0'].sources).toHaveLength(3);
    // Switch to v1 and back.
    const sw = await bob.put(`/ai/messages/${mid}/ui-version`, { block: 0, current: 0 });
    expect(sw.status).toBe(200);
    expect(sw.body.extra.uiVersions['0'].current).toBe(0);
    expect((await bob.put(`/ai/messages/${mid}/ui-version`, { block: 0, current: 5 })).status).toBe(404);
    expect((await bob.put(`/ai/messages/${mid}/ui-version`, { block: 3, current: 0 })).status).toBe(404);
  });

  it('retries a broken answer once and refuses one that stays broken', async () => {
    const r = await ask(bob, 'zeig-ansicht');
    const once = await bob.post(`/ai/messages/${r.done.id}/ui-edit`, { block: 0, ask: 'kaputt-einmal' });
    expect(once.status).toBe(200);
    expect(title(once.body.extra.uiVersions['0'].sources[1])).toBe('Testrechner (geändert)');
    const always = await bob.post(`/ai/messages/${r.done.id}/ui-edit`, { block: 0, ask: 'kaputt-immer' });
    expect(always.status).toBe(400);
    expect(JSON.stringify(always.body)).toContain('sliderr');
    // Nothing kept from the failed try.
    const chat = (await bob.get(`/ai/chats/${r.chat}`)).body.chat as { messages: Msg[] };
    expect(chat.messages.find((m) => m.id === r.done.id)!.extra.uiVersions?.['0'].sources).toHaveLength(2);
  });

  it('changes mini apps too', async () => {
    const r = await ask(bob, 'zeig-app');
    const res = await bob.post(`/ai/messages/${r.done.id}/ui-edit`, { block: 0, ask: 'anders' });
    expect(res.status).toBe(200);
    expect(res.body.extra.uiVersions['0'].sources[1]).toContain('<title>Zähler (geändert)</title>');
  });

  it('only for the owner, only answers, only existing blocks, checked input', async () => {
    const r = await ask(bob, 'zeig-ansicht');
    expect((await owner.post(`/ai/messages/${r.done.id}/ui-edit`, { block: 0, ask: 'x' })).status).toBe(404);
    expect((await owner.put(`/ai/messages/${r.done.id}/ui-version`, { block: 0, current: 0 })).status).toBe(404);
    expect((await bob.post(`/ai/messages/${r.user}/ui-edit`, { block: 0, ask: 'x' })).status).toBe(400);
    expect((await bob.post(`/ai/messages/${r.done.id}/ui-edit`, { block: 4, ask: 'x' })).status).toBe(404);
    expect((await bob.post(`/ai/messages/${r.done.id}/ui-edit`, { block: 0, ask: '   ' })).status).toBe(400);
    expect((await bob.post(`/ai/messages/${r.done.id}/ui-edit`, { block: 0, ask: 'x', modelId: 'gibt-es-nicht' })).status).toBe(403);
    const plain = await ask(bob, 'hallo');
    expect((await bob.post(`/ai/messages/${plain.done.id}/ui-edit`, { block: 0, ask: 'x' })).status).toBe(404);
  });

  it('counts for the rate limit', async () => {
    const r = await ask(bob, 'zeig-ansicht');
    await owner.put('/admin/ai/settings', { rateLimitPerMinute: 1 });
    try {
      const res = await bob.post(`/ai/messages/${r.done.id}/ui-edit`, { block: 0, ask: 'x' });
      expect(res.status).toBe(429);
    } finally {
      await owner.put('/admin/ai/settings', { rateLimitPerMinute: 600 });
    }
  });
});
