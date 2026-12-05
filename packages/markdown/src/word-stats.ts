/** Word statistics of a note (status bar, vault statistics). */

/** Also the empty block `---\n---` (Q-141). */
const FRONTMATTER = /^---\r?\n(?:|[\s\S]*?\r?\n)---[ \t]*(\r?\n|$)/;
const WORD = /[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu;

export interface CountOptions {
  /** Count fenced code blocks. */
  countCode?: boolean;
  /** Count the YAML frontmatter (properties). */
  countFrontmatter?: boolean;
}

export interface TextStats {
  words: number;
  /** Characters without whitespace. */
  chars: number;
}

/** Text that counts: optionally without frontmatter and code blocks, never HTML tags (colour markup). */
export function countableText(text: string, opts: CountOptions = {}): string {
  let t = text;
  if (!opts.countFrontmatter) t = t.replace(FRONTMATTER, '');
  if (!opts.countCode) t = t.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, ' ');
  // The size of an embedded image (`![[a.png|223]]`, `![[a.png|Alt|300]]`, in tables `\|223`, `![alt|100x80](a.png)`) is
  // no word: resizing must not change the count (2.18.3, Q-191). Name and alt text count as before. No "[" or "]"
  // inside: linear for crafted input.
  t = t.replace(/(!\[\[[^[\]\n]*?)\\?\|\d+(?:x\d+)?\]\]/g, '$1]]').replace(/(!\[[^[\]\n]*?)\\?\|\d+(?:x\d+)?\](?=\()/g, '$1]');
  // `![223](a.png)` / `![223x100](a.png)`: a bare size as alt text is a size as well, like in Obsidian (Q-179); real
  // alt text (`![Logo](a.png)`) counts as before.
  t = t.replace(/!\[\d+(?:x\d+)?\](?=\()/g, '![]');
  // No "<" inside a tag: linear also for a crafted "<a<a<a…" (S-65).
  return t.replace(/<\/?[a-z][^<>]*>/gi, ' ');
}

export function textStats(text: string, opts: CountOptions = {}): TextStats {
  const t = countableText(text, opts);
  return { words: (t.match(WORD) ?? []).length, chars: t.replace(/\s+/g, '').length };
}

/** `textStats` for the four counting variants (code blocks / frontmatter counted or not). */
export interface TextStatVariants {
  plain: TextStats;
  code: TextStats;
  frontmatter: TextStats;
  both: TextStats;
}

/**
 * The four variants of `textStats` with one or two passes over the text instead of four (2.18.3, Q-199: a 5 MB note
 * blocked the server per store). Same numbers: without code blocks the code variants are the others; a frontmatter
 * adds its own count – it ends at a line break, and as long as it holds no fence line and no "<" nothing of the
 * removal of code and tags reaches over that boundary (otherwise all four are counted on their own).
 */
export function textStatVariants(text: string): TextStatVariants {
  const plain = textStats(text);
  const code = /^(```|~~~)/m.test(text) ? textStats(text, { countCode: true }) : plain;
  const fm = FRONTMATTER.exec(text)?.[0];
  if (!fm) return { plain, code, frontmatter: plain, both: code };
  if (/^(```|~~~)/m.test(fm) || fm.includes('<')) {
    return { plain, code, frontmatter: textStats(text, { countFrontmatter: true }), both: textStats(text, { countCode: true, countFrontmatter: true }) };
  }
  const own = textStats(fm, { countCode: true, countFrontmatter: true });
  const add = (s: TextStats): TextStats => ({ words: s.words + own.words, chars: s.chars + own.chars });
  return { plain, code, frontmatter: add(plain), both: add(code) };
}

/** Reading time in whole minutes (at least 1 for non-empty text). */
export function readingMinutes(words: number, wordsPerMinute: number): number {
  return words ? Math.max(1, Math.round(words / Math.max(1, wordsPerMinute))) : 0;
}
