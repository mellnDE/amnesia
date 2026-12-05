import { create } from 'zustand';
import { bodyOffset, findOccurrences, foldText } from '@vault/shared';
import { navigate } from './router';

/**
 * Jump from a search hit to its place in the note. The server's hits carry an FTS snippet with the
 * matched words in <mark>; the first marked word plus its surrounding text is enough to find the spot
 * again in the full note (the index has no positions, and the snippet is cut from the text without
 * frontmatter).
 */

export interface JumpQuery {
  /** The matched word, as the snippet shows it. */
  term: string;
  /** Text right before / after it in the snippet (may be empty). */
  before: string;
  after: string;
  /** The search query and the number of the place (`findOccurrences`, counted in the note body like the server). */
  query?: string;
  nth?: number;
}

const decode = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

/** Snippet HTML (`…text <mark>word</mark> more…`) → what to look for; null without a marked word. */
export function jumpFromSnippet(html: string | null | undefined, at?: { query: string; nth: number }): JumpQuery | null {
  if (!html) return null;
  const m = /<mark>([\s\S]*?)<\/mark>/.exec(html);
  if (!m || !m[1].trim()) return null;
  const strip = (s: string) => decode(s.replace(/<\/?mark>/g, ''));
  const before = strip(html.slice(0, m.index)).replace(/^…/, '');
  const rest = html.slice(m.index + m[0].length);
  const next = rest.indexOf('<mark>');
  const after = strip(next >= 0 ? rest.slice(0, next) : rest).replace(/…$/, '');
  return { term: decode(m[1]), before: before.slice(-40), after: after.slice(0, 40), ...(at ? { query: at.query, nth: at.nth } : {}) };
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Literal text as a pattern where any whitespace run matches any other (the snippet may join lines). */
const loose = (s: string) =>
  s
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map(escapeRe)
    .join('\\s+');

/** End of a leading YAML frontmatter block (0 without one). */
function bodyStart(doc: string): number {
  // Also the empty block `---\n---` (Q-141).
  const m = /^---\r?\n(?:|[\s\S]*?\r?\n)(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(doc);
  return m ? m[0].length : 0;
}

/**
 * Position of the hit in the note text: first with the snippet's context around the word (most exact),
 * then with less of it, finally the word alone. Searched after the frontmatter first. Case-insensitive.
 */
export function findMatch(doc: string, q: JumpQuery, source = true): { from: number; to: number } | null {
  // The numbered place first: the server counted it the same way in the body (after the frontmatter). Only taken
  // when the word there is still the marked one (the note may have changed since it was indexed).
  if (q.query && q.nth !== undefined) {
    const start = source ? bodyOffset(doc) : 0;
    const o = findOccurrences(doc.slice(start), q.query, q.nth + 1)[q.nth];
    if (o && foldText(doc.slice(start + o.from, start + o.to)).startsWith(foldText(q.term).trim())) return { from: start + o.from, to: start + o.to };
  }
  const term = loose(q.term);
  if (!term) return null;
  const before = loose(q.before);
  const after = loose(q.after);
  const sep = (side: string, raw: string, atEnd: boolean) => (side ? (atEnd ? (/\s$/.test(raw) ? '\\s+' : '') : /^\s/.test(raw) ? '\\s+' : '') : '');
  const pre = before ? `(${before}${sep(before, q.before, true)})` : '()';
  const post = after ? `${sep(after, q.after, false)}${after}` : '';
  const attempts = [
    [pre, post],
    [pre, ''],
    ['()', post],
    ['()', ''],
  ];
  const start = bodyStart(doc);
  for (const [p, s] of attempts) {
    const re = new RegExp(`${p}(${term})${s}`, 'giu');
    for (const offset of start ? [start, 0] : [0]) {
      re.lastIndex = offset;
      const m = re.exec(doc);
      if (m) {
        const from = m.index + m[1].length;
        return { from, to: from + m[2].length };
      }
    }
  }
  return null;
}

/* ---------------- hand-over from the search to the workspace ---------------- */

/** A hit that was clicked: the workspace of that vault opens the note and selects the spot. */
export const usePendingJump = create<{ jump: { vaultId: string; path: string; query: JumpQuery; at: number } | null }>(() => ({ jump: null }));

/** Opens a search hit (start page, Spotlight): the note, scrolled to the marked word. */
export function openSearchHit(vaultId: string, path: string, snippet?: string | null, at?: { query: string; nth: number }) {
  const query = jumpFromSnippet(snippet, at);
  usePendingJump.setState({ jump: query ? { vaultId, path, query, at: Date.now() } : null });
  navigate({ name: 'vault', vaultId, path });
}

/** The pending jump for this note (taken only once; stale after 30 s). */
export function takeJump(vaultId: string, path: string | null): JumpQuery | undefined {
  const j = usePendingJump.getState().jump;
  if (!j || j.vaultId !== vaultId || j.path !== path) return undefined;
  usePendingJump.setState({ jump: null });
  return Date.now() - j.at < 30_000 ? j.query : undefined;
}

/**
 * Reading view: finds the hit in the rendered text, scrolls it into the middle and highlights it for a
 * moment (CSS Custom Highlight API; without it, the spot is only scrolled to). False when not found.
 */
export function highlightInElement(root: HTMLElement, q: JumpQuery): boolean {
  const nodes: Text[] = [];
  const starts: number[] = [];
  let text = '';
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    nodes.push(n as Text);
    starts.push(text.length);
    text += (n as Text).data;
  }
  // Rendered text: no frontmatter, but formatting may hide or add words – the numbered place still counts first.
  const hit = findMatch(text, q, false);
  if (!hit) return false;
  const locate = (pos: number) => {
    let i = starts.length - 1;
    while (i > 0 && starts[i] > pos) i--;
    return { node: nodes[i], offset: Math.min(pos - starts[i], nodes[i].data.length) };
  };
  const a = locate(hit.from);
  const b = locate(hit.to);
  const range = document.createRange();
  range.setStart(a.node, a.offset);
  range.setEnd(b.node, b.offset);
  a.node.parentElement?.scrollIntoView({ block: 'center' });
  const css = CSS as unknown as { highlights?: Map<string, unknown> };
  const H = (window as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
  if (css.highlights && H) {
    css.highlights.set('search-jump', new H(range));
    setTimeout(() => css.highlights?.delete('search-jump'), 4000);
  }
  return true;
}
