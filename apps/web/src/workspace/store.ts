import { createContext, useContext } from 'react';
import { requestTitleEdit } from './title-focus';
import type { JumpQuery } from '../lib/search-jump';
import { createStore, useStore, type StoreApi } from 'zustand';
import type { VaultPermissions } from '@vault/api-client';
import { createLinkResolver, pathForNewNote, type LinkResolver } from '@vault/markdown';
import { attachmentFolderFor, basename, dirname, extname, isMarkdown, isTextFile, joinPath, locale, noteTitle, resolveVaultSettings, uniquePath, type ProtectionDTO, type TreeEntry, type VaultDTO, type VaultSettings, type VaultTables, t as tr, tn } from '@vault/shared';
import { api } from '../lib/connection';
import { recallReadModes, rememberSpot } from './view-memory';
import { routeHref } from '../lib/router';
import { initialSidebars, leaveFor, loadRecent, remapHistory, remapRecent, saveRecent, saveSidebars, step, touchRecentList, type TabHistory } from './nav-history';
import { dismissToast, toast, toastError } from '../lib/store';
import { goneElsewhere, markDeletedHere, tellGone } from './gone-notice';
import { editableName, entryKind, linkWarning, newNameProblem, renameProblem, renameTarget } from './tree-rename';
import { filesInside, moveProblem, moveRefusal } from './tree-keys';
import { moveManyProblem, partialMessage, topLevelPaths } from './tree-select';
import { closeTabsWhere, moveTabIn, normalizePinned, setPinnedIn } from './tab-order';
import { isViewPath } from './view-tabs';
import { copyProblem, copySteps, foldPath, freePath, MAX_UPLOAD_BYTES, pastedFileName } from './paste-files';
import { expireUnlocks, lockState, lockTracker, readLockedIds } from './protection-state';
import { readUserItem, writeUserItem } from '../lib/user-storage';
import type { VaultSync } from '../lib/sync';
import type { AssetUrls } from '../lib/assets';
import { settingsNow } from '../lib/settings';
import { followVaultLink, linkTarget } from '../lib/vault-links';
import { applyTemplate, formatDate } from '../lib/date-format';
import { adjacentDailyNote, parseDailyName, todaysDailyNote } from './daily-nav';
import { timeZone } from '../lib/time';
import { confirm, prompt } from '../components/ui';

export interface Tab extends TabHistory {
  path: string;
  /** Stable file id for text files – survives renames by other users. */
  id?: string;
  /** Pinned (2.19): on the left, narrow; not closed by middle click or "Andere Tabs schließen", links open in a new tab. */
  pinned?: boolean;
}

export type ModalName = 'switcher' | 'palette' | 'search' | 'settings' | 'history' | 'export' | 'protect' | 'move' | 'template' | null;

/** Lock state of a path for the current session (derived from the vault's protections). */
export interface PathLock {
  /** Protections that apply (file itself or parent folders). */
  applying: ProtectionDTO[];
  /** Editing blocked until unlocked. */
  write: boolean;
  /** Reading blocked until unlocked. */
  read: boolean;
  /** The protection to unlock next (nearest locked one). */
  next: ProtectionDTO | null;
}

export interface WorkspaceState {
  vault: VaultDTO;
  perms: VaultPermissions;
  sync: VaultSync;
  assets: AssetUrls;
  entries: Map<string, TreeEntry>;
  files: string[];
  resolver: LinkResolver;
  tabs: Tab[];
  active: number;
  readMode: Record<string, boolean>;
  leftOpen: boolean;
  rightOpen: boolean;
  modal: ModalName;
  modalArg: string | null;
  /** Bumped on remote edits / saves to refresh backlinks etc. */
  contentVersion: number;
  /** Bumped only when cached asset URLs change (images finished loading), so typing pauses do not refresh tables. */
  assetVersion: number;
  /** Where the note scrolls to after opening: a heading, a line (0-based) or a search hit (selected). */
  scrollTarget: { path: string; heading?: string; line?: number; find?: JumpQuery; nonce: number } | null;
  protections: ProtectionDTO[];
  /** The list of protections came from the server once; before, the tree's markers count as locked (S-66). */
  protectionsLoaded: boolean;
  /** The first load of the protections failed (offline): marked notes show the lock, not "loading" (S-66). */
  protectionsFailed: boolean;
  /** Custom order per folder (.vault/order.json), shared by all members. */
  order: Record<string, string[]>;
  /** Column widths of Markdown tables (2.32, .vault/tables.json): note path → table key → widths. */
  tables: VaultTables;
  /** Vault configuration (.vault/settings.json), shared by all members. */
  vaultSettings: VaultSettings;
  /** Changes when the property types (.obsidian/types.json) changed elsewhere. */
  typesVersion: number;
  /** .base files shown as YAML source instead of the base view. */
  baseSource: Record<string, boolean>;
  /** Tabs closed in this session, the last one last ("Geschlossenen Tab wiederherstellen"). */
  closedTabs: { tab: Tab; index: number }[];
}

export interface WorkspaceActions {
  setOrder(order: Record<string, string[]>): void;
  setTables(tables: VaultTables): void;
  toggleBaseSource(path: string): void;
  setVaultConfig(settings: VaultSettings, typesVersion: number): void;
  setTree(entries: TreeEntry[]): void;
  activePath(): string | null;
  /** Opens a file; `url: 'replace'` when the address already shows it (browser back, deep link) – otherwise a new browser history entry. */
  openFile(path: string, opts?: { newTab?: boolean; heading?: string; line?: number; find?: JumpQuery; url?: 'replace' }): void;
  /** The address changed (browser back/forward, a pasted link): a step in the tab's history when it is the next one there. */
  followUrl(path: string, find?: JumpQuery): void;
  /** The file an address means (the path, or the file it was renamed to since that browser entry), null when gone. */
  urlTarget(path: string): string | null;
  /** Back/forward in the active tab's history (like Obsidian). */
  goBack(opts?: { url?: 'replace' }): void;
  goForward(opts?: { url?: 'replace' }): void;
  canGo(dir: 'back' | 'forward'): boolean;
  /** Opens the tab closed last again (with its history). */
  restoreTab(): void;
  /** Files opened recently in this vault (newest first; this user on this device). */
  recentFiles(): string[];
  closeTab(index: number): void;
  /** Closes several tabs at once – never pinned ones (2.19): the others, those right of `index`, or all. */
  closeTabs(which: 'others' | 'right' | 'all', index: number): void;
  /** Moves the tab at `from` to `to` (within the pinned tabs or within the others; 2.19). */
  moveTab(from: number, to: number): void;
  /** Pins or unpins the tab at `index` (2.19). */
  togglePin(index: number): void;
  setActive(index: number): void;
  followLink(target: string, opts?: { newTab?: boolean; heading?: string; from?: string }): Promise<void>;
  /** New note; without `folder` it goes where the vault setting "new notes" says. */
  createNote(folder?: string, name?: string, content?: string): Promise<string | null>;
  /** A file this client just created elsewhere (e.g. a new base): known at once, its tab survives until the tree has it. */
  adoptCreated(entry: TreeEntry): void;
  /** Folder for new notes according to the vault settings. */
  newNoteFolder(): string;
  createFolder(parent?: string): Promise<void>;
  rename(path: string): Promise<void>;
  /** Renames a file/folder to `name` (notes: without .md). Returns the path afterwards (the same when nothing changed), null when it failed. */
  renameTo(path: string, name: string): Promise<string | null>;
  move(path: string, targetFolder: string): Promise<void>;
  /** Moves several entries (2.19, multiple selection): checked as a whole first, then one by one; partial failures are reported. Returns the moved paths. */
  moveMany(paths: string[], targetFolder: string): Promise<string[]>;
  /** Deletes several entries after one confirmation, with one "Rückgängig" for all of them (2.19). */
  removeMany(paths: string[]): Promise<boolean>;
  /** Deletes after the confirmation the settings ask for (`confirm`: always, e.g. from the keyboard); from the trash it can be undone (Q-24). */
  remove(path: string, opts?: { confirm?: boolean }): Promise<boolean>;
  /** Uploads files into `folder`, or – for attachments of a note – where the vault settings say. */
  upload(files: File[], folder?: string, opts?: { notePath?: string }): Promise<string[]>;
  /** Paste into a folder of the file tree: upload clipboard files, or copy a vault entry copied with Mod+C (`path`). Returns the new file paths (empty on refusal or error). */
  pasteIntoFolder(folder: string, src: { files: File[] } | { path: string }): Promise<string[]>;
  /** Inserts a template (vault settings → templates folder) and returns the text, null if cancelled. */
  templateText(templatePath: string, title: string): Promise<string | null>;
  dailyNote(): Promise<void>;
  /** Opens the daily note before (-1) or after (+1) the open one, or today (Q-80); false when there is none. */
  dailyNoteStep(dir: -1 | 1): boolean;
  toggleReadMode(path?: string): void;
  isReadMode(path: string): boolean;
  setModal(m: ModalName, arg?: string | null): void;
  setLeft(open: boolean): void;
  setRight(open: boolean): void;
  bumpContent(): void;
  bumpAssets(): void;
  loadProtections(): Promise<void>;
  lockOf(path: string): PathLock;
  unlock(path: string): Promise<boolean>;
  lockAgain(): Promise<void>;
  /** A list of protections from the server (changed password, removed protection): applied and told to other tabs. */
  setProtections(list: ProtectionDTO[]): void;
  duplicate(path: string): Promise<void>;
}

