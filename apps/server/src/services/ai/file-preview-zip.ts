// Reading Office files for the preview (2.23): a zip reader that checks the central directory before anything is
// unpacked (zip bombs, S-89) and a small XML scanner (no DTDs, no external entities).
import path from 'node:path';
import zlib from 'node:zlib';
import type { AiPreviewNoneReason } from '@vault/shared';

/** Ends a conversion with a reason the preview shows (too large, timeout …). */
export class PreviewError extends Error {
  constructor(readonly reason: AiPreviewNoneReason, message: string = reason) {
    super(message);
  }
}

export interface ZipLimits {
  /** Most entries in the archive. */
  maxEntries: number;
  /** Sum of the unpacked sizes (as declared, and as really unpacked). */
  maxTotal: number;
  /** Largest single entry unpacked. */
  maxEntry: number;
  /** Largest XML part read as text (sheets, slides, shared strings; 2.24, F1-01). */
  maxText?: number;
}

/**
 * 2.24 (F1-01): smaller than in 2.23 (120/60 MB) – a few MB of XML already take seconds and hundreds of MB of heap;
 * the conversion runs in a worker with its own limits anyway.
 */
export const ZIP_LIMITS: ZipLimits = { maxEntries: 5000, maxTotal: 80 * 1024 * 1024, maxEntry: 40 * 1024 * 1024, maxText: 20 * 1024 * 1024 };

/** Largest `word/document.xml` a Word preview converts (mammoth needs ~50× its size in memory). */
export const DOCX_XML_MAX = 8 * 1024 * 1024;

interface Entry {
  name: string;
  method: number;
  compressed: number;
  size: number;
  offset: number;
}

/**
 * A zip archive read from its central directory. Every entry is unpacked with its declared size as the hard upper
 * bound (zlib maxOutputLength), and all declared sizes together must stay under the limit – so neither a huge
 * declared size nor a lying one can blow up memory.
 */
export class ZipReader {
  private entries = new Map<string, Entry>();
  private used = 0;

  constructor(
    private buf: Buffer,
    private limits: ZipLimits = ZIP_LIMITS,
  ) {
    const eocd = findEocd(buf);
    if (eocd < 0) throw new PreviewError('error', 'not a zip archive');
    const count = buf.readUInt16LE(eocd + 10);
    const cdSize = buf.readUInt32LE(eocd + 12);
    const cdOffset = buf.readUInt32LE(eocd + 16);
    // Zip64 (more than 65535 entries or 4 GB) is never a preview case.
    if (count === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) throw new PreviewError('too-large', 'zip64');
    if (count > limits.maxEntries) throw new PreviewError('too-large', 'too many entries');
    if (cdOffset + cdSize > buf.length) throw new PreviewError('error', 'broken central directory');
    let p = cdOffset;
    let total = 0;
    for (let i = 0; i < count; i++) {
      if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new PreviewError('error', 'broken central directory');
      const flags = buf.readUInt16LE(p + 8);
      const method = buf.readUInt16LE(p + 10);
      const compressed = buf.readUInt32LE(p + 20);
      const size = buf.readUInt32LE(p + 24);
      const nameLen = buf.readUInt16LE(p + 28);
      const extraLen = buf.readUInt16LE(p + 30);
      const commentLen = buf.readUInt16LE(p + 32);
      const offset = buf.readUInt32LE(p + 42);
      const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
      p += 46 + nameLen + extraLen + commentLen;
      if (size === 0xffffffff || compressed === 0xffffffff || offset === 0xffffffff) throw new PreviewError('too-large', 'zip64');
      if (size > limits.maxEntry) throw new PreviewError('too-large', 'entry too large');
      total += size;
      if (total > limits.maxTotal) throw new PreviewError('too-large', 'archive unpacks too large');
      // Encrypted entries are skipped (an Office file never needs them for its text).
      if (flags & 1) continue;
      this.entries.set(name.replace(/\\/g, '/'), { name, method, compressed, size, offset });
    }
  }

  names(): string[] {
    return [...this.entries.keys()];
  }

  has(name: string): boolean {
    return this.entries.has(name);
  }

  /** Declared unpacked size of an entry (0 when missing). */
  size(name: string): number {
    return this.entries.get(name)?.size ?? 0;
  }

