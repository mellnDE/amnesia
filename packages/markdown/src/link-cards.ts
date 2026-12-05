import { standaloneLink } from '@vault/shared';

/**
 * Link cards (2.24): a web link alone on a line of a top-level paragraph (`https://…` or `[Titel](https://…)`, the
 * rule of `standaloneLink`) becomes a placeholder `<div class="link-preview" data-url>` holding the plain link – the
 * app turns it into a card (and leaves the link when the preview fails). A paragraph with such a line is split into
 * the text before, the card, the text after (like note embeds). Only with `linkCards` (reading view, AI answers;
 * never the export). Runs before remarkVault (positions intact; it gives the pieces their `data-line`).
 */
export function remarkLinkCards() {
  return (tree: any, file: any) => {
    const source = String(file?.value ?? '');
    if (!source || !/https?:\/\//i.test(source)) return;
    const lines = source.split('\n');
    const out: any[] = [];
    let changed = false;
    for (const node of tree.children as any[]) {
      if (node.type !== 'paragraph' || !node.position) {
        out.push(node);
        continue;
      }
      const pieces = splitParagraph(node, lines);
      if (pieces) changed = true;
      out.push(...(pieces ?? [node]));
    }
    if (changed) tree.children = out;
  };
}

interface Token {
  node: any;
  line: number;
}

function splitParagraph(node: any, lines: string[]): any[] | null {
  const start = node.position.start.line;
  const end = node.position.end.line;
  /** Line number → the link alone on it. */
  const cards = new Map<number, string>();
  for (let n = start; n <= end; n++) {
    const text = lines[n - 1] ?? '';
    if (!/https?:\/\//i.test(text)) continue;
    const link = standaloneLink(text);
    if (link) cards.set(n, link.url);
  }
  if (!cards.size) return null;
  // The children as tokens with their line (text split at its line breaks). Runs before remarkVault: every child still
  // has its position.
  const tokens: Token[] = [];
  for (const c of node.children) {
    const line = c.position?.start.line ?? start;
    if (c.type === 'text' && c.value.includes('\n')) {
      const parts = c.value.split('\n');
      parts.forEach((p: string, i: number) => {
        if (i > 0) tokens.push({ node: { type: 'text', value: '\n' }, line: line + i - 1 });
        if (p) tokens.push({ node: { type: 'text', value: p }, line: line + i });
      });
    } else tokens.push({ node: c, line });
  }
  // Only lines whose link node is really there (the parser may have read the line otherwise, e.g. inside a link).
  const found = new Set<number>();
  for (const t of tokens) if (t.node.type === 'link' && cards.get(t.line) === t.node.url) found.add(t.line);
  if (!found.size) return null;
  const out: any[] = [];
  let run: Token[] = [];
  const blank = (t: Token) => t.node.type === 'break' || (t.node.type === 'text' && !t.node.value.trim());
  const flush = () => {
    while (run.length && blank(run[0])) run.shift();
    while (run.length && blank(run[run.length - 1])) run.pop();
    if (run.length) out.push(piece(node, run.map((t) => t.node), run[0].line));
    run = [];
  };
  for (const t of tokens) {
    if (!found.has(t.line)) {
      run.push(t);
      continue;
    }
    if (t.node.type !== 'link') continue;
    flush();
    out.push(card(node, t.node, t.line));
  }
  flush();
  return out;
}

/** A position starting on `line` (remarkVault gives every top-level block its `data-line` from it). */
const at = (para: any, line: number) => {
  const p = para.position;
  // The offset of the line start, counted from the paragraph's own start (rehype-raw needs offsets on both ends).
  const startOffset = typeof p.start.offset === 'number' ? p.start.offset : 0;
  return { start: { line, column: 1, offset: line === p.start.line ? startOffset : startOffset + 1 }, end: { ...p.end, offset: typeof p.end.offset === 'number' ? p.end.offset : startOffset } };
};

function piece(para: any, children: any[], line: number) {
  // Text pieces merged again where a split left them side by side.
  const merged: any[] = [];
  for (const c of children) {
    const last = merged[merged.length - 1];
    if (c.type === 'text' && last?.type === 'text') merged[merged.length - 1] = { type: 'text', value: last.value + c.value };
    else merged.push(c);
  }
  return { type: 'paragraph', children: merged, position: at(para, line) };
}

function card(para: any, link: any, line: number) {
  return {
    type: 'vaultElement',
    data: { hName: 'div', hProperties: { className: ['link-preview'], dataUrl: link.url } },
    children: [link],
    position: at(para, line),
  };
}
