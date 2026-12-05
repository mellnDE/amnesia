import * as Y from 'yjs';
import { HocuspocusProvider, HocuspocusProviderWebsocket, WebSocketStatus } from '@hocuspocus/provider';
import { IndexeddbPersistence } from 'y-indexeddb';
import { fileDocName, resolveVaultSettings, treeDocName, type TreeEntry, type UserDTO, type VaultSettings, type VaultTables, t } from '@vault/shared';
import { api } from './connection';
import { toast } from './store';
import { colorFor } from './util';

/** Re-runs authentication and sync for a provider whose document the server closed. */
async function reauthenticate(p: HocuspocusProvider) {
  await p.sendToken();
  p.startSync();
  // Re-announce our presence to the other clients.
  const state = p.awareness?.getLocalState();
  if (state) p.awareness!.setLocalState({ ...state });
}

export type ConnectionStatus = 'connecting' | 'connected' | 'offline';

/**
 * Token of the realtime connection. With the session cookie it names the user this window belongs to
 * (`cookie:<userId>`): signed in as someone else in another tab, the cookie changed under this window – the server
 * refuses instead of taking this window's offline edits as the other user's (Q-66).
 */
export function syncToken(userId: string): string {
  const t = api.syncToken;
  return t === 'cookie' ? `cookie:${userId}` : t;
}

/** Hocuspocus message type of the server's answer to an update ("applied" 1 or "refused" 0). */
const SYNC_STATUS = 8;

/**
 * True for the server's "update not applied" answer (Hocuspocus: read-only connection got a change). Message layout:
 * varString document name, varUint type, varInt applied (0 → one byte 0x00).
 */
export function isRefusedSync(data: ArrayBuffer | Uint8Array): boolean {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  let pos = 0;
  const varUint = () => {
    let n = 0;
    for (let shift = 0; pos < bytes.length; shift += 7) {
      const b = bytes[pos++];
      n += (b & 0x7f) * 2 ** shift;
      if (b < 0x80) return n;
    }
    return -1;
  };
  const nameLength = varUint();
  if (nameLength < 0) return false;
  pos += nameLength;
  if (pos >= bytes.length || varUint() !== SYNC_STATUS) return false;
  return pos < bytes.length && bytes[pos] === 0;
}

type Listener = () => void;

export interface PresenceUser {
  clientId: number;
  userId: string;
  name: string;
  color: string;
  file: string | null;
  avatarVersion: number;
}

/** This server (origin) – the offline copies and their lists are per server (desktop app: several profiles). */
const serverOrigin = () => api.baseUrl || location.origin;

/** Ids are base64url (users, vaults, files); doc names "<vault>/<file>". */
const ID = '[A-Za-z0-9_-]+';
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Name of the offline copy of a document: per server and per user (Q-66) – `vault:<origin>|<userId>|<vault>/<file>`.
 * "|" occurs in no origin, so `https://nas` and `https://nas:8443` never mix. Before 2.18.2 the name was per server
 * only (`vault:<origin>:<vault>/<file>`): the next user of the browser loaded the edits of the previous one and sent them
 * under their own name.
 */
export const cacheName = (userId: string, docName: string) => `vault:${serverOrigin()}|${userId}|${docName}`;

/**
 * Owner of an offline copy of this server: the user id, null for a copy from before 2.18.2 (no user in the name),
 * undefined for a database that is no copy of this server. Both forms are matched exactly (ids in their format), so a
 * copy of another port of the same host is never taken for one of this server.
 */
export function cacheOwner(name: string): { user: string | null; doc: string } | undefined {
  const origin = escapeRe(serverOrigin());
  const now = new RegExp(`^vault:${origin}\\|(${ID})\\|(${ID}/${ID})$`).exec(name);
  if (now) return { user: now[1], doc: now[2] };
  const old = new RegExp(`^vault:${origin}:(${ID}/${ID})$`).exec(name);
  return old ? { user: null, doc: old[1] } : undefined;
}

async function cacheDatabases(): Promise<string[]> {
  try {
    const dbs = (await indexedDB.databases?.()) ?? [];
    return dbs.map((d) => d.name ?? '').filter((n) => cacheOwner(n) !== undefined);
  } catch {
    // No IndexedDB (private mode) or no databases(): nothing to delete that we know of.
    return [];
  }
}

function deleteDatabase(name: string): Promise<void> {
  return new Promise<void>((resolve) => {
    try {
      // Blocked: deleted as soon as the last open copy closes (the workspace is being left).
      const r = indexedDB.deleteDatabase(name);
      r.onsuccess = r.onerror = r.onblocked = () => resolve();
    } catch {
      resolve();
    }
  });
}

