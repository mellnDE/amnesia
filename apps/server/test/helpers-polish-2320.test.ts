import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { aiHelperPatchSchema, type AiStep } from '@vault/shared';
import { collectAgyImages } from '../src/services/ai/antigravity.js';
import { webpName } from '../src/services/ai/file-store.js';
import { appendHelperText, cliHelperCall } from '../src/services/ai/helper-tools.js';
import { noteRenames, scrubAnswer, scrubServerPaths } from '../src/services/ai/path-scrub.js';
import { Database, MIGRATIONS } from '../src/db.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/**
 * 2.32, follow-ups of the example chat (register G-23, G-24, F-14, F-15, F-17): picture names without the image tool's
 * timestamp and with the extension of what is stored, server paths out of CLI texts, CLI helpers at their turn limit,
 * paragraphs between a helper's pieces of text, icon and tone of a helper.
 */

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');

describe('picture names (G-23)', () => {
  it('a stored WebP is named .webp', () => {
    expect(webpName('chart.png')).toBe('chart.webp');
    expect(webpName('foto.JPEG')).toBe('foto.webp');
    expect(webpName('ohne-endung')).toBe('ohne-endung.webp');
    expect(webpName(`${'x'.repeat(300)}.png`).length).toBeLessThanOrEqual(200);
  });

  it('the image tool\'s timestamp goes; the same name twice in a run gets a number', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-names-'));
    const since = Date.now();
    fs.writeFileSync(path.join(root, 'docker_workflow_1795799676401.jpg'), PNG);
    fs.writeFileSync(path.join(root, 'docker_workflow_1795799676999.jpg'), Buffer.concat([PNG, Buffer.from([1])]));
    fs.writeFileSync(path.join(root, 'version_2.png'), Buffer.concat([PNG, Buffer.from([2])]));
    const got = collectAgyImages([root], since).map((g) => [g.name, g.from]);
    expect(got).toHaveLength(3);
    expect(got).toEqual(
      expect.arrayContaining([
        ['docker_workflow.jpg', expect.stringMatching(/^docker_workflow_\d+\.jpg$/)],
        ['docker_workflow-2.jpg', expect.stringMatching(/^docker_workflow_\d+\.jpg$/)],
        // A short number is part of the name, no timestamp.
        ['version_2.png', 'version_2.png'],
      ]),
    );
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('renames: the CLI\'s name → the stored one, only for attached files', () => {
    const map = new Map<string, string>();
    noteRenames(map, [{ name: 'wal.jpg', from: 'wal_1795799188943.jpg' }, { name: 'weg.png', from: 'weg_1795799188944.png' }, { name: 'ohne.png' }], [{ name: 'wal.webp' }]);
    expect([...map]).toEqual([['wal_1795799188943.jpg', 'wal.webp']]);
  });
});

describe('server paths in CLI texts (G-24)', () => {
  const renames = new Map([['designer_gen_workflow_1795799676401.jpg', 'designer_gen_workflow.webp']]);
  const link = '[designer_gen_workflow_1795799676401.jpg](file:///data/antigravity/accounts/YAR7hNeBdq_9jG-n/.gemini/antigravity-cli/brain/96bec78f-a5df/designer_gen_workflow_1795799676401.jpg)';

  it('a link to the account folder becomes the stored name', () => {
    expect(scrubServerPaths(`1. **${link}**`, renames)).toBe('1. **`designer_gen_workflow.webp`**');
  });

  it('another label stays, bare paths and file URLs go, names without a path are renamed', () => {
    expect(scrubServerPaths('[Das Bild](file:///tmp/vagy-x/bild.png)')).toBe('Das Bild (`bild.png`)');
    expect(scrubServerPaths('liegt unter /data/antigravity/accounts/abc/.gemini/x/bild.png.')).toBe('liegt unter `bild.png`.');
    expect(scrubServerPaths('siehe file:///home/vault/data/x.pdf')).toBe('siehe `x.pdf`');
    expect(scrubServerPaths('Datei designer_gen_workflow_1795799676401.jpg ist fertig', renames)).toBe('Datei designer_gen_workflow.webp ist fertig');
    // Web links and ordinary paths stay.
    const plain = 'Siehe [Doku](https://example.com/a.png) und /etc/hosts.';
    expect(scrubServerPaths(plain)).toBe(plain);
  });

  it('a stored answer: the offsets of its text steps move with the edits', () => {
    const first = 'Hier ist das Bild: ';
    const second = `${link}\n\nFertig.`;
    const content = first + second;
    const steps: AiStep[] = [
      { kind: 'text', from: 0, to: first.length },
      { kind: 'search', queries: ['x'] },
      { kind: 'text', from: first.length, to: content.length },
    ];
    const out = scrubAnswer(content, steps, renames)!;
    expect(out.content).toBe('Hier ist das Bild: `designer_gen_workflow.webp`\n\nFertig.');
    const texts = out.steps!.filter((s): s is Extract<AiStep, { kind: 'text' }> => s.kind === 'text').map((s) => out.content.slice(s.from, s.to));
    expect(texts).toEqual(['Hier ist das Bild: ', '`designer_gen_workflow.webp`\n\nFertig.']);
    expect(scrubAnswer('nichts zu tun', steps)).toBeNull();
  });
});

describe('CLI helpers (F-14, F-15)', () => {
  it('calls past the helper\'s turns are refused, the last one says so', () => {
    expect([0, 1, 4, 5, 6, 9].map((t) => cliHelperCall(t, 6))).toEqual(['run', 'run', 'run', 'last', 'refuse', 'refuse']);
    expect(cliHelperCall(0, 1)).toBe('last');
  });

  it('a piece of text after a tool starts a new paragraph', () => {
    expect(appendHelperText('Überlappung behoben.', 'Bild 2 passt jetzt.', true)).toBe('Überlappung behoben.\n\nBild 2 passt jetzt.');
    expect(appendHelperText('Bild 1', ' ist fertig.', false)).toBe('Bild 1 ist fertig.');
    expect(appendHelperText('', 'Start', true)).toBe('Start');
    expect(appendHelperText('Zeile\n', 'weiter', true)).toBe('Zeile\nweiter');
  });
});

describe('icon and tone of a helper (F-17)', () => {
  let server: TestServer;
  let alice: Client;
  let model = '';

  beforeAll(async () => {
    server = await startServer({ ai: { secretKey: null, mockProvider: true } });
    const admin = await setupAdmin(server);
    alice = await createUser(admin, server, 'alice', { capabilities: ['ai.use'] });
    const conn = (await admin.post('/admin/ai/connections', { name: 'Mock', type: 'openai', baseUrl: `${server.url}/api/v1/_test/llm` })).body.connection;
    const list = (await admin.post(`/admin/ai/connections/${conn.id}/sync`)).body.models as { id: string; modelId: string }[];
    for (const m of list) await admin.patch(`/admin/ai/models/${m.id}`, { enabled: true, ...(m.modelId === 'mock-model' ? { isDefault: true } : {}) });
    model = list.find((m) => m.modelId === 'mock-model')!.id;
    await admin.put('/admin/ai/settings', { enabled: true, followUps: false, autoTitle: false, memory: false });
  });
  afterAll(() => server.close());

  it('stored, kept when left out, cleared with null; bad values refused', async () => {
    const h = (await alice.post('/ai/helpers', { name: 'Designer', modelId: model, description: 'Bilder', instructions: 'Nur Bilder.', icon: 'palette', color: 'pink' })).body.helper;
    expect(h).toMatchObject({ icon: 'palette', color: 'pink', instructions: 'Nur Bilder.' });
    // A PATCH of the name keeps icon, tone and the instructions (these were emptied before: default '' in the patch).
    const renamed = (await alice.patch(`/ai/helpers/${h.id}`, { name: 'Gestalter' })).body.helper;
    expect(renamed).toMatchObject({ name: 'Gestalter', icon: 'palette', color: 'pink', instructions: 'Nur Bilder.' });
    const cleared = (await alice.patch(`/ai/helpers/${h.id}`, { icon: null, color: null })).body.helper;
    expect(cleared).toMatchObject({ icon: null, color: null });
    for (const bad of [{ icon: 'Palette!' }, { icon: '../x' }, { color: 'magenta' }, { color: '#ff00ff' }]) {
      expect((await alice.patch(`/ai/helpers/${h.id}`, bad)).status).toBe(400);
    }
    expect(aiHelperPatchSchema.parse({ name: 'X' })).toEqual({ name: 'X' });
    const plain = (await alice.post('/ai/helpers', { name: 'Coder', modelId: model, description: 'Code' })).body.helper;
    expect(plain).toMatchObject({ icon: null, color: null });
  });

  it('the migration adds the columns', () => {
    const db = new Database(':memory:');
    expect(MIGRATIONS.some((m) => m.includes('ALTER TABLE ai_helpers ADD COLUMN icon'))).toBe(true);
    const cols = db.all<{ name: string }>('PRAGMA table_info(ai_helpers)').map((c) => c.name);
    expect(cols).toEqual(expect.arrayContaining(['icon', 'color']));
    db.close();
  });
});
