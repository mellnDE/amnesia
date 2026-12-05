import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, createUser, setupAdmin, startServer, waitFor, type TestServer } from './helpers.js';

/** 2.18.2 Welle 4 (W4-L): relative wikilinks of a moved note (Q-133), reference definitions as backlinks (Q-140). */

let server: TestServer;
let alice: Client;
let vaultId: string;

const write = (p: string, content: string) => alice.put(`/vaults/${vaultId}/content?path=${encodeURIComponent(p)}`, { content });
const read = async (p: string) => (await alice.get(`/vaults/${vaultId}/content?path=${encodeURIComponent(p)}`)).body.content as string;
const backlinks = async (p: string) => ((await alice.get(`/vaults/${vaultId}/links?path=${encodeURIComponent(p)}`)).body.backlinks as { path: string }[]).map((b) => b.path).sort();

beforeAll(async () => {
  server = await startServer();
  await server.services.workspace.watcherReady();
  const admin = await setupAdmin(server);
  alice = await createUser(admin, server, 'alice');
  vaultId = (await alice.post('/vaults', { name: 'Links W4' })).body.vault.id;
});
afterAll(() => server.close());

describe('Q-133: moving a note with relative wikilinks', () => {
  it('[[../Ziel]] and [[./Bild]] are computed anew; backlinks follow', async () => {
    await write('Ziel.md', '# Ziel\n');
    await alice.put(`/vaults/${vaultId}/content?path=${encodeURIComponent('Sub/Bild.md')}`, { content: 'Bild\n' });
    await write('Sub/Quelle.md', 'Siehe [[../Ziel]] und [[./Bild]].\n');
    await waitFor(async () => (await backlinks('Ziel.md')).length === 1, 5000, 'backlink indexed');
    expect(await backlinks('Sub/Bild.md')).toEqual(['Sub/Quelle.md']);

    await alice.patch(`/vaults/${vaultId}/files`, { from: 'Sub/Quelle.md', to: 'Tief/Er/Quelle.md' });
    await waitFor(async () => (await read('Tief/Er/Quelle.md')).includes('../../Ziel'), 5000, 'relative links updated');
    expect(await read('Tief/Er/Quelle.md')).toBe('Siehe [[../../Ziel]] und [[../../Sub/Bild]].\n');
    await waitFor(async () => (await backlinks('Ziel.md')).includes('Tief/Er/Quelle.md'), 5000, 'backlink moved');
    expect(await backlinks('Sub/Bild.md')).toEqual(['Tief/Er/Quelle.md']);
  });
});

describe('Q-140: reference links', () => {
  it('a definition [r]: Kapitel.md is a backlink with its place and is rewritten on rename', async () => {
    await write('Ref/Kapitel.md', '# Kapitel\n');
    await write('Ref/Quelle.md', 'Siehe [hier][r].\n\n[r]: Kapitel.md\n');
    await waitFor(async () => (await backlinks('Ref/Kapitel.md')).length === 1, 5000, 'backlink indexed');
    const places = (await alice.get(`/vaults/${vaultId}/links?path=${encodeURIComponent('Ref/Kapitel.md')}`)).body.backlinks[0].places as { snippet: string }[];
    expect(places.map((p) => p.snippet)).toEqual(['<mark>[r]: Kapitel.md</mark>']);
    await alice.patch(`/vaults/${vaultId}/files`, { from: 'Ref/Kapitel.md', to: 'Ref/Neu Name.md' });
    await waitFor(async () => (await read('Ref/Quelle.md')).includes('Neu'), 5000, 'definition updated');
    expect(await read('Ref/Quelle.md')).toBe('Siehe [hier][r].\n\n[r]: Neu%20Name.md\n');
  });
});
