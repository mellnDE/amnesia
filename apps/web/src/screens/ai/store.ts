import { create } from 'zustand';
import { applyDraftKnowledge, DRAFT_MAIN, DRAFT_PANEL } from './chat-knowledge-draft';
import {
  addStep,
  messagePath,
  newestLeaf,
  siblings,
  t,
  uiContextOf,
  upsertToolStep,
  type AiAttachment,
  type AiMcpAppContext,
  type AiNoteContextInput,
  type AiNoteRef,
  type AiChatDTO,
  type AiEffort,
  type AiChatSummary,
  type AiChatSearchHit,
  type AiClientConfig,
  type AiFolderDTO,
  type AiFolderSettings,
  type AiMemoryDTO,
  type AiMessageDTO,
  type AiMessageExtra,
  type AiParams,
  type AiPresetDTO,
  type AiPresetInput,
  type AiSkillDTO,
  type AiMcpPromptEntry,
  type AiStatusPhase,
  type AiStreamEvent,
  type AiLiveEvent,
  type AiToolDecision,
  type AiToolSwitches,
  type AiImageAsk,
  type AiImageParams,
  type AiModelInfo,
  type AiSendMessageInput,
  type AiUiInput,
  type AiQuote,
  type AiGoalPatch,
  type AiQueuedMessageDTO,
  type AiSharedDTO,
  type AiShareEntry,
  chatErrorReason,
  type AiChatAttention,
} from '@vault/shared';
import type { AiQueueInput } from '@vault/api-client';
import { api } from '../../lib/connection';
import { navigate } from '../../lib/router';
import { toast, toastError, useApp } from '../../lib/store';
import { refreshInfo } from '../../lib/ai';
import { settingsNow } from '../../lib/settings';
import { clearPhase, enterPhase, settlePhase } from './phase';
import { composerFromChat, type Composer } from './input-state';
import { leafShowing, revealMessage } from './jump';
import { panelChatId, rememberPanelChat } from '../../workspace/ai-panel';
import { chatAccess, isChatBusy } from './chat-ui';
import { GOAL_MORE_TURNS, serverWorkPending } from './queue-goal';
import { appendDraft, chatDraftKey, clearChatDrafts, markMovedToDraft, moveDraft } from './drafts';
import { refsOf } from './note-context';
import { loadMemoryCategories, memoryPlaceLabel, useMemoryCategories } from './memory-categories';

/** 2.28 (C-7): fired when a tool of the AI changed the course map (areas, links, a new course). */
export const COURSE_MAP_CHANGED = 'vault:course-map';
const COURSE_MAP_TOOLS = new Set(['course_areas', 'course_create', 'course_path']);

/** A running answer (shown with the status line). */
export interface StreamInfo {
  chatId: string;
  messageId: string;
  startedAt: number;
  /** Time of the last received text (for "still thinking" pauses). */
  lastDeltaAt: number | null;
  chars: number;
  /** Web search, a tool call or waiting for the user's OK. */
  phase?: AiStatusPhase | null;
  /** The tool of the `tool` / `run` / `approval` phase. */
  tool?: string;
  queries?: string[];
  pages?: number;
  /** The model is thinking (thoughts arrive, no answer yet). */
  thinking?: boolean;
  /** Until when a tool call's figure stays (phase.ts). */
  phaseHoldUntil?: number;
  phaseClearPending?: boolean;
  /** A picture being made (2.17.0): progress 0…1 where the service reports it, the picture as it forms. */
  progress?: number;
  preview?: string;
}

/** One page of the chat list (2.24, K1-07): the server sends the newest 2000, older ones on request. */
export const CHAT_PAGE = 2000;

interface AiState {
  config: AiClientConfig | null;
  configError: string | null;
  chats: AiChatSummary[];
  /** There are older chats than loaded (2.24, K1-07); `chatLimit`: how many of the newest are loaded. */
  chatsMore: boolean;
  chatLimit: number;
  folders: AiFolderDTO[];
  /** Archived chats (loaded when the archive is opened). */
  archived: AiChatSummary[] | null;
  /** Search results of the sidebar (null = no search), with snippet and the message found (2.18.2, Q-47). */
  results: AiChatSearchHit[] | null;
  /** What `results` were found for (`searchKey`): another query means a search is still running. */
  resultsFor: string | null;
  chat: AiChatDTO | null;
  loadingChat: boolean;
  streams: Record<string, StreamInfo>;
  presets: AiPresetDTO[];
  /** Skills the user may call with /name (own and global; 2.14). */
  skills: AiSkillDTO[];
  /** MCP servers switched on or off in the input (for the next questions); unset = the server's default. */
  mcpOverride: Record<string, boolean>;
  /** Built-in tools switched in the input (code, notes, skills); missing = the user's default. */
  toolsOverride: AiToolSwitches;
  /** The chat whose files are shown (dialog "Dateien"). */
  filesChatId: string | null;
  /** Prompts of the MCP servers for the /-menu. */
  mcpPrompts: AiMcpPromptEntry[];
  /** Model chosen before the chat exists. */
  draftModel: string | null;
  /** Web search for the next question. */
  webSearch: boolean;
  /** Thinking for the next question (null = personal setting). */
  think: boolean | null;
  /** How hard to think for the next question (null = personal setting). */
  effort: AiEffort | null;
  /** The next new chat is temporary (not saved, no memory). */
  temporary: boolean;
  /** Text put into the input by a suggestion. */
  draftText: string | null;
  /** Files of the library put into the input ("In neuem Chat verwenden", 2.23). */
  draftFiles: AiAttachment[] | null;
  /** Chat settings chosen before the chat exists (applied when it is created). */
  draftSettings: { systemPrompt: string; params: AiParams };
  /** The preset of the next chat (2.21): undefined = not decided yet (the default preset comes in), null = none. */
  draftPreset?: string | null;
  /** The folder page is open: the next new chat starts in this folder (with its presets). */
  draftFolder: string | null;
  /** Settings of the next picture of an image model (2.17.0; the chip in the input). */
  imageParams: AiImageParams;
  /** Let the prompt helper rewrite the next prompt. */
  imageEnhance: boolean;
  /** The picture the next question edits: undefined = the last one of the chat (when the model edits), null = none. */
  imageRef: string | null | undefined;
  /** A mask for `imageRef` (white = repaint, PNG base64) from the mask editor. */
  imageMask: string | null;
  /** Comparison mode (2.19, K11): the next questions go to this model too, both answers side by side. */
  arenaModel: string | null;
  /** "Mit mir geteilt" (2.25, package B): folders and chats of others the user may read; null until loaded. */
  shared: AiSharedDTO | null;
  /** Share lists of own shared folders (the avatar stack in the column), loaded when a folder has shares. */
  folderShares: Record<string, AiShareEntry[]>;
}

const EMPTY_DRAFT = { systemPrompt: '', params: { temperature: null, topP: null, maxTokens: null, contextLength: null } as AiParams };

export const useAi = create<AiState>(() => ({
  config: null,
  configError: null,
  chats: [],
  chatsMore: false,
  chatLimit: CHAT_PAGE,
  folders: [],
  archived: null,
  results: null,
  resultsFor: null,
  chat: null,
  loadingChat: false,
  streams: {},
  presets: [],
  skills: [],
  mcpOverride: {},
  toolsOverride: {},
  filesChatId: null,
  mcpPrompts: [],
  draftModel: null,
  webSearch: false,
  think: null,
  effort: null,
  temporary: false,
  draftText: null,
  draftFiles: null,
  draftSettings: EMPTY_DRAFT,
  draftFolder: null,
  imageParams: {},
  imageEnhance: false,
  imageRef: undefined,
  imageMask: null,
  arenaModel: null,
  shared: null,
  folderShares: {},
}));

const set = useAi.setState;
const get = useAi.getState;

// Another account in this tab (signed out and in without a reload, 2.25.1 Gegenprüfung B, BV-01): nothing of the
// previous one stays – before, the next user saw its chat titles, folders and config until the list was loaded again
// (the vault AI panel and the home page load only when no config is there, so there it stayed).
let storeUser = useApp.getState().user?.id ?? null;
// `?.`: unit tests mock the store with `getState` only.
useApp.subscribe?.((s) => {
  const id = s.user?.id ?? null;
  if (id === storeUser) return;
  storeUser = id;
  composers.clear();
  set(useAi.getInitialState(), true);
});

// A goal of the open chat paused because its model was withdrawn (2.25.1, Prüfbericht 5-B): the page still offered
// the model and showed no hint until it was loaded again – the config is read anew now.
useAi.subscribe?.((s, prev) => {
  const g = s.chat?.goal;
  if (!g || g.status !== 'paused' || s.chat?.id !== prev.chat?.id || prev.chat?.goal?.status === 'paused') return;
  if (/steht dir nicht zur Verfügung/.test(g.summary)) void loadAi();
});

// A picture deleted in the large view or the gallery – or any file deleted in "Dateien" (2.23) – leaves the messages
// that carried it (2.17.0).
if (typeof window !== 'undefined')
  for (const name of ['vault:ai-image-deleted', 'vault:ai-library-deleted'])
    window.addEventListener(name, (e) => {
      const id = (e as CustomEvent<string>).detail;
      const chat = get().chat;
      if (chat?.messages.some((m) => m.attachments.some((a) => a.id === id)))
        set({ chat: { ...chat, messages: chat.messages.map((m) => (m.attachments.some((a) => a.id === id) ? { ...m, attachments: m.attachments.filter((a) => a.id !== id) } : m)) } });
    });

/* ---------------- loading ---------------- */

export async function loadAi() {
  try {
    const [config, list, presets] = await Promise.all([api.aiConfig(), api.aiChats({ limit: get().chatLimit }), api.aiPresets()]);
    set({ config, configError: null, chats: list.chats, chatsMore: !!list.more, folders: list.folders, presets, webSearch: config.webSearch && settingsNow().ai.webSearch });
    void loadShared();
    void loadSkills();
    void loadMcpPrompts();
    if (!!config.models.length !== !!useApp.getState().info?.aiEnabled) void refreshInfo();
  } catch (e) {
    set({ configError: (e as Error).message });
  }
}

/** Prompts of the MCP servers for the /-menu (servers that fail are left out by the server). */
export async function loadMcpPrompts() {
  if (!get().config?.mcp?.servers.length) return set({ mcpPrompts: [] });
  try {
    set({ mcpPrompts: await api.aiMcpPrompts() });
  } catch {
    set({ mcpPrompts: [] });
  }
}

/** The skills for the /-menu (after an import or a change in the settings, too). */
export async function loadSkills() {
  if (!get().config?.skills?.enabled) return set({ skills: [] });
  try {
    set({ skills: await api.aiSkills() });
  } catch {
    set({ skills: [] });
  }
}

/** `quiet`: no message when it fails (the live channel reloads in the background). */
export async function reloadChats(o: { quiet?: boolean } = {}) {
  try {
    // As many as loaded (older pages stay after an answer ended).
    const list = await api.aiChats({ limit: get().chatLimit });
    // The server never lists temporary chats: the open one stays in the sidebar until it is left (B-10; the live
    // channel reloads the list while it is open, R3-T08).
    const open = get().chat;
    const temp = open?.temporary && !list.chats.some((c) => c.id === open.id) ? get().chats.find((c) => c.id === open.id) : undefined;
    set({ chats: temp ? [temp, ...list.chats] : list.chats, chatsMore: !!list.more, folders: list.folders });
    void loadShared();
    if (get().archived) set({ archived: (await api.aiChats({ archived: true })).chats });
  } catch (e) {
    if (!o.quiet) toastError(e);
  }
}

let sharedLoading: Promise<void> | null = null;

/**
 * "Mit mir geteilt" (2.25, package B): folders and chats of others. Quiet – the section just stays as it was when it
 * fails. The share lists of own shared folders (avatar stacks) are fetched again too.
 */
export function loadShared(): Promise<void> {
  if (sharedLoading) return sharedLoading;
  sharedLoading = (async () => {
    try {
      set({ shared: await api.aiShared() });
    } catch {
      /* the section keeps what it had */
    } finally {
      sharedLoading = null;
    }
    const sharedFolders = get().folders.filter((f) => f.sharedWith);
    set({ folderShares: Object.fromEntries(Object.entries(get().folderShares).filter(([id]) => sharedFolders.some((f) => f.id === id))) });
    for (const f of sharedFolders) void loadFolderShares(f.id);
  })();
  return sharedLoading;
}

/** The share list of an own folder (avatar stack); quietly nothing when it fails. */
export async function loadFolderShares(id: string) {
  try {
    const r = await api.aiFolderShares(id);
    set({ folderShares: { ...get().folderShares, [id]: r.shares } });
  } catch {
    /* no stack */
  }
}