/**
 * Deletes the offline copies of this user's notes on this server in this browser (logout, Q-10; session ended, Q-66),
 * and those from before 2.18.2 (they belong to nobody in particular): a shared computer keeps no note contents –
 * unlocked read-protected ones included – for the next user. Doc names in `keep` stay (unsynced offline edits the
 * same user can still send after logging in again). Unsynced offline edits of the others go with them.
 */
export async function clearOfflineCache(userId: string, keep: Iterable<string> = []): Promise<void> {
  const kept = new Set(keep);
  const names = (await cacheDatabases()).filter((n) => {
    const o = cacheOwner(n)!;
    return o.user === null || (o.user === userId && !kept.has(o.doc));
  });
  await Promise.all(names.map(deleteDatabase));
}

/**
 * When `userId` signs in (Q-66): the offline copies of other users of this server and those from before 2.18.2 are
 * deleted – never sent under this user's name. Their lists of unsynced notes go too. Returns how many of this user's
 * unsynced notes only had a copy from before 2.18.2 (now dropped: a hint).
 */
export async function dropForeignCaches(userId: string): Promise<number> {
  const names = await cacheDatabases();
  const own = new Set(names.map((n) => cacheOwner(n)!).filter((o) => o.user === userId).map((o) => o.doc));
  const legacy = new Set(names.map((n) => cacheOwner(n)!).filter((o) => o.user === null).map((o) => o.doc));
  await Promise.all(names.filter((n) => cacheOwner(n)!.user !== userId).map(deleteDatabase));
  // Other users' lists point at copies that are gone now.
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) keys.push(localStorage.key(i) ?? '');
    const mine = unsyncedKey(userId);
    const server = unsyncedKey('');
    // This server's lists of others, and the lists without a server (development builds of 2.18.2 before Q-66).
    for (const k of keys) if (k !== mine && (k.startsWith(server) || k.startsWith('vault.unsynced@'))) localStorage.removeItem(k);
  } catch {
    /* storage blocked or not enumerable */
  }
  let lost = 0;
  for (const doc of readUnsynced(userId)) {
    if (own.has(doc) || !legacy.has(doc)) continue;
    lost++;
    setUnsynced(userId, doc, false);
  }
  return lost;
}

/**
 * The session ended without logging out (401: expired, revoked, new password elsewhere – Q-66). The copies of notes
 * with unsynced edits stay for the same user's next sign-in (another user's sign-in deletes them); all other copies of
 * this user are deleted now. Returns the number of notes with unsynced edits.
 */
export async function sessionEnded(userId: string): Promise<number> {
  const pending = readUnsynced(userId);
  await clearOfflineCache(userId, pending);
  return pending.length;
}

/**
 * Notes with local changes the server has not confirmed yet, per user and browser (doc names "vault/file"): logging
 * out deletes the offline cache, so it asks first while this list is not empty. Set on a local change, cleared when
 * the provider has no unconfirmed changes left.
 */
const unsyncedKey = (userId: string) => `vault.unsynced:${serverOrigin()}@${userId}`;

