import sharp from 'sharp';
import { parseSize, type AiImageParams } from '@vault/shared';
import { sniffImageType } from '../../avatars.js';
import { ProviderError } from '../providers.js';

/** The MIME type of picture bytes (PNG, JPEG, WebP), null for anything else (SVG, HTML …). */
export function imageMime(buf: Buffer): string | null {
  const t = sniffImageType(buf);
  return t ? `image/${t}` : null;
}

export const dataUri = (mime: string, data: Buffer) => `data:${mime};base64,${data.toString('base64')}`;

/** Picture bytes from base64 (also a data URI). */
export function fromBase64(s: unknown): Buffer {
  if (typeof s !== 'string' || !s) throw new ProviderError('Der Dienst hat kein Bild geliefert');
  return Buffer.from(s.replace(/^data:[^,]*,/, ''), 'base64');
}

/** Size of a picture. */
export async function dims(buf: Buffer): Promise<{ width: number; height: number }> {
  const m = await sharp(buf, { limitInputPixels: 100_000_000 }).metadata();
  return { width: m.width ?? 0, height: m.height ?? 0 };
}

/** A picture as PNG (services that only take PNG). */
export const toPng = (buf: Buffer) => sharp(buf, { limitInputPixels: 100_000_000 }).png().toBuffer();

/** The mask as black and white in the size of the picture: white = repaint (Stability, BFL, Stable Diffusion WebUI). */
export async function maskBw(mask: Buffer, width: number, height: number): Promise<Buffer> {
  return sharp(mask).resize(width, height, { fit: 'fill' }).flatten({ background: '#000' }).grayscale().threshold(128).png().toBuffer();
}

/** Alpha of a mask in a size: 0 (transparent) where it is white, 255 elsewhere. */
async function maskAlphaBand(mask: Buffer, width: number, height: number): Promise<Buffer> {
  return sharp(mask).resize(width, height, { fit: 'fill' }).flatten({ background: '#000' }).grayscale().threshold(128).negate().raw().toBuffer();
}

/** RGB pixels and an alpha band as a PNG with transparency. */
function rgba(rgb: Buffer, alpha: Buffer, width: number, height: number): Promise<Buffer> {
  const out = Buffer.alloc(width * height * 4);
  for (let i = 0, j = 0, k = 0; i < width * height; i++, j += 3, k += 4) {
    out[k] = rgb[j];
    out[k + 1] = rgb[j + 1];
    out[k + 2] = rgb[j + 2];
    out[k + 3] = alpha[i];
  }
  return sharp(out, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

/** The mask as OpenAI wants it: transparent where the picture is repainted, opaque elsewhere. */
export async function maskAlpha(mask: Buffer, width: number, height: number): Promise<Buffer> {
  return rgba(Buffer.alloc(width * height * 3), await maskAlphaBand(mask, width, height), width, height);
}

/** The picture itself with the mask as transparency (ComfyUI's LoadImage gives the transparent part as mask). */
export async function withMaskAlpha(image: Buffer, mask: Buffer): Promise<Buffer> {
  const { data, info } = await sharp(image, { limitInputPixels: 100_000_000 }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return rgba(data, await maskAlphaBand(mask, info.width, info.height), info.width, info.height);
}

/** Width and height of the parameters (free sizes), else the default. */
export function widthHeight(p: AiImageParams, fallback: [number, number] = [1024, 1024]): [number, number] {
  return parseSize(p.size) ?? fallback;
}

/** A random seed (services that do not report the one they used: the picture can be made again). */
export const randomSeed = () => Math.floor(Math.random() * 2_147_483_647);

/** The fields of `obj` the model knows (by its schema); without a schema all of them. */
export function onlyKnown(obj: Record<string, unknown>, keys: string[] | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) if (v !== undefined && (!keys?.length || keys.includes(k))) out[k] = v;
  return out;
}
