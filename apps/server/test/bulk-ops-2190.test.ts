import fs from 'node:fs';
import path from 'node:path';
import * as Y from 'yjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyTextOps, textDiffOps } from '@vault/shared';
import { applyTextOpsBulk, BULK_OPS } from '../src/services/bulk-ops.js';
import { setupAdmin, startServer, waitFor, type Client, type TestServer } from './helpers.js';

/*
 * 2.19 (large notes): renaming a file linked 150 000 times in a 3.6 MB note blocked the server for 10–16 s. Not the
 * rewrite nor the diff: Yjs keeps every client's items in one array sorted by clock and splits an item by inserting
 * into that array – with the document's own client id each split of the loaded text moved every item this change had
 * inserted before it (quadratic). Many ops now go in under a fresh client id. Measured by counting the elements
 * `Array#splice` moves (no wall-clock limits on a busy machine).
 */

/** Elements moved by inserting splices while `fn` runs. */
function spliceMoves(fn: () => unknown): number {
  const orig = Array.prototype.splice;
  let moved = 0;
  Array.prototype.splice = function (this: unknown[], start: number, del?: number, ...items: unknown[]) {
    if (items.length) moved += Math.max(0, this.length - (start < 0 ? this.length + start : start) - (del ?? 0));
    // eslint-disable-next-line prefer-rest-params
    return orig.apply(this, arguments as unknown as [number, number, ...unknown[]]);
  } as typeof orig;
  try {
    fn();
  } finally {
    Array.prototype.splice = orig;
  }
  return moved;
}

function bigNote(links: number, target: string): string {
  let s = '';
  for (let i = 0; i < links; i++) s += (i % 6 === 0 ? '\n' : ' ') + `Text mit [[${target}]] dazu`;
  return s + '\n';
}

describe('applyTextOpsBulk', () => {
  const before = bigNote(20_000, 'Ziel');
  const after = before.replaceAll('[[Ziel]]', '[[Neu]]');
  const ops = textDiffOps(before, after);

  it('many ops: linear in Yjs, same text, own client id back afterwards', () => {
    expect(ops.length).toBeGreaterThan(BULK_OPS);
    const doc = new Y.Doc();
    const text = doc.getText('content');
    text.insert(0, before);
    const own = doc.clientID;
    const peer = new Y.Doc();
    Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc));
    const updates: Uint8Array[] = [];
    doc.on('update', (u: Uint8Array) => updates.push(u));
    const moved = spliceMoves(() => doc.transact(() => applyTextOpsBulk(doc, text, ops)));
    expect(text.toString()).toBe(after);
    expect(doc.clientID).toBe(own);
    expect(doc.store.clients.size).toBe(2);
    // One update for the clients; they get the same text.
    expect(updates).toHaveLength(1);
    Y.applyUpdate(peer, updates[0]!);
    expect(peer.getText('content').toString()).toBe(after);
    // Typing afterwards goes under the document's own id again.
    text.insert(0, 'Neu: ');
    expect(doc.store.clients.size).toBe(2);
    // The same with the document's own id: every split moves what was inserted before (quadratic, ~10^8 here).
    const plain = new Y.Doc();
    const ptext = plain.getText('content');
    ptext.insert(0, before);
    const movedPlain = spliceMoves(() => plain.transact(() => applyTextOps(ptext, ops)));
    expect(ptext.toString()).toBe(after);
    expect(movedPlain).toBeGreaterThan(50_000_000);
    expect(moved).toBeLessThan(1_000_000);
  });

  it('few ops: as before (the document own id)', () => {
    const doc = new Y.Doc();
    const text = doc.getText('content');
    text.insert(0, 'Ein [[Ziel]] hier');
    doc.transact(() => applyTextOpsBulk(doc, text, textDiffOps(text.toString(), 'Ein [[Neu]] hier')));
    expect(text.toString()).toBe('Ein [[Neu]] hier');
    expect(doc.store.clients.size).toBe(1);
  });
});

describe('rename of a target linked 30 000 times in a large note', () => {
  let server: TestServer;
  let admin: Client;
  let vaultId: string;
  beforeAll(async () => {
    server = await startServer({ watchFiles: false });
    admin = await setupAdmin(server);
    vaultId = (await admin.post('/vaults', { name: 'Gross' })).body.vault.id;
    fs.mkdirSync(path.join(server.dataDir, 'vaults', vaultId), { recursive: true });
    fs.writeFileSync(path.join(server.dataDir, 'vaults', vaultId, 'Gross.md'), bigNote(30_000, 'Ziel'));
    fs.writeFileSync(path.join(server.dataDir, 'vaults', vaultId, 'Ziel.md'), 'Ziel\n');
  }, 120_000);
  afterAll(() => server.close());

  it('the links are rewritten through the realtime document without quadratic work in Yjs', { timeout: 300_000 }, async () => {
    await admin.get(`/vaults/${vaultId}/tree`);
    // No client in this process (its own update would be counted too): the server side of the rename alone. The
    // rename goes through the realtime document whether a client has it open or not.
    const orig = Array.prototype.splice;
    let moved = 0;
    Array.prototype.splice = function (this: unknown[], start: number, del?: number, ...items: unknown[]) {
      if (items.length) moved += Math.max(0, this.length - start - (del ?? 0));
      // eslint-disable-next-line prefer-rest-params
      return orig.apply(this, arguments as unknown as [number, number, ...unknown[]]);
    } as typeof orig;
    let status = 0;
    try {
      status = (await admin.patch(`/vaults/${vaultId}/files`, { from: 'Ziel.md', to: 'Neu.md' })).status;
    } finally {
      Array.prototype.splice = orig;
    }
    expect(status).toBe(200);
    await waitFor(() => fs.readFileSync(path.join(server.dataDir, 'vaults', vaultId, 'Gross.md'), 'utf8').split('[[Neu]]').length === 30_001, 60_000, 'on disk');
    // Quadratic before: ~4.5·10^8 element moves for 30 000 links (2.18.3); now a small multiple of the links.
    expect(moved).toBeLessThan(5_000_000);
  });
});
