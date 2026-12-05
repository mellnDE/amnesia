import sharp, { type Sharp } from 'sharp';
import { badRequest } from '../errors.js';

export const AVATAR_MAX_BYTES = 2 * 1024 * 1024;
export const AVATAR_SIZE = 256;

/** Detects the real image type from magic bytes (the client's Content-Type is never trusted). */
export function sniffImageType(buf: Buffer): 'png' | 'jpeg' | 'webp' | null {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}

/**
 * Validates and re-encodes an uploaded profile picture.
 * Only PNG/JPEG/WebP are accepted (no SVG/GIF/HTML). The image is decoded and re-encoded to a
 * square 256×256 WebP: metadata (EXIF/ICC/XMP) and any appended payload (polyglot files) are
 * discarded, so the stored bytes are always a plain image produced by the server itself.
 */
export async function processAvatar(input: Buffer): Promise<Buffer> {
  return reencode(input, (img) => img.resize(AVATAR_SIZE, AVATAR_SIZE, { fit: 'cover', position: 'attention' }));
}

export const ICON_MAX_HEIGHT = 512;
export const ICON_MAX_WIDTH = 2048;

/**
 * Validates and re-encodes the custom server icon. Same safety pipeline as profile pictures, but the
 * aspect ratio is kept (wide logos are fine); the size is bounded so the stored image stays small.
 */
export async function processIcon(input: Buffer): Promise<Buffer> {
  return reencode(input, (img) => img.resize(ICON_MAX_WIDTH, ICON_MAX_HEIGHT, { fit: 'inside', withoutEnlargement: true }));
}

async function reencode(input: Buffer, transform: (img: Sharp) => Sharp): Promise<Buffer> {
  if (input.length === 0) throw badRequest('Leere Datei');
  if (input.length > AVATAR_MAX_BYTES) throw badRequest('Bild ist zu groß (max. 2 MB)');
  const type = sniffImageType(input);
  if (!type) throw badRequest('Nur PNG-, JPEG- oder WebP-Bilder sind erlaubt');
  try {
    const img = sharp(input, { failOn: 'error', limitInputPixels: 40_000_000, animated: false });
    const meta = await img.metadata();
    if (meta.format !== type && !(type === 'jpeg' && meta.format === 'jpeg')) throw new Error('format mismatch');
    return await transform(img.rotate()) // respect EXIF orientation before metadata is dropped
      .webp({ quality: 85 })
      .toBuffer();
  } catch {
    throw badRequest('Bild konnte nicht verarbeitet werden');
  }
}