/** A chat the user only reads (2.25): from "Mit mir geteilt" or someone else's chat in an own folder. */
function readsOnly(id: string): boolean {
  const c = get().chat;
  if (c?.id === id) return chatAccess(c) !== 'own';
  return !!get().shared?.chats.some((x) => x.id === id) || get().chats.some((x) => x.id === id && chatAccess(x) !== 'own');
}

/**
 * A chat the user only read is no longer shared with them (share taken back, group left, chat moved out of the
 * folder, 2.25): out of the view and the lists with "Nicht mehr geteilt"; the AI mode goes back to a new chat (the
 * vault's panel just starts empty).
 */
function lostShare(id: string) {
  const inPanel = panelChatId() === id;
  forgetDeletedChat(id);
  if (get().shared) set({ shared: { ...get().shared!, chats: get().shared!.chats.filter((c) => c.id !== id) } });
  toast(t('Nicht mehr geteilt'), 'info');
  if (!inPanel && (typeof location === 'undefined' || location.hash.includes(id))) navigate({ name: 'ai', chatId: null }, true);
}

/** "Ältere Chats laden" (2.24, K1-07): one page more. */
export async function loadOlderChats() {
  set({ chatLimit: get().chatLimit + CHAT_PAGE });
  await reloadChats();
}

/** The sidebar searches from two letters on (like Spotlight). */
export const SEARCH_MIN = 2;
/** Key of a search of the sidebar: the query, in the archive or not. */
export const searchKey = (q: string, archived: boolean) => `${archived ? 'archive' : 'chats'}:${q.trim()}`;
let searchRun = 0;

/**
 * Searches the chats (2.18.2, Q-47): title and messages, with a snippet and the message found; in the archive view
 * the archive. The newest search wins (an answer of an older one arriving later is dropped).
 */
export async function searchChats(q: string, archived = false) {
  const n = ++searchRun;
  if (q.trim().length < SEARCH_MIN) return set({ results: null, resultsFor: null });
  try {
    const hits = await api.searchAiChats(q.trim(), { limit: 50, archived });
    if (n === searchRun) set({ results: hits, resultsFor: searchKey(q, archived) });
  } catch (e) {
    if (n !== searchRun) return;
    set({ results: [], resultsFor: searchKey(q, archived) });
    toastError(e);
  }
}

/** The chat `id` once it is open (null when another one opens instead or it takes longer than `wait`). */
function openedChat(id: string, wait = 8000): Promise<AiChatDTO | null> {
  const ready = () => {
    const s = get();
    return s.chat?.id === id && !s.loadingChat ? s.chat : null;
  };
  const now = ready();
  if (now) return Promise.resolve(now);
  return new Promise((resolve) => {
    const done = (c: AiChatDTO | null) => {
      stop();
      clearTimeout(timer);
      resolve(c);
    };
    const stop = useAi.subscribe(() => {
      const c = ready();
      if (c) done(c);
    });
    const timer = setTimeout(() => done(null), wait);
  });
}

/**
 * A chat search hit (sidebar and Spotlight, Q-47): opens its chat, shows the variant holding the message found,
 * scrolls to it and marks it briefly. A hit of the title alone only opens the chat. While an answer runs the variant
 * stays (switching would hide the running answer): then it only jumps when the message is visible anyway.
 * (Not `openSearchHit` of lib/search-jump.ts, which opens a note.)
 */
export async function openChatHit(hit: Pick<AiChatSearchHit, 'id' | 'messageId'>) {
  navigate({ name: 'ai', chatId: hit.id });
  if (!hit.messageId) return false;
  const chat = await openedChat(hit.id);
  if (!chat) return false;
  const leaf = leafShowing(chat, hit.messageId);
  if (leaf) {
    if (isChatBusy(chat, get().streams)) return false;
    set({ chat: { ...chat, currentLeafId: leaf } });
    api.updateAiChat(chat.id, { currentLeafId: leaf }).catch(toastError);
  } else if (!chat.messages.some((m) => m.id === hit.messageId)) return false;
  return revealMessage(hit.messageId);
}

export async function loadArchive(show: boolean) {
  if (!show) return set({ archived: null });
  try {
    set({ archived: (await api.aiChats({ archived: true })).chats });
  } catch (e) {
    toastError(e);
  }
}

const composers = new Map<string, Composer>();
/** Key of the input of a new chat (not yet sent). */
const DRAFT = '';
const composerNow = (): Composer => {
  const { think, effort, webSearch, mcpOverride, toolsOverride } = get();
  return { think, effort, webSearch, mcpOverride, toolsOverride };
};
const composerDefaults = (): Composer => ({ think: null, effort: null, webSearch: !!get().config?.webSearch && settingsNow().ai.webSearch, mcpOverride: {}, toolsOverride: {} });

/** The input's switches for a question to `modelId`: web search, thinking, MCP servers, tools (also used by the live mode). */
export function composerOptions(modelId: string | null | undefined): Pick<AiSendMessageInput, 'webSearch' | 'think' | 'effort' | 'mcp' | 'tools'> {
  const { webSearch, think, effort, config, mcpOverride, toolsOverride } = get();
  const model = config?.models.find((m) => m.id === modelId);
  return {
    ...(webSearch && config?.webSearch ? { webSearch: true } : {}),
    ...(model?.thinking && think !== null ? { think } : {}),
    ...(model?.thinking && effort ? { effort } : {}),
    // Only when the user switched servers: else the server's defaults (or the folder's choice) apply.
    ...(Object.keys(mcpOverride).length ? { mcp: (config?.mcp?.servers ?? []).filter((m) => mcpOverride[m.id] ?? m.defaultOn).map((m) => m.id) } : {}),
    ...(Object.keys(toolsOverride).length ? { tools: toolsOverride } : {}),
  };
}

/** A chat the live mode started from the new-chat input: it opens with that input's switches, not the defaults. */
export function keepComposerFor(chatId: string) {
  if (!get().chat) composers.set(chatId, composerNow());
}

let opening = 0;
/**
 * Shows a chat (null: a new one). Resolves false when it could not be loaded (deleted meanwhile). `stay` (the vault's
 * AI panel, 2.18.2 Q-16): it stays where it is then – empty, no jump into the AI mode, no message for a deleted chat.
 */
export async function openChat(id: string | null, opts: { stay?: boolean } = {}): Promise<boolean> {
  // The newest call wins: a load of another chat still running is dropped (its result is ignored).
  const n = ++opening;
  const prev = get().chat;
  if (prev?.id === id) {
    // Already shown: only end the loading state of the dropped load (it would never be reset otherwise).
    if (get().loadingChat) set({ loadingChat: false });
    // The panel opens again on the chat it still holds: checked quietly, it may be gone or have grown elsewhere (Q-58).
    if (id && opts.stay) void recheckChat(id);
    return true;
  }
  // A temporary chat being left is gone at once (also from the view while the next chat loads).
  if (prev?.temporary) {
    discardTemporary(prev.id);
    set({ chat: null });
  }
  // The input of the chat (or new chat) being left is kept for coming back. A deleted temporary chat keeps nothing;
  // while another chat still loads (no chat shown) the input is not the new chat's, so the draft stays as it was.
  if (prev) {
    if (!prev.temporary) composers.set(prev.id, composerNow());
  } else if (!get().draftFolder && !get().loadingChat) composers.set(DRAFT, composerNow());
  if (!id) {
    set({ chat: null, loadingChat: false, ...(prev ? (composers.get(DRAFT) ?? composerDefaults()) : {}) });
    return true;
  }
  set({ loadingChat: true });
  try {
    const chat = await api.aiChat(id);
    if (n === opening) {
      set({ chat: keepPendingUi(chat), loadingChat: false, ...(composers.get(id) ?? composerFromChat(chat, get().config) ?? composerDefaults()) });
      syncListAttention(chat);
    }
    return true;
  } catch (e) {
    if (n !== opening) return false;
    // Read before it leaves the lists: a chat of someone else that is gone was taken back, not deleted (2.25).
    const wasShared = readsOnly(id);
    set({ chat: null, loadingChat: false, ...(composers.get(DRAFT) ?? composerDefaults()) });
    // Deleted elsewhere: it leaves the lists too, not only the view (Q-124).
    if (isNotFound(e)) forgetDeletedChat(id);
    if (opts.stay) {
      // A chat deleted elsewhere is no news for the panel: it just starts empty.
      if (!isNotFound(e)) toastError(e);
    } else {
      if (isNotFound(e)) toast(wasShared ? t('Nicht mehr geteilt') : t('Der Chat wurde inzwischen gelöscht.'), 'info');
      else toastError(e);
      navigate({ name: 'ai', chatId: null }, true);
    }
    return false;
  }
}

/** Lists kept outside the store (the panel's "Frühere Chats") hear of a deleted chat (Q-97). */
const goneListeners = new Set<(id: string) => void>();
export function onChatGone(fn: (id: string) => void): () => void {
  goneListeners.add(fn);
  return () => {
    goneListeners.delete(fn);
  };
}
function chatGoneNow(id: string) {
  for (const fn of goneListeners) fn(id);
}

/** A chat deleted elsewhere (another tab or device): out of the view, the lists, the panel's memory and the drafts. */
function forgetDeletedChat(id: string) {
  chatGoneNow(id);
  dropFromLists(id);
  // What was typed into it and not sent yet is not lost: it waits in the new chat's input (R3-T02, the live channel
  // can empty the view while the user types).
  if (panelChatId() === id) moveDraft(`panel:${id}`, 'panel:new');
  if (get().chat?.id === id) moveDraft(chatDraftKey(id), chatDraftKey(null));
  clearChatDrafts(id);
  if (panelChatId() === id) rememberPanelChat(null);
  if (get().chat?.id === id) set({ chat: null, ...(composers.get(DRAFT) ?? composerDefaults()) });
}

const isNotFound = (e: unknown) => (e as { status?: number } | null)?.status === 404;

/**
 * After a failed request about a chat (Q-124): when it was deleted elsewhere (404, and the chat itself is gone), it is
 * forgotten everywhere with a short note instead of "Chat nicht gefunden". True when that was the case.
 */
export async function forgetIfGone(id: string, e: unknown): Promise<boolean> {
  if (!isNotFound(e) || !(await chatGone(id))) return false;
  forgetDeletedChat(id);
  toast(t('Der Chat wurde inzwischen gelöscht.'), 'info');
  return true;
}

/** Asks the server whether a chat still exists (a 404 when sending can mean other things). */
async function chatGone(id: string): Promise<boolean> {
  try {
    await api.aiChat(id);
    return false;
  } catch (e) {
    return isNotFound(e);
  }
}

/** Loads the shown chat once more without a loading state: newer messages come in, a deleted chat goes (Q-58). */
async function recheckChat(id: string) {
  // Another chat opened (or one was started) meanwhile: the answer is for a view that is gone.
  const n = opening;
  try {
    const chat = await api.aiChat(id);
    const local = get().chat;
    // Not while an answer of it runs here (the stream is newer than the server's copy), not over a newer copy here.
    if (n !== opening || local?.id !== id || Object.values(get().streams).some((s) => s.chatId === id) || chat.updatedAt < local.updatedAt) return;
    // Messages here the server's copy does not know yet (a question asked and answered while it was on its way).
    const known = new Set(chat.messages.map((m) => m.id));
    if (local.messages.some((m) => !known.has(m.id))) return;
    // A model chosen here whose PATCH is still on its way stays (setChatModel).
    set({ chat: keepPendingUi(modelSync.has(id) ? { ...chat, modelId: local.modelId } : chat) });
    syncListTitle(chat);
    syncListAttention(chat);
  } catch (e) {
    if (n === opening && isNotFound(e)) {
      if (readsOnly(id)) lostShare(id);
      else forgetDeletedChat(id);
    }
  }
}

/** Removes a chat from the sidebar's lists (chats, archive, search results). */
function dropFromLists(id: string) {
  const drop = <T extends { id: string }>(list: T[] | null) => list?.filter((x) => x.id !== id) ?? null;
  set({ chats: drop(get().chats)!, archived: drop(get().archived), results: drop(get().results) });
}

/** A temporary chat is deleted when it is left (also when the chat view closes) and leaves the sidebar at once. */
export function discardTemporary(id: string) {
  dropFromLists(id);
  clearChatDrafts(id);
  if (Object.values(get().streams).some((s) => s.chatId === id)) {
    // Still answering: delete once done.
    const unsub = useAi.subscribe((st) => {
      if (!Object.values(st.streams).some((s) => s.chatId === id)) {
        unsub();
        api.deleteAiChat(id).catch(() => undefined);
      }
    });
    return;
  }
  deletingHere(id);
  api.deleteAiChat(id).catch(() => undefined);
}