  /** The unpacked bytes of an entry (null when missing); throws when it unpacks larger than declared. */
  read(name: string): Buffer | null {
    const e = this.entries.get(name);
    if (!e) return null;
    const b = this.buf;
    if (e.offset + 30 > b.length || b.readUInt32LE(e.offset) !== 0x04034b50) throw new PreviewError('error', 'broken local header');
    const start = e.offset + 30 + b.readUInt16LE(e.offset + 26) + b.readUInt16LE(e.offset + 28);
    const raw = b.subarray(start, start + e.compressed);
    let out: Buffer;
    if (e.method === 0) out = Buffer.from(raw.subarray(0, e.size));
    else if (e.method === 8) {
      if (e.size === 0) return Buffer.alloc(0);
      try {
        out = zlib.inflateRawSync(raw, { maxOutputLength: e.size });
      } catch {
        throw new PreviewError('too-large', 'entry unpacks larger than declared');
      }
    } else throw new PreviewError('error', 'unsupported compression');
    this.used += out.length;
    if (this.used > this.limits.maxTotal * 2) throw new PreviewError('too-large', 'too much unpacked');
    return out;
  }

  text(name: string): string | null {
    if (this.limits.maxText && this.size(name) > this.limits.maxText) throw new PreviewError('too-large', 'xml part too large');
    const b = this.read(name);
    return b ? b.toString('utf8') : null;
  }

  /** Unpacks every entry once (bounded): proves the archive harmless before another library reads it. */
  verifyAll(deadline?: number) {
    for (const name of this.entries.keys()) {
      if (deadline && Date.now() > deadline) throw new PreviewError('timeout');
      this.read(name);
    }
  }
}

function findEocd(buf: Buffer): number {
  const min = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= min; i--) if (buf.readUInt32LE(i) === 0x06054b50) return i;
  return -1;
}

/** The target of a relationship, resolved like Office does (relative to the part's folder, or absolute). */
export function resolvePart(base: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  return path.posix.normalize(path.posix.join(base, target)).replace(/^\/+/, '');
}

/** Id → target of a .rels part (internal targets only). */
export function relations(zip: ZipReader, relsPath: string, base: string): Map<string, string> {
  const out = new Map<string, string>();
  const xml = zip.text(relsPath);
  if (!xml) return out;
  scanXml(xml, {
    open: (name, attrs) => {
      if (local(name) === 'Relationship' && attrs.Id && attrs.Target && attrs.TargetMode !== 'External') out.set(attrs.Id, resolvePart(base, attrs.Target));
    },
  });
  return out;
}

/* ---------------- XML ---------------- */

export interface XmlHandlers {
  open?: (name: string, attrs: Record<string, string>, selfClosing: boolean) => void;
  close?: (name: string) => void;
  text?: (text: string) => void;
}

const TOKEN = /<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^[>]*(?:\[[\s\S]*?\])?\s*>|<![^>]*>|([^<]+)/gi;
const ATTR = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/** The local part of a qualified name ("a:t" → "t"). */
export const local = (name: string) => name.slice(name.indexOf(':') + 1);

/** XML entities (the five named ones and numeric ones; DTDs are never read, so no other entity exists). */
export function decodeXml(s: string): string {
  if (!s.includes('&')) return s;
  return s.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    }
    return { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[e.toLowerCase()] ?? m;
  });
}

/** Walks an XML document as events (tags with attributes, text). Declarations, comments and DOCTYPEs are skipped. */
export function scanXml(xml: string, h: XmlHandlers) {
  TOKEN.lastIndex = 0;
  for (let m = TOKEN.exec(xml); m; m = TOKEN.exec(xml)) {
    if (m[2]) {
      if (m[1]) {
        h.close?.(m[2]);
        continue;
      }
      const attrs: Record<string, string> = {};
      if (m[3]) {
        ATTR.lastIndex = 0;
        for (let a = ATTR.exec(m[3]); a; a = ATTR.exec(m[3])) attrs[a[1]] = decodeXml(a[2] ?? a[3] ?? '');
      }
      h.open?.(m[2], attrs, !!m[4]);
      if (m[4]) h.close?.(m[2]);
    } else if (m[5] !== undefined) h.text?.(m[5]);
    else if (m[6] !== undefined) h.text?.(decodeXml(m[6]));
  }
}
