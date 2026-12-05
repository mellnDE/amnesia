import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import nodePath from 'node:path';
import * as Y from 'yjs';
import { Hocuspocus, type Document, type onAuthenticatePayload } from '@hocuspocus/server';
import {
  basename,
  can,
  dirname,
  fitName,
  FS_NAME_BYTES,
  fileDocName,
  isIgnoredPath,
  isMarkdown,
  isTextFile,
  longNamePart,
  MAX_NAME_BYTES,
  MAX_TEXT_BYTES,
  mergeTextOps,
  normalizeEol,
  normalizeVaultPath,
  parseDocName,
  reservedNamePart,
  textDiffOps,
  toDiskText,
  treeDocName,
  type FileVersionDTO,
  type TreeEntry,
  type UserDTO,
} from '@vault/shared';
import { createLinkResolver, linkName, mayClash, namesTaken, resolverAfter, rewriteLinks } from '@vault/markdown';
import { now, underPath, type Database } from '../db.js';
import { badRequest, conflict, HttpError, notFound } from '../errors.js';
import type { Indexer } from './indexer.js';
import { NoteEvents } from './note-events.js';
import { TRASH_PREFIX, type ProtectionService } from './protections.js';
import { newId, type UserService } from './users.js';
import type { VaultFS } from './vault-fs.js';
import { TrashBin, validTrashName, type TrashRecord } from './trash.js';
import { CONFIG_DIRS, configKindOf, VaultConfig, type ConfigKind } from './vault-config.js';
import { BookmarkStore } from './bookmarks.js';
import { createWatcher, isWatchLimitError, type VaultWatcher, type WatchBackend } from './file-watcher.js';
import { moveCourseProgress, moveRecent, removeRecent } from './recent.js';
import { applyTextOpsBulk } from './bulk-ops.js';
import type { VaultService } from './vaults.js';

export interface SyncContext {
  userId: string;
  username: string;
  displayName: string;
  vaultId: string;
  readOnly: boolean;
  sessionId?: string;
  /** "Invisible" users never broadcast awareness (no cursor, not listed as online). */
  invisible?: boolean;
}

export interface WorkspaceOptions {
  storeDebounceMs: number;
  watchFiles: boolean;
  /** Overrides the vault's history interval (.vault/settings.json → history), e.g. for tests. */
  versionIntervalMs?: number;
  /**
   * How long an external delete may be undone before the file's registry row and CRDT state are dropped
   * (editors that save by delete + recreate). Default 500 ms.
   */
  externalDeleteGraceMs?: number;
  /** How often documents whose store failed are stored again (and unloaded when nobody has them open). Default 60 s. */
  persistRetryMs?: number;
  /** A large note is indexed at most this often while it is edited (Q-199). Default: `bigNoteInterval` of its size. */
  bigNoteIndexMs?: number;
  /** Watcher implementation (Q-196); default by platform (watcherBackend). */
  watchBackend?: WatchBackend;
  log?: (msg: string, extra?: unknown) => void;
}

export const SESSION_COOKIE = 'vault_session';

const sha1 = (s: string) => crypto.createHash('sha1').update(s).digest('hex');

const HEX_COLOR = /^#[0-9a-fA-F]{3,8}$/;

/** The file changed (or the document moved) between reading it and replacing it: read again and retry. */
class WriteRace extends Error {}

/** Message (i18n key) when a note grew larger than MAX_TEXT_BYTES in the editor (2.24, V1-03). */
const TOO_LARGE_TO_STORE = 'Die Notiz ist zu groß zum Speichern (höchstens 10 MB) – bitte kürzen';
/** A note grew past MAX_TEXT_BYTES in its realtime document: not stored, not backed up as a version (V1-03). */
class TooLargeToStore extends Error {}
/** 413 for a text that would be larger than MAX_TEXT_BYTES as a note (V1-03). */
const tooLarge = () => new HttpError(413, 'too_large', 'Die Datei ist zu groß zum Bearbeiten (höchstens 10 MB Text) – sie lässt sich nur herunterladen', { maxBytes: MAX_TEXT_BYTES });
/** How much of a text file too large to edit is indexed (its beginning; V1-03, V1-01). */
const LARGE_TEXT_INDEX_BYTES = 1_000_000;
/** A text file the server does not open as a note (larger than MAX_TEXT_BYTES, V1-03). */
export const isTooLargeText = (e: { type: string; path: string; size?: number }) => e.type === 'file' && isTextFile(e.path) && (e.size ?? 0) > MAX_TEXT_BYTES;

/**
 * Condition "version of this vault" next to `file_id = ?` (Q-193): the unary "+" keeps SQLite on the index by file.
 * With `vault_id = ?` it took the index by vault and path and read every version of the vault per file (46 ms per
 * file with 109 000 versions; restoring 5 000 files from the trash blocked the server for half a minute).
 */
const SAME_VAULT = '+vault_id = ?';

/** Notes per transaction when indexing from disk, and their characters at most (Q-198: ~50–100 ms per batch). */
const INDEX_BATCH_NOTES = 200;
const INDEX_BATCH_CHARS = 2_000_000;
/** Notes gone from disk removed from the index per transaction. */
const STALE_BATCH = 500;
/** Notes read from disk at a time when indexing. */
const INDEX_READS = 16;
/** Notes from this size on are indexed at most every `bigNoteInterval` while they are edited (Q-199). */
const BIG_NOTE_CHARS = 512 * 1024;
/** 30 s, longer the larger the note: ~1 s per 40 000 characters (4.4 MB ~2 min), at most 5 min (Q-207). */
export const bigNoteInterval = (chars: number) => Math.min(300_000, Math.max(30_000, Math.round(chars / 40)));

/** Stateless message on a file document while storing it fails (Q-65); the message is the i18n key. */
const PERSIST_ERROR = JSON.stringify({ type: 'persist-error', message: 'Speichern fehlgeschlagen – die Änderungen sind noch nicht in der Datei' });

/** Forces the user identity of an awareness state to the authenticated user and drops unsafe values. */
export function sanitizeAwareness(state: Record<string, any>, ctx: SyncContext) {
  if (!state || typeof state !== 'object') return;
  const u = state.user && typeof state.user === 'object' ? state.user : null;
  if (!u) return;
  state.user = {
    id: ctx.userId,
    name: ctx.displayName,
    color: typeof u.color === 'string' && HEX_COLOR.test(u.color) ? u.color : '#8b5cf6',
    colorLight: typeof u.colorLight === 'string' && HEX_COLOR.test(u.colorLight) ? u.colorLight : '#8b5cf633',
    file: typeof u.file === 'string' ? u.file.slice(0, 1024) : null,
    avatarVersion: Number.isInteger(u.avatarVersion) ? u.avatarVersion : 0,
  };
}

/** True if the persisted update already contains everything in `doc` (no new items were added on load). */
function stateEquals(persisted: Uint8Array, doc: Y.Doc): boolean {
  const before = Y.encodeStateVectorFromUpdate(new Uint8Array(persisted));
  const now = Y.encodeStateVector(doc);
  return Buffer.from(before).equals(Buffer.from(now));
}

export function parseCookies(header: string | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    try {
      out[k] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      out[k] = part.slice(i + 1).trim();
    }
  }
  return out;
}

/**
 * Orchestrates vault contents:
 *  - file tree cache (+ a read-only realtime "tree" document per vault)
 *  - one Yjs document per text file, persisted in SQLite and flushed to disk
 *  - a watcher that merges external edits (SMB, Obsidian desktop, git, …) into the live documents
 *  - search/backlink index and version history
 */
export class Workspace {
  readonly hocuspocus: Hocuspocus<SyncContext>;
  private trees = new Map<string, Map<string, TreeEntry>>();
  private treeLoading = new Map<string, Promise<Map<string, TreeEntry>>>();
  /** Hash of the content we last wrote per absolute path – suppresses watcher echoes. */
  private lastWritten = new Map<string, string>();
  private lastEditor = new Map<string, string>();
  private persistChains = new Map<string, Promise<void>>();
  /** Hash of the content per loaded document as it was last loaded from / written to disk. */
  private lastPersisted = new Map<string, string>();
  /** That content itself: the base for merging external changes (Q-64). Set together with lastPersisted. */
  private persistedText = new Map<string, string>();
  /** Documents whose last store failed: their editors got "persist-error" and get "persist-ok" after the next good one. */
  private failedStores = new Set<string>();
  /** Time of the last forced backup version per document (at most one per history interval, Prüfer RS-7). */
  private lastBackup = new Map<string, number>();
  /** Large notes per document: when they were last indexed after a store, and the pending later indexing (Q-199). */
  private bigIndexed = new Map<string, { at: number; timer: NodeJS.Timeout | null; running: Promise<void> | null }>();
  private retryTimer: NodeJS.Timeout | null = null;
  private swept = new Set<string>();
  /** Serializes structural operations per vault (move, delete, create, setText, upload; Q-71 a/b). */
  private vaultOps = new Map<string, Promise<unknown>>();
  /** External deletes waiting for their grace period (key: vaultId + NUL + path). */
  private pendingDeletes = new Map<string, { timer: NodeJS.Timeout; run: () => Promise<void> }>();
  /** Bumped when a vault is deleted, so a tree build that was already running does not cache its tree again. */
  private treeGen = new Map<string, number>();
  private watcher: VaultWatcher | null = null;
  /** Why the watcher was switched off (out of descriptors or inotify watches, Q-196); null while it runs. */
  watcherDisabled: string | null = null;
  private watcherReadyPromise: Promise<void> = Promise.resolve();
  private watcherReadyResolve: (() => void) | null = null;
  private readonly versionIntervalMs: number | null;
  private readonly log: (msg: string, extra?: unknown) => void;
  /** Extra access check for realtime connections (locked archive); returns an error message to refuse. */
  accessGuard: (userId: string, sessionId: string, vaultId: string) => string | null = () => null;
  /** Vault configuration in `.vault/` (settings, custom order, CSS snippets). */
  readonly config: VaultConfig;
  /** Obsidian's bookmarks (.obsidian/bookmarks.json, 2.19). */
  readonly bookmarks: BookmarkStore;
  /** Notes created, changed or deleted (2.22: triggers of scheduled tasks). */
  readonly noteEvents = new NoteEvents();

  constructor(
    private db: Database,
    private fsx: VaultFS,
    private vaults: VaultService,
    private users: UserService,
    readonly indexer: Indexer,
    private opts: WorkspaceOptions,
    readonly protections: ProtectionService,
  ) {
    this.versionIntervalMs = opts.versionIntervalMs ?? null;
    this.log = opts.log ?? (() => {});
    // A note whose order the index can no longer tell (read too long ago): read again from disk (Q-207).
    this.indexer.onStale = (vaultId, path) => void this.reindexPath(vaultId, path).catch((e) => this.log('index failed', { vaultId, path, error: String(e) }));
    this.config = new VaultConfig(fsx);
    this.config.onChange = (vaultId, kind) => void this.publishConfig(vaultId, kind).catch((e) => this.log('config push failed', String(e)));
    this.bookmarks = new BookmarkStore(fsx);
    this.bookmarks.onChange = (vaultId) => this.onBookmarksChange(vaultId);

    this.hocuspocus = new Hocuspocus<SyncContext>({
      name: 'vault-server',
      quiet: true,
      debounce: opts.storeDebounceMs,
      maxDebounce: Math.max(opts.storeDebounceMs * 5, 10_000),
      unloadImmediately: false,
      onAuthenticate: (data) => this.authenticate(data),
      onLoadDocument: async ({ document, documentName }) => {
        await this.loadDocument(documentName, document);
      },
      beforeHandleAwareness: async ({ context, states }) => {
        if (!context) return;
        if (context.invisible) {
          for (const id of [...states.keys()]) states.delete(id);
          return;
        }
        // Awareness comes from clients: never trust identity or styling fields (impersonation, CSS injection).
        for (const state of states.values()) sanitizeAwareness(state, context);
      },
      onChange: async ({ documentName, context }) => {
        if (context?.username) this.lastEditor.set(documentName, context.displayName || context.username);
      },
      onStoreDocument: async ({ documentName, document }) => {
        await this.persist(documentName, document);
      },
      // An editor that opens the note while its store fails learns it, too (not only those connected at the change).
      connected: async ({ documentName, connection }) => {
        if (this.failedStores.has(documentName)) connection.sendStateless(PERSIST_ERROR);
      },
      beforeUnloadDocument: async ({ documentName, document }) => {
        await this.beforeUnload(documentName, document);
      },
      afterUnloadDocument: async ({ documentName }) => {
        this.lastPersisted.delete(documentName);
        this.persistedText.delete(documentName);
        this.failedStores.delete(documentName);
      },
    });
  }

  /* ================================================================== */
  /* Realtime auth & loading                                            */
  /* ================================================================== */

  private async authenticate({ token, requestHeaders, documentName, connectionConfig }: onAuthenticatePayload<SyncContext>): Promise<SyncContext> {
    const parsed = parseDocName(documentName);
    if (!parsed) throw new Error('Unbekanntes Dokument');
    const cookieToken = parseCookies(requestHeaders.get('cookie'))[SESSION_COOKIE];
    // "cookie" or "cookie:<userId>": the session cookie – with the user the window expects (Q-66: signed in as someone
    // else in another tab, the cookie changed under it; its offline edits must not go out under the new user).
    const viaCookie = !token || token === 'cookie' || token.startsWith('cookie:');
    const session = this.users.resolveToken(viaCookie ? cookieToken : token);
    if (!session) throw new Error('Nicht angemeldet');
    if (token?.startsWith('cookie:') && token.slice('cookie:'.length) !== session.user.id) throw new Error('Mit einem anderen Konto angemeldet');
    const user = session.user;
    const role = this.vaults.roleOf(user.id, parsed.vaultId);
    if (!can(user, 'vault.read', { role })) throw new Error('Keine Berechtigung');
    const refused = this.accessGuard(user.id, session.sessionId, parsed.vaultId);
    if (refused) throw new Error(refused);
    let path: string | null = null;
    if (parsed.fileId) {
      path = this.pathOfFile(parsed.vaultId, parsed.fileId);
      if (!path) throw new Error('Datei nicht gefunden');
      // Password protection: read lock rejects the document, edit lock makes it read-only.
      if (this.protections.isLocked(parsed.vaultId, session.sessionId, path, 'read')) throw new Error('Gesperrt');
      // A text file too large to edit has no realtime document (V1-03): reading it whole into a Y.Doc (and its state
      // into SQLite) took the server down.
      const st = await this.fsx.stat(parsed.vaultId, path);
      if (st && isTooLargeText(st)) throw new Error('Datei zu groß zum Bearbeiten');
    }

    // The tree document is maintained by the server only.
    const readOnly =
      parsed.fileId === null || !can(user, 'vault.write', { role }) || (path !== null && this.protections.isLocked(parsed.vaultId, session.sessionId, path, 'write'));
    connectionConfig.readOnly = readOnly;
    return {
      userId: user.id,
      username: user.username,
      displayName: user.displayName,
      vaultId: parsed.vaultId,
      readOnly,
      sessionId: session.sessionId,
      invisible: user.presence === 'invisible',
    };
  }

