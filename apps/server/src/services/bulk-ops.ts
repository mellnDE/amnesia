import { webcrypto } from 'node:crypto';
import type * as Y from 'yjs';
import { applyTextOps, type TextOp } from '@vault/shared';

/** Ops from which on a change goes into the document under a client id of its own (see applyTextOpsBulk). */
export const BULK_OPS = 1000;

/**
 * Applies text ops to the realtime text, inside the caller's transaction. Many ops (a link renamed 150 000 times in
 * one note, an external change of 20 000 lines) go in under a fresh client id: Yjs keeps the items of each client in
 * one array sorted by clock and splits an item by inserting into that array. Under the document's own id every split
 * of the loaded text moved all items this very change had inserted before it – quadratic (2.19: 10–14 s for 150 000
 * links in a 3.6 MB note, and the same again in every browser applying the update). Under a fresh id the new items go
 * to an array of their own and the splits of the loaded text happen at its end. Fresh ids are common in Yjs (every
 * connection brings one); the document's own id is back right after.
 */
export function applyTextOpsBulk(doc: Y.Doc, text: Y.Text, ops: TextOp[]): void {
  if (ops.length < BULK_OPS) return applyTextOps(text, ops);
  const own = doc.clientID;
  let id = own;
  while (id === own || id === 0 || doc.store.clients.has(id)) id = webcrypto.getRandomValues(new Uint32Array(1))[0]!;
  doc.clientID = id;
  try {
    applyTextOps(text, ops);
  } finally {
    doc.clientID = own;
  }
}
