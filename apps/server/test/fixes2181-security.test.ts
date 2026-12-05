import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { createSseParser, type AiPendingApproval, type AiStreamEvent } from '@vault/shared';
import { guardedFetch } from '../src/services/ai/web.js';
import { Client, setupAdmin, startServer, type TestServer } from './helpers.js';

/** Fixes of the review for 2.18.1 (register docs/plans/2026-10-18-ueberarbeitung.md): S-57 (B-3) and the vault tools B-6, B-7, B-8. */

describe('S-57: guardedFetch follows redirects like fetch (credentials stay with their origin)', () => {
  interface Seen {
    method: string;
    url: string;
    headers: http.IncomingHttpHeaders;
    body: string;
  }
  const seen: Seen[] = [];
  const servers: http.Server[] = [];
  let a = '';
  let b = '';
  const listen = (handler: (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void) =>
    new Promise<string>((resolve) => {
      const s = http.createServer((req, res) => {
        const parts: Buffer[] = [];
        req.on('data', (c: Buffer) => parts.push(c));
        req.on('end', () => {
          const body = Buffer.concat(parts).toString();
          seen.push({ method: req.method!, url: `${req.headers.host}${req.url}`, headers: req.headers, body });
          handler(req, res, body);
        });
      });
      servers.push(s);
      s.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(s.address() as AddressInfo).port}`));
    });

  beforeAll(async () => {
    // Server B is another origin (other port); it answers everything.
    b = await listen((req, res) => (req.url === '/back' ? res.writeHead(307, { Location: `${a}/ziel` }).end() : res.end('ok')));
    a = await listen((req, res) => {
      const m = /^\/(\d{3})\/(same|cross|back|meta)$/.exec(req.url ?? '');
      if (!m) return res.end('ziel');
      const location = m[2] === 'same' ? `${a}/ziel` : m[2] === 'cross' ? `${b}/ziel` : m[2] === 'back' ? `${b}/back` : 'http://169.254.169.254/latest/meta-data/';
      res.writeHead(Number(m[1]), { Location: location }).end();
    });
  });
  afterAll(() => servers.forEach((s) => s.close()));
  // The test servers run on 127.0.0.1: only that address counts as public here; every other check stays.
  const check = net.BlockList.prototype.check;
  const allowLoopback = () => vi.spyOn(net.BlockList.prototype, 'check').mockImplementation(function (this: net.BlockList, address: string | net.SocketAddress, type?: string) {
    return address === '127.0.0.1' ? false : check.call(this, address as string, type as 'ipv4');
  });
  afterEach(() => {
    vi.restoreAllMocks();
    seen.length = 0;
  });
  const secrets = { Authorization: 'Bearer geheim', Cookie: 'sid=geheim', 'Proxy-Authorization': 'Basic geheim', 'X-Api-Key': 'geheim', 'Mcp-Session-Id': 'sitzung', Accept: 'application/json', 'Content-Type': 'application/json' };

  it('drops Authorization, cookies and other credentials on a redirect to another origin (307 keeps method and body)', async () => {
    allowLoopback();
    const res = await guardedFetch(`${a}/307/cross`, { method: 'POST', headers: secrets, body: '{"x":1}', signal: AbortSignal.timeout(5000) });
    expect(await res.text()).toBe('ok');
    const hop = seen.at(-1)!;
    expect(hop.url).toBe(`${b.slice(7)}/ziel`);
    expect(hop).toMatchObject({ method: 'POST', body: '{"x":1}' });
    expect(hop.headers['content-type']).toBe('application/json');
    expect(hop.headers['content-length']).toBe('7');
    expect(hop.headers.accept).toBe('application/json');
    for (const k of ['authorization', 'cookie', 'proxy-authorization', 'x-api-key', 'mcp-session-id']) expect(hop.headers[k], k).toBeUndefined();
  });

  it('keeps credentials stripped when a redirect leads back to the first origin after another one', async () => {
    allowLoopback();
    expect(await (await guardedFetch(`${a}/307/back`, { method: 'POST', headers: secrets, body: 'abc', signal: AbortSignal.timeout(5000) })).text()).toBe('ziel');
    const hop = seen.at(-1)!;
    expect(hop).toMatchObject({ method: 'POST', body: 'abc', url: `${a.slice(7)}/ziel` });
    for (const k of ['authorization', 'cookie', 'proxy-authorization', 'x-api-key', 'mcp-session-id']) expect(hop.headers[k], k).toBeUndefined();
  });

  it('keeps the headers on a redirect within the same origin', async () => {
    allowLoopback();
    await (await guardedFetch(`${a}/308/same`, { method: 'POST', headers: secrets, body: 'abc', signal: AbortSignal.timeout(5000) })).text();
    expect(seen.at(-1)).toMatchObject({ method: 'POST', body: 'abc', url: `${a.slice(7)}/ziel` });
    expect(seen.at(-1)!.headers.authorization).toBe('Bearer geheim');
  });

  it('turns a POST into a GET without body and body headers on 301/302/303 (no hanging request)', async () => {
    allowLoopback();
    for (const status of [301, 302, 303]) {
      seen.length = 0;
      const res = await guardedFetch(`${a}/${status}/same`, { method: 'POST', headers: secrets, body: '{"lang":"x"}', signal: AbortSignal.timeout(3000) });
      expect(await res.text(), String(status)).toBe('ziel');
      const hop = seen.at(-1)!;
      expect(hop.method, String(status)).toBe('GET');
      expect(hop.body).toBe('');
      expect(hop.headers['content-length']).toBeUndefined();
      expect(hop.headers['content-type']).toBeUndefined();
    }
    // 303 after a PUT becomes a GET as well; 301 after a PUT keeps method and body (fetch standard).
    await (await guardedFetch(`${a}/303/same`, { method: 'PUT', body: 'x', signal: AbortSignal.timeout(3000) })).text();
    expect(seen.at(-1)).toMatchObject({ method: 'GET', body: '' });
    await (await guardedFetch(`${a}/301/same`, { method: 'PUT', body: 'xy', signal: AbortSignal.timeout(3000) })).text();
    expect(seen.at(-1)).toMatchObject({ method: 'PUT', body: 'xy' });
    expect(seen.at(-1)!.headers['content-length']).toBe('2');
  });

  it('still checks every hop: a redirect into the local network is refused', async () => {
    allowLoopback();
    await expect(guardedFetch(`${a}/302/meta`, { signal: AbortSignal.timeout(3000) })).rejects.toThrow('lokalen Netz');
    // Without the test exception the first hop is refused already.
    vi.restoreAllMocks();
    await expect(guardedFetch(`${a}/302/same`)).rejects.toThrow('lokalen Netz');
  });

  it('refuses bodies it cannot keep for a repeat (streams)', async () => {
    allowLoopback();
    const body = new ReadableStream({ start: (ctl) => ctl.close() });
    await expect(guardedFetch(`${a}/ziel`, { method: 'POST', body, duplex: 'half' } as RequestInit)).rejects.toThrow('nicht unterstützt');
  });
});

describe('vault tools: resolved paths on the card, no moving into itself, own grants (B-6, B-7, B-8)', () => {
  let srv: TestServer;
  let owner: Client;
  let v = '';
  let other = '';

  beforeAll(async () => {
    srv = await startServer({ ai: { secretKey: null, mockProvider: true } });
    owner = await setupAdmin(srv);
    const conn = (await owner.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${srv.url}/api/v1/_test/llm` })).body.connection;
    const models = (await owner.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
    for (const m of models) await owner.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
    await owner.put('/admin/ai/settings', { rateLimitPerMinute: 600, followUps: false, memory: false, autoTitle: false });
    v = (await owner.post('/vaults', { name: 'Werk' })).body.vault.id;
    for (const p of ['Alt/Plan.md', 'Neu/Plan.md', 'Figuren/Jinx.md', 'Ordner/A.md', 'Ordner/Tief/B.md', 'Einzeln.md', 'Dritte/Notiz.md'])
      await owner.post(`/vaults/${v}/files`, { path: p, type: 'file', content: p });
    other = (await owner.post('/vaults', { name: 'Anderer' })).body.vault.id;
  });
  afterAll(() => srv?.close());

  /** Sends a message; approval cards are answered with `decision` (after `before`, e.g. a change in between). */
  const ask = async (content: string, decision: 'allow' | 'chat' | 'deny' = 'allow', opts: { chat?: string; before?: (a: AiPendingApproval) => Promise<unknown> } = {}) => {
    const id = opts.chat ?? ((await owner.post('/ai/chats', {})).body.chat.id as string);
    const res = await fetch(`${srv.url}/api/v1/ai/chats/${id}/messages`, { method: 'POST', headers: { Authorization: `Bearer ${owner.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ parentId: null, content }) });
    const events: AiStreamEvent[] = [];
    const queue: Promise<unknown>[] = [];
    let mid = '';
    const p = createSseParser((_e, d) => {
      const ev = JSON.parse(d) as AiStreamEvent;
      if (ev.type === 'meta') mid = ev.message.id;
      if (ev.type === 'approval' && ev.approval) {
        const approval = ev.approval;
        queue.push((async () => {
          await opts.before?.(approval);
          await owner.post(`/ai/messages/${mid}/tool-approval`, { callId: approval.id, decision });
        })());
      }
      events.push(ev);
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
    const done = events.find((e) => e.type === 'done') as Extract<AiStreamEvent, { type: 'done' }>;
    return { chat: id, content: done.message.content as string, approvals: events.filter((e): e is Extract<AiStreamEvent, { type: 'approval' }> => e.type === 'approval' && !!e.approval).map((e) => e.approval!) };
  };
  const tree = async (id = v) => ((await owner.get(`/vaults/${id}/tree`)).body.entries as { path: string }[]).map((e) => e.path).sort();

  it('B-6: the card shows the real paths; destructive tools refuse ambiguous names and list the candidates', async () => {
    const del = await ask('ruf note_delete json<<<{"vault":"werk","paths":["plan","figuren/jinx"]}>>>');
    expect(del.approvals[0].change?.items).toEqual(['plan: mehrdeutig (Alt/Plan.md, Neu/Plan.md), gib den genauen Pfad an', 'Figuren/Jinx.md']);
    expect(del.content).toContain('plan: mehrdeutig (Alt/Plan.md, Neu/Plan.md)');
    const after = await tree();
    expect(after).toEqual(expect.arrayContaining(['Alt/Plan.md', 'Neu/Plan.md']));
    expect(after).not.toContain('Figuren/Jinx.md');
    const mv = await ask('ruf note_move json<<<{"vault":"Werk","moves":[{"from":"Plan","to":"X/Plan"},{"from":"einzeln","to":"Archiv/Einzeln"}]}>>>');
    expect(mv.approvals[0].change?.items).toEqual(['Plan: mehrdeutig (Alt/Plan.md, Neu/Plan.md), gib den genauen Pfad an', 'Einzeln.md → Archiv/Einzeln.md']);
    expect(await tree()).toEqual(expect.arrayContaining(['Alt/Plan.md', 'Neu/Plan.md', 'Archiv/Einzeln.md']));
    // The exact path always wins.
    const exact = await ask('ruf note_move json<<<{"vault":"Werk","moves":[{"from":"Neu/Plan.md","to":"Neu/Plan2.md"}]}>>>');
    expect(exact.approvals[0].change?.items).toEqual(['Neu/Plan.md → Neu/Plan2.md']);
    expect(await tree()).toContain('Neu/Plan2.md');
  });

  it('B-6: the call acts on the entry the card showed, even when the tree changes before the OK', async () => {
    const r = await ask('ruf note_delete json<<<{"vault":"Werk","paths":["notiz"]}>>>', 'allow', {
      // Before the OK the shown note goes away and another one of the same name appears.
      before: async () => {
        await owner.req('DELETE', `/vaults/${v}/files?path=${encodeURIComponent('Dritte/Notiz.md')}`);
        await owner.post(`/vaults/${v}/files`, { path: 'Vierte/Notiz.md', type: 'file', content: 'bleibt' });
      },
    });
    expect(r.approvals[0].change?.items).toEqual(['Dritte/Notiz.md']);
    expect(r.content).toContain('nicht mehr vorhanden');
    expect(await tree()).toContain('Vierte/Notiz.md');
  });

  it('B-6: when the card could not resolve the paths, a destructive call takes exact paths only', async () => {
    // The tree fails while the card is made (it shows the raw names) and works again for the run.
    const listTree = srv.services.workspace.listTree.bind(srv.services.workspace);
    let broken = true;
    const spy = vi.spyOn(srv.services.workspace, 'listTree').mockImplementation((id) => {
      if (broken) throw new Error('kaputt');
      return listTree(id);
    });
    try {
      const r = await ask('ruf note_delete json<<<{"vault":"Werk","paths":["a","Ordner/Tief/B"]}>>>', 'allow', { before: async () => (broken = false) });
      expect(r.approvals[0].change?.items).toEqual(['a', 'Ordner/Tief/B']);
      expect(r.content).toContain('a: gib den genauen Pfad an');
      const after = await tree();
      expect(after).toContain('Ordner/A.md');
      expect(after).not.toContain('Ordner/Tief/B.md');
    } finally {
      spy.mockRestore();
    }
    await owner.post(`/vaults/${v}/files`, { path: 'Ordner/Tief/B.md', type: 'file', content: 'Ordner/Tief/B.md' });
  });

  it('B-7: moving a folder or the whole vault into itself is refused; nothing is lost', async () => {
    const before = await tree();
    const sub = await ask('ruf note_copy json<<<{"from_vault":"Werk","paths":["Ordner"],"to_vault":"Werk","to_folder":"Ordner/Sub","move":true}>>>');
    expect(sub.approvals[0].change?.items).toEqual(['Ordner: ein Ordner kann nicht in sich selbst verschoben werden']);
    expect(sub.content).toContain('kann nicht in sich selbst verschoben werden');
    const all = await ask('ruf note_copy json<<<{"from_vault":"Werk","paths":["/"],"to_vault":"Werk","to_folder":"Kopie","move":true}>>>');
    expect(all.content).toContain('ein Vault kann nicht in sich selbst verschoben werden');
    const same = await ask('ruf note_copy json<<<{"from_vault":"Werk","paths":["Ordner"],"to_vault":"Werk","move":true}>>>');
    expect(same.content).toContain('Ordner: Ziel ist gleich der Quelle');
    const mv = await ask('ruf note_move json<<<{"vault":"Werk","moves":[{"from":"Ordner","to":"Ordner/Tief/Ordner"}]}>>>');
    expect(mv.content).toContain('kann nicht in sich selbst verschoben werden');
    expect(await tree()).toEqual(before);
    // Copying (without move) into a subfolder stays possible, the source stays.
    await ask('ruf note_copy json<<<{"from_vault":"Werk","paths":["Ordner"],"to_vault":"Werk","to_folder":"Ordner/Sub"}>>>');
    expect(await tree()).toEqual(expect.arrayContaining(['Ordner/A.md', 'Ordner/Tief/B.md', 'Ordner/Sub/Ordner/A.md', 'Ordner/Sub/Ordner/Tief/B.md']));
  });

  it('B-8: write, copy, move and delete have their own "always allow", keyed by the vault id', async () => {
    const first = await ask('ruf note_move json<<<{"vault":"werk","moves":[{"from":"Figuren","to":"Personen"}]}>>>', 'chat');
    expect(first.approvals).toHaveLength(1);
    expect((await owner.get(`/ai/chats/${first.chat}/tool-grants`)).body.grants.map((g: { tool: string }) => g.tool)).toEqual([`note_move:${v}`]);
    // Another spelling of the vault is the same grant …
    const again = await ask('ruf note_move json<<<{"vault":"WERK","moves":[{"from":"Personen","to":"Figuren"}]}>>>', 'deny', { chat: first.chat });
    expect(again.approvals).toEqual([]);
    // … but writing, copying and deleting still ask.
    const write = await ask('ruf note_write {"vault":"Werk","path":"Neu.md","content":"x"}', 'deny', { chat: first.chat });
    expect(write.approvals).toHaveLength(1);
    const copy = await ask('ruf note_copy json<<<{"from_vault":"Werk","paths":["Einzeln"],"to_vault":"Werk","to_folder":"K"}>>>', 'deny', { chat: first.chat });
    expect(copy.approvals).toHaveLength(1);
    // An old grant by name (before 2.18.1: shared by writing and moving) no longer allows anything.
    srv.services.db.run('INSERT INTO ai_tool_grants (user_id, source, tool, created_at) VALUES (?, ?, ?, ?)', (await owner.get('/auth/me')).body.user.id, 'vault', 'note_write:werk', new Date().toISOString());
    const old = await ask('ruf note_move json<<<{"vault":"Werk","moves":[{"from":"Einzeln","to":"E2"}]}>>>', 'deny');
    expect(old.approvals).toHaveLength(1);
    const transfer = await ask(`ruf note_copy json<<<{"from_vault":"Werk","paths":["Einzeln"],"to_vault":"${other}","move":true}>>>`, 'chat');
    expect((await owner.get(`/ai/chats/${transfer.chat}/tool-grants`)).body.grants.map((g: { tool: string }) => g.tool)).toEqual([`note_transfer:${v}>${other}`]);
    // N-4: the lists show readable labels (vault ids as current names); the old grant by name says it has no effect.
    expect((await owner.get(`/ai/chats/${first.chat}/tool-grants`)).body.grants[0]).toMatchObject({ label: 'Notizen verschieben in „Werk“', labelText: { text: 'Notizen verschieben in „{vault}“', vars: { vault: 'Werk' } } });
    expect((await owner.get(`/ai/chats/${transfer.chat}/tool-grants`)).body.grants[0].label).toBe('Notizen verschieben von „Werk“ nach „Anderer“');
    expect((await owner.get('/ai/tool-grants')).body.grants.find((g: { tool: string }) => g.tool === 'note_write:werk').label).toBe('Ältere oder verwaiste Freigabe (wirkt nicht): note_write:werk');
    // A call naming an unknown vault is never remembered (key `note_delete:?…`); since 2.18.2 (Q-130) it fails at
    // once, without a card to allow.
    const unknown = await ask('ruf note_delete json<<<{"vault":"Gibtsnicht","paths":["x"]}>>>', 'chat');
    expect(unknown.approvals).toHaveLength(0);
    expect((await owner.get(`/ai/chats/${unknown.chat}/tool-grants`)).body.grants).toEqual([]);
  });
});
