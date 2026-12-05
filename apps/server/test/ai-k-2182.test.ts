import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSseParser, type AiStreamEvent } from '@vault/shared';
import { chatSnippet, foldedRange, searchFold } from '../src/services/ai/chat-store.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/** 2.18.2 wave 4, package K (AI): S-67/Q-122, Q-125, Q-128, Q-130 on the server. */

type Ev = { type: string; text?: string; message?: unknown; approval?: { id: string } | null; final?: { status: string; error: string | null; extra: Record<string, unknown> } };

async function sse(res: Response, onEvent: (ev: Ev) => void = () => undefined): Promise<Ev[]> {
  const events: Ev[] = [];
  const p = createSseParser((_e, d) => {
    const ev = JSON.parse(d) as Ev;
    events.push(ev);
    onEvent(ev);
  });
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    p.push(dec.decode(value, { stream: true }));
  }
  p.end();
  return events;
}

let srv: TestServer;
let owner: Client;
let bob: Client;
let a = '';
let b = '';

beforeAll(async () => {
  srv = await startServer({ ai: { secretKey: null, mockProvider: true } });
  owner = await setupAdmin(srv);
  bob = await createUser(owner, srv, 'bob', { capabilities: ['ai.use'] });
  const conn = (await owner.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${srv.url}/api/v1/_test/llm` })).body.connection;
  const models = (await owner.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
  for (const m of models) await owner.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
  await owner.put('/admin/ai/settings', { rateLimitPerMinute: 600 });
  a = (await owner.post('/vaults', { name: 'Tresor' })).body.vault.id;
  for (const [p, c] of [
    ['Offen.md', 'Offener Text'],
    ['Geheim.md', 'Geheimer Text'],
    ['Privat/Plan.md', 'Geheimer Plan'],
    ['Schreib.md', 'Nur schreibgeschützt'],
  ])
    await owner.post(`/vaults/${a}/files`, { path: p, type: 'file', content: c });
  expect((await owner.post(`/vaults/${a}/protections`, { path: 'Geheim.md', password: 'pw-1234', lockRead: true })).status).toBe(200);
  expect((await owner.post(`/vaults/${a}/protections`, { path: 'Privat', password: 'pw-5678', lockRead: true })).status).toBe(200);
  // Only a write protection: its text is readable for everyone and may go to a model.
  expect((await owner.post(`/vaults/${a}/protections`, { path: 'Schreib.md', password: 'pw-9012', lockRead: false })).status).toBe(200);
  b = (await owner.post('/vaults', { name: 'Ziel' })).body.vault.id;
});
afterAll(() => srv?.close());

const transform = async (c: Client, body: Record<string, unknown>) => {
  const res = await fetch(`${srv.url}/api/v1/ai/transform`, { method: 'POST', headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.headers.get('content-type')?.includes('event-stream')) return { status: res.status, body: await res.json(), events: [] as Ev[] };
  return { status: res.status, body: null, events: await sse(res) };
};

describe('S-67 (Q-122): text actions on a read-protected note never reach a model', () => {
  it('refuses the text of a read-protected note or folder, also after unlocking; other notes work', async () => {
    const protections = (await owner.get(`/vaults/${a}/protections`)).body.protections as { id: string; path: string }[];
    for (const p of protections.filter((x) => x.path !== 'Schreib.md')) {
      const pw = p.path === 'Geheim.md' ? 'pw-1234' : 'pw-5678';
      expect((await owner.post(`/vaults/${a}/protections/${p.id}/unlock`, { password: pw })).status).toBe(200);
    }
    // Unlocked in this session – still refused, however the path is spelled.
    for (const path of ['Geheim.md', 'geheim.md', '/Geheim.md', 'Privat/Plan.md', 'Privat//Plan.md']) {
      const r = await transform(owner, { action: 'translate', text: 'Geheimer Text', option: 'Englisch', vaultId: a, path });
      expect(r.status, path).toBe(400);
      expect(r.body.message).toBe('Geschützte Notizen gehen nicht an die KI');
    }
    const ok = await transform(owner, { action: 'translate', text: 'Offener Text', option: 'Englisch', vaultId: a, path: 'Offen.md' });
    expect(ok.events.at(-1)).toMatchObject({ type: 'done', text: '[Englisch] Offener Text' });
    // A write protection hides nothing.
    expect((await transform(owner, { action: 'fix', text: 'Nur', vaultId: a, path: 'Schreib.md' })).events.at(-1)).toMatchObject({ type: 'done' });
  });

  it('needs the note: without it, in a vault of someone else or outside the vault it is refused', async () => {
    expect((await transform(owner, { action: 'fix', text: 'x' })).status).toBe(400);
    expect((await transform(bob, { action: 'fix', text: 'x', vaultId: a, path: 'Offen.md' })).status).toBe(404);
    expect((await transform(owner, { action: 'fix', text: 'x', vaultId: a, path: '../../etc/passwd' })).status).toBeGreaterThanOrEqual(400);
  });

  it('"Bild daraus erzeugen …" with text of a read-protected note is refused before any model sees it', async () => {
    await owner.put('/admin/ai/settings', { imageGen: { enabled: true } });
    const image = (body: Record<string, unknown>) => fetch(`${srv.url}/api/v1/ai/images`, { method: 'POST', headers: { Authorization: `Bearer ${owner.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const refused = await image({ prompt: 'Geheimer Plan', note: { vaultId: a, path: 'Privat/Plan.md' } });
    expect(refused.status).toBe(400);
    expect((await refused.json()).message).toBe('Geschützte Notizen gehen nicht an die KI');
    // From another note it goes on (it fails later only for want of an image model).
    const open = await image({ prompt: 'Offener Text', note: { vaultId: a, path: 'Offen.md' } });
    const text = await open.text();
    expect(text).not.toContain('Geschützte Notizen');
    expect(text).toMatch(/Bildmodell|model/i);
  });
});