  private async loadDocument(name: string, doc: Document) {
    const parsed = parseDocName(name);
    if (!parsed) return;
    if (parsed.fileId === null) {
      const tree = await this.tree(parsed.vaultId);
      const map = doc.getMap<TreeEntry>('entries');
      const order = doc.getMap<string[]>('order');
      const config = doc.getMap<unknown>('config');
      const tableMap = doc.getMap<Record<string, (number | null)[]>>('tables');
      const [fileOrder, settings, snippets, tables] = await Promise.all([
        this.config.order(parsed.vaultId),
        this.config.settings(parsed.vaultId),
        this.config.activeCss(parsed.vaultId),
        this.config.tables(parsed.vaultId),
      ]);
      doc.transact(() => {
        for (const [p, e] of tree) map.set(p, e);
        for (const [folder, names] of Object.entries(fileOrder)) order.set(folder, names);
        for (const [note, entry] of Object.entries(tables)) tableMap.set(note, entry);
        config.set('settings', settings);
        config.set('snippets', snippets);
      });
      return;
    }

    const row = this.db.get<{ state: Uint8Array }>('SELECT state FROM ydocs WHERE name = ?', name);
    if (row) Y.applyUpdate(doc, new Uint8Array(row.state));
    const path = this.pathOfFile(parsed.vaultId, parsed.fileId);
    if (!path) return;
    // Never a text file too large to edit (V1-03; direct connections do not pass `authenticate`).
    const st = await this.fsx.stat(parsed.vaultId, path);
    if (st && isTooLargeText(st)) throw tooLarge();
    // The file on disk wins over persisted CRDT state (it may have been edited while the server was offline).
    const disk = await this.fsx.readText(parsed.vaultId, path);
    const text = doc.getText('content');
    // The Y.Text holds "\n" only, the file keeps its line endings (Q-156). A state stored before 2.18.2 with "\r" in
    // it loses them here as ordinary CRDT deletions (offline copies of clients merge them without duplicates).
    const want = normalizeEol(disk ?? text.toString());
    if (want !== text.toString()) {
      doc.transact(() => applyTextOpsBulk(doc, text, textDiffOps(text.toString(), want)));
    }
    // Persist immediately whenever the CRDT state was created or changed here. Otherwise the next load
    // would create *different* Yjs items for the same text, and clients holding the earlier state in
    // their offline cache would merge both copies (duplicated content).
    if (!row || !stateEquals(row.state, doc)) {
      this.db.run(
        'INSERT INTO ydocs (name, state, updated_at) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at',
        name,
        Y.encodeStateAsUpdate(doc),
        now(),
      );
    }
    this.markPersisted(name, disk ?? text.toString());
  }

  /**
   * Records `content` (as on disk, with its line endings) as what is on disk for the document now (load, own write,
   * merged external change). `lastPersisted` is the hash of its realtime form ("\n" only, Q-156).
   */
  private markPersisted(name: string, content: string) {
    this.lastPersisted.set(name, sha1(normalizeEol(content)));
    this.persistedText.set(name, content);
  }

  /** The file content for the realtime text `live`: with the line endings of the file (Q-156). */
  private diskForm(name: string, live: string, disk?: string | null): string {
    const base = disk ?? this.persistedText.get(name);
    return base === undefined ? live : toDiskText(base, live);
  }

  private persist(name: string, doc: Document | Y.Doc): Promise<void> {
    const prev = this.persistChains.get(name) ?? Promise.resolve();
    const next = prev
      .then(() => this.persistNow(name, doc))
      .then(
        () => this.storeResult(name, null),
        async (e) => {
          this.log('persist failed', { name, error: String(e) });
          const first = !this.failedStores.has(name);
          this.storeResult(name, e);
          // Too large: no version of it either – that is the very load on the database V1-03 is about.
          if (!(e instanceof TooLargeToStore)) await this.backupFailed(name, doc, first).catch((err) => this.log('backup failed', { name, error: String(err) }));
        },
      );
    this.persistChains.set(name, next);
    void next.finally(() => {
      if (this.persistChains.get(name) === next) this.persistChains.delete(name);
    });
    return next;
  }

  /**
   * Tells the editors of a document that storing it failed (disk full, no permission, name too long …) – otherwise
   * they show "connected" while nothing reaches the file, and the edits are gone after the next load (Q-65).
   * Stateless messages on the file document: {"type":"persist-error","message":<German text, the i18n key>}, and
   * {"type":"persist-ok"} after the next good store.
   */
  private storeResult(name: string, error: unknown) {
    const failed = error !== null;
    if (!failed && !this.failedStores.has(name)) return;
    if (failed) this.failedStores.add(name);
    else this.failedStores.delete(name);
    if (failed && !this.retryTimer) {
      this.retryTimer = setInterval(() => void this.retryFailedStores().catch((e) => this.log('store retry failed', String(e))), this.opts.persistRetryMs ?? 60_000);
      this.retryTimer.unref?.();
    }
    const doc = this.hocuspocus.documents.get(name);
    if (!doc) return;
    const message = error instanceof TooLargeToStore ? JSON.stringify({ type: 'persist-error', message: TOO_LARGE_TO_STORE }) : PERSIST_ERROR;
    doc.broadcastStateless(failed ? message : JSON.stringify({ type: 'persist-ok' }));
  }

  /**
   * The state of a document whose store failed, as a version in its history (Q-65): the CRDT state is in `ydocs`, but
   * the next load takes the file on disk – after a restart the edits would be gone. Forced on the first failure (and
   * at shutdown), otherwise by the history interval.
   */
  private async backupFailed(name: string, doc: Document | Y.Doc, force: boolean, shutdown = false) {
    const parsed = parseDocName(name);
    if (!parsed?.fileId) return;
    const path = this.pathOfFile(parsed.vaultId, parsed.fileId);
    if (!path) return;
    // Forced at most once per history interval and file (a failing disk would add a version per store otherwise);
    // at shutdown always, since the next start loads the file on disk.
    const interval = this.versionIntervalMs ?? (await this.config.settings(parsed.vaultId)).history.intervalMinutes * 60_000;
    const last = this.lastBackup.get(name);
    if (force && !shutdown && last !== undefined && Date.now() - last < interval) force = false;
    if (force) this.lastBackup.set(name, Date.now());
    const content = this.diskForm(name, doc.getText('content').toString());
    await this.snapshot(parsed.vaultId, parsed.fileId, path, content, 'Sicherung: Speichern fehlgeschlagen', force);
    if (force) this.log('store failed – content kept as a version in the history', { vaultId: parsed.vaultId, path });
  }

  /** Timer: stores documents whose store failed again, and unloads them once that worked and nobody has them open. */
  private async retryFailedStores() {
    for (const name of [...this.failedStores]) {
      const doc = this.hocuspocus.documents.get(name);
      if (!doc) {
        this.failedStores.delete(name);
        continue;
      }
      await this.persist(name, doc);
      if (!this.failedStores.has(name) && doc.getConnectionsCount() === 0) await this.hocuspocus.unloadDocument(doc).catch(() => {});
    }
    if (!this.failedStores.size && this.retryTimer) {
      clearInterval(this.retryTimer);
      this.retryTimer = null;
    }
  }

  /**
   * Hocuspocus unloads a document once its last editor left. While its store fails, unloading would lose the edits
   * (the next load takes the file on disk): store once more, and keep it in memory if that fails too (Q-65).
   */
  private async beforeUnload(name: string, doc: Document) {
    if (!this.failedStores.has(name)) return;
    // Deleted (or its vault): nothing to write any more – the backup version is there.
    const parsed = parseDocName(name);
    if (!parsed?.fileId || !this.pathOfFile(parsed.vaultId, parsed.fileId)) {
      this.failedStores.delete(name);
      return;
    }
    await this.persist(name, doc);
    if (this.failedStores.has(name)) {
      this.log('store still failing – document kept in memory', { name });
      throw new Error('Speichern fehlgeschlagen – Dokument bleibt geladen');
    }
  }

  private async persistNow(name: string, doc: Document | Y.Doc) {
    const parsed = parseDocName(name);
    if (!parsed || parsed.fileId === null) return;
    for (let attempt = 0; ; attempt++) {
      // Deleted files (or vaults) have no registry row anymore – never resurrect their state.
      const path = this.pathOfFile(parsed.vaultId, parsed.fileId);
      if (!path) return;
      const text = doc.getText('content');
      // "\r" from a client (none comes from CodeMirror): out of the realtime text, it would shift editor positions (Q-156).
      const raw = text.toString();
      // Grown past the limit for notes (V1-03): neither the state nor the file – the editors get a notice (storeResult).
      // Characters first (cheap): only near the limit are the bytes counted.
      if (raw.length > MAX_TEXT_BYTES / 4 && Buffer.byteLength(raw) > MAX_TEXT_BYTES) throw new TooLargeToStore('note too large');
      // The file grew too large to edit outside the server (V1-03): never merged into the document or overwritten by
      // it – the watcher closes the document.
      // From the tree (no extra await here: it would open a window for an external delete to race this store).
      if (this.trees.get(parsed.vaultId)?.get(path)?.tooLarge) return;

      if (raw.includes('\r')) doc.transact(() => applyTextOpsBulk(doc, text, textDiffOps(raw, normalizeEol(raw))), { source: 'local', context: { username: 'system', displayName: 'System' } });
      const state = Y.encodeStateAsUpdate(doc);
      this.db.run('INSERT INTO ydocs (name, state, updated_at) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at', name, state, now());

      const disk = await this.fsx.readText(parsed.vaultId, path);
      // Unchanged apart from the line endings the realtime text never has (Q-156): the file stays as it is.
      if (disk !== null && normalizeEol(disk) === text.toString()) {
        this.markPersisted(name, disk);
        return;
      }
      // The file vanished on disk (deleted or renamed outside the server) and nothing changed here since it was last
      // loaded or written: writing would bring it back. The watcher drops the registry row after its grace period.
      if (disk === null && this.lastPersisted.get(name) === sha1(text.toString())) return;
      // Changed on disk since our last load/write, and the watcher has not merged it yet (its event is still on the
      // way, it came while the document was loading, or there is no watcher): merge it first – writing now would
      // overwrite it, and the later event would take the file for our own write (Prüfer RS-1).
      const base = this.persistedText.get(name);
      if (disk !== null && base !== undefined && disk !== base) await this.mergeExternal(name, doc, parsed.vaultId, parsed.fileId, path, disk);
      // With the file's line endings: unchanged parts as they are on disk, new line breaks like the file's (Q-156).
      const content = this.diskForm(name, text.toString(), disk);
      if (content === disk) return;
      const hash = sha1(content);
      const [, abs] = this.fsx.resolve(parsed.vaultId, path);
      this.lastWritten.set(abs, hash);
      try {
        // Right before the rename: still the file we read (no external change, not moved meanwhile, RS-1/RS-5).
        await this.fsx.writeText(parsed.vaultId, path, content, async () => {
          if (this.pathOfFile(parsed.vaultId, parsed.fileId!) !== path || (await this.fsx.readText(parsed.vaultId, path)) !== disk) throw new WriteRace();
        });
      } catch (e) {
        if (e instanceof WriteRace && attempt < 5) {
          this.lastWritten.delete(abs);
          continue;
        }
        throw e;
      }
      this.markPersisted(name, content);
      const st = await this.fsx.stat(parsed.vaultId, path);
      if (st) await this.treeChanged(parsed.vaultId, path, { ...st, id: parsed.fileId });
      // Stamped only with the file of this very text (another write may have come in between, Q-198).
      await this.indexStored(parsed.vaultId, parsed.fileId, path, content, st && st.size === Buffer.byteLength(content) ? st : undefined);
      this.vaults.touch(parsed.vaultId);
      await this.snapshot(parsed.vaultId, parsed.fileId, path, content, this.lastEditor.get(name) ?? null, false);
      return;
    }
  }

  /**
   * Indexes a note after storing it (or after an external change). A large one at most every `bigNoteInterval` (Q-199:
   * a 5 MB note blocked the server for about a second on every store while typing; Q-207: also per external change),
   * in steps with the event loop free in between; later stores within that time leave it to one indexing of the file
   * as it is on disk then. A move indexes what is pending first (links into renamed notes, `indexPendingBig`).
   */
  private async indexStored(vaultId: string, fileId: string, path: string, content: string, file: TreeEntry | undefined, mark = this.indexer.mark()) {
    const key = fileDocName(vaultId, fileId);
    let big = this.bigIndexed.get(key);
    if (content.length < BIG_NOTE_CHARS) {
      if (big?.timer) clearTimeout(big.timer);
      if (!big?.running) this.bigIndexed.delete(key);
      this.indexer.index(vaultId, path, content, file, mark);
      return;
    }
    const wait = big ? big.at + (this.opts.bigNoteIndexMs ?? bigNoteInterval(content.length)) - Date.now() : 0;
    if (!big) this.bigIndexed.set(key, (big = { at: Date.now(), timer: null, running: null }));
    if (wait <= 0) {
      if (big.timer) clearTimeout(big.timer);
      big.timer = null;
      big.at = Date.now();
      await this.runBigIndex(vaultId, big, () => this.indexer.indexInSteps(vaultId, path, content, file, mark));
      return;
    }
    if (big.timer) return;
    const entry = big;
    entry.timer = setTimeout(() => {
      entry.timer = null;
      entry.at = Date.now();
      void this.runBigIndex(vaultId, entry, () => this.indexFile(vaultId, fileId));
    }, wait);
    entry.timer.unref?.();
  }

  /** One indexing of a large note after the other (Q-207); `running` is the last one queued. */
  private async runBigIndex(vaultId: string, entry: { running: Promise<void> | null }, run: () => Promise<void>) {
    const p = (entry.running ?? Promise.resolve()).then(run).catch((e) => this.log('index failed', { vaultId, error: String(e) }));
    entry.running = p;
    await p;
    if (entry.running === p) entry.running = null;
  }

  /** Large notes of the vault whose indexing is pending or running: done now (before a move reads the links, Q-207). */
  private async indexPendingBig(vaultId: string) {
    for (const [key, entry] of this.bigIndexed) {
      if (!key.startsWith(vaultId + '/')) continue;
      if (entry.timer) {
        clearTimeout(entry.timer);
        entry.timer = null;
        entry.at = Date.now();
        await this.runBigIndex(vaultId, entry, () => this.indexFile(vaultId, key.slice(vaultId.length + 1)));
      }
      while (entry.running) await entry.running;
    }
  }

  /** Large note deleted, moved or its vault gone: no pending indexing, nothing remembered (a running one ends by its mark). */
  private forgetBigIndex(key: string) {
    const entry = this.bigIndexed.get(key);
    if (entry?.timer) clearTimeout(entry.timer);
    if (entry && !entry.running) this.bigIndexed.delete(key);
    else if (entry) {
      entry.timer = null;
      const running = entry.running;
      void running?.then(() => {
        if (this.bigIndexed.get(key) === entry && !entry.timer && entry.running === null) this.bigIndexed.delete(key);
      });
    }
  }