export function leaveAi() {
  const c = get().chat;
  if (c?.temporary) {
    discardTemporary(c.id);
    set({ chat: null });
  }
  set({ temporary: false, draftSettings: EMPTY_DRAFT, draftPreset: undefined, draftText: null });
}

/** Reloads the open chat (an answer that runs on the server without a stream in this tab). */
/** The stamp of the chat as last polled (2.24, K1-06): an unchanged chat is not sent again. */
let polled: { id: string; stamp: string } | null = null;

/**
 * Loads the open chat again. `poll`: called by the polling while an answer runs on the server – the server answers
 * "unchanged" while nothing moved (only then, so any other refresh still replaces local state with the server's).
 */
/**
 * The open chat catches up when its window comes back (R2-F05): another tab or device may have asked, queued or
 * answered meanwhile. Without it a second tab kept the old state (no running answer shown, its question refused with
 * 409 and queued unseen). Only while nothing streams here; unchanged chats cost one small request (`since`).
 */
export function refreshOnReturn(): () => void {
  const back = () => {
    if (document.visibilityState !== 'visible') return;
    const c = get().chat;
    if (c && !isChatBusy(c, get().streams)) void refreshChat({ poll: true });
  };
  document.addEventListener('visibilitychange', back);
  window.addEventListener('focus', back);
  return () => {
    document.removeEventListener('visibilitychange', back);
    window.removeEventListener('focus', back);
  };
}

/* ---------------- live channel (2.25, D1, R2-F08) ---------------- */

/** Waits before connecting again after the stream ended or failed (growing; reset after a stream that lasted a minute). */
export const LIVE_BACKOFF_MS = [1000, 3000, 10_000, 30_000];
/** Events close together are taken as one (an answer streaming, a rename with its tags). */
export const LIVE_DEBOUNCE_MS = 150;
/** A stream that lasted this long counts as healthy: the next reconnect starts with the shortest wait again. */
const LIVE_HEALTHY_MS = 60_000;
/** Every live event also goes out as this window event (for views outside the store, e.g. scheduled tasks, shares). */
export const LIVE_EVENT = 'vault:ai-live';

let liveUsers = 0;
let liveStop: AbortController | null = null;
let liveChatTimer: ReturnType<typeof setTimeout> | null = null;
/** The chats the pending `liveChatLater` is about (`'all'`: a resync). Another chat opened meanwhile is not reloaded. */
let liveChatIds: Set<string> | 'all' = new Set();
let liveListTimer: ReturnType<typeof setTimeout> | null = null;

/** Chats this tab deletes itself: their `chat.deleted` may arrive before the answer of the delete (no "deleted elsewhere" note). */
const deletedHere = new Set<string>();
function deletingHere(id: string) {
  deletedHere.add(id);
  setTimeout(() => deletedHere.delete(id), 30_000);
}

/** Whether the live channel is connected right now (tests, diagnostics). */
export const liveState = { connected: false, connects: 0 };

/**
 * Opens the live channel while the AI mode or a vault's AI panel is shown (one stream per tab, however many views ask
 * for it). Other tabs and devices then show new questions, answers, renames, moves and deletes at once – not only
 * when the window comes back (`refreshOnReturn`, which stays as the fallback, like the polling while an answer runs).
 * Returns the cleanup.
 */
export function connectLive(): () => void {
  liveUsers++;
  if (liveUsers === 1) {
    liveStop = new AbortController();
    void runLive(liveStop.signal);
  }
  let done = false;
  return () => {
    if (done) return;
    done = true;
    liveUsers--;
    if (liveUsers === 0) {
      liveStop?.abort();
      liveStop = null;
      liveState.connected = false;
    }
  };
}

async function runLive(signal: AbortSignal) {
  let tries = 0;
  let first = true;
  while (!signal.aborted) {
    const opened = Date.now();
    try {
      for await (const ev of api.aiEvents(signal)) {
        if (ev.type === 'hello') {
          liveState.connected = true;
          liveState.connects++;
          // Whatever happened while the stream was down was missed: catch up once.
          if (!first) liveResync();
          first = false;
          continue;
        }
        onLiveEvent(ev);
      }
    } catch {
      // Offline, 403 (Ask AI off), 503 (server full), 429: the views still poll and catch up on return.
    }
    liveState.connected = false;
    if (signal.aborted) return;
    if (Date.now() - opened > LIVE_HEALTHY_MS) tries = 0;
    const ms = LIVE_BACKOFF_MS[Math.min(tries++, LIVE_BACKOFF_MS.length - 1)];
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, ms);
      signal.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true });
    });
  }
}

/** Reacts to one event of the live channel (exported for tests). */
export function onLiveEvent(ev: AiLiveEvent) {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(LIVE_EVENT, { detail: ev }));
  switch (ev.type) {
    case 'chat.changed':
      // The tab that streams the answer moves the chat in its list itself.
      if (ev.meta && !Object.values(get().streams).some((st) => st.chatId === ev.chatId)) liveListLater();
      if (get().chat?.id === ev.chatId) liveChatLater(ev.chatId);
      return;
    case 'goal':
    case 'queue':
      if (get().chat?.id === ev.chatId) liveChatLater(ev.chatId);
      return;
    case 'chat.deleted':
      if (deletedHere.has(ev.chatId)) return;
      // A chat of someone else deleted by its owner leaves "Mit mir geteilt" (2.25).
      if (get().shared?.chats.some((c) => c.id === ev.chatId)) set({ shared: { ...get().shared!, chats: get().shared!.chats.filter((c) => c.id !== ev.chatId) } });
      // Gone in another tab or device: out of the view and the lists here too (nothing of it was in the event).
      if (get().chat?.id === ev.chatId || get().chats.some((c) => c.id === ev.chatId) || panelChatId() === ev.chatId) {
        const open = get().chat?.id === ev.chatId;
        forgetDeletedChat(ev.chatId);
        if (open) toast(t('Der Chat wurde inzwischen gelöscht.'), 'info');
      }
      return;
    case 'chat.created':
    case 'folder.changed':
      liveListLater();
      return;
    case 'share.changed': {
      // What the user may see changed (2.25): the lists (with "Mit mir geteilt"), and a chat of someone else that is
      // open is asked for again – a 404 then says "Nicht mehr geteilt".
      liveListLater();
      const open = get().chat;
      if (open && chatAccess(open) !== 'own') liveChatLater(open.id);
      return;
    }
    case 'resync':
      liveResync();
      return;
    default:
      return;
  }
}

function liveResync() {
  liveListLater();
  liveChatLater();
}

function liveListLater() {
  if (liveListTimer) return;
  liveListTimer = setTimeout(() => {
    liveListTimer = null;
    void reloadChats({ quiet: true });
  }, LIVE_DEBOUNCE_MS);
}

/** Reloads the open chat a little later – only if it is still one the events were about (`chatId`; none: any). */
function liveChatLater(chatId?: string) {
  if (!chatId) liveChatIds = 'all';
  else if (liveChatIds !== 'all') liveChatIds.add(chatId);
  if (liveChatTimer) return;
  liveChatTimer = setTimeout(() => {
    liveChatTimer = null;
    const ids = liveChatIds;
    liveChatIds = new Set();
    const c = get().chat;
    // Not while this tab streams the answer itself (the stream is newer) or while another chat loads. Not another chat
    // opened (or just started here) since the event: under load the timer fired between the new chat's creation and the
    // first event of its answer and loaded a copy without the answer (pack2140-tools under load, 2.25.1).
    if (!c || (ids !== 'all' && !ids.has(c.id)) || get().loadingChat || Object.values(get().streams).some((st) => st.chatId === c.id)) return;
    void refreshChat({ poll: true });
  }, LIVE_DEBOUNCE_MS);
}

/**
 * Answers of the open chat started here (per chat, counted in `applyMeta`): a copy of the server asked for before one of
 * them started knows nothing of it and must not replace the chat – it took the approval card (and the answer) of a new
 * chat away while it waited for the OK, under load (pack2140-tools, 2.25.1). Also when that answer ended meanwhile.
 */
const streamStarts = new Map<string, number>();

export async function refreshChat(opts: { poll?: boolean } = {}) {
  const c = get().chat;
  if (!c) return;
  const started = streamStarts.get(c.id) ?? 0;
  try {
    let chat: AiChatDTO;
    if (opts.poll) {
      const r = await api.aiChatSince(c.id, polled?.id === c.id ? polled.stamp : undefined);
      polled = { id: c.id, stamp: r.stamp };
      if (r.unchanged || !r.chat) return;
      chat = r.chat;
    } else {
      chat = await api.aiChat(c.id);
      polled = null;
    }
    if ((streamStarts.get(chat.id) ?? 0) !== started) {
      // Older than an answer that started here meanwhile: dropped (the next poll asks again in full).
      polled = null;
      return;
    }
    if (get().chat?.id === chat.id) {
      set({ chat: keepPendingUi(chat) });
      syncListTitle(chat);
      syncListAttention(chat);
      // The answer ended on the server: its title is made after "done", once the polling is over (Q-60, B4).
      if (!chat.title && c.messages.some((m) => m.status === 'streaming') && !chat.messages.some((m) => m.status === 'streaming')) titleLater(chat.id);
      followServerWork(chat.id);
    }
  } catch (e) {
    // Deleted elsewhere: no endless polling against a 404. A chat of someone else: no longer shared (2.25).
    if (isNotFound(e) && get().chat?.id === c.id) {
      if (chatAccess(c) !== 'own') lostShare(c.id);
      else forgetDeletedChat(c.id);
    }
  }
}

/** Delays after an answer ended on the server at which the chat is loaded again for its title. */
export const TITLE_RETRY_MS = [3000, 10_000];
function titleLater(id: string) {
  for (const ms of TITLE_RETRY_MS)
    setTimeout(() => {
      const c = get().chat;
      if (c?.id === id && !c.title) void refreshChat();
    }, ms);
}

/**
 * The title of a chat loaded again (an answer that ran on the server after a reload, without a stream here) also in
 * the sidebar's lists – the header had it, the list still said "Neuer Chat" (Q-60).
 */
function syncListTitle(chat: Pick<AiChatDTO, 'id' | 'title'>) {
  const fix = <T extends { id: string; title: string }>(list: T[] | null) => (list?.some((x) => x.id === chat.id && x.title !== chat.title) ? list.map((x) => (x.id === chat.id ? { ...x, title: chat.title } : x)) : list);
  const { chats, archived, results } = get();
  const next = { chats: fix(chats)!, archived: fix(archived), results: fix(results) };
  if (next.chats !== chats || next.archived !== archived || next.results !== results) set(next);
}

/* ---------------- chat state helpers ---------------- */

const patchChat = (chatId: string, fn: (c: AiChatDTO) => AiChatDTO) => {
  const c = get().chat;
  if (c && c.id === chatId) set({ chat: fn(c) });
};

const upsertMessage = (c: AiChatDTO, m: AiMessageDTO): AiChatDTO => {
  const i = c.messages.findIndex((x) => x.id === m.id);
  const messages = i < 0 ? [...c.messages, m] : c.messages.map((x) => (x.id === m.id ? m : x));
  return { ...c, messages };
};

/**
 * The hint of a chat in the list (2.25.1, D1) as this tab's own stream tells it: the live channel's event for the chat
 * is skipped while this tab streams it, so the card appearing or going and the answer's end are put in here.
 */
function setListAttention(chatId: string, attention: AiChatAttention | undefined) {
  const list = get().chats;
  const at = list.findIndex((x) => x.id === chatId);
  if (at < 0 || JSON.stringify(list[at].attention) === JSON.stringify(attention)) return;
  set({ chats: list.map((x, i) => (i === at ? { ...x, attention } : x)) });
}

/**
 * The server's copy of a chat carries its hint (D1V-01): a chat opened or reloaded here puts it into the list – the
 * list may be older (a branch switched, a comparison chosen, an answer that ended while this tab did not listen).
 * Not while this tab streams an answer of it (the stream is newer).
 */
function syncListAttention(chat: Pick<AiChatDTO, 'id' | 'attention'>) {
  if (Object.values(get().streams).some((st) => st.chatId === chat.id)) return;
  setListAttention(chat.id, chat.attention);
}

const touchSummary = (chatId: string, patch: Partial<AiChatSummary> = {}) => {
  const list = get().chats;
  const cur = list.find((x) => x.id === chatId);
  if (!cur) return;
  const next = { ...cur, ...patch, updatedAt: patch.updatedAt ?? new Date().toISOString() };
  set({ chats: [next, ...list.filter((x) => x.id !== chatId)] });
};

