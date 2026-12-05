// Import of chats from a ChatGPT or Claude.ai data export (2.19, K10): the upload's conversations.json is read in
// pieces (own ZIP reader over the central directory, streamed inflate, one conversation at a time), turned into the
// message tree of Ask AI and stored in the background without blocking the server.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Inflate } from 'fflate';
import {
  AI_CHAT_TITLE_MAX,
  AI_IMPORT_MAX_CHATS,
  type AiFolderDTO,
  type AiImportJob,
  type AiImportPreview,
  type AiImportPreviewChat,
  type AiImportSource,
  type AiImportStartInput,
  type UserDTO,
} from '@vault/shared';
import { now, type Database } from '../../db.js';
import { badRequest, conflict, HttpError, notFound } from '../../errors.js';
import { newId } from '../users.js';

/** Limits of an import. Uploads are limited by the route (`import.maxUploadBytes`). */
export interface ImportLimits {
  /** conversations.json as read (inflated), all files of the archive together. */
  jsonBytes: number;
  /** One conversation as JSON (without the values of `SKIPPED_KEYS`), and the text kept of it (contents and reasoning together). */
  chatBytes: number;
  /** Nesting of one conversation's JSON (deeper ones count as broken: JSON.parse would block on them). */
  depth: number;
  /** Chats of one import (more are left out). */
  chats: number;
  /** Nodes of one conversation (ChatGPT `mapping`, Claude `chat_messages`); larger ones count as broken. */
  nodes: number;
  /** Characters of one message (longer ones are cut). */
  messageChars: number;
  /** Entries of the ZIP's central directory. */
  zipEntries: number;
  /** Messages of one import (all chats together); the chats beyond are left out (`more`). */
  messages: number;
  /** Bytes read from the upload at once (compressed data of a ZIP: small, so one piece cannot inflate to much). */
  readBytes: number;
  zipReadBytes: number;
}

export const IMPORT_LIMITS: ImportLimits = {
  jsonBytes: 1024 * 1024 * 1024,
  // 32 MB (2.25, W1-11; was 8 MB): long Claude chats with thousands of messages carry each text twice (`text` and
  // `content`) plus thinking; unused values are dropped before they count.
  chatBytes: 32 * 1024 * 1024,
  chats: AI_IMPORT_MAX_CHATS,
  nodes: 20_000,
  depth: 64,
  messageChars: 400_000,
  zipEntries: 200_000,
  messages: 500_000,
  readBytes: 256 * 1024,
  zipReadBytes: 16 * 1024,
};

/** A failure the user can act on (wrong file, too large): 400 with this text. */
export class ImportError extends Error {}

/* ---------------- reading the upload ---------------- */

/** Random access to the uploaded file (on disk, or a buffer in tests). */
export interface ByteSource {
  size: number;
  read(pos: number, len: number): Promise<Uint8Array>;
  close?(): Promise<void>;
}

export function bufferSource(buf: Uint8Array): ByteSource {
  return { size: buf.length, read: async (pos, len) => buf.subarray(pos, Math.min(buf.length, pos + len)) };
}

export async function fileSource(file: string): Promise<ByteSource> {
  const fh = await fs.promises.open(file, 'r');
  const { size } = await fh.stat();
  return {
    size,
    read: async (pos, len) => {
      const n = Math.max(0, Math.min(len, size - pos));
      const out = Buffer.alloc(n);
      let got = 0;
      while (got < n) {
        const { bytesRead } = await fh.read(out, got, n - got, pos + got);
        if (!bytesRead) break;
        got += bytesRead;
      }
      return out.subarray(0, got);
    },
    close: () => fh.close(),
  };
}

/** Gives the event loop a turn now and then (requests keep being answered while an import runs). */
function yielder(everyMs = 12) {
  let last = Date.now();
  return async () => {
    if (Date.now() - last < everyMs) return;
    await new Promise<void>((r) => setImmediate(r));
    last = Date.now();
  };
}

const u16 = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8);
const u32 = (b: Uint8Array, i: number) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16)) + b[i + 3] * 0x1000000;
const u64 = (b: Uint8Array, i: number) => u32(b, i) + u32(b, i + 4) * 0x100000000;

interface ZipEntry {
  name: string;
  flags: number;
  method: number;
  compSize: number;
  size: number;
  offset: number;
}

const INVALID_ZIP = 'Die Datei ist kein gültiges ZIP-Archiv';