  /** A note as it is on disk now, into the index (`Indexer.onStale`). */
  private async reindexPath(vaultId: string, path: string) {
    if (!this.vaults.exists(vaultId) || !isMarkdown(path)) return;
    const mark = this.indexer.mark();
    const st = await this.fsx.stat(vaultId, path).catch(() => null);
    if (st && isTooLargeText(st)) return this.indexLarge(vaultId, path, st, mark);
    const content = st?.type === 'file' ? await this.fsx.readText(vaultId, path).catch(() => null) : null;
    if (content === null) return;
    await this.indexNote(vaultId, path, content, st ?? undefined, mark);
  }

  /** `index`, a large note in steps (Q-207). */
  private async indexNote(vaultId: string, path: string, content: string, file: TreeEntry | undefined, mark: number) {
    if (content.length >= BIG_NOTE_CHARS) await this.indexer.indexInSteps(vaultId, path, content, file, mark);
    else this.indexer.index(vaultId, path, content, file, mark);
  }

  /** Indexes a note as it is on disk now (unless it is gone or moved meanwhile). */
  private async indexFile(vaultId: string, fileId: string) {
    const path = this.pathOfFile(vaultId, fileId);
    if (!path || !isMarkdown(path)) return;
    const mark = this.indexer.mark();
    const st = await this.fsx.stat(vaultId, path);
    const content = st ? await (isTooLargeText(st) ? this.fsx.readTextHead(vaultId, path, LARGE_TEXT_INDEX_BYTES) : this.fsx.readText(vaultId, path)) : null;
    if (content === null || this.pathOfFile(vaultId, fileId) !== path) return;
    await this.indexer.indexInSteps(vaultId, path, content, st ?? undefined, mark);
  }

  /**
   * Brings an external change (`disk`) into a loaded document: three-way against what was last loaded/written (Q-64),
   * with the state before (if not saved yet) and the external version in the history.
   */
  private async mergeExternal(name: string, doc: Document | Y.Doc, vaultId: string, id: string, path: string, disk: string) {
    const text = doc.getText('content');
    const baseDisk = this.persistedText.get(name);
    // Base, live text and disk compared in the realtime form ("\n" only, Q-156): a CRLF file is no external change.
    const base = baseDisk === undefined ? undefined : normalizeEol(baseDisk);
    const external = normalizeEol(disk);
    // History first: the state before (if not saved yet). Realtime edits may arrive during this await, so the
    // ops are computed afterwards from the text as it is then (K2).
    const before = text.toString();
    if (external !== before && external !== (base ?? before)) await this.snapshot(vaultId, id, path, this.diskForm(name, before), this.lastEditor.get(name) ?? null, false);
    // From here synchronous (no await): ops, transact and the new base belong to the same text.
    const live = text.toString();
    // Three-way (Q-64): only what changed on disk since our last load/write goes into the live document; edits
    // that are not stored yet (debounce, offline edits arriving by reconnect) are no external deletions.
    const ops = mergeTextOps(base ?? live, live, external);
    if (ops.length) {
      this.log('merging external change', { vaultId, path });
      doc.transact(() => applyTextOpsBulk(doc, text, ops), { source: 'local', context: { username: 'extern', displayName: 'Externe Änderung' } });
    }
    // This is what is on disk now (the base of the next merge). If the document matches it and the file vanishes
    // before the next store, nothing needs writing back; if it holds more (unstored edits), the next store writes it.
    this.markPersisted(name, disk);
    if (isMarkdown(path)) await this.snapshot(vaultId, id, path, disk, 'Externe Änderung', true);
  }

  /** Persists loaded documents (optionally filtered) immediately – used before moves/exports/shutdown. */
  async flush(filter?: (vaultId: string, path: string | null) => boolean) {
    const jobs: Promise<void>[] = [];
    for (const [name, doc] of this.hocuspocus.documents) {
      const parsed = parseDocName(name);
      if (!parsed || parsed.fileId === null || doc.isLoading) continue;
      if (filter && !filter(parsed.vaultId, this.pathOfFile(parsed.vaultId, parsed.fileId))) continue;
      jobs.push(this.persist(name, doc));
    }
    await Promise.all(jobs);
  }

  /* ================================================================== */
  /* File tree                                                          */
  /* ================================================================== */

  async tree(vaultId: string): Promise<Map<string, TreeEntry>> {
    const cached = this.trees.get(vaultId);
    if (cached) return cached;
    let loading = this.treeLoading.get(vaultId);
    if (!loading) {
      loading = this.buildTree(vaultId);
      this.treeLoading.set(vaultId, loading);
    }
    try {
      return await loading;
    } finally {
      this.treeLoading.delete(vaultId);
    }
  }

  /**
   * The tree, and the index complete as well (Q-201). `tree()` hands out the tree while its first build still
   * indexes the notes (in batches): reading requests answer from what is there, but a move must see the links of
   * every note, or links in notes not indexed yet keep the old name.
   */
  private async treeIndexed(vaultId: string): Promise<void> {
    await this.tree(vaultId);
    await this.treeLoading.get(vaultId)?.catch(() => {});
  }

  private async buildTree(vaultId: string): Promise<Map<string, TreeEntry>> {
    const gen = this.treeGen.get(vaultId) ?? 0;
    // The vault may be deleted while the folder is read: then nothing must be cached or indexed for it again.
    const alive = () => (this.treeGen.get(vaultId) ?? 0) === gen && this.vaults.exists(vaultId);
    const entries = await this.fsx.list(vaultId, '', (path) => this.log('name not allowed in the app – left out of the tree', { vaultId, path }));
    const map = new Map<string, TreeEntry>();
    if (!alive()) return map;
    // Tmp files of atomic writes a crash left behind (older than an hour), once per vault and process.
    if (!this.swept.has(vaultId)) {
      this.swept.add(vaultId);
      void this.fsx.sweepTmp(vaultId).then(
        (n) => n && this.log('removed leftover tmp files', { vaultId, count: n }),
        (e) => this.log('tmp sweep failed', { vaultId, error: String(e) }),
      );
    }
    // Every path with index rows (S-131: not only those with properties), to sweep those gone below.
    const indexed = new Set(this.indexer.rowPaths(vaultId));
    const markers = this.protections.markers(vaultId);
    this.db.transaction(() => {
      for (const e of entries) {
        if (e.type === 'file' && isTextFile(e.path)) e.id = this.fileId(vaultId, e.path);
        if (isTooLargeText(e)) e.tooLarge = true;
        const m = markers.get(e.path);
        if (m) e.protection = m;
        map.set(e.path, e);
      }
    });
    this.trees.set(vaultId, map);
    this.indexer.invalidate(vaultId);
    // (Re)index notes; also picks up edits made while the server was not running. Notes whose file did not change
    // since they were indexed are left as they are (Q-198: every note again took 16 s for 13 000 notes).
    const stamps = this.indexer.stamps(vaultId);
    const withProps = new Set(this.indexer.indexedPaths(vaultId));
    for (const p of stamps.keys()) if (!withProps.has(p)) stamps.delete(p); // a stamp without its index rows: index again
    if (!(await this.indexFromDisk(vaultId, entries, alive, stamps))) return map;
    for (const e of entries) if (e.type === 'file' && isMarkdown(e.path)) indexed.delete(e.path);
    // Notes gone while the server was off: in batches as well (a deleted folder may hold thousands).
    const stale = [...indexed];
    for (let i = 0; i < stale.length; i += STALE_BATCH) {
      if (i) await new Promise((r) => setImmediate(r));
      this.db.transaction(() => {
        for (const p of stale.slice(i, i + STALE_BATCH)) this.indexer.remove(vaultId, p);
      });
    }
    return map;
  }

  /**
   * Indexes the notes among `entries` from disk (Q-198): in batches, one transaction each, with the event loop free
   * in between – not one transaction per note, not one long blockade. With `stamps`, notes whose file is unchanged
   * since they were indexed are skipped. A note indexed or removed by someone else with what was read after it was
   * read here (an edit stored meanwhile) keeps that (the marks, Q-207). Large notes in steps of their own. False when
   * `alive` turned false.
   */
  private async indexFromDisk(vaultId: string, entries: TreeEntry[], alive: () => boolean, stamps?: Map<string, string>): Promise<boolean> {
    let batch: { path: string; content: string; file: TreeEntry & { readAt: number }; mark: number }[] = [];
    let chars = 0;
    const flush = async () => {
      const items = batch;
      batch = [];
      chars = 0;
      const small = items.filter((b) => b.content.length < BIG_NOTE_CHARS);
      // The marks were taken before reading: a retry after a rolled-back batch still counts (same mark, M-1 of Q-205).
      const one = (b: (typeof items)[number]) => this.indexer.index(vaultId, b.path, b.content, b.file, b.mark);
      try {
        this.db.transaction(() => small.forEach(one));
      } catch {
        // One note the index cannot take must not stop the others (nor the tree, Q-205): one by one then.
        for (const b of small) {
          try {
            one(b);
          } catch (e) {
            this.log('index failed', { vaultId, path: b.path, error: String(e) });
          }
        }
      }
      for (const b of items) {
        if (b.content.length < BIG_NOTE_CHARS) continue;
        await this.indexer.indexInSteps(vaultId, b.path, b.content, b.file, b.mark).catch((e) => this.log('index failed', { vaultId, path: b.path, error: String(e) }));
      }
      await new Promise((r) => setImmediate(r));
    };
    const todo = entries.filter((e) => e.type === 'file' && isMarkdown(e.path) && !(stamps && this.indexer.unchanged(stamps.get(e.path), e)));
    // Several reads at a time: one after the other, the build mostly waited for the disk.
    for (let i = 0; i < todo.length; i += INDEX_READS) {
      const mark = this.indexer.mark();
      const readAt = Date.now();
      const read = await Promise.all(
        todo.slice(i, i + INDEX_READS).map(async (e) => ({
          e,
          // A file that cannot be read is left out, the others are indexed (Q-205).
          // A text file too large to edit: its beginning only (V1-03).
          content: await (isTooLargeText(e) ? this.fsx.readTextHead(vaultId, e.path, LARGE_TEXT_INDEX_BYTES) : this.fsx.readText(vaultId, e.path)).catch((err) => (this.log('read failed', { vaultId, path: e.path, error: String(err) }), null)),
        })),
      );
      if (!alive()) return false;
      for (const { e, content } of read) {
        if (content === null) continue;
        batch.push({ path: e.path, content, file: { ...e, readAt }, mark });
        chars += content.length;
      }
      if (batch.length >= INDEX_BATCH_NOTES || chars >= INDEX_BATCH_CHARS) {
        await flush();
        if (!alive()) return false;
      }
    }
    if (batch.length) await flush();
    return true;
  }

  async listTree(vaultId: string): Promise<TreeEntry[]> {
    return [...(await this.tree(vaultId)).values()].sort((a, b) => a.path.localeCompare(b.path));
  }

  allPaths(vaultId: string): string[] {
    const t = this.trees.get(vaultId);
    if (t) return [...t.values()].filter((e) => e.type === 'file').map((e) => e.path);
    return this.indexer.indexedPaths(vaultId);
  }

  /**
   * Applies a tree change to the cache and the live tree document. `entry === null` removes path (and children).
   * With `batch`, the live-document changes are collected instead of applied, so several changes (e.g. the
   * remove + add of a move) reach clients as one update – otherwise clients briefly see the file as deleted.
   */
  private async treeChanged(vaultId: string, path: string, entry: TreeEntry | null, batch?: ((m: Y.Map<TreeEntry>) => void)[], existed?: boolean) {
    const live = (fn: (m: Y.Map<TreeEntry>) => void) => (batch ? batch.push(fn) : this.liveTree(vaultId, fn));
    // R3-E02a (2.25): a tree not loaded yet is built from the disk as it is after the write – the file is in it already,
    // so comparing with it would report nothing. Then the writer's `existed` decides (unknown: "changed").
    const cold = !this.trees.has(vaultId);
    const tree = await this.tree(vaultId);
    const removed: string[] = [];
    const removedFiles: string[] = [];
    // The link resolver knows the file paths only: a store of an existing file (every save) keeps it (2.19, Prüfer
    // U-R M-2: a new resolver rebuilt every cache of resolved links – and the backlinks resolved anew – after each save).
    let pathsChanged = false;
    // Note events (2.22): new or changed (size, mtime) Markdown files, and every file removed with the entry.
    const prev = tree.get(path);
    if (entry) {
      pathsChanged = prev?.type !== entry.type;
      if (entry.type === 'file' && isTextFile(entry.path) && !entry.id) entry.id = this.fileId(vaultId, entry.path);
      if (isTooLargeText(entry)) entry.tooLarge = true;
      else delete entry.tooLarge;
      const marker = this.protections.markers(vaultId).get(path);
      if (marker) entry.protection = marker;
      else delete entry.protection;
      tree.set(path, entry);
      // Make sure parent folders exist in the tree (mkdir -p semantics).
      for (let d = dirname(path); d; d = dirname(d)) {
        if (tree.has(d)) break;
        tree.set(d, { path: d, type: 'folder' });
        live((m) => m.set(d, { path: d, type: 'folder' }));
      }
    } else {
      for (const p of tree.keys()) if (p === path || p.startsWith(path + '/')) removed.push(p);
      for (const p of removed) if (tree.get(p)?.type === 'file') removedFiles.push(p);
      for (const p of removed) tree.delete(p);
      pathsChanged = removed.length > 0;
    }
    if (pathsChanged) this.indexer.invalidate(vaultId);
    if (entry?.type === 'file' && cold) this.noteEvents.emit({ vaultId, path, kind: existed === false ? 'created' : 'changed', fileId: entry.id ?? null });
    else if (entry?.type === 'file') {
      if (!prev || prev.type !== 'file') this.noteEvents.emit({ vaultId, path, kind: 'created', fileId: entry.id ?? null });
      else if (prev.size !== entry.size || prev.mtime !== entry.mtime) this.noteEvents.emit({ vaultId, path, kind: 'changed', fileId: entry.id ?? null });
    } else if (!entry) for (const p of removedFiles) this.noteEvents.emit({ vaultId, path: p, kind: 'deleted' });
    live((m) => {
      if (entry) {
        const prev = m.get(path);
        if (!prev || prev.size !== entry.size || prev.mtime !== entry.mtime || prev.id !== entry.id || prev.type !== entry.type || prev.protection?.id !== entry.protection?.id || prev.protection?.lockRead !== entry.protection?.lockRead)
          m.set(path, { ...entry });
      } else for (const p of removed) m.delete(p);
    });
  }

  private liveTree(vaultId: string, fn: (map: Y.Map<TreeEntry>) => void) {
    const doc = this.hocuspocus.documents.get(treeDocName(vaultId));
    if (!doc || doc.isLoading) return;
    doc.transact(() => fn(doc.getMap<TreeEntry>('entries')), { source: 'local', skipStoreHooks: true });
  }

  /* ================================================================== */
  /* Vault configuration (.vault/) and custom file order               */
  /* ================================================================== */