/** Visible messages of the open chat (current variant path). */
export function visibleMessages(chat: AiChatDTO | null): AiMessageDTO[] {
  if (!chat) return [];
  return messagePath(chat.messages, chat.currentLeafId);
}

/* ---------------- streaming ---------------- */

// Text deltas are applied in small batches (one render per frame instead of per token), in their order:
// thoughts after text are a new round of thinking (extra.steps, shown where they happened).
const pending = new Map<string, { chatId: string; pieces: { kind: 'text' | 'reasoning'; text: string }[] }>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;
function queueDelta(chatId: string, messageId: string, text: string, kind: 'text' | 'reasoning' = 'text') {
  const p = pending.get(messageId) ?? { chatId, pieces: [] };
  const last = p.pieces.at(-1);
  if (last?.kind === kind) last.text += text;
  else p.pieces.push({ kind, text });
  pending.set(messageId, p);
  flushTimer ??= setTimeout(flush, 40);
}
/** The message with the pieces appended (content, reasoning and the order of the parts). */
function withPieces(m: AiMessageDTO, pieces: { kind: 'text' | 'reasoning'; text: string }[]): AiMessageDTO {
  let { content, reasoning } = m;
  let steps = m.extra.steps ?? [];
  for (const p of pieces) {
    const from = p.kind === 'text' ? content.length : reasoning.length;
    if (p.kind === 'text') content += p.text;
    else reasoning += p.text;
    steps = addStep(steps, p.kind, from, from + p.text.length);
  }
  return { ...m, content, reasoning, extra: { ...m.extra, steps } };
}
/** The model writes its answer: a held tool call ends at once (2.16.0; it showed "Nutzt …" below the new text). */
const WRITING: Partial<StreamInfo> = { phase: null, phaseHoldUntil: undefined, phaseClearPending: false };
function flush() {
  if (flushTimer) clearTimeout(flushTimer);
  flushTimer = null;
  if (!pending.size) return;
  const streams = { ...get().streams };
  for (const [messageId, { chatId, pieces }] of pending) {
    const text = pieces.filter((p) => p.kind === 'text').map((p) => p.text).join('');
    const reasoning = pieces.filter((p) => p.kind === 'reasoning').map((p) => p.text).join('');
    patchChat(chatId, (c) => ({ ...c, messages: c.messages.map((m) => (m.id === messageId ? withPieces(m, pieces) : m)) }));
    const s = streams[messageId];
    if (s) streams[messageId] = { ...s, lastDeltaAt: Date.now(), chars: s.chars + text.length + reasoning.length, thinking: !text && (s.thinking || !!reasoning), ...(text ? WRITING : phaseEnd(messageId, s)) };
  }
  pending.clear();
  set({ streams });
}

/** The phase ends (text, a finished step, sources) – a held tool call only when its hold is over. */
function phaseEnd(messageId: string, s: StreamInfo): Partial<StreamInfo> {
  const { patch, retryInMs } = clearPhase(s, Date.now());
  if (retryInMs != null)
    setTimeout(() => {
      const now = get().streams[messageId];
      const done = now && settlePhase(now, Date.now());
      if (done) patchStream(messageId, done);
    }, retryInMs + 10);
  return patch;
}
const endPhase = (messageId: string) => {
  const s = get().streams[messageId];
  if (s) patchStream(messageId, phaseEnd(messageId, s));
};

const patchStream = (messageId: string, patch: Partial<StreamInfo>) => {
  const s = get().streams[messageId];
  if (s) set({ streams: { ...get().streams, [messageId]: { ...s, ...patch } } });
};

const patchExtra = (chatId: string, messageId: string, patch: Partial<AiMessageExtra>) =>
  patchChat(chatId, (c) => ({ ...c, messages: c.messages.map((m) => (m.id === messageId ? { ...m, extra: { ...m.extra, ...patch } } : m)) }));

/** Stores the new question and the (still empty) answer of a stream. Idempotent. */
/** The later of two server times (ISO): the open chat changed with a message here (a check older than that is dropped). */
const laterOf = (a: string, b: string) => (b > a ? b : a);

function applyMeta(chatId: string, ev: Extract<AiStreamEvent, { type: 'meta' }>) {
  // The second answer of a comparison (2.19, K11) leaves the chat's model as it is (the server does too).
  const compared = !!ev.message.extra.arena;
  patchChat(chatId, (c) => {
    let next = c;
    if (ev.userMessage) next = upsertMessage(next, ev.userMessage);
    next = upsertMessage(next, ev.message);
    return { ...next, currentLeafId: ev.message.id, modelId: compared ? c.modelId : ev.message.modelId, updatedAt: laterOf(c.updatedAt, ev.message.createdAt) };
  });
  if (!get().streams[ev.message.id]) {
    streamStarts.set(chatId, (streamStarts.get(chatId) ?? 0) + 1);
    set({ streams: { ...get().streams, [ev.message.id]: { chatId, messageId: ev.message.id, startedAt: Date.now(), lastDeltaAt: null, chars: 0 } } });
  }
  // A new answer runs: whatever the last one left (an error) is no longer the chat's state.
  touchSummary(chatId, { ...(compared ? {} : { modelId: ev.message.modelId }), attention: undefined });
}

async function consume(chatId: string, events: AsyncGenerator<AiStreamEvent>) {
  let messageId: string | null = null;
  try {
    for await (const ev of events) {
      if (ev.type === 'meta') {
        messageId = ev.message.id;
        applyMeta(chatId, ev);
      } else if (ev.type === 'delta' && messageId) {
        queueDelta(chatId, messageId, ev.text);
      } else if (ev.type === 'reasoning' && messageId) {
        queueDelta(chatId, messageId, ev.text, 'reasoning');
      } else if (ev.type === 'status' && messageId) {
        // Text and thoughts still queued come first: their flush would reset the phase right after it was set.
        flush();
        // A search of the model in the middle of its answer: a step between the rounds of thinking and text.
        if (ev.phase === 'search' && ev.queries?.length) {
          const id = messageId;
          patchChat(chatId, (c) => ({
            ...c,
            messages: c.messages.map((m) => (m.id === id && m.extra.steps?.length ? { ...m, extra: { ...m.extra, steps: [...m.extra.steps, { kind: 'search', queries: ev.queries! }] } } : m)),
          }));
        }
        patchStream(messageId, { ...enterPhase(ev.phase, ev.tool, Date.now()), ...(ev.queries ? { queries: ev.queries } : {}), ...(ev.count ? { pages: ev.count } : {}), ...(ev.progress !== undefined ? { progress: ev.progress } : {}) });
      } else if (ev.type === 'image_preview' && messageId) {
        patchStream(messageId, { preview: `data:${ev.mime};base64,${ev.data}` });
      } else if (ev.type === 'tool' && messageId) {
        // A tool call starts or ends: its step, where it happened (also before the first text).
        flush();
        const id = messageId;
        patchChat(chatId, (c) => ({ ...c, messages: c.messages.map((m) => (m.id === id ? { ...m, extra: { ...m.extra, steps: upsertToolStep(m.extra.steps ?? [], ev.step) } } : m)) }));
        if (ev.step.state !== 'running') endPhase(messageId);
        // 2.28 (C-7): a course map open beside the chat shows what the AI just changed.
        if (ev.step.state === 'done' && ev.step.source === 'vault' && COURSE_MAP_TOOLS.has(ev.step.tool)) window.dispatchEvent(new Event(COURSE_MAP_CHANGED));
      } else if (ev.type === 'approval' && messageId) {
        flush();
        patchExtra(chatId, messageId, { pendingApproval: ev.approval ?? undefined });
        setListAttention(chatId, ev.approval ? { kind: 'approval', messageId, tool: ev.approval.tool } : undefined);
        if (!ev.approval) endPhase(messageId);
      } else if (ev.type === 'ask' && messageId) {
        flush();
        patchExtra(chatId, messageId, { pendingAsk: ev.ask ?? undefined });
        setListAttention(chatId, ev.ask && ev.ask.answer === undefined && !ev.ask.skipped ? { kind: 'approval', messageId, ask: true } : undefined);
        if (!ev.ask || ev.ask.answer !== undefined || ev.ask.skipped) endPhase(messageId);
      } else if (ev.type === 'sources' && messageId) {
        patchExtra(chatId, messageId, { sources: ev.sources });
        endPhase(messageId);
      } else if (ev.type === 'followups') {
        patchExtra(chatId, ev.messageId, { followUps: ev.items });
      } else if (ev.type === 'memory') {
        patchExtra(chatId, ev.messageId, { memories: ev.items });
      } else if (ev.type === 'done' || (ev.type === 'error' && ev.final)) {
        flush();
        const final = ev.type === 'done' ? ev.message : ev.final!;
        patchChat(chatId, (c) => ({ ...upsertMessage(c, final), updatedAt: laterOf(c.updatedAt, final.createdAt) }));
        setListAttention(chatId, final.status === 'error' ? { kind: 'error', messageId: final.id, at: final.createdAt, reason: final.extra.errorReason ?? chatErrorReason({ message: final.error, interrupted: final.extra.interrupted }) } : undefined);
        endStream(final.id);
        afterOwnAnswer(chatId);
      } else if (ev.type === 'error') {
        flush();
        if (messageId) {
          const id = messageId;
          patchChat(chatId, (c) => ({ ...c, messages: c.messages.map((m) => (m.id === id ? { ...m, status: 'error', error: ev.message } : m)) }));
          // The answer's own time, as the server's hint has it (D1V-03): else "seen" here would not match after a reload.
          const at = get().chat?.id === chatId ? get().chat!.messages.find((m) => m.id === id)?.createdAt : undefined;
          setListAttention(chatId, { kind: 'error', messageId: id, at: at ?? new Date().toISOString(), reason: chatErrorReason({ message: ev.message }) });
          endStream(id);
          afterOwnAnswer(chatId);
        } else toastError(new Error(t(ev.message)));
      } else if (ev.type === 'title') {
        patchChat(chatId, (c) => ({ ...c, title: ev.title }));
        syncListTitle({ id: chatId, title: ev.title });
      }
    }
  } catch (e) {
    flush();
    // The connection broke (network, reload): the server keeps generating, the next load shows the result.
    if (messageId) {
      endStream(messageId);
      void refreshChat();
    }
    if ((e as Error).name !== 'AbortError') toastError(e);
  } finally {
    if (messageId && get().streams[messageId]) endStream(messageId);
  }
}

function endStream(messageId: string) {
  const streams = { ...get().streams };
  delete streams[messageId];
  set({ streams });
}

/** Model for the next answer: the chat's, else the one chosen in the empty chat, else the default. */
export function currentModel(): string | null {
  const { chat, draftModel, config } = get();
  const ok = (id: string | null | undefined) => !!id && !!config?.models.some((m) => m.id === id);
  if (chat && ok(chat.modelId)) return chat.modelId;
  if (ok(draftModel)) return draftModel;
  return config?.defaultModel ?? null;
}

/**
 * Sends a question. Without an open chat a new one is created first; the address switches to the chat
 * once the server accepted the message (so the chat view opens with the question already in it).
 * `parentId` undefined = continue the visible conversation. `push`: new history entry (from Spotlight).
 */
