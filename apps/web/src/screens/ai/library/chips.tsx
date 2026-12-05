import type { ReactNode } from 'react';
import { File, FileCode, FileSpreadsheet, FileText, Image as ImageIcon, Presentation } from 'lucide-react';
import type { AiLibraryType } from '@vault/shared';

/** The symbol of a type chip. */
export function chipIcon(type: AiLibraryType | '', size = 14): ReactNode {
  if (type === 'image') return <ImageIcon size={size} />;
  if (type === 'document') return <FileText size={size} />;
  if (type === 'table') return <FileSpreadsheet size={size} />;
  if (type === 'presentation') return <Presentation size={size} />;
  if (type === 'code') return <FileCode size={size} />;
  if (type === 'other') return <File size={size} />;
  return null;
}

