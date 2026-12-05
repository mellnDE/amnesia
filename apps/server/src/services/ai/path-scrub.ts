import type { AiStep } from '@vault/shared';
import { webpName } from './file-store.js';

/**
 * Paths of the server in a model's text (2.32, G-24): CLIs link the files they made as `file:///data/antigravity/
 * accounts/<id>/.gemini/…/brain/<session>/bild_123.jpg` – useless in a browser and a look into the server's folders.
 * They become the file's name in backticks; names of files the server took over under another name (`renames`, the
 * CLI's name → the stored one) become the stored name, also where the text names them without a path.
 */
const FILE_URL = /file:\/\/[^\s)\]>"'`]+/gi;
/** A bare path into a CLI's account or working folders (with or without `file://`). */
const ACCOUNT_PATH = /(?:\/[\w.@+-]+)*\/(?:antigravity|claude-code)\/accounts\/[^\s)\]>"'`]+/gi;
const MD_LINK = /(!?)\[([^\]\n]{0,300})\]\(<?(file:\/\/[^\s)>]+|(?:\/[\w.@+-]+)*\/(?:antigravity|claude-code)\/accounts\/[^\s)>]+)>?\)/gi;

function baseName(p: string): string {
  let s = p;
  try {
    s = decodeURIComponent(p);
  } catch {
    // keep as it is
  }
  return s.replace(/[/\\]+$/, '').split(/[/\\]/).pop() || 'datei';
}

/** Edits of one text: the parts to replace, in order, without overlaps. */
type Edit = { at: number; len: number; text: string };

function scrubEdits(text: string, renames: Map<string, string>): Edit[] {
  const edits: Edit[] = [];
  const taken = (at: number, len: number) => edits.some((e) => at < e.at + e.len && e.at < at + len);
  const named = (p: string) => {
    const b = baseName(p);
    return renames.get(b) ?? b;
  };
  for (const m of text.matchAll(MD_LINK)) {
    const name = named(m[3]);
    const label = m[2].trim();
    const same = !label || baseName(label) === baseName(m[3]) || label === name;
    edits.push({ at: m.index!, len: m[0].length, text: same ? `\`${name}\`` : `${label} (\`${name}\`)` });
  }
  for (const re of [FILE_URL, ACCOUNT_PATH]) {
    for (const m of text.matchAll(re)) {
      // A sign at the end closes the sentence, it is no part of the path.
      const p = m[0].replace(/[.,;:!?]+$/, '');
      if (!p || taken(m.index!, p.length)) continue;
      edits.push({ at: m.index!, len: p.length, text: `\`${named(p)}\`` });
    }
  }
  // The CLI's names said without a path ("wal_1795798598928.jpg").
  for (const [from, to] of renames) {
    if (from === to) continue;
    let at = text.indexOf(from);
    while (at >= 0) {
      if (!taken(at, from.length)) edits.push({ at, len: from.length, text: to });
      at = text.indexOf(from, at + from.length);
    }
  }
  return edits.sort((a, b) => a.at - b.at);
}

function apply(text: string, edits: Edit[]): string {
  let out = '';
  let pos = 0;
  for (const e of edits) {
    out += text.slice(pos, e.at) + e.text;
    pos = e.at + e.len;
  }
  return out + text.slice(pos);
}

export function scrubServerPaths(text: string, renames: Map<string, string> = new Map()): string {
  if (!text) return text;
  const edits = scrubEdits(text, renames);
  return edits.length ? apply(text, edits) : text;
}

/**
 * The same for a stored answer whose steps point into its text by offsets (`from`/`to`): the offsets move with the
 * edits. Returns null when nothing changes.
 */
export function scrubAnswer(content: string, steps: AiStep[] | undefined, renames: Map<string, string> = new Map()): { content: string; steps: AiStep[] | undefined } | null {
  if (!content) return null;
  const edits = scrubEdits(content, renames);
  if (!edits.length) return null;
  const move = (o: number) => {
    let shift = 0;
    for (const e of edits) {
      if (e.at + e.len <= o) shift += e.text.length - e.len;
      else if (e.at < o) return e.at + shift + e.text.length; // inside an edit: to its end
    }
    return o + shift;
  };
  const moved = steps?.map((s): AiStep => (s.kind === 'text' ? { ...s, from: move(s.from), to: move(s.to) } : s));
  return { content: apply(content, edits), steps: moved };
}

/** Notes the stored names of a provider's pictures (`from`: the CLI's name) that were attached (`saved`). */
export function noteRenames(renames: Map<string, string>, files: { name: string; from?: string }[], saved: { name: string }[]) {
  const names = new Set(saved.map((a) => a.name));
  for (const f of files) {
    if (!f.from) continue;
    const to = [webpName(f.name), f.name].find((n) => names.has(n));
    if (to && to !== f.from) renames.set(f.from, to);
  }
}