export async function ask(
  content: string,
  attachments: AiAttachment[] = [],
  parentId?: string | null,
  opts: {
    push?: boolean;
    fresh?: boolean;
    skills?: string[];
    context?: AiNoteContextInput;
    stay?: boolean;
    modelId?: string;
    image?: AiImageAsk;
    /** Notes and folders as context, "Vault-Wissen" and its vault (2.19, K1/K2; from the input). */
    notes?: AiNoteRef[];
    vaultKnowledge?: boolean;
    vaultScope?: string;
    /** Sent by an interactive view (2.20): what the chip shows. */
    uiInput?: AiUiInput;
    /** The quoted passage of an answer (2.21). */
    quote?: AiQuote;
    /**
     * 2.22: while an answer runs, the question is queued (sent when it ends) or interrupts it (sent now as a
     * correction); `goal`: the text is the goal of the chat (/goal), worked on in turns by the server.
     */
    how?: AskHow;
    /** 2.28 (B2): with `how: 'goal'` – the rounds and the tools allowed beforehand, from the start dialog. */
    goal?: GoalStart;
    /** 2.34: a new chat in this folder (the search of a space); a folder the user cannot see is left out. */
    folderId?: string | null;
  } = {},
) {
  // From Spotlight the chat view may not have loaded yet: models and defaults (web search) first. A chat whose model
  // the loaded list does not know yet (just enabled by an admin) reloads it, instead of answering with the default.
  const known = (id: string | null | undefined) => !id || !!get().config?.models.some((m) => m.id === id);
  if (!get().config || !known(opts.fresh ? null : get().chat?.modelId)) await loadAi();
  if (opts.folderId && !get().folders.some((f) => f.id === opts.folderId) && !get().shared?.folders.some((f) => f.id === opts.folderId)) {
    await loadShared();
  }
  let chat = opts.fresh ? null : get().chat;
  const modelId = opts.modelId ?? currentModel() ?? undefined;
  const created = !chat;
  if (!chat) {
    try {
      // The AI panel in a vault (`stay`) makes plain chats: no folder, never temporary.
      const wanted = opts.folderId && (get().folders.some((f) => f.id === opts.folderId) || get().shared?.folders.some((f) => f.id === opts.folderId)) ? opts.folderId : null;
      const folderId = opts.folderId !== undefined ? wanted : opts.fresh || opts.stay ? null : get().draftFolder;
      chat = await api.createAiChat({ modelId: modelId ?? null, temporary: !opts.fresh && !opts.stay && get().temporary, ...(folderId ? { folderId } : {}) });
      const draft = opts.fresh ? EMPTY_DRAFT : get().draftSettings;
      // Only what was set for this chat: the rest stays as the folder's presets made it.
      const params = Object.fromEntries(Object.entries(draft.params).filter(([, v]) => v !== null)) as Partial<AiParams>;
      const presetId = opts.fresh || opts.stay ? null : (get().draftPreset ?? null);
      if (draft.systemPrompt || Object.keys(params).length || presetId)
        chat = await api.updateAiChat(chat.id, { ...(draft.systemPrompt ? { systemPrompt: draft.systemPrompt } : {}), ...(Object.keys(params).length ? { params } : {}), ...(presetId ? { presetId } : {}) });
      if (!opts.fresh) set({ draftSettings: EMPTY_DRAFT, draftPreset: undefined });
      // "Wissen für diesen Chat" picked before the chat existed (R2-F07): added now, before the first question.
      if (!opts.fresh) await applyDraftKnowledge(opts.stay ? DRAFT_PANEL : DRAFT_MAIN, chat.id);
    } catch (e) {
      if (isModelUnavailable(e)) void loadAi();
      toastError(e);
      throw e;
    }
    opening++;
    set({ chat, chats: [chat, ...get().chats.filter((c) => c.id !== chat!.id)], draftModel: null, loadingChat: false });
  }
  const chatId = chat.id;
  // Queue and interrupt need a chat that has answers (a new one has nothing running): sent normally then.
  if (opts.how === 'goal' || (opts.how && !created)) return sendAutomated(chat, created, content, attachments, modelId, opts);
  const parent = parentId === undefined ? (visibleMessages(chat).at(-1)?.id ?? null) : parentId;
  try {
    const model = get().config?.models.find((m) => m.id === modelId);
    // The values set in the cards of the latest answers go along silently (2.20); a card's own question carries them itself.
    const uiContext = opts.uiInput || model?.kind === 'image' ? [] : silentUiContext(chat, parent);
    const events = api.sendAiMessage(chatId, {
      parentId: parent,
      content,
      attachments: attachments.map((a) => a.id),
      modelId,
      ...composerOptions(modelId),
      ...(opts.skills?.length ? { skills: opts.skills } : {}),
      ...(opts.context ? { context: opts.context } : {}),
      ...(opts.notes?.length && model?.kind !== 'image' ? { notes: opts.notes } : {}),
      ...(opts.vaultKnowledge !== undefined && model?.kind !== 'image' ? { vaultKnowledge: opts.vaultKnowledge, ...(opts.vaultScope ? { vaultScope: opts.vaultScope } : {}) } : {}),
      ...(model?.kind === 'image' ? { image: opts.image ?? imageAsk(chat, model) } : {}),
      ...(opts.uiInput ? { uiInput: opts.uiInput } : {}),
      ...(uiContext.length ? { uiContext } : {}),
      ...(opts.quote && model?.kind !== 'image' ? { quote: opts.quote } : {}),
    });
    // The picture settings stay; a chosen picture and its mask are used once.
    if (model?.kind === 'image' && !opts.image) set({ imageRef: undefined, imageMask: null });
    // The request only starts on the first read: wait for the first event to report errors (rate limit, rights).
    const first = await events.next();
    if (first.done) return;
    if (first.value.type === 'meta') applyMeta(chatId, first.value);
    async function* rest(): AsyncGenerator<AiStreamEvent> {
      yield first.value as AiStreamEvent;
      yield* events;
    }
    void consume(chatId, rest());
    // Comparison mode (2.19, K11): the same question to the second model at once, next to the first answer. Only in
    // the AI mode where it was switched on (the vault's panel asks one model); with one answer at a time (maxParallel
    // 1) the second starts once the first is done.
    const second = get().arenaModel;
    if (!opts.stay && first.value.type === 'meta' && second && second !== modelId && model?.kind !== 'image' && get().config?.models.some((m) => m.id === second && m.kind !== 'image'))
      void regenerate(first.value.message, second, { compare: true, whenFree: true });
    // The views follow the new question (also when it was not sent from their input, e.g. the mask editor).
    window.dispatchEvent(new Event('vault:ai-asked'));
    if ((created || opts.push) && !opts.stay) navigate({ name: 'ai', chatId }, !opts.push);
  } catch (e) {
    // 2.22: an answer already runs in the chat (409 chat_busy, e.g. a goal's turn the server just started and this
    // tab does not see yet): the question is queued instead of failing, and the chat is loaded again.
    if (!created && isChatBusyError(e)) {
      try {
        applyQueued(chatId, await api.queueAiMessage(chatId, queueInput(content, attachments, modelId, opts)));
        void refreshChat();
        return;
      } catch (e2) {
        toastError(e2);
        throw e2;
      }
    }
    // 2.25.1 (CV-02): the model was withdrawn while this page was open – the list is loaded again, so the picker and
    // the hint show what is left and the next try goes to an allowed model (instead of the same 403 again).
    if (isModelUnavailable(e)) void loadAi();
    toastError(e);
    if (created && opts.push && !opts.stay) navigate({ name: 'ai', chatId });
    // The chat was deleted elsewhere (Q-58): never stuck in it. It leaves the lists (and the panel's memory); the panel
    // starts empty, the AI mode goes to a new chat. The question waits in the new chat's input, sending it again starts one.
    // Only when the chat itself is gone: a 404 also means a skill, the message answered, a file or a note not found.
    if (!created && isNotFound(e) && (await chatGone(chatId))) {
      // Only away from it if the user is still on it (they may have opened another chat meanwhile).
      const stillHere = get().chat?.id === chatId;
      forgetDeletedChat(chatId);
      const skill = opts.skills?.length ? get().skills.find((k) => k.id === opts.skills![0]) : undefined;
      appendDraft(opts.stay ? 'panel:new' : chatDraftKey(null), {
        text: content,
        uploads: attachments.map((a) => ({ key: a.id, name: a.name, file: a })),
        command: skill ? { kind: 'skill', id: skill.id, name: skill.name, description: skill.description, group: t('Skills') } : null,
      });
      // The input that sent it does not take it back: it waits in the new chat's input.
      markMovedToDraft(e);
      if (!opts.stay && stillHere) navigate({ name: 'ai', chatId: null }, true);
    }
    throw e;
  }
}

/* ---------------- queue, interrupt, goals (2.22) ---------------- */

export type AskHow = 'queue' | 'interrupt' | 'goal';
/** 2.28 (B2): what the goal's start dialog set. */
export interface GoalStart {
  maxTurns?: number;
  allowedTools?: string[];
}

/** The views follow a new question (as after `ask`). */
const announceAsked = () => {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('vault:ai-asked'));
};

/** The server refused the model: restricted to others, switched off or removed meanwhile (403 `model_unavailable`, 2.25.1). */
export const isModelUnavailable = (e: unknown) => (e as { code?: string } | null)?.code === 'model_unavailable';

/** The server refused a question because an answer already runs in the chat (409, code `chat_busy`). */
export const isChatBusyError = (e: unknown) => (e as { status?: number; code?: string } | null)?.status === 409 && (e as { code?: string }).code === 'chat_busy';
type AskOpts = NonNullable<Parameters<typeof ask>[3]>;

/** The answer running in a chat: the stream here, else one the server runs (after a reload, or sent by itself). */
export function runningAnswer(chatId: string): string | null {
  const s = Object.values(get().streams).find((x) => x.chatId === chatId);
  if (s) return s.messageId;
  const c = get().chat;
  return c?.id === chatId ? (c.messages.filter((m) => m.status === 'streaming').at(-1)?.id ?? null) : null;
}

/** A question as the queue and the interrupt take it: like a message, without its place in the tree. */
function queueInput(content: string, attachments: AiAttachment[], modelId: string | undefined, opts: AskOpts): AiQueueInput {
  return {
    content,
    attachments: attachments.map((a) => a.id),
    ...(modelId ? { modelId } : {}),
    ...composerOptions(modelId),
    ...(opts.skills?.length ? { skills: opts.skills } : {}),
    ...(opts.context ? { context: opts.context } : {}),
    ...(opts.notes?.length ? { notes: opts.notes } : {}),
    ...(opts.vaultKnowledge !== undefined ? { vaultKnowledge: opts.vaultKnowledge, ...(opts.vaultScope ? { vaultScope: opts.vaultScope } : {}) } : {}),
    ...(opts.quote ? { quote: opts.quote } : {}),
  };
}

/** Streams the answer to a question sent by `interrupt` (like `ask`). */
async function streamInterrupt(chatId: string, answerId: string, input: AiQueueInput) {
  const events = api.interruptAiMessage(answerId, input);
  const first = await events.next();
  if (first.done) return;
  if (first.value.type === 'meta') {
    applyMeta(chatId, first.value);
    markInterrupted(chatId, first.value.userMessage?.parentId ?? null);
  }
  async function* rest(): AsyncGenerator<AiStreamEvent> {
    yield first.value as AiStreamEvent;
    yield* events;
  }
  void consume(chatId, rest());
  announceAsked();
}

/**
 * The answer a correction follows has ended on the server. One this tab streams ends by its own stream; one the server
 * ran (a goal's turn, a queued question, seen by loading the chat) would still show "streaming" with its stop button
 * until the chat is loaded again – it is shown as stopped now, its last words come with the next load.
 */
const staleInterrupted = new Set<string>();
function markInterrupted(chatId: string, answerId: string | null) {
  if (!answerId || get().streams[answerId]) return;
  const c = get().chat;
  if (c?.id !== chatId || !c.messages.some((m) => m.id === answerId && m.status === 'streaming')) return;
  staleInterrupted.add(chatId);
  patchChat(chatId, (x) => ({ ...x, messages: x.messages.map((m) => (m.id === answerId ? { ...m, status: 'stopped' as const } : m)) }));
}

/** Puts the result of `POST …/queue` into the chat: the queue, and the messages when it was sent right away. */
function applyQueued(chatId: string, r: Awaited<ReturnType<typeof api.queueAiMessage>>) {
  patchChat(chatId, (c) => {
    let next: AiChatDTO = { ...c, queue: r.queue };
    if (r.sent) {
      if (r.sent.userMessage) next = upsertMessage(next, r.sent.userMessage);
      next = { ...upsertMessage(next, r.sent.answer), currentLeafId: r.sent.answer.id };
    }
    return next;
  });
  if (r.sent) announceAsked();
}

/** `ask` with `how`: queue, interrupt or goal (errors are shown and thrown, so that the input keeps the text). */
async function sendAutomated(chat: AiChatDTO, created: boolean, content: string, attachments: AiAttachment[], modelId: string | undefined, opts: AskOpts) {
  const chatId = chat.id;
  const input = queueInput(content, attachments, modelId, opts);
  try {
    if (opts.how === 'goal') {
      const { content: goal, attachments: _files, ...options } = input;
      const g = await api.setAiGoal(chatId, {
        goal,
        options,
        ...(opts.goal?.maxTurns ? { maxTurns: opts.goal.maxTurns } : {}),
        ...(opts.goal?.allowedTools?.length ? { allowedTools: opts.goal.allowedTools } : {}),
      });
      patchChat(chatId, (c) => ({ ...c, goal: g }));
      if (created && !opts.stay) navigate({ name: 'ai', chatId }, !opts.push);
      announceAsked();
      // The first turn runs on the server: shown by loading the chat (and polling while it runs).
      followServerWork(chatId, true);
      return;
    }
    const running = runningAnswer(chatId);
    if (opts.how === 'interrupt' && running) return await streamInterrupt(chatId, running, input);
    // Nothing runs (any more): the server sends it at once unless others wait.
    applyQueued(chatId, await api.queueAiMessage(chatId, input));
  } catch (e) {
    // The answer did not end in time (409 chat_busy): said in the words of the interrupt, the input keeps the text.
    if (opts.how === 'interrupt' && isChatBusyError(e)) toast(t('Die Antwort ließ sich nicht rechtzeitig unterbrechen. Deine Nachricht steht noch im Eingabefeld.'), 'error', 6000);
    else toastError(e);
    throw e;
  }
}

