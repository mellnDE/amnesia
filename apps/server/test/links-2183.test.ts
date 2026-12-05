import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseDocument } from 'yaml';
import { splitFrontmatter } from '@vault/markdown';
import { Client, createUser, setupAdmin, startServer, waitFor, type TestServer } from './helpers.js';

/** 2.18.3 W5-L: renaming like Obsidian – name clashes (Q-173), comments (Q-175), properties (Q-171, Q-176). */

let server: TestServer;
let alice: Client;
let vaultId: string;

const write = (p: string, content: string) => alice.put(`/vaults/${vaultId}/content?path=${encodeURIComponent(p)}`, { content });
const read = async (p: string) => (await alice.get(`/vaults/${vaultId}/content?path=${encodeURIComponent(p)}`)).body.content as string;
const links = async (p: string) => (await alice.get(`/vaults/${vaultId}/links?path=${encodeURIComponent(p)}`)).body.backlinks as { path: string; places?: { snippet: string }[] }[];
const backlinks = async (p: string) => (await links(p)).map((b) => b.path).sort();
const move = (from: string, to: string) => alice.patch(`/vaults/${vaultId}/files`, { from, to });

beforeAll(async () => {
  server = await startServer();
  await server.services.workspace.watcherReady();
  const admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice');
  vaultId = (await alice.post('/vaults', { name: 'Links 2183' })).body.vault.id;
});
afterAll(() => server.close());

describe('Q-173: renaming onto a name another file has', () => {
  it('short links to the other file get its path, also in notes that do not link the renamed file (s9)', async () => {
    await write('A/Projekt.md', 'a\n');
    await write('X/Eins.md', '1\n');
    await write('X/Q.md', '[[Projekt]] [[Eins]]\n');
    await write('Root.md', '[[Projekt]]\n');
    await write('X/Neu/Sub.md', '[[Projekt]]\n');
    await write('Bilder/logo.txt', 'logo\n');
    await write('X/alt.txt', 'alt\n');
    await write('X/Bild-Q.md', '![[logo.txt]]\n');
    await waitFor(async () => (await backlinks('A/Projekt.md')).length === 3 && (await backlinks('Bilder/logo.txt')).length === 1, 5000, 'indexed');

    expect((await move('X/Eins.md', 'X/Projekt.md')).status).toBe(200);
    await waitFor(async () => (await read('Root.md')).includes('A/'), 5000, 'Root.md updated');
    expect(await read('Root.md')).toBe('[[A/Projekt]]\n');
    expect(await read('X/Neu/Sub.md')).toBe('[[A/Projekt]]\n');
    expect(await read('X/Q.md')).toBe('[[A/Projekt]] [[X/Projekt]]\n');

    expect((await move('X/alt.txt', 'X/logo.txt')).status).toBe(200);
    await waitFor(async () => (await read('X/Bild-Q.md')).includes('Bilder/'), 5000, 'embed updated');
    expect(await read('X/Bild-Q.md')).toBe('![[Bilder/logo.txt]]\n');
    await waitFor(async () => (await backlinks('A/Projekt.md')).length === 3, 5000, 'backlinks kept');
    expect(await backlinks('A/Projekt.md')).toEqual(['Root.md', 'X/Neu/Sub.md', 'X/Q.md']);
    expect(await backlinks('X/Projekt.md')).toEqual(['X/Q.md']);
  });
});

describe('Q-175: links in %% comments', () => {
  it('are backlinks with their place and follow a rename', async () => {
    await write('Kommentar/Ziel K.md', 'z\n');
    await write('Kommentar/K.md', 'Text %%[[Ziel K]]%% und `[[Ziel K]]`\n');
    await waitFor(async () => (await backlinks('Kommentar/Ziel K.md')).length === 1, 5000, 'comment link indexed');
    expect((await links('Kommentar/Ziel K.md'))[0].places?.map((p) => p.snippet)).toEqual(['Text %%<mark>[[Ziel K]]</mark>%% und `[[Ziel K]]`']);
    await move('Kommentar/Ziel K.md', 'Kommentar/Ziel K2.md');
    await waitFor(async () => (await read('Kommentar/K.md')).includes('K2'), 5000, 'comment link updated');
    expect(await read('Kommentar/K.md')).toBe('Text %%[[Ziel K2]]%% und `[[Ziel K]]`\n');
  });
});

describe('Q-171/Q-176: links in properties', () => {
  it("a \"'\" in the new name keeps the frontmatter valid; a whole-value Markdown link is a backlink and follows", async () => {
    await write('Eigen/Ziel F.md', 'z\n');
    await write('Eigen/F.md', "---\nsingle: '[[Ziel F]]'\nmd: \"[m](Ziel%20F.md)\"\ntags: [eigen2183]\n---\nText\n");
    await waitFor(async () => (await backlinks('Eigen/Ziel F.md')).length === 1, 5000, 'property links indexed');
    await move('Eigen/Ziel F.md', "Eigen/Rock'n'Roll & mehr.md");
    await waitFor(async () => (await read('Eigen/F.md')).includes('Rock'), 5000, 'properties updated');
    const text = await read('Eigen/F.md');
    expect(parseDocument(splitFrontmatter(text).raw ?? '').errors).toEqual([]);
    expect(splitFrontmatter(text).frontmatter).toEqual({ single: "[[Rock'n'Roll & mehr]]", md: "[m](Rock'n'Roll%20&%20mehr.md)", tags: ['eigen2183'] });
    await waitFor(async () => (await backlinks("Eigen/Rock'n'Roll & mehr.md")).length === 1, 5000, 'backlink follows');
    const tags = (await alice.get(`/vaults/${vaultId}/tags`)).body;
    expect(JSON.stringify(tags)).toContain('eigen2183');
  });
});
