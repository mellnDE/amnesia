import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client, createUser, setupAdmin, startServer, waitFor, type TestServer } from './helpers.js';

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
  vaultId = (await alice.post('/vaults', { name: 'Links' })).body.vault.id;
});
afterAll(() => server.close());

describe('Q-31: links in properties and [[x\\|Alias]] in tables', () => {
  it('are backlinks and are rewritten on rename (pointing to the right one of two same-named notes)', async () => {
    await write('Ordner/Ziel.md', '# Ziel\n');
    await write('Anderes/Ziel.md', '# Anderes Ziel\n');
    await write('Eigenschaft.md', '---\nverweis: "[[Ordner/Ziel]]"\n---\nText\n');
    await write('Tabelle.md', '| Link |\n|---|\n| [[Ordner/Ziel\\|Alias]] |\n');
    await write('Markdown.md', '[a](<Ordner/Ziel.md>)\n');
    await waitFor(async () => (await backlinks('Ordner/Ziel.md')).length === 3, 5000, 'backlinks indexed');
    expect(await backlinks('Ordner/Ziel.md')).toEqual(['Eigenschaft.md', 'Markdown.md', 'Tabelle.md']);
    expect(await backlinks('Anderes/Ziel.md')).toEqual([]);

    await alice.patch(`/vaults/${vaultId}/files`, { from: 'Ordner/Ziel.md', to: 'Ordner/Ende.md' });
    await waitFor(async () => (await read('Tabelle.md')).includes('Ende'), 5000, 'table link updated');
    expect(await read('Tabelle.md')).toBe('| Link |\n|---|\n| [[Ende\\|Alias]] |\n');
    await waitFor(async () => (await read('Eigenschaft.md')).includes('Ende'), 5000, 'property link updated');
    expect(await read('Eigenschaft.md')).toBe('---\nverweis: "[[Ende]]"\n---\nText\n');
    await waitFor(async () => (await read('Markdown.md')).includes('Ende'), 5000, 'markdown link updated');
    expect(await read('Markdown.md')).toBe('[a](<Ordner/Ende.md>)\n');
  });
});