/** Keeps the queue of the open chat as the server returned it. */
const setQueue = (chatId: string, queue: AiChatDTO['queue']) => patchChat(chatId, (c) => ({ ...c, queue }));
const openChatId = () => get().chat?.id ?? null;

/** Event to the chat input of the open chat: append this text (`detail`), e.g. an edit that came too late. */
export const PUT_TEXT_EVENT = 'vault:ai-put-text';

export async function editQueued(itemId: string, content: string) {
  const id = openChatId();
  if (!id) return;
  try {
    setQueue(id, await api.updateAiQueued(id, itemId, content));
  } catch (e) {
    // Sent meanwhile (409 while it is being sent, 404 once it left the queue): the question went out as it was. The
    // changed text is not lost – it goes into the input, to be sent (or queued) again.
    const status = (e as { status?: number } | null)?.status;
    if (status === 409 || status === 404) {
      editSentMeanwhile(content);
      void refreshChat();
    } else toastError(e);
  }
}

/** The edit of a queued question came too late (it went out as it was): the changed text goes into the input. */
export function editSentMeanwhile(content: string) {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(PUT_TEXT_EVENT, { detail: content }));
  toast(t('Die Nachricht war schon unterwegs und ging unverändert raus. Deine Änderung steht im Eingabefeld.'), 'info', 6000);
}

export async function removeQueued(itemId: string) {
  const id = openChatId();
  if (!id) return;
  // Gone from the rows at once; the server's queue follows.
  patchChat(id, (c) => (c.queue ? { ...c, queue: { ...c.queue, items: c.queue.items.filter((q) => q.id !== itemId) } } : c));
  try {
    setQueue(id, await api.deleteAiQueued(id, itemId));
  } catch (e) {
    toastError(e);
    void refreshChat();
  }
}

export async function reorderQueue(ids: string[]) {
  const id = openChatId();
  if (!id) return;
  patchChat(id, (c) => (c.queue ? { ...c, queue: { ...c.queue, items: ids.flatMap((x) => c.queue!.items.filter((q) => q.id === x)) } } : c));
  try {
    setQueue(id, await api.reorderAiQueue(id, ids));
  } catch (e) {
    toastError(e);
    void refreshChat();
  }
}

/** "Fortsetzen" of a held queue: the first one goes out. */
export async function resumeQueue() {
  const id = openChatId();
  if (!id) return;
  try {
    setQueue(id, await api.resumeAiQueue(id));
    followServerWork(id, true);
  } catch (e) {
    toastError(e);
  }
}

/**
 * "Jetzt senden" of a queued question: while an answer runs it interrupts it (the question leaves the queue);
 * otherwise it goes first and the queue goes on.
 */
export async function sendQueuedNow(item: AiQueuedMessageDTO) {
  const id = openChatId();
  if (!id) return;
  const running = runningAnswer(id);
  try {
    if (running) {
      setQueue(id, await api.deleteAiQueued(id, item.id));
      try {
        await streamInterrupt(id, running, { ...item.extras, content: item.content });
      } catch (e) {
        // Not sent: back into the queue (first again), nothing is lost.
        const back = await api.queueAiMessage(id, { ...item.extras, content: item.content });
        applyQueued(id, back);
        if (back.queued && back.queue.items.length > 1) setQueue(id, await api.reorderAiQueue(id, [back.queued.id, ...back.queue.items.map((q) => q.id).filter((x) => x !== back.queued!.id)]));
        if (isChatBusyError(e)) return void toast(t('Die Antwort ließ sich nicht rechtzeitig unterbrechen. Die Nachricht bleibt eingereiht.'), 'error', 6000);
        throw e;
      }
      return;
    }
    const ids = get().chat?.queue?.items.map((q) => q.id) ?? [];
    setQueue(id, await api.reorderAiQueue(id, [item.id, ...ids.filter((x) => x !== item.id)]));
    setQueue(id, await api.resumeAiQueue(id));
    followServerWork(id, true);
  } catch (e) {
    toastError(e);
  }
}

/** Pause, resume (a blocked goal or a used-up budget with more turns) or give the goal of the open chat more turns. */
export async function updateGoal(patch: AiGoalPatch | 'more') {
  const c = get().chat;
  if (!c?.goal) return;
  const goal = c.goal;
  const body: AiGoalPatch =
    patch === 'more'
      ? { status: 'active', maxTurns: goal.maxTurns + GOAL_MORE_TURNS }
      : patch.status === 'active' && goal.turnsUsed >= goal.maxTurns && !patch.maxTurns
        ? { ...patch, maxTurns: goal.maxTurns + GOAL_MORE_TURNS }
        : patch;
  try {
    const g = await api.updateAiGoal(c.id, body);
    patchChat(c.id, (x) => ({ ...x, goal: g }));
    if (g.status === 'active') followServerWork(c.id, true);
  } catch (e) {
    toastError(e);
    // The model was withdrawn meanwhile: the page learns it (the chat's head shows the hint, the list leaves it out).
    if (isModelUnavailable(e)) void loadAi();
  }
}

/** Ends (or hides a reached) goal of the open chat; an answer still running finishes. */
export async function clearGoal() {
  const c = get().chat;
  if (!c?.goal) return;
  const before = c.goal;
  patchChat(c.id, (x) => ({ ...x, goal: null }));
  try {
    await api.deleteAiGoal(c.id);
  } catch (e) {
    patchChat(c.id, (x) => ({ ...x, goal: before }));
    toastError(e);
  }
}

/** Delays at which the chat is loaded again while the server is about to send a queued question or a goal's turn. */
export const FOLLOW_MS = [400, 1200, 3000, 8000];
const following = new Map<string, number>();
/**
 * The server sends on its own (a queued question, the next turn of a goal) right after an answer ended – with a short
 * gap in which nothing runs. The polling of the views only runs while a message streams: so the chat is loaded again a
 * few times while something is about to start (`fresh`: at least once, e.g. after an own answer ended).
 */
export function followServerWork(chatId: string, fresh = false) {
  const c = get().chat;
  if (!c || c.id !== chatId) return;
  if (fresh) following.delete(chatId);
  if (isChatBusy(c, get().streams) || (!fresh && !serverWorkPending(c))) {
    following.delete(chatId);
    return;
  }
  const n = following.get(chatId) ?? 0;
  if (n >= FOLLOW_MS.length) {
    following.delete(chatId);
    return;
  }
  following.set(chatId, n + 1);
  setTimeout(() => {
    const now = get().chat;
    if (now?.id === chatId && !isChatBusy(now, get().streams)) void refreshChat();
  }, FOLLOW_MS[n]);
}

/** An answer streamed here ended: with a goal or a queue, the server may go on – its state and next answer are loaded. */
function afterOwnAnswer(chatId: string) {
  const c = get().chat;
  if (c?.id === chatId && (c.goal || c.queue?.items.length)) followServerWork(chatId, true);
  // An answer marked stopped by a correction (markInterrupted): its full text is loaded.
  else if (c?.id === chatId && staleInterrupted.delete(chatId)) void refreshChat();
}

/** The last picture made in the visible conversation (what a follow-up question to an image model edits). */
export function lastImage(chat: AiChatDTO | null): AiAttachment | null {
  if (!chat) return null;
  for (const m of [...visibleMessages(chat)].reverse()) {
    const img = m.role === 'assistant' ? m.attachments.find((a) => a.kind === 'image') : undefined;
    if (img) return img;
  }
  return null;
}

/** The picture the next question to an image model edits (null: none). */
export function nextImageRef(chat: AiChatDTO | null, model: AiModelInfo | undefined): string | null {
  const { imageRef } = get();
  if (imageRef !== undefined) return imageRef;
  return model?.image?.caps.edit ? (lastImage(chat)?.id ?? null) : null;
}

/** What goes with a question to an image model: settings, the picture it edits, the mask, the prompt helper. */
function imageAsk(chat: AiChatDTO | null, model: AiModelInfo): AiImageAsk {
  const { imageParams, imageEnhance, imageMask } = get();
  const ref = nextImageRef(chat, model);
  const enhance = get().config?.imageGen?.enhance;
  // The user's format unless one was chosen in the input (a chosen size wins at the server).
  const aspect = settingsNow().ai.imageAspect;
  return {
    params: { ...(aspect && !imageParams.size ? { aspect } : {}), ...imageParams },
    ...(ref ? { refs: [ref] } : {}),
    ...(ref && imageMask ? { mask: imageMask } : {}),
    ...(enhance === 'optional' && imageEnhance ? { enhance: true } : {}),
  };
}

/**
 * Another answer to the same question (optionally from another model). `compare` (2.19, K11): shown next to `message`
 * until one is picked.
 */
export async function regenerate(message: AiMessageDTO, modelId?: string, opts: { compare?: boolean; whenFree?: boolean } = {}): Promise<void> {
  const chat = get().chat;
  if (!chat) return;
  try {
    const events = api.regenerateAiMessage(message.id, modelId, undefined, !!opts.compare);
    const first = await events.next();
    if (first.done) return;
    if (first.value.type === 'meta') applyMeta(chat.id, first.value);
    async function* rest(): AsyncGenerator<AiStreamEvent> {
      yield first.value as AiStreamEvent;
      yield* events;
    }
    void consume(chat.id, rest());
  } catch (e) {
    // `whenFree` (comparison mode): refused because an answer still runs (429) – once `message` is done, try once more.
    // Stopped by the user meanwhile: no second answer then.
    if (opts.whenFree && (e as { status?: number } | null)?.status === 429 && get().streams[message.id])
      return afterStream(message.id, () => {
        const c = get().chat;
        return c?.id === chat.id && c.messages.find((m) => m.id === message.id)?.status !== 'stopped' ? regenerate(message, modelId, { compare: opts.compare }) : Promise.resolve();
      });
    if (isModelUnavailable(e)) void loadAi();
    toastError(e);
  }
}

/** Runs `fn` once the stream of answer `id` has ended. */
function afterStream(id: string, fn: () => Promise<void>): Promise<void> {
  return new Promise((resolve) => {
    const unsub = useAi.subscribe((st) => {
      if (st.streams[id]) return;
      unsub();
      void fn().then(resolve);
    });
  });
}

/** Edit of a question: a new variant next to it, answered right away. */
export async function editQuestion(message: AiMessageDTO, content: string) {
  // The notes it carried go along again (2.19, K1), read anew with the rights of now.
  const notes = refsOf(message.extra.contexts);
  const o = message.extra.options;
  await ask(content, message.attachments, message.parentId, {
    skills: o?.skills?.map((k) => k.id),
    ...(notes.length ? { notes } : {}),
    // As the question was asked: with or without the vault search.
    vaultKnowledge: !!o?.vaultKnowledge,
    ...(o?.vaultScope ? { vaultScope: o.vaultScope } : {}),
  });
}

/** The user's decision about a tool call waiting in an answer (approval card). */
export async function decideTool(message: AiMessageDTO, callId: string, decision: AiToolDecision) {
  const chat = get().chat;
  const pending = message.extra.pendingApproval;
  if (chat) patchExtra(chat.id, message.id, { pendingApproval: undefined });
  try {
    await api.decideAiTool(message.id, callId, decision);
  } catch (e) {
    if (chat && pending) patchExtra(chat.id, message.id, { pendingApproval: pending });
    toastError(e);
  }
}

/** The user's answer to a question of `ask_user` (2.20): the card shows it at once, the answer goes on on the server. */
export async function answerAsk(message: AiMessageDTO, values: Record<string, string | number | boolean | string[] | null> | null) {
  const chat = get().chat;
  const pending = message.extra.pendingAsk;
  if (!pending) return;
  if (chat) patchExtra(chat.id, message.id, { pendingAsk: values ? { ...pending, answer: values } : { ...pending, skipped: true, answer: null } });
  try {
    await api.answerAiAsk(message.id, pending.id, values ? { values } : { skipped: true });
  } catch (e) {
    if (chat) patchExtra(chat.id, message.id, { pendingAsk: pending });
    toastError(e);
  }
}

/**
 * What an MCP app view set as model context (2.20, `ui/update-model-context`): kept with the answer (server and local
 * message) for the next question; null removes it.
 */
