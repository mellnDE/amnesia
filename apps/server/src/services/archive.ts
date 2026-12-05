import { spawn } from 'node:child_process';
import fs, { type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { isReservedName, normalizeVaultPath } from '@vault/shared';
import { badRequest, HttpError } from '../errors.js';

export interface ExtractLimits {
  /** Maximum number of bytes actually written (counted while streaming – archive headers can lie). */
  maxBytes: number;
  maxFiles: number;
  timeoutMs: number;
  bsdtarPath: string;
  /**
   * A known archive checked by SHA-256 before (the speech models of the live mode, .tar.bz2): no format check.
   * Never for uploads (S-36).
   */
  trusted?: boolean;
}

/** Why an entry of an archive was left out (2.24, V1-08). */
export type SkipReason = 'name' | 'reserved' | 'link' | 'case' | 'exists';

export interface ExtractResult {
  files: number;
  bytes: number;
  skipped: number;
  /** Skipped entries apart from junk (__MACOSX, .DS_Store …), and the first of them with their reason. */
  skippedNamed: number;
  skippedEntries: { path: string; reason: SkipReason }[];
}

/** Skipped entries named in the result at most. */
const MAX_SKIPPED_LISTED = 50;

/** Junk that archive tools add (macOS resource forks, Finder/Explorer metadata). */
const JUNK_DIRS = new Set(['__MACOSX']);
const JUNK_FILES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);

/**
 * Extracts any archive libarchive can read (zip, 7z, rar, tar, tar.gz/bz2/xz, …) into `dest`.
 *
 * The archive is never unpacked by an external tool directly onto the disk. Instead bsdtar converts it
 * into a plain tar stream on stdout (`bsdtar -cf - @archive`), and every entry is written here:
 *  - paths are normalized like all vault paths (no absolute paths, no "..", no forbidden characters),
 *  - only regular files and folders are created (symlinks, hardlinks and devices are skipped),
 *  - size and file count limits are enforced on the bytes actually streamed (zip bombs, lying headers).
 */
