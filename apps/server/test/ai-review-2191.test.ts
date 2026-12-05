import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { reviewSection, reviewSectionEdit, withoutReviewSection, withReviewSection, type TreeEntry } from '@vault/shared';
import { Database } from '../src/db.js';
import { searchTerms, searchWords } from '../src/services/ai/vault-knowledge.js';
import { changedNotes, rememberReviewNote, reviewMaterial, type ReviewDeps } from '../src/services/ai/note-ai.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

// 2.19.1, B-6: the daily review's own section is no change of a note (no feedback loop after "In Tagesnotiz").

const SECTION = '## Tagesrückblick (KI)\n\n- [[Plan]]: Mock-Änderung in Plan.\n';
const DAY = Date.parse('2026-10-30T00:00:00Z');
const LATER = DAY + 3_600_000;
const OLD = new Date(DAY - 2 * 86_400_000).toISOString();

describe('the review section is cut out before comparing (B-6)', () => {
  it('withoutReviewSection drops the section up to the next heading of the same level, in both languages', () => {
    expect(withoutReviewSection('# T\n\nText\n\n## Tagesrückblick (KI)\n\n- a\n## Weiter\nx')).toBe('# T\n\nText\n\n## Weiter\nx');
    expect(withoutReviewSection('# T\n\n## Daily review (AI)\n\n- a\n')).toBe('# T\n\n');
    expect(withoutReviewSection('# T\n\n## Andere\n- a')).toBe('# T\n\n## Andere\n- a');
  });

  const setup = (files: Record<string, string>, opts: { locked?: string[] } = {}) => {
    const db = new Database(':memory:');
    db.run("INSERT INTO users (id, username, display_name, password_hash, created_at) VALUES ('u','u','U','x','t')");
    db.run("INSERT INTO vaults (id, name, owner_id, created_at, updated_at) VALUES ('v1','V','u','t','t')");
    const texts = new Map(Object.entries(files));
    const ids = new Map<string, string>();
    const tree = () => {
      const m = new Map<string, TreeEntry>();
      for (const p of texts.keys()) {
        if (!ids.has(p)) {
          ids.set(p, `f-${ids.size}`);
          db.run('INSERT INTO files (id, vault_id, path) VALUES (?, ?, ?)', ids.get(p), 'v1', p);
        }
        m.set(p, { path: p, type: 'file', id: ids.get(p), mtime: LATER });
      }
      return m;
    };
    tree();
    const reads: string[] = [];
    const deps: ReviewDeps = {
      vaults: [{ id: 'v1', name: 'V' }],
      tree: async () => tree(),
      locked: () => (p) => (opts.locked ?? []).includes(p),
      readText: async (_v, p) => {
        reads.push(p);
        return texts.get(p) ?? null;
      },
      db,
    };
    const version = (p: string, content: string) => db.run('INSERT INTO file_versions (vault_id, file_id, path, content, author, created_at) VALUES (?, ?, ?, ?, ?, ?)', 'v1', ids.get(p), p, content, null, OLD);
    return { db, deps, texts, ids, reads, version };
  };

  it('an existing daily note whose only change is the section is neither counted, nor in the fingerprint, nor sent', async () => {
    const s = setup({ 'Plan.md': 'Neuer Plan', 'Tag.md': '# 30. Oktober\n\nNotiz von gestern' });
    s.version('Plan.md', 'Alter Plan');
    s.version('Tag.md', '# 30. Oktober\n\nNotiz von gestern');
    // Before the review went in: the daily note did not change (its time only), as before it counts by time.
    const before = await changedNotes(s.deps, DAY);
    s.texts.set('Tag.md', withReviewSection(s.texts.get('Tag.md')!, SECTION));
    const after = await changedNotes(s.deps, DAY);
    expect(after.notes.map((n) => n.path)).toEqual(['Plan.md']);
    const material = await reviewMaterial(s.deps, after.notes, DAY);
    expect(material.notes.map((n) => n.path)).toEqual(['Plan.md']);
    expect(material.text).not.toMatch(/Tagesrückblick|Mock-Änderung|Tag/);
    // A second "In Tagesnotiz" (another language) changes nothing either.
    s.texts.set('Tag.md', withReviewSection(s.texts.get('Tag.md')!, '## Daily review (AI)\n\n- [[Plan]]: changed.\n'));
    expect((await changedNotes(s.deps, DAY)).fingerprint).toBe(after.fingerprint);
    expect(before.notes).toHaveLength(2);
    // Each note read once per review (the material takes the text changedNotes read).
    s.reads.length = 0;
    await reviewMaterial(s.deps, (await changedNotes(s.deps, DAY)).notes, DAY);
    expect(s.reads.sort()).toEqual(['Plan.md', 'Tag.md']);
  });

  it('putting the review into a note with real changes does not make the stored review stale; other changes still count', async () => {
    const s = setup({ 'Plan.md': 'Neuer Plan', 'Tag.md': '# 30. Oktober\n\nHeute: Zahnarzt' });
    s.version('Plan.md', 'Alter Plan');
    s.version('Tag.md', '# 30. Oktober');
    const first = await changedNotes(s.deps, DAY);
    expect(first.notes.map((n) => n.path).sort()).toEqual(['Plan.md', 'Tag.md']);
    s.texts.set('Tag.md', withReviewSection(s.texts.get('Tag.md')!, SECTION));
    const inserted = await changedNotes(s.deps, DAY);
    expect(inserted.notes.map((n) => n.path).sort()).toEqual(['Plan.md', 'Tag.md']);
    expect(inserted.fingerprint).toBe(first.fingerprint);
    const material = await reviewMaterial(s.deps, inserted.notes, DAY);
    expect(material.text).toContain('+ Heute: Zahnarzt');
    expect(material.text).not.toMatch(/Tagesrückblick|Mock-Änderung/);
    // Typed below the section: a real change, the stored review is stale.
    s.texts.set('Tag.md', `${s.texts.get('Tag.md')!}\n## Abends\nKino`);
    const typed = await changedNotes(s.deps, DAY);
    expect(typed.fingerprint).not.toBe(first.fingerprint);
    expect((await reviewMaterial(s.deps, typed.notes, DAY)).text).toContain('+ Kino');
  });

  it('a daily note made by "In Tagesnotiz" compares with its template; typing in it counts; protected notes are never read', async () => {
    const s = setup({ 'Plan.md': 'Neuer Plan', '2026-10-30.md': `# Vorlage\n\n${SECTION}`, 'Geheim.md': 'Geheim' }, { locked: ['Geheim.md'] });
    rememberReviewNote(s.db, s.ids.get('2026-10-30.md')!, '# Vorlage');
    const made = await changedNotes(s.deps, DAY);
    expect(made.notes.map((n) => n.path)).toEqual(['Plan.md']);
    expect(made.protected).toBe(1);
    expect(s.reads).not.toContain('Geheim.md');
    s.texts.set('2026-10-30.md', `# Vorlage\n\nEinkaufen\n\n${SECTION}`);
    const typed = await changedNotes(s.deps, DAY);
    expect(typed.notes.map((n) => n.path).sort()).toEqual(['2026-10-30.md', 'Plan.md']);
    const material = await reviewMaterial(s.deps, typed.notes, DAY);
    expect(material.text).toContain('+ Einkaufen');
    expect(material.text).not.toMatch(/Vorlage|Tagesrückblick/);
  });
});

