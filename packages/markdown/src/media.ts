import { extname } from '@vault/shared';
import { parseImageSize } from './links.js';

/** Audio files Obsidian plays inline when embedded (`![[ton.mp3]]`). */
export const AUDIO_EXTENSIONS = ['mp3', 'wav', 'm4a', 'ogg', 'oga', 'opus', 'flac', '3gp', 'aac'];
/** Video files Obsidian plays inline when embedded (`![[clip.mp4]]`; webm counts as video, like Obsidian). */
export const VIDEO_EXTENSIONS = ['mp4', 'webm', 'ogv', 'mov', 'mkv', 'm4v'];

export type MediaKind = 'pdf' | 'audio' | 'video';

/** An embedded PDF, audio or video file and how it is shown. */
export interface MediaEmbed {
  kind: MediaKind;
  /** PDF page to open (`#page=3`). */
  page?: number;
  width?: number;
  height?: number;
}

export function mediaKind(path: string): MediaKind | null {
  const ext = extname(path);
  if (ext === 'pdf') return 'pdf';
  if (AUDIO_EXTENSIONS.includes(ext)) return 'audio';
  if (VIDEO_EXTENSIONS.includes(ext)) return 'video';
  return null;
}

/**
 * How `![[path#subpath|size]]` shows a PDF, audio or video file, like Obsidian: `#page=3` and `#height=400` for PDFs,
 * `|400` / `|400x300` sets the size like for images. Null for other files.
 */
export function mediaEmbed(path: string, subpath?: string | null, size?: string | null): MediaEmbed | null {
  const kind = mediaKind(path);
  if (!kind) return null;
  const out: MediaEmbed = { kind };
  const s = parseImageSize(size);
  if (s) {
    out.width = Math.min(s.width, 10_000);
    if (s.height) out.height = Math.min(s.height, 10_000);
  }
  if (kind === 'pdf' && subpath) {
    for (const part of subpath.split('&')) {
      const m = /^\s*(page|height)\s*=\s*(\d{1,5})\s*$/i.exec(part);
      if (!m) continue;
      const n = Number(m[2]);
      if (m[1].toLowerCase() === 'page' && n > 0) out.page = n;
      else if (m[1].toLowerCase() === 'height' && n > 0 && out.height === undefined) out.height = n;
    }
  }
  return out;
}

/** The address of an embedded file with the PDF page as fragment (read by the browser's PDF viewer). */
export function mediaSrc(url: string, embed: Pick<MediaEmbed, 'kind' | 'page'>): string {
  return embed.kind === 'pdf' && embed.page ? `${url.split('#')[0]}#page=${embed.page}` : url;
}