describe('Q-125: the chat search folds case and diacritics beyond ASCII', () => {
  it('folds like the vault search, ß as ss; pure ASCII stays as it is', () => {
    expect(searchFold('ÄPFEL und Öl')).toBe('apfel und ol');
    expect(searchFold('Straße')).toBe('strasse');
    expect(searchFold('Hello World')).toBe('hello world');
    expect(foldedRange('Ich mag Äpfel sehr', 'äpfel')).toEqual([8, 13]);
    expect(foldedRange('Die Straße hier', 'STRASSE')).toEqual([4, 10]);
    expect(foldedRange('Die Straße hier', 'stras')).toEqual([4, 9]);
    expect(foldedRange('nichts', 'öl')).toBeNull();
    // Greek final sigma (by context in toLowerCase): marked all the same.
    expect(searchFold('ΣΟΦΟΣ')).toBe(searchFold('σοφος'));
    expect(foldedRange('Der ΣΟΦΟΣ spricht', 'σοφος')).toEqual([4, 9]);
    expect(chatSnippet('Wir brauchen **Öl** für die Pfanne', 'öl')).toBe('Wir brauchen <mark>Öl</mark> für die Pfanne');
  });

  it('finds "äpfel", "ÖL" and "strasse" in titles and messages, with the original word marked', async () => {
    const make = async (title: string, content: string) => {
      const id = (await owner.post('/ai/chats', {})).body.chat.id as string;
      const res = await fetch(`${srv.url}/api/v1/ai/chats/${id}/messages`, { method: 'POST', headers: { Authorization: `Bearer ${owner.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ parentId: null, content }) });
      await sse(res);
      await owner.patch(`/ai/chats/${id}`, { title });
      return id;
    };
    const apples = await make('Obst', 'Wie lagere ich Äpfel richtig?');
    const oil = await make('ÖL-Wechsel', 'Wann wechseln?');
    const street = await make('Weg', 'Die Hauptstraße ist gesperrt');
    const search = async (q: string) => (await owner.get(`/ai/search?q=${encodeURIComponent(q)}&limit=50`)).body.hits as { id: string; snippet: string; messageId: string | null }[];
    const hitA = (await search('äpfel')).find((h) => h.id === apples);
    expect(hitA?.messageId).toBeTruthy();
    expect(hitA?.snippet).toContain('<mark>Äpfel</mark>');
    expect((await search('ÄPFEL')).some((h) => h.id === apples)).toBe(true);
    expect((await search('apfel')).some((h) => h.id === apples)).toBe(true);
    const hitO = (await search('öl')).find((h) => h.id === oil);
    expect(hitO).toMatchObject({ messageId: null });
    expect(hitO?.snippet).toContain('<mark>ÖL</mark>');
    expect((await search('hauptstrasse')).find((h) => h.id === street)?.snippet).toContain('<mark>Hauptstraße</mark>');
    expect((await search('birne')).some((h) => [apples, oil, street].includes(h.id))).toBe(false);
  });

  it('stays fast with many messages', async () => {
    const chat = (await owner.post('/ai/chats', {})).body.chat.id as string;
    const db = srv.services.db;
    const text = 'Ein längerer Text über Gärten, Bäume und Wiesen. '.repeat(40);
    db.transaction(() => {
      for (let i = 0; i < 5000; i++)
        db.run(
          `INSERT INTO ai_messages (id, chat_id, parent_id, role, content, model_id, model_name, attachments_json, status, extra_json, created_at) VALUES (?, ?, NULL, 'user', ?, NULL, NULL, '[]', 'done', '{}', ?)`,
          `bulk-${i}`,
          chat,
          text,
          new Date().toISOString(),
        );
    });
    const started = performance.now();
    await owner.get(`/ai/search?q=${encodeURIComponent('zzzäöü')}&limit=50`);
    expect(performance.now() - started).toBeLessThan(1500);
  });
});

describe('Q-130: a write tool for a vault without write access fails without an approval card', () => {
  it('note_write into a vault the user may only read: an error at once, no card', async () => {
    const bobId = (await bob.get('/auth/me')).body.user.id;
    await owner.put(`/vaults/${a}/members/${bobId}`, { role: 'viewer' });
    await owner.put(`/vaults/${b}/members/${bobId}`, { role: 'editor' });
    const id = (await bob.post('/ai/chats', {})).body.chat.id as string;
    const res = await fetch(`${srv.url}/api/v1/ai/chats/${id}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${bob.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ parentId: null, content: 'ruf note_write json<<<{"vault":"Tresor","path":"Neu.md","content":"x"}>>>' }),
    });
    let mid = '';
    const approvals: Ev[] = [];
    const events = await sse(res, (ev) => {
      if (ev.type === 'meta') mid = (ev.message as { id: string }).id;
      // Answered like a user would, so a card never leaves the stream waiting.
      if (ev.type === 'approval' && ev.approval) {
        approvals.push(ev);
        void bob.post(`/ai/messages/${mid}/tool-approval`, { callId: ev.approval.id, decision: 'allow' });
      }
    });
    expect(approvals).toEqual([]);
    const done = events.find((e) => e.type === 'done') as { message: { content: string; extra: { steps?: { kind: string; state: string; tool: string }[] } } };
    expect(done.message.content).toContain('kann nicht geschrieben werden');
    expect(done.message.extra.steps?.find((s) => s.kind === 'tool')).toMatchObject({ tool: 'note_write', state: 'error' });
    expect(await srv.services.workspace.readText(a, 'Neu.md')).toBeNull();
  });

  it('moving out of a vault the user may only read: an error at once, no card (K5)', async () => {
    const id = (await bob.post('/ai/chats', {})).body.chat.id as string;
    const res = await fetch(`${srv.url}/api/v1/ai/chats/${id}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${bob.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ parentId: null, content: 'ruf note_copy json<<<{"from_vault":"Tresor","paths":["Offen.md"],"to_vault":"Ziel","move":true}>>>' }),
    });
    let mid = '';
    const approvals: Ev[] = [];
    const events = await sse(res, (ev) => {
      if (ev.type === 'meta') mid = (ev.message as { id: string }).id;
      if (ev.type === 'approval' && ev.approval) {
        approvals.push(ev);
        void bob.post(`/ai/messages/${mid}/tool-approval`, { callId: ev.approval.id, decision: 'allow' });
      }
    });
    expect(approvals).toEqual([]);
    expect((events.find((e) => e.type === 'done') as unknown as { message: { content: string } }).message.content).toContain('darf nicht gelöscht werden');
  });
});

describe('Q-128: an answer cut off by a shutdown is interrupted, not stopped', () => {
  it('"Weitermachen" sends the part said before the restart along (a plain error stays out)', async () => {
    const chat = (await owner.post('/ai/chats', {})).body.chat.id as string;
    const send = async (content: string, parentId: string | null) => {
      const res = await fetch(`${srv.url}/api/v1/ai/chats/${chat}/messages`, { method: 'POST', headers: { Authorization: `Bearer ${owner.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ parentId, content }) });
      const events = await sse(res);
      return (events.find((e) => e.type === 'done') as unknown as { message: { id: string } }).message.id;
    };
    const answer = await send('Erzähl etwas', null);
    srv.services.db.run("UPDATE ai_messages SET status = 'error', error = 'x', content = 'Teilantwort vor dem Neustart', extra_json = ? WHERE id = ?", JSON.stringify({ interrupted: true }), answer);
    await send('Mach weiter', answer);
    const last = (await new Client(srv.url).get('/_test/llm/last')).body.last as { messages: { role: string; content: unknown }[] };
    expect(JSON.stringify(last.messages)).toContain('Teilantwort vor dem Neustart');
    // Without the flag a failed answer is left out as before.
    srv.services.db.run("UPDATE ai_messages SET extra_json = '{}' WHERE id = ?", answer);
    await send('Mach weiter', answer);
    const again = (await new Client(srv.url).get('/_test/llm/last')).body.last as { messages: unknown[] };
    expect(JSON.stringify(again.messages)).not.toContain('Teilantwort vor dem Neustart');
  });

  it('stores an error with `interrupted` (go on or try again) instead of "Gestoppt"', async () => {
    const s = await startServer({ ai: { secretKey: null, mockProvider: true } });
    try {
      const admin = await setupAdmin(s);
      const conn = (await admin.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${s.url}/api/v1/_test/llm` })).body.connection;
      const models = (await admin.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
      for (const m of models) await admin.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
      const chat = (await admin.post('/ai/chats', {})).body.chat.id as string;
      const res = await fetch(`${s.url}/api/v1/ai/chats/${chat}/messages`, { method: 'POST', headers: { Authorization: `Bearer ${admin.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ parentId: null, content: 'langsam denk bitte' }) });
      let closing: Promise<void> | null = null;
      const events = await sse(res, (ev) => {
        // The first thoughts are there: the server shuts down.
        if (ev.type === 'reasoning' && !closing) closing = s.services.ai.close();
      });
      await closing;
      const end = events.find((e) => e.type === 'error' || e.type === 'done')!;
      expect(end.type).toBe('error');
      expect(end.final).toMatchObject({ status: 'error', extra: expect.objectContaining({ interrupted: true }) });
      const row = s.services.db.get<{ status: string; extra_json: string }>("SELECT status, extra_json FROM ai_messages WHERE role = 'assistant' AND chat_id = ?", chat)!;
      expect(row.status).toBe('error');
      expect(JSON.parse(row.extra_json).interrupted).toBe(true);
    } finally {
      await s.close();
    }
  });
});
