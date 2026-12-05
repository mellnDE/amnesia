import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { liveClientMessageSchema, speakableText, type UiDataResult } from '@vault/shared';
import { SentenceChunker } from '../src/services/ai/live/chunker.js';
import { joinUi } from '../src/services/ai/live/live-service.js';
import { liveQuestionNotes } from '../src/services/ai/live/voice-prompt.js';
import { Client, createUser, setupAdmin, startServer, waitFor, type TestServer } from './helpers.js';

/** 2.20 extras: data from the vault for views (`POST /ai/ui-data`) and the live mode with views. */

const BASE = `formulas:
  doppelt: budget * 2
filters:
  and:
    - file.inFolder("Projekte")
views:
  - type: table
    name: Offen
    filters:
      and:
        - status == "offen"
    order:
      - file.name
      - status
      - budget
      - formula.doppelt
  - type: table
    name: Alle
`;

let srv: TestServer;
let owner: Client;
let bob: Client;
let carl: Client;
let vault: string;

const data = async (c: Client, sources: Record<string, unknown>, vaultId?: string) => {
  const r = await c.post('/ai/ui-data', { sources, ...(vaultId ? { vaultId } : {}) });
  return { status: r.status, results: r.body.results as Record<string, UiDataResult> };
};

beforeAll(async () => {
  srv = await startServer();
  owner = await setupAdmin(srv);
  // 2.24: reading needs only vault rights again (user decision); ai.use stays harmless here.
  bob = await createUser(owner, srv, 'bob', { capabilities: ['ai.use'] });
  carl = await createUser(owner, srv, 'carl', { capabilities: ['ai.use', 'vault.create'] });
  vault = (await owner.post('/vaults', { name: 'Arbeit' })).body.vault.id;
  for (const [p, c] of [
    ['Projekte/Alpha.md', '---\nstatus: offen\nbudget: 100\ntags: [projekt]\n---\nAlpha'],
    ['Projekte/Beta.md', '---\nstatus: offen\nbudget: 250\ntags: [projekt]\n---\nBeta'],
    ['Projekte/Gamma.md', '---\nstatus: erledigt\nbudget: 50\ntags: [projekt]\n---\nGamma'],
    ['Projekte/Geheim.md', '---\nstatus: offen\nbudget: 9999\ntags: [projekt]\n---\nstreng geheim'],
    ['Projekte.base', BASE],
  ])
    expect((await owner.post(`/vaults/${vault}/files`, { path: p, type: 'file', content: c })).status).toBe(200);
  expect((await owner.post(`/vaults/${vault}/protections`, { path: 'Projekte/Geheim.md', password: 'pw-1234', lockRead: true })).status).toBe(200);
  const bobId = (await bob.get('/auth/me')).body.user.id as string;
  expect((await owner.put(`/vaults/${vault}/members/${bobId}`, { role: 'viewer' })).status).toBe(200);
  // The index follows the stored files.
  await waitFor(async () => (await data(owner, { p: { base: 'Projekte.base', view: 'Alle' } }, vault)).results.p.rows?.length === 3, 8000, 'index');
});
afterAll(() => srv?.close());