/** The entries of a ZIP from its central directory (sizes there are the real ones, unlike streamed local headers). */
export async function zipEntries(src: ByteSource, limits: ImportLimits = IMPORT_LIMITS): Promise<ZipEntry[]> {
  const tailLen = Math.min(src.size, 22 + 0xffff);
  const tail = await src.read(src.size - tailLen, tailLen);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--)
    if (u32(tail, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  if (eocd < 0) throw new ImportError(INVALID_ZIP);
  let count = u16(tail, eocd + 10);
  let cdSize = u32(tail, eocd + 12);
  let cdOffset = u32(tail, eocd + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    const loc = eocd - 20;
    if (loc < 0 || u32(tail, loc) !== 0x07064b50) throw new ImportError(INVALID_ZIP);
    const at = u64(tail, loc + 8);
    const z = await src.read(at, 56);
    if (z.length < 56 || u32(z, 0) !== 0x06064b50) throw new ImportError(INVALID_ZIP);
    count = u64(z, 32);
    cdSize = u64(z, 40);
    cdOffset = u64(z, 48);
  }
  if (count > limits.zipEntries) throw new ImportError('Das Archiv enthält zu viele Dateien');
  if (cdOffset + cdSize > src.size || cdSize > count * (46 + 3 * 0xffff)) throw new ImportError(INVALID_ZIP);
  const cd = await src.read(cdOffset, cdSize);
  const out: ZipEntry[] = [];
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > cd.length || u32(cd, p) !== 0x02014b50) throw new ImportError(INVALID_ZIP);
    const flags = u16(cd, p + 8);
    const method = u16(cd, p + 10);
    let compSize = u32(cd, p + 20);
    let size = u32(cd, p + 24);
    const nameLen = u16(cd, p + 28);
    const extraLen = u16(cd, p + 30);
    const commentLen = u16(cd, p + 32);
    let offset = u32(cd, p + 42);
    if (p + 46 + nameLen + extraLen > cd.length) throw new ImportError(INVALID_ZIP);
    // Only short names can be "conversations.json" (at most one folder): long ones are not even decoded.
    const name = nameLen <= 64 ? new TextDecoder().decode(cd.subarray(p + 46, p + 46 + nameLen)) : '';
    // ZIP64: the sizes and the offset that do not fit 32 bits are in the extra field 0x0001, in this order.
    if (compSize === 0xffffffff || size === 0xffffffff || offset === 0xffffffff) {
      let e = p + 46 + nameLen;
      const end = e + extraLen;
      while (e + 4 <= end) {
        const id = u16(cd, e);
        const len = u16(cd, e + 2);
        if (id === 0x0001) {
          let q = e + 4;
          if (size === 0xffffffff && q + 8 <= e + 4 + len) (size = u64(cd, q)), (q += 8);
          if (compSize === 0xffffffff && q + 8 <= e + 4 + len) (compSize = u64(cd, q)), (q += 8);
          if (offset === 0xffffffff && q + 8 <= e + 4 + len) offset = u64(cd, q);
          break;
        }
        e += 4 + len;
      }
    }
    out.push({ name, flags, method, compSize, size, offset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/**
 * The conversation files of an export archive: `conversations.json` (or numbered parts `conversations-001.json`) at
 * the top or in one folder. Nothing else is read; names are only compared, never used as paths.
 */
export function conversationEntries(entries: ZipEntry[]): ZipEntry[] {
  return entries
    .filter((e) => {
      const name = e.name.replace(/\\/g, '/');
      if (name.startsWith('/') || /^[a-z]:/i.test(name) || name.endsWith('/')) return false;
      const parts = name.split('/');
      if (parts.length > 2 || parts.some((s) => s === '..' || s === '.' || s === '') || parts[0] === '__MACOSX') return false;
      return /^conversations(?:[-_]\d{1,4})?\.json$/i.test(parts[parts.length - 1]);
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
}

/** The JSON bytes of one entry, inflated piece by piece (the inflated size is counted, not taken from the header). */
async function* entryBytes(src: ByteSource, e: ZipEntry, limits: ImportLimits, budget: { left: number }, pause: () => Promise<void>): AsyncGenerator<Uint8Array> {
  if (e.flags & 1) throw new ImportError('Verschlüsselte Archive werden nicht unterstützt');
  if (e.method !== 0 && e.method !== 8) throw new ImportError('Das Archiv nutzt eine nicht unterstützte Kompression');
  const head = await src.read(e.offset, 30);
  if (head.length < 30 || u32(head, 0) !== 0x04034b50) throw new ImportError(INVALID_ZIP);
  const start = e.offset + 30 + u16(head, 26) + u16(head, 28);
  if (start + e.compSize > src.size) throw new ImportError(INVALID_ZIP);
  const out: Uint8Array[] = [];
  const take = (chunk: Uint8Array) => {
    budget.left -= chunk.length;
    if (budget.left < 0) throw new ImportError('conversations.json ist zu groß');
    out.push(chunk);
  };
  const inflate = e.method === 8 ? new Inflate((chunk) => take(chunk)) : null;
  const step = inflate ? limits.zipReadBytes : limits.readBytes;
  for (let pos = start, end = start + e.compSize; pos < end; ) {
    const len = Math.min(step, end - pos);
    const chunk = await src.read(pos, len);
    if (chunk.length < len) throw new ImportError(INVALID_ZIP);
    pos += len;
    try {
      if (inflate) inflate.push(chunk, pos >= end);
      else take(chunk);
    } catch (err) {
      if (err instanceof ImportError) throw err;
      throw new ImportError('Das Archiv ist beschädigt');
    }
    while (out.length) yield out.shift()!;
    await pause();
  }
}

/** The bytes of an uploaded conversations.json, piece by piece. */
async function* plainBytes(src: ByteSource, limits: ImportLimits, budget: { left: number }, pause: () => Promise<void>): AsyncGenerator<Uint8Array> {
  for (let pos = 0; pos < src.size; ) {
    const chunk = await src.read(pos, Math.min(limits.readBytes, src.size - pos));
    if (!chunk.length) break;
    pos += chunk.length;
    budget.left -= chunk.length;
    if (budget.left < 0) throw new ImportError('conversations.json ist zu groß');
    yield chunk;
    await pause();
  }
}

/**
 * Values of these keys are never used by the import (attachment texts, tool inputs, search results, citations):
 * they are dropped while the bytes stream by (replaced by `null`), so they count neither toward `chatBytes` nor
 * toward memory (W1-11: real Claude exports carry whole files in `extracted_content` and artifacts in `input`).
 */
export const SKIPPED_KEYS: ReadonlySet<string> = new Set([
  'extracted_content',
  'input',
  'display_content',
  'citations',
  'search_result_groups',
  'content_references',
  'safe_urls',
  'aggregate_result',
  '_cite_metadata',
  'jit_plugin_data',
  'search_queries',
]);
const NULL_BYTES = new Uint8Array([0x6e, 0x75, 0x6c, 0x6c]);
/**
 * Values (objects, arrays and the items/keys after a comma) of one conversation at most (2.25, R3-EV02). `chatBytes`
 * alone allowed 32 MB of `{},{},…`: 11 million objects, ~715 MB heap and 2.2 s of blocked event loop in one
 * `JSON.parse`. Two million keep that at the level of the old 8 MB limit (~64 MB, ~0.2 s) and are far above a real
 * chat at the node limit (20 000 messages × ~50 values).
 */
export const CHAT_VALUES_MAX = 2_000_000;
/** Longest key compared with `SKIPPED_KEYS` (longer strings are not collected). */
const KEY_MAX = 32;

/**
 * Splits a JSON array into its elements without parsing it as a whole: tracks strings and nesting on the bytes
 * (structural characters are ASCII; bytes of multi-byte UTF-8 characters never look like them). A top-level object
 * is one element. An element larger than `maxBytes` (after dropping the values of `skipKeys`) or nested deeper than
 * `maxDepth` is dropped and reported as `null`.
 */
export class JsonArraySplitter {
  private started = false;
  private base = 1;
  private depth = 0;
  private inStr = false;
  private esc = false;
  private inElem = false;
  private parts: Uint8Array[] = [];
  private bytes = 0;
  /** Values of the element so far (`{`, `[` and `,` outside strings and dropped values). */
  private values = 0;
  private tooLarge = false;
  /** Bytes of the string being read when it may be a key (inside an element, not skipped), else null. */
  private key: number[] | null = null;
  /** The last string read when it was short (a key if a ':' follows). */
  private lastStr: string | null = null;
  /** The next value belongs to a skipped key. */
  private skipNext = false;
  /** Skipping a value: a string, an object/array (until `depth` is back at `skipDepth`) or a literal. */
  private skipping: '' | 'str' | 'nest' | 'prim' = '';
  private skipDepth = 0;
  done = false;
  readonly out: (Uint8Array | null)[] = [];

  constructor(
    private maxBytes: number,
    private maxDepth = 64,
    private skipKeys: ReadonlySet<string> = SKIPPED_KEYS,
    private maxValues = CHAT_VALUES_MAX,
  ) {}

  feed(chunk: Uint8Array) {
    let from = this.inElem && !this.skipping ? 0 : -1;
    for (let i = 0; i < chunk.length; i++) {
      const b = chunk[i];
      if (this.inStr) {
        if (this.esc) this.esc = false;
        else if (b === 0x5c) this.esc = true;
        else if (b === 0x22) {
          this.inStr = false;
          if (this.key) this.lastStr = String.fromCharCode(...this.key);
          this.key = null;
          if (this.skipping === 'str') {
            this.skipping = '';
            from = i + 1;
          }
          continue;
        }
        if (this.key) {
          if (this.key.length < KEY_MAX) this.key.push(b);
          else this.key = null;
        }
        continue;
      }
      if (b === 0x20 || b === 0x0a || b === 0x0d || b === 0x09) continue;
      if (!this.started) {
        // A UTF-8 byte order mark before the JSON.
        if (b === 0xef || b === 0xbb || b === 0xbf) continue;
        if (b === 0x5b) {
          this.started = true;
          this.depth = 1;
          this.base = 1;
          continue;
        }
        if (b === 0x7b) {
          this.started = true;
          this.base = 0;
        } else throw new ImportError('Die Datei ist keine conversations.json eines Exports');
      }
      if (this.done) throw new ImportError('Die Datei ist keine gültige JSON-Datei');
      if (this.skipNext) {
        // The first byte of a skipped value: what came before is kept, the value becomes `null`.
        this.skipNext = false;
        if (from >= 0) this.add(chunk.subarray(from, i));
        this.add(NULL_BYTES);
        from = -1;
        if (b === 0x22) {
          this.skipping = 'str';
          this.inStr = true;
          continue;
        }
        if (b === 0x7b || b === 0x5b) {
          this.skipping = 'nest';
          this.skipDepth = this.depth;
        } else {
          this.skipping = 'prim';
          continue;
        }
      } else if (this.skipping === 'prim') {
        if (b !== 0x2c && b !== 0x7d && b !== 0x5d) continue;
        // The delimiter after the literal is kept.
        this.skipping = '';
        from = i;
      }
      if (b === 0x22) {
        this.inStr = true;
        this.key = this.inElem && !this.skipping ? [] : null;
        continue;
      }
      if (b === 0x3a) {
        if (this.inElem && !this.skipping && this.lastStr !== null && this.skipKeys.has(this.lastStr)) this.skipNext = true;
        this.lastStr = null;
        continue;
      }
      this.lastStr = null;
      // R3-EV02: many tiny values cost JSON.parse far more than their bytes.
      if (this.inElem && !this.skipping && !this.tooLarge && (b === 0x2c || b === 0x7b || b === 0x5b) && ++this.values > this.maxValues) {
        this.tooLarge = true;
        this.parts = [];
      }
      if (b === 0x7b || b === 0x5b) {
        if (this.depth === this.base && !this.inElem) {
          this.inElem = true;
          from = i;
          this.parts = [];
          this.bytes = 0;
          this.values = 0;
          this.tooLarge = false;
        }
        this.depth++;
        // Nested deeper than any conversation is (KI-I M1b): dropped like a too large one, JSON.parse never sees it.
        if (this.inElem && this.depth - this.base > this.maxDepth && !this.tooLarge) {
          this.tooLarge = true;
          this.parts = [];
        }
      } else if (b === 0x7d || b === 0x5d) {
        this.depth--;
        if (this.depth < 0) throw new ImportError('Die Datei ist keine gültige JSON-Datei');
        if (this.skipping === 'nest' && this.depth === this.skipDepth) {
          this.skipping = '';
          from = i + 1;
        } else if (this.inElem && this.depth === this.base) {
          this.add(chunk.subarray(from, i + 1));
          this.out.push(this.tooLarge ? null : concat(this.parts, this.bytes));
          this.parts = [];
          this.inElem = false;
          from = -1;
        }
        if (this.depth === 0) this.done = true;
      }
    }
    if (this.inElem && from >= 0) this.add(chunk.subarray(from));
  }

  private add(piece: Uint8Array) {
    if (this.tooLarge || !piece.length) return;
    this.bytes += piece.length;
    if (this.bytes > this.maxBytes) {
      this.tooLarge = true;
      this.parts = [];
      return;
    }
    // Copied: the chunk's buffer may be reused by the reader.
    this.parts.push(piece.slice());
  }

  /** The end of the input: an element cut off counts as broken. */
  end(): { cut: boolean; empty: boolean } {
    return { cut: this.inElem, empty: !this.started };
  }
}

function concat(parts: Uint8Array[], size: number): Uint8Array {
  if (parts.length === 1) return parts[0];
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** One entry of the export: a parsed conversation, or broken (invalid JSON, too large, cut off). */
export type ExportItem = { raw: unknown; hash: string; bytes: number } | { broken: true };

/** The conversations of an upload (ZIP of the export or conversations.json), one at a time. */
export async function* exportItems(src: ByteSource, limits: ImportLimits = IMPORT_LIMITS): AsyncGenerator<ExportItem> {
  const head = await src.read(0, 4);
  const isZip = head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b && ((head[2] === 3 && head[3] === 4) || (head[2] === 5 && head[3] === 6));
  const pause = yielder();
  const budget = { left: limits.jsonBytes };
  let streams: AsyncGenerator<Uint8Array>[];
  if (isZip) {
    const files = conversationEntries(await zipEntries(src, limits));
    if (!files.length) throw new ImportError('Im Archiv fehlt conversations.json');
    streams = files.map((e) => entryBytes(src, e, limits, budget, pause));
  } else streams = [plainBytes(src, limits, budget, pause)];
  const decoder = new TextDecoder('utf-8', { fatal: false });
  for (const stream of streams) {
    const split = new JsonArraySplitter(limits.chatBytes, limits.depth);
    for await (const chunk of stream) {
      split.feed(chunk);
      while (split.out.length) {
        const el = split.out.shift()!;
        if (!el) {
          yield { broken: true };
          continue;
        }
        let raw: unknown;
        try {
          raw = JSON.parse(decoder.decode(el));
        } catch {
          yield { broken: true };
          continue;
        }
        yield { raw, hash: crypto.createHash('sha256').update(el).digest('hex').slice(0, 32), bytes: el.length };
        await pause();
      }
    }
    const end = split.end();
    if (end.empty) throw new ImportError('Die Datei ist keine conversations.json eines Exports');
    if (end.cut) yield { broken: true };
  }
}

/* ---------------- conversations → message tree ---------------- */

export interface ImportedMessage {
  key: string;
  parent: string | null;
  role: 'user' | 'assistant';
  content: string;
  reasoning: string;
  createdAt: string;
  model: string | null;
}

export interface ImportedChat {
  id: string;
  source: AiImportSource;
  title: string;
  createdAt: string;
  updatedAt: string;
  model: string | null;
  attachments: number;
  /** Parents before their children. */
  messages: ImportedMessage[];
  /** The visible variant (ChatGPT `current_node`). */
  leaf: string | null;
}

interface Node extends ImportedMessage {
  order: number;
  attachments: number;
  absorbed?: number;
  kids: string[];
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/** A time of the export as ISO string: seconds (ChatGPT) or an ISO date (Claude); null when missing or absurd. */
function isoTime(v: unknown): string | null {
  let ms: number;
  if (typeof v === 'number') ms = v * 1000;
  else if (typeof v === 'string' && v) ms = Date.parse(v);
  else return null;
  if (!Number.isFinite(ms) || ms < Date.UTC(2000, 0, 1) || ms > Date.now() + 86_400_000) return null;
  return new Date(ms).toISOString();
}

/** A file name inside the note for an attachment: nothing that could make Markdown out of it (links, emphasis). */
const safeName = (name: string) =>
  name
    .replace(/[[\]()<>`*_|\\\r\n\t]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);

/** Citation marks of ChatGPT's web search (private-use characters, "【4†source】") make no sense outside of it. */
const cleanText = (s: string) =>
  s
    .replace(/[^]{0,400}/g, '')
    .replace(/【\d+(?::\d+)?†[^】]{0,200}】/g, '')
    .replace(/[-]/g, '');

const joinText = (a: string, b: string) => (a && b ? `${a}\n\n${b}` : a || b);

export interface NormalizeOptions {
  /** "Anhang nicht importiert" in the user's language. */
  attachmentLabel: string;
  limits?: ImportLimits;
  /** Bytes of the conversation's JSON: the text kept of it may not be larger (plus a little, KI-I M3). */
  bytes?: number;
}

/** Room for the text a conversation adds to its JSON (placeholders, joins) beyond its own bytes. */
const TEXT_SLACK = 4096;
/** What a message costs in the budget beyond its text (its row in the database). */
export const ROW_COST = 256;
/**
 * Room for the rows of a chat beyond its JSON (2.25, W1-11): short questions and answers ("Frage 1" / "Antwort 1")
 * have fewer bytes of JSON than a row costs, so a chat of a few hundred of them counted as broken. 128 KB are about
 * 500 rows; an export of thousands of tiny messages (KI-I M4, case F) still does not fit.
 */
export const ROW_ALLOWANCE = 128 * 1024;
/** The longest placeholder label: the preview counts with it, so no chat it lists fails in the import for its label. */
const LONGEST_LABEL = 'x'.repeat(80);
/** Most placeholder lines of one message; the rest is counted in one line ("[… ×N]"). */
const NOTE_LINES = 20;

/** The text a chat may keep: its JSON's bytes plus a little, at most `chatBytes`. */
const textBudget = (opts: NormalizeOptions) => {
  const max = (opts.limits ?? IMPORT_LIMITS).chatBytes;
  return opts.bytes === undefined ? max : Math.min(max, opts.bytes + TEXT_SLACK);
};
/** Text and rows together: the text budget plus `ROW_ALLOWANCE`, at most `chatBytes`. */
const rowBudget = (opts: NormalizeOptions) => {
  const max = (opts.limits ?? IMPORT_LIMITS).chatBytes;
  return opts.bytes === undefined ? max : Math.min(max, opts.bytes + TEXT_SLACK + ROW_ALLOWANCE);
};

/** The placeholders of a message as lines: at most `NOTE_LINES`, the others summed up in the last one. */
function noteLines(notes: string[], label: string): string {
  if (notes.length <= NOTE_LINES) return notes.join('\n');
  return [...notes.slice(0, NOTE_LINES - 1), `[${label} ×${notes.length - NOTE_LINES + 1}]`].join('\n');
}

/** A conversation of a ChatGPT or Claude export in Ask AI's shape; null when it is neither (or broken). */
export function normalizeChat(raw: unknown, hash: string, opts: NormalizeOptions): ImportedChat | null {
  if (!isObj(raw)) return null;
  try {
    if (isObj(raw.mapping)) return chatgptChat(raw, hash, opts);
    if (Array.isArray(raw.chat_messages)) return claudeChat(raw, hash, opts);
  } catch {
    return null;
  }
  return null;
}

/** The placeholder of an attachment that is not imported. */
const placeholder = (label: string, name?: string | null) => (name && safeName(name) ? `[${label}: ${safeName(name)}]` : `[${label}]`);

function chatgptMessage(m: unknown, label: string): { role: 'user' | 'assistant'; content: string; reasoning: string; attachments: number; createdAt: string | null; model: string | null } | null {
  if (!isObj(m)) return null;
  const role = isObj(m.author) ? m.author.role : null;
  if (role !== 'user' && role !== 'assistant') return null;
  const meta = isObj(m.metadata) ? m.metadata : {};
  if (meta.is_visually_hidden_from_conversation === true) return null;
  // A call of a tool (code, browsing, DALL·E): its result follows as a tool message, the answer after that.
  if (role === 'assistant' && typeof m.recipient === 'string' && m.recipient !== 'all') return null;
  const c = isObj(m.content) ? m.content : {};
  const type = str(c.content_type) ?? 'text';
  const texts: string[] = [];
  const notes: string[] = [];
  let reasoning = '';
  let images = 0;
  const partsOf = (parts: unknown[]) => {
    for (const p of parts) {
      if (typeof p === 'string') texts.push(p);
      else if (isObj(p)) {
        if (p.content_type === 'audio_transcription' && typeof p.text === 'string') texts.push(p.text);
        else if (typeof p.text === 'string' && !p.asset_pointer) texts.push(p.text);
        else if (p.content_type === 'image_asset_pointer') images++;
        else if (p.asset_pointer || typeof p.content_type === 'string') notes.push(placeholder(label));
      }
    }
  };
  switch (type) {
    case 'user_editable_context':
    case 'model_editable_context':
    case 'reasoning_recap':
    case 'system_error':
    case 'tether_browsing_display':
    case 'tether_quote':
    case 'execution_output':
      return null;
    case 'thoughts':
      reasoning = (Array.isArray(c.thoughts) ? c.thoughts : [])
        .filter(isObj)
        .map((t) => [str(t.summary), str(t.content)].filter(Boolean).join('\n\n'))
        .filter(Boolean)
        .join('\n\n');
      break;
    case 'code':
      if (typeof c.text === 'string' && c.text.trim()) texts.push('```' + (str(c.language) ?? '').replace(/[^\w+-]/g, '') + '\n' + c.text.replace(/```/g, '`​``') + '\n```');
      break;
    default:
      if (Array.isArray(c.parts)) partsOf(c.parts);
      else if (typeof c.text === 'string') texts.push(c.text);
      else if (typeof c.result === 'string') texts.push(c.result);
  }
  // Uploaded files (named); pictures beyond the named ones (made by DALL·E, pasted) without a name.
  const files = Array.isArray(meta.attachments) ? meta.attachments.filter(isObj) : [];
  for (const f of files) notes.push(placeholder(label, str(f.name)));
  const namedImages = files.filter((f) => String(f.mime_type ?? '').startsWith('image/') || typeof f.width === 'number').length;
  for (let i = namedImages; i < images; i++) notes.push(placeholder(label));
  const content = joinText(noteLines(notes, label), cleanText(texts.join('\n')).trim());
  if (!content.trim() && !reasoning.trim()) return null;
  return { role, content, reasoning, attachments: notes.length, createdAt: isoTime(m.create_time), model: modelName(meta.model_slug) };
}

function chatgptChat(raw: Obj, hash: string, opts: NormalizeOptions): ImportedChat | null {
  const limits = opts.limits ?? IMPORT_LIMITS;
  const mapping = raw.mapping as Obj;
  const entries = Object.entries(mapping);
  if (entries.length > limits.nodes) return null;
  const created = isoTime(raw.create_time);
  // Parents from the nodes' `parent`, gaps filled from `children` (a Map: ids like "__proto__" are plain keys).
  const nodes = new Map<string, Obj>();
  for (const [k, v] of entries) if (isObj(v)) nodes.set(k, v);
  const parentOf = new Map<string, string | null>();
  for (const [k, v] of nodes) {
    const p = str(v.parent);
    parentOf.set(k, p && p !== k && nodes.has(p) ? p : null);
  }
  for (const [k, v] of nodes)
    if (Array.isArray(v.children)) for (const ch of v.children) if (typeof ch === 'string' && ch !== k && nodes.has(ch) && parentOf.get(ch) === null && !str(nodes.get(ch)!.parent)) parentOf.set(ch, k);
  breakCycles(parentOf);
  const kept = new Map<string, Node>();
  let order = 0;
  for (const [k, v] of nodes) {
    const m = chatgptMessage(v.message, opts.attachmentLabel);
    order++;
    if (!m) continue;
    kept.set(k, { key: k, parent: null, role: m.role, content: m.content, reasoning: m.reasoning, createdAt: m.createdAt ?? '', model: m.model, order, attachments: m.attachments, kids: [] });
  }
  const leafRaw = str(raw.current_node);
  const above = keptAncestors(kept, parentOf);
  const leaf = leafRaw && nodes.has(leafRaw) ? above(leafRaw, true) : null;
  for (const n of kept.values()) n.parent = above(n.key, false);
  const title = (str(raw.title) ?? '').trim();
  return finish({ id: sourceId(raw.conversation_id ?? raw.id, hash), source: 'chatgpt', title, created, updated: isoTime(raw.update_time), model: modelName(raw.default_model_slug), kept, leaf, limits, budget: textBudget(opts), rowBudget: rowBudget(opts) });
}

function claudeChat(raw: Obj, hash: string, opts: NormalizeOptions): ImportedChat | null {
  const limits = opts.limits ?? IMPORT_LIMITS;
  const list = (raw.chat_messages as unknown[]).filter(isObj);
  if (list.length > limits.nodes) return null;
  const label = opts.attachmentLabel;
  const ids = new Map<string, Obj>();
  list.forEach((m, i) => ids.set(str(m.uuid) ?? `#${i}`, m));
  const keys = [...ids.keys()];
  // Newer exports name the parent of each message (branches); older ones are one line in order.
  const tree = list.some((m) => typeof m.parent_message_uuid === 'string' && ids.has(m.parent_message_uuid));
  const parentOf = new Map<string, string | null>();
  keys.forEach((k, i) => {
    const p = tree ? str(ids.get(k)!.parent_message_uuid) : i > 0 ? keys[i - 1] : null;
    parentOf.set(k, p && p !== k && ids.has(p) ? p : null);
  });
  breakCycles(parentOf);
  const kept = new Map<string, Node>();
  keys.forEach((k, i) => {
    const m = ids.get(k)!;
    const role = m.sender === 'human' ? 'user' : m.sender === 'assistant' ? 'assistant' : null;
    if (!role) return;
    const texts: string[] = [];
    let reasoning = '';
    if (Array.isArray(m.content) && m.content.some((b) => isObj(b) && (b.type === 'text' || b.type === 'thinking'))) {
      for (const b of m.content.filter(isObj)) {
        if (b.type === 'text' && typeof b.text === 'string') texts.push(b.text);
        else if (b.type === 'thinking' && typeof b.thinking === 'string') reasoning = joinText(reasoning, b.thinking);
      }
    } else if (typeof m.text === 'string') texts.push(m.text);
    const notes = [...(Array.isArray(m.attachments) ? m.attachments : []), ...(Array.isArray(m.files) ? m.files : [])].filter(isObj).map((f) => placeholder(label, str(f.file_name) ?? str(f.name)));
    const content = joinText(noteLines(notes, label), texts.join('\n\n').trim());
    if (!content.trim() && !reasoning.trim()) return;
    kept.set(k, { key: k, parent: null, role, content, reasoning, createdAt: isoTime(m.created_at) ?? '', model: modelName(m.model), order: i, attachments: notes.length, kids: [] });
  });
  const above = keptAncestors(kept, parentOf);
  for (const n of kept.values()) n.parent = above(n.key, false);
  const leafRaw = str(raw.current_leaf_message_uuid);
  const leaf = leafRaw && ids.has(leafRaw) ? above(leafRaw, true) : null;
  return finish({ id: sourceId(raw.uuid, hash), source: 'claude', title: (str(raw.name) ?? '').trim(), created: isoTime(raw.created_at), updated: isoTime(raw.updated_at), model: modelName(raw.model), kept, leaf, limits, budget: textBudget(opts), rowBudget: rowBudget(opts) });
}

const sourceId = (v: unknown, hash: string) => {
  const s = typeof v === 'string' ? v.trim().slice(0, 200) : '';
  return s || `sha256:${hash}`;
};

/** Parent links with a loop (broken exports): the link that closes the loop is cut. */
function breakCycles(parentOf: Map<string, string | null>) {
  const state = new Map<string, 1 | 2>();
  for (const start of parentOf.keys()) {
    if (state.has(start)) continue;
    const chain: string[] = [];
    let k: string | null = start;
    while (k && !state.has(k)) {
      state.set(k, 1);
      chain.push(k);
      const p: string | null = parentOf.get(k) ?? null;
      if (p && state.get(p) === 1) {
        parentOf.set(k, null);
        break;
      }
      k = p;
    }
    for (const c of chain) state.set(c, 2);
  }
}

/** Name of a model as stored (info only): at most 200 characters. */
const modelName = (v: unknown): string | null => {
  const s = str(v)?.trim();
  return s ? s.slice(0, 200) : null;
};

/**
 * The nearest kept node at or (with `self` false: strictly) above a node. Each node's answer is remembered, so all
 * nodes together take linear time (a long chain of dropped nodes above many kept ones was quadratic, KI-I M1a).
 */
export function keptAncestors(kept: ReadonlyMap<string, unknown>, parentOf: ReadonlyMap<string, string | null>): (key: string, self: boolean) => string | null {
  const memo = new Map<string, string | null>();
  return (key, self) => {
    if (self && kept.has(key)) return key;
    const path: string[] = [];
    let found: string | null = null;
    for (let k: string | null = key; k !== null && path.length <= parentOf.size; ) {
      const known = memo.get(k);
      if (known !== undefined || memo.has(k)) {
        found = known ?? null;
        break;
      }
      path.push(k);
      const p: string | null = parentOf.get(k) ?? null;
      if (p !== null && kept.has(p)) {
        found = p;
        break;
      }
      k = p;
    }
    // Every node on the way (the first one, then dropped ones) has the same nearest kept node above it.
    for (const x of path) memo.set(x, found);
    return found;
  };
}

/**
 * Orders the kept messages (parents first, variants by time), joins messages of the same role that follow each other
 * (left behind when the tool calls between them are dropped: Ask AI alternates questions and answers) and finds the
 * visible variant.
 */
function finish(c: { id: string; source: AiImportSource; title: string; created: string | null; updated: string | null; model: string | null; kept: Map<string, Node>; leaf: string | null; limits: ImportLimits; budget: number; rowBudget: number }): ImportedChat | null {
  const { kept } = c;
  if (!kept.size) return null;
  const rootKeys: string[] = [];
  for (const n of kept.values()) (n.parent ? kept.get(n.parent)!.kids : rootKeys).push(n.key);
  const byTime = (a: string, b: string) => {
    const x = kept.get(a)!;
    const y = kept.get(b)!;
    return (x.createdAt || '').localeCompare(y.createdAt || '') || x.order - y.order;
  };
  rootKeys.sort(byTime);
  for (const n of kept.values()) n.kids.sort(byTime);
  const order: Node[] = [];
  const queue = [...rootKeys];
  for (let i = 0; i < queue.length; i++) {
    const n = kept.get(queue[i])!;
    order.push(n);
    for (const k of n.kids) queue.push(k);
  }
  const attachments = order.reduce((s, n) => s + n.attachments, 0);
  for (const n of order) {
    const p = n.parent ? kept.get(n.parent) : undefined;
    // Only along a line (tool chains are one): a parent with variants below stays as it is – copying it into each
    // child would multiply its text (KI-I H1).
    if (!p || p.role !== n.role || p.kids.length !== 1) continue;
    n.content = joinText(p.content, n.content);
    n.reasoning = joinText(p.reasoning, n.reasoning);
    n.model = n.model ?? p.model;
    n.parent = p.parent;
    p.absorbed = (p.absorbed ?? 0) + 1;
  }
  const gone = new Set(order.filter((n) => n.absorbed && n.absorbed === n.kids.length).map((n) => n.key));
  const list = order.filter((n) => !gone.has(n.key));
  // The text kept of one chat stays within its JSON's bytes (plus a little) and `chatBytes`; more counts as broken
  // (KI-I H1, M3: placeholders of empty attachments multiplied the text).
  // Each message also costs its row (KI-I M4: thousands of tiny messages grew the database sevenfold), with some room
  // beyond the JSON for chats of short messages (W1-11).
  const text = list.reduce((sum, n) => sum + n.content.length + n.reasoning.length, 0);
  if (text > c.budget || text + list.length * ROW_COST > c.rowBudget) return null;
  // Times: missing ones from the message before (the chat's start for the first), never before the parent.
  const start = c.created ?? list.find((n) => n.createdAt)?.createdAt ?? now();
  const time = new Map<string, string>();
  for (const n of list) {
    const parentTime = n.parent ? time.get(n.parent) : undefined;
    let t = n.createdAt || parentTime || start;
    if (parentTime && t < parentTime) t = parentTime;
    time.set(n.key, t);
    n.createdAt = t;
    if (n.content.length > c.limits.messageChars) n.content = n.content.slice(0, c.limits.messageChars) + ' …';
    if (n.reasoning.length > c.limits.messageChars) n.reasoning = n.reasoning.slice(0, c.limits.messageChars) + ' …';
  }
  // The visible variant: the export's, else the newest message without an answer. A message joined into its
  // child leads down to that child.
  let leaf = c.leaf;
  while (leaf && gone.has(leaf)) leaf = kept.get(leaf)!.kids.at(-1) ?? null;
  if (!leaf) {
    const parents = new Set(list.map((n) => n.parent));
    const leaves = list.filter((n) => !parents.has(n.key));
    leaf = leaves.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.order - b.order).at(-1)?.key ?? null;
  }
  const latest = list.reduce((m, n) => (n.createdAt > m ? n.createdAt : m), '');
  const updated = [c.updated, latest].filter(Boolean).sort().at(-1) ?? start;
  const firstQuestion = list.find((n) => n.role === 'user')?.content.replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim() ?? '';
  const title = (c.title || firstQuestion).slice(0, AI_CHAT_TITLE_MAX).trim();
  const path = new Set<string>();
  for (let k = leaf; k; k = kept.get(k)?.parent ?? null) path.add(k);
  const model = list.filter((n) => n.role === 'assistant' && path.has(n.key) && n.model).at(-1)?.model ?? c.model ?? null;
  return {
    id: c.id,
    source: c.source,
    title,
    createdAt: start < updated ? start : updated,
    updatedAt: updated,
    model,
    attachments,
    messages: list.map(({ key, parent, role, content, reasoning, createdAt, model: m }) => ({ key, parent, role, content, reasoning, createdAt, model: m })),
    leaf,
  };
}

/* ---------------- preview and background import ---------------- */

interface Pending {
  token: string;
  file: string;
  fileName: string;
  size: number;
  timer: NodeJS.Timeout;
}

type Job = AiImportJob & { userId: string };

export interface ChatImporterDeps {
  db: Database;
  /** Where uploads wait between the preview and the import (emptied at start). */
  dir: string;
  retentionDays: () => number;
  createFolder: (user: UserDTO, name: string) => AiFolderDTO;
  limits?: ImportLimits;
  /** How long an upload waits for its import. */
  keepMs?: number;
}

/** Previews and imports of chat exports: one upload and one running import per user, two previews at a time. */
export class ChatImporter {
  private pending = new Map<string, Pending>();
  private jobs = new Map<string, Job>();
  /** Users whose upload is being read right now (one at a time each), and how many in all. */
  private previewing = new Set<string>();
  private limits: ImportLimits;

  constructor(private d: ChatImporterDeps) {
    this.limits = d.limits ?? IMPORT_LIMITS;
    // Uploads of a run before (restart) are gone with it.
    fs.rmSync(d.dir, { recursive: true, force: true });
  }

  /** Reads an upload and lists its chats; the file waits for the import (`start`) or is removed after a while. */
  async preview(user: UserDTO, fileName: string, data: Buffer): Promise<AiImportPreview> {
    // One preview per user at a time (a second one would leave the first one's file behind, KI-I M2), four in all.
    if (this.previewing.has(user.id) || this.previewing.size >= 4) throw new HttpError(429, 'busy', 'Gerade laufen schon Importe. Bitte gleich noch einmal versuchen.');
    this.discard(user.id);
    const token = crypto.randomBytes(18).toString('base64url');
    const file = path.join(this.d.dir, `${newId()}.upload`);
    // Taken right before `try`: whatever fails below, `finally` frees the user again.
    this.previewing.add(user.id);
    try {
      await fs.promises.mkdir(this.d.dir, { recursive: true, mode: 0o700 });
      await fs.promises.writeFile(file, data, { mode: 0o600 });
      const known = this.known(user.id);
      const expiredBefore = this.expiredBefore();
      const chats: AiImportPreviewChat[] = [];
      const seen = new Set<string>();
      let broken = 0;
      let more = false;
      let messages = 0;
      const src = await fileSource(file);
      try {
        for await (const item of exportItems(src, this.limits)) {
          if ('broken' in item) {
            broken++;
            continue;
          }
          const chat = normalizeChat(item.raw, item.hash, { attachmentLabel: LONGEST_LABEL, limits: this.limits, bytes: item.bytes });
          if (!chat) {
            broken++;
            continue;
          }
          if (seen.has(`${chat.source}:${chat.id}`)) continue;
          if (chats.length >= this.limits.chats || messages + chat.messages.length > this.limits.messages) {
            more = true;
            break;
          }
          seen.add(`${chat.source}:${chat.id}`);
          messages += chat.messages.length;
          chats.push({
            id: chat.id,
            source: chat.source,
            title: chat.title,
            createdAt: chat.createdAt,
            updatedAt: chat.updatedAt,
            messages: chat.messages.length,
            attachments: chat.attachments,
            model: chat.model,
            duplicate: known.has(`${chat.source}:${chat.id}`),
            expired: !!expiredBefore && chat.updatedAt < expiredBefore,
          });
        }
      } finally {
        await src.close?.();
      }
      if (!chats.length && !broken) throw new ImportError('In der Datei wurden keine Chats gefunden');
      const timer = setTimeout(() => this.discard(user.id, token), this.d.keepMs ?? 30 * 60_000);
      timer.unref();
      this.discard(user.id);
      this.pending.set(user.id, { token, file, fileName, size: data.length, timer });
      return { token, fileName, size: data.length, sources: [...new Set(chats.map((c) => c.source))], chats: chats.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), broken, more, retentionDays: this.d.retentionDays() };
    } catch (e) {
      await fs.promises.rm(file, { force: true });
      if (e instanceof ImportError) throw badRequest(e.message);
      throw e;
    } finally {
      this.previewing.delete(user.id);
    }
  }

  /** Drops the waiting upload of a user (another one, cancel, expired). */
  discard(userId: string, token?: string) {
    const p = this.pending.get(userId);
    if (!p || (token && p.token !== token)) return;
    clearTimeout(p.timer);
    this.pending.delete(userId);
    fs.rm(p.file, { force: true }, () => {});
  }

  /** Starts the import of the chosen chats of the waiting upload; runs in the background (`job` tells the progress). */
  start(user: UserDTO, input: AiImportStartInput): AiImportJob {
    const p = this.pending.get(user.id);
    if (!p || p.token !== input.token) throw notFound('Die hochgeladene Datei ist nicht mehr da. Bitte wähle sie noch einmal.');
    if ([...this.jobs.values()].some((j) => j.userId === user.id && j.status === 'running')) throw conflict('Es läuft schon ein Import.');
    let folderId: string | null = null;
    if (input.folder && 'id' in input.folder) {
      if (!this.d.db.get('SELECT 1 FROM ai_folders WHERE id = ? AND user_id = ?', input.folder.id, user.id)) throw notFound('Ordner nicht gefunden');
      folderId = input.folder.id;
    } else if (input.folder) {
      const name = input.folder.name;
      const same = this.d.db.get<{ id: string }>('SELECT id FROM ai_folders WHERE user_id = ? AND name = ? COLLATE NOCASE ORDER BY sort LIMIT 1', user.id, name);
      folderId = same?.id ?? this.d.createFolder(user, name).id;
    }
    clearTimeout(p.timer);
    this.pending.delete(user.id);
    const ids = new Set(input.ids);
    const job: Job = { id: newId(), userId: user.id, status: 'running', total: ids.size, done: 0, imported: 0, skipped: 0, failed: 0, folderId, error: null };
    this.jobs.set(job.id, job);
    void this.run(job, user, p, ids, { tag: !!input.tag, label: input.attachmentLabel ?? 'Anhang nicht importiert' });
    return this.view(job);
  }

  job(userId: string, id: string): AiImportJob {
    const j = this.jobs.get(id);
    if (!j || j.userId !== userId) throw notFound('Import nicht gefunden');
    return this.view(j);
  }

  private view({ userId: _u, ...job }: Job): AiImportJob {
    return { ...job };
  }

  /** `source:id` of the chats this user imported before (and still has). */
  private known(userId: string): Set<string> {
    return new Set(this.d.db.all<{ k: string }>("SELECT source || ':' || source_id AS k FROM ai_chat_imports WHERE user_id = ?", userId).map((r) => r.k));
  }

  /** Chats last changed before this would be deleted by the next clean-up (retention period); null without one. */
  private expiredBefore(): string | null {
    const days = this.d.retentionDays();
    return days > 0 ? new Date(Date.now() - days * 86_400_000).toISOString() : null;
  }

  private async run(job: Job, user: UserDTO, p: Pending, ids: Set<string>, o: { tag: boolean; label: string }) {
    const pause = yielder();
    let src: ByteSource | null = null;
    try {
      src = await fileSource(p.file);
      let messages = 0;
      const known = this.known(user.id);
      const expiredBefore = this.expiredBefore();
      for await (const item of exportItems(src, this.limits)) {
        if (!ids.size) break;
        if ('broken' in item) continue;
        const chat = normalizeChat(item.raw, item.hash, { attachmentLabel: o.label, limits: this.limits, bytes: item.bytes });
        // Chosen by source and id: a ChatGPT and a Claude chat may share an id.
        const key = chat ? `${chat.source}:${chat.id}` : '';
        if (!chat || !ids.has(key)) continue;
        ids.delete(key);
        // The same limit as the preview (it does not list chats beyond it).
        messages += chat.messages.length;
        if (messages > this.limits.messages) {
          job.skipped++;
          job.done++;
          continue;
        }
        if (known.has(`${chat.source}:${chat.id}`) || (expiredBefore && chat.updatedAt < expiredBefore)) job.skipped++;
        else
          try {
            this.store(user.id, chat, job.folderId, o.tag);
            known.add(`${chat.source}:${chat.id}`);
            job.imported++;
          } catch {
            job.failed++;
          }
        job.done++;
        await pause();
      }
      // Chosen ones not found again (should not happen: the same file).
      job.failed += ids.size;
      job.done = job.total;
      job.status = 'done';
    } catch (e) {
      job.status = 'error';
      job.error = e instanceof ImportError ? e.message : 'Der Import ist fehlgeschlagen';
    } finally {
      await src?.close?.().catch(() => {});
      fs.rm(p.file, { force: true }, () => {});
      // The result stays to be asked for a while.
      setTimeout(() => this.jobs.delete(job.id), 60 * 60_000).unref();
    }
  }

  /** One chat with its message tree, all or nothing. */
  store(userId: string, chat: ImportedChat, folderId: string | null, tag: boolean): string {
    const db = this.d.db;
    const chatId = newId();
    db.transaction(() => {
      db.run(
        'INSERT INTO ai_chats (id, user_id, folder_id, title, model_id, temporary, system_prompt, params_json, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, 0, ?, ?, ?, ?)',
        chatId,
        userId,
        folderId,
        chat.title,
        '',
        '{}',
        chat.createdAt,
        chat.updatedAt,
      );
      const ids = new Map<string, string>();
      for (const m of chat.messages) {
        const id = newId();
        ids.set(m.key, id);
        db.run(
          `INSERT INTO ai_messages (id, chat_id, parent_id, role, content, reasoning, model_id, model_name, attachments_json, status, error, tokens_in, tokens_out, duration_ms, extra_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, NULL, ?, '[]', 'done', NULL, NULL, NULL, NULL, '{}', ?)`,
          id,
          chatId,
          m.parent ? (ids.get(m.parent) ?? null) : null,
          m.role,
          m.content,
          m.reasoning,
          m.role === 'assistant' ? m.model : null,
          m.createdAt,
        );
      }
      db.run('UPDATE ai_chats SET current_leaf_id = ? WHERE id = ?', chat.leaf ? (ids.get(chat.leaf) ?? null) : null, chatId);
      db.run('INSERT INTO ai_chat_imports (chat_id, user_id, source, source_id, created_at) VALUES (?, ?, ?, ?, ?)', chatId, userId, chat.source, chat.id, now());
      if (tag) db.run('INSERT OR IGNORE INTO ai_chat_tags (chat_id, tag) VALUES (?, ?)', chatId, chat.source);
    });
    return chatId;
  }
}
