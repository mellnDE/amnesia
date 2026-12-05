import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { NoteEvent } from '../src/services/note-events.js';
import { Client, setupAdmin, startServer, type TestServer } from './helpers.js';

/**
 * 2.25 (R3-E02a): the first write into a vault whose tree was not loaded since the start (a new vault, or sync/API right
 * after a restart) gives a note event – exactly one. Before, `treeChanged` built the tree from the disk after the write,
 * found the file in it and reported nothing.
 */

let server: TestServer;
let admin: Client;
let vault: string;
let events: NoteEvent[] = [];

/** Forgets the vault's tree like a restart does (the next access builds it from the disk). */
const coldTree = () => (server.services.workspace as unknown as { trees: Map<string, unknown> }).trees.delete(vault);
const settle = () => new Promise((r) => setTimeout(r, 400));
const mine = () => events.filter((e) => e.vaultId === vault).map((e) => `${e.kind} ${e.path}`);

beforeAll(async () => {
  server = await startServer();
  admin = await setupAdmin(server);
  vault = (await admin.post('/vaults', { name: 'Kalt' })).body.vault.id;
  server.services.workspace.noteEvents.on((e) => events.push(e));
});
afterAll(async () => {
  await server.close();
});
beforeEach(() => {
  events = [];
});

describe('R3-E02a: note events with a tree not loaded yet', () => {
  it('the first note of a new vault (API) is reported once as created', async () => {
    expect((server.services.workspace as unknown as { trees: Map<string, unknown> }).trees.has(vault)).toBe(false);
    const r = await admin.post(`/vaults/${vault}/files`, { path: 'Erste.md', type: 'file', content: '# Erste' });
    expect(r.status).toBe(200);
    await settle();
    expect(mine()).toEqual(['created Erste.md']);
  });

  it('after a restart: a new note through PUT /content is reported once as created', async () => {
    coldTree();
    expect((await admin.put(`/vaults/${vault}/content?path=${encodeURIComponent('Neu/Zweite.md')}`, { content: 'Hallo' })).status).toBe(200);
    await settle();
    expect(mine()).toEqual(['created Neu/Zweite.md']);
  });

  it('after a restart: an upload (sync) is created, an overwrite changed – each once', async () => {
    coldTree();
    expect((await admin.put(`/vaults/${vault}/raw?path=Sync.md`, Buffer.from('eins'))).status).toBe(200);
    await settle();
    expect(mine()).toEqual(['created Sync.md']);
    events = [];
    coldTree();
    expect((await admin.put(`/vaults/${vault}/raw?path=Sync.md&overwrite=true`, Buffer.from('eins und zwei'))).status).toBe(200);
    await settle();
    expect(mine()).toEqual(['changed Sync.md']);
  });

  it('with the tree loaded nothing changes: one event per write, none twice', async () => {
    await server.services.workspace.tree(vault);
    await admin.post(`/vaults/${vault}/files`, { path: 'Dritte.md', type: 'file', content: 'x' });
    await admin.put(`/vaults/${vault}/raw?path=Sync.md&overwrite=true`, Buffer.from('drei'));
    await settle();
    expect(mine()).toEqual(['created Dritte.md', 'changed Sync.md']);
  });
});