export async function extractArchive(archive: string, dest: string, limits: ExtractLimits): Promise<ExtractResult> {
  if (!limits.trusted) await assertSupportedArchive(archive, limits.bsdtarPath);
  await fs.mkdir(dest, { recursive: true });
  const child = spawn(limits.bsdtarPath, ['-c', '-f', '-', '--format', 'pax', `@${archive}`], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (d: string) => {
    if (stderr.length < 4000) stderr += d;
  });
  const exited = new Promise<number | null>((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', (code) => resolve(code));
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill('SIGKILL');
  }, limits.timeoutMs);

  const result: ExtractResult = { files: 0, bytes: 0, skipped: 0, skippedNamed: 0, skippedEntries: [] };
  let dirs = 0;
  const skip = (name: string, reason: SkipReason | null) => {
    result.skipped++;
    if (reason) result.skippedNamed++;
    if (reason && result.skippedEntries.length < MAX_SKIPPED_LISTED) result.skippedEntries.push({ path: name.slice(0, 300), reason });
  };
  // Every path by its folded spelling (V1-08): "Case.md" next to "case.md" would be one file on macOS/Windows (and in
  // Obsidian there) – the second spelling is left out on every platform, the same for folders.
  const spelled = new Map<string, string>();
  const fold = (p: string) => p.normalize('NFC').toLowerCase();
  const caseClash = (rel: string): boolean => {
    const parts = rel.split('/');
    for (let i = 1; i <= parts.length; i++) {
      const sub = parts.slice(0, i).join('/');
      const known = spelled.get(fold(sub));
      if (known === undefined) spelled.set(fold(sub), sub);
      else if (known !== sub) return true;
    }
    return false;
  };
  try {
    const reader = new StreamReader(child.stdout);
    let pax: Record<string, string> = {};
    let longName: string | null = null;
    for (;;) {
      const header = await reader.read(512);
      if (!header || header.every((b) => b === 0)) break;
      const size = parseNumber(header.subarray(124, 136));
      const type = String.fromCharCode(header[156] || 0x30);
      const padded = Math.ceil(size / 512) * 512;

      if (type === 'x' || type === 'g' || type === 'L') {
        if (size > 1024 * 1024) throw badRequest('Archiv enthält ungültige Metadaten');
        const data = (await reader.read(padded))!.subarray(0, size);
        if (type === 'x') pax = parsePax(data);
        if (type === 'L') longName = data.toString('utf8').replace(/\0.*$/s, '');
        continue;
      }

      const ustarName = cString(header.subarray(0, 100));
      const prefix = header.subarray(257, 262).toString() === 'ustar' ? cString(header.subarray(345, 500)) : '';
      const rawName = pax.path ?? longName ?? (prefix ? `${prefix}/${ustarName}` : ustarName);
      pax = {};
      longName = null;

      // NFC: some tools (bsdtar on macOS, archives made on a Mac) store decomposed umlauts, which would
      // not match [[Übersicht]] links typed elsewhere.
      const rel = normalizeVaultPath(rawName.normalize('NFC'));
      const parts = rel?.split('/') ?? [];
      const junk = parts.some((p) => JUNK_DIRS.has(p)) || JUNK_FILES.has(parts[parts.length - 1] ?? '');
      const isFile = type === '0' || type === '\0' || type === '7';
      const isDir = type === '5';

      const display = rawName.normalize('NFC').replace(/[\u0000-\u001f]/g, '?');
      if (!rel || junk || (!isFile && !isDir)) {
        // Junk silently; anything else named: an invalid name (traversal, forbidden characters) or a link/device.
        skip(display, junk ? null : !rel ? 'name' : 'link');
        await reader.skip(padded);
        continue;
      }
      const abs = path.join(dest, ...parts);
      if (!abs.startsWith(dest + path.sep)) {
        skip(display, 'name');
        await reader.skip(padded);
        continue;
      }
      // Names Windows reserves (V1-09) and spellings that differ only in case from an earlier entry (V1-08).
      const reserved = parts.some(isReservedName);
      if (reserved || caseClash(rel)) {
        skip(rel, reserved ? 'reserved' : 'case');
        await reader.skip(padded);
        continue;
      }
      if (isDir) {
        // Folders count too: millions of empty folders are as bad as millions of files.
        if (++dirs > limits.maxFiles) throw badRequest(`Archiv enthält zu viele Dateien (max. ${limits.maxFiles})`);
        await fs.mkdir(abs, { recursive: true }).catch(() => skip(rel, 'exists'));
        await reader.skip(padded);
        continue;
      }

      if (++result.files > limits.maxFiles) throw badRequest(`Archiv enthält zu viele Dateien (max. ${limits.maxFiles})`);
      if (result.bytes + size > limits.maxBytes) throw badRequest(`Archiv ist entpackt zu groß (max. ${formatMb(limits.maxBytes)})`);
      result.bytes += size;
      let handle: FileHandle | null = null;
      try {
        await fs.mkdir(path.dirname(abs), { recursive: true });
        handle = await fs.open(abs, 'wx');
      } catch {
        handle = null; // name collision or a file where a folder is expected → skip the entry
        skip(rel, 'exists');
        result.files--;
      }
      await reader.consume(size, async (chunk) => {
        if (handle) await handle.write(chunk);
      });
      await handle?.close();
      await reader.skip(padded - size);
    }
    // Drain the rest (tar end-of-archive padding) so bsdtar can exit normally.
    await reader.skip(Infinity);
    const code = await exited;
    if (timedOut) throw badRequest('Entpacken hat zu lange gedauert');
    if (code !== 0) throw badRequest(describeError(stderr));
    return result;
  } catch (e) {
    child.stdout.destroy();
    child.kill('SIGKILL');
    await exited.catch(() => undefined);
    if (timedOut) throw badRequest('Entpacken hat zu lange gedauert');
    if ((e as NodeJS.ErrnoException).code === 'ENOENT' && (e as any).syscall?.startsWith('spawn')) throw new Error(`bsdtar nicht gefunden (${limits.bsdtarPath}). Bitte libarchive-tools installieren.`);
    if (e instanceof HttpError) throw e;
    // bsdtar failed mid-stream (corrupt or encrypted archive) – prefer its explanation.
    if (stderr) throw badRequest(describeError(stderr));
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

const UNSUPPORTED = 'Keine Archivdatei oder Format nicht unterstützt (ZIP, 7z, RAR)';
/** A bit more than libarchive's uudecode bidder looks at (128 KiB). */
const UU_SCAN_BYTES = 192 * 1024;
const UU_BEGIN = /(^|[\r\n])begin(-base64)?[ \t]+[0-7]{1,6}[ \t]/;

/**
 * Only formats with an unambiguous binary signature at offset 0 go to libarchive: zip, 7z, rar. libarchive
 * otherwise picks the format (and compression layers) itself, and some of its readers take file contents
 * from the server's own disk. Tar-based uploads stay off until the server reads them with its own parser
 * (docs/security/FINDINGS.md, S-36).
 */
export async function assertSupportedArchive(file: string, _bsdtarPath = 'bsdtar'): Promise<void> {
  const head = await readHead(file, UU_SCAN_BYTES);
  const starts = (...bytes: number[]) => bytes.every((b, i) => head[i] === b);
  const known =
    starts(0x50, 0x4b, 0x03, 0x04) || starts(0x50, 0x4b, 0x05, 0x06) || // zip (incl. empty)
    starts(0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c) || // 7z
    starts(0x52, 0x61, 0x72, 0x21, 0x1a, 0x07); // rar 4 / 5
  // libarchive's uudecode filter does not need offset 0: it looks for a "begin" line in the first 128 KiB and
  // would then pick the format of the decoded data itself. Real zip/7z/rar files have no such line.
  if (!known || UU_BEGIN.test(head.toString('latin1'))) throw badRequest(UNSUPPORTED);
}

async function readHead(file: string, n: number): Promise<Buffer> {
  const h = await fs.open(file, 'r');
  try {
    const buf = Buffer.alloc(n);
    const { bytesRead } = await h.read(buf, 0, n, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await h.close();
  }
}

/**
 * A real tar header as tar tools write it: ustar/GNU magic **and** a valid checksum over the whole block,
 * the checksum field itself octal. Only then libarchive's tar reader also takes it for tar (and no other
 * format can outbid it); old v7 headers without magic are not accepted.
 */
export function isTarHeader(h: Buffer): boolean {
  if (h.length < 512 || h.subarray(257, 262).toString('latin1') !== 'ustar') return false;
  const field = cString(h.subarray(148, 156)).trim();
  if (!/^[0-7]{1,7}$/.test(field)) return false;
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 0x20 : h[i];
  return sum === parseInt(field, 8);
}

function formatMb(bytes: number): string {
  return bytes >= 1024 ** 3 ? `${Math.round((bytes / 1024 ** 3) * 10) / 10} GB` : `${Math.round(bytes / 1024 ** 2)} MB`;
}

function describeError(stderr: string): string {
  const s = stderr.toLowerCase();
  if (s.includes('encrypt') || s.includes('passphrase') || s.includes('password')) return 'Verschlüsselte Archive werden nicht unterstützt';
  if (s.includes('unrecognized archive format') || s.includes('not an archive')) return UNSUPPORTED;
  return 'Archiv ist beschädigt oder konnte nicht gelesen werden';
}

function cString(buf: Buffer): string {
  const end = buf.indexOf(0);
  return buf.subarray(0, end === -1 ? buf.length : end).toString('utf8');
}

/** Octal tar number, or GNU base-256 for large values. */
function parseNumber(buf: Buffer): number {
  if (buf[0] & 0x80) {
    let n = 0;
    for (let i = 1; i < buf.length; i++) n = n * 256 + buf[i];
    return n;
  }
  const s = cString(buf).trim();
  return s ? parseInt(s, 8) : 0;
}

/** pax extended header: records of the form "<len> <key>=<value>\n". */
function parsePax(data: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  let i = 0;
  while (i < data.length) {
    const space = data.indexOf(0x20, i);
    if (space === -1) break;
    const len = parseInt(data.subarray(i, space).toString(), 10);
    if (!len || len < 0) break;
    const record = data.subarray(space + 1, i + len - 1).toString('utf8');
    const eq = record.indexOf('=');
    if (eq > 0) out[record.slice(0, eq)] = record.slice(eq + 1);
    i += len;
  }
  return out;
}

/** Pull-based reader over a Node stream with exact-length reads. */
class StreamReader {
  private chunks: Buffer[] = [];
  private length = 0;
  private done = false;
  private it: AsyncIterator<Buffer>;

  constructor(stream: NodeJS.ReadableStream) {
    this.it = (stream as AsyncIterable<Buffer>)[Symbol.asyncIterator]();
  }

  private async fill(min: number) {
    while (this.length < min && !this.done) {
      const r = await this.it.next();
      if (r.done) this.done = true;
      else {
        this.chunks.push(r.value);
        this.length += r.value.length;
      }
    }
  }

  private take(n: number): Buffer {
    const all = this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks);
    const out = all.subarray(0, n);
    const rest = all.subarray(n);
    this.chunks = rest.length ? [rest] : [];
    this.length = rest.length;
    return out;
  }

  /** Reads exactly n bytes, or null at the end of the stream. */
  async read(n: number): Promise<Buffer | null> {
    await this.fill(n);
    if (this.length < n) return null;
    return this.take(n);
  }

  /** Streams n bytes to `sink` in pieces (no buffering of whole files). */
  async consume(n: number, sink: (chunk: Buffer) => Promise<void>) {
    let left = n;
    while (left > 0) {
      await this.fill(1);
      if (this.length === 0) throw badRequest('Archiv ist unvollständig');
      const piece = this.take(Math.min(left, this.length));
      left -= piece.length;
      await sink(piece);
    }
  }

  async skip(n: number) {
    let left = n;
    while (left > 0) {
      await this.fill(1);
      if (this.length === 0) return;
      left -= this.take(Math.min(left, this.length)).length;
    }
  }
}