export type WorkspaceStore = StoreApi<WorkspaceState & WorkspaceActions>;

const isMobile = () => typeof window !== 'undefined' && window.matchMedia('(max-width: 820px)').matches;

export { uniquePath };

/**
 * Text of the delete confirmation (Q-24): folders say how many files go with them; from the trash, content whose
 * read protection is deleted with it cannot be put back (the server never offers it again).
 */
export function deleteMessage(path: string, filesInFolder: number | null, permanent: boolean, protections: ProtectionDTO[]): string {
  const n = filesInFolder ?? 0;
  const main = permanent
    ? n
      ? tn(n, '„{path}“ und die Datei darin werden endgültig gelöscht. Notizen bleiben im Versionsverlauf unter „Gelöschte Dateien“.', '„{path}“ und die {n} Dateien darin werden endgültig gelöscht. Notizen bleiben im Versionsverlauf unter „Gelöschte Dateien“.', { path })
      : tr('„{path}“ wird endgültig gelöscht. Notizen bleiben im Versionsverlauf unter „Gelöschte Dateien“.', { path })
    : n
      ? tn(n, '„{path}“ und die Datei darin werden in den Papierkorb (.trash) des Vaults verschoben.', '„{path}“ und die {n} Dateien darin werden in den Papierkorb (.trash) des Vaults verschoben.', { path })
      : tr('„{path}“ wird in den Papierkorb (.trash) des Vaults verschoben.', { path });
  if (permanent) return main;
  // Compared like the server (case, Unicode form). A read protection on the entry itself seals all of it; below a
  // folder only the protected parts are trashed apart, the rest comes back (Q-113).
  const at = foldPath(path);
  const reads = protections.filter((p) => p.lockRead).map((p) => foldPath(p.path));
  if (reads.includes(at)) return `${main} ${filesInFolder === null ? tr('Die Notiz ist lesegeschützt und lässt sich danach nicht wiederherstellen.') : tr('Der Ordner ist lesegeschützt und lässt sich danach nicht wiederherstellen.')}`;
  if (reads.some((p) => p.startsWith(at + '/'))) return `${main} ${tr('Lesegeschützte Inhalte darin lassen sich danach nicht wiederherstellen, alles andere schon.')}`;
  return main;
}


/** Text of the confirmation for deleting several entries at once (2.19), like deleteMessage. */
export function deleteManyMessage(paths: string[], files: number, permanent: boolean, protections: ProtectionDTO[]): string {
  const n = paths.length;
  const main = permanent
    ? tn(n, '{n} Element ({files}) wird endgültig gelöscht. Notizen bleiben im Versionsverlauf unter „Gelöschte Dateien“.', '{n} Elemente ({files}) werden endgültig gelöscht. Notizen bleiben im Versionsverlauf unter „Gelöschte Dateien“.', { files: tn(files, '{n} Datei', '{n} Dateien') })
    : tn(n, '{n} Element ({files}) wird in den Papierkorb (.trash) des Vaults verschoben.', '{n} Elemente ({files}) werden in den Papierkorb (.trash) des Vaults verschoben.', { files: tn(files, '{n} Datei', '{n} Dateien') });
  if (permanent) return main;
  const reads = protections.filter((p) => p.lockRead).map((p) => foldPath(p.path));
  const hit = paths.some((p) => {
    const at = foldPath(p);
    return reads.some((r) => r === at || r.startsWith(at + '/'));
  });
  return hit ? `${main} ${tr('Lesegeschützte Inhalte darin lassen sich danach nicht wiederherstellen, alles andere schon.')}` : main;
}

/** "Zuletzt geöffnet" on the start page: opened notes are reported to the server (at most every 10 s per note). */
const recentReported = new Map<string, number>();
function reportRecent(vaultId: string, path: string) {
  if (!isMarkdown(path)) return;
  const key = `${vaultId}\n${path}`;
  const last = recentReported.get(key) ?? 0;
  if (Date.now() - last < 10_000) return;
  recentReported.set(key, Date.now());
  api.touchRecent(vaultId, path).catch(() => {});
}

/** "Weitermachen" on the start page: own edits are reported (at most every 30 s per note). */
const editReported = new Map<string, number>();
export function reportEdited(vaultId: string, path: string) {
  if (!isMarkdown(path)) return;
  const key = `${vaultId}\n${path}`;
  if (Date.now() - (editReported.get(key) ?? 0) < 30_000) return;
  editReported.set(key, Date.now());
  api.touchRecent(vaultId, path, true).catch(() => {});
}

/** The notice why the last rename failed (2.18.2, Q-95): it goes when the rename field is closed or tried again. */
let renameHint: number | null = null;
export function dismissRenameHint() {
  dismissToast(renameHint);
  renameHint = null;
}