  /** folder ("" = root) → entry names in display order (.vault/order.json). */
  fileOrder(vaultId: string): Promise<Record<string, string[]>> {
    return this.config.order(vaultId);
  }

  async setFileOrder(vaultId: string, folder: string, names: string[]) {
    await this.config.setOrders(vaultId, new Map([[folder, names]]));
  }

  /** Column widths of Markdown tables (2.32, .vault/tables.json): note path → table key → widths. */
  tableWidths(vaultId: string) {
    return this.config.tables(vaultId);
  }

  /** Sets (or with null clears) the column widths of one table of a note. */
  async setTableWidths(vaultId: string, path: string, key: string, widths: (number | null)[] | null) {
    await this.config.setTables(vaultId, new Map([[path, { [key]: widths }]]));
  }

  /** Widths follow their note on rename and move (the note and every note below a moved folder). */
  private async moveTables(vaultId: string, from: string, to: string) {
    const tables = await this.config.tables(vaultId);
    const move = new Map<string, string>();
    for (const note of Object.keys(tables)) {
      if (note === from) move.set(note, to);
      else if (note.startsWith(from + '/')) move.set(note, to + note.slice(from.length));
    }
    if (move.size) await this.config.setTables(vaultId, new Map(), move);
  }

  /** Widths of deleted notes (or of all notes below a deleted folder) go too. */
  private async removeTables(vaultId: string, path: string) {
    const tables = await this.config.tables(vaultId);
    const gone = new Map<string, null>();
    for (const note of Object.keys(tables)) if (note === path || note.startsWith(path + '/')) gone.set(note, null);
    if (gone.size) await this.config.setTables(vaultId, gone);
  }

  /** Pushes changed configuration to all open clients of the vault (tree document). */
  private async publishConfig(vaultId: string, kind: ConfigKind) {
    const doc = this.hocuspocus.documents.get(treeDocName(vaultId));
    if (!doc || doc.isLoading) return;
    if (kind === 'tables') {
      const tables = await this.config.tables(vaultId);
      doc.transact(
        () => {
          const map = doc.getMap<Record<string, (number | null)[]>>('tables');
          for (const k of [...map.keys()]) if (!(k in tables)) map.delete(k);
          for (const [k, v] of Object.entries(tables)) if (JSON.stringify(map.get(k)) !== JSON.stringify(v)) map.set(k, v);
        },
        { source: 'local', skipStoreHooks: true },
      );
      return;
    }
    if (kind === 'order') {
      const order = await this.config.order(vaultId);
      doc.transact(
        () => {
          const map = doc.getMap<string[]>('order');
          for (const k of [...map.keys()]) if (!(k in order)) map.delete(k);
          for (const [k, v] of Object.entries(order)) if (JSON.stringify(map.get(k)) !== JSON.stringify(v)) map.set(k, v);
        },
        { source: 'local', skipStoreHooks: true },
      );
      return;
    }
    // Settings decide which snippets are active, so both are refreshed together.
    const [settings, snippets] = await Promise.all([this.config.settings(vaultId), this.config.activeCss(vaultId)]);
    const map = doc.getMap<unknown>('config');
    doc.transact(
      () => {
        if (JSON.stringify(map.get('settings')) !== JSON.stringify(settings)) map.set('settings', settings);
        if (JSON.stringify(map.get('snippets')) !== JSON.stringify(snippets)) map.set('snippets', snippets);
      },
      { source: 'local', skipStoreHooks: true },
    );
  }

  /** Keeps the custom order across renames and moves: same slot on rename, end of the list on move. */
  private async moveOrder(vaultId: string, from: string, to: string) {
    const order = await this.fileOrder(vaultId);
    const fromDir = dirname(from);
    const toDir = dirname(to);
    const fromName = from.slice(fromDir ? fromDir.length + 1 : 0);
    const toName = to.slice(toDir ? toDir.length + 1 : 0);
    const changes = new Map<string, string[]>();
    const src = order[fromDir];
    if (src?.includes(fromName)) {
      if (fromDir === toDir) changes.set(fromDir, src.map((n) => (n === fromName ? toName : n)));
      else {
        changes.set(fromDir, src.filter((n) => n !== fromName));
        if (order[toDir]) changes.set(toDir, [...order[toDir].filter((n) => n !== toName), toName]);
      }
    } else if (fromDir !== toDir && order[toDir] && !order[toDir].includes(toName)) changes.set(toDir, [...order[toDir], toName]);
    // Orders of the moved folder itself and its subfolders.
    for (const [folder, names] of Object.entries(order)) {
      if (folder === from || folder.startsWith(from + '/')) {
        changes.set(folder, []);
        changes.set(to + folder.slice(from.length), names);
      }
    }
    if (changes.size) await this.config.setOrders(vaultId, changes);
  }

  private async removeOrder(vaultId: string, path: string) {
    const order = await this.fileOrder(vaultId);
    const dir = dirname(path);
    const name = path.slice(dir ? dir.length + 1 : 0);
    const changes = new Map<string, string[]>();
    if (order[dir]?.includes(name)) changes.set(dir, order[dir].filter((n) => n !== name));
    for (const folder of Object.keys(order)) if (folder === path || folder.startsWith(path + '/')) changes.set(folder, []);
    if (changes.size) await this.config.setOrders(vaultId, changes);
  }

  /* ================================================================== */
  /* File registry                                                      */
  /* ================================================================== */

  fileId(vaultId: string, path: string): string {
    const row = this.db.get<{ id: string }>('SELECT id FROM files WHERE vault_id = ? AND path = ?', vaultId, path);
    if (row) return row.id;
    const id = newId();
    this.db.run('INSERT INTO files (id, vault_id, path) VALUES (?, ?, ?)', id, vaultId, path);
    return id;
  }

  pathOfFile(vaultId: string, fileId: string): string | null {
    return this.db.get<{ path: string }>('SELECT path FROM files WHERE id = ? AND vault_id = ?', fileId, vaultId)?.path ?? null;
  }

  private filesUnder(vaultId: string, path: string): { id: string; path: string }[] {
    const [cond, params] = underPath('path', path);
    return this.db.all(`SELECT id, path FROM files WHERE vault_id = ? AND ${cond}`, vaultId, ...params) as any;
  }

  /* ================================================================== */
  /* Operations used by the REST API                                    */
  /* ================================================================== */

  /**
   * One structural operation per vault at a time (Q-71 a/b): two renames of the same file, rename + delete, or a
   * PUT /content during a rename otherwise interleave between their checks and the file system calls (500, or the
   * content ends up in a new file at the old path). Operations inside must call the *Locked variants.
   */
  private serial<T>(vaultId: string, fn: () => Promise<T>): Promise<T> {
    const run = (this.vaultOps.get(vaultId) ?? Promise.resolve()).then(fn, fn);
    const tail = run.then(
      () => {},
      () => {},
    );
    this.vaultOps.set(vaultId, tail);
    void tail.then(() => {
      if (this.vaultOps.get(vaultId) === tail) this.vaultOps.delete(vaultId);
    });
    return run;
  }