function readUnsynced(userId: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(unsyncedKey(userId)) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function setUnsynced(userId: string, doc: string, on: boolean) {
  const list = new Set(readUnsynced(userId));
  if (list.has(doc) === on) return;
  if (on) list.add(doc);
  else list.delete(doc);
  try {
    if (list.size) localStorage.setItem(unsyncedKey(userId), JSON.stringify([...list]));
    else localStorage.removeItem(unsyncedKey(userId));
  } catch {
    /* storage blocked: logout cannot warn */
  }
}

/**
 * After signing in again (Q-66): opens the notes with offline edits of this user briefly, so they reach the server –
 * otherwise they would wait until each note is opened. Ends when all are confirmed, refused or after `timeout` ms.
 * Returns how many are still unsynced.
 */
export async function flushUnsynced(user: UserDTO, timeout = 20_000): Promise<number> {
  const byVault = new Map<string, string[]>();
  for (const doc of readUnsynced(user.id)) {
    const [vaultId, fileId] = doc.split('/');
    if (vaultId && fileId) byVault.set(vaultId, [...(byVault.get(vaultId) ?? []), fileId]);
  }
  await Promise.all(
    [...byVault].map(async ([vaultId, files]) => {
      const sync = new VaultSync(vaultId, user);
      const handles = files.map((f) => sync.acquire(f));
      const open = () => readUnsynced(user.id).filter((d) => files.some((f) => d === fileDocName(vaultId, f)));
      const until = Date.now() + timeout;
      while (Date.now() < until && open().length && !handles.every((h) => h.error || h.discarded)) await new Promise((r) => setTimeout(r, 200));
      sync.destroy();
    }),
  );
  return readUnsynced(user.id).length;
}

/** How many notes of this user hold local changes not yet on the server. */
export function unsyncedNotes(userId: string): number {
  return readUnsynced(userId).length;
}

/** After logging out (the offline cache is gone). */
export function forgetUnsynced(userId: string) {
  try {
    localStorage.removeItem(unsyncedKey(userId));
  } catch {
    /* ignore */
  }
}

/**
 * Text for the server's refusal of a document (Q-111). Hocuspocus sends codes like "permission-denied" (the server's
 * own reason only when it sets one) – never shown raw.
 */
export function refusalText(reason: string | undefined | null): string {
  switch (reason) {
    case 'Nicht angemeldet':
      return t('Nicht angemeldet');
    case 'Datei nicht gefunden':
      return t('Datei nicht gefunden');
    case 'Mit einem anderen Konto angemeldet':
      return t('Mit einem anderen Konto angemeldet');
    case 'Gesperrt':
      return t('Gesperrt');
    default:
      return t('Keine Berechtigung');
  }
}

/** Open copies per doc name in this tab, and other tabs of this browser: a discarded copy is discarded everywhere. */
const openHandles = new Map<string, Set<DocHandle>>();
/** Vault connections of this tab (other tabs announce protection changes, S-66). */
const vaultSyncs = new Set<VaultSync>();
const tabs: BroadcastChannel | null = (() => {
  try {
    const c = new BroadcastChannel('vault-sync');
    c.onmessage = (e: MessageEvent<{ discard?: string; protections?: string }>) => {
      const name = e.data?.discard;
      if (typeof name === 'string') for (const h of openHandles.get(name) ?? []) h.discardLocal(false);
      const vault = e.data?.protections;
      if (typeof vault === 'string') for (const s of vaultSyncs) if (s.vaultId === vault) s.protectionsChangedElsewhere();
    };
    return c;
  } catch {
    return null;
  }
})();

/** Key in the offline copy (y-indexeddb custom store): the note was synced with the server at least once. */
const LOADED_MARK = 'vault.loaded';

/**
 * How long a note's connection waits for its offline copy to be read (Q-155, M-1): attached after it, the copy goes
 * to the server in SyncStep2, which a read-only connection checks for content the server lacks. Afterwards the copy
 * would go as an update, refused by a read-only connection whatever it holds. Reading IndexedDB takes 5–50 ms.
 */
const CACHE_WAIT_MS = 1_000;

/**
 * Settles when the offline copy cannot be opened: y-indexeddb's `whenSynced` then never does (only its internal open
 * promise `_db` rejects). Null when that is not to be seen.
 */
function cacheOpenFailed(idb: unknown): Promise<void> | null {
  const open = (idb as { _db?: Promise<unknown> } | null)?._db;
  if (!open || typeof open.then !== 'function') return null;
  return open.then(
    () => new Promise<void>(() => {}),
    () => undefined,
  );
}

/**
 * Whether a failed save of a note is news (2.18.3, Q-180): not when this window reported it already, nor when another
 * window of the same note does.
 */
export function saveErrorIsNew(was: string | null, message: string | null, sameNote: Iterable<{ saveError: string | null }>): boolean {
  if (was || !message) return false;
  for (const h of sameNote) if (h.saveError) return false;
  return true;
}

/** One realtime document (a text file) with offline cache and automatic re-authentication. */
export class DocHandle {
  readonly doc = new Y.Doc();
  readonly text = this.doc.getText('content');
  provider!: HocuspocusProvider;
  readOnly = false;
  synced = false;
  error: string | null = null;
  /** The server could not store this note (Q-65, stateless "persist-error"); null once a store worked again. */
  saveError: string | null = null;
  /**
   * The offline copy holds this note (loaded from the server before): true/false once the cache was read, null
   * before. Without it, offline, the note is not available – shown read-only instead of empty and editable (Q-71 d).
   */
  cached: boolean | null = null;
  refs = 0;
  private idb: IndexeddbPersistence | null = null;
  private listeners = new Set<Listener>();
  private recreateTimer: ReturnType<typeof setTimeout> | null = null;
  private destroyed = false;

  constructor(
    private sync: VaultSync,
    readonly fileId: string,
  ) {
    try {
      // Offline cache (per user, Q-66): content is available instantly and edits made offline are merged on reconnect.
      this.idb = new IndexeddbPersistence(cacheName(sync.user.id, fileDocName(sync.vaultId, fileId)), this.doc);
    } catch {
      this.idb = null;
    }
    this.docName = fileDocName(sync.vaultId, fileId);
    this.readCacheState();
    this.pending = readUnsynced(sync.user.id).includes(this.docName);
    let open = openHandles.get(this.docName);
    if (!open) openHandles.set(this.docName, (open = new Set()));
    open.add(this);
    this.doc.on('update', (_update: Uint8Array, origin: unknown) => {
      if (origin === this.provider || origin === this.idb) return;
      // A local change while read-only can never be saved: the server refuses it (Q-12).
      if (this.readOnly) return this.discardLocal();
      if (!this.pending) {
        this.pending = true;
        setUnsynced(this.sync.user.id, this.docName, true);
      }
    });
    this.createProvider();
  }

  private readonly docName: string;
  /** In the list of unconfirmed local changes (unsyncedNotes). */
  private pending: boolean;

  /** True once refused local changes made this document unusable (see discardLocal). */
  discarded = false;
  /** Locked for reading meanwhile (S-66): not handed out again, destroyed once released. */
  forgotten = false;

  /**
   * The note was locked for reading (S-66, Q-110): this copy stops writing to the offline copy (VaultSync deletes it)
   * and is never handed out again – reopened after unlocking, the note loads from the server.
   */
  forget() {
    if (this.forgotten || this.destroyed) return;
    this.forgotten = true;
    const idb = this.idb;
    this.idb = null;
    void idb?.destroy()?.catch?.(() => {});
  }

  /**
   * Unlocked again while still held (S-66 – e.g. by an upload waiting to link into it): writes to an offline copy
   * again and, refused meanwhile, asks the server anew. A held copy stays the one copy of its file: callers release
   * by file id, two copies of one file could not tell whose release it is.
   */
  revive() {
    if (!this.forgotten || this.destroyed || this.discarded) return;
    this.forgotten = false;
    try {
      this.idb = new IndexeddbPersistence(cacheName(this.sync.user.id, this.docName), this.doc);
      if (this.synced) void this.idb.set?.(LOADED_MARK, 1)?.catch?.(() => {});
    } catch {
      this.idb = null;
    }
    this.retry();
    this.emit();
  }

  /** The server refused this document (e.g. still locked); after unlocking it is asked again (Q-111). */
  retry() {
    if (!this.error || this.discarded || this.forgotten || this.destroyed) return;
    this.error = null;
    this.emit();
    void reauthenticate(this.provider).catch(() => {});
  }

  /**
   * The server refused a local change (read-only: write protection, reader – Q-12). The change can not be taken back in
   * a CRDT; kept, it would stay in the offline cache and be written silently once the note is unlocked. So this copy
   * stops syncing for good and the cache is deleted; reopening the note loads it from the server again.
   */
  discardLocal(tell = true) {
    if (this.discarded || this.destroyed) return;
    // Other tabs drop their copy of this note too (they keep the cache open, and may hold the change as well).
    if (tell) tabs?.postMessage({ discard: this.docName });
    this.discarded = true;
    this.pending = false;
    setUnsynced(this.sync.user.id, this.docName, false);
    this.readOnly = true;
    this.error = t('Änderungen ohne Schreibrecht wurden verworfen – bitte die Notiz schließen und neu öffnen.');
    this.provider.destroy();
    const idb = this.idb;
    this.idb = null;
    void idb?.clearData().catch(() => {});
    this.emit();
  }

  get awareness() {
    return this.provider.awareness!;
  }

  /** Content to show and edit: synced with the server, or from the offline copy of an earlier visit (Q-71 d). */
  get loaded(): boolean {
    return this.synced || this.cached === true;
  }

  /**
   * Offline and never loaded here (no offline copy): nothing to show, and text typed now would be merged blindly into
   * the server's later (Q-71 d) – read-only with a hint until the first sync. Connected (sync on its way) it stays
   * editable as before. Not synced and refused by the server (error) as well.
   */
  get unavailable(): boolean {
    if (this.synced || this.discarded) return false;
    // Refused by the server (locked, gone, other account): typing would go nowhere.
    if (this.error) return true;
    return this.cached === false && this.sync.status !== 'connected';
  }

  /** The connection status changed (VaultSync): `unavailable` may have changed. */
  statusChanged() {
    this.emit();
  }

  /** Whether the offline copy holds this note: the mark set after a sync, or (copies before 2.18.2) any content. */
  private readCacheState() {
    const idb = this.idb as (IndexeddbPersistence & Partial<Pick<IndexeddbPersistence, 'whenSynced' | 'get'>>) | null;
    if (!idb?.whenSynced || !idb.get) {
      this.cached = false;
      return;
    }
    const settle = (cached: boolean) => {
      if (this.destroyed || this.cached !== null) return;
      this.cached = cached;
      this.emit();
    };
    void idb.whenSynced
      .then(async () => !!(await idb.get!(LOADED_MARK)) || this.doc.store.clients.size > 0)
      .catch(() => false)
      .then(settle);
    // whenSynced never settles when the database cannot be opened (K-1).
    cacheOpenFailed(idb)?.then(() => settle(false));
  }

  /** The offline copy is in the document (or there is none, or reading it failed). */
  private cacheRead = false;

  /** Confirmed by the server with the offline copy in the document: no unsynced changes any more. */
  private settlePending() {
    if (!this.pending || this.discarded || !this.synced || this.provider.hasUnsyncedChanges) return;
    this.pending = false;
    setUnsynced(this.sync.user.id, this.docName, false);
  }

  /**
   * Attaches the provider once the offline copy is read, at the latest after CACHE_WAIT_MS (Q-155, M-1): the copy is
   * then part of SyncStep2. Until then nothing is sent (a provider not attached sends nothing); the copy shows at once.
   */
  private attachAfterCache(p: HocuspocusProvider) {
    const idb = this.idb as (IndexeddbPersistence & Partial<Pick<IndexeddbPersistence, 'whenSynced'>>) | null;
    let attached = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attach = () => {
      if (attached || this.destroyed || this.discarded || p !== this.provider) return;
      attached = true;
      clearTimeout(timer);
      p.attach();
    };
    if (!idb?.whenSynced) {
      this.cacheRead = true;
      return attach();
    }
    timer = setTimeout(attach, CACHE_WAIT_MS);
    const read = () => {
      if (this.cacheRead) return;
      this.cacheRead = true;
      attach();
      if (!this.destroyed) this.settlePending();
    };
    void idb.whenSynced.then(read, read);
    // Not to be opened (private mode of older browsers, storage error): there is no copy to wait for.
    cacheOpenFailed(idb)?.then(read);
  }

  private createProvider() {
    if (this.provider) return;
    const p = new HocuspocusProvider({
      websocketProvider: this.sync.socket,
      name: fileDocName(this.sync.vaultId, this.fileId),
      document: this.doc,
      token: syncToken(this.sync.user.id),
      onAuthenticated: ({ scope }) => {
        this.readOnly = scope === 'readonly';
        this.error = null;
        // A new connection: the server tells again if storing still fails (Q-65).
        this.setSaveError(null);
        this.emit();
      },
      onAuthenticationFailed: ({ reason }) => {
        // Translated, never the protocol's code (Q-111).
        this.error = refusalText(reason);
        this.emit();
        // Maybe locked meanwhile (unlock run out, moved under a lock): the workspace checks at once (S-66).
        this.sync.refused();
      },
      onSynced: () => {
        this.synced = true;
        // Marks the offline copy as holding this note (opened offline next time: Q-71 d).
        void this.idb?.set?.(LOADED_MARK, 1)?.catch?.(() => {});
        this.emit();
      },
      onStateless: ({ payload }) => {
        // The server could not store the note (Q-65): {"type":"persist-error","message":<German i18n key>} / "persist-ok".
        let m: { type?: unknown; message?: unknown };
        try {
          m = JSON.parse(payload);
        } catch {
          return;
        }
        if (m?.type === 'persist-error') this.setSaveError(t(typeof m.message === 'string' && m.message ? m.message : 'Speichern fehlgeschlagen'));
        else if (m?.type === 'persist-ok') this.setSaveError(null);
      },
      onClose: () => {
        // A close while the socket stays open means the server closed this document
        // (e.g. permissions changed) → re-authenticate the same provider. (Destroying it would
        // send a Close for the same document name and could tear down the new connection.)
        if (this.destroyed) return;
        if (this.recreateTimer) clearTimeout(this.recreateTimer);
        this.recreateTimer = setTimeout(() => {
          if (this.destroyed || this.sync.socket.status !== WebSocketStatus.Connected) return;
          void reauthenticate(this.provider);
        }, 300);
      },
    });
    // Before the answer is applied: an update the server refused (e.g. from the cache, or made before the read-only
    // scope was known) must not be sent again after unlocking.
    p.on('unsyncedChanges', ({ number }: { number: number }) => {
      // Confirmed before the offline copy was read: its edits were not in it yet (M-1).
      if (number === 0 && this.cacheRead) this.settlePending();
    });
    p.on('message', ({ event }: { event: MessageEvent }) => {
      if (!(event.data instanceof ArrayBuffer || event.data instanceof Uint8Array ? isRefusedSync(event.data) : false)) return;
      // Only own changes are dropped (typed here, or offline edits on the list): the provider also sends what the
      // offline copy loads after connecting, and a read-only connection refuses every update – even content the server
      // has. Taken for a change, a reader lost the live note on reloading without typing (Q-155).
      if (this.pending) this.discardLocal();
    });
    const u = this.sync.user;
    p.setAwarenessField('user', { id: u.id, name: u.displayName, color: colorFor(u.id), colorLight: colorFor(u.id) + '33', avatarVersion: u.avatarVersion });
    this.provider = p;
    this.attachAfterCache(p);
  }

  private setSaveError(message: string | null) {
    if (message === this.saveError) return;
    // One notice per failure of a note, not one per window of it (Q-180); the same text on screen is merged by toast().
    const first = saveErrorIsNew(this.saveError, message, [...(openHandles.get(this.docName) ?? [])].filter((h) => h !== this));
    this.saveError = message;
    this.sync.saveErrorChanged(this, first);
    this.emit();
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit() {
    for (const l of this.listeners) l();
  }

  destroy() {
    this.destroyed = true;
    if (this.saveError) {
      this.saveError = null;
      this.sync.saveErrorChanged(this, false);
    }
    openHandles.get(this.docName)?.delete(this);
    if (!openHandles.get(this.docName)?.size) openHandles.delete(this.docName);
    if (this.recreateTimer) clearTimeout(this.recreateTimer);
    // A discarded copy has no provider any more (discardLocal).
    if (!this.discarded) this.provider.destroy();
    void this.idb?.destroy();
    this.doc.destroy();
    this.listeners.clear();
  }
}

/**
 * Realtime connection of one vault: a single multiplexed WebSocket carrying the
 * read-only file tree document plus one document per open note.
 */
export class VaultSync {
  readonly socket: HocuspocusProviderWebsocket;
  /**
   * The tree document shown. After a reconnect the server may have rebuilt it with new Yjs items (unloaded while no
   * client was connected, restarted): merged with the old copy, entries deleted or renamed meanwhile would stay as
   * ghosts (Q-68). So every reconnect syncs into a fresh document, and this one is replaced once that is in sync.
   */
  treeDoc!: Y.Doc;
  entries!: Y.Map<TreeEntry>;
  /** Custom file order (.vault/order.json): folder → names. */
  order!: Y.Map<string[]>;
  /** Vault configuration (.vault/): 'settings', active 'snippets', 'typesVersion'. */
  config!: Y.Map<unknown>;
  /** Column widths of Markdown tables (2.32): note path → table key → widths. */
  tables!: Y.Map<Record<string, (number | null)[]>>;
  treeProvider!: HocuspocusProvider;
  /** The current tree provider has synced (a renewed one starts unsynced; `treeSynced` stays: there is a tree). */
  private treeCurrent = false;
  /** Open notes the server could not store (Q-65). */
  private saveErrors = new Set<DocHandle>();
  private accessListeners = new Set<Listener>();
  private destroyed = false;
  status: ConnectionStatus = 'connecting';
  treeSynced = false;
  private docs = new Map<string, DocHandle>();
  private listeners = new Set<Listener>();
  private releaseTimers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    readonly vaultId: string,
    readonly user: UserDTO,
  ) {
    this.socket = new HocuspocusProviderWebsocket({
      url: api.syncUrl,
      onStatus: ({ status }) => {
        this.status = status === WebSocketStatus.Connected ? 'connected' : status === WebSocketStatus.Connecting ? 'connecting' : 'offline';
        // Connection lost: the next sync goes into a fresh tree document (Q-68). Renewed while offline, the old
        // provider's close message never reaches a connection, the new one authenticates once the socket is open.
        if (status === WebSocketStatus.Disconnected && this.treeCurrent && !this.destroyed) this.renewTree();
        for (const h of this.docs.values()) h.statusChanged();
        this.emit();
      },
    });
    this.showTree(new Y.Doc());
    this.treeProvider = this.createTreeProvider(this.treeDoc);
    this.setActiveFile(null);
    vaultSyncs.add(this);
  }

  private protectionListeners = new Set<Listener>();

  /** Another tab of this browser locked or unlocked a protection of this vault (same session, S-66). */
  onProtectionsChanged(fn: Listener): () => void {
    this.protectionListeners.add(fn);
    return () => this.protectionListeners.delete(fn);
  }

  /** Tells the other tabs that this session's protections changed (lock, unlock). */
  announceProtections() {
    tabs?.postMessage({ protections: this.vaultId });
  }

  /** Called for a message of another tab (see announceProtections). */
  protectionsChangedElsewhere() {
    if (this.destroyed) return;
    for (const l of this.protectionListeners) l();
  }

  /**
   * These files are locked for reading now (S-66, Q-110): their offline copies are deleted and the copies held here
   * dropped – released ones at once, open ones as soon as their view closes (the view shows the lock). The copy of a
   * note with unsynced edits stays (like at the end of a session, Q-66): sent once it is unlocked again.
   */
  async dropCopies(fileIds: Iterable<string>): Promise<void> {
    const pending = new Set(readUnsynced(this.user.id));
    const names: { id: string; epoch: number; name: string }[] = [];
    for (const id of new Set(fileIds)) {
      const doc = fileDocName(this.vaultId, id);
      const epoch = this.bumpLockEpoch(id);
      const h = this.docs.get(id);
      if (h) {
        h.forget();
        if (h.refs <= 0) this.dropHandle(id, h);
      }
      if (pending.has(doc)) continue;
      // The copy of this user, and one from before 2.18.2 (no user in the name).
      for (const name of [cacheName(this.user.id, doc), `vault:${serverOrigin()}:${doc}`]) names.push({ id, epoch, name });
    }
    if (!names.length) return;
    let existing: Set<string> | null = null;
    try {
      if (indexedDB.databases) existing = new Set((await indexedDB.databases()).map((d) => d.name ?? ''));
    } catch {
      existing = null;
    }
    // Freed again while the list was read (restoreCopies): the copy is the free note's now – a deletion queued behind
    // its open connection would take it later.
    const due = names.filter((n) => this.lockEpochs.get(n.id) === n.epoch && (!existing || existing.has(n.name)));
    await Promise.all(due.map((n) => deleteDatabase(n.name)));
  }

  /** Per file: bumped when it is locked (dropCopies) or freed (restoreCopies) – a deletion checks it is still due. */
  private lockEpochs = new Map<string, number>();
  private bumpLockEpoch(id: string): number {
    const e = (this.lockEpochs.get(id) ?? 0) + 1;
    this.lockEpochs.set(id, e);
    return e;
  }

  /** Unlocked again (S-66): copies still held write to an offline copy again (see DocHandle.revive). */
  restoreCopies(fileIds: Iterable<string>) {
    for (const id of fileIds) {
      this.bumpLockEpoch(id);
      this.docs.get(id)?.revive();
    }
  }

  private refusedListeners = new Set<Listener>();

  /** The server refused an open note (S-66: the workspace reloads the protections). */
  onRefused(fn: Listener): () => void {
    this.refusedListeners.add(fn);
    return () => this.refusedListeners.delete(fn);
  }

  /** Called by a note the server refused. */
  refused() {
    if (this.destroyed) return;
    for (const l of this.refusedListeners) l();
  }

  /** After unlocking: notes the server refused are asked for again (Q-111). */
  retryRefused() {
    for (const h of this.docs.values()) h.retry();
  }

  private dropHandle(fileId: string, h: DocHandle) {
    const timer = this.releaseTimers.get(fileId);
    if (timer) clearTimeout(timer);
    this.releaseTimers.delete(fileId);
    if (this.docs.get(fileId) === h) this.docs.delete(fileId);
    h.destroy();
  }

  /** Makes `doc` the tree shown (its maps observed). */
  private showTree(doc: Y.Doc) {
    this.treeDoc = doc;
    this.entries = doc.getMap<TreeEntry>('entries');
    this.order = doc.getMap<string[]>('order');
    this.config = doc.getMap<unknown>('config');
    this.tables = doc.getMap<Record<string, (number | null)[]>>('tables');
    this.tables.observe(() => this.emit());
    this.entries.observe(() => this.emit());
    this.order.observe(() => this.emit());
    this.config.observe(() => this.emit());
  }

  private createTreeProvider(doc: Y.Doc): HocuspocusProvider {
    const p: HocuspocusProvider = new HocuspocusProvider({
      websocketProvider: this.socket,
      name: treeDocName(this.vaultId),
      document: doc,
      token: syncToken(this.user.id),
      // An own address per provider (`name\0session`): a renewed provider never shares one with the old provider
      // (whose close message would end the new connection).
      sessionAwareness: true,
      onSynced: () => {
        if (p !== this.treeProvider || this.destroyed) return;
        // A fresh document in sync: it replaces the one shown (all at once – no empty tree in between).
        if (doc !== this.treeDoc) {
          const old = this.treeDoc;
          this.showTree(doc);
          old.destroy();
        }
        this.treeCurrent = true;
        this.treeSynced = true;
        this.emit();
      },
      onClose: () => {
        // The server closed the vault's documents: access was changed or revoked (or it is shutting down).
        setTimeout(() => {
          if (this.destroyed || p !== this.treeProvider || this.socket.status !== WebSocketStatus.Connected) return;
          // Fresh document as well: the server may have rebuilt the tree meanwhile.
          this.renewTree();
          for (const l of this.accessListeners) l();
        }, 300);
      },
    });
    p.attach();
    p.awareness?.on('change', () => this.emit());
    return p;
  }

  /** A new provider on a fresh tree document; the tree shown stays until that one is in sync (Q-68). */
  private renewTree() {
    const old = this.treeProvider;
    this.treeCurrent = false;
    this.treeProvider = this.createTreeProvider(new Y.Doc());
    old.destroy();
    this.setActiveFile(this.activeFile);
  }

  /** Called by an open note whose save state changed (Q-65): the status bar shows it, the first failure a notice. */
  saveErrorChanged(h: DocHandle, first: boolean) {
    if (h.saveError) this.saveErrors.add(h);
    else this.saveErrors.delete(h);
    if (first) toast(h.saveError!, 'error', 10_000);
    this.emit();
  }

  /** The message of a failed store of an open note, or null (status bar). */
  saveError(): string | null {
    for (const h of this.saveErrors) return h.saveError;
    return null;
  }

  /** Called when the server signals that this user's access to the vault changed. */
  onAccessChanged(fn: Listener): () => void {
    this.accessListeners.add(fn);
    return () => this.accessListeners.delete(fn);
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit() {
    for (const l of this.listeners) l();
  }

  tree(): TreeEntry[] {
    return [...this.entries.values()];
  }

  fileOrder(): Record<string, string[]> {
    return Object.fromEntries(this.order.entries());
  }

  /** Column widths of Markdown tables (.vault/tables.json, 2.32). */
  tableWidths(): VaultTables {
    return Object.fromEntries(this.tables.entries());
  }

  vaultSettings(): VaultSettings {
    return resolveVaultSettings(this.config.get('settings'));
  }

  vaultSnippets(): { name: string; css: string }[] {
    const v = this.config.get('snippets');
    return Array.isArray(v) ? v.filter((x) => x && typeof x.name === 'string' && typeof x.css === 'string') : [];
  }

  typesVersion(): number {
    return Number(this.config.get('typesVersion')) || 0;
  }

  /** Users currently connected to this vault (from the tree document's awareness). */
  presence(): PresenceUser[] {
    const out: PresenceUser[] = [];
    const states = this.treeProvider.awareness?.getStates() ?? new Map();
    for (const [clientId, s] of states) {
      const u = (s as any).user;
      if (u?.id) out.push({ clientId, userId: String(u.id), name: String(u.name ?? ''), color: String(u.color ?? ''), file: typeof u.file === 'string' ? u.file : null, avatarVersion: Number(u.avatarVersion) || 0 });
    }
    return out;
  }

  private activeFile: string | null = null;
  setActiveFile(path: string | null) {
    this.activeFile = path;
    const u = this.user;
    this.treeProvider.setAwarenessField('user', { id: u.id, name: u.displayName, color: colorFor(u.id), file: path, avatarVersion: u.avatarVersion });
  }

  acquire(fileId: string): DocHandle {
    const timer = this.releaseTimers.get(fileId);
    if (timer) {
      clearTimeout(timer);
      this.releaseTimers.delete(fileId);
    }
    let h = this.docs.get(fileId);
    // Not in use and refused by the server (opened while locked) or locked meanwhile: a fresh copy, authenticated anew
    // – the held one would show its refusal after unlocking (Q-111) or content of a locked note (S-66).
    if (h && h.refs <= 0 && (h.error || h.forgotten)) {
      this.dropHandle(fileId, h);
      h = undefined;
    }
    if (!h) {
      h = new DocHandle(this, fileId);
      this.docs.set(fileId, h);
    }
    h.refs++;
    return h;
  }

  release(fileId: string) {
    const h = this.docs.get(fileId);
    // A release without a matching acquire (called twice) changes nothing: the timer is already running.
    if (!h || h.refs <= 0) return;
    h.refs--;
    if (h.refs > 0) return;
    // Refused local changes, or locked for reading (S-66): gone at once, so reopening loads the note from the server.
    if (h.discarded || h.forgotten) {
      if (this.docs.get(fileId) === h) this.docs.delete(fileId);
      h.destroy();
      return;
    }
    // Keep briefly so switching tabs back and forth does not reconnect.
    const prev = this.releaseTimers.get(fileId);
    if (prev) clearTimeout(prev);
    this.releaseTimers.set(
      fileId,
      setTimeout(() => {
        this.releaseTimers.delete(fileId);
        // Only this handle, and only while still unused (never a newer handle of the same file).
        if (h.refs <= 0 && this.docs.get(fileId) === h) {
          h.destroy();
          this.docs.delete(fileId);
        }
      }, 30_000),
    );
  }

  /** Live text of an open document, if any (none of a note locked meanwhile, S-66). */
  liveText(fileId: string): string | null {
    const h = this.docs.get(fileId);
    return h?.synced && !h.forgotten ? h.text.toString() : null;
  }

  /** Text of an open note to rescue after it was deleted elsewhere (Q-71 e): only a loaded copy without errors. */
  rescueText(fileId: string): string | null {
    const h = this.docs.get(fileId);
    return h && h.synced && !h.error && !h.discarded && !h.forgotten ? h.text.toString() : null;
  }

  destroy() {
    this.destroyed = true;
    vaultSyncs.delete(this);
    this.protectionListeners.clear();
    this.refusedListeners.clear();
    this.saveErrors.clear();
    this.accessListeners.clear();
    for (const t of this.releaseTimers.values()) clearTimeout(t);
    for (const h of this.docs.values()) h.destroy();
    this.docs.clear();
    const pending = this.treeProvider.document;
    this.treeProvider.destroy();
    this.socket.destroy();
    this.treeDoc.destroy();
    if (pending !== this.treeDoc) pending.destroy();
    this.listeners.clear();
  }
}