export function createWorkspaceStore(init: Pick<WorkspaceState, 'vault' | 'perms' | 'sync' | 'assets'> & { course?: boolean }): WorkspaceStore {
  const saved = (() => {
    // 2.26 (T5): the course view keeps no tabs – the workspace's tabs stay as they were.
    if (init.course) return null;
    try {
      // Per user, not per browser (Q-10): tab titles name notes, protected ones too.
      return JSON.parse(readUserItem(`vault.tabs.${init.vault.id}`) ?? 'null') as { tabs: Tab[]; active: number } | null;
    } catch {
      return null;
    }
  })();

  /**
   * Files this client just created, until they show up in the realtime tree. The REST response can
   * arrive before the tree update; any sync event in between must not close the new file's tab.
   */
  const justCreated = new Map<string, number>();
  /** The first tree arrived (tabs restored from the last visit whose files are gone close without a notice). */
  let treeSeen = false;
  const markCreated = (path: string) => justCreated.set(path, Date.now() + 5000);
  /**
   * Renames and moves done here, until the tree has the new path (2.25.1): a tab whose file had no id yet (a note just
   * created and renamed right away from its title) follows the new name instead of closing as "deleted elsewhere".
   */
  const movedHere = new Map<string, { to: string; until: number }>();
  const markMoved = (from: string, to: string) => {
    movedHere.set(from, { to, until: Date.now() + 5000 });
    // A new file renamed before the tree had it: the new name is just as new.
    if (justCreated.has(from)) markCreated(to);
  };
  /** Where a path went by a rename or move done here (also inside a moved folder), null otherwise. */
  const movedTo = (path: string): string | null => {
    const m = movedHere.get(path);
    if (m) return m.to;
    for (const [p, x] of movedHere) if (path.startsWith(p + '/')) return x.to + path.slice(p.length);
    return null;
  };

  return createStore<WorkspaceState & WorkspaceActions>((set, get) => {
    const persistTabs = () => {
      if (init.course) return;
      writeUserItem(`vault.tabs.${init.vault.id}`, JSON.stringify({ tabs: get().tabs, active: get().active }));
    };
    let recent = loadRecent(init.vault.id);
    /**
     * Browser entries next to the current one, as far as this store knows them (Q-26): a pushed entry carries the
     * file shown before it; after going back through the browser the file left is the forward entry.
     */
    const NAV_STATE = 'vaultNav';
    /** What an entry says about itself and the one before: paths and, for renames, the file ids (Q-59). */
    type NavState = { vaultId: string; id?: string; prev?: string | null; prevId?: string };
    type Spot = { path: string; id?: string };
    const idOf = (path: string | null) => (path ? get().entries.get(path)?.id : undefined);
    const navState = (): NavState | null => {
      const st = (history.state as Record<string, NavState> | null)?.[NAV_STATE];
      return st && st.vaultId === init.vault.id ? st : null;
    };
    /** Same file: same path, or same id (renamed since the entry was made). */
    const sameFile = (a: Spot | null, b: Spot) => !!a && (a.path === b.path || (!!a.id && a.id === b.id));
    let browserForward: Spot | null = null;
    /** The file in the address right now (as far as syncUrl set it). */
    let shownPath: string | null = null;
    /**
     * Old path → file id of renames this session saw, for addresses made before (Q-96). Looked up by id in the current
     * tree – never as a chain of paths, which could end at another file that took a freed name.
     */
    const renamed = new Map<string, string>();
    const browserBack = (): Spot | null => {
      const st = navState();
      return st?.prev ? { path: st.prev, id: st.prevId } : null;
    };
    const tellRouter = () => window.dispatchEvent(new HashChangeEvent('hashchange'));
    /** Replaces the current entry's address, keeping what it knows about the entry before; its own id is `p`'s. */
    const replaceEntry = (p: string | null, href: string) => {
      const st = navState();
      history.replaceState({ ...((history.state as object | null) ?? {}), [NAV_STATE]: { ...(st ?? { vaultId: init.vault.id }), id: idOf(p) } }, '', href);
    };
    /**
     * The address follows the active tab. `push` (another file shown, Q-26) makes a new browser history entry, so
     * that browser back goes back within the vault instead of leaving it; everything else replaces the entry and
     * keeps its state. `before` is the file shown until now.
     */
    const syncUrl = (push = false, before: string | null = null) => {
      // Left meanwhile (2.25.1, full run): the vault's tree came after the user had gone home and its address pulled
      // the app back into the vault. Only while the address is still in this vault.
      const base = routeHref({ name: 'vault', vaultId: init.vault.id, path: null });
      if (location.hash !== base && !location.hash.startsWith(base + '/')) return;
      const p = get().activePath();
      const here: Spot | null = p ? { path: p, id: idOf(p) } : null;
      const href = routeHref({ name: 'vault', vaultId: init.vault.id, path: p });
      if (location.hash !== href) {
        if (!push && here && sameFile(browserBack(), here)) {
          // The entry before shows this file already (tab switched or closed back to it): go there instead of
          // replacing, so no empty step [#A, #A] is left and the file left stays as the forward entry.
          browserForward = shownPath ? { path: shownPath, id: idOf(shownPath) } : null;
          history.back();
        } else if (!push && here && sameFile(browserForward, here)) {
          // Likewise forward (switched back to the tab left a moment ago).
          browserForward = null;
          history.forward();
        } else {
          if (push) {
            history.pushState({ [NAV_STATE]: { vaultId: init.vault.id, id: here?.id, prev: before, prevId: idOf(before) } }, '', href);
            browserForward = null;
          } else replaceEntry(p, href);
          // pushState/replaceState fire no hashchange: tell the router right away (like navigate(…, true) does).
          tellRouter();
        }
      } else if (here?.id && navState()?.id !== here.id) {
        // Opened through its address (link, bookmark, back from Ask AI): the entry learns the file's id, so that a
        // later rename does not leave a dead address behind (Q-96). Same address – the router need not know.
        replaceEntry(p, href);
      }
      shownPath = p;
      // A view tab (2.19, task overview) is no file: not in presence nor among the recent files.
      init.sync.setActiveFile(isViewPath(p) ? null : p);
      persistTabs();
      if (p) reportRecent(init.vault.id, p);
      if (p && !isViewPath(p) && recent[0]?.path !== p) {
        recent = touchRecentList(recent, { path: p, id: idOf(p) });
        saveRecent(init.vault.id, recent);
      }
    };
    /**
     * The file an address means: the path itself, or – for an entry made before a rename (Q-59) – the file with the
     * id that entry recorded. Null when it is gone.
     */
    const urlTarget = (path: string): string | null => {
      const { entries } = get();
      if (entries.has(path) || isViewPath(path)) return path;
      // Only the entry in the address knows its id; an entry without one (made before the file was known): the id
      // of the file that had this path, from renames seen in tabs, their history and recent files.
      const id = (location.hash === routeHref({ name: 'vault', vaultId: init.vault.id, path }) ? navState()?.id : undefined) ?? renamed.get(path);
      if (id) for (const e of entries.values()) if (e.id === id) return e.path;
      return null;
    };
    /** One step in the active tab's history (Q-26); `url: 'replace'` = the browser already went there. */
    const go = (dir: 'back' | 'forward', url?: 'replace') => {
      const { tabs, active, entries } = get();
      const tab = tabs[active];
      const r = tab ? step(tab, tab, dir) : null;
      if (!r) return;
      // The browser entry next door is that file (also when renamed since: same id): walk the browser history (it
      // comes back through followUrl), so browser and tab history stay one instead of growing with every step.
      const to: Spot = { path: r.to.path, id: entries.get(r.to.path)?.id ?? r.to.id };
      if (url !== 'replace') {
        if (dir === 'back' && sameFile(browserBack(), to)) return history.back();
        if (dir === 'forward' && sameFile(browserForward, to)) return history.forward();
      }
      const left: Spot = { path: tab.path, id: entries.get(tab.path)?.id ?? tab.id };
      const next = [...tabs];
      next[active] = { path: to.path, id: to.id, ...r.history };
      set({ tabs: next });
      closeOverlaysOnMobile();
      syncUrl(url !== 'replace', left.path);
      if (url === 'replace') browserForward = dir === 'back' ? left : null;
    };
    /**
     * Opens a closed tab again (Q-27): the last one (`path` null) or the last one showing `path` (browser back to a
     * file whose tab was just closed). Files renamed meanwhile are found by id, deleted ones are skipped.
     */
    const reopen = (path: string | null, url?: 'replace'): boolean => {
      const closedTabs = [...get().closedTabs];
      const { entries } = get();
      const byId = new Map([...entries.values()].filter((e) => e.id).map((e) => [e.id!, e.path]));
      const resolve = (c: { tab: Tab }) => (entries.has(c.tab.path) || isViewPath(c.tab.path) ? c.tab.path : c.tab.id && byId.has(c.tab.id) ? byId.get(c.tab.id)! : null);
      let item: { tab: Tab; path: string; index: number } | null = null;
      for (let i = closedTabs.length - 1; i >= 0 && !item; i--) {
        const found = resolve(closedTabs[i]);
        if (path === null ? !found : found !== path) {
          if (path === null) closedTabs.splice(i, 1); // gone for good
          continue;
        }
        item = { tab: closedTabs[i].tab, path: found!, index: closedTabs[i].index };
        closedTabs.splice(i, 1);
      }
      if (!item && path !== null) return false;
      set({ closedTabs });
      if (!item) return false;
      const before = get().activePath();
      const tabs = [...get().tabs];
      const open = tabs.findIndex((t) => t.path === item.path);
      if (open >= 0) {
        get().setActive(open);
        return true;
      }
      const at = Math.min(item.index, tabs.length);
      tabs.splice(at, 0, { path: item.path, id: entries.get(item.path)?.id ?? item.tab.id, ...remapHistory(item.tab, item.path, entries, byId), ...(item.tab.pinned ? { pinned: true } : {}) });
      // Pinned tabs stay on the left (2.19): a tab closed among them comes back in its group.
      set(normalizePinned(tabs, at));
      syncUrl(url !== 'replace', before);
      return true;
    };
    /** Sidebars are remembered per user and device (Q-30) – not on phones, where they are overlays. */
    const rememberSidebars = () => {
      if (!isMobile()) saveSidebars({ left: get().leftOpen, right: get().rightOpen });
    };
    const sidebars = initialSidebars(isMobile(), window.innerWidth);
    const closeOverlaysOnMobile = () => {
      if (isMobile()) set({ leftOpen: false, rightOpen: false });
    };
    /** The session's protections changed: newly read-locked notes lose their offline copies (S-66, Q-110). */
    const newlyLocked = lockTracker();
    /**
     * Order of the lists (S-66): every load and every action's answer (unlock, lock, setProtections) takes the next
     * number; a list is applied only when its number is above the last applied one. An action's answer outranks the
     * loads started before it; of two loads the later one wins, whichever arrives first.
     */
    let protectionsSeq = 0;
    let appliedSeq = 0;
    const applyProtections = (protections: ProtectionDTO[], seq = ++protectionsSeq) => {
      appliedSeq = seq;
      const { entries } = get();
      const { fresh, freed } = newlyLocked(readLockedIds(entries, (p) => lockState(protections, true, entries, p).read));
      // Before the views follow the new state: held copies are dropped or get their offline copy back.
      if (freed.length) init.sync.restoreCopies?.(freed);
      if (fresh.length) void init.sync.dropCopies?.(fresh);
      set({ protections, protectionsLoaded: true, protectionsFailed: false });
    };
    // Locked or unlocked in another tab of this browser (same session), or a note refused by the server (unlock run
    // out, moved under a lock elsewhere): reload at once instead of with the next minute's refresh (S-66).
    init.sync.onProtectionsChanged?.(() => void get().loadProtections());
    init.sync.onRefused?.(() => void get().loadProtections());

    return {
      ...init,
      entries: new Map(),
      files: [],
      resolver: createLinkResolver([]),
      ...normalizePinned(saved?.tabs ?? [], saved?.active ?? 0),
      readMode: recallReadModes(init.vault.id),
      leftOpen: sidebars.left,
      rightOpen: sidebars.right,
      modal: null,
      modalArg: null,
      contentVersion: 0,
      assetVersion: 0,
      scrollTarget: null,
      protections: [],
      protectionsLoaded: false,
      protectionsFailed: false,
      order: {},
      tables: {},
      vaultSettings: resolveVaultSettings({}),
      typesVersion: 0,
      baseSource: {},
      closedTabs: [],

      toggleBaseSource(path) {
        set({ baseSource: { ...get().baseSource, [path]: !get().baseSource[path] } });
      },

      setOrder(order) {
        if (JSON.stringify(order) !== JSON.stringify(get().order)) set({ order });
      },
      setTables(tables) {
        if (JSON.stringify(tables) !== JSON.stringify(get().tables)) set({ tables });
      },
      setVaultConfig(vaultSettings, typesVersion) {
        if (JSON.stringify(vaultSettings) !== JSON.stringify(get().vaultSettings)) set({ vaultSettings });
        if (typesVersion !== get().typesVersion) set({ typesVersion });
      },

      setTree(list) {
        const entries = new Map(list.map((e) => [e.path, e]));
        const files = list.filter((e) => e.type === 'file').map((e) => e.path).sort((a, b) => a.localeCompare(b));
        const byId = new Map(list.filter((e) => e.id).map((e) => [e.id!, e.path]));
        // Follow renames/moves done elsewhere; drop tabs whose file is gone.
        let { tabs, active } = get();
        const prevActive = tabs[active];
        const now = Date.now();
        for (const [p, until] of justCreated) if (entries.has(p) || until < now) justCreated.delete(p);
        // Remember renames (same id, other path) of everything the addresses may point at (Q-96).
        const note = (e: { path: string; id?: string } | null | undefined) => {
          if (e?.id && !entries.has(e.path) && byId.has(e.id)) renamed.set(e.path, e.id);
        };
        for (const t of tabs) for (const e of [t, ...(t.back ?? []), ...(t.forward ?? [])]) note(e);
        for (const e of recent) note(e);
        for (const c of get().closedTabs) note(c.tab);
        if (shownPath) note({ path: shownPath, id: get().entries.get(shownPath)?.id });
        tabs = tabs
          .map((t): Tab | null => {
            // The tab's history follows renames as well and forgets deleted files (Q-26).
            const pin = t.pinned ? { pinned: true } : {};
            if (isViewPath(t.path)) return { path: t.path, ...remapHistory(t, t.path, entries, byId), ...pin };
            if (entries.has(t.path)) return { path: t.path, id: entries.get(t.path)!.id, ...remapHistory(t, t.path, entries, byId), ...pin };
            if (t.id && byId.has(t.id)) return { path: byId.get(t.id)!, id: t.id, ...remapHistory(t, byId.get(t.id)!, entries, byId), ...pin };
            const moved = movedTo(t.path);
            if (moved && entries.has(moved)) return { path: moved, id: entries.get(moved)!.id, ...remapHistory(t, moved, entries, byId), ...pin };
            if (justCreated.has(t.path)) return t; // created here, tree update still on its way
            return null;
          })
          .filter((t): t is Tab => t !== null);
        const isPrev = (t: Tab | undefined) => !!t && !!prevActive && ((!!t.id && t.id === prevActive.id) || t.path === prevActive.path);
        // The same file can be open in two tabs (back/forward): keep the active one where it is.
        const newActive = prevActive ? (isPrev(tabs[active]) ? active : tabs.findIndex(isPrev)) : 0;
        active = newActive >= 0 ? newActive : Math.max(0, Math.min(active, tabs.length - 1));
        const changed = tabs.length !== get().tabs.length || tabs.some((t, i) => t.path !== get().tabs[i]?.path);
        // Open files deleted elsewhere: a notice, with "Wiederherstellen" from the trash (Q-71 e; not on the first tree).
        // A tab that followed a rename done here is not gone (the file had no id yet to match it by).
        const gone = treeSeen ? goneElsewhere(get().tabs, tabs).filter((g) => !tabs.some((t) => t.path === movedTo(g.path))) : [];
        // Done once the tree has the new path and not the old one (or after a while).
        for (const [p, m] of movedHere) if ((entries.has(m.to) && !entries.has(p)) || m.until < now) movedHere.delete(p);
        treeSeen = true;
        // The text to rescue, taken before the new tree: never of a note that was read-locked here.
        const rescue = new Map(gone.map((g) => [g.path, g.id && !get().lockOf(g.path).read ? get().sync.rescueText(g.id) : null]));
        set({ entries, files, resolver: createLinkResolver(files), tabs, active });
        if (gone.length)
          void tellGone(gone, {
            canWrite: get().perms.write,
            text: (t) => rescue.get(t.path) ?? null,
            trash: () => api.trash(get().vault.id),
            restore: (name) => api.restoreTrash(get().vault.id, name),
            copy: (text) => navigator.clipboard.writeText(text),
            toast,
            toastError,
          });
        // Recent files follow renames and forget deleted files (not while a new file is still on its way).
        if (!justCreated.size) {
          const remapped = remapRecent(recent, entries, byId);
          if (JSON.stringify(remapped) !== JSON.stringify(recent)) {
            recent = remapped;
            saveRecent(init.vault.id, recent);
          }
        }
        if (changed) syncUrl();
      },

      activePath() {
        const { tabs, active } = get();
        return tabs[active]?.path ?? null;
      },

      openFile(path, opts = {}) {
        const { tabs, active, entries } = get();
        const before = get().activePath();
        const id = entries.get(path)?.id;
        // The active tab first when it shows the file (the same file can be open in two tabs).
        const existing = tabs[active]?.path === path ? active : tabs.findIndex((t) => t.path === path);
        let next = [...tabs];
        let idx: number;
        if (existing >= 0) idx = existing;
        // A pinned tab keeps its file: like Obsidian the other file opens in a new tab (2.19).
        else if (opts.newTab || tabs.length === 0 || tabs[active]?.pinned) {
          next.push({ path, id });
          idx = next.length - 1;
        } else {
          // Like Obsidian the tab remembers where it came from (Zurück/Vor).
          next[active] = { path, id, ...leaveFor(tabs[active], tabs[active]) };
          idx = active;
        }
        set({ tabs: next, active: idx, scrollTarget: opts.heading || opts.line !== undefined || opts.find ? { path, heading: opts.heading, line: opts.line, find: opts.find, nonce: Date.now() } : get().scrollTarget });
        closeOverlaysOnMobile();
        syncUrl(opts.url !== 'replace' && path !== before, before);
      },

      followUrl(path, find) {
        // An address from before a rename: the file under its new name, and the address corrected (Q-59).
        const target = urlTarget(path);
        if (!target) return;
        if (target !== path) {
          replaceEntry(target, routeHref({ name: 'vault', vaultId: init.vault.id, path: target }));
          tellRouter();
          path = target;
        }
        const tab = get().tabs[get().active];
        if (tab?.path === path && !find) return;
        // Browser back/forward to the file next to this one in the tab's history: that step, so both stay in line.
        if (tab && !find && tab.path !== path) {
          if (tab.back?.[tab.back.length - 1]?.path === path) return get().goBack({ url: 'replace' });
          if (tab.forward?.[tab.forward.length - 1]?.path === path) return get().goForward({ url: 'replace' });
        }
        browserForward = null;
        // Back to a file whose tab was just closed: that tab comes back (not the active one replaced).
        if (!find && reopen(path, 'replace')) return;
        get().openFile(path, { find, url: 'replace' });
      },

      urlTarget: (path) => urlTarget(path),
      goBack: (opts = {}) => go('back', opts.url),
      goForward: (opts = {}) => go('forward', opts.url),
      canGo(dir) {
        const tab = get().tabs[get().active];
        return !!(dir === 'back' ? tab?.back : tab?.forward)?.length;
      },

      restoreTab() {
        reopen(null);
      },

      recentFiles: () => recent.map((e) => e.path),

      closeTab(index) {
        const closed = get().tabs[index];
        const tabs = get().tabs.filter((_, i) => i !== index);
        let active = get().active;
        if (index < active || active >= tabs.length) active = Math.max(0, active - 1);
        set({ tabs, active, closedTabs: closed ? [...get().closedTabs, { tab: closed, index }].slice(-20) : get().closedTabs });
        syncUrl();
      },

      closeTabs(which, index) {
        const r = closeTabsWhere(get().tabs, get().active, (_, i) => (which === 'all' ? true : which === 'right' ? i > index : i !== index));
        if (!r.closed.length) return;
        // "Andere schließen": the tab kept becomes the active one.
        const keep = which === 'others' ? r.tabs.indexOf(get().tabs[index]!) : -1;
        // Restored from the end: the rightmost goes in first, so each one comes back at its old place (left to right).
        set({ tabs: r.tabs, active: keep >= 0 ? keep : r.active, closedTabs: [...get().closedTabs, ...[...r.closed].reverse()].slice(-20) });
        syncUrl();
      },

      moveTab(from, to) {
        const r = moveTabIn(get().tabs, get().active, from, to);
        if (r.tabs === get().tabs) return;
        set(r);
        persistTabs();
      },

      togglePin(index) {
        const tab = get().tabs[index];
        if (!tab) return;
        set(setPinnedIn(get().tabs, get().active, index, !tab.pinned));
        persistTabs();
      },

      setActive(index) {
        set({ active: index });
        // Like Obsidian a tab switch is no step back: the browser entry is replaced.
        syncUrl();
      },

      async followLink(target, opts = {}) {
        target = linkTarget(target);
        // A link into another vault ([[Vault:Note]], obsidian://open?vault=…) opens that vault; never creates a note.
        const other = await followVaultLink(target, get().vault.id);
        if (other === 'opened') return;
        if (other) target = other.local;
        const from = opts.from ?? get().activePath() ?? undefined;
        const resolved = target ? get().resolver(target, from) : from;
        if (resolved) {
          get().openFile(resolved, { newTab: opts.newTab, heading: opts.heading });
          return;
        }
        if (!get().perms.write) return;
        // Like Obsidian: following a dangling link creates the note – a bare name in the folder for new notes ("next to
        // the current note" means the linking note).
        const location = get().vaultSettings.files.newNoteLocation;
        const path = pathForNewNote(target, location === 'current' && from ? dirname(from) : get().newNoteFolder());
        try {
          await api.createEntry(get().vault.id, path, 'file', '');
          markCreated(path);
          get().openFile(path, { newTab: opts.newTab });
        } catch (e) {
          toastError(e);
        }
      },

      newNoteFolder() {
        const f = get().vaultSettings.files;
        if (f.newNoteLocation === 'folder') return f.newNoteFolder.replace(/^\/+|\/+$/g, '');
        if (f.newNoteLocation === 'current') {
          const p = get().activePath();
          return p ? dirname(p) : '';
        }
        return '';
      },

      adoptCreated(entry) {
        markCreated(entry.path);
        const entries = new Map(get().entries);
        entries.set(entry.path, entry);
        set({ entries });
      },

      async createNote(folder, name, content = '') {
        folder ??= get().newNoteFolder();
        const existing = new Set(get().entries.keys());
        let path: string;
        if (name) path = joinPath(folder, name.endsWith('.md') ? name : `${name}.md`);
        else path = uniquePath(existing, joinPath(folder, 'Unbenannt.md'));
        try {
          const entry = await api.createEntry(get().vault.id, path, 'file', content);
          markCreated(entry.path);
          const warn = name && linkWarning(name);
          if (warn) toast(warn, 'info', 8000);
          const entries = new Map(get().entries);
          entries.set(entry.path, entry);
          set({ entries });
          set({ readMode: { ...get().readMode, [entry.path]: false } });
          // Typing starts in the title, like Obsidian (2.15.0) – unless the inline title is switched off.
          if (!name && !document.documentElement.classList.contains('hide-inline-title')) requestTitleEdit(entry.path);
          get().openFile(entry.path, { newTab: false });
          return entry.path;
        } catch (e) {
          toastError(e);
          return null;
        }
      },

      async createFolder(parent = '') {
        // A refused name keeps the dialog open with the reason (Q-28), checked like renaming in the tree.
        const name = await prompt({ title: tr('Neuer Ordner'), label: tr('Name'), okLabel: tr('Erstellen'), validate: (n) => newNameProblem(parent, n, 'folder', get().entries.keys()) });
        if (!name) return;
        const made = await api.createEntry(get().vault.id, joinPath(parent, name), 'folder').then(
          () => true,
          (e) => (toastError(e), false),
        );
        const warn = made && linkWarning(name);
        if (warn) toast(warn, 'info', 8000);
      },

      async rename(path) {
        // Like the inline fields: the extension is protected (renameTo keeps it), so the dialog shows the name only.
        const current = editableName(path, entryKind(path, get().entries.get(path)?.type));
        const name = await prompt({ title: tr('Umbenennen'), label: tr('Neuer Name'), value: current, okLabel: tr('Umbenennen') });
        if (name) await get().renameTo(path, name);
      },

      async renameTo(path, name) {
        const entry = get().entries.get(path);
        const kind = entryKind(path, entry?.type);
        name = name.trim();
        if (!name || name === editableName(path, kind)) return path;
        // Taken or invalid names: a hint, and the caller keeps its field open (null).
        const problem = renameProblem(path, name, kind, get().entries.keys());
        // One hint at a time; it goes when the field is closed (Q-95).
        dismissRenameHint();
        if (problem) {
          renameHint = toast(problem, 'error');
          return null;
        }
        const to = renameTarget(path, name, kind);
        if (to === path) return path;
        try {
          markMoved(path, to);
          await api.moveEntry(get().vault.id, path, to);
          // Allowed like in Obsidian, but [[links]] to such a name break (Q-69).
          const warn = linkWarning(name);
          if (warn) toast(warn, 'info', 8000);
          return to;
        } catch (e) {
          movedHere.delete(path);
          renameHint = toastError(e);
          return null;
        }
      },

      async move(path, targetFolder) {
        // A folder into itself (or one of its subfolders): a hint instead of nothing (Q-17).
        if (moveProblem(path, targetFolder) === 'self') return void toast(tr('Ein Ordner lässt sich nicht in sich selbst verschieben.'), 'error');
        const to = joinPath(targetFolder, basename(path));
        if (to === path || targetFolder === path || targetFolder.startsWith(path + '/')) return;
        // Read-protected content stays within its protection (S-61, Q-11); locked source or target folder (Q-120): the
        // matching hint before asking the server, which refuses both too.
        const refused = moveRefusal((p) => get().lockOf(p), get().protections, path, targetFolder);
        if (refused) return void toast(refused, 'error');
        markMoved(path, to);
        await api.moveEntry(get().vault.id, path, to).catch((e) => {
          movedHere.delete(path);
          toastError(e);
        });
      },

      async remove(path, opts = {}) {
        const entry = get().entries.get(path);
        const permanent = get().vaultSettings.files.deleteMode === 'permanent';
        // Permanent deletes are always confirmed.
        if (opts.confirm || settingsNow().files.confirmDelete || permanent) {
          const ok = await confirm({
            title: entry?.type === 'folder' ? tr('Ordner löschen?') : tr('Datei löschen?'),
            message: deleteMessage(path, entry?.type === 'folder' ? filesInside(get().entries.values(), path) : null, permanent, get().protections),
            okLabel: tr('Löschen'),
            danger: true,
          });
          if (!ok) return false;
        }
        let trash: string | null | undefined;
        // Read-protected parts the server trashed apart (Q-113): they stay gone after "Rückgängig" (K-2).
        let apart = 0;
        // Its tab closes with the notice below, not with "deleted elsewhere" (Q-71 e).
        const unmark = markDeletedHere(path);
        try {
          const r = await api.deleteEntry(get().vault.id, path);
          trash = r.trash;
          apart = r.sealedParts ?? 0;
        } catch (e) {
          unmark();
          toastError(e);
          return false;
        }
        const name = entry?.type !== 'folder' && isMarkdown(path) ? noteTitle(path) : basename(path);
        // From the vault trash it can be put back right away (Q-24); permanently deleted it cannot.
        if (!trash) {
          toast(tr('„{name}“ gelöscht', { name }), 'success');
          return true;
        }
        const restore = async () => {
          try {
            await api.restoreTrash(get().vault.id, trash!);
            toast(
              apart
                ? tn(apart, '„{name}“ wiederhergestellt – ohne den lesegeschützten Teil.', '„{name}“ wiederhergestellt – ohne {n} lesegeschützte Teile.', { name })
                : tr('„{name}“ wiederhergestellt', { name }),
              'success',
            );
          } catch (e) {
            toastError(e);
          }
        };
        // Long enough to notice; hovering or focusing the notice holds it (Toasts, U-6).
        const deleted = apart
          ? tn(apart, '„{name}“ gelöscht – der lesegeschützte Teil darin lässt sich nicht wiederherstellen.', '„{name}“ gelöscht – {n} lesegeschützte Teile darin lassen sich nicht wiederherstellen.', { name })
          : tr('„{name}“ gelöscht', { name });
        toast(deleted, 'success', 15_000, { label: tr('Rückgängig'), run: () => void restore() });
        return true;
      },

      async moveMany(paths, targetFolder) {
        const list = topLevelPaths(paths).filter((p) => get().entries.has(p));
        if (list.length === 1) {
          await get().move(list[0]!, targetFolder);
          return [];
        }
        // Checked as a whole before the first step: nothing moves half because of a name or a protection.
        const problem = moveManyProblem(list, targetFolder, get().entries.keys(), (p) => moveRefusal((q) => get().lockOf(q), get().protections, p, targetFolder));
        if (problem) {
          toast(problem, 'error');
          return [];
        }
        const todo = list.filter((p) => moveProblem(p, targetFolder) !== 'same');
        const moved: string[] = [];
        const failed: { path: string; message: string }[] = [];
        // One after another through the usual route: protections, links and the tree are handled per entry (S-61).
        for (const p of todo) {
          try {
            await api.moveEntry(get().vault.id, p, joinPath(targetFolder, basename(p)));
            moved.push(p);
          } catch (e) {
            failed.push({ path: p, message: e instanceof Error ? e.message : String(e) });
          }
        }
        if (failed.length) toast(partialMessage('move', moved.length, todo.length, failed), 'error', 12_000);
        return moved;
      },

      async removeMany(paths) {
        const list = topLevelPaths(paths).filter((p) => get().entries.has(p));
        if (!list.length) return false;
        if (list.length === 1) return get().remove(list[0]!, { confirm: true });
        // Locked entries: a hint before asking, nothing is deleted (Q-115).
        const locked = list.find((p) => get().lockOf(p).write);
        if (locked) {
          toast(tr('„{name}“ ist gesperrt – zum Löschen bitte zuerst entsperren.', { name: basename(locked) }), 'error');
          return false;
        }
        const permanent = get().vaultSettings.files.deleteMode === 'permanent';
        const files = list.reduce((n, p) => n + (get().entries.get(p)?.type === 'folder' ? filesInside(get().entries.values(), p) : 1), 0);
        const ok = await confirm({
          title: tn(list.length, '{n} Element löschen?', '{n} Elemente löschen?'),
          message: deleteManyMessage(list, files, permanent, get().protections),
          okLabel: tr('Löschen'),
          danger: true,
        });
        if (!ok) return false;
        const trashed: string[] = [];
        const failed: { path: string; message: string }[] = [];
        let done = 0;
        let apart = 0;
        for (const p of list) {
          const unmark = markDeletedHere(p);
          try {
            const r = await api.deleteEntry(get().vault.id, p);
            done++;
            if (r.trash) trashed.push(r.trash);
            apart += r.sealedParts ?? 0;
          } catch (e) {
            unmark();
            failed.push({ path: p, message: e instanceof Error ? e.message : String(e) });
          }
        }
        // One "Rückgängig" for everything that went to the trash (Q-24).
        const restore = async () => {
          const errors: unknown[] = [];
          for (const name of [...trashed].reverse()) await api.restoreTrash(get().vault.id, name).catch((e) => errors.push(e));
          if (errors.length) toastError(errors[0]);
          else toast(tn(trashed.length, '{n} Element wiederhergestellt', '{n} Elemente wiederhergestellt'), 'success');
        };
        const undo = trashed.length ? { label: tr('Rückgängig'), run: () => void restore() } : undefined;
        if (failed.length) toast(partialMessage('delete', done, list.length, failed), 'error', 15_000, undo);
        else {
          const msg = tn(done, '{n} Element gelöscht', '{n} Elemente gelöscht');
          const sealed = apart ? ' ' + tn(apart, 'Ein lesegeschützter Teil lässt sich nicht wiederherstellen.', '{n} lesegeschützte Teile lassen sich nicht wiederherstellen.') : '';
          toast(msg + sealed, 'success', undo ? 15_000 : undefined, undo);
        }
        return done > 0;
      },

      async upload(files, folder = '', opts = {}) {
        if (opts.notePath) folder = attachmentFolderFor(get().vaultSettings.files, opts.notePath);
        const existing = new Set(get().entries.keys());
        const out: string[] = [];
        const id = get().vault.id;
        for (const f of files) {
          // The server takes uploads up to 200 MB (application/octet-stream body limit).
          if (f.size > MAX_UPLOAD_BYTES) {
            toast(tr('„{name}“ ist zu groß (höchstens {max} MB).', { name: f.name || tr('Bild'), max: MAX_UPLOAD_BYTES / 1024 / 1024 }), 'error');
            continue;
          }
          const wanted = joinPath(folder, pastedFileName(f, new Date(), timeZone()));
          // Taken in another spelling counts too ("GROSS.png" next to "gross.png"); taken meanwhile (two images pasted
          // in the same second, a tree not up to date yet): the next free name – the paste is never lost (Q-134).
          for (let attempt = 0; ; attempt++) {
            const path = freePath(existing, wanted);
            existing.add(path);
            try {
              await api.upload(id, path, f);
              out.push(path);
              break;
            } catch (e) {
              if ((e as { status?: number })?.status === 409 && attempt < 20) continue;
              toastError(e);
              break;
            }
          }
        }
        return out;
      },

      async pasteIntoFolder(folder, src) {
        if ('files' in src) return get().upload(src.files, folder);
        const id = get().vault.id;
        const { entries, protections } = get();
        // Checked before the first step: no half copies, nothing protected leaves its protection (Q-3).
        const problem = copyProblem(entries, protections, src.path, folder, { read: (p) => get().lockOf(p).read, write: (p) => get().lockOf(p).write });
        if (problem) {
          toast(problem, 'error');
          return [];
        }
        const steps = copySteps(entries, src.path, folder);
        const files: string[] = [];
        for (const step of steps) {
          try {
            if (step.type === 'folder') await api.createEntry(id, step.to, 'folder');
            // Text files as text (the live content, like "Duplizieren"), everything else byte for byte.
            else if (isTextFile(step.from!)) await api.createEntry(id, step.to, 'file', await api.readText(id, step.from!));
            else await api.upload(id, step.to, (await api.blob(api.rawPath(id, step.from!))).blob);
            if (step.type === 'file') files.push(step.to);
          } catch (e) {
            toastError(e);
            // A folder stopped half-way (Q-117): say what is there instead of leaving a silent partial copy. Nothing is
            // removed again – others may already work in the new folder, and a delete could take their changes.
            if (steps[0]?.type === 'folder' && step !== steps[0]) {
              const total = steps.filter((x) => x.type === 'file').length;
              toast(tr('Nur teilweise kopiert: „{path}“ enthält {done} von {total} Dateien.', { path: steps[0].to, done: files.length, total }), 'info', 12_000);
              markCreated(steps[0].to);
            }
            return [];
          }
        }
        if (steps[0]) markCreated(steps[0].to);
        return files;
      },

      async dailyNote() {
        const d = get().vaultSettings.dailyNotes;
        // Also finds today's note in the spelling before 2.18.3 (Q-168: "Okt" → "Okt.").
        const { folder, name, path, exists } = todaysDailyNote(d, (p) => get().entries.has(p));
        if (exists) return get().openFile(path);
        let content = `# ${new Date().toLocaleDateString(locale(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: timeZone() })}\n\n`;
        if (d.template) {
          const t = await get().templateText(d.template, noteTitle(path));
          if (t !== null) content = t;
        }
        await get().createNote(folder, name, content);
      },

      dailyNoteStep(dir) {
        const d = get().vaultSettings.dailyNotes;
        const files = [...get().entries.values()].filter((e) => e.type === 'file').map((e) => e.path);
        const today = parseDailyName(formatDate(new Date(), 'YYYY-MM-DD'), 'YYYY-MM-DD')!;
        const path = adjacentDailyNote(files, { folder: d.folder, format: d.format, current: get().activePath(), today, dir });
        if (!path) {
          toast(dir < 0 ? tr('Keine frühere Tagesnotiz') : tr('Keine spätere Tagesnotiz'), 'info');
          return false;
        }
        get().openFile(path);
        return true;
      },

      async templateText(templatePath, title) {
        const t = get().vaultSettings.templates;
        const p = templatePath.endsWith('.md') ? templatePath : `${templatePath}.md`;
        const resolved = get().entries.has(p) ? p : get().resolver(templatePath);
        if (!resolved) {
          toastError(new Error(tr('Vorlage „{templatePath}“ nicht gefunden', { templatePath })));
          return null;
        }
        try {
          const raw = await api.readText(init.vault.id, resolved);
          return applyTemplate(raw, { title, dateFormat: t.dateFormat, timeFormat: t.timeFormat });
        } catch (e) {
          toastError(e);
          return null;
        }
      },

      toggleReadMode(path) {
        const p = path ?? get().activePath();
        if (!p) return;
        const read = !get().isReadMode(p);
        set({ readMode: { ...get().readMode, [p]: read } });
        rememberSpot(init.vault.id, p, { read });
      },

      isReadMode(path) {
        const v = get().readMode[path];
        // Reader-mode vaults (wikis) open notes for reading; editing is one click away.
        return v === undefined ? !get().perms.write || get().vault.readModeDefault || settingsNow().editor.defaultView === 'read' : v || !get().perms.write;
      },

      setModal: (modal, arg = null) => set({ modal, modalArg: arg }),
      setLeft: (leftOpen) => {
        set({ leftOpen, ...(leftOpen && isMobile() ? { rightOpen: false } : {}) });
        rememberSidebars();
      },
      setRight: (rightOpen) => {
        set({ rightOpen, ...(rightOpen && isMobile() ? { leftOpen: false } : {}) });
        rememberSidebars();
      },
      bumpContent: () => set({ contentVersion: get().contentVersion + 1 }),
      bumpAssets: () => set({ assetVersion: get().assetVersion + 1 }),

      async loadProtections() {
        const seq = ++protectionsSeq;
        try {
          const list = await api.protections(init.vault.id);
          // A later load or an action applied meanwhile: this answer may predate it (S-66).
          if (seq > appliedSeq) applyProtections(list, seq);
        } catch {
          if (seq < appliedSeq) return;
          // Not reachable: unlocks past their time are locked here as well (S-66); otherwise the previous state stays.
          const { protections, protectionsLoaded } = get();
          const now = expireUnlocks(protections, Date.now());
          if (protectionsLoaded && now !== protections) applyProtections(now, seq);
          else if (!protectionsLoaded) set({ protectionsFailed: true });
        }
      },

      lockOf(path) {
        // Paths folded like the server compares them (Q-4); tree markers the list does not know count as locked (S-66).
        const { protections, protectionsLoaded, entries } = get();
        return lockState(protections, protectionsLoaded, entries, path);
      },

      async unlock(path) {
        // Several nested protections may apply – unlock them one after another.
        for (let guard = 0; guard < 5; guard++) {
          const lock = get().lockOf(path);
          if (!lock.next) return true;
          const target = lock.next;
          const pw = await prompt({
            title: tr('Entsperren'),
            label: tr('Kennwort für „{value}“', { value: target.isFolder ? target.path + '/' : noteTitle(target.path) }),
            okLabel: tr('Entsperren'),
            password: true,
            hint: tr('Die Entsperrung gilt 30 Minuten für diese Anmeldung.'),
          });
          if (!pw) return false;
          try {
            applyProtections(await api.unlockProtection(init.vault.id, target.id, pw));
            // Notes refused while locked are asked for again, the other tabs reload the protections (Q-111, S-66).
            init.sync.retryRefused?.();
            init.sync.announceProtections?.();
          } catch (e) {
            toastError(e);
          }
        }
        return !get().lockOf(path).write;
      },

      async lockAgain() {
        try {
          applyProtections(await api.lockProtections(init.vault.id));
          init.sync.announceProtections?.();
        } catch (e) {
          toastError(e);
        }
      },

      setProtections(list) {
        // A new password ends all unlocks on the server; a removed protection frees its notes (S-66).
        applyProtections(list);
        init.sync.announceProtections?.();
      },

      async duplicate(path) {
        // A protected note's protection is bound to its path: its copy would be readable without the password (Q-3).
        const problem = copyProblem(get().entries, get().protections, path, dirname(path), { read: (p) => get().lockOf(p).read, write: (p) => get().lockOf(p).write });
        if (problem) {
          toast(problem, 'error');
          return;
        }
        const existing = new Set(get().entries.keys());
        const ext = extname(path);
        const base = ext ? path.slice(0, -(ext.length + 1)) : path;
        let target = '';
        for (let i = 1; ; i++) {
          target = ext ? `${base} ${i}.${ext}` : `${base} ${i}`;
          if (!existing.has(target)) break;
        }
        try {
          const content = await api.readText(init.vault.id, path);
          await api.createEntry(init.vault.id, target, 'file', content);
          markCreated(target);
          get().openFile(target, { newTab: true });
        } catch (e) {
          toastError(e);
        }
      },
    };
  });
}