describe('the section is only what the review wrote (B-6 M1, K1, K2, K3)', () => {
  const S = '## Tagesrückblick (KI)\n\n- [[Plan]]: x.\n';

  it('text written below the section is no part of it: it counts and stays when the section is replaced', () => {
    const plain = withReviewSection('# 30. Okt\n\nMorgens', S) + '\nAbends: Kino mit Anna\n';
    expect(withoutReviewSection(plain)).toContain('Abends: Kino mit Anna');
    const deeper = withReviewSection('# 30. Okt\n\nMorgens', S) + '\n### Ideen\n- Buch lesen\n';
    expect(withoutReviewSection(deeper)).toContain('### Ideen\n- Buch lesen');
    // The reviewer's case: a second "In Tagesnotiz" keeps both.
    const both = withReviewSection('# 30. Okt\n\nMorgens', S) + '\nAbends: Kino mit Anna\n### Ideen\n- Buch lesen\n';
    const again = withReviewSection(both, '## Tagesrückblick (KI)\n\n- neu\n');
    expect(again).toBe('# 30. Okt\n\nMorgens\n\n## Tagesrückblick (KI)\n\n- neu\n\nAbends: Kino mit Anna\n### Ideen\n- Buch lesen\n');
    // Text right below the list (no blank line) keeps a blank line to the new section.
    const tight = withReviewSection('# T', S).replace(/\n$/, '\nGleich drunter\n');
    expect(withReviewSection(tight, '## Daily review (AI)\n\n- new\n')).toBe('# T\n\n## Daily review (AI)\n\n- new\n\nGleich drunter\n');
    // A section between other parts, replaced in place.
    expect(reviewSectionEdit('# T\n\n## Tagesrückblick (KI)\n- alt\n## Weiter\nx', '## H\n\n- neu\n')).toEqual({ from: 5, to: 34, insert: '## H\n\n- neu\n\n' });
  });

  it('R2-1: an indented sub-item in the review list belongs to it (replaced along, nothing old stays)', () => {
    const N = '## Tagesrückblick (KI)\n\n- neu\n';
    expect(withReviewSection('# T\n\n## Tagesrückblick (KI)\n\n- [[Plan]]: x.\n  - mein Unterpunkt\n- [[B]]: y.\n', N)).toBe('# T\n\n## Tagesrückblick (KI)\n\n- neu\n');
    expect(withoutReviewSection('# T\n\n## Tagesrückblick (KI)\n\n- a\n\tweiter\n\nText\n')).toBe('# T\n\n\nText\n');
  });

  it('R2-2: an empty review stays the same size however often it is put in', () => {
    const empty = reviewSection({ items: [] }, 'v1', [], 'Tagesrückblick (KI)');
    const once = withReviewSection('# T\n\nText', empty);
    expect(withReviewSection(once, empty)).toBe(once);
    expect(withReviewSection(withReviewSection(once, empty), empty)).toBe(once);
    const below = `${once}\nAbends\n`;
    expect(withReviewSection(below, empty)).toBe(below);
  });

  it('a CRLF note: the section is found; a heading in a code block is none', () => {
    const crlf = '# T\r\n\r\nText\r\n\r\n## Tagesrückblick (KI)\r\n\r\n- [[Plan]]: x.\r\n';
    expect(withoutReviewSection(crlf)).toBe('# T\r\n\r\nText\r\n\r\n');
    const code = '# T\n\n```md\n## Tagesrückblick (KI)\n\n- Beispiel\n```\n';
    expect(withoutReviewSection(code)).toBe(code);
    expect(withReviewSection(code, S)).toBe(`${code.replace(/\n$/, '')}\n\n${S}`);
  });

  const setup = (files: Record<string, string>) => {
    const db = new Database(':memory:');
    db.run("INSERT INTO users (id, username, display_name, password_hash, created_at) VALUES ('u','u','U','x','t')");
    db.run("INSERT INTO vaults (id, name, owner_id, created_at, updated_at) VALUES ('v1','V','u','t','t')");
    const texts = new Map(Object.entries(files));
    const ids = new Map([...texts.keys()].map((p, i) => [p, `f-${i}`]));
    for (const [p, id] of ids) db.run('INSERT INTO files (id, vault_id, path) VALUES (?, ?, ?)', id, 'v1', p);
    const deps: ReviewDeps = {
      vaults: [{ id: 'v1', name: 'V' }],
      tree: async () => new Map([...texts.keys()].map((p) => [p, { path: p, type: 'file', id: ids.get(p), mtime: LATER } as TreeEntry])),
      locked: () => () => false,
      readText: async (_v, p) => texts.get(p) ?? null,
      db,
    };
    const version = (p: string, content: string) => db.run('INSERT INTO file_versions (vault_id, file_id, path, content, author, created_at) VALUES (?, ?, ?, ?, ?, ?)', 'v1', ids.get(p), p, content, null, OLD);
    return { deps, texts, version };
  };

  it('the review: text below the section counts; a CRLF daily note with only the section does not', async () => {
    const s = setup({ 'Tag.md': `# 30. Okt\n\nMorgens\n\n${S}\nAbends: Kino mit Anna\n`, 'Crlf.md': `# T\r\n\r\nAlt\r\n\r\n${S.replace(/\n/g, '\r\n')}` });
    s.version('Tag.md', '# 30. Okt\n\nMorgens');
    s.version('Crlf.md', '# T\r\n\r\nAlt');
    const changed = await changedNotes(s.deps, DAY);
    expect(changed.notes.map((n) => n.path)).toEqual(['Tag.md']);
    expect((await reviewMaterial(s.deps, changed.notes, DAY)).text).toContain('+ Abends: Kino mit Anna');
  });

  it('K3: a new note with the section and else only headings is no change; with text it is', async () => {
    const s = setup({ '2026-10-30.md': `# Donnerstag, 30. Oktober 2026\n\n${S}`, 'Neu.md': `# Neu\n\nEinkaufen\n\n${S}`, 'Leer.md': '# Nur ein Titel' });
    const changed = await changedNotes(s.deps, DAY);
    // A heading-only note without the section stays a new note (the user made it).
    expect(changed.notes.map((n) => n.path).sort()).toEqual(['Leer.md', 'Neu.md']);
  });
});

