/**
 * Preview of a chat file (2.23, Paket C): what the server makes of a file for the preview panel. Office files are
 * converted on the server (docx → cleaned HTML, xlsx/csv → tables, pptx → slides); PDFs are drawn by pdf.js in the
 * browser, pictures open the lightbox.
 */

/** One sheet of a table (xlsx sheet, or the one table of a csv/tsv). */
export interface AiPreviewSheet {
  name: string;
  /** Cells as shown (numbers and dates formatted de-DE); dense from A1, at most AI_PREVIEW_MAX_ROWS × AI_PREVIEW_MAX_COLS. */
  rows: string[][];
  /** Per row the indexes of numeric cells (shown right-aligned). */
  numeric: number[][];
  /** Rows or columns were cut (see totalRows / cols). */
  truncated: boolean;
  /** Rows of the sheet (all of them, also those not sent). */
  totalRows: number;
  /** Columns of the sheet (all of them). */
  cols: number;
}

export type AiFilePreview =
  | { kind: 'table'; sheets: AiPreviewSheet[]; /** csv/tsv: the detected delimiter. */ delimiter?: string }
  | { kind: 'html'; /** Cleaned HTML (strict allowlist; pictures as data URIs). */ html: string; words: number; pages?: number; /** Pictures left out (too many or too large). */ droppedImages?: number; /** HTML cut after 2 MB (2.24, F1-02). */ truncated?: boolean }
  | { kind: 'slides'; slides: AiPreviewSlide[]; total: number }
  | { kind: 'text'; text: string; /** Highlighting language (highlight.js name), '' = plain text. */ lang: string; truncated: boolean; markdown?: boolean }
  | { kind: 'pdf' }
  | { kind: 'image' }
  | { kind: 'none'; reason: AiPreviewNoneReason };

export interface AiPreviewSlide {
  n: number;
  title: string;
  /** Paragraphs of the slide's other shapes. */
  texts: string[];
  /** Pictures of the slide, reduced (data URIs). */
  images: string[];
  /** A title slide (centred title, subtitle in `texts`). */
  layout: 'title' | 'content';
}

/** Why there is no preview: old Office format, unknown type, too large, could not be read, too slow. */
export type AiPreviewNoneReason = 'legacy' | 'unsupported' | 'too-large' | 'error' | 'timeout' | 'empty';

export const AI_PREVIEW_MAX_ROWS = 2000;
export const AI_PREVIEW_MAX_COLS = 50;

/** What a file is to the preview, by its name (and kind/mime where known). */
export type AiPreviewFormat = 'image' | 'pdf' | 'docx' | 'xlsx' | 'pptx' | 'csv' | 'markdown' | 'code' | 'text' | 'legacy' | 'archive' | 'other';

const CODE_LANGS: Record<string, string> = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript', py: 'python', rb: 'ruby', go: 'go', rs: 'rust',
  java: 'java', kt: 'kotlin', swift: 'swift', c: 'c', h: 'c', cc: 'cpp', cpp: 'cpp', hpp: 'cpp', cs: 'csharp', php: 'php', sh: 'bash', bash: 'bash', zsh: 'bash',
  ps1: 'powershell', sql: 'sql', yml: 'yaml', yaml: 'yaml', toml: 'ini', ini: 'ini', cfg: 'ini', conf: 'ini', json: 'json', jsonl: 'json', xml: 'xml', html: 'xml',
  htm: 'xml', svg: 'xml', css: 'css', scss: 'scss', less: 'less', lua: 'lua', r: 'r', dart: 'dart', scala: 'scala', pl: 'perl', bat: 'dos', dockerfile: 'dockerfile',
  gradle: 'gradle', properties: 'properties', tex: 'latex', vue: 'xml', svelte: 'xml', diff: 'diff', patch: 'diff', makefile: 'makefile', graphql: 'graphql',
  ex: 'elixir', exs: 'elixir', erl: 'erlang', hs: 'haskell', clj: 'clojure', m: 'objectivec',
};
const TEXT_EXT = new Set(['txt', 'log', 'rst', 'adoc', 'org', 'env', 'bib', 'text', 'nfo']);

/** The extension of a name, lower case ('' when it has none; "Dockerfile" counts as one). */
export function previewExt(name: string): string {
  const base = name.split(/[/\\]/).pop() ?? name;
  if (/^(dockerfile|makefile)$/i.test(base)) return base.toLowerCase();
  const i = base.lastIndexOf('.');
  return i > 0 ? base.slice(i + 1).toLowerCase() : '';
}

/** The preview format of a file name. `kind`/`mime` of a chat file decide pictures and PDFs first. */
export function previewFormat(name: string, mime = '', kind = ''): AiPreviewFormat {
  const ext = previewExt(name);
  if (kind === 'image' || (/^image\/(png|jpe?g|webp|gif|avif)$/.test(mime) && ext !== 'svg')) return 'image';
  if (mime === 'application/pdf' || ext === 'pdf') return 'pdf';
  if (ext === 'docx' || ext === 'docm') return 'docx';
  if (ext === 'xlsx' || ext === 'xlsm') return 'xlsx';
  if (ext === 'pptx' || ext === 'pptm') return 'pptx';
  if (ext === 'csv' || ext === 'tsv') return 'csv';
  if (ext === 'md' || ext === 'markdown') return 'markdown';
  if (ext in CODE_LANGS) return 'code';
  if (TEXT_EXT.has(ext)) return 'text';
  if (['doc', 'xls', 'ppt', 'rtf', 'odt', 'ods', 'odp', 'pages', 'numbers', 'key'].includes(ext)) return 'legacy';
  if (['zip', 'gz', 'tgz', '7z', 'rar', 'tar', 'bz2', 'xz'].includes(ext)) return 'archive';
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif'].includes(ext)) return 'image';
  // A web page or text attachment without an extension.
  if (!ext && (kind === 'text' || mime.startsWith('text/'))) return 'text';
  return 'other';
}

/** The highlight.js language of a file name ('' = none). */
export function previewLang(name: string): string {
  return CODE_LANGS[previewExt(name)] ?? '';
}