  /**
   * New names must fit in MAX_NAME_BYTES UTF-8 bytes per part (Q-65). Parts that exist already (a long folder name
   * from Obsidian) and names in `keep` (the unchanged name of a moved entry, the parts of a restored path) pass.
   */
  private async assertNameFits(vaultId: string, path: string, keep: string[] = []) {
    const parts = path.split('/');
    const kept = new Set(keep.map((k) => k.normalize('NFC')));
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!;
      const long = !!longNamePart(part);
      // Names Windows reserves (V1-09): refused for new names like long ones – existing ones (from Obsidian, SMB) pass.
      const reserved = !!reservedNamePart(part);
      if ((!long && !reserved) || kept.has(part.normalize('NFC'))) continue;
      if (i < parts.length - 1 && (await this.fsx.stat(vaultId, parts.slice(0, i + 1).join('/')))) continue;
      if (reserved) throw badRequest('Dieser Name ist unter Windows reserviert (CON, PRN, AUX, NUL, COM1–9, LPT1–9) – bitte einen anderen wählen', { reserved: part });
      throw badRequest('Der Name ist zu lang: höchstens 200 Byte je Datei- oder Ordnername (Umlaute zählen doppelt)', { maxBytes: MAX_NAME_BYTES });
    }
  }

  createEntry(vaultId: string, rawPath: string, type: 'file' | 'folder', content = ''): Promise<TreeEntry> {
    return this.serial(vaultId, () => this.createLocked(vaultId, rawPath, type, content));
  }

  private async createLocked(vaultId: string, rawPath: string, type: 'file' | 'folder', content = '', keepName: string[] = []): Promise<TreeEntry> {
    // Existing parent folders in their spelling on disk (N-24): "notes/neu.md" next to "Notes/" is "Notes/neu.md".
    const path = await this.fsx.onDisk(vaultId, rawPath, true);
    if (isIgnoredPath(path)) throw badRequest('Namen dürfen nicht mit "." beginnen');
    await this.assertNameFits(vaultId, path, keepName);
    if (type === 'folder') await this.fsx.createFolder(vaultId, path);
    else {
      if (await this.fsx.stat(vaultId, path)) throw conflict('Datei existiert bereits');
      // A stale registry row (e.g. file deleted outside the server) must not resurrect old CRDT state.
      this.dropFileState(vaultId, path);
      const mark = this.indexer.mark();
      await this.fsx.createFile(vaultId, path, content);
      const [, abs] = this.fsx.resolve(vaultId, path);
      this.lastWritten.set(abs, sha1(content));
      // With the file it wrote: not indexed again after a restart (Q-198).
      await this.indexNote(vaultId, path, content, (await this.fsx.stat(vaultId, path)) ?? undefined, mark);
    }
    const st = (await this.fsx.stat(vaultId, path))!;
    await this.treeChanged(vaultId, path, st, undefined, false);
    this.vaults.touch(vaultId);
    return (await this.tree(vaultId)).get(path)!;
  }

  moveEntry(vaultId: string, rawFrom: string, rawTo: string): Promise<void> {
    return this.serial(vaultId, () => this.moveLocked(vaultId, rawFrom, rawTo));
  }

  private async moveLocked(vaultId: string, rawFrom: string, rawTo: string) {
    // File list and links of every note before anything moves – links into it are updated from them (Q-201), also
    // of edits still on their way to the disk and of large notes whose indexing waits (Q-207).
    await this.treeIndexed(vaultId);
    await this.flush((v) => v === vaultId);
    await this.indexPendingBig(vaultId);
    // Spelling on disk (N-24): registry rows, protections and recent entries below "Notes" must move along when the
    // request says "notes" on a case-insensitive file system. The new name itself is kept (case-only rename).
    const from = await this.fsx.onDisk(vaultId, rawFrom);
    const to = await this.fsx.onDisk(vaultId, rawTo, true);
    if (isIgnoredPath(from)) throw badRequest('Ungültiger oder fehlender Pfad');
    if (isIgnoredPath(to)) throw badRequest('Namen dürfen nicht mit "." beginnen');
    // Every move (file routes, AI tools) – the content would stay readable without the password (S-61).
    if (this.protections.leavesReadProtection(vaultId, from, to)) throw conflict('Lesegeschützte Inhalte lassen sich nur innerhalb ihres Schutzes verschieben');
    const isUnder = (p: string | null) => !!p && (p === from || p.startsWith(from + '/'));
    await this.flush((v, p) => v === vaultId && isUnder(p));
    // A store that starts after the flush would write at the old path while the file moves (a copy left behind,
    // Prüfer RS-5): the stores of the moved documents wait until the registry has the new paths.
    const release = this.holdStores(this.filesUnder(vaultId, from).map((f) => fileDocName(vaultId, f.id)));
    try {
      await this.moveFiles(vaultId, from, to, release);
    } finally {
      release();
    }
  }

  /** Runs `fn` after the pending stores of the document; stores asked for meanwhile wait for it (Q-207). */
  private inStoreChain<T>(name: string, fn: () => Promise<T>): Promise<T> {
    const run = (this.persistChains.get(name) ?? Promise.resolve()).then(fn);
    const tail = run.then(
      () => {},
      () => {},
    );
    this.persistChains.set(name, tail);
    void tail.then(() => {
      if (this.persistChains.get(name) === tail) this.persistChains.delete(name);
    });
    return run;
  }

  /** Lets the stores of these documents wait until the returned function is called. */
  private holdStores(names: string[]): () => void {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    for (const name of names) {
      const next = (this.persistChains.get(name) ?? Promise.resolve()).then(() => gate);
      this.persistChains.set(name, next);
      void next.then(() => {
        if (this.persistChains.get(name) === next) this.persistChains.delete(name);
      });
    }
    return release;
  }

  /** moveLocked after the flush, with the stores of the moved documents held until `release` (after the registry). */
  private async moveFiles(vaultId: string, from: string, to: string, release: () => void) {
    const isUnder = (p: string | null) => !!p && (p === from || p.startsWith(from + '/'));
    const src = await this.fsx.stat(vaultId, from);
    if (!src) throw notFound('Quelle nicht gefunden');
    if (src.type === 'file' && isTextFile(from) !== isTextFile(to)) throw badRequest('Dateiendung kann nicht zwischen Text- und Binärformat wechseln');
    await this.assertNameFits(vaultId, to, [basename(from)]);

    // Links are resolved against the file list before the move (for updating them afterwards).
    const pathsBefore = this.allPaths(vaultId);
    const movedFiles = new Map(pathsBefore.filter((p) => isUnder(p)).map((p) => [p, to + p.slice(from.length)]));
    await this.alignProtections(vaultId, from);
    // Our own move (Q-63): the watcher's "add" at the new paths must not count as an external change – it would diff
    // the file against the live document and drop what was typed since the flush above (or arrives by reconnect).
    const announced: string[] = [];
    for (const [old, next] of src.type === 'file' ? new Map([[from, to]]) : movedFiles) {
      if (!isTextFile(old) || isIgnoredPath(next)) continue;
      const content = await this.fsx.readText(vaultId, old);
      if (content === null) continue;
      const abs = this.fsx.resolve(vaultId, next)[1];
      this.lastWritten.set(abs, sha1(content));
      announced.push(abs);
    }
    try {
      await this.fsx.move(vaultId, from, to);
    } catch (e) {
      for (const abs of announced) this.lastWritten.delete(abs);
      throw e;
    }
    const moved = this.filesUnder(vaultId, from);
    this.db.transaction(() => {
      // Drop registry rows that would collide with the destination (stale rows: the target did not exist on disk, or it
      // is the source itself on a case-insensitive file system). Case-sensitive comparison: on Linux "notes/" and
      // "Notes/" are different folders.
      const [toCond, toParams] = underPath('path', to);
      const [fromCond, fromParams] = underPath('path', from);
      const stale = this.db.all<{ id: string; path: string }>(
        `SELECT id, path FROM files WHERE vault_id = ? AND ${toCond} AND id NOT IN (SELECT id FROM files WHERE vault_id = ? AND ${fromCond})`,
        vaultId,
        ...toParams,
        vaultId,
        ...fromParams,
      );
      const protectedRead = this.protections.lockChecker(vaultId, null, 'read');
      for (const f of stale) this.forgetFile(vaultId, f.id, f.path, protectedRead);
      for (const f of moved) this.db.run('UPDATE files SET path = ? WHERE id = ?', to + f.path.slice(from.length), f.id);
      moveRecent(this.db, vaultId, from, to);
      moveCourseProgress(this.db, vaultId, from, to);
    });
    // The registry has the new paths: held stores go on (the link update below waits for them).
    release();
    // Indexed below at their new paths; a pending later indexing is not needed any more.
    for (const f of moved) this.forgetBigIndex(fileDocName(vaultId, f.id));

    this.protections.movePrefix(vaultId, from, to);
    await this.moveOrder(vaultId, from, to);
    await this.moveTables(vaultId, from, to);
    // Bookmarks follow the file, like in Obsidian (2.19).
    await this.bookmarks.movePaths(vaultId, from, to);
    this.indexer.removePrefix(vaultId, from);
    const batch: ((m: Y.Map<TreeEntry>) => void)[] = [];
    await this.treeChanged(vaultId, from, null, batch);
    const entries =
      src.type === 'folder'
        ? (await this.fsx.list(vaultId)).filter((e) => e.path === to || e.path.startsWith(to + '/'))
        : [await this.fsx.stat(vaultId, to)].filter((e): e is TreeEntry => e !== null);
    if (src.type === 'folder') await this.treeChanged(vaultId, to, { path: to, type: 'folder' }, batch);
    for (const e of entries) await this.treeChanged(vaultId, e.path, e, batch, false);
    this.liveTree(vaultId, (m) => batch.forEach((fn) => fn(m)));
    for (const e of entries) {
      if (e.type === 'file' && isMarkdown(e.path)) {
        const mark = this.indexer.mark();
        const content = await this.fsx.readText(vaultId, e.path);
        if (content !== null) await this.indexNote(vaultId, e.path, content, e, mark);
      }
    }
    this.vaults.touch(vaultId);
    if ((await this.config.settings(vaultId)).files.updateLinks) await this.updateLinks(vaultId, pathsBefore, movedFiles);
  }

  /**
   * Vault setting "Interne Links automatisch aktualisieren": rewrites links in all notes that point to
   * moved files (and relative Markdown links inside moved notes). Write-protected notes are left alone.
   */
  private async updateLinks(vaultId: string, pathsBefore: string[], moved: Map<string, string>) {
    if (!moved.size) return;
    const resolveOld = createLinkResolver(pathsBefore);
    const allPaths = this.allPaths(vaultId);
    // Q-173: short links to a file whose name a renamed file now carries too (or that would now find another file)
    // get the path – their notes are rewritten as well. One map lookup per link (the former search through all moved
    // files per link was quadratic for folder moves).
    const taken = namesTaken(moved);
    const resolveNew = resolverAfter(allPaths);
    const oldOf = new Map([...moved].map(([o, n]) => [n, o]));
    const sources = new Set<string>();
    for (const { src, target } of this.indexer.links(vaultId)) {
      const oldSrc = oldOf.get(src) ?? src;
      const hit = resolveOld(target, oldSrc);
      if ((hit && moved.has(hit)) || target.includes('../')) sources.add(oldSrc);
      // Only names a moved file carries now can clash (a map lookup first, resolving only for those).
      else if (hit && !target.includes('/') && mayClash(moved, target) && (taken.has(linkName(hit)) || resolveNew(target, src) !== hit)) sources.add(oldSrc);
    }
    for (const [old] of moved) if (isMarkdown(old)) sources.add(old);
    const locked = this.protections.lockChecker(vaultId, null, 'write');
    const format = (await this.config.settings(vaultId)).files.linkFormat;
    for (const oldPath of sources) {
      const newPath = moved.get(oldPath) ?? oldPath;
      if (!isMarkdown(newPath) || locked(newPath)) continue;
      const content = await this.readText(vaultId, newPath);
      if (content === null) continue;
      const next = rewriteLinks(content, { oldPath, newPath, moved, resolveOld, allPaths, format });
      if (next !== null) await this.setTextLocked(vaultId, newPath, next).catch((e) => this.log('link update failed', { path: newPath, error: String(e) }));
    }
  }

  /** Deletes a file or folder; returns the trash record when it went into the vault trash (Q-24), null when deleted permanently. */
  deleteEntry(vaultId: string, rawPath: string, by: string | null = null): Promise<TrashRecord | null> {
    return this.serial(vaultId, () => this.deleteLocked(vaultId, rawPath, by));
  }

  private async deleteLocked(vaultId: string, rawPath: string, by: string | null): Promise<TrashRecord | null> {
    // The registry (history, trash record) knows every file first (Q-201).
    await this.treeIndexed(vaultId);
    // Spelling on disk (N-24), otherwise the rows below "Notes" stay behind when "notes" is deleted.
    const path = await this.fsx.onDisk(vaultId, rawPath);
    if (isIgnoredPath(path)) throw badRequest('Ungültiger oder fehlender Pfad');
    // Renamed or deleted by a request just before (Q-71a): 404 before anything is closed or recorded.
    if (!(await this.fsx.stat(vaultId, path))) throw notFound('Datei nicht gefunden');
    const isUnder = (p: string | null) => !!p && (p === path || p.startsWith(path + '/'));
    await this.flush((v, p) => v === vaultId && isUnder(p));
    // Read-protected notes take their history with them: without the protection it would become readable.
    // (forgetFile removes their versions.)
    const protectedRead = this.protections.lockChecker(vaultId, null, 'read');
    for (const f of this.filesUnder(vaultId, path)) {
      if (!protectedRead(f.path)) await this.snapshotBeforeDelete(vaultId, f.id, f.path);
      this.closeDocument(fileDocName(vaultId, f.id));
      this.forgetBigIndex(fileDocName(vaultId, f.id));
    }
    await this.alignProtections(vaultId, path);
    const { files } = await this.config.settings(vaultId);
    let trashed: TrashRecord | null = null;
    if (files.deleteMode === 'permanent') await this.fsx.remove(vaultId, path);
    else {
      // Read-protected parts of a folder go into the trash on their own, without a record (never offered); the rest
      // of the folder stays restorable (Q-113) instead of the whole folder being lost for "Rückgängig".
      const parts = await this.sealedParts(vaultId, path);
      // Gathered before the protections and registry rows below go (Q-24).
      const info = await this.trashInfo(vaultId, path, by, parts);
      // Name, move and record in one step per vault (B-2); the stamp ties the record to exactly this entry (B-1).
      trashed = await this.trashBin.run(vaultId, async () => {
        for (const part of parts) await this.fsx.trash(vaultId, part);
        const name = await this.fsx.trash(vaultId, path);
        const stamp = await this.trashBin.stampOf(vaultId, name);
        if (!stamp) return null;
        const record: TrashRecord = { ...info, name, stamp };
        const added = await this.trashBin.add(vaultId, record).then(
          () => true,
          (e) => (this.log('trash manifest failed', { vaultId, path, error: String(e) }), false),
        );
        if (!added) return null;
        // Write protections wait in the trash and come back with the entry (Q-112); read-protected entries never do.
        if (!record.sealed) {
          const parked = TRASH_PREFIX + name;
          // Rows of an older entry of this name (removed outside the app) and of entries without a record go first.
          this.protections.removePrefix(vaultId, parked);
          this.protections.pruneTrash(vaultId, new Set((await this.trashBin.list(vaultId)).map((r) => r.name)));
          // Not those inside the parts trashed apart (they never come back).
          for (const part of parts) this.protections.removePrefix(vaultId, part);
          this.protections.transfer(vaultId, path, parked);
        }
        return record;
      });
    }
    for (const f of this.filesUnder(vaultId, path)) this.forgetFile(vaultId, f.id, f.path, protectedRead);
    this.protections.removePrefix(vaultId, path);
    removeRecent(this.db, vaultId, path);
    await this.removeOrder(vaultId, path);
    await this.removeTables(vaultId, path);
    await this.bookmarks.removePaths(vaultId, path);
    this.indexer.removePrefix(vaultId, path);
    await this.treeChanged(vaultId, path, null);
    this.vaults.touch(vaultId);
    return trashed;
  }

  /* ---------------- vault trash (Q-24) ---------------- */

  private bin?: TrashBin;
  get trashBin(): TrashBin {
    return (this.bin ??= new TrashBin(this.fsx));
  }

  /**
   * Read-protected entries strictly below the folder `path` (Q-113), the outermost ones in their spelling on disk: they
   * are trashed apart from the folder. Empty when `path` itself is read-protected (the whole entry is sealed) or a file.
   */
  private async sealedParts(vaultId: string, path: string): Promise<string[]> {
    const fold = (p: string) => p.normalize('NFC').toLowerCase();
    const at = fold(path);
    const reads = this.protections.list(vaultId, null).filter((p) => p.lockRead);
    if (reads.some((p) => fold(p.path) === at)) return [];
    const below = new Set(reads.map((p) => fold(p.path)).filter((p) => p.startsWith(at + '/')));
    if (!below.size) return [];
    // From the entries on disk, not from the rows (M-1): on case-sensitive disks (Linux, Docker) one folded row
    // protects "Brief.md" and "brief.md" (or NFC/NFD twins) alike – each is a part of its own. Outermost first.
    const hits = (await this.fsx.list(vaultId)).map((e) => e.path).filter((p) => p.startsWith(path + '/') && below.has(fold(p)));
    return hits.filter((p) => !hits.some((q) => p.startsWith(q + '/')));
  }

  /** What a trash record needs to know about `path` before it is deleted; `parts` (sealedParts) are left out. */
  private async trashInfo(vaultId: string, path: string, by: string | null, parts: string[] = []): Promise<Omit<TrashRecord, 'name' | 'stamp'>> {
    const tree = await this.tree(vaultId);
    const isFolder = (tree.get(path) ?? (await this.fsx.stat(vaultId, path)))?.type === 'folder';
    const fold = (p: string) => p.normalize('NFC').toLowerCase();
    const at = fold(path);
    // Entries on disk are compared exactly (their twins in another spelling are other entries), rows folded.
    const kept = (p: string) => !parts.some((q) => p === q || p.startsWith(q + '/'));
    const covered = (row: string) => parts.some((q) => fold(row) === fold(q) || fold(row).startsWith(fold(q) + '/'));
    const reads = this.protections.list(vaultId, null).filter((p) => p.lockRead);
    const below = reads.filter((p) => fold(p.path).startsWith(at + '/'));
    // Fail-closed (M-1): an entry left in the restorable rest that a read protection below `path` still covers.
    const leftProtected =
      isFolder &&
      below.length > 0 &&
      (await this.fsx.list(vaultId)).some(
        (e) => e.path.startsWith(path + '/') && kept(e.path) && below.some((p) => fold(e.path) === fold(p.path) || (p.isFolder && fold(e.path).startsWith(fold(p.path) + '/'))),
      );
    return {
      path,
      type: isFolder ? 'folder' : 'file',
      deletedAt: new Date().toISOString(),
      by,
      files: isFolder ? [...tree.values()].filter((e) => e.type === 'file' && e.path.startsWith(path + '/') && kept(e.path)).length : 1,
      fileIds: Object.fromEntries(this.filesUnder(vaultId, path).filter((f) => kept(f.path)).map((f) => [f.path.slice(path.length).replace(/^\//, ''), f.id])),
      // The protection goes with the entry (removePrefix): restoring would bring the content back unprotected.
      sealed: leftProtected || reads.some((p) => !covered(p.path) && (fold(p.path) === at || fold(p.path).startsWith(at + '/'))),
      guards: reads.filter((p) => p.isFolder && at.startsWith(fold(p.path) + '/')).map((p) => p.id),
      ...(parts.length ? { apart: parts.length } : {}),
    };
  }

  /** Entries in the vault trash (only those deleted through the app), with the newest version id of each text file's history. */
  async trashItems(vaultId: string): Promise<(TrashRecord & { versionIds: number[] })[]> {
    return (await this.trashBin.list(vaultId)).map((r) => ({
      ...r,
      versionIds: Object.values(r.fileIds)
        .map((id) => this.db.get<{ last: number | null }>(`SELECT MAX(id) AS last FROM file_versions WHERE file_id = ? AND ${SAME_VAULT}`, id, vaultId)?.last ?? null)
        .filter((v): v is number => v !== null),
    }));
  }

  /**
   * Puts an entry of the trash back at its old path – or "name 1" … when that is taken now – with missing parent
   * folders. Text files get their history back (versions recorded before the delete). `check` may refuse (throws).
   * Returns the path afterwards.
   */
  async restoreFromTrash(vaultId: string, name: string, check: (record: TrashRecord) => void): Promise<string> {
    if (!validTrashName(name)) throw badRequest('Ungültiger Name');
    // One trash operation per vault at a time (B-2): a second restore of the same entry finds no record (404).
    // Also in the vault's queue like delete and move (K-5): nothing may touch the target or its protections between
    // moving the entry out and handing its protections back. Same nesting as deleteEntry (serial, then the trash).
    return this.serial(vaultId, () => this.trashBin.run(vaultId, () => this.restoreLocked(vaultId, name, check)));
  }

  private async restoreLocked(vaultId: string, name: string, check: (record: TrashRecord) => void): Promise<string> {
    // list() only returns records whose own entry is still there, unchanged (B-1).
    const record = (await this.trashBin.list(vaultId)).find((r) => r.name === name);
    if (!record) throw notFound('Nicht im Papierkorb');
    check(record);
    const src = this.trashBin.entryPath(vaultId, name);
    // Parent folders that exist in their spelling on disk (N-24); a free name like the trash and uniquePath do.
    const wanted = await this.fsx.onDisk(vaultId, record.path, true);
    if (isIgnoredPath(wanted)) throw badRequest('Ungültiger oder fehlender Pfad');
    // A file where a parent folder was (Q-116): 409 with a hint instead of ENOTDIR (500).
    const parentIsFile = conflict('Am alten Ort liegt jetzt eine Datei statt des Ordners – bitte sie umbenennen oder verschieben und erneut wiederherstellen.');
    for (let d = dirname(wanted); d; d = dirname(d)) {
      const st = await this.fsx.stat(vaultId, d).catch(() => null);
      if (st?.type === 'file') throw parentIsFile;
    }
    const candidate = (i: number) => {
      if (!i) return wanted;
      // Shortened where the name would get too long for the file system with " 1" (Q-65).
      const dir = dirname(wanted);
      const name = fitName(basename(wanted), ` ${i}`, FS_NAME_BYTES, record.type === 'file');
      return dir ? `${dir}/${name}` : name;
    };
    const rels = await this.trashBin.filesOf(vaultId, name);
    let target = '';
    for (let i = 0; ; i++) {
      if (i > 1000) throw conflict('Kein freier Name');
      target = candidate(i);
      if (await this.fsx.stat(vaultId, target)) continue;
      const [, absTarget] = await this.fsx.resolveReal(vaultId, target);
      const join = (rel: string) => (rel ? `${target}/${rel}` : target);
      // Our own move: the watcher must not take the text files for external changes (no extra version).
      for (const rel of rels) {
        const p = join(rel);
        if (!isTextFile(p) || isIgnoredPath(p)) continue;
        const content = await fsp.readFile(rel ? nodePath.join(src, ...rel.split('/')) : src, 'utf8').catch(() => null);
        if (content !== null) this.lastWritten.set(this.fsx.resolve(vaultId, p)[1], sha1(content));
      }
      // Stale registry rows at the destination (nothing is on disk there) must not resurrect old CRDT state.
      for (const f of this.filesUnder(vaultId, target)) this.dropFileState(vaultId, f.path);
      // Never replaces what appeared there meanwhile (B-3): taken → the next name.
      try {
        if (await this.trashBin.moveOut(vaultId, name, absTarget, record.type)) break;
      } catch (e) {
        if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') throw notFound('Nicht im Papierkorb');
        // A parent turned into a file meanwhile (Q-116).
        if ((e as NodeJS.ErrnoException)?.code === 'ENOTDIR') throw parentIsFile;
        throw e;
      }
    }
    // Its write protections come back with it, also under a new name (Q-112); before the tree update (markers).
    this.protections.transfer(vaultId, TRASH_PREFIX + name, target);
    const join = (rel: string) => (rel ? `${target}/${rel}` : target);
    await this.trashBin.forget(vaultId, name).catch((e) => this.log('trash manifest failed', { vaultId, name, error: String(e) }));

    // Registry rows and history: the versions of the deleted files belong to the restored ones again.
    this.db.transaction(() => {
      for (const rel of rels) {
        const p = join(rel);
        if (!isTextFile(p) || isIgnoredPath(p)) continue;
        const id = this.fileId(vaultId, p);
        const old = record.fileIds[rel];
        if (old && old !== id && !this.pathOfFile(vaultId, old)) this.db.run(`UPDATE file_versions SET file_id = ? WHERE file_id = ? AND ${SAME_VAULT}`, id, old, vaultId);
      }
    });
    // Tree: the entry and everything below it (treeChanged adds missing parent folders), as one update.
    const batch: ((m: Y.Map<TreeEntry>) => void)[] = [];
    const entries = record.type === 'folder' ? (await this.fsx.list(vaultId)).filter((e) => e.path === target || e.path.startsWith(target + '/')) : [(await this.fsx.stat(vaultId, target))!];
    for (const e of entries) {
      if (e.type === 'file' && isTextFile(e.path)) e.id = this.fileId(vaultId, e.path);
      await this.treeChanged(vaultId, e.path, e, batch, false);
    }
    this.liveTree(vaultId, (m) => batch.forEach((fn) => fn(m)));
    await this.indexFromDisk(vaultId, entries, () => true);
    this.vaults.touch(vaultId);
    return target;
  }

  /**
   * Protections stored in another spelling of `path` or of entries below it (case-only rename outside the server,
   * protections from before 2.18.1) take the spelling on disk, so movePrefix/removePrefix – which compare exactly –
   * take them along. Otherwise moving the folder would leave its protection behind and its notes readable. Only
   * where the other spelling reaches the same entry on disk: on case-sensitive file systems it is another entry.
   * Must run while `path` still exists.
   */
  private async alignProtections(vaultId: string, path: string) {
    for (const p of this.protections.otherSpellings(vaultId, path)) {
      const disk = await this.fsx.onDisk(vaultId, p.path).catch(() => p.path);
      if (disk !== p.path && (disk === path || disk.startsWith(path + '/'))) this.protections.respell(vaultId, p.id, disk);
    }
  }

  uploadFile(vaultId: string, rawPath: string, data: Buffer, overwrite = false): Promise<TreeEntry> {
    return this.serial(vaultId, () => this.uploadLocked(vaultId, rawPath, data, overwrite));
  }

  private async uploadLocked(vaultId: string, rawPath: string, data: Buffer, overwrite: boolean): Promise<TreeEntry> {
    const path = await this.fsx.onDisk(vaultId, rawPath);
    if (isIgnoredPath(path)) throw badRequest('Namen dürfen nicht mit "." beginnen');
    if (isTextFile(path) && data.length > MAX_TEXT_BYTES) {
      // Too large for a note (V1-03): kept as a plain file – no realtime document, its beginning indexed only.
      const exists = await this.fsx.stat(vaultId, path);
      if (exists && !overwrite) throw conflict('Datei existiert bereits');
      if (!exists) await this.assertNameFits(vaultId, path);
      await this.writeLargeText(vaultId, path, data, !!exists);
    } else if (isTextFile(path)) {
      const exists = await this.fsx.stat(vaultId, path);
      if (exists && !overwrite) throw conflict('Datei existiert bereits');
      if (exists) await this.setTextLocked(vaultId, path, data.toString('utf8'));
      else await this.createLocked(vaultId, path, 'file', data.toString('utf8'));
    } else {
      const had = !!(await this.fsx.stat(vaultId, path));
      if (!had) await this.assertNameFits(vaultId, path);
      await this.fsx.writeBuffer(vaultId, path, data, overwrite);
      await this.treeChanged(vaultId, path, (await this.fsx.stat(vaultId, path))!, undefined, had);
    }
    return (await this.tree(vaultId)).get(path)!;
  }

  /**
   * Writes a text file too large for a note (V1-03) or replaces one with it: an open realtime document of it is closed
   * and its CRDT state dropped (the registry row stays, its history too), then the file is written like an upload.
   */
  private async writeLargeText(vaultId: string, path: string, data: Buffer, overwrite: boolean) {
    const id = this.db.get<{ id: string }>('SELECT id FROM files WHERE vault_id = ? AND path = ?', vaultId, path)?.id;
    if (id) await this.dropLiveDocument(vaultId, id);
    const [, abs] = this.fsx.resolve(vaultId, path);
    const mark = this.indexer.mark();
    this.lastWritten.set(abs, crypto.createHash('sha1').update(data).digest('hex'));
    await this.fsx.writeBuffer(vaultId, path, data, overwrite);
    const st = (await this.fsx.stat(vaultId, path))!;
    // `overwrite`: the callers pass whether the file was there (R3-E02a).
    await this.treeChanged(vaultId, path, st, undefined, overwrite);
    if (isTooLargeText(st)) await this.indexLarge(vaultId, path, st, mark);
    else await this.indexNote(vaultId, path, data.toString('utf8'), st, mark);
    this.vaults.touch(vaultId);
  }

  /** Closes the realtime document of a file (its editors get 4413) and drops its CRDT state (V1-03). */
  private async dropLiveDocument(vaultId: string, fileId: string) {
    const name = fileDocName(vaultId, fileId);
    const doc = this.hocuspocus.documents.get(name);
    if (doc) {
      // Pending stores first (they would write the old text over the new file), then nothing of it may be kept.
      await this.persistChains.get(name)?.catch(() => {});
      this.failedStores.delete(name);
      for (const conn of doc.getConnections()) conn.close({ code: 4413, reason: 'Datei zu groß zum Bearbeiten' });
      await this.hocuspocus.unloadDocument(doc).catch(() => {});
    }
    this.db.run('DELETE FROM ydocs WHERE name = ?', name);
    this.forgetBigIndex(name);
  }

  /** Indexes the beginning of a text file too large to edit (V1-03): search and links of the first megabyte. */
  private async indexLarge(vaultId: string, path: string, file: TreeEntry, mark = this.indexer.mark()) {
    if (!isMarkdown(path)) return;
    const head = await this.fsx.readTextHead(vaultId, path, LARGE_TEXT_INDEX_BYTES);
    if (head === null) return;
    await this.indexer.indexInSteps(vaultId, path, head, file, mark);
  }

  /** 413 when `path` is a text file too large to edit (V1-03) – for edits that would open its realtime document. */
  private async assertEditable(vaultId: string, path: string) {
    const st = await this.fsx.stat(vaultId, path);
    if (st && isTooLargeText(st)) throw tooLarge();
  }

  /** Reads the current content of a text file (live document if loaded – with the file's line endings, Q-156 –, otherwise disk). */
  async readText(vaultId: string, path: string): Promise<string | null> {
    const id = this.db.get<{ id: string }>('SELECT id FROM files WHERE vault_id = ? AND path = ?', vaultId, path)?.id;
    if (id) {
      const name = fileDocName(vaultId, id);
      const doc = this.hocuspocus.documents.get(name);
      if (doc && !doc.isLoading) return this.diskForm(name, doc.getText('content').toString());
    }
    return this.fsx.readText(vaultId, path);
  }

  /** Replaces a text file's content through the CRDT so connected editors receive a minimal diff. */
  setText(vaultId: string, rawPath: string, content: string): Promise<void> {
    // The file the request names right now (Q-71b): a rename that runs meanwhile moves its row, and the content
    // follows it instead of creating a new file at the old path.
    const norm = normalizeVaultPath(rawPath);
    const fileId = norm ? this.db.get<{ id: string }>('SELECT id FROM files WHERE vault_id = ? AND path = ?', vaultId, norm)?.id : undefined;
    return this.serial(vaultId, async () => {
      const now = fileId ? this.pathOfFile(vaultId, fileId) : null;
      const fold = (p: string) => p.normalize('NFC').toLowerCase();
      if (!now || !norm || fold(now) === fold(norm)) return this.setTextLocked(vaultId, rawPath, content);
      // Not into a protection the request was not checked against.
      if (this.protections.isLocked(vaultId, null, now, 'write')) throw new HttpError(423, 'locked', 'Datei ist kennwortgeschützt – zum Bearbeiten entsperren');
      return this.setTextLocked(vaultId, now, content);
    });
  }

  private async setTextLocked(vaultId: string, rawPath: string, content: string) {
    // Spelling on disk (N-24): another spelling of an existing note must not get a second registry row and document.
    const path = await this.fsx.onDisk(vaultId, rawPath);
    if (!isTextFile(path)) throw badRequest('Keine Textdatei');
    if (isIgnoredPath(path)) throw badRequest('Ungültiger oder fehlender Pfad');
    // Every write path of notes has the same limit (V1-03): PUT /content, PUT /raw, restoring a version, the AI tools.
    if (content.length > MAX_TEXT_BYTES / 4 && Buffer.byteLength(content) > MAX_TEXT_BYTES) throw tooLarge();
    const existing = await this.fsx.stat(vaultId, path);
    if (!existing) {
      await this.createLocked(vaultId, path, 'file', content);
      return;
    }
    if (isTooLargeText(existing)) {
      // A file too large to edit replaced by a text that fits: written directly (opening it as a document would load
      // the large file); from now on it is an ordinary note again.
      await this.writeLargeText(vaultId, path, Buffer.from(content, 'utf8'), true);
      return;
    }
    const tree = await this.tree(vaultId);
    if (!tree.has(path)) await this.treeChanged(vaultId, path, (await this.fsx.stat(vaultId, path))!);
    const id = this.fileId(vaultId, path);
    const conn = await this.hocuspocus.openDirectConnection(fileDocName(vaultId, id), { userId: '', username: 'system', displayName: 'System', vaultId, readOnly: false });
    try {
      // Into the realtime text with "\n" only; the store writes the file's line endings again (Q-156).
      const next = normalizeEol(content);
      await conn.transact((doc) => {
        const text = doc.getText('content');
        // Many ops (a link renamed in every line) under a client id of their own: linear in Yjs (bulk-ops.ts).
        applyTextOpsBulk(doc, text, textDiffOps(text.toString(), next));
      });
    } finally {
      await conn.disconnect();
    }
    await this.persistChains.get(fileDocName(vaultId, id));
  }

  /**
   * An insertion computed from the live text at the moment it is applied (2.19: a block id written into a linked note):
   * unlike readText + setText nothing typed in between is lost. `edit` gets the text ("\n" only, Q-156) and returns
   * where to insert what, or null for nothing. Only into an existing text file, which it follows across a rename.
   */
  editText<T extends { at: number; insert: string }>(vaultId: string, rawPath: string, edit: (text: string) => T | null): Promise<T | null> {
    const norm = normalizeVaultPath(rawPath);
    const fileId = norm ? this.db.get<{ id: string }>('SELECT id FROM files WHERE vault_id = ? AND path = ?', vaultId, norm)?.id : undefined;
    if (!fileId || !isTextFile(norm!)) return Promise.reject(notFound('Datei nicht gefunden'));
    return this.serial(vaultId, async () => {
      const path = this.pathOfFile(vaultId, fileId);
      if (!path) throw notFound('Datei nicht gefunden');
      // Renamed meanwhile: not into a protection the request was not checked against.
      if (path !== norm && this.protections.isLocked(vaultId, null, path, 'write')) throw new HttpError(423, 'locked', 'Datei ist kennwortgeschützt – zum Bearbeiten entsperren');
      // Not into a text file too large to edit (V1-03): that would open it as a document.
      await this.assertEditable(vaultId, path);
      const name = fileDocName(vaultId, fileId);
      const conn = await this.hocuspocus.openDirectConnection(name, { userId: '', username: 'system', displayName: 'System', vaultId, readOnly: false });
      let result: T | null = null;
      try {
        await conn.transact((doc) => {
          const text = doc.getText('content');
          result = edit(text.toString());
          if (result && result.insert) text.insert(Math.max(0, Math.min(result.at, text.length)), normalizeEol(result.insert));
        });
      } finally {
        await conn.disconnect();
      }
      await this.persistChains.get(name);
      return result;
    });
  }

  /**
   * Replacements computed from the live text at the moment they are applied (2.19: unlinked mentions linked and undone)
   * – like `editText`, but any number of ranges. `edit` gets the text ("\n" only, Q-156) and returns the ranges (any
   * order; overlapping ones are left out) or null for nothing. Only in an existing text file, followed across a rename.
   */
  editRanges<T extends { edits: { from: number; to: number; insert: string }[] }>(vaultId: string, rawPath: string, edit: (text: string) => T | null): Promise<T | null> {
    const norm = normalizeVaultPath(rawPath);
    const fileId = norm ? this.db.get<{ id: string }>('SELECT id FROM files WHERE vault_id = ? AND path = ?', vaultId, norm)?.id : undefined;
    if (!fileId || !isTextFile(norm!)) return Promise.reject(notFound('Datei nicht gefunden'));
    return this.serial(vaultId, async () => {
      const path = this.pathOfFile(vaultId, fileId);
      if (!path) throw notFound('Datei nicht gefunden');
      if (path !== norm && this.protections.isLocked(vaultId, null, path, 'write')) throw new HttpError(423, 'locked', 'Datei ist kennwortgeschützt – zum Bearbeiten entsperren');
      // Not into a text file too large to edit (V1-03): that would open it as a document.
      await this.assertEditable(vaultId, path);
      const name = fileDocName(vaultId, fileId);
      const conn = await this.hocuspocus.openDirectConnection(name, { userId: '', username: 'system', displayName: 'System', vaultId, readOnly: false });
      let result: T | null = null;
      try {
        await conn.transact((doc) => {
          const text = doc.getText('content');
          result = edit(text.toString());
          if (!result) return;
          // From the end: earlier positions stay valid.
          let floor = Infinity;
          for (const e of [...result.edits].sort((a, b) => b.from - a.from)) {
            const from = Math.max(0, Math.min(e.from, text.length));
            const to = Math.max(from, Math.min(e.to, text.length));
            if (to > floor) continue;
            if (to > from) text.delete(from, to - from);
            if (e.insert) text.insert(from, normalizeEol(e.insert));
            floor = from;
          }
        });
      } finally {
        await conn.disconnect();
      }
      await this.persistChains.get(name);
      return result;
    });
  }

  /* ================================================================== */
  /* Version history                                                    */
  /* ================================================================== */

  /** Stores a version unless it equals the last one or (not forced) the last one is too recent. */
  private async snapshot(vaultId: string, fileId: string, path: string, content: string, author: string | null, force: boolean) {
    const { history } = await this.config.settings(vaultId);
    const interval = this.versionIntervalMs ?? history.intervalMinutes * 60_000;
    // The text of the last version only when its time does not decide already (a large note on every store, Q-199).
    const last = this.db.get<{ id: number; created_at: string }>('SELECT id, created_at FROM file_versions WHERE file_id = ? ORDER BY id DESC LIMIT 1', fileId);
    if (!force && last && Date.now() - new Date(last.created_at).getTime() < interval) return;
    if (last && this.db.get<{ content: string }>('SELECT content FROM file_versions WHERE id = ?', last.id)?.content === content) return;
    this.db.run('INSERT INTO file_versions (vault_id, file_id, path, content, author, created_at) VALUES (?, ?, ?, ?, ?, ?)', vaultId, fileId, path, content, author, now());
    this.pruneFile(fileId, history.maxVersions, history.maxDays);
  }

  /** Retention per file: at most maxVersions (0 = unlimited), nothing older than maxDays (0 = forever); the newest version always stays. */
  private pruneFile(fileId: string, maxVersions: number, maxDays: number) {
    if (maxVersions > 0) this.db.run('DELETE FROM file_versions WHERE file_id = ? AND id NOT IN (SELECT id FROM file_versions WHERE file_id = ? ORDER BY id DESC LIMIT ?)', fileId, fileId, maxVersions);
    if (maxDays > 0) {
      const cutoff = new Date(Date.now() - maxDays * 86_400_000).toISOString();
      this.db.run('DELETE FROM file_versions WHERE file_id = ? AND created_at < ? AND id != (SELECT MAX(id) FROM file_versions WHERE file_id = ?)', fileId, cutoff, fileId);
    }
  }

  /** Applies the retention rules of every vault (hourly job; settings may have changed). */
  async pruneVersions() {
    for (const { vault_id } of this.db.all<{ vault_id: string }>('SELECT DISTINCT vault_id FROM file_versions')) {
      const { history } = await this.config.settings(vault_id);
      if (!history.maxVersions && !history.maxDays) continue;
      for (const { file_id } of this.db.all<{ file_id: string }>('SELECT DISTINCT file_id FROM file_versions WHERE vault_id = ?', vault_id)) this.pruneFile(file_id, history.maxVersions, history.maxDays);
    }
  }

  /** Last state before a delete: the live document, otherwise the file on disk. */
  private async snapshotBeforeDelete(vaultId: string, fileId: string, path: string) {
    const doc = this.hocuspocus.documents.get(fileDocName(vaultId, fileId));
    const content = doc && !doc.isLoading ? this.diskForm(fileDocName(vaultId, fileId), doc.getText('content').toString()) : isTextFile(path) ? await this.fsx.readText(vaultId, path) : null;
    if (content !== null) await this.snapshot(vaultId, fileId, path, content, this.lastEditor.get(fileDocName(vaultId, fileId)) ?? null, true);
  }

  versions(vaultId: string, path: string): FileVersionDTO[] {
    const id = this.db.get<{ id: string }>('SELECT id FROM files WHERE vault_id = ? AND path = ?', vaultId, path)?.id;
    if (!id) return [];
    return this.db
      .all('SELECT id, path, created_at, length(CAST(content AS BLOB)) AS size, author FROM file_versions WHERE file_id = ? ORDER BY id DESC', id)
      .map((r) => ({ id: r.id, path: r.path, createdAt: r.created_at, size: r.size, author: r.author }));
  }

  /**
   * Files that no longer exist but still have versions (newest version per file). With `hidden`, files are left out
   * when any of their versions was recorded under a hidden path (S-59, see historyPaths).
   */
  deletedFiles(vaultId: string, hidden?: (path: string) => boolean): (FileVersionDTO & { versions: number })[] {
    const rows = this.db.all(
      `SELECT v.id, v.file_id, v.path, v.created_at, length(CAST(v.content AS BLOB)) AS size, v.author, c.n
       FROM file_versions v JOIN (SELECT file_id, MAX(id) AS last, COUNT(*) AS n FROM file_versions WHERE vault_id = ? GROUP BY file_id) c ON c.last = v.id
       WHERE v.file_id NOT IN (SELECT id FROM files WHERE vault_id = ?) ORDER BY v.id DESC LIMIT 500`,
      vaultId,
      vaultId,
    );
    let hiddenFiles = new Set<string>();
    if (hidden) {
      const paths = this.db.all<{ file_id: string; path: string }>(
        'SELECT DISTINCT file_id, path FROM file_versions WHERE vault_id = ? AND file_id NOT IN (SELECT id FROM files WHERE vault_id = ?)',
        vaultId,
        vaultId,
      );
      hiddenFiles = new Set(paths.filter((r) => hidden(r.path)).map((r) => r.file_id));
    }
    return rows
      .filter((r) => !hiddenFiles.has(r.file_id))
      .map((r) => ({ id: r.id, path: r.path, createdAt: r.created_at, size: r.size, author: r.author, versions: r.n }));
  }

  /**
   * The paths a file's history is bound to for access checks: its current path, or – deleted, without a registry
   * row – every path one of its versions was recorded under (S-59). A version id alone must not open a version that
   * was recorded under an earlier, unprotected path of a note that ended up protected.
   */
  historyPaths(vaultId: string, fileId: string): string[] {
    const live = this.pathOfFile(vaultId, fileId);
    if (live) return [live];
    return this.db.all<{ path: string }>(`SELECT DISTINCT path FROM file_versions WHERE file_id = ? AND ${SAME_VAULT}`, fileId, vaultId).map((r) => r.path);
  }

  /** All versions of a deleted file (by one of its version ids). */
  deletedFileVersions(vaultId: string, versionId: number): FileVersionDTO[] {
    const fileId = this.db.get<{ file_id: string }>('SELECT file_id FROM file_versions WHERE vault_id = ? AND id = ?', vaultId, versionId)?.file_id;
    if (!fileId) return [];
    return this.db
      .all('SELECT id, path, created_at, length(CAST(content AS BLOB)) AS size, author FROM file_versions WHERE file_id = ? ORDER BY id DESC', fileId)
      .map((r) => ({ id: r.id, path: r.path, createdAt: r.created_at, size: r.size, author: r.author }));
  }

  version(vaultId: string, versionId: number): { path: string; content: string; fileId: string } | null {
    const r = this.db.get('SELECT file_id, path, content FROM file_versions WHERE vault_id = ? AND id = ?', vaultId, versionId);
    return r ? { path: r.path, content: r.content, fileId: r.file_id } : null;
  }

  /**
   * Restores a version. Existing file: its content is replaced (the current state is kept as a version).
   * Deleted file: it is created again at its old path (or "… (wiederhergestellt)" when taken); the old
   * versions are attached to the new file. Returns the path.
   */
  async restoreVersion(vaultId: string, versionId: number, author: string): Promise<string> {
    const v = this.version(vaultId, versionId);
    if (!v) throw notFound('Version nicht gefunden');
    const livePath = this.pathOfFile(vaultId, v.fileId);
    if (livePath) {
      const current = await this.readText(vaultId, livePath);
      if (current !== null) await this.snapshot(vaultId, v.fileId, livePath, current, author, true);
      await this.setText(vaultId, livePath, v.content);
      return livePath;
    }
    // A file where a parent folder was (V1-06, like Q-116 in the trash): 409 with a hint instead of ENOTDIR (500).
    const parentIsFile = conflict('Am alten Ort liegt jetzt eine Datei statt des Ordners – bitte sie umbenennen oder verschieben und erneut wiederherstellen.');
    const created = (
      await this.serial(vaultId, async () => {
        for (let d = dirname(v.path); d; d = dirname(d)) {
          const st = await this.fsx.stat(vaultId, d).catch(() => null);
          if (st?.type === 'file') throw parentIsFile;
        }
        let target = v.path;
        for (let i = 1; await this.fsx.stat(vaultId, target); i++) {
          // Shortened where the name would get too long (Q-65).
          const dir = dirname(v.path);
          const name = fitName(basename(v.path), ` (wiederhergestellt${i > 1 ? ` ${i}` : ''})`, FS_NAME_BYTES);
          target = dir ? `${dir}/${name}` : name;
        }
        // createEntry may spell existing parent folders as on disk (N-24): attach the versions to that path's row.
        // The names come from an existing path: they may be longer than new names may be (Q-65), also its folders.
        try {
          return await this.createLocked(vaultId, target, 'file', v.content, [...v.path.split('/'), basename(target)]);
        } catch (e) {
          if ((e as NodeJS.ErrnoException)?.code === 'ENOTDIR') throw parentIsFile;
          throw e;
        }
      })
    ).path;
    const newId = this.fileId(vaultId, created);
    this.db.run('UPDATE file_versions SET file_id = ? WHERE file_id = ?', newId, v.fileId);
    return created;
  }

  /* ================================================================== */
  /* Connection management                                              */
  /* ================================================================== */

  private closeDocument(name: string) {
    const doc = this.hocuspocus.documents.get(name);
    if (!doc) return;
    for (const conn of doc.getConnections()) conn.close({ code: 4404, reason: 'Datei wurde gelöscht' });
  }

  private dropFileState(vaultId: string, path: string, protectedRead?: (path: string) => boolean) {
    const row = this.db.get<{ id: string }>('SELECT id FROM files WHERE vault_id = ? AND path = ?', vaultId, path);
    if (row) this.forgetFile(vaultId, row.id, path, protectedRead);
  }

  /**
   * Drops a file's registry row and CRDT state. A read-protected file takes its history with them, as deleteEntry
   * does (S-59): without the registry row nothing ties the versions to the protected path anymore – older versions
   * carry the path they were recorded under (e.g. before the note was moved into a protected folder).
   */
  private forgetFile(vaultId: string, fileId: string, path: string, protectedRead = this.protections.lockChecker(vaultId, null, 'read')) {
    this.db.run('DELETE FROM ydocs WHERE name = ?', fileDocName(vaultId, fileId));
    this.db.run('DELETE FROM files WHERE id = ?', fileId);
    if (protectedRead(path)) this.db.run('DELETE FROM file_versions WHERE file_id = ?', fileId);
  }

  /** Disconnects realtime sessions of a user (e.g. after a permission change); clients reconnect with new rights. */
  disconnectUser(userId: string, vaultId?: string, exceptSessionId?: string) {
    for (const [name, doc] of this.hocuspocus.documents) {
      if (vaultId && !name.startsWith(vaultId + '/')) continue;
      for (const conn of doc.getConnections()) {
        if (conn.context?.userId === userId && (!exceptSessionId || conn.context?.sessionId !== exceptSessionId)) conn.close({ code: 4403, reason: 'Berechtigungen geändert' });
      }
    }
  }

  /** Re-applies protection markers to the cached and live tree (after protections changed). */
  async refreshProtections(vaultId: string) {
    const tree = await this.tree(vaultId);
    const markers = this.protections.markers(vaultId);
    for (const [p, e] of tree) {
      const m = markers.get(p);
      if (m?.id === e.protection?.id && m?.lockRead === e.protection?.lockRead) continue;
      const next = { ...e };
      if (m) next.protection = m;
      else delete next.protection;
      tree.set(p, next);
      this.liveTree(vaultId, (map) => map.set(p, { ...next }));
    }
  }

  /** Closes realtime connections to documents at/below a path so clients re-authenticate (new protection). */
  disconnectPath(vaultId: string, path: string) {
    for (const f of this.filesUnder(vaultId, path)) {
      const doc = this.hocuspocus.documents.get(fileDocName(vaultId, f.id));
      for (const conn of doc?.getConnections() ?? []) conn.close({ code: 4423, reason: 'Kennwortschutz geändert' });
    }
  }

  /** Closes all document connections of one login session in a vault (unlock expired / locked again). */
  disconnectSession(sessionId: string, vaultId?: string, close = { code: 4423, reason: 'Kennwortschutz geändert' }) {
    for (const [name, doc] of this.hocuspocus.documents) {
      if (vaultId && !name.startsWith(vaultId + '/')) continue;
      for (const conn of doc.getConnections()) if (conn.context?.sessionId === sessionId) conn.close(close);
    }
  }

  /** A login session ended (logout, revoked, expired): its realtime connections must not outlive it. */
  endSession(sessionId: string) {
    this.disconnectSession(sessionId, undefined, { code: 4401, reason: 'Sitzung beendet' });
  }

  async deleteVault(vaultId: string) {
    this.treeGen.set(vaultId, (this.treeGen.get(vaultId) ?? 0) + 1);
    this.treeLoading.delete(vaultId);
    for (const [key, p] of [...this.pendingDeletes]) {
      if (!key.startsWith(vaultId + '\0')) continue;
      clearTimeout(p.timer);
      this.pendingDeletes.delete(key);
    }
    for (const [name, doc] of [...this.hocuspocus.documents]) {
      if (!name.startsWith(vaultId + '/')) continue;
      this.failedStores.delete(name); // nothing to keep: the vault is gone
      for (const conn of doc.getConnections()) conn.close({ code: 4410, reason: 'Vault wurde gelöscht' });
      await this.hocuspocus.unloadDocument(doc).catch(() => {});
    }
    this.trees.delete(vaultId);
    this.config.forget(vaultId);
    this.bookmarks.forget(vaultId);
    this.indexer.forgetVault(vaultId);
    for (const key of [...this.bigIndexed.keys()]) if (key.startsWith(vaultId + '/')) this.forgetBigIndex(key);
  }

  /** Property types (.obsidian/types.json) changed: clients reload them. */
  onTypesChange(vaultId: string) {
    const doc = this.hocuspocus.documents.get(treeDocName(vaultId));
    if (!doc || doc.isLoading) return;
    doc.transact(() => doc.getMap<unknown>('config').set('typesVersion', Date.now()), { source: 'local', skipStoreHooks: true });
  }

  /** Bookmarks (.obsidian/bookmarks.json) changed: clients load them again (2.19). */
  onBookmarksChange(vaultId: string) {
    const doc = this.hocuspocus.documents.get(treeDocName(vaultId));
    if (!doc || doc.isLoading) return;
    const config = doc.getMap<unknown>('config');
    // Always a new number, also for two changes within a millisecond.
    doc.transact(() => config.set('bookmarksVersion', Math.max(Date.now(), (Number(config.get('bookmarksVersion')) || 0) + 1)), { source: 'local', skipStoreHooks: true });
  }

  onlineUsers(vaultId: string): { userId: string; displayName: string }[] {
    const users = new Map<string, string>();
    for (const [name, doc] of this.hocuspocus.documents) {
      if (!name.startsWith(vaultId + '/')) continue;
      for (const conn of doc.getConnections()) if (conn.context?.userId && !conn.context.invisible) users.set(conn.context.userId, conn.context.displayName);
    }
    return [...users].map(([userId, displayName]) => ({ userId, displayName }));
  }

  /* ================================================================== */
  /* External change watcher                                            */
  /* ================================================================== */

  startWatcher() {
    if (!this.opts.watchFiles || this.watcher) return;
    const root = this.fsx.vaultsDir;
    let watcher: VaultWatcher;
    try {
      watcher = createWatcher(root, {
        backend: this.opts.watchBackend,
        ignored: (p: string) => {
          const rel = this.fsx.relative(p);
          if (!rel || !rel.path || !isIgnoredPath(rel.path)) return false;
          // Configuration files in .vault/ (and Obsidian's property types) are watched despite the dot.
          return !CONFIG_DIRS.includes(rel.path) && !configKindOf(rel.path);
        },
        // A folder moved in from outside is walked (native backend): the tree does not know it yet.
        isKnownDir: (p: string) => {
          const rel = this.fsx.relative(p);
          const tree = rel?.path ? this.trees.get(rel.vaultId) : undefined;
          return !tree || tree.has(rel!.path);
        },
      });
    } catch (e) {
      this.disableWatcher(e, true);
      return;
    }
    this.watcher = watcher;
    this.watcherDisabled = null;
    this.watcherReadyPromise = new Promise((r) => {
      this.watcherReadyResolve = r;
      watcher.once('ready', () => r());
    });
    const handle = (event: string, abs: string) =>
      this.onExternalChange(event, abs).catch((e) => this.log('watcher error', { event, abs, error: String(e) }));
    for (const event of ['add', 'change', 'unlink', 'addDir', 'unlinkDir']) watcher.on(event, (p: string) => this.watcher === watcher && handle(event, p));
    // K-5: the system lost events (overflow): the loaded trees are compared with the disk.
    watcher.on('rescan', () => {
      if (this.watcher !== watcher) return;
      for (const vaultId of [...this.trees.keys()])
        void this.reconcileFolder(vaultId, '').catch((e) => this.log('watcher rescan failed', { vaultId, error: String(e) }));
    });
    watcher.on('error', (e: unknown) => {
      // Q-196: out of descriptors (EMFILE: one per file with chokidar on macOS) or inotify watches (ENOSPC): every
      // further watch fails, and the descriptors the watcher holds starve the server – it accepts no connections any
      // more. The watcher is switched off at once with a clear warning; the server keeps running without it.
      if (isWatchLimitError(e)) {
        if (this.watcher === watcher) this.disableWatcher(e);
        return;
      }
      this.log('watcher error', String(e));
    });
  }

  /** Switches the watcher off until the next start (Q-196), with a warning in the log. */
  private disableWatcher(e: unknown, atStart = false) {
    const watcher = this.watcher;
    this.watcher = null;
    this.watcherDisabled = String((e as Error)?.message ?? e);
    this.watcherReadyResolve?.();
    void watcher?.close().catch(() => {});
    // chokidar drops its listeners on close, but watches still being set up may report more errors.
    watcher?.on('error', () => {});
    this.log(
      // K-6: the hint on handles only where they ran out.
      isWatchLimitError(e)
        ? 'WARNUNG: Datei-Watcher abgeschaltet – das System hat keine freien Datei-Handles bzw. Watches mehr. Änderungen von außen (SMB, Obsidian, git) erscheinen erst nach einem Neustart. Abhilfe: fs.inotify.max_user_watches bzw. das Limit offener Dateien erhöhen oder WATCH_FILES=false setzen.'
        : `WARNUNG: Datei-Watcher ${atStart ? 'konnte nicht gestartet werden' : 'abgeschaltet'} – Änderungen von außen (SMB, Obsidian, git) erscheinen erst nach einem Neustart. Mit WATCH_FILES=false lässt er sich bewusst abschalten.`,
      { error: this.watcherDisabled },
    );
  }

  /** Resolves once the watcher is ready (for tests). */
  watcherReady(): Promise<void> {
    return this.watcherReadyPromise;
  }

  private async onExternalChange(eventName: string, eventAbs: string) {
    let event = eventName;
    let abs = eventAbs;
    const rel = this.fsx.relative(abs);
    if (!rel || !rel.path) return;
    const kind = configKindOf(rel.path);
    if (kind && this.vaults.exists(rel.vaultId)) {
      if (kind === 'types') this.onTypesChange(rel.vaultId);
      else if (kind === 'bookmarks') await this.bookmarks.externalChange(rel.vaultId);
      else {
        this.config.invalidate(rel.vaultId, kind);
        await this.publishConfig(rel.vaultId, kind);
      }
      return;
    }
    if (isIgnoredPath(rel.path)) return;
    // A name the app does not allow is not in the tree (Q-205); one with "\\" would be taken for another path.
    if (normalizeVaultPath(rel.path) !== rel.path) return;
    const { vaultId } = rel;
    let path = rel.path;
    if (!this.vaults.exists(vaultId) || !this.trees.has(vaultId)) {
      // Tree not loaded yet: it will be built from disk on first access.
      return;
    }
    // Q-174: on a case-insensitive file system an event may name a spelling that is gone – after a case-only rename
    // ("Bilder" → "bilder", ours or from outside) the old spelling still reaches the entry. Taken as is, it came back
    // into the tree next to the new one (ghosts, every file counted twice). The old spelling leaves the tree; the
    // event counts for the spelling on disk.
    const present = await this.fsx.stat(vaultId, path);
    if (present) {
      const disk = await this.fsx.onDisk(vaultId, path).catch(() => path);
      if (disk !== path) {
        const tree = this.trees.get(vaultId);
        if (tree && [...tree.keys()].some((p) => p === path || p.startsWith(path + '/'))) {
          this.indexer.removePrefix(vaultId, path);
          await this.treeChanged(vaultId, path, null);
        }
        if (event === 'unlink' || event === 'unlinkDir') return; // the new spelling has its own event
        path = disk;
        abs = this.fsx.resolve(vaultId, disk)[1];
      }
    } else if (event !== 'unlink' && event !== 'unlinkDir' && this.treeHolds(vaultId, path)) {
      // K-1: the path reaches something, but under a spelling the server folds differently (renamed outside from
      // "Strasse" to "Straße": no unlink, S-63 refuses the old spelling) – it is gone like after an unlink.
      event = 'unlink';
    }

    if (event === 'unlink' || event === 'unlinkDir') {
      if (present) return; // replaced in the meantime (atomic save)
      // The file is gone: a file re-created with the content of our last write is not our write (its index entry is
      // removed below and must come back on "add").
      this.lastWritten.delete(abs);
      this.indexer.removePrefix(vaultId, path);
      await this.treeChanged(vaultId, path, null);
      this.scheduleExternalDelete(vaultId, path);
      return;
    }

    const st = await this.fsx.stat(vaultId, path);
    if (!st) return;
    const knownFolder = this.trees.get(vaultId)?.get(path)?.type === 'folder';
    await this.treeChanged(vaultId, path, st);
    // M-1: a folder the tree knows reported as such (native watcher) – replaced from outside ("mv A out && mv B A",
    // Finder "Replace"); the system reports only the folder. Its contents are compared with the tree.
    if (st.type === 'folder' && knownFolder && event === 'addDir') await this.reconcileFolder(vaultId, path);
    if (st.type !== 'file' || !isTextFile(path)) return;

    const id = this.fileId(vaultId, path);
    const name = fileDocName(vaultId, id);
    if (isTooLargeText(st)) {
      // Grown too large to edit outside the server (V1-03): no merge into an open document (it is closed), its beginning
      // indexed only. The text before stays in the history (the last versions).
      const mark = this.indexer.mark();
      await this.dropLiveDocument(vaultId, id);
      await this.indexLarge(vaultId, path, st, mark);
      return;
    }
    const first = await this.fsx.readText(vaultId, path);
    if (first === null) return;
    if (this.lastWritten.get(abs) === sha1(first)) return; // our own write
    // The event may belong to an older write of ours while a newer one is being stored right now (it set
    // lastWritten already): after our writes of this document, decide on what is on disk now – otherwise the stale
    // content would be merged back and undo the newer change.
    // Q-207: in the chain of the document's stores, not only after the current one. A store running beside the merge
    // (during its awaits) wrote the file, and the merge then set the file it had read as the base: the next store
    // took its own write for an external change (version "Externe Änderung" with typed text, merged twice).
    let mark = 0; // before reading: a store indexed meanwhile with a later state keeps it (Q-207)
    const content = await this.inStoreChain(name, async () => {
      mark = this.indexer.mark();
      const content = await this.fsx.readText(vaultId, path);
      if (content === null || this.lastWritten.get(abs) === sha1(content)) return null;
      this.lastWritten.delete(abs);
      const doc = this.hocuspocus.documents.get(name);
      // While the document is loading, the next store merges what is on disk (persistNow compares with the base).
      if (doc && !doc.isLoading) await this.mergeExternal(name, doc, vaultId, id, path, content);
      else if (isMarkdown(path)) await this.snapshot(vaultId, id, path, content, 'Externe Änderung', true);
      return content;
    });
    if (content === null) return;
    // `st` was taken before reading: a later change shows as another stamp, indexed again after a restart (Q-198).
    // A large note at most every so often, like when it is stored (Q-207).
    await this.indexStored(vaultId, id, path, content, st, mark);
  }

  /** Whether the tree holds `path` or something below it. */
  private treeHolds(vaultId: string, path: string): boolean {
    const tree = this.trees.get(vaultId);
    if (!tree) return false;
    if (tree.has(path)) return true;
    for (const p of tree.keys()) if (p.startsWith(path + '/')) return true;
    return false;
  }

  /**
   * Compares a folder's contents on disk ('' = the whole vault) with the tree, for events the system reports only as
   * the folder (M-1: folder replaced from outside) or lost (K-5: overflow). Entries gone count as external deletes
   * (open documents are closed after the grace period), new ones as added, files with another size or mtime as changed.
   */
  private async reconcileFolder(vaultId: string, folder: string) {
    const tree = this.trees.get(vaultId);
    if (!tree) return;
    const entries = await this.fsx.list(vaultId, folder).catch(() => null);
    if (!entries) return;
    const onDisk = new Set(entries.map((e) => e.path));
    const abs = (p: string) => this.fsx.resolve(vaultId, p)[1];
    for (const p of [...tree.keys()]) {
      if ((folder && !p.startsWith(folder + '/')) || onDisk.has(p) || !tree.has(p)) continue;
      await this.onExternalChange('unlink', abs(p));
    }
    for (const e of entries) {
      const known = tree.get(e.path);
      if (known && known.type === e.type && (e.type === 'folder' || (known.size === e.size && known.mtime === e.mtime))) continue;
      await this.onExternalChange(e.type === 'folder' ? 'addDir' : 'change', abs(e.path));
    }
  }

  /**
   * A file or folder was deleted (or renamed: unlink + add) outside the server. After a short grace period – editors
   * that save by delete + recreate bring it back right away – its registry rows and CRDT state are dropped like
   * deleteEntry does, and open editors are closed. Otherwise the still loaded document would write the old file
   * again on its next store, flush or shutdown.
   */
  private scheduleExternalDelete(vaultId: string, path: string) {
    const key = vaultId + '\0' + path;
    const prev = this.pendingDeletes.get(key);
    if (prev) clearTimeout(prev.timer);
    const entry = {
      timer: null as unknown as NodeJS.Timeout,
      run: async () => {
        if (this.pendingDeletes.get(key) !== entry) return;
        this.pendingDeletes.delete(key);
        clearTimeout(entry.timer);
        await this.dropExternallyDeleted(vaultId, path);
      },
    };
    entry.timer = setTimeout(() => void entry.run().catch((e) => this.log('external delete failed', { vaultId, path, error: String(e) })), this.opts.externalDeleteGraceMs ?? 500);
    entry.timer.unref?.();
    this.pendingDeletes.set(key, entry);
  }

  private async dropExternallyDeleted(vaultId: string, path: string) {
    if (!this.vaults.exists(vaultId)) return;
    if (await this.fsx.stat(vaultId, path)) return; // back again (delete + recreate)
    const files = this.filesUnder(vaultId, path);
    if (!files.length) return;
    const protectedRead = this.protections.lockChecker(vaultId, null, 'read');
    for (const f of files) {
      const name = fileDocName(vaultId, f.id);
      // Changes not stored yet (made shortly before or after the file vanished) are written now, so the note comes back
      // with them instead of losing them; an unchanged document writes nothing (safety net in persistNow). Without
      // this it would depend on the store debounce whether such changes end up on disk or only in the history.
      const doc = this.hocuspocus.documents.get(name);
      if (doc && !doc.isLoading) await this.persist(name, doc);
      else await this.persistChains.get(name);
      if (await this.fsx.stat(vaultId, f.path)) continue; // back (written above, or re-created outside)
      // History: the last live state shows up under "deleted files" (read-protected notes keep none; dropFileState
      // removes their older versions, S-59).
      if (!protectedRead(f.path)) await this.snapshotBeforeDelete(vaultId, f.id, f.path);
      if (await this.fsx.stat(vaultId, f.path)) continue;
      if (this.pathOfFile(vaultId, f.id) !== f.path) continue; // moved or dropped meanwhile
      // Edits that arrived during the waits above: keep the note, its next store writes it back.
      const live = this.hocuspocus.documents.get(name);
      const last = this.lastPersisted.get(name);
      if (live && !live.isLoading && last !== undefined && last !== sha1(live.getText('content').toString())) continue;
      this.closeDocument(name);
      this.lastPersisted.delete(name);
      this.persistedText.delete(name);
      this.lastWritten.delete(this.fsx.resolve(vaultId, f.path)[1]);
      this.dropFileState(vaultId, f.path, protectedRead);
    }
  }

  async close() {
    await this.watcher?.close();
    this.watcher = null;
    // External deletes still in their grace period are applied now (the flush below must not write them back).
    await Promise.all([...this.pendingDeletes.values()].map((p) => p.run().catch((e) => this.log('external delete failed', String(e)))));
    this.hocuspocus.flushPendingStores();
    await this.flush();
    await Promise.all([...this.persistChains.values()]);
    // Still failing at shutdown: the latest state goes into the history (the next start loads the file on disk).
    for (const name of this.failedStores) {
      const doc = this.hocuspocus.documents.get(name);
      if (doc) await this.backupFailed(name, doc, true, true).catch((e) => this.log('backup failed', { name, error: String(e) }));
    }
    if (this.retryTimer) clearInterval(this.retryTimer);
    this.retryTimer = null;
    // Large notes not indexed since their last store: their stamp is older than the file, the next start indexes them.
    for (const big of this.bigIndexed.values()) if (big.timer) clearTimeout(big.timer);
    await Promise.all([...this.bigIndexed.values()].map((big) => big.running));
    this.bigIndexed.clear();
    this.hocuspocus.closeConnections();
  }
}

export type { UserDTO };
