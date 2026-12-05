import { textDiffOps } from './text-diff.js';

/**
 * Line endings (Q-156). CodeMirror counts every line break ("\r\n", "\r", "\n") as one character and
 * y-codemirror.next maps its positions 1:1 onto the Y.Text: a "\r" in the shared document shifts every edit behind
 * it. So the realtime document holds "\n" only; the file on disk keeps its own line endings (`toDiskText`).
 */

/** The text with "\n" line breaks only ("\r\n" and a lone "\r" become "\n"). */
export function normalizeEol(text: string): string {
  return text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text;
}

/** The line break used most in `text` ("\n" when there is none). */
export function eolOf(text: string): '\n' | '\r\n' | '\r' {
  let crlf = 0;
  let cr = 0;
  let lf = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 13) {
      if (text.charCodeAt(i + 1) === 10) {
        crlf++;
        i++;
      } else cr++;
    } else if (c === 10) lf++;
  }
  if (crlf >= lf && crlf >= cr && crlf > 0) return '\r\n';
  return cr > lf ? '\r' : '\n';
}

/**
 * The file content for the realtime text `live` ("\n" only), given what is on disk (`base`, any line endings, whose
 * normalized form `live` was edited from): unchanged parts keep their line endings byte for byte (also mixed ones),
 * new line breaks take the file's usual one. A file without "\r" is `live` itself.
 */
export function toDiskText(base: string, live: string): string {
  if (!base.includes('\r')) return live;
  const norm = normalizeEol(base);
  if (norm === live) return base;
  const eol = eolOf(base);
  let out = '';
  let p = 0; // position in `base`
  // `n` characters of the normalized text from p on, in `base` ("\r\n" is one character there).
  const take = (n: number) => {
    const start = p;
    for (let k = 0; k < n && p < base.length; k++) p += base.charCodeAt(p) === 13 && base.charCodeAt(p + 1) === 10 ? 2 : 1;
    return base.slice(start, p);
  };
  for (const op of textDiffOps(norm, live)) {
    if ('retain' in op) out += take(op.retain);
    else if ('delete' in op) take(op.delete);
    else out += eol === '\n' ? normalizeEol(op.insert) : normalizeEol(op.insert).replace(/\n/g, eol);
  }
  out += base.slice(p);
  // A lone "\r" kept from disk right before a "\n" of the next piece would make one "\r\n" of two breaks: then the
  // whole text in the file's usual line ending, never a file that reads differently (Prüfer W4-R′).
  if (normalizeEol(out) === live) return out;
  return eol === '\n' ? live : live.replace(/\n/g, eol);
}