export async function setMcpAppContext(message: AiMessageDTO, callId: string, value: { content?: unknown[]; structuredContent?: Record<string, unknown> } | null) {
  const r = await api.request<{ mcpAppContext: Record<string, AiMcpAppContext> }>('PUT', `/ai/messages/${encodeURIComponent(message.id)}/mcp-app/${encodeURIComponent(callId)}/context`, { context: value });
  const chat = get().chat;
  if (chat) patchExtra(chat.id, message.id, { mcpAppContext: r.mcpAppContext });
}

/** Keeps the values of a view (2.20), debounced per view; the stored message follows locally. */
const uiStateTimers = new Map<string, ReturnType<typeof setTimeout>>();
/**
 * Values of views not on the server yet (debounced or on their way): a copy of the chat loaded meanwhile (live
 * channel, polling, the reload after an answer) keeps them instead of going back to the old values (R3-T05).
 */
const pendingUi = new Map<string, { messageId: string; block: string; state: Record<string, unknown> }>();
function keepPendingUi(chat: AiChatDTO): AiChatDTO {
  if (!pendingUi.size) return chat;
  let changed = false;
  const messages = chat.messages.map((m) => {
    let extra = m.extra;
    for (const p of pendingUi.values()) {
      if (p.messageId !== m.id) continue;
      extra = { ...extra, uiState: { ...(extra.uiState ?? {}), [p.block]: p.state } };
      changed = true;
    }
    return extra === m.extra ? m : { ...m, extra };
  });
  return changed ? { ...chat, messages } : chat;
}
export function saveUiState(message: AiMessageDTO, block: number, state: Record<string, unknown> | null) {
  const chat = get().chat;
  const value = state ?? {};
  if (chat) patchExtra(chat.id, message.id, { uiState: { ...(message.extra.uiState ?? {}), [String(block)]: value } });
  const key = `${message.id}:${block}`;
  pendingUi.set(key, { messageId: message.id, block: String(block), state: value });
  clearTimeout(uiStateTimers.get(key));
  uiStateTimers.set(
    key,
    setTimeout(() => {
      uiStateTimers.delete(key);
      const latest = () => pendingUi.get(key)?.state === value && !uiStateTimers.has(key);
      void api.saveAiUiState(message.id, block, state).then(
        () => {
          if (!latest()) return;
          pendingUi.delete(key);
          // A copy loaded while it was on its way may still lack it: the shown chat has it again.
          const m = get().chat?.messages.find((x) => x.id === message.id);
          if (m && m.extra.uiState?.[String(block)] !== value) patchExtra(get().chat!.id, m.id, { uiState: { ...(m.extra.uiState ?? {}), [String(block)]: value } });
        },
        (e) => {
          if (latest()) pendingUi.delete(key);
          if (!isNotFound(e)) toastError(e);
        },
      );
    }, 600),
  );
}

/** Silent context of the views (2.20): changed values of the cards in the answers before the new question (switches on). */
function silentUiContext(chat: AiChatDTO, parent: string | null) {
  if (!parent) return [];
  const tools = get().config?.tools;
  const ai = settingsNow().ai;
  const over = get().toolsOverride;
  const kinds = { ui: tools?.ui !== false && (over.ui ?? ai.toolsUi !== false), apps: tools?.apps !== false && (over.apps ?? ai.toolsApps !== false) };
  if (!kinds.ui && !kinds.apps) return [];
  return uiContextOf(messagePath(chat.messages, parent), kinds);
}

/** A view sends its values as a question (2.20): the chip shows `uiInput`, the text carries the values for the model. */
export function sendUiInput(content: string, uiInput: AiUiInput, stay = false) {
  void ask(content, [], undefined, { uiInput, stay }).catch(() => undefined);
}

export async function stopAnswers() {
  const chat = get().chat;
  const running = Object.values(get().streams).filter((s) => s.chatId === chat?.id);
  const ids = running.length ? running.map((s) => s.messageId) : (chat?.messages.filter((m) => m.status === 'streaming').map((m) => m.id) ?? []);
  await Promise.all(ids.map((id) => api.stopAiMessage(id).catch(toastError)));
}

/** Shows another variant of a message (and the newest answers below it). */
export function switchVariant(message: AiMessageDTO, dir: -1 | 1) {
  const chat = get().chat;
  // Not while an answer runs: the running answer would leave the view (Q-48).
  if (!chat || isChatBusy(chat, get().streams)) return;
  const sibs = siblings(chat.messages, message);
  const i = sibs.findIndex((m) => m.id === message.id);
  const target = sibs[i + dir];
  if (!target) return;
  const leaf = newestLeaf(chat.messages, target.id);
  set({ chat: { ...chat, currentLeafId: leaf } });
  // Someone else's chat (2.25): only this view switches, the owner's choice stays.
  if (chatAccess(chat) !== 'own') return;
  api.updateAiChat(chat.id, { currentLeafId: leaf }).catch(toastError);
}

/* ---------------- chat management ---------------- */

export async function updateChat(id: string, patch: Parameters<typeof api.updateAiChat>[1]) {
  try {
    const chat = await api.updateAiChat(id, patch);
    const summary: AiChatSummary = { id: chat.id, title: chat.title, folderId: chat.folderId, pinned: chat.pinned, archived: chat.archived, temporary: chat.temporary, modelId: chat.modelId, createdAt: chat.createdAt, updatedAt: chat.updatedAt, tags: chat.tags ?? [], ...(chat.forkOf ? { forkOf: chat.forkOf } : {}), ...(chat.forkCount ? { forkCount: chat.forkCount } : {}) };
    const replace = (list: AiChatSummary[]) => list.map((x) => (x.id === id ? summary : x));
    // A temporary chat only stays in the list while it is open; a change never brings it back (Q-43).
    set({ chats: chat.archived ? get().chats.filter((x) => x.id !== id) : get().chats.some((x) => x.id === id) ? replace(get().chats) : chat.temporary ? get().chats : [summary, ...get().chats] });
    if (get().archived) set({ archived: chat.archived ? [summary, ...get().archived!.filter((x) => x.id !== id)] : get().archived!.filter((x) => x.id !== id) });
    if (get().results) set({ results: get().results!.map((h) => (h.id === id ? { ...h, title: chat.title, archived: chat.archived, updatedAt: chat.updatedAt } : h)) });
    if (get().chat?.id === id) set({ chat: { ...get().chat!, ...summary, systemPrompt: chat.systemPrompt, params: chat.params, memory: chat.memory } });
    return chat;
  } catch (e) {
    // Deleted elsewhere (renamed, pinned, moved, archived here): gone from the lists, not "Chat nicht gefunden" (Q-124).
    // A 404 may also be the folder moved to: only when the chat itself is gone.
    if (!(await forgetIfGone(id, e))) toastError(e);
    return null;
  }
}

/** Per chat: the model the user wants last, the one the server has, and whether a PATCH is on its way. */
const modelSync = new Map<string, { want: string; confirmed: string | null | undefined; running: boolean }>();
/**
 * The model of a chat, at once (2.18.2, Q-41): the header and the next question use it before the server confirmed
 * it (a question sent right away went to the old model before, and the server set the chat back). The PATCHs of a
 * chat go one after the other, a choice made meanwhile only once the one on its way is done – so the server ends
 * with the last choice. An error takes the view back to what the server has (unless a newer choice is waiting).
 */
export async function setChatModel(id: string, modelId: string) {
  const apply = (m: string | null) => {
    patchChat(id, (c) => ({ ...c, modelId: m }));
    set({ chats: get().chats.map((x) => (x.id === id ? { ...x, modelId: m } : x)) });
  };
  const before = get().chat?.id === id ? get().chat!.modelId : get().chats.find((x) => x.id === id)?.modelId;
  const sync = modelSync.get(id) ?? { want: modelId, confirmed: before, running: false };
  sync.want = modelId;
  modelSync.set(id, sync);
  apply(modelId);
  if (sync.running) return;
  sync.running = true;
  try {
    for (;;) {
      const sent = sync.want;
      try {
        await api.updateAiChat(id, { modelId: sent });
        sync.confirmed = sent;
      } catch (e) {
        // Deleted elsewhere: forgotten, nothing to set back (Q-124).
        if (isNotFound(e) && (await chatGone(id))) {
          forgetDeletedChat(id);
          return;
        }
        toastError(e);
        if (sync.want === sent) {
          if (sync.confirmed !== undefined) apply(sync.confirmed);
          return;
        }
      }
      if (sync.want === sent) return;
    }
  } finally {
    modelSync.delete(id);
  }
}

/**
 * Keeps the temporary chat (2.26, T1): it stays where it is, becomes a normal chat (listed, memory from the next
 * question on) and is no longer deleted when it is left.
 */
export async function keepChat(id: string) {
  try {
    const chat = await api.keepAiChat(id);
    const summary: AiChatSummary = { id: chat.id, title: chat.title, folderId: chat.folderId, pinned: chat.pinned, archived: chat.archived, temporary: false, modelId: chat.modelId, createdAt: chat.createdAt, updatedAt: chat.updatedAt, tags: chat.tags ?? [] };
    set({ chats: get().chats.some((x) => x.id === id) ? get().chats.map((x) => (x.id === id ? summary : x)) : [summary, ...get().chats] });
    if (get().chat?.id === id) set({ chat: { ...get().chat!, temporary: false }, temporary: false });
    toast(t('Chat wird dauerhaft gespeichert'));
    return true;
  } catch (e) {
    if (!(await forgetIfGone(id, e))) toastError(e);
    return false;
  }
}

/** Copy of a chat (opened right away). */
export async function cloneChat(id: string) {
  try {
    const chat = await api.cloneAiChat(id);
    set({ chats: [chat, ...get().chats] });
    navigate({ name: 'ai', chatId: chat.id });
  } catch (e) {
    // Deleted elsewhere (Q-124).
    if (!(await forgetIfGone(id, e))) toastError(e);
  }
}

/**
 * Fork of a chat (2.25, C2): the whole visible chat ("Forken") or, with `messageId`, up to that message ("Ab hier
 * forken"). The fork is a chat of its own, opened right away (in the vault's AI panel: `stay`, the panel keeps it).
 * The original's fork count goes up here at once; other tabs hear it on the live channel.
 */
export async function forkChat(id: string, messageId?: string, o: { stay?: boolean } = {}): Promise<AiChatDTO | null> {
  try {
    const chat = await api.aiForkChat(id, messageId);
    const bump = <T extends AiChatSummary>(x: T): T => (x.id === id ? { ...x, forkCount: (x.forkCount ?? 0) + 1 } : x);
    set({ chats: [chat, ...get().chats.filter((x) => x.id !== chat.id).map(bump)] });
    patchChat(id, bump);
    toast(t('Fork erstellt'), 'success');
    if (o.stay) await openChat(chat.id, { stay: true });
    else navigate({ name: 'ai', chatId: chat.id });
    return chat;
  } catch (e) {
    if (!(await forgetIfGone(id, e))) toastError(e);
    return null;
  }
}

/** Correction of an answer. */
export async function editAnswer(message: AiMessageDTO, content: string) {
  const chat = get().chat;
  if (!chat) return;
  try {
    const m = await api.editAiMessage(message.id, content);
    patchChat(chat.id, (c) => upsertMessage(c, m));
    // Editing an answer moves the chat up, as on the server (Q-54).
    touchSummary(chat.id);
  } catch (e) {
    toastError(e);
  }
}

/** Question from a suggestion or follow-up: sent right away. */
export function askSuggestion(text: string) {
  void ask(text).catch(() => undefined);
}

/* ---------------- memory ---------------- */

export async function rememberText(content: string) {
  try {
    const m = await api.addAiMemory(content.slice(0, 1000));
    // An own category (2.24) by its name: the list is loaded when needed.
    const place = memoryPlaceLabel(m, m.category.startsWith('u:') ? await loadMemoryCategories() : useMemoryCategories.getState().list);
    toast(t('Im Gedächtnis gespeichert: {place}', { place }), 'success');
  } catch (e) {
    toastError(e);
  }
}

/** Removes a memory saved by an answer (undo of automatic learning). */
export async function forgetMemory(chatId: string, messageId: string, memoryId: string) {
  try {
    const m = get().chat?.messages.find((x) => x.id === messageId);
    // An entry the answer replaced gets its old text back (2.21); a new one goes.
    const item = m?.extra.memories?.find((x) => x.id === memoryId);
    if (item?.replaced) await api.updateAiMemory(memoryId, { content: item.replaced });
    else await api.deleteAiMemory(memoryId);
    patchExtra(chatId, messageId, { memories: (m?.extra.memories ?? []).filter((x) => x.id !== memoryId) });
  } catch (e) {
    toastError(e);
  }
}

export type { AiMemoryDTO };