describe('data from the vault (2.20 extra)', () => {
  it('rows of a base view: name, path, the view columns and formula values', async () => {
    const { status, results } = await data(owner, { projekte: { base: 'Projekte', view: 'offen' } }, vault);
    expect(status).toBe(200);
    const r = results.projekte;
    expect(r.error).toBeUndefined();
    expect(r.label).toBe('Projekte.base · Offen');
    expect(r.vault).toBe('Arbeit');
    expect(r.rows.map((x) => x.name).sort()).toEqual(['Alpha', 'Beta']);
    const alpha = r.rows.find((x) => x.name === 'Alpha')!;
    expect(alpha).toMatchObject({ path: 'Projekte/Alpha.md', status: 'offen', budget: 100, doppelt: 200 });
    // Chosen properties only, and a limit.
    const some = (await data(owner, { p: { base: 'Projekte.base', view: 'Alle', props: ['budget'], limit: 2 } }, vault)).results.p;
    expect(some.rows).toHaveLength(2);
    expect(Object.keys(some.rows[0]).sort()).toEqual(['budget', 'name', 'path']);
    expect(some.truncated).toBe(true);
  });

  it('protected notes are left out, also unlocked; counted only on file facts', async () => {
    const before = (await data(owner, { a: { base: 'Projekte.base', view: 'Alle' }, o: { base: 'Projekte.base', view: 'Offen' } }, vault)).results;
    expect(before.a.rows.map((x) => x.path)).not.toContain('Projekte/Geheim.md');
    expect(JSON.stringify(before)).not.toContain('9999');
    // In the folder: counted by its path (the tree shows it anyway) …
    expect(before.a.hidden).toBe(1);
    // … but never by its content: "status == offen" does not tell whether the protected note is open.
    expect(before.o.hidden).toBeUndefined();
    expect(before.o.protectedAreas).toBe(true);
    const prot = (await owner.get(`/vaults/${vault}/protections`)).body.protections as { id: string }[];
    expect((await owner.post(`/vaults/${vault}/protections/${prot[0].id}/unlock`, { password: 'pw-1234' })).status).toBe(200);
    const after = (await data(owner, { a: { base: 'Projekte.base', view: 'Alle' }, q: { query: 'tag:#projekt', props: ['budget'] }, w: { query: 'geheim' } }, vault)).results;
    expect(after.a.rows).toHaveLength(3);
    expect(after.q.rows.map((x) => x.name).sort()).toEqual(['Alpha', 'Beta', 'Gamma']);
    expect(after.q.hidden).toBeUndefined();
    expect(after.w.rows).toHaveLength(0);
    expect(JSON.stringify(after)).not.toContain('9999');
  });

  it('a search: tag or words, chosen properties', async () => {
    const r = (await data(owner, { q: { query: 'tag:projekt', props: ['status', 'name'] }, w: { query: 'Gamma' } }, vault)).results;
    expect(r.q.rows.find((x) => x.name === 'Gamma')).toEqual({ name: 'Gamma', path: 'Projekte/Gamma.md', status: 'erledigt' });
    expect(r.w.rows.map((x) => x.path)).toEqual(['Projekte/Gamma.md']);
  });

  it('a viewer sees the rows; a user without access gets an error, never rows', async () => {
    const viewer = (await data(bob, { p: { base: 'Projekte.base', view: 'Offen', vault: 'arbeit' } })).results.p;
    expect(viewer.rows).toHaveLength(2);
    // carl is no member: by name, by the hint and as his only vault – nothing.
    const byName = (await data(carl, { p: { base: 'Projekte.base', vault: 'Arbeit' } })).results.p;
    expect(byName.rows).toEqual([]);
    expect(byName.error).toMatch(/nicht gefunden/);
    const byHint = (await data(carl, { p: { base: 'Projekte.base' } }, vault)).results.p;
    expect(byHint.rows).toEqual([]);
    expect(byHint.error).toBeTruthy();
    const own = (await carl.post('/vaults', { name: 'Arbeit' })).body.vault.id as string;
    const mine = (await data(carl, { p: { base: 'Projekte.base', vault: 'Arbeit' } })).results.p;
    expect(mine.error).toMatch(/Base „Projekte.base“ nicht gefunden/);
    expect(own).toBeTruthy();
    // Not signed in.
    expect((await new Client(srv.url).post('/ai/ui-data', { sources: { p: { query: 'x' } } })).status).toBe(401);
  });

  it('readable errors: ambiguous vault, missing view, unknown base; limits of the request', async () => {
    const amb = await owner.post('/vaults', { name: 'arbeit' });
    expect(amb.status).toBe(200);
    expect((await data(owner, { p: { base: 'Projekte.base', vault: 'Arbeit' } })).results.p.error).toMatch(/mehrdeutig/);
    expect((await data(owner, { p: { base: 'Projekte.base', view: 'Nein' } }, vault)).results.p.error).toMatch(/Ansicht „Nein“ gibt es nicht \(vorhanden: Offen, Alle\)/);
    expect((await data(owner, { p: { base: 'Fehlt.base' } }, vault)).results.p.error).toMatch(/nicht gefunden/);
    // Without a vault and with several: asked to name it.
    expect((await data(owner, { p: { query: 'x' } })).results.p.error).toMatch(/Vault an/);
    const six = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`q${i}`, { query: 'x' }]));
    expect((await owner.post('/ai/ui-data', { sources: six, vaultId: vault })).status).toBe(400);
    expect((await owner.post('/ai/ui-data', { sources: { p: { query: 'x', limit: 501 } } })).status).toBe(400);
    expect((await owner.post('/ai/ui-data', { sources: { 'a-b': { query: 'x' } } })).status).toBe(400);
  });
});

