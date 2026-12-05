/** A piece of a word diff: kept, removed from the old text or added in the new one. */
export interface DiffPart {
  type: 'same' | 'del' | 'ins';
  text: string;
}

/** Words, runs of white space and single other characters (punctuation stays its own token). */
const TOKEN = /\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu;
/** Above this table size (tokens × tokens) the diff is coarse: common start and end, the middle replaced. */
const MAX_CELLS = 4_000_000;

/**
 * Word diff of two texts (2.15.0, "Korrigieren"/"Umformulieren" shown like tracked changes): longest common
 * subsequence of tokens, neighbouring pieces of the same kind merged. Joining the `same` and `del` parts gives the
 * old text, `same` and `ins` the new one.
 */
export function wordDiff(a: string, b: string): DiffPart[] {
  const x = a.match(TOKEN) ?? [];
  const y = b.match(TOKEN) ?? [];
  // Common start and end first: cheap and keeps the table small.
  let start = 0;
  while (start < x.length && start < y.length && x[start] === y[start]) start++;
  let end = 0;
  while (end < x.length - start && end < y.length - start && x[x.length - 1 - end] === y[y.length - 1 - end]) end++;
  const xs = x.slice(start, x.length - end);
  const ys = y.slice(start, y.length - end);
  const parts: DiffPart[] = [];
  const push = (type: DiffPart['type'], text: string) => {
    if (!text) return;
    const last = parts[parts.length - 1];
    if (last && last.type === type) last.text += text;
    else parts.push({ type, text });
  };
  push('same', x.slice(0, start).join(''));
  if (xs.length * ys.length > MAX_CELLS) {
    push('del', xs.join(''));
    push('ins', ys.join(''));
  } else {
    // lcs[i][j]: length of the common subsequence of xs[i..] and ys[j..].
    const n = xs.length;
    const m = ys.length;
    const lcs = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i][j] = xs[i] === ys[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && xs[i] === ys[j]) {
        push('same', xs[i]);
        i++;
        j++;
      } else if (j < m && (i === n || lcs[i][j + 1] >= lcs[i + 1][j])) {
        push('ins', ys[j++]);
      } else {
        push('del', xs[i++]);
      }
    }
  }
  push('same', x.slice(x.length - end).join(''));
  return tidy(parts);
}

/**
 * A lone space kept between two changes splits them into many small pieces ("a b" → "c d"): such spaces join the
 * changes on both sides, so the result reads as one replaced phrase. Within a change the old text comes first.
 */
function tidy(parts: DiffPart[]): DiffPart[] {
  type Block = { same: string } | { del: string; ins: string };
  const blocks: Block[] = [];
  for (const p of parts) {
    const last = blocks[blocks.length - 1];
    if (p.type === 'same') {
      if (last && 'same' in last) last.same += p.text;
      else blocks.push({ same: p.text });
    } else if (last && !('same' in last)) last[p.type] += p.text;
    else blocks.push(p.type === 'del' ? { del: p.text, ins: '' } : { del: '', ins: p.text });
  }
  const merged: Block[] = [];
  for (let k = 0; k < blocks.length; k++) {
    const b = blocks[k];
    const prev = merged[merged.length - 1];
    const next = blocks[k + 1];
    if ('same' in b && /^\s+$/.test(b.same) && prev && !('same' in prev) && next && !('same' in next)) {
      prev.del += b.same + next.del;
      prev.ins += b.same + next.ins;
      k++;
      continue;
    }
    merged.push({ ...b });
  }
  const out: DiffPart[] = [];
  for (const b of merged) {
    if ('same' in b) out.push({ type: 'same', text: b.same });
    else {
      if (b.del) out.push({ type: 'del', text: b.del });
      if (b.ins) out.push({ type: 'ins', text: b.ins });
    }
  }
  return out;
}

/** The number of changed places (a deletion next to an insertion counts once). */
export function changeCount(parts: DiffPart[]): number {
  let n = 0;
  for (let k = 0; k < parts.length; k++) if (parts[k].type !== 'same' && (k === 0 || parts[k - 1].type === 'same')) n++;
  return n;
}