/** `files` (2.24, "Dateien mit löschen"): the chat's library files that no other chat uses go too. */
export async function deleteChat(id: string, o: { files?: boolean } = {}) {
  deletingHere(id);
  try {
    try {
      await api.deleteAiChat(id, o);
    } catch (e) {
      // Deleted elsewhere already: what the user wanted (Q-124).
      if (!isNotFound(e)) throw e;
    }
    chatGoneNow(id);
    dropFromLists(id);
    // The vault's panel would try to open it again (Q-16).
    if (panelChatId() === id) rememberPanelChat(null);
    clearChatDrafts(id);
    if (get().chat?.id === id) {
      set({ chat: null });
      navigate({ name: 'ai', chatId: null }, true);
    }
  } catch (e) {
    toastError(e);
  }
}

export async function createFolder(name: string) {
  try {
    const f = await api.createAiFolder(name);
    set({ folders: [...get().folders, f] });
    return f;
  } catch (e) {
    toastError(e);
    return null;
  }
}

/** New order of the folders (dragged in the column or moved by the menu); shown at once, the server's answer wins. */
export async function reorderFolders(ids: string[]) {
  const before = get().folders;
  const pos = new Map(ids.map((id, i) => [id, i]));
  set({ folders: [...before].sort((a, b) => (pos.get(a.id) ?? 1e9) - (pos.get(b.id) ?? 1e9)) });
  try {
    set({ folders: await api.reorderAiFolders(ids) });
  } catch (e) {
    set({ folders: before });
    toastError(e);
  }
}

/** Moves a folder one place up (-1) or down (1). */
export function moveFolder(id: string, by: -1 | 1) {
  const ids = get().folders.map((f) => f.id);
  const i = ids.indexOf(id);
  const j = i + by;
  if (i < 0 || j < 0 || j >= ids.length) return;
  [ids[i], ids[j]] = [ids[j], ids[i]];
  void reorderFolders(ids);
}

/** Changes a folder's presets (the template of the chats started in it). */
export async function updateFolderSettings(id: string, settings: AiFolderSettings) {
  try {
    const f = await api.updateAiFolder(id, { settings });
    set({ folders: get().folders.map((x) => (x.id === id ? f : x)) });
    // The open folder page takes the changed presets for its next chat.
    if (get().draftFolder === id) applyFolderPresets(f.settings);
    return f;
  } catch (e) {
    toastError(e);
    return null;
  }
}

/** The input's own choices before a folder page set its presets: back to them when the page is left. */
let beforeFolder: Pick<AiState, 'draftModel' | 'think' | 'effort' | 'webSearch'> | null = null;

function applyFolderPresets(p: AiFolderSettings) {
  const { config } = get();
  set({
    ...(p.modelId && config?.models.some((m) => m.id === p.modelId) ? { draftModel: p.modelId } : {}),
    ...(typeof p.think === 'boolean' ? { think: p.think } : {}),
    ...(p.effort ? { effort: p.effort } : {}),
    ...(typeof p.webSearch === 'boolean' && config?.webSearch ? { webSearch: p.webSearch } : {}),
  });
}

/** The folder page opens: its presets go into the input (model, thinking, level, web search) for the next chat. */
export function openFolder(id: string) {
  if (get().draftFolder === id) return;
  if (!get().draftFolder) {
    const { draftModel, think, effort, webSearch } = get();
    beforeFolder = { draftModel, think, effort, webSearch };
  }
  set({ draftFolder: id, draftSettings: EMPTY_DRAFT });
  // Also a folder of someone else shared with the user (2.25): its presets go into the input the same way.
  const folder = get().folders.find((f) => f.id === id) ?? get().shared?.folders.find((f) => f.id === id);
  if (folder) applyFolderPresets(folder.settings);
}

/** Leaving the folder page (to a chat or elsewhere): the input gets back what it had before. */
export function leaveFolder() {
  if (!get().draftFolder) return;
  set({ draftFolder: null, ...(beforeFolder ?? {}) });
  beforeFolder = null;
}

/**
 * A folder changed by the server's answer (own: the list of folders; shared with the user: "Mit mir geteilt", 2.25 –
 * role "Bearbeiten" changes its instructions).
 */
export function putFolder(f: AiFolderDTO) {
  if (get().folders.some((x) => x.id === f.id)) set({ folders: get().folders.map((x) => (x.id === f.id ? f : x)) });
  const shared = get().shared;
  if (shared?.folders.some((x) => x.id === f.id)) set({ shared: { ...shared, folders: shared.folders.map((x) => (x.id === f.id ? { ...x, ...f, owner: x.owner, role: x.role, sharedAt: x.sharedAt } : x)) } });
}

export async function renameFolder(id: string, name: string) {
  try {
    const f = await api.updateAiFolder(id, { name });
    set({ folders: get().folders.map((x) => (x.id === id ? f : x)) });
  } catch (e) {
    toastError(e);
  }
}

export async function deleteFolder(id: string) {
  try {
    await api.deleteAiFolder(id);
    set({ folders: get().folders.filter((x) => x.id !== id), chats: get().chats.map((c) => (c.folderId === id ? { ...c, folderId: null } : c)) });
  } catch (e) {
    toastError(e);
  }
}

/** Applies a preset to the open chat (or to the next one: its draft settings). */
/** All parameters unset: a preset replaces the chat's, it does not add to them. */
const NO_PARAMS: AiParams = { temperature: null, topP: null, maxTokens: null, contextLength: null };

/**
 * Applies a preset (2.21: also thinking, level and web search, which go into the input) to the open chat, or to the
 * next one before it exists; null: "Kein Preset" – the chat goes back to the user's settings.
 */
export async function applyPreset(p: AiPresetDTO | null) {
  const { chat, config } = get();
  if (p) set({ think: p.think, effort: p.effort, ...(p.webSearch !== null && config?.webSearch ? { webSearch: p.webSearch } : {}) });
  else set({ think: null, effort: null });
  const usable = p?.modelId && config?.models.some((m) => m.id === p.modelId) ? p.modelId : null;
  if (!chat) {
    set({ ...(usable ? { draftModel: usable } : {}), draftSettings: p ? { systemPrompt: p.systemPrompt, params: { ...NO_PARAMS, ...p.params } } : EMPTY_DRAFT, draftPreset: p?.id ?? null });
    return;
  }
  await updateChat(chat.id, { systemPrompt: p?.systemPrompt ?? '', params: { ...NO_PARAMS, ...(p?.params ?? {}) }, presetId: p?.id ?? null, ...(usable ? { modelId: usable } : {}) });
}

/** Changes the settings of the next chat (empty chat view). */
export function setDraftSettings(patch: { systemPrompt?: string; params?: Partial<AiParams> }) {
  const d = get().draftSettings;
  set({ draftSettings: { systemPrompt: patch.systemPrompt ?? d.systemPrompt, params: { ...d.params, ...(patch.params ?? {}) } } });
}

/** The preset the open chat (or the next one) uses, if any. */
export function activePreset(s: Pick<AiState, 'chat' | 'draftPreset' | 'presets'>): AiPresetDTO | null {
  const id = s.chat ? s.chat.presetId : s.draftPreset;
  return (id && s.presets.find((p) => p.id === id)) || null;
}

/** What the chat (or the next one) has now, as a preset would keep it. */
export function currentPresetValues(): Required<Pick<AiPresetInput, 'modelId' | 'systemPrompt' | 'params' | 'think' | 'effort' | 'webSearch'>> {
  const { chat, draftSettings, think, effort, webSearch, config } = get();
  return {
    modelId: currentModel(),
    systemPrompt: chat?.systemPrompt ?? draftSettings.systemPrompt,
    params: { ...NO_PARAMS, ...(chat?.params ?? draftSettings.params) },
    think,
    effort,
    webSearch: config?.webSearch ? webSearch : null,
  };
}

/** The chat left its preset (2.21, "geändert"): prompt, parameters, a model the preset sets, its thinking/level/web search. */
export function presetChanged(p: AiPresetDTO): boolean {
  const now = currentPresetValues();
  const params = { ...NO_PARAMS, ...p.params };
  return (
    now.systemPrompt.trim() !== p.systemPrompt.trim() ||
    (Object.keys(NO_PARAMS) as (keyof AiParams)[]).some((k) => (now.params[k] ?? null) !== (params[k] ?? null)) ||
    (!!p.modelId && now.modelId !== p.modelId) ||
    (p.think !== null && now.think !== p.think) ||
    (p.effort !== null && now.effort !== p.effort) ||
    (p.webSearch !== null && now.webSearch !== null && now.webSearch !== p.webSearch)
  );
}

/** Keeps a preset's answer in the list (one default per user). */
function putPreset(p: AiPresetDTO) {
  const list = get().presets.map((x) => (x.id === p.id ? p : p.isDefault ? { ...x, isDefault: false } : x));
  set({ presets: list.some((x) => x.id === p.id) ? list : [...list, p] });
}

/** A new preset from the chat's settings (or given values); the chat then uses it. */
export async function savePreset(input: AiPresetInput & { name: string }, use = true): Promise<AiPresetDTO | null> {
  try {
    const p = await api.saveAiPreset(null, { ...currentPresetValues(), ...input });
    putPreset(p);
    if (use) {
      const chat = get().chat;
      if (chat) await updateChat(chat.id, { presetId: p.id });
      else set({ draftPreset: p.id });
    }
    return p;
  } catch (e) {
    toastError(e);
    return null;
  }
}

/** Changes a preset (name, symbol, its settings, default). */
export async function updatePreset(id: string, patch: AiPresetInput): Promise<AiPresetDTO | null> {
  try {
    const p = await api.saveAiPreset(id, patch);
    putPreset(p);
    return p;
  } catch (e) {
    toastError(e);
    return null;
  }
}

/** New order of the presets (dragged in "Presets verwalten"): shown at once, the server's answer wins. */
export async function reorderPresets(ids: string[]) {
  const before = get().presets;
  const pos = new Map(ids.map((id, i) => [id, i]));
  set({ presets: [...before].sort((a, b) => (pos.get(a.id) ?? 1e9) - (pos.get(b.id) ?? 1e9)) });
  try {
    set({ presets: await api.reorderAiPresets(ids) });
  } catch (e) {
    set({ presets: before });
    toastError(e);
  }
}

/** Deletes a preset; "Rückgängig" makes it again in its place (a new id; chats that used it stay without). */
export async function deletePreset(id: string) {
  const p = get().presets.find((x) => x.id === id);
  const order = get().presets.map((x) => x.id);
  try {
    await api.deleteAiPreset(id);
    set({ presets: get().presets.filter((x) => x.id !== id), ...(get().draftPreset === id ? { draftPreset: null } : {}) });
    const chat = get().chat;
    if (chat?.presetId === id) set({ chat: { ...chat, presetId: null } });
    if (!p) return;
    toast(t('„{name}“ gelöscht', { name: p.name }), 'info', 6000, {
      label: t('Rückgängig'),
      run: () => {
        const { id: _gone, ...rest } = p;
        void savePreset(rest, false).then((back) => back && reorderPresets(order.map((x) => (x === id ? back.id : x))));
      },
    });
  } catch (e) {
    toastError(e);
  }
}

/** The empty chat view: the default preset comes in once (2.21), unless a folder page sets its own presets. */
export function takeDefaultPreset() {
  const { chat, draftPreset, draftFolder, presets } = get();
  if (chat || draftFolder || draftPreset !== undefined) return;
  const p = presets.find((x) => x.isDefault);
  if (p) void applyPreset(p);
  else set({ draftPreset: null });
}

export const chatTitle = (c: { title: string } | null | undefined) => c?.title || t('Neuer Chat');

/* ---------------- "Bearbeiten lassen" (2.20 extra 4) ---------------- */

/** Asks the model to change a view of an answer; the new version shows at once. False on errors (shown as toast). */
export async function editUiBlock(message: AiMessageDTO, block: number, ask: string): Promise<boolean> {
  try {
    const extra = await api.editAiUiBlock(message.id, { block, ask });
    const chat = get().chat;
    if (chat) patchExtra(chat.id, message.id, { uiVersions: extra.uiVersions });
    return true;
  } catch (e) {
    if (!isNotFound(e)) toastError(e);
    else toast(t('Die Ansicht gibt es nicht mehr'), 'error');
    return false;
  }
}

/** Shows another version of a view (kept on the server). */
export function setUiVersion(message: AiMessageDTO, block: number, current: number) {
  const v = message.extra.uiVersions?.[String(block)];
  if (!v || current === v.current || current >= v.sources.length) return;
  const chat = get().chat;
  if (chat) patchExtra(chat.id, message.id, { uiVersions: { ...message.extra.uiVersions, [String(block)]: { ...v, current } } });
  void api.setAiUiVersion(message.id, block, current).catch((e) => {
    if (!isNotFound(e)) toastError(e);
  });
}
