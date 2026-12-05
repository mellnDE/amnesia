// Deterministic embeddings for tests and AI_MOCK (2.19, K4): words hashed into a small vector (feature hashing), so
// texts with the same words are close – "similar notes" behave sensibly without a model.

export const MOCK_EMBED_DIMS = 64;

function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Unit vector of the words of `text` (lower case, letters and digits); no words → the first axis. */
export function mockEmbedding(text: string, dims = MOCK_EMBED_DIMS): number[] {
  const v = new Array<number>(dims).fill(0);
  for (const word of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    const h = fnv1a(word);
    v[h % dims] += (h >>> 16) & 1 ? 1 : -1;
  }
  let n = 0;
  for (const x of v) n += x * x;
  if (!n) {
    v[0] = 1;
    return v;
  }
  n = Math.sqrt(n);
  return v.map((x) => x / n);
}
