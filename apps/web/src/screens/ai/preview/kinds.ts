import { locale, previewExt, previewFormat, previewLang, t, type AiPreviewFormat, type AiPreviewNoneReason } from '@vault/shared';

/**
 * What a chat file is to the user (2.23, Datei-Vorschau): the colour of its badge, the type shown under its name,
 * its size – shared by the chips, the files dialog and the preview's head.
 */

/** The colour class of a file's badge (`.ai-file-icon.kind-…`). */
export type FileTone = 'xlsx' | 'csv' | 'docx' | 'pptx' | 'pdf' | 'code' | 'other';

export interface FileLike {
  name: string;
  mime?: string;
  /** `AiAttachment.kind` ('image' | 'text' | 'file'), when known. */
  kind?: string;
}

export const formatOf = (f: FileLike): AiPreviewFormat => previewFormat(f.name, f.mime ?? '', f.kind ?? '');

export function toneOf(f: FileLike): FileTone {
  const k = formatOf(f);
  if (k === 'xlsx' || k === 'csv' || k === 'docx' || k === 'pptx' || k === 'pdf') return k;
  if (k === 'code' || k === 'markdown') return 'code';
  // Old Office formats keep their family's colour.
  const ext = previewExt(f.name);
  if (ext === 'xls' || ext === 'ods' || ext === 'numbers') return 'xlsx';
  if (ext === 'doc' || ext === 'odt' || ext === 'rtf' || ext === 'pages') return 'docx';
  if (ext === 'ppt' || ext === 'odp' || ext === 'key') return 'pptx';
  return 'other';
}

const LANG_NAMES: Record<string, string> = {
  javascript: 'JavaScript', typescript: 'TypeScript', python: 'Python', ruby: 'Ruby', go: 'Go', rust: 'Rust', java: 'Java', kotlin: 'Kotlin', swift: 'Swift', c: 'C', cpp: 'C++',
  csharp: 'C#', php: 'PHP', bash: 'Shell', powershell: 'PowerShell', sql: 'SQL', yaml: 'YAML', ini: 'INI', json: 'JSON', xml: 'XML', css: 'CSS', scss: 'SCSS', less: 'Less',
  lua: 'Lua', r: 'R', dart: 'Dart', scala: 'Scala', perl: 'Perl', dos: 'Batch', dockerfile: 'Dockerfile', gradle: 'Gradle', properties: 'Properties', latex: 'LaTeX',
  diff: 'Diff', makefile: 'Makefile', graphql: 'GraphQL', elixir: 'Elixir', erlang: 'Erlang', haskell: 'Haskell', clojure: 'Clojure', objectivec: 'Objective-C',
};

/** The name of a code file's language ("Python"); HTML and SVG by their extension. */
export function langName(name: string): string {
  const ext = previewExt(name);
  if (ext === 'html' || ext === 'htm') return 'HTML';
  if (ext === 'svg') return 'SVG';
  if (ext === 'vue') return 'Vue';
  if (ext === 'svelte') return 'Svelte';
  return LANG_NAMES[previewLang(name)] ?? ext.toUpperCase();
}

/** The type under a file's name ("Excel-Tabelle", "Python", "Word 97–2003"). */
export function typeLabel(f: FileLike): string {
  const ext = previewExt(f.name);
  switch (formatOf(f)) {
    case 'xlsx':
      return t('Excel-Tabelle');
    case 'csv':
      return ext === 'tsv' ? 'TSV' : 'CSV';
    case 'docx':
      return t('Word-Dokument');
    case 'pptx':
      return 'PowerPoint';
    case 'pdf':
      return 'PDF';
    case 'markdown':
      return 'Markdown';
    case 'code':
      return langName(f.name);
    case 'image':
      return t('Bild');
    case 'archive':
      return t('Archiv');
    case 'legacy':
      if (ext === 'doc') return t('Word 97–2003');
      if (ext === 'xls') return t('Excel 97–2003');
      if (ext === 'ppt') return t('PowerPoint 97–2003');
      return t('{ext}-Datei', { ext: ext.toUpperCase() });
    case 'text':
      return f.mime === 'text/html' ? t('Webseite') : t('Textdatei');
    default:
      return ext ? t('{ext}-Datei', { ext: ext.toUpperCase() }) : t('Datei');
  }
}

/** A size as people read it: "112 B", "248 KB", "1,2 MB". */
export function formatSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / 1024 / 1024).toLocaleString(locale(), { maximumFractionDigits: 1 })} MB`;
}

/** The second line of a chip and of the preview's head: "Excel-Tabelle · 248 KB". */
export function fileMeta(f: FileLike & { size?: number }): string {
  return f.size ? `${typeLabel(f)} · ${formatSize(f.size)}` : typeLabel(f);
}

/** Why there is no preview, for the empty state (title, text, tip). */
export function noPreviewText(reason: AiPreviewNoneReason, f: FileLike): { title: string; text: string; tip?: string } {
  const title = t('Vorschau nicht verfügbar');
  const ext = previewExt(f.name);
  if (reason === 'legacy') {
    const family = ext === 'xls' ? t('Excel') : ext === 'ppt' ? 'PowerPoint' : ext === 'doc' ? t('Word') : '';
    return {
      title,
      text: family ? t('„{name}“ ist im alten {family}-Format (.{ext}). Die Vorschau zeigt nur .docx, .xlsx und .pptx.', { name: f.name, family, ext }) : t('Für „{name}“ gibt es keine Vorschau. Die Vorschau zeigt nur .docx, .xlsx und .pptx.', { name: f.name }),
      tip: family ? t('Tipp: In {app} oder LibreOffice öffnen und als .{ext}x speichern.', { app: family, ext }) : undefined,
    };
  }
  if (reason === 'too-large') return { title, text: t('„{name}“ ist zu groß für die Vorschau.', { name: f.name }) };
  if (reason === 'timeout') return { title, text: t('Die Vorschau von „{name}“ hat zu lange gedauert.', { name: f.name }), tip: t('Später noch einmal versuchen oder die Datei herunterladen.') };
  if (reason === 'empty') return { title, text: t('„{name}“ ist leer.', { name: f.name }) };
  if (reason === 'error') return { title, text: t('„{name}“ konnte nicht gelesen werden. Vielleicht ist die Datei beschädigt.', { name: f.name }) };
  return { title, text: t('Für diesen Dateityp gibt es keine Vorschau.') };
}

/** The MIME type a blob is opened with in a new tab: only types that cannot run script in our origin. */
export function safeTabType(f: FileLike): string | null {
  const k = formatOf(f);
  if (k === 'pdf') return 'application/pdf';
  if (k === 'image') {
    const ext = previewExt(f.name);
    if (f.kind === 'image' || ext === 'webp') return 'image/webp';
    return ext === 'png' ? 'image/png' : ext === 'gif' ? 'image/gif' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'avif' ? 'image/avif' : null;
  }
  if (k === 'code' || k === 'markdown' || k === 'text' || k === 'csv') return 'text/plain;charset=utf-8';
  return null;
}

/** Column letters like a spreadsheet: 0 → A, 26 → AA. */
export function columnName(i: number): string {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

/** A first row of names (all text, and some numbers below): shown as the table's head. */
export function looksLikeHeader(rows: string[][], numeric: number[][]): boolean {
  if (rows.length < 2) return false;
  const first = rows[0];
  if (!first.some((c) => c.trim()) || numeric[0]?.length) return false;
  const filled = first.filter((c) => c.trim()).length;
  return new Set(first.filter((c) => c.trim())).size === filled && numeric.slice(1, 6).some((n) => n.length > 0);
}
