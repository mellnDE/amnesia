import { File, FileCode, FileSpreadsheet, FileText, FileX, Globe, Image as ImageIcon, Presentation, Sheet } from 'lucide-react';
import { formatOf, toneOf, type FileLike } from './kinds';

/** A file's kind as a tinted badge (2.23): green tables, blue Word, orange slides, red PDF, purple code. */
export function FileIcon({ file, big = false, none = false, small = false }: { file: FileLike; big?: boolean; none?: boolean; small?: boolean }) {
  const tone = toneOf(file);
  const format = formatOf(file);
  const size = big ? 26 : small ? 12 : 16;
  let icon;
  if (none || format === 'legacy') icon = <FileX size={size} />;
  else if (format === 'xlsx') icon = <FileSpreadsheet size={size} />;
  else if (format === 'csv') icon = <Sheet size={size} />;
  else if (format === 'pptx') icon = <Presentation size={size} />;
  else if (format === 'code' || format === 'markdown') icon = <FileCode size={size} />;
  else if (format === 'image') icon = <ImageIcon size={size} />;
  else if (format === 'text' && file.mime === 'text/html') icon = <Globe size={size} />;
  else if (format === 'docx' || format === 'pdf' || format === 'text') icon = <FileText size={size} />;
  else icon = <File size={size} />;
  return (
    <span className={`ai-file-icon kind-${none ? 'other' : tone} ${big ? 'is-big' : ''} ${small ? 'is-small' : ''}`} aria-hidden="true">
      {icon}
    </span>
  );
}
