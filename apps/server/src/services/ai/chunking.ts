// Notes cut into sections for embeddings (2.19, K4): by headings, long sections at paragraphs, within a budget.

/** One section of a note: the text that is embedded (title and heading in front), its heading and a snippet. */
export interface NoteChunk {
  heading: string;
  /** What goes to the embedding model. */
  input: string;
  /** Plain text for the panel (cut). */
  snippet: string;
}

export interface ChunkOptions {
  /** Characters of note text per section (about 300 tokens). */
  maxChars: number;
  /** Shorter pieces join the section before them. */
  minChars: number;
  /** Sections per note at most, and note text used at most (the rest is left out). */
  maxChunks: number;
  maxNoteChars: number;
}

export const CHUNK_DEFAULTS: ChunkOptions = { maxChars: 1200, minChars: 80, maxChunks: 48, maxNoteChars: 60_000 };

const SNIPPET_CHARS = 180;

/** A heading line outside code: level and text (closing #'s removed), else null. Linear (no regex on the whole line). */
function headingOf(line: string): { level: number; text: string } | null {
  let level = 0;
  while (level < line.length && line[level] === '#') level++;
  if (level === 0 || level > 6) return null;
  const rest = line.slice(level);
  if (rest && rest[0] !== ' ' && rest[0] !== '\t') return null;
  let text = rest.trim();
  // "## Titel ##": closing hashes after a space go (like CommonMark).
  let end = text.length;
  while (end > 0 && text[end - 1] === '#') end--;
  if (end < text.length && (end === 0 || text[end - 1] === ' ' || text[end - 1] === '\t')) text = text.slice(0, end).trimEnd();
  return { level, text };
}

/** Collapses white space and drops the most common Markdown marks for the snippet (linear). */
export function plainSnippet(text: string, max = SNIPPET_CHARS): string {
  let out = '';
  let space = false;
  for (const ch of text.slice(0, max * 4)) {
    if (ch === '\n' || ch === '\t' || ch === ' ' || ch === '\r') {
      space = out.length > 0;
      continue;
    }
    if (ch === '*' || ch === '_' || ch === '`' || ch === '#' || ch === '>' || ch === '[' || ch === ']' || ch === '=' || ch === '~') continue;
    if (space) out += ' ';
    space = false;
    out += ch;
    if (out.length >= max) break;
  }
  return out.length >= max ? out.slice(0, max).trimEnd() + ' …' : out;
}

/** Splits a long piece at sentence ends or spaces into parts of at most `max` characters. */
function splitLong(text: string, max: number): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > max) {
    let cut = -1;
    // A sentence end in the second half, else the last space, else hard.
    for (let i = max; i > max / 2; i--) {
      const c = rest[i - 1];
      if ((c === '.' || c === '!' || c === '?' || c === '\n') && (rest[i] === ' ' || rest[i] === '\n')) {
        cut = i;
        break;
      }
    }
    if (cut < 0) cut = rest.lastIndexOf(' ', max);
    if (cut <= 0) cut = max;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trimStart();
  }
  if (rest.trim()) out.push(rest.trim());
  return out.filter(Boolean);
}

/**
 * The sections of a note body (without frontmatter): a new section at each heading (outside code fences), sections
 * longer than `maxChars` split at blank lines (and long paragraphs at sentence ends), pieces shorter than `minChars`
 * joined to the one before (same heading). Each input starts with the note title and the heading path. A note
 * without text gives one section with its title only.
 */
export function chunkNote(title: string, body: string, opts: ChunkOptions = CHUNK_DEFAULTS): NoteChunk[] {
  const text = body.length > opts.maxNoteChars ? body.slice(0, opts.maxNoteChars) : body;
  const sections: { path: string; heading: string; paras: string[] }[] = [];
  const trail: string[] = [];
  let cur = { path: '', heading: '', paras: [] as string[] };
  let para: string[] = [];
  let fence: string | null = null;
  const endPara = () => {
    const p = para.join('\n').trim();
    if (p) cur.paras.push(p);
    para = [];
  };
  for (const line of text.split('\n')) {
    const t = line.trimStart();
    if (fence !== null) {
      para.push(line);
      if (t.startsWith(fence)) fence = null;
      continue;
    }
    if (t.startsWith('```') || t.startsWith('~~~')) {
      fence = t.slice(0, 3);
      para.push(line);
      continue;
    }
    const h = line.length <= 300 ? headingOf(line) : null;
    if (h) {
      endPara();
      sections.push(cur);
      trail.length = h.level - 1;
      trail[h.level - 1] = h.text;
      const path = trail.filter(Boolean).join(' › ');
      cur = { path, heading: h.text, paras: [] };
      continue;
    }
    if (!t) endPara();
    else para.push(line);
  }
  endPara();
  sections.push(cur);

  const chunks: { path: string; heading: string; text: string }[] = [];
  for (const s of sections) {
    let acc = '';
    const flush = () => {
      if (acc.trim()) chunks.push({ path: s.path, heading: s.heading, text: acc.trim() });
      acc = '';
    };
    for (const p of s.paras) {
      for (const piece of p.length > opts.maxChars ? splitLong(p, opts.maxChars) : [p]) {
        if (acc && acc.length + piece.length + 2 > opts.maxChars) flush();
        acc = acc ? `${acc}\n\n${piece}` : piece;
      }
    }
    flush();
  }
  // Short pieces join the one before them when it has the same heading and room.
  const merged: typeof chunks = [];
  for (const c of chunks) {
    const prev = merged[merged.length - 1];
    if (prev && prev.heading === c.heading && prev.path === c.path && (c.text.length < opts.minChars || prev.text.length < opts.minChars) && prev.text.length + c.text.length + 2 <= opts.maxChars) {
      prev.text = `${prev.text}\n\n${c.text}`;
    } else merged.push({ ...c });
  }
  const out = merged.slice(0, opts.maxChunks).map((c) => ({
    heading: c.heading,
    input: `${title}${c.path ? ` › ${c.path}` : ''}\n\n${c.text}`,
    snippet: plainSnippet(c.text),
  }));
  // No text at all (or headings only): the title and the headings make the one section.
  if (!out.length) {
    const headings = sections.map((s) => s.heading).filter(Boolean);
    out.push({ heading: '', input: [title, ...headings].join('\n'), snippet: '' });
  }
  return out;
}