export const WorkspaceContext = createContext<WorkspaceStore | null>(null);

export function useWorkspace<T>(selector: (s: WorkspaceState & WorkspaceActions) => T): T {
  const store = useContext(WorkspaceContext);
  if (!store) throw new Error(tr('WorkspaceContext missing'));
  return useStore(store, selector);
}

export function useWorkspaceStore(): WorkspaceStore {
  const store = useContext(WorkspaceContext);
  if (!store) throw new Error(tr('WorkspaceContext missing'));
  return store;
}

let vaultTagsCache: { vaultId: string; version: number; at: number; promise: Promise<{ tag: string; count: number }[]> } | null = null;
/** `contentVersion` restarts at 0 per workspace store: a vault opened again must not reuse an old list forever. */
const TAGS_CACHE_MS = 30_000;

/** Shared deduplicated tag list request per `(vaultId, contentVersion)` (R7-N09), for at most 30 s. */
export function fetchVaultTags(vaultId: string, version: number): Promise<{ tag: string; count: number }[]> {
  if (vaultTagsCache && vaultTagsCache.vaultId === vaultId && vaultTagsCache.version === version && Date.now() - vaultTagsCache.at < TAGS_CACHE_MS) return vaultTagsCache.promise;
  const promise = api.tags(vaultId).catch((err) => {
    if (vaultTagsCache?.promise === promise) vaultTagsCache = null;
    throw err;
  });
  vaultTagsCache = { vaultId, version, at: Date.now(), promise };
  return promise;
}