describe('"In Tagesnotiz" on the server (B-6)', () => {
  let server: TestServer;
  let admin: Client;
  beforeAll(async () => {
    server = await startServer({ ai: { secretKey: null, mockProvider: true } });
    admin = await setupAdmin(server);
    const conn = (await admin.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${server.url}/api/v1/_test/llm` })).body.connection;
    const models = (await admin.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
    for (const m of models) await admin.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
    await admin.put('/admin/ai/settings', { enabled: true, rateLimitPerMinute: 600, followUps: false, memory: false, autoTitle: false });
  });
  afterAll(() => server?.close());

  it('a daily note it makes is no change: the count stays, the review is not stale, "Neu" does not send it', async () => {
    const user = await createUser(admin, server, 'eva-review', { capabilities: ['ai.use'] });
    const vault = (await admin.post('/vaults', { name: 'Eva' })).body.vault.id as string;
    expect((await admin.put(`/vaults/${vault}/members/${(await user.get('/auth/me')).body.user.id}`, { role: 'editor' })).status).toBe(200);
    expect((await user.post(`/vaults/${vault}/files`, { path: 'Plan.md', type: 'file', content: 'Offener Plan' })).status).toBe(200);
    const state = async () => (await user.get('/ai/daily-review?since=today&timeZone=UTC')).body;
    expect((await state()).changed).toBe(1);
    expect((await user.post('/ai/daily-review', { since: 'today', timeZone: 'UTC' })).status).toBe(200);
    const made = await user.post('/ai/daily-review/insert', { vaultId: vault, path: '2026-10-30.md', since: 'today', timeZone: 'UTC', create: '# Donnerstag, 30. Oktober 2026\n' });
    expect(made.body).toEqual({ path: '2026-10-30.md', created: true });
    expect(await state()).toMatchObject({ changed: 1, stale: false });
    const again = await user.post('/ai/daily-review', { since: 'today', timeZone: 'UTC' });
    expect(again.body.review.items.map((i: { note: { path: string } | null }) => i.note?.path)).toEqual(['Plan.md']);
    const prompt = ((await new Client(server.url).get('/_test/llm/last')).body.last as { messages: { content: string }[] }).messages.at(-1)!.content;
    expect(prompt).not.toMatch(/Tagesrückblick|Mock-Änderung|Donnerstag|2026-10-30/);
  });
});

describe('vault knowledge shows the words as the question wrote them (B-8)', () => {
  it('searches folded, shows the original spelling (one per folded word)', () => {
    const r = searchTerms('Wann fährt der Zug nach Kiel? Fahrt Kiel');
    expect(r.words).toEqual(expect.arrayContaining(['fahrt', 'kiel']));
    expect(r.words).not.toContain('fährt');
    expect(r.shown[r.words.indexOf('fahrt')]).toBe('fährt');
    expect(r.shown[r.words.indexOf('kiel')]).toBe('Kiel');
    expect(r.shown).toHaveLength(r.words.length);
    expect(searchWords('Wann fährt der Zug nach Kiel?')).toEqual(searchTerms('Wann fährt der Zug nach Kiel?').words);
  });
});