describe('live mode with views (2.20 extra)', () => {
  const spoken = (deltas: string[]) => {
    const c = new SentenceChunker();
    return [...deltas.flatMap((d) => c.push(d)), ...c.flush()].join(' ');
  };
  const view = '```vault-ui\n{"title":"Sparrechner","body":[{"type":"text","text":"Nutze ```js``` hier. Geheimer Satz eins."}]}\n```';

  it('never speaks a view or mini app, also streamed in small pieces, with ``` inside, fenced with ~~~ or still open', () => {
    const text = `Hier ist ein Rechner für dich.\n\n${view}\n\nSchieb die Regler, dann siehst du es.`;
    for (const step of [1, 3, 7, 1000]) {
      const deltas: string[] = [];
      for (let i = 0; i < text.length; i += step) deltas.push(text.slice(i, i + step));
      const out = spoken(deltas);
      expect(out).toContain('Hier ist ein Rechner für dich.');
      expect(out).toContain('Schieb die Regler, dann siehst du es.');
      expect(out).not.toMatch(/Sparrechner|Geheimer|title|vault/);
    }
    expect(spoken(['Eine App.\n\n~~~vault-app\n<p>Spielstand ```</p>\n<script>x = "Geheim"</script>\n~~~\n\nViel Spaß beim Spielen.'])).toBe('Eine App. Viel Spaß beim Spielen.');
    // Still open at the end (cut off): nothing of it.
    expect(spoken(['Gleich kommt die Ansicht.\n\n```vault-ui\n{"title":"Halb', ' fertig"'])).toBe('Gleich kommt die Ansicht.');
    // Other code stays as before (skipped, the text after it spoken).
    expect(spoken(['Beispiel: ```print(1)``` fertig.\n\nDanach mehr Text hier.'])).toContain('Danach mehr Text hier.');
  });

  it('speakableText drops view blocks, closed or open', () => {
    expect(speakableText(`Vorher.\n${view}\nNachher.`)).toBe('Vorher. Nachher.');
    expect(speakableText('Vorher.\n~~~vault-app\n<b>x</b>\n~~~\nNachher.')).toBe('Vorher. Nachher.');
    expect(speakableText('Vorher.\n```vault-ui\n{"title":"Offen')).toBe('Vorher.');
  });

  it('changed values go silently with the next spoken question', () => {
    const turn = liveClientMessageSchema.parse({ type: 'turn_end', prosody: null, frames: [], ui: '„Sparrechner“: rate=300, jahre=12' });
    expect(turn.type === 'turn_end' && turn.ui).toBe('„Sparrechner“: rate=300, jahre=12');
    expect(liveClientMessageSchema.safeParse({ type: 'turn_end', prosody: null, frames: [], ui: 'x'.repeat(601) }).success).toBe(false);
    const notes = liveQuestionNotes({ ui: '„Sparrechner“: rate=300 <b>' });
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/^<ansicht hinweis="[^"]+">„Sparrechner“: rate=300  b <\/ansicht>$/);
    expect(liveQuestionNotes({})).toEqual([]);
    expect(joinUi('a=1', 'b=2')).toBe('a=1 · b=2');
    expect(joinUi(undefined, '  ')).toBeUndefined();
    // A model repeating the hint does not speak it.
    expect(speakableText('<ansicht hinweis="x">rate=300</ansicht> Die Rate ist jetzt höher.')).toBe('Die Rate ist jetzt höher.');
  });
});
