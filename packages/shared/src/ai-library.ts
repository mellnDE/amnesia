import { z } from 'zod';
import type { AiAttachment } from './ai.js';
import { previewExt, previewFormat } from './ai-preview.js';

/**
 * The file library of the AI mode (2.23, Paket D, page "Dateien"): the user's uploads (files, pictures, PDFs, text of
 * web pages), pictures of the AI and files it showed under an answer – not the workspace of code runs. Files stay when
 * their chat is deleted and can be used in other chats.
 */

/** The type chips of the library. */
export type AiLibraryType = 'image' | 'document' | 'table' | 'presentation' | 'code' | 'other';
export const AI_LIBRARY_TYPES: AiLibraryType[] = ['image', 'document', 'table', 'presentation', 'code', 'other'];
/** Who made a file: the user (upload) or the AI (pictures, files of answers). */
export type AiLibrarySource = 'uploaded' | 'ai';
export type AiLibrarySort = 'new' | 'old' | 'name' | 'size';
/** Files deleted or zipped by one request. */
export const AI_LIBRARY_IDS_MAX = 200;
/** Chats named per file (the rest is counted). */
export const AI_LIBRARY_CHATS_SHOWN = 5;

export interface AiLibraryChatRef {
  id: string;
  title: string;
}

export interface AiLibraryFile {
  id: string;
  name: string;
  mime: string;
  size: number;
  kind: AiAttachment['kind'];
  type: AiLibraryType;
  source: AiLibrarySource;
  createdAt: string;
  /** Chats the file is used in (newest first, at most AI_LIBRARY_CHATS_SHOWN) and how many there are. */
  chats: AiLibraryChatRef[];
  chatCount: number;
  /** Chat folders that hold the file as knowledge ("Ordner-Wissen"). */
  folders: AiLibraryChatRef[];
  /** 2.32 (D): the library folder the file lies in (null: the root, "Alle Dateien"). */
  folderId: string | null;
  /** A picture of the AI: its prompt and size. */
  image?: { prompt: string; width: number; height: number; modelName: string };
}

export interface AiLibraryPage {
  files: AiLibraryFile[];
  /** Cursor of the next page (null: none). */
  next: string | null;
  /** Files per type chip (search and source applied, the type not), `all` = all of them. */
  counts: Record<AiLibraryType | 'all', number>;
}

export interface AiLibraryUsage {
  /** Bytes on disk (with kept originals and cached previews) and of text kept in the database. */
  bytes: number;
  count: number;
  /** The admin's limit per user in bytes (2.23, files.libraryMaxMb); absent: no limit. */
  limit?: number;
}

/** Whether a file of `adding` bytes still fits a library using `used` of `limitMb` (0 = no limit). */
export function libraryFits(used: number, adding: number, limitMb: number): boolean {
  return !limitMb || used + adding <= limitMb * 1024 * 1024;
}

export const aiLibraryQuerySchema = z.object({
  q: z.string().max(200).optional(),
  type: z.enum(['image', 'document', 'table', 'presentation', 'code', 'other']).optional(),
  source: z.enum(['uploaded', 'ai']).optional(),
  sort: z.enum(['new', 'old', 'name', 'size']).optional(),
  cursor: z.string().regex(/^\d{1,7}$/).optional(),
  /** 2.32 (D): only the files directly in this folder ('root': in none); missing: every file (search, all folders). */
  folder: z.string().min(1).max(64).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});
export type AiLibraryQuery = z.infer<typeof aiLibraryQuerySchema>;

export const aiLibraryRenameSchema = z.object({ name: z.string().trim().min(1).max(200) });

/* ---------------- folders of the library (2.32, D) ---------------- */

/** Bounds of the folders: per user, depth, name. */
export const AI_LIBRARY_FOLDERS_MAX = 500;
export const AI_LIBRARY_FOLDER_DEPTH = 8;
export const AI_LIBRARY_FOLDER_NAME_MAX = 100;

export interface AiLibraryFolder {
  id: string;
  name: string;
  /** null: in the root. */
  parentId: string | null;
  /** Files directly in it. */
  files: number;
  createdAt: string;
  /** The chat folder ("KI-Ordner") that files its chats' files here (setting "Dateien ablegen: im eigenen Ordner"). */
  aiFolder: AiLibraryChatRef | null;
}

const folderName = z
  .string()
  .trim()
  .min(1)
  .max(AI_LIBRARY_FOLDER_NAME_MAX)
  .refine((n) => !/[\u0000-\u001f]/.test(n), 'Ungültiger Name');

export const aiLibraryFolderCreateSchema = z.object({ name: folderName, parentId: z.string().min(1).max(64).nullable().optional() }).strict();
export const aiLibraryFolderPatchSchema = z.object({ name: folderName.optional(), parentId: z.string().min(1).max(64).nullable().optional() }).strict();
/** Moves files into a folder (null: the root). */
export const aiLibraryMoveSchema = z.object({ ids: z.array(z.string().min(1).max(64)).min(1).max(AI_LIBRARY_IDS_MAX), folderId: z.string().min(1).max(64).nullable() }).strict();

/** The path of a folder from the root ("Homelab › Netzpläne"); unknown ids end it. */
export function libraryFolderPath(folders: Pick<AiLibraryFolder, 'id' | 'name' | 'parentId'>[], id: string | null): { id: string; name: string }[] {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const out: { id: string; name: string }[] = [];
  const seen = new Set<string>();
  for (let cur = id ? byId.get(id) : undefined; cur && !seen.has(cur.id); cur = cur.parentId ? byId.get(cur.parentId) : undefined) {
    seen.add(cur.id);
    out.unshift({ id: cur.id, name: cur.name });
  }
  return out;
}

export const aiLibraryIdsSchema = z.object({ ids: z.array(z.string().min(1).max(64)).min(1).max(AI_LIBRARY_IDS_MAX) });

/** The type chip of a file (by its preview format; old Office formats join their family). */
export function libraryType(name: string, mime = '', kind = ''): AiLibraryType {
  const f = previewFormat(name, mime, kind);
  if (f === 'image') return 'image';
  if (f === 'xlsx' || f === 'csv') return 'table';
  if (f === 'pptx') return 'presentation';
  if (f === 'pdf' || f === 'docx' || f === 'markdown') return 'document';
  if (f === 'code' || f === 'text') return 'code';
  if (f === 'legacy') {
    const ext = previewExt(name);
    if (['xls', 'ods', 'numbers'].includes(ext)) return 'table';
    if (['ppt', 'odp', 'key'].includes(ext)) return 'presentation';
    return 'document';
  }
  // Text without a known extension (a web page "Titel – example.com", a text upload).
  if (kind === 'text' || mime.startsWith('text/')) return 'code';
  return 'other';
}
