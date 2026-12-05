// Stored conversations of Ask AI: folders, presets, chats with their message tree, chat files and the memory.
import { createHash } from 'node:crypto';
import path from 'node:path';
import {
  AI_MEMORY_MAX,
  AI_MEMORY_OWN_CATEGORY_MAX,
  isFixedMemoryCategory,
  memoryCategoryList,
  type AiMemoryCategoryDTO,
  EMPTY_AI_PARAMS,
  messagePath,
  normalizeChatTags,
  speakableText,
  splitTagQuery,
  splitToneTag,
  visibleAnswerText,
  type AiAttachment,
  type AiChatDTO,
  type AiChatForkItem,
  type AiChatForks,
  type AiChatFiles,
  type AiChatSearchHit,
  type AiChatSummary,
  type AiFolderDTO,
  type AiFolderSettings,
  type AiLiveAnswer,
  type AiMemoryDTO,
  type AiMemoryCategory,
  memoryCategory,
  type AiMessageDTO,
  type AiMessageExtra,
  type AiChatMemoryMode,
  type AiParams,
  type AiPresetDTO,
  type AiPresetInput,
  type AiEffort,
  type AiVaultChat,
  type AiSharedDTO,
  AI_SHARED_CHATS_MAX,
  type UserDTO,
  chatErrorReason,
  AI_CHAT_ERROR_REASONS,
  type AiChatAttention,
  type AiChatErrorReason,
  planlessName,
} from '@vault/shared';
import { now, type Database, type Row } from '../../db.js';
import { badRequest, conflict, forbidden, notFound } from '../../errors.js';
import { newId } from '../users.js';
import { params, parseJson } from './ai-util.js';
import type { ChatWorkspaces } from './code-tools.js';
import { toLibrary, type AiFiles } from './file-store.js';
import { feedbackOf } from './feedback.js';
import type { AiEvents } from './ai-events.js';
import { chatAccessOf, folderAccessOf, ownerOf, readableChatIds, readableForeignChats, type ChatAccess, type FolderAccess } from './sharing.js';
import { folderAuthors, foreignFolderDto, foreignFolderOf, touchFolderPrompt, userSummaryOf } from './folder-authors.js';
import { NO_NOTES, readerExtra, readerMessage, type NoteGate } from './share-view.js';

/** 2.32 (C): the stored memory mode of a chat (anything else: inherit). */
const memoryMode = (v: unknown): AiChatMemoryMode => (v === 'on' || v === 'off' ? v : 'inherit');

export interface ChatStoreDeps {
  db: Database;
  files: AiFiles;
  workspaces: ChatWorkspaces;
  /** The model if the user may use it (throws otherwise). */
  usableModel: (user: UserDTO, modelId: string) => Row;
  /** Stops a running answer (its chat is deleted). */
  abort: (messageId: string) => void;
  /** Live channel (2.25, D1): new chats, new messages and deleted chats are told to the open tabs (ids only). */
  events?: Pick<AiEvents, 'chatCreated' | 'chatChanged' | 'chatDeleted' | 'access'>;
  /**
   * 2.25 (Paket B): which notes a reader may read now (their vaults, read protections) – for the cleaned view of shared
   * chats and fork copies of them. Missing: no note passes.
   */
  noteGate?: (user: { id: string }) => NoteGate;
}

/** A new message as stored (`insertMessage`). */
export type NewMessage = Omit<AiMessageDTO, 'id' | 'createdAt' | 'reasoning' | 'reasoningMs' | 'extra'> & { extra?: AiMessageExtra };

/** Labels of a Markdown export; `locale` and `tz` (the user's interface) format the time of each message. */
export interface ExportLabels {
  you: string;
  assistant: string;
  locale?: string;
  tz?: string;
}

/** Date and time of exported messages ("20.10.2026, 14:05"); an unknown locale or zone falls back to the defaults. */
function exportTimeFormat(locale = 'de-DE', tz?: string): Intl.DateTimeFormat {
  const opts: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' };
  for (const [l, z] of [[locale, tz], [locale, undefined], ['de-DE', tz], ['de-DE', undefined]] as const) {
    try {
      return new Intl.DateTimeFormat(l, z ? { ...opts, timeZone: z } : opts);
    } catch {
      // RangeError: invalid locale or time zone – try the next combination.
    }
  }
  return new Intl.DateTimeFormat('de-DE', opts);
}

/** What a preset keeps beyond its columns (2.21). */
interface PresetExtras {
  description?: string;
  symbol?: string;
  think?: boolean;
  effort?: AiEffort;
  webSearch?: boolean;
}

/** Folder presets that only repeat a default (stored before 2.21) count as none. */
function withoutDefaults(s: AiFolderSettings): AiFolderSettings {
  if (s.vaultKnowledge !== false) return s;
  const { vaultKnowledge: _, ...rest } = s;
  return rest;
}

export class ChatStore {
  private db: Database;

  constructor(private d: ChatStoreDeps) {
    this.db = d.db;
    // The chat search matches without case and diacritics, also beyond ASCII (Q-125; LIKE folds only A–Z).
    this.db.raw.function('ai_fold', { deterministic: true }, (v) => (typeof v === 'string' ? searchFold(v) : null));
  }

  /* ---------------- folders & presets ---------------- */

  folders(userId: string): AiFolderDTO[] {
    // `sharedWith` (2.25, Paket B): how many users/groups the folder is shared with (one indexed count per folder).
    return this.db
      .all('SELECT f.*, (SELECT COUNT(*) FROM ai_folder_shares s WHERE s.folder_id = f.id) AS share_count FROM ai_folders f WHERE f.user_id = ? ORDER BY f.sort, f.name COLLATE NOCASE', userId)
      .map((r) => this.withAuthor({ id: r.id, name: r.name, sort: r.sort, createdAt: r.created_at, settings: withoutDefaults(parseJson<AiFolderSettings>(r.settings_json, {})), ...(r.share_count ? { sharedWith: r.share_count } : {}) }));
  }

  /** S-181: who changed the instructions last (only for folders with instructions). */
  private withAuthor(f: AiFolderDTO): AiFolderDTO {
    if (!f.settings.systemPrompt?.trim()) return f;
    const a = folderAuthors(this.db, f.id);
    return a ? { ...f, instructionsBy: userSummaryOf(this.db, a.promptBy), instructionsAt: a.promptAt } : f;
  }

  /** A folder shared with the user (2.25, Paket B) as `/ai/shared` lists it: the owner's presets as they are. */
  folderDto(r: Row): AiFolderDTO {
    return this.withAuthor({ id: r.id, name: r.name, sort: r.sort, createdAt: r.created_at, settings: withoutDefaults(parseJson<AiFolderSettings>(r.settings_json, {})) });
  }

  /** owner | editor | viewer | null (2.25, Paket B): see `sharing.ts`. */
  folderAccess(user: { id: string }, folderId: string): FolderAccess | null {
    return folderAccessOf(this.db, user.id, folderId);
  }

  /** Folder presets as stored: only what is set; a model the user may not use is refused. */
  private folderSettings(user: UserDTO, input: AiFolderSettings | undefined, before: AiFolderSettings = {}): AiFolderSettings {
    if (!input) return before;
    const next: AiFolderSettings = { ...before, ...input };
    if (input.params) next.params = { ...before.params, ...input.params };
    if (next.modelId) this.d.usableModel(user, next.modelId);
    const out: AiFolderSettings = {};
    if (next.modelId) out.modelId = next.modelId;
    if (typeof next.think === 'boolean') out.think = next.think;
    if (next.effort) out.effort = next.effort;
    if (typeof next.webSearch === 'boolean') out.webSearch = next.webSearch;
    // Off is the default: a switch turned on and off again is no preset (2.21: the folder kept its presets icon).
    if (next.vaultKnowledge) out.vaultKnowledge = true;
    if (next.systemPrompt?.trim()) out.systemPrompt = next.systemPrompt;
    if (next.skills?.length) out.skills = [...new Set(next.skills)];
    if (next.mcp) out.mcp = [...new Set(next.mcp)];
    // 2.32 (C): the memory switch (on is the default, so only "off" is stored).
    if (next.memory === false) out.memory = false;
    // 2.32 (D): files into the folder's own library folder ('root' is the default).
    if (next.files === 'folder') out.files = 'folder';
    // 2.32 (F): the helpers offered in the folder – only the user's own profiles (no ids of others' helpers).
    if (next.helpers?.length) {
      const own = new Set(this.db.all<{ id: string }>('SELECT id FROM ai_helpers WHERE user_id = ?', user.id).map((r) => r.id));
      const helpers = [...new Set(next.helpers)].filter((id) => own.has(id));
      if (helpers.length) out.helpers = helpers;
    }
    const p = Object.fromEntries(Object.entries(next.params ?? {}).filter(([, v]) => v !== null && v !== undefined));
    if (Object.keys(p).length) out.params = p;
    return out;
  }

  /** The presets of a chat's folder (none without a folder). */
  folderPreset(folderId: string | null | undefined): AiFolderSettings {
    if (!folderId) return {};
    return parseJson<AiFolderSettings>(this.db.get<{ settings_json: string | null }>('SELECT settings_json FROM ai_folders WHERE id = ?', folderId)?.settings_json, {});
  }

  /**
   * The presets of a chat's folder for the one who asks (2.25, Paket B): a folder shared with them counts, one they may
   * not see (any more) counts as none – checked at every question, not only when the share ends.
   */
  folderPresetFor(userId: string, folderId: string | null | undefined): AiFolderSettings {
    const access = folderId ? folderAccessOf(this.db, userId, folderId) : null;
    if (!folderId || !access) return {};
    const preset = this.folderPreset(folderId);
    if (access === 'owner') return preset;
    // A member (R3-BV03): the switches that open the member's own data – the vault search over their vaults and their
    // MCP servers – are not switched on by someone else's preset. Every chat in a shared folder is read by the folder's
    // owner and its members, so what those sources bring would land where others read it, without the member choosing
    // it for the question (the question's own switches still work).
    // 2.32 (F): the owner's choice of helpers names the owner's profiles – a member has their own (all offered).
    const { vaultKnowledge: _vaultKnowledge, mcp: _mcp, helpers: _helpers, ...rest } = preset;
    return rest;
  }

  createFolder(user: UserDTO, name: string, sort?: number, settings?: AiFolderSettings): AiFolderDTO {
    const id = newId();
    const s = sort ?? ((this.db.get<{ n: number }>('SELECT COALESCE(MAX(sort), -1) + 1 AS n FROM ai_folders WHERE user_id = ?', user.id)?.n ?? 0) as number);
    const preset = this.folderSettings(user, settings);
    this.db.run('INSERT INTO ai_folders (id, user_id, name, sort, created_at, settings_json) VALUES (?, ?, ?, ?, ?, ?)', id, user.id, name, s, now(), Object.keys(preset).length ? JSON.stringify(preset) : null);
    return this.folders(user.id).find((f) => f.id === id)!;
  }

  updateFolder(user: UserDTO, id: string, patch: { name?: string; sort?: number; settings?: AiFolderSettings }): AiFolderDTO {
    const r = this.db.get('SELECT * FROM ai_folders WHERE id = ? AND user_id = ?', id, user.id);
    if (!r) return this.updateSharedFolder(user, id, patch);
    const before = parseJson<AiFolderSettings>(r.settings_json, {});
    const preset = this.folderSettings(user, patch.settings, before);
    this.db.run('UPDATE ai_folders SET name = ?, sort = ?, settings_json = ? WHERE id = ?', patch.name ?? r.name, patch.sort ?? r.sort, Object.keys(preset).length ? JSON.stringify(preset) : null, id);
    // S-181: the author of the instructions (a change by the owner voids the members' consent too).
    if ((preset.systemPrompt ?? '') !== (before.systemPrompt ?? '')) touchFolderPrompt(this.db, id, user.id);
    return this.folders(user.id).find((f) => f.id === id)!;
  }

  /**
   * A folder shared with the user (2.25, Paket B): the role "Bearbeiten" changes only its instructions (knowledge has its
   * own routes); name, order, model and the other presets stay the owner's. Anyone else: 404.
   */
  private updateSharedFolder(user: UserDTO, id: string, patch: { name?: string; sort?: number; settings?: AiFolderSettings }): AiFolderDTO {
    const access = folderAccessOf(this.db, user.id, id);
    if (access !== 'editor') throw notFound('Ordner nicht gefunden');
    const keys = Object.keys(patch.settings ?? {});
    if (patch.name !== undefined || patch.sort !== undefined || keys.some((k) => k !== 'systemPrompt')) throw forbidden('Mit „Bearbeiten“ änderst du nur Wissen und Anweisungen des Ordners');
    const r = this.db.get('SELECT * FROM ai_folders WHERE id = ?', id)!;
    const s = parseJson<AiFolderSettings>(r.settings_json, {});
    const prompt = patch.settings?.systemPrompt;
    if (prompt !== undefined) {
      const before = s.systemPrompt ?? '';
      if (prompt?.trim()) s.systemPrompt = prompt;
      else delete s.systemPrompt;
      this.db.run('UPDATE ai_folders SET settings_json = ? WHERE id = ?', Object.keys(s).length ? JSON.stringify(s) : null, id);
      // S-181: the editor is the author now – the owner and the other members are asked again before reading.
      if ((s.systemPrompt ?? '') !== before) touchFolderPrompt(this.db, id, user.id);
    }
    return this.folderDto(this.db.get('SELECT * FROM ai_folders WHERE id = ?', id)!);
  }

  /** Sorts the user's folders as given (others' ids are ignored, folders not named follow in their old order). */
  reorderFolders(userId: string, ids: string[]): AiFolderDTO[] {
    const all = this.folders(userId);
    const known = new Set(all.map((f) => f.id));
    const first = [...new Set(ids)].filter((id) => known.has(id));
    const order = [...first, ...all.map((f) => f.id).filter((id) => !first.includes(id))];
    this.db.transaction(() => order.forEach((id, i) => this.db.run('UPDATE ai_folders SET sort = ? WHERE id = ? AND user_id = ?', i, id, userId)));
    return this.folders(userId);
  }

  deleteFolder(userId: string, id: string) {
    this.db.run('DELETE FROM ai_folders WHERE id = ? AND user_id = ?', id, userId);
  }

  /** The user's presets in their order (2.21; new ones and those from before by name after the sorted ones). */
  presets(userId: string): AiPresetDTO[] {
    return this.db
      .all(
        'SELECT p.*, e.extras_json, e.sort, e.is_default FROM ai_presets p LEFT JOIN ai_preset_extras e ON e.preset_id = p.id WHERE p.user_id = ? ORDER BY COALESCE(e.sort, 1000000), p.name COLLATE NOCASE',
        userId,
      )
      .map((r) => {
        const x = parseJson<PresetExtras>(r.extras_json, {});
        return {
          id: r.id,
          name: r.name,
          modelId: r.model_id,
          systemPrompt: r.system_prompt,
          params: params(r.params_json),
          description: x.description ?? '',
          symbol: x.symbol ?? '',
          think: typeof x.think === 'boolean' ? x.think : null,
          effort: x.effort ?? null,
          webSearch: typeof x.webSearch === 'boolean' ? x.webSearch : null,
          isDefault: r.is_default === 1,
        };
      });
  }

  /** Sorts the user's presets as given (others' ids ignored, presets not named follow). */
  reorderPresets(userId: string, ids: string[]): AiPresetDTO[] {
    const all = this.presets(userId).map((p) => p.id);
    const first = [...new Set(ids)].filter((id) => all.includes(id));
    const order = [...first, ...all.filter((id) => !first.includes(id))];
    this.db.transaction(() => order.forEach((id, i) => this.db.run('INSERT INTO ai_preset_extras (preset_id, sort) VALUES (?, ?) ON CONFLICT(preset_id) DO UPDATE SET sort = excluded.sort', id, i)));
    return this.presets(userId);
  }

  /** The extras of a preset (2.21): merged with what is stored; one default per user. */
  private savePresetExtras(userId: string, id: string, input: AiPresetInput, fresh: boolean) {
    const r = this.db.get<{ extras_json: string; is_default: number }>('SELECT extras_json, is_default FROM ai_preset_extras WHERE preset_id = ?', id);
    const x: PresetExtras = { ...parseJson<PresetExtras>(r?.extras_json, {}) };
    for (const k of ['description', 'symbol', 'think', 'effort', 'webSearch'] as const) if (input[k] !== undefined) (x as Record<string, unknown>)[k] = input[k] ?? undefined;
    const isDefault = input.isDefault ?? r?.is_default === 1;
    // New presets go to the end of the order.
    const sort = fresh ? ((this.db.get<{ n: number }>('SELECT COALESCE(MAX(e.sort), -1) + 1 AS n FROM ai_preset_extras e JOIN ai_presets p ON p.id = e.preset_id WHERE p.user_id = ?', userId)?.n ?? 0) as number) : null;
    this.db.transaction(() => {
      if (isDefault) this.db.run('UPDATE ai_preset_extras SET is_default = 0 WHERE preset_id IN (SELECT id FROM ai_presets WHERE user_id = ?) AND preset_id <> ?', userId, id);
      this.db.run(
        'INSERT INTO ai_preset_extras (preset_id, extras_json, sort, is_default) VALUES (?, ?, ?, ?) ON CONFLICT(preset_id) DO UPDATE SET extras_json = excluded.extras_json, is_default = excluded.is_default' + (sort === null ? '' : ', sort = excluded.sort'),
        id,
        JSON.stringify(x),
        sort ?? 1000000,
        isDefault ? 1 : 0,
      );
    });
  }

  savePreset(userId: string, id: string | null, input: AiPresetInput): AiPresetDTO {
    const fresh = !id;
    if (id) {
      const r = this.db.get('SELECT * FROM ai_presets WHERE id = ? AND user_id = ?', id, userId);
      if (!r) throw notFound('Preset nicht gefunden');
      this.db.run(
        'UPDATE ai_presets SET name = ?, model_id = ?, system_prompt = ?, params_json = ? WHERE id = ?',
        input.name ?? r.name,
        input.modelId === undefined ? r.model_id : input.modelId,
        input.systemPrompt ?? r.system_prompt,
        JSON.stringify({ ...params(r.params_json), ...(input.params ?? {}) }),
        id,
      );
    } else {
      if ((this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM ai_presets WHERE user_id = ?', userId)?.n ?? 0) >= 100) throw badRequest('Höchstens 100 Presets');
      id = newId();
      this.db.run(
        'INSERT INTO ai_presets (id, user_id, name, model_id, system_prompt, params_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        id,
        userId,
        input.name ?? 'Preset',
        input.modelId ?? null,
        input.systemPrompt ?? '',
        JSON.stringify({ ...EMPTY_AI_PARAMS, ...(input.params ?? {}) }),
        now(),
      );
    }
    this.savePresetExtras(userId, id, input, fresh);
    return this.presets(userId).find((p) => p.id === id)!;
  }

  deletePreset(userId: string, id: string) {
    this.db.run('DELETE FROM ai_presets WHERE id = ? AND user_id = ?', id, userId);
  }

  /* ---------------- chats ---------------- */

  /**
   * `userId`: who looks (2.25, C1) – the original's title in `forkOf` only while they may read it. Rows of `chats()`
   * and `vaultChats()` carry the fork columns (`FORK_COLS`); any other row looks them up (one query).
   */
  private summary(r: Row, userId: string, tags?: string[], readable?: Set<string>): AiChatSummary {
    const f = 'fork_count' in r ? r : (this.db.get(`SELECT ${FORK_COLS} FROM ai_chats c ${FORK_JOIN} WHERE c.id = ?`, r.id) ?? {});
    const out: AiChatSummary = { id: r.id, title: r.title, folderId: r.folder_id, pinned: !!r.pinned, archived: !!r.archived, temporary: !!r.temporary, modelId: r.model_id, createdAt: r.created_at, updatedAt: r.updated_at, tags: tags ?? [], forkCount: f.fork_count ?? 0 };
    if (f.fork_created) {
      const src: string | null = f.fork_src ?? null;
      out.forkOf = { chatId: src, messageId: f.fork_msg ?? null, atMessageId: f.fork_at ?? null, whole: !!f.fork_whole, copied: f.fork_copied ?? 0, createdAt: f.fork_created };
      if (!src) out.forkOf.deleted = true;
      // Lists pass the readable originals of all their rows (`readable`, one query); a single chat asks once.
      else if (f.fork_src_user === userId || (readable ? readable.has(src) : this.canReadChat({ id: userId }, src))) out.forkOf.title = f.fork_src_title ?? '';
    }
    // Sharing (2.25, Paket B): someone else's chat carries its owner and `access: 'viewer'` (pinned, archived and tags are
    // the owner's organisation: not told); an own chat how many it is shared with.
    if (r.user_id && r.user_id !== userId) {
      out.access = 'viewer';
      out.owner = 'owner_username' in r ? ownerOf(r) : ownerOf(this.db.get('SELECT id AS user_id, username AS owner_username, display_name AS owner_display_name, avatar_version AS owner_avatar_version FROM users WHERE id = ?', r.user_id) ?? { user_id: r.user_id });
      out.pinned = false;
      out.tags = [];
    } else if (f.share_count) out.sharedWith = f.share_count;
    return out;
  }

  /*
   * Hints of the chat list (2.25.1, D1). Derived from what is stored: the current answer of a chat waits for an OK
   * (`pendingApproval`, or an unanswered `ask_user` question) or failed (`status = 'error'`), or a run of the server
   * could not start an answer (`ai_chat_alerts`). Readers of someone else's chat get the kind only (S-200).
   */

  /** The hints of these chats (one query for a whole list). */
  attentionOf(ids: string[]): Map<string, AiChatAttention> {
    const out = new Map<string, AiChatAttention>();
    if (!ids.length) return out;
    const j = (path: string, fn = 'json_extract') => `CASE WHEN json_valid(m.extra_json) THEN ${fn}(m.extra_json, '${path}') END`;
    const rows = this.db.all<{
      chat_id: string;
      mid: string | null;
      status: string | null;
      error: string | null;
      created_at: string | null;
      ap: string | null;
      ap_tool: string | null;
      ask: string | null;
      ask_answer: string | null;
      ask_skipped: number | null;
      reason: string | null;
      interrupted: number | null;
      alert_reason: string | null;
      alert_at: string | null;
      chat_created: string;
    }>(
      `SELECT c.id AS chat_id, c.created_at AS chat_created, m.id AS mid, m.status, m.error, m.created_at,
              ${j('$.pendingApproval', 'json_type')} AS ap, ${j('$.pendingApproval.tool')} AS ap_tool,
              ${j('$.pendingAsk', 'json_type')} AS ask, ${j('$.pendingAsk.answer', 'json_type')} AS ask_answer, ${j('$.pendingAsk.skipped')} AS ask_skipped,
              ${j('$.errorReason')} AS reason, ${j('$.interrupted')} AS interrupted,
              a.reason AS alert_reason, a.at AS alert_at
         FROM ai_chats c
         LEFT JOIN ai_messages m ON m.id = c.current_leaf_id AND m.role = 'assistant' AND m.status IN ('error', 'streaming')
         LEFT JOIN ai_chat_alerts a ON a.chat_id = c.id
        WHERE c.id IN (SELECT value FROM json_each(?)) AND (m.id IS NOT NULL OR a.chat_id IS NOT NULL)`,
      JSON.stringify(ids),
    );
    for (const r of rows) {
      if (r.mid && r.status === 'streaming') {
        const ask = !!r.ask && !r.ask_answer && !r.ask_skipped;
        if (r.ap || ask) {
          out.set(r.chat_id, { kind: 'approval', messageId: r.mid, ...(r.ap ? (r.ap_tool ? { tool: String(r.ap_tool) } : {}) : { ask: true }) });
          continue;
        }
      }
      // A failed answer older than its chat was copied in ("Duplizieren", fork, import keep the times, D1V-02): it is
      // the original's history, not something that went wrong here – no hint for the copy.
      const failed: AiChatAttention | null =
        r.mid && r.status === 'error' && !(r.created_at && r.created_at < r.chat_created)
          ? { kind: 'error', messageId: r.mid, at: r.created_at ?? '', reason: validReason(r.reason) ?? chatErrorReason({ message: r.error, interrupted: !!r.interrupted }) }
          : null;
      const alert: AiChatAttention | null = r.alert_at ? { kind: 'error', messageId: null, at: r.alert_at, reason: validReason(r.alert_reason) ?? 'other' } : null;
      // A running answer without a card: nothing to show (an alert is cleared when an answer starts).
      if (r.mid && r.status === 'streaming') continue;
      const pick = failed && alert ? (alert.at > failed.at ? alert : failed) : (failed ?? alert);
      if (pick) out.set(r.chat_id, pick);
    }
    return out;
  }

  /** Puts the hints into summaries; someone else's chat (`access: 'viewer'`) gets the kind only. */
  private withAttention<T extends AiChatSummary>(list: T[]): T[] {
    const map = this.attentionOf(list.map((c) => c.id));
    if (!map.size) return list;
    return list.map((c) => {
      const a = map.get(c.id);
      if (!a) return c;
      return { ...c, attention: c.access === 'viewer' ? readerAttention(a) : a };
    });
  }

  /** A run of the server could not start an answer in this chat (2.25.1, D1): the list shows it until the next one. */
  setAlert(chatId: string, message: string, reason: AiChatErrorReason = chatErrorReason({ message })) {
    if (!this.db.get('SELECT 1 FROM ai_chats WHERE id = ?', chatId)) return;
    this.db.run('INSERT OR REPLACE INTO ai_chat_alerts (chat_id, reason, message, at) VALUES (?, ?, ?, ?)', chatId, reason, message.slice(0, 500), now());
    this.d.events?.chatChanged(chatId, { meta: true, flush: true });
  }

  /** An answer starts (or the user went on): the alert is gone. */
  clearAlert(chatId: string): boolean {
    return this.db.run('DELETE FROM ai_chat_alerts WHERE chat_id = ?', chatId).changes > 0;
  }

  /** The alert is gone because of the user (D2V-09: a goal resumed); other tabs and devices update their list. */
  dismissAlert(chatId: string) {
    if (this.clearAlert(chatId)) this.d.events?.chatChanged(chatId, { meta: true, flush: true });
  }

  /** The originals of the forks among `rows` the user may read (one query for a whole list). */
  private readableSources(rows: Row[], userId: string): Set<string> {
    return readableChatIds(this.db, userId, rows.filter((r) => r.fork_src && r.fork_src_user !== userId).map((r) => r.fork_src as string));
  }

  /* Tags of chats (2.19, K10): lower case, nested with "/", sorted. */

  /** The tags of the user's chats (one query for the whole list). */
  private tagsOfUser(userId: string): Map<string, string[]> {
    const out = new Map<string, string[]>();
    for (const r of this.db.all<{ chat_id: string; tag: string }>('SELECT t.chat_id, t.tag FROM ai_chat_tags t JOIN ai_chats c ON c.id = t.chat_id WHERE c.user_id = ? ORDER BY t.tag', userId)) {
      const list = out.get(r.chat_id);
      if (list) list.push(r.tag);
      else out.set(r.chat_id, [r.tag]);
    }
    return out;
  }

  tagsOf(chatId: string): string[] {
    return this.db.all<{ tag: string }>('SELECT tag FROM ai_chat_tags WHERE chat_id = ? ORDER BY tag', chatId).map((r) => r.tag);
  }

  private setTags(chatId: string, tags: string[]) {
    this.db.run('DELETE FROM ai_chat_tags WHERE chat_id = ?', chatId);
    for (const tag of normalizeChatTags(tags)) this.db.run('INSERT OR IGNORE INTO ai_chat_tags (chat_id, tag) VALUES (?, ?)', chatId, tag);
  }

  message(r: Row): AiMessageDTO {
    return {
      id: r.id,
      parentId: r.parent_id,
      role: r.role,
      // A spoken answer still being written may start with its tone (`<ton>`, stored apart once done).
      content: r.role === 'assistant' && /^\s*<ton>/i.test(r.content) ? splitToneTag(r.content).text.replace(/^\s*<ton>[\s\S]*$/i, '') : r.content,
      reasoning: r.reasoning ?? '',
      reasoningMs: r.reasoning_ms ?? null,
      extra: parseJson<AiMessageExtra>(r.extra_json, {}),
      modelId: r.model_id,
      modelName: r.model_name != null ? planlessName(r.model_name) : r.model_name,
      attachments: parseJson(r.attachments_json, []),
      status: r.status,
      error: r.error,
      tokensIn: r.tokens_in,
      tokensOut: r.tokens_out,
      durationMs: r.duration_ms,
      createdAt: r.created_at,
      // The user's rating (2.19, K12): joined in by `messages`.
      ...(r.fb_rating != null ? { feedback: feedbackOf(r.fb_rating, r.fb_reasons, r.fb_comment, r.fb_source) } : {}),
    };
  }

  /** A stored message by id (null when it is gone, e.g. deleted with its chat). */
  messageById(id: string): AiMessageDTO | null {
    const r = this.db.get('SELECT * FROM ai_messages WHERE id = ?', id);
    return r ? this.message(r) : null;
  }

  /** All messages of a chat (every variant), oldest first. */
  messages(chatId: string): AiMessageDTO[] {
    return this.db
      .all(
        'SELECT m.*, f.rating AS fb_rating, f.reasons_json AS fb_reasons, f.comment AS fb_comment, f.source AS fb_source FROM ai_messages m LEFT JOIN ai_feedback f ON f.message_id = m.id WHERE m.chat_id = ? ORDER BY m.created_at, m.rowid',
        chatId,
      )
      .map((m) => this.message(m));
  }

  /**
   * The user's chats, pinned first, then newest. Without `q` the first `limit` (2.24, K1-07: the sidebar loads older
   * ones page by page; at most AI_CHAT_LIST_MAX at once); `chatsMore` says whether there are more.
   */
  chats(userId: string, opts: { q?: string; archived?: boolean; limit?: number } = {}): AiChatSummary[] {
    const q = opts.q?.trim();
    const rows = q
      ? this.db.all(
          `SELECT c.*, ${FORK_COLS} FROM ai_chats c ${FORK_JOIN} WHERE c.user_id = ? AND c.archived = ? AND c.temporary = 0 AND (c.title LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM ai_messages m WHERE m.chat_id = c.id AND m.content LIKE ? ESCAPE '\\'))
           ORDER BY c.pinned DESC, c.updated_at DESC LIMIT 500`,
          userId,
          opts.archived ? 1 : 0,
          `%${q.replace(/[\\%_]/g, (x) => '\\' + x)}%`,
          `%${q.replace(/[\\%_]/g, (x) => '\\' + x)}%`,
        )
      : // Fork columns joined in (2.25, C1): one statement for the whole list, no query per chat.
        this.db.all(
          `SELECT c.*, ${FORK_COLS} FROM ai_chats c ${FORK_JOIN} WHERE c.user_id = ? AND c.archived = ? AND c.temporary = 0 ORDER BY c.pinned DESC, c.updated_at DESC LIMIT ?`,
          userId,
          opts.archived ? 1 : 0,
          chatListLimit(opts.limit),
        );
    // Chats of others in the user's own folders (2.25, Paket B: members of a shared folder start their own chats there;
    // the folder's owner reads them). Not with a text search (`q`: own chats only, like before).
    const foreign = q ? [] : readableForeignChats(this.db, userId, { scope: 'ownFolders', archived: opts.archived, limit: AI_SHARED_LIST_MAX, extraCols: FORK_COLS, extraJoin: FORK_JOIN });
    const tags = this.tagsOfUser(userId);
    const all = [...rows, ...foreign];
    const readable = this.readableSources(all, userId);
    const out = this.withAttention(all.map((r) => this.summary(r, userId, tags.get(r.id), readable)));
    if (foreign.length) out.sort((a, b) => Number(b.pinned) - Number(a.pinned) || (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
    return out;
  }

  /**
   * "Mit mir geteilt" (2.25, Paket B): folders others shared with the user (with owner, role, date) and the chats of
   * others the user may read – shared directly or in such a folder – newest first, at most AI_SHARED_LIST_MAX.
   */
  shared(userId: string, opts: { archived?: boolean } = {}): AiSharedDTO {
    const folders = this.db
      .all(
        `WITH my_groups(group_id) AS (SELECT group_id FROM group_members WHERE user_id = ?)
         SELECT f.*, u.id AS user_id, u.username AS owner_username, u.display_name AS owner_display_name, u.avatar_version AS owner_avatar_version,
                MAX(CASE s.role WHEN 'editor' THEN 2 ELSE 1 END) AS role, MIN(s.created_at) AS shared_at
           FROM ai_folder_shares s JOIN ai_folders f ON f.id = s.folder_id JOIN users u ON u.id = f.user_id
          WHERE (s.user_id = ? OR s.group_id IN (SELECT group_id FROM my_groups)) AND f.user_id <> ?
          GROUP BY f.id ORDER BY f.name COLLATE NOCASE`,
        userId,
        userId,
        userId,
      )
      .map((r) => ({ ...this.folderDto(r), owner: ownerOf(r), role: (r.role === 2 ? 'editor' : 'viewer') as 'editor' | 'viewer', sharedAt: r.shared_at as string }));
    const rows = readableForeignChats(this.db, userId, { scope: 'shared', archived: opts.archived, limit: AI_SHARED_LIST_MAX + 1, extraCols: FORK_COLS, extraJoin: FORK_JOIN });
    const more = rows.length > AI_SHARED_LIST_MAX;
    const list = rows.slice(0, AI_SHARED_LIST_MAX);
    const readable = this.readableSources(list, userId);
    // A chat shared on its own keeps its folder only when the reader may see that folder (else the owner's folder id stays private).
    const seen = new Set(folders.map((f) => f.id));
    const chats = list.map((r) => ({ ...this.summary(r, userId, [], readable), ...(r.folder_id && !seen.has(r.folder_id) ? { folderId: null } : {}), owner: ownerOf(r), access: 'viewer' as const, via: r.via as 'chat' | 'folder', sharedAt: r.shared_at as string }));
    return { folders, chats: this.withAttention(chats), ...(more ? { more: true } : {}) };
  }

  /** More chats than `limit` (2.24, K1-07): the sidebar offers "Ältere Chats laden". */
  chatsMore(userId: string, opts: { archived?: boolean; limit?: number } = {}): boolean {
    return !!this.db.get('SELECT 1 FROM ai_chats WHERE user_id = ? AND archived = ? AND temporary = 0 LIMIT 1 OFFSET ?', userId, opts.archived ? 1 : 0, chatListLimit(opts.limit));
  }

  /** The user's chats about notes of a vault (AI panel, 2.15.0): with the note of the latest question there, newest first. */
  vaultChats(userId: string, vaultId: string, limit = 50): AiVaultChat[] {
    const rows = this.db.all(
      `SELECT * FROM (
         SELECT c.*, (SELECT json_extract(m.extra_json, '$.context.path') FROM ai_messages m
                      WHERE m.chat_id = c.id AND m.role = 'user' AND json_valid(m.extra_json) AND json_extract(m.extra_json, '$.context.vaultId') = ?
                      ORDER BY m.created_at DESC LIMIT 1) AS context_path,
                     (SELECT substr(m.content, 1, 120) FROM ai_messages m
                      WHERE m.chat_id = c.id AND m.role = 'user' AND json_valid(m.extra_json) AND json_extract(m.extra_json, '$.context.vaultId') = ?
                      ORDER BY m.created_at ASC LIMIT 1) AS context_question, ${FORK_COLS}
         FROM ai_chats c ${FORK_JOIN} WHERE c.user_id = ? AND c.archived = 0 AND c.temporary = 0
       ) WHERE context_path IS NOT NULL ORDER BY updated_at DESC LIMIT ?`,
      vaultId,
      vaultId,
      userId,
      limit,
    );
    const own = rows.map((r) => ({ ...this.summary(r, userId), path: String(r.context_path), question: String(r.context_question ?? '').replace(/\s+/g, ' ').trim() }));
    // Shared chats about notes of this vault (2.25, Paket B): only where the reader may read that note now. One query
    // for the chats, one for their questions about the vault.
    const foreign = readableForeignChats(this.db, userId, {
      scope: 'all',
      limit,
      extraCols: FORK_COLS,
      extraJoin: FORK_JOIN,
      where: `EXISTS (SELECT 1 FROM ai_messages m WHERE m.chat_id = c.id AND m.role = 'user' AND json_valid(m.extra_json) AND json_extract(m.extra_json, '$.context.vaultId') = ?)`,
      args: [vaultId],
    });
    if (!foreign.length) return this.withAttention(own);
    const asked = new Map<string, { path: string; question: string }>();
    for (const m of this.db.all<{ chat_id: string; path: string | null; q: string }>(
      `SELECT m.chat_id, json_extract(m.extra_json, '$.context.path') AS path, substr(m.content, 1, 120) AS q FROM ai_messages m
        WHERE m.chat_id IN (SELECT value FROM json_each(?)) AND m.role = 'user' AND json_valid(m.extra_json) AND json_extract(m.extra_json, '$.context.vaultId') = ?
        ORDER BY m.created_at, m.rowid`,
      JSON.stringify(foreign.map((r) => r.id)),
      vaultId,
    )) {
      const was = asked.get(m.chat_id);
      // The note of the latest question, the text of the first one (like the own chats above).
      asked.set(m.chat_id, { path: m.path ?? was?.path ?? '', question: was?.question ?? String(m.q ?? '') });
    }
    const gate = this.gateFor({ id: userId });
    const readable = this.readableSources(foreign, userId);
    const shared = foreign.flatMap((r) => {
      const a = asked.get(r.id);
      if (!a?.path || !gate(vaultId, a.path)) return [];
      return [{ ...this.summary(r, userId, [], readable), folderId: null, path: a.path, question: a.question.replace(/\s+/g, ' ').trim() }];
    });
    return this.withAttention([...own, ...shared].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0)).slice(0, limit));
  }

  /**
   * Spotlight and the sidebar: the user's own chats (not temporary) whose title or messages contain `q`, newest
   * first – the active ones, or with `archived` those of the archive (2.18.2, Q-47). Each hit names the first
   * message holding the match, for the jump to it.
   */
  searchChats(userId: string, q: string, limit = 8, archived = false): AiChatSearchHit[] {
    // "tag:garten" (2.19, K10) keeps the chats with that tag (or one nested below it); the rest is the text searched.
    const { tags, text } = splitTagQuery(q);
    const needle = text.length >= 2 ? text : '';
    if (!needle && !tags.length) return [];
    const max = Math.max(1, Math.min(50, Math.trunc(limit) || 8));
    const tagSql = tags.map(() => ' AND EXISTS (SELECT 1 FROM ai_chat_tags t WHERE t.chat_id = c.id AND (t.tag = ? OR substr(t.tag, 1, ?) = ?))').join('');
    const tagArgs = tags.flatMap((tag) => [tag, tag.length + 1, `${tag}/`]);
    if (!needle) {
      const rows = this.db.all(`SELECT c.id, c.title, c.updated_at, c.archived FROM ai_chats c WHERE c.user_id = ? AND c.archived = ? AND c.temporary = 0${tagSql} ORDER BY c.updated_at DESC LIMIT ?`, userId, archived ? 1 : 0, ...tagArgs, max);
      return rows.map((r) => ({ id: r.id, title: r.title, snippet: chatSnippet(r.title, ''), updatedAt: r.updated_at, messageId: null, archived: !!r.archived }));
    }
    const folded = searchFold(needle);
    const rows = this.db.all(
      `SELECT * FROM (
         SELECT c.id, c.title, c.updated_at, c.archived, c.current_leaf_id,
           (SELECT m.id FROM ai_messages m WHERE m.chat_id = c.id AND instr(ai_fold(m.content), ?) > 0 ORDER BY m.created_at, m.rowid LIMIT 1) AS hit_id
         FROM ai_chats c WHERE c.user_id = ? AND c.archived = ? AND c.temporary = 0${tagSql}
       ) WHERE hit_id IS NOT NULL OR instr(ai_fold(title), ?) > 0
       ORDER BY updated_at DESC LIMIT ?`,
      folded,
      userId,
      archived ? 1 : 0,
      ...tagArgs,
      folded,
      max,
    );
    const own: AiChatSearchHit[] = rows.map((r) => {
      const hit = r.hit_id ? this.searchHitMessage(r.id, r.current_leaf_id, folded) : null;
      return { id: r.id, title: r.title, snippet: chatSnippet(hit?.text ?? r.title, needle), updatedAt: r.updated_at, messageId: hit?.id ?? null, archived: !!r.archived };
    });
    // Chats of others the user may read (2.25, Paket B): title and message texts – what the reader sees of them anyway
    // (`extra` with its notes and tool results is never searched). Tags are the owner's: a tag search finds own chats only.
    if (tags.length) return own;
    const foreign = readableForeignChats(this.db, userId, {
      scope: 'all',
      archived,
      limit: max,
      where: '(instr(ai_fold(c.title), ?) > 0 OR EXISTS (SELECT 1 FROM ai_messages m WHERE m.chat_id = c.id AND instr(ai_fold(m.content), ?) > 0))',
      args: [folded, folded],
    });
    if (!foreign.length) return own;
    const shared: AiChatSearchHit[] = foreign.map((r) => {
      const hit = this.searchHitMessage(r.id, r.current_leaf_id, folded);
      return { id: r.id, title: r.title, snippet: chatSnippet(hit?.text ?? r.title, needle), updatedAt: r.updated_at, messageId: hit?.id ?? null, archived: !!r.archived, owner: ownerOf(r) };
    });
    return [...own, ...shared].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0)).slice(0, max);
  }

  /**
   * The message of a chat a search hit points to (Q-47): of all holding the match, the first on the visible path
   * whose shown text holds it (not only the text folded into the steps of an answer), else the first on the path,
   * else the first at all. The snippet comes from the shown text where it holds the match.
   */
  private searchHitMessage(chatId: string, leafId: string | null, folded: string): { id: string; text: string } | null {
    const found = this.db.all('SELECT * FROM ai_messages WHERE chat_id = ? AND instr(ai_fold(content), ?) > 0 ORDER BY created_at, rowid', chatId, folded).map((m) => this.message(m));
    if (!found.length) return null;
    const tree = this.db.all<{ id: string; parentId: string | null }>('SELECT id, parent_id AS parentId FROM ai_messages WHERE chat_id = ?', chatId);
    const path = new Set(messagePath(tree, leafId).map((m) => m.id));
    const shown = (m: AiMessageDTO) => (m.role === 'assistant' ? visibleAnswerText(m) : m.content);
    const shows = (m: AiMessageDTO) => searchFold(shown(m)).includes(folded);
    const best = found.find((m) => path.has(m.id) && shows(m)) ?? found.find((m) => path.has(m.id)) ?? found.find(shows) ?? found[0];
    return { id: best.id, text: shows(best) ? shown(best) : best.content };
  }

  chatRow(userId: string, id: string): Row {
    const r = this.db.get('SELECT * FROM ai_chats WHERE id = ? AND user_id = ?', id, userId);
    if (!r) throw notFound('Chat nicht gefunden');
    return r;
  }

  /*
   * Read access to a chat (2.25, C1). The one place that says who may read a chat besides its owner: forks
   * (`forkChat`, `forks`) and `forkOf.title` ask here. Today only the owner ("owner"); Paket B (shared folders and
   * chats) adds "viewer" here for chats shared with the user or lying in a folder shared with them – the callers stay
   * as they are. Temporary chats are never readable by others. Writing stays with `chatRow` (owner only).
   */

  /**
   * 'owner', 'viewer' (2.25, Paket B: shared with the user directly or through a group, or lying in a folder the user may
   * see) or null (no access, or no such chat). Computed from the tables at every call (`sharing.ts`, no cache).
   */
  chatAccess(user: { id: string }, chatId: string): ChatAccess | null {
    return chatAccessOf(this.db, user.id, chatId);
  }

  /** Of `ids`, those the user may read (one query; lists, the fork bar). */
  readableChats(user: { id: string }, ids: string[]): Set<string> {
    return readableChatIds(this.db, user.id, ids);
  }

  /** The note gate of a reader (2.25, Paket B): nothing passes without the app's vault access. */
  private gateFor(user: { id: string }): NoteGate {
    return this.d.noteGate?.(user) ?? NO_NOTES;
  }

  canReadChat(user: { id: string }, chatId: string): boolean {
    return this.chatAccess(user, chatId) !== null;
  }

  /** The chat's row if the user may read it (404 otherwise, also for someone else's chat: no hint that it exists). */
  readableChatRow(user: { id: string }, chatId: string): Row {
    if (!this.canReadChat(user, chatId)) throw notFound('Chat nicht gefunden');
    return this.db.get('SELECT * FROM ai_chats WHERE id = ?', chatId)!;
  }

  /**
   * A fingerprint of what `chat()` returns (2.24, K1-06): the chat's row, its tags and preset, and per message count,
   * newest row, text lengths and statuses – cheap in SQL, without reading the messages. Polling sends it back and gets
   * `unchanged` instead of the whole chat while nothing moved. 404 for someone else's chat.
   */
  chatStamp(userId: string, id: string): string {
    // Readers poll too (2.25, Paket B): the same fingerprint of the chat.
    const r = this.readableChatRow({ id: userId }, id);
    const m = this.db.get(
      `SELECT COUNT(*) AS n, MAX(rowid) AS last, TOTAL(LENGTH(content)) AS c, TOTAL(LENGTH(reasoning)) AS r, TOTAL(LENGTH(extra_json)) AS e,
              TOTAL(LENGTH(attachments_json)) AS a, TOTAL(LENGTH(IFNULL(error, ''))) AS err, TOTAL(IFNULL(tokens_out, 0)) AS t, GROUP_CONCAT(status) AS s
         FROM ai_messages WHERE chat_id = ?`,
      id,
    );
    const preset = this.db.get<{ preset_id: string }>('SELECT preset_id FROM ai_chat_presets WHERE chat_id = ?', id)?.preset_id ?? null;
    // S-181: the folder's authorship and the chat's consent show in the chat (`foreignFolder`).
    const folder = r.folder_id ? this.db.get('SELECT a.version, (SELECT version FROM ai_chat_folder_consent WHERE chat_id = ?) AS consent FROM ai_folder_authors a WHERE a.folder_id = ?', id, r.folder_id) : null;
    return createHash('sha1').update(JSON.stringify([r, this.tagsOf(id), preset, m, folder])).digest('base64url');
  }

  chat(userId: string, id: string): AiChatDTO {
    const r = this.chatRow(userId, id);
    const preset = this.db.get<{ preset_id: string }>('SELECT preset_id FROM ai_chat_presets WHERE chat_id = ?', id)?.preset_id ?? null;
    // S-181: a shared folder with someone else's instructions or knowledge (the chat marks it, reading tools ask).
    const foreign = r.temporary ? null : foreignFolderOf(this.db, userId, r.folder_id && folderAccessOf(this.db, userId, r.folder_id) ? r.folder_id : null);
    return {
      ...this.withAttention([this.summary(r, userId, this.tagsOf(id))])[0],
      messages: this.messages(id),
      currentLeafId: r.current_leaf_id,
      systemPrompt: r.system_prompt,
      params: params(r.params_json),
      presetId: preset,
      memory: memoryMode(r.memory_mode),
      ...(foreign ? { foreignFolder: foreignFolderDto(this.db, foreign, id) } : {}),
    };
  }

  /**
   * A chat for whoever may read it (2.25, Paket B): the owner gets `chat()`; a reader the cleaned view – every message
   * (all variants, so the arrows and comparisons work) with `readerExtra` (note contexts and sources only where the
   * reader may read the note now, tool calls by name and state, no cards, memories or view values) and without the
   * owner's ratings; no instructions, parameters, preset or tags of the owner. 404 for anyone else.
   */
  chatFor(user: { id: string }, id: string): AiChatDTO {
    const r = this.readableChatRow(user, id);
    if (r.user_id === user.id) return this.chat(user.id, id);
    const gate = this.gateFor(user);
    const messages = this.messages(id).map((m) => readerMessage(m, gate));
    // The folder only when the reader may see it (a chat shared on its own does not tell the owner's folder).
    const folderId = r.folder_id && folderAccessOf(this.db, user.id, r.folder_id) ? r.folder_id : null;
    return { ...this.withAttention([this.summary(r, user.id, [])])[0], folderId, messages, currentLeafId: r.current_leaf_id, systemPrompt: '', params: params(null), presetId: null, memory: 'inherit' };
  }

  /**
   * The owner of a file the user may read (2.25, Paket B): the user's own file, or a file attached to a message of a chat
   * the user may read (what the cleaned view shows). Null otherwise – the routes answer 404 as for an unknown file.
   */
  fileReader(user: { id: string }, fileId: string): string | null {
    const f = this.db.get<{ user_id: string }>('SELECT user_id FROM ai_files WHERE id = ?', fileId);
    if (!f) return null;
    if (f.user_id === user.id) return user.id;
    // Chats holding the file (its chat, or chats using it from the library) whose messages carry it as an attachment.
    const chats = this.db.all<{ id: string }>(
      `SELECT DISTINCT c.id FROM ai_chats c JOIN ai_messages m ON m.chat_id = c.id
        WHERE (c.id = (SELECT chat_id FROM ai_files WHERE id = ?) OR c.id IN (SELECT chat_id FROM ai_file_uses WHERE file_id = ?))
          AND c.user_id = ? AND m.attachments_json LIKE ? ESCAPE '\\' LIMIT 50`,
      fileId,
      fileId,
      // Only chats of the file's owner: their attachments are what a reader of the chat sees.
      f.user_id,
      `%"${fileId.replace(/[\\%_]/g, (x) => '\\' + x)}"%`,
    );
    const readable = readableChatIds(this.db, user.id, chats.map((c) => c.id));
    return readable.size ? f.user_id : null;
  }

  createChat(user: UserDTO, input: { title?: string; folderId?: string | null; modelId?: string | null; temporary?: boolean }): AiChatDTO {
    // Own folders, and folders shared with the user (2.25, Paket B: members start their own chats there – they stay theirs).
    const folder = input.folderId && folderAccessOf(this.db, user.id, input.folderId) ? this.db.get('SELECT * FROM ai_folders WHERE id = ?', input.folderId) : null;
    if (input.folderId && !folder) throw notFound('Ordner nicht gefunden');
    // Started in a folder: model and parameters are a template (copied). Its instructions are not copied any more
    // (2.19, K3): they apply live at every question while the chat is in the folder (`buildRequest`).
    const preset = folder ? parseJson<AiFolderSettings>(folder.settings_json, {}) : {};
    let model = input.modelId ?? null;
    // 2.25.1 (S-195): only a model the user may use (else 403 "model_unavailable"), like changing it later.
    if (model) model = this.d.usableModel(user, model).id as string;
    if (!model && preset.modelId) {
      try {
        model = this.d.usableModel(user, preset.modelId).id as string;
      } catch {
        model = null;
      }
    }
    const id = newId();
    const t = now();
    this.db.run(
      'INSERT INTO ai_chats (id, user_id, folder_id, title, model_id, temporary, system_prompt, params_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id,
      user.id,
      input.folderId ?? null,
      input.title ?? '',
      model,
      input.temporary ? 1 : 0,
      '',
      JSON.stringify(preset.params ?? {}),
      t,
      t,
    );
    this.d.events?.chatCreated(id);
    return this.chat(user.id, id);
  }

  updateChat(userId: string, id: string, patch: { title?: string; folderId?: string | null; pinned?: boolean; archived?: boolean; modelId?: string | null; systemPrompt?: string; params?: Partial<AiParams>; currentLeafId?: string; tags?: string[]; presetId?: string | null; memory?: AiChatMemoryMode }): AiChatDTO {
    const r = this.chatRow(userId, id);
    if (patch.presetId && !this.db.get('SELECT 1 FROM ai_presets WHERE id = ? AND user_id = ?', patch.presetId, userId)) throw notFound('Preset nicht gefunden');
    // Into an own folder or one shared with the user (2.25, Paket B).
    if (patch.folderId && patch.folderId !== r.folder_id && !folderAccessOf(this.db, userId, patch.folderId)) throw notFound('Ordner nicht gefunden');
    if (patch.currentLeafId && !this.db.get('SELECT 1 FROM ai_messages WHERE id = ? AND chat_id = ?', patch.currentLeafId, id)) throw notFound('Nachricht nicht gefunden');
    // Like ChatGPT (2.18.2, Q-54): only messages move a chat in the list (asking, another answer, editing one) –
    // renaming, moving, archiving, the model or the settings keep its place and its "last changed".
    this.db.run(
      'UPDATE ai_chats SET title = ?, folder_id = ?, pinned = ?, archived = ?, model_id = ?, system_prompt = ?, params_json = ?, current_leaf_id = ?, memory_mode = ? WHERE id = ?',
      patch.title ?? r.title,
      patch.folderId === undefined ? r.folder_id : patch.folderId,
      patch.pinned === undefined ? r.pinned : patch.pinned ? 1 : 0,
      patch.archived === undefined ? r.archived : patch.archived ? 1 : 0,
      patch.modelId === undefined ? r.model_id : patch.modelId,
      patch.systemPrompt ?? r.system_prompt,
      patch.params ? JSON.stringify({ ...params(r.params_json), ...patch.params }) : r.params_json,
      patch.currentLeafId ?? r.current_leaf_id,
      patch.memory ?? memoryMode(r.memory_mode),
      id,
    );
    // Tags (2.19, K10) replace the chat's; like renaming they do not move it in the list.
    if (patch.tags) this.setTags(id, patch.tags);
    if (patch.presetId === null) this.db.run('DELETE FROM ai_chat_presets WHERE chat_id = ?', id);
    else if (patch.presetId) this.db.run('INSERT INTO ai_chat_presets (chat_id, preset_id) VALUES (?, ?) ON CONFLICT(chat_id) DO UPDATE SET preset_id = excluded.preset_id', id, patch.presetId);
    return this.chat(userId, id);
  }

  /**
   * Deletes a chat. `files` (2.24, "Dateien mit löschen"): its library files that no other chat and no folder's
   * knowledge uses go too – the same way as deleting them on the page "Dateien" (out of every message, bytes, cache).
   * Returns the ids of the files deleted with it.
   */
  deleteChat(userId: string, id: string, o: { files?: boolean } = {}): string[] {
    const chat = this.chatRow(userId, id);
    const own = o.files && !chat.temporary ? this.ownLibraryFiles(userId, id) : [];
    this.dropChat(id);
    this.d.workspaces.remove(id);
    return own.length ? this.d.files.deleteEverywhere(userId, own, { onlyLibrary: true }) : [];
  }

  /**
   * Library files of a chat that only it uses (2.24): made or sent here (`chat_id`) or used here (`ai_file_uses`),
   * not used by any other chat and not in a folder's knowledge. What "Dateien mit löschen" takes along.
   */
  ownLibraryFiles(userId: string, chatId: string): string[] {
    return this.db
      .all<{ id: string }>(
        `SELECT f.id FROM ai_files f JOIN ai_library l ON l.file_id = f.id
          WHERE f.user_id = ? AND (f.chat_id = ? OR f.id IN (SELECT file_id FROM ai_file_uses WHERE chat_id = ?))
            AND (f.chat_id IS NULL OR f.chat_id = ?)
            AND f.id NOT IN (SELECT file_id FROM ai_file_uses WHERE chat_id <> ?)
            AND f.id NOT IN (SELECT file_id FROM ai_folder_knowledge WHERE file_id IS NOT NULL)`,
        userId,
        chatId,
        chatId,
        chatId,
        chatId,
      )
      .map((r) => r.id);
  }

  /** How many library files a chat has, and how many only it uses (2.24: whether deleting the chat asks). */
  chatFilesCount(userId: string, chatId: string): { files: number; own: number } {
    const chat = this.chatRow(userId, chatId);
    if (chat.temporary) return { files: 0, own: 0 };
    const all = this.db.get<{ n: number }>(
      'SELECT COUNT(*) AS n FROM ai_files WHERE user_id = ? AND id IN (SELECT file_id FROM ai_library) AND (chat_id = ? OR id IN (SELECT file_id FROM ai_file_uses WHERE chat_id = ?))',
      userId,
      chatId,
      chatId,
    );
    return { files: all?.n ?? 0, own: this.ownLibraryFiles(userId, chatId).length };
  }

  /**
   * Deletes a chat with its files. Files of the library (2.23: uploads, pictures of the AI, files shown under answers)
   * stay there without a chat – except for temporary chats, which leave nothing behind.
   */
  dropChat(id: string) {
    // Answers still running in it stop (they end quietly, see `generate`).
    for (const m of this.db.all<{ id: string }>('SELECT id FROM ai_messages WHERE chat_id = ?', id)) this.d.abort(m.id);
    // Who hears of the delete (D1): known only while the chat still exists.
    const readers = this.d.events?.access.recipientsForChat(id) ?? [];
    // Rows first, all or nothing (X-10); the bytes go only once the rows are gone (a failure leaves no row without file).
    const gone = this.db.transaction(() => {
      const temporary = !!this.db.get('SELECT 1 FROM ai_chats WHERE id = ? AND temporary = 1', id);
      if (!temporary) this.db.run('UPDATE ai_files SET chat_id = NULL WHERE chat_id = ? AND (id IN (SELECT file_id FROM ai_library) OR id IN (SELECT file_id FROM ai_images))', id);
      const files = this.db.all('SELECT id, kind FROM ai_files WHERE chat_id = ?', id);
      this.db.run('DELETE FROM ai_files WHERE chat_id = ?', id);
      this.db.run('DELETE FROM ai_chats WHERE id = ?', id);
      return files;
    });
    this.d.events?.chatDeleted(id, readers);
    try {
      this.d.files.remove(gone);
    } catch {
      // Bytes left behind are harmless (no row points to them any more).
    }
  }

  /**
   * The files of a chat (2.14.0): uploaded with questions, made by tools for answers, and the workspace of code runs.
   */
  chatFiles(userId: string, chatId: string): AiChatFiles {
    const chat = this.readableChatRow({ id: userId }, chatId);
    // A reader (2.25, Paket B): only the files attached to its messages, and of the workspace only the files shown there.
    if (chat.user_id !== userId) return this.readerChatFiles(chat);
    const role = new Map<string, { role: string; at: string }>();
    for (const m of this.db.all<{ role: string; attachments_json: string; created_at: string }>('SELECT role, attachments_json, created_at FROM ai_messages WHERE chat_id = ? ORDER BY created_at', chatId))
      for (const a of parseJson<AiAttachment[]>(m.attachments_json, [])) if (!role.has(a.id)) role.set(a.id, { role: m.role, at: m.created_at });
    // With files of the library used here (2.23).
    const rows = this.db.all<{ id: string; name: string; mime: string; size: number; kind: AiAttachment['kind']; created_at: string }>(
      'SELECT id, name, mime, size, kind, created_at FROM ai_files WHERE (chat_id = ? OR id IN (SELECT file_id FROM ai_file_uses WHERE chat_id = ?)) AND user_id = ? ORDER BY created_at',
      chatId,
      chatId,
      userId,
    );
    const dto = (r: (typeof rows)[number]) => ({ id: r.id, name: r.name, mime: r.mime, size: r.size, kind: r.kind, createdAt: r.created_at });
    return {
      uploaded: rows.filter((r) => role.get(r.id)?.role === 'user').map(dto),
      made: rows.filter((r) => role.get(r.id)?.role === 'assistant').map(dto),
      workspace: this.d.workspaces.list(chatId),
    };
  }

  /** The files of someone else's chat for a reader: attachments of its messages (the owner's files), shown workspace files. */
  private readerChatFiles(chat: Row): AiChatFiles {
    const uploaded = new Map<string, AiAttachment & { createdAt: string }>();
    const made = new Map<string, AiAttachment & { createdAt: string }>();
    const shown = new Set<string>();
    for (const m of this.db.all<{ role: string; attachments_json: string; created_at: string }>('SELECT role, attachments_json, created_at FROM ai_messages WHERE chat_id = ? ORDER BY created_at, rowid', chat.id))
      for (const a of parseJson<AiAttachment[]>(m.attachments_json, [])) {
        if (a.path) shown.add(a.path);
        const into = m.role === 'user' ? uploaded : made;
        if (!uploaded.has(a.id) && !made.has(a.id)) into.set(a.id, { ...a, createdAt: m.created_at });
      }
    // Only files that still exist and are the owner's (a deleted file stays out).
    const ids = [...uploaded.keys(), ...made.keys()];
    const present = new Set(ids.length ? this.db.all<{ id: string }>('SELECT id FROM ai_files WHERE id IN (SELECT value FROM json_each(?)) AND user_id = ?', JSON.stringify(ids), chat.user_id).map((r) => r.id) : []);
    return {
      uploaded: [...uploaded.values()].filter((a) => present.has(a.id)),
      made: [...made.values()].filter((a) => present.has(a.id)),
      workspace: this.d.workspaces.list(chat.id).filter((w) => shown.has(w.path)),
    };
  }

  /** Whether a workspace file was shown in a chat (attached to one of its answers by `show_files` or a run). */
  private workspaceShown(chatId: string, rel: string): boolean {
    for (const m of this.db.all<{ attachments_json: string }>("SELECT attachments_json FROM ai_messages WHERE chat_id = ? AND attachments_json LIKE '%\"path\"%'", chatId))
      if (parseJson<AiAttachment[]>(m.attachments_json, []).some((a) => a.path === rel)) return true;
    return false;
  }

  /**
   * Removes a file from a chat: from the messages that carried it (the model no longer sees it). A file of the library
   * (2.23) stays there and in its other chats; any other file is deleted from disk once no chat uses it.
   */
  deleteChatFile(userId: string, chatId: string, fileId: string) {
    this.chatRow(userId, chatId);
    const f = this.db.get('SELECT id, kind, id IN (SELECT file_id FROM ai_library) AS library FROM ai_files WHERE id = ? AND (chat_id = ? OR id IN (SELECT file_id FROM ai_file_uses WHERE chat_id = ?)) AND user_id = ?', fileId, chatId, chatId, userId);
    if (!f) throw notFound('Datei nicht gefunden');
    const drop = this.db.transaction(() => {
      for (const m of this.db.all<{ id: string; attachments_json: string }>('SELECT id, attachments_json FROM ai_messages WHERE chat_id = ?', chatId)) {
        const list = parseJson<AiAttachment[]>(m.attachments_json, []);
        if (list.some((a) => a.id === fileId)) this.db.run('UPDATE ai_messages SET attachments_json = ? WHERE id = ?', JSON.stringify(list.filter((a) => a.id !== fileId)), m.id);
      }
      this.db.run('DELETE FROM ai_file_uses WHERE file_id = ? AND chat_id = ?', fileId, chatId);
      if (f.library || this.db.get('SELECT 1 FROM ai_file_uses WHERE file_id = ?', fileId)) {
        // Still in the library or another chat: it only leaves this one.
        this.db.run('UPDATE ai_files SET chat_id = NULL WHERE id = ? AND chat_id = ?', fileId, chatId);
        return false;
      }
      this.db.run('DELETE FROM ai_files WHERE id = ?', fileId);
      return true;
    });
    if (drop) this.d.files.remove([f]);
  }

  /** A file of the chat's workspace (download), or removing one (or all). */
  workspaceFile(userId: string, chatId: string, rel: string): { name: string; data: Buffer } {
    const chat = this.readableChatRow({ id: userId }, chatId);
    // A reader (2.25, Paket B): only files the chat showed (others of the workspace look like missing ones).
    if (chat.user_id !== userId && !this.workspaceShown(chatId, rel)) throw notFound('Datei nicht gefunden');
    const f = this.d.workspaces.read(chatId).find((x) => x.path === rel);
    if (!f) throw notFound('Datei nicht gefunden');
    return { name: path.basename(f.path), data: Buffer.from(f.data) };
  }

  deleteWorkspaceFile(userId: string, chatId: string, rel?: string) {
    this.chatRow(userId, chatId);
    if (!rel) return this.d.workspaces.remove(chatId);
    const rest = this.d.workspaces.read(chatId).filter((x) => x.path !== rel);
    this.d.workspaces.replace(chatId, rest.map((x) => ({ path: x.path, data: Buffer.from(x.data) })));
  }

  /**
   * Keeps a temporary chat (2.26, T1): it becomes a normal chat in place – listed, searchable, no longer deleted when
   * it is left or after 6 hours. Its files join the library like those of any chat, within the user's space (like
   * `cloneChat`, F1-16/R3-CV01: uploads to a temporary chat skipped the limit). A normal chat stays as it is.
   */
  keepChat(user: UserDTO, id: string): AiChatDTO {
    const src = this.chatRow(user.id, id);
    if (!src.temporary) return this.chat(user.id, id);
    const files = this.db.all<{ id: string; size: number }>('SELECT id, size FROM ai_files WHERE chat_id = ? AND id NOT IN (SELECT file_id FROM ai_library)', id);
    const adding = files.reduce((n, f) => n + (Number(f.size) || 0), 0);
    const full = adding > 0 ? this.d.files.libraryFull(user.id, adding) : null;
    if (full) throw badRequest(full);
    const t = now();
    this.db.transaction(() => {
      this.db.run('UPDATE ai_chats SET temporary = 0 WHERE id = ?', id);
      for (const f of files) {
        const uploaded = this.db.get("SELECT 1 FROM ai_messages WHERE chat_id = ? AND role = 'user' AND attachments_json LIKE ?", id, `%"${f.id}"%`);
        toLibrary(this.db, f.id, uploaded ? 'upload' : 'ai', t, id);
        this.db.run('INSERT OR IGNORE INTO ai_file_uses (file_id, chat_id, created_at) VALUES (?, ?, ?)', f.id, id, t);
      }
    });
    // Other tabs list it from now on (the server never listed it while temporary).
    this.d.events?.chatCreated(id);
    return this.chat(user.id, id);
  }

  /** Copy of a chat with all variants and attachments (title "… (Kopie)"). */
  cloneChat(user: UserDTO, id: string): AiChatDTO {
    const src = this.chatRow(user.id, id);
    // The files of a temporary chat join the library with the copy (F1-16): within the user's space (R3-CV01; uploads
    // to a temporary chat skip the limit, F1-12, so copying them again and again went past it).
    if (src.temporary) {
      const adding = this.db.get<{ n: number }>('SELECT COALESCE(SUM(size), 0) AS n FROM ai_files WHERE chat_id = ? AND id NOT IN (SELECT file_id FROM ai_library)', id)!.n;
      const full = adding > 0 ? this.d.files.libraryFull(user.id, adding) : null;
      if (full) throw badRequest(full);
    }
    const copy = newId();
    const t = now();
    this.db.transaction(() => {
      this.db.run(
        `INSERT INTO ai_chats (id, user_id, folder_id, title, model_id, pinned, archived, temporary, system_prompt, params_json, current_leaf_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 0, 0, 0, ?, ?, NULL, ?, ?)`,
        copy,
        user.id,
        src.folder_id,
        `${src.title || 'Chat'} (Kopie)`.slice(0, 200),
        src.model_id,
        src.system_prompt,
        src.params_json,
        t,
        t,
      );
      // 2.32 (C): the copy keeps the chat's memory choice.
      this.db.run('UPDATE ai_chats SET memory_mode = ? WHERE id = ?', memoryMode(src.memory_mode), copy);
      const files = new Map<string, string>();
      // Files of the library (2.23) are not copied: the copy uses them too (same bytes, one entry in "Dateien").
      const shared = new Set<string>();
      for (const f of this.db.all<{ id: string }>('SELECT id FROM ai_files WHERE user_id = ? AND id IN (SELECT file_id FROM ai_library) AND (chat_id = ? OR id IN (SELECT file_id FROM ai_file_uses WHERE chat_id = ?))', user.id, id, id)) {
        shared.add(f.id);
        this.db.run('INSERT OR IGNORE INTO ai_file_uses (file_id, chat_id, created_at) VALUES (?, ?, ?)', f.id, copy, t);
      }
      for (const f of this.db.all('SELECT * FROM ai_files WHERE chat_id = ? AND id NOT IN (SELECT file_id FROM ai_library)', id)) {
        const fid = newId();
        if (!this.d.files.copy(f.kind, f.id, fid)) continue;
        this.db.run('INSERT INTO ai_files (id, user_id, chat_id, name, mime, size, kind, text_content, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', fid, user.id, copy, f.name, f.mime, f.size, f.kind, f.text_content, f.created_at);
        files.set(f.id, fid);
        // The copy of a temporary chat is a normal chat (F1-16): its files join the library like those of any chat.
        if (src.temporary) {
          const uploaded = this.db.get("SELECT 1 FROM ai_messages WHERE chat_id = ? AND role = 'user' AND attachments_json LIKE ?", id, `%"${f.id}"%`);
          toLibrary(this.db, fid, uploaded ? 'upload' : 'ai', t, copy);
          this.db.run('INSERT OR IGNORE INTO ai_file_uses (file_id, chat_id, created_at) VALUES (?, ?, ?)', fid, copy, t);
        }
      }
      // Picture references in the answers (inputs, mask, references of a picture request) point to the copies.
      const remap = (json: string | null) => (json ? [...files].reduce((out, [from, to]) => out.split(`"${from}"`).join(`"${to}"`), json) : json);
      const ids = new Map<string, string>();
      for (const m of this.db.all('SELECT * FROM ai_messages WHERE chat_id = ? ORDER BY created_at, rowid', id)) {
        const mid = newId();
        ids.set(m.id, mid);
        const attachments = parseJson<AiAttachment[]>(m.attachments_json, [])
          .filter((a) => files.has(a.id) || shared.has(a.id))
          .map((a) => ({ ...a, id: files.get(a.id) ?? a.id }));
        this.db.run(
          `INSERT INTO ai_messages (id, chat_id, parent_id, role, content, reasoning, reasoning_ms, extra_json, model_id, model_name, attachments_json, status, error, tokens_in, tokens_out, duration_ms, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          mid,
          copy,
          m.parent_id ? (ids.get(m.parent_id) ?? null) : null,
          m.role,
          m.content,
          m.reasoning,
          m.reasoning_ms,
          remap(m.extra_json),
          m.model_id,
          m.model_name,
          JSON.stringify(attachments),
          m.status === 'streaming' ? 'stopped' : m.status,
          m.error,
          m.tokens_in,
          m.tokens_out,
          m.duration_ms,
          m.created_at,
        );
      }
      this.db.run('UPDATE ai_chats SET current_leaf_id = ? WHERE id = ?', src.current_leaf_id ? (ids.get(src.current_leaf_id) ?? null) : null, copy);
      this.setTags(copy, this.tagsOf(id));
      // The chat's own knowledge (2.24): the same entries (read with the user's rights at every question anyway).
      for (const k of this.db.all('SELECT * FROM ai_chat_knowledge WHERE chat_id = ? ORDER BY sort, created_at', id))
        this.db.run('INSERT INTO ai_chat_knowledge (id, chat_id, kind, vault_id, path, sort, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', newId(), copy, k.kind, k.vault_id, k.path, k.sort, t);
    });
    return this.chat(user.id, copy);
  }

  /**
   * A fork (2.25, C1): "Forken" copies the visible path of a chat (to its current leaf), "Ab hier forken"
   * (`messageId`) the path up to that message – no other variants, unlike "Duplizieren" (`cloneChat`). The fork belongs
   * to the caller, is titled "… (Fork)" and remembers its original (`ai_chat_forks`). The source may be any chat the
   * caller may read (`canReadChat`: today their own; Paket B adds shared ones).
   *
   * Files on the copied path: the caller's own library files are linked (`ai_file_uses`); library files of someone
   * else are copied into the caller's library (the library limit applies, `libraryFull`); other files are copied byte
   * by byte as files of the fork. Not copied: goal, queue, shares, feedback (separate tables, the source's state) and
   * the preset link (presets are the owner's; the fork keeps model, instructions and parameters instead). Tags, folder
   * and the chat's knowledge only from an own chat – they are the owner's organisation and reach into their vaults.
   */
  forkChat(input: { user: UserDTO; sourceChatId: string; messageId?: string }): AiChatDTO {
    const { user } = input;
    const src = this.readableChatRow(user, input.sourceChatId);
    const own = src.user_id === user.id;
    const rows = this.db.all('SELECT * FROM ai_messages WHERE chat_id = ? ORDER BY created_at, rowid', src.id);
    const tree = rows.map((r) => ({ id: r.id as string, parentId: r.parent_id as string | null, r }));
    const ids = new Set(tree.map((m) => m.id));
    // The visible end of the chat: its current leaf, else (never set) the newest message.
    const end = src.current_leaf_id && ids.has(src.current_leaf_id) ? (src.current_leaf_id as string) : (tree.at(-1)?.id ?? null);
    // A message of another chat is as unknown as a missing one (S-141).
    if (input.messageId && !ids.has(input.messageId)) throw notFound('Nachricht nicht gefunden');
    const leaf = input.messageId ?? end;
    const chain = messagePath(tree, leaf).map((m) => m.r);
    const whole = leaf === end;

    // Files the copied messages refer to (attachments, pictures of answers): only those, not files of other branches.
    const refs = chain.map((m) => `${m.attachments_json ?? ''}\n${m.extra_json ?? ''}`).join('\n');
    const candidates = this.db
      .all(
        `SELECT f.*, l.origin AS lib_origin, l.file_id IS NOT NULL AS library FROM ai_files f LEFT JOIN ai_library l ON l.file_id = f.id
          WHERE f.chat_id = ? OR f.id IN (SELECT file_id FROM ai_file_uses WHERE chat_id = ?)`,
        src.id,
        src.id,
      )
      .filter((f) => refs.includes(`"${f.id}"`));
    const linked = candidates.filter((f) => f.library && f.user_id === user.id);
    const intoLibrary = candidates.filter((f) => f.library && f.user_id !== user.id);
    const plain = candidates.filter((f) => !f.library && f.chat_id === src.id);
    // Someone else's library files become the caller's: they count against the caller's space. So do the files of a
    // temporary chat (they join the library below; uploads there skip the limit, F1-12 – R3-CV01).
    const adding = [...intoLibrary, ...(src.temporary ? plain : [])].reduce((n, f) => n + (Number(f.size) || 0), 0);
    if (adding > 0) {
      const full = this.d.files.libraryFull(user.id, adding);
      if (full) throw badRequest(full);
    }

    let model: string | null = src.model_id ?? null;
    if (!own && model) {
      try {
        this.d.usableModel(user, model);
      } catch {
        model = null;
      }
    }
    const folder = own && src.folder_id ? (src.folder_id as string) : null;
    const copy = newId();
    const t = now();
    const copied: Row[] = [];
    try {
      this.db.transaction(() => {
        // 2.35 (P1b): the line of the fork – its first chat and its number ("1.2"), taken inside the transaction.
        const line = this.forkLine(src.id);
        this.db.run(
          `INSERT INTO ai_chats (id, user_id, folder_id, title, model_id, pinned, archived, temporary, system_prompt, params_json, current_leaf_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 0, 0, 0, ?, ?, NULL, ?, ?)`,
          copy,
          user.id,
          folder,
          forkTitle(src.title, line.path),
          model,
          own ? src.system_prompt : this.forkSystemPrompt(src),
          // The owner's parameters are not part of the shared view either (R3-B02, R3-BV01): a fork of someone else's
          // chat starts with the defaults.
          own ? src.params_json : JSON.stringify(EMPTY_AI_PARAMS),
          t,
          t,
        );
        // 2.32 (C): a fork of an own chat keeps its memory choice; someone else's starts with the folder's switch.
        if (own) this.db.run('UPDATE ai_chats SET memory_mode = ? WHERE id = ?', memoryMode(src.memory_mode), copy);
        const files = new Map<string, string>();
        const keep = new Set<string>();
        for (const f of linked) {
          keep.add(f.id);
          this.db.run('INSERT OR IGNORE INTO ai_file_uses (file_id, chat_id, created_at) VALUES (?, ?, ?)', f.id, copy, t);
        }
        for (const f of [...intoLibrary, ...plain]) {
          const fid = newId();
          if (!this.d.files.copy(f.kind, f.id, fid)) continue;
          copied.push({ id: fid, kind: f.kind });
          this.db.run('INSERT INTO ai_files (id, user_id, chat_id, name, mime, size, kind, text_content, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', fid, user.id, copy, f.name, f.mime, f.size, f.kind, f.text_content, f.created_at);
          files.set(f.id, fid);
          // A library file of someone else, or a file of a temporary chat (like `cloneChat`, F1-16): into the library.
          if (f.library || src.temporary) {
            toLibrary(this.db, fid, f.lib_origin ?? (chain.some((m) => m.role === 'user' && String(m.attachments_json).includes(`"${f.id}"`)) ? 'upload' : 'ai'), t, copy);
            this.db.run('INSERT OR IGNORE INTO ai_file_uses (file_id, chat_id, created_at) VALUES (?, ?, ?)', fid, copy, t);
          }
        }
        const remap = (json: string | null) => (json ? [...files].reduce((out, [from, to]) => out.split(`"${from}"`).join(`"${to}"`), json) : json);
        let parent: string | null = null;
        for (const m of chain) {
          const mid = newId();
          const attachments = parseJson<AiAttachment[]>(m.attachments_json, [])
            .filter((a) => files.has(a.id) || keep.has(a.id))
            .map((a) => ({ ...a, id: files.get(a.id) ?? a.id }));
          this.db.run(
            `INSERT INTO ai_messages (id, chat_id, parent_id, role, content, reasoning, reasoning_ms, extra_json, model_id, model_name, attachments_json, status, error, tokens_in, tokens_out, duration_ms, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            mid,
            copy,
            parent,
            m.role,
            m.content,
            m.reasoning,
            m.reasoning_ms,
            own ? remap(m.extra_json) : this.forkExtra(user, remap(m.extra_json)),
            m.model_id,
            m.model_name,
            JSON.stringify(attachments),
            m.status === 'streaming' ? 'stopped' : m.status,
            m.error,
            m.tokens_in,
            m.tokens_out,
            m.duration_ms,
            m.created_at,
          );
          parent = mid;
        }
        this.db.run('UPDATE ai_chats SET current_leaf_id = ? WHERE id = ?', parent, copy);
        this.db.run(
          'INSERT INTO ai_chat_forks (chat_id, source_chat_id, source_message_id, source_user_id, fork_message_id, copied, whole, created_at, root_chat_id, fork_seq, fork_path) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          copy,
          src.id,
          leaf,
          src.user_id,
          parent,
          chain.length,
          whole ? 1 : 0,
          t,
          line.root,
          line.seq,
          line.path,
        );
        if (own) {
          this.setTags(copy, this.tagsOf(src.id));
          for (const k of this.db.all('SELECT * FROM ai_chat_knowledge WHERE chat_id = ? ORDER BY sort, created_at', src.id))
            this.db.run('INSERT INTO ai_chat_knowledge (id, chat_id, kind, vault_id, path, sort, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', newId(), copy, k.kind, k.vault_id, k.path, k.sort, t);
        }
      });
    } catch (e) {
      // Rows rolled back: the copied bytes go too.
      if (copied.length) this.d.files.remove(copied);
      throw e;
    }
    // Live channel (D1): the fork is a new chat of the caller; the original's `forkCount` moved (fork bar, badge).
    this.d.events?.chatCreated(copy);
    this.d.events?.chatChanged(src.id, { meta: true });
    return this.chat(user.id, copy);
  }

  /**
   * Where a new fork of `sourceId` goes (2.35, P1b): the first chat of the line, the next number among the forks of
   * the source and the path in the tree. A source whose own line lost its start (its source deleted, rows from before
   * the migration) starts a line of its own.
   */
  private forkLine(sourceId: string): { root: string; seq: number; path: string } {
    const up = this.db.get<{ root_chat_id: string | null; fork_path: string | null }>('SELECT root_chat_id, fork_path FROM ai_chat_forks WHERE chat_id = ?', sourceId);
    const inLine = !!up?.root_chat_id && !!up.fork_path;
    const root = inLine ? up!.root_chat_id! : sourceId;
    const base = inLine ? `${up!.fork_path}.` : '';
    // The next number after every one in use below the source – also of a deleted fork whose forks still carry it,
    // so "1" never comes back while "1.1" lives.
    let max = this.db.get<{ n: number | null }>('SELECT MAX(fork_seq) AS n FROM ai_chat_forks WHERE source_chat_id = ?', sourceId)?.n ?? 0;
    for (const r of this.db.all<{ fork_path: string }>("SELECT fork_path FROM ai_chat_forks WHERE root_chat_id = ? AND fork_path LIKE ? ESCAPE '\\'", root, `${base}%`)) {
      const n = Number(r.fork_path.slice(base.length).split('.')[0]);
      if (Number.isFinite(n) && n > max) max = n;
    }
    const seq = max + 1;
    return { root, seq, path: `${base}${seq}` };
  }

  /**
   * `extra` of a message copied from someone else's chat (2.25, Paket B): exactly what the caller saw as a reader
   * (`readerExtra` with their note rights now) – nothing a fork would carry beyond the shared view.
   */
  private forkExtra(user: { id: string }, json: string | null): string {
    return JSON.stringify(readerExtra(parseJson<AiMessageExtra>(json, {}), this.gateFor(user)));
  }

  /**
   * Instructions of someone else's chat in a fork (2.25, Paket B): none – the owner's instructions are not part of the
   * shared view (they may name private things; the reader never saw them), so the fork starts without.
   */
  private forkSystemPrompt(src: Row): string {
    void src;
    return '';
  }

  /**
   * The fork bar (2.25, C1; 2.35 P1b): the first chat of the line of `chatId` (the chat itself, its recorded root, or –
   * for rows without one – its direct source) and every fork of that line with its path in the tree ("1.2"). Someone
   * else's fork the caller may not read shows only owner, date and path (no id, no title, S-233), and only while the
   * caller may read the original – otherwise it is left out. 404 for a chat the caller may not read.
   */
  forks(user: { id: string }, chatId: string): AiChatForks {
    this.readableChatRow(user, chatId);
    const link = this.db.get<{ source_chat_id: string | null; root_chat_id: string | null; fork_path: string | null }>('SELECT source_chat_id, root_chat_id, fork_path FROM ai_chat_forks WHERE chat_id = ?', chatId);
    // The whole line (2.35) only when its first chat is known to the caller: they may read it, or forked it themselves.
    // Otherwise (a fork of someone's fork whose start they never saw, a line whose start is gone, rows from before the
    // migration) the bar stays as in 2.25: the direct source and its forks, without paths (S-233).
    const lineRoot = link?.root_chat_id ?? null;
    const lineKnown =
      !!lineRoot &&
      (this.canReadChat(user, lineRoot) ||
        !!this.db.get('SELECT 1 FROM ai_chat_forks k JOIN ai_chats c ON c.id = k.chat_id WHERE k.source_chat_id = ? AND c.user_id = ?', lineRoot, user.id));
    const tree = !link || lineKnown;
    const rootId = !link ? chatId : lineKnown ? lineRoot : link.source_chat_id;
    const item = (r: Row, readable: boolean): AiChatForkItem => ({
      id: readable ? r.id : null,
      ...(readable ? { title: r.title } : {}),
      owner: { id: r.user_id, name: r.owner_name ?? '' },
      createdAt: r.created_at,
      current: r.id === chatId,
      mine: r.user_id === user.id,
    });
    const forkSql = `SELECT c.id, c.title, c.user_id, u.display_name AS owner_name, k.created_at, k.whole, k.copied, k.fork_seq, k.fork_path
       FROM ai_chat_forks k JOIN ai_chats c ON c.id = k.chat_id JOIN users u ON u.id = c.user_id`;
    const path = (r: Row): string | undefined => (tree && r.fork_path ? r.fork_path : undefined);
    const fork = (r: Row, readable: boolean) => ({ ...item(r, readable), whole: !!r.whole, copied: r.copied ?? 0, ...(path(r) ? { path: path(r) } : {}) });
    // The original is gone ("Original gelöscht"): its other forks cannot be found any more – only this one.
    if (!rootId) {
      const self = this.db.get(`${forkSql} WHERE k.chat_id = ?`, chatId);
      return { forks: self ? [fork(self, true)] : [] };
    }
    const root = this.db.get('SELECT c.id, c.title, c.user_id, c.created_at, u.display_name AS owner_name FROM ai_chats c JOIN users u ON u.id = c.user_id WHERE c.id = ?', rootId);
    if (!root) return { forks: [] };
    const rootReadable = this.canReadChat(user, rootId);
    const rows = tree
      ? // The whole line: forks recorded under this root, and (rows from before the migration) the direct forks.
        this.db.all(`${forkSql} WHERE (k.root_chat_id = ? OR (k.root_chat_id IS NULL AND k.source_chat_id = ?)) AND c.temporary = 0 ORDER BY k.created_at, c.rowid LIMIT ?`, rootId, rootId, FORK_LIST_MAX)
      : this.db.all(`${forkSql} WHERE k.source_chat_id = ? AND c.temporary = 0 ORDER BY k.created_at, c.rowid LIMIT ?`, rootId, FORK_LIST_MAX);
    // The forks above the chat asked for belong to its line even past the limit.
    if (tree && link?.fork_path) {
      const parts = link.fork_path.split('.');
      const above = parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('.'));
      for (const p of above) {
        if (rows.some((r) => r.fork_path === p)) continue;
        const r = this.db.get(`${forkSql} WHERE k.root_chat_id = ? AND k.fork_path = ? AND c.temporary = 0`, rootId, p);
        if (r) rows.push(r);
      }
    }
    // Which of them the caller may read: one query for the whole bar (2.25, Paket B), not one per fork.
    const readableIds = readableChatIds(this.db, user.id, rows.map((r) => r.id));
    const forks = rows.flatMap((r) => {
      const readable = r.user_id === user.id || readableIds.has(r.id);
      return readable || rootReadable ? [fork(r, readable)] : [];
    });
    // The chat asked for is always in its own bar (also past the limit).
    if (link && !forks.some((f) => f.current)) {
      const self = this.db.get(`${forkSql} WHERE k.chat_id = ?`, chatId);
      if (self) forks.push(fork(self, true));
    }
    if (!link && !forks.length) return { forks: [] };
    // The caller reached the original before (they forked it): its id stays, its title only while readable.
    return { original: { ...item(root, rootReadable), id: root.id }, forks };
  }

  /* ---------------- messages ---------------- */

  insertMessage(chatId: string, m: NewMessage): AiMessageDTO {
    const id = newId();
    // A new answer: a run that could not start one before is no longer the chat's state (D1).
    if (m.role === 'assistant') this.clearAlert(chatId);
    this.db.run(
      `INSERT INTO ai_messages (id, chat_id, parent_id, role, content, model_id, model_name, attachments_json, status, error, tokens_in, tokens_out, duration_ms, extra_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      chatId,
      m.parentId,
      m.role,
      m.content,
      m.modelId,
      m.modelName,
      JSON.stringify(m.attachments),
      m.status,
      m.error,
      m.tokensIn,
      m.tokensOut,
      m.durationMs,
      JSON.stringify(m.extra ?? {}),
      now(),
    );
    // A question or a new answer moves the chat up in the list (D1: `meta`).
    this.d.events?.chatChanged(chatId, { meta: true });
    return this.messageById(id)!;
  }

  patchExtra(messageId: string, patch: Partial<AiMessageExtra>) {
    const r = this.db.get<{ extra_json: string; chat_id: string }>('SELECT extra_json, chat_id FROM ai_messages WHERE id = ?', messageId);
    if (!r) return;
    const before = parseJson<AiMessageExtra>(r.extra_json, {});
    this.db.run('UPDATE ai_messages SET extra_json = ? WHERE id = ?', JSON.stringify({ ...before, ...patch }), messageId);
    // A card appears or goes (approval, `ask_user`): the hint in the chat list changes at once (2.25.1, D1).
    const card = (k: 'pendingApproval' | 'pendingAsk') => k in patch && JSON.stringify(before[k] ?? null) !== JSON.stringify(patch[k] ?? null);
    if (card('pendingApproval') || card('pendingAsk')) this.d.events?.chatChanged(r.chat_id, { meta: true, flush: true });
  }

  /** Correction of an answer by the user. */
  editMessage(userId: string, messageId: string, content: string): AiMessageDTO {
    const m = this.db.get('SELECT m.*, c.user_id FROM ai_messages m JOIN ai_chats c ON c.id = m.chat_id WHERE m.id = ?', messageId);
    if (!m || m.user_id !== userId) throw notFound('Nachricht nicht gefunden');
    if (m.role !== 'assistant') throw badRequest('Fragen werden über „Bearbeiten“ als neue Variante gesendet');
    if (m.status === 'streaming') throw badRequest('Die Antwort läuft noch');
    const extra = { ...parseJson<AiMessageExtra>(m.extra_json, {}), edited: true };
    // The ranges of the text no longer fit the edited text (it starts from what the answer showed, Q-44): the steps
    // (thoughts, searches, tools) stay as they were, the edited text follows them as the answer.
    const kept = (extra.steps ?? []).filter((s) => s.kind !== 'text');
    if (kept.length && content) extra.steps = [...kept, { kind: 'text', from: 0, to: content.length }];
    else delete extra.steps;
    this.db.transaction(() => {
      this.db.run("UPDATE ai_messages SET content = ?, extra_json = ?, status = CASE WHEN status = 'error' THEN 'done' ELSE status END, error = NULL WHERE id = ?", content, JSON.stringify(extra), messageId);
      // Editing a message is a change of the conversation: the chat moves up in the list (Q-54).
      this.db.run('UPDATE ai_chats SET updated_at = ? WHERE id = ?', now(), m.chat_id);
    });
    return this.messageById(messageId)!;
  }

  /**
   * Markdown of the visible conversation (current variant): each answer as it shows (without the text folded into
   * its steps), followed by its sources as "[n] Titel – URL" (2.18.2, Q-44: the [n] in the text have their links).
   */
  exportMarkdown(userId: string, id: string, labels: ExportLabels): string {
    // A reader exports what they see (2.25, Paket B: the cleaned view – note sources they may not read stay out).
    const c = this.chatFor({ id: userId }, id);
    const when = exportTimeFormat(labels.locale, labels.tz);
    // Tags (2.19, K10) as Obsidian reads them: the property "tags" as a list.
    const lines = c.tags?.length ? ['---', 'tags:', ...c.tags.map((tag) => `  - ${yamlTag(tag)}`), '---', ''] : [];
    lines.push(`# ${c.title || 'Chat'}`, '');
    for (const m of messagePath(c.messages, c.currentLeafId)) {
      const at = Date.parse(m.createdAt);
      const time = Number.isFinite(at) ? ` · ${when.format(at)}` : '';
      lines.push(`## ${m.role === 'user' ? labels.you : (m.modelName ?? labels.assistant)}${time}`, '');
      if (m.attachments.length) lines.push(m.attachments.map((a) => `📎 ${a.name}`).join(' · '), '');
      lines.push((m.role === 'assistant' ? visibleAnswerText(m) : m.content).trim(), '');
      // "- [1]" would be a task in Obsidian (any one character in brackets): the brackets are escaped.
      const sources = m.role === 'assistant' ? (m.extra.sources ?? []) : [];
      if (sources.length) lines.push(...sources.map((s) => `- \\[${s.n}\\] ${[markdownText(s.title.replace(/\s+/g, ' ').trim()), s.url].filter(Boolean).join(' – ')}`), '');
    }
    return lines.join('\n');
  }

  /** The last messages of the conversation as plain text (for tasks). */
  transcript(chatId: string, leafId: string | null, maxChars = 4000): string {
    const lines: string[] = [];
    let used = 0;
    for (const m of messagePath(this.messages(chatId), leafId).reverse()) {
      if (!m.content.trim()) continue;
      const line = `${m.role === 'user' ? 'Nutzer' : 'Assistent'}: ${m.content.replace(/\s+/g, ' ').trim().slice(0, 1500)}`;
      if (used + line.length > maxChars && lines.length) break;
      lines.unshift(line);
      used += line.length;
    }
    return lines.join('\n');
  }

  /* ---------------- live mode ---------------- */

  /**
   * A spoken question and its answer that turn out to be the first half of a longer one (beta.5, L-36: a breath
   * ended the turn): both go, the chat continues where it was before them. Returns that message (null: the start).
   */
  liveDiscard(userId: string, answerId: string): string | null {
    const answer = this.db.get('SELECT m.* FROM ai_messages m JOIN ai_chats c ON c.id = m.chat_id WHERE m.id = ? AND c.user_id = ?', answerId, userId);
    if (!answer || answer.role !== 'assistant') return null;
    const question = answer.parent_id ? this.db.get('SELECT * FROM ai_messages WHERE id = ? AND role = ?', answer.parent_id, 'user') : undefined;
    const back = (question?.parent_id as string | null | undefined) ?? null;
    // Only these two, and only when nothing hangs below the answer.
    if (this.db.get('SELECT 1 FROM ai_messages WHERE parent_id = ?', answerId)) return answerId;
    this.db.run('DELETE FROM ai_messages WHERE id = ?', answerId);
    if (question && !this.db.get('SELECT 1 FROM ai_messages WHERE parent_id = ?', question.id)) this.db.run('DELETE FROM ai_messages WHERE id = ?', question.id);
    this.db.run('UPDATE ai_chats SET current_leaf_id = ? WHERE id = ?', back, answer.chat_id);
    return back;
  }

  /**
   * An answer the user interrupted while it was spoken: keeps what was heard (so the model knows what the user
   * heard, as `conversation.item.truncate` in OpenAI's Realtime API) and the rest as `extra.live.unspoken`.
   */
  liveTruncate(userId: string, messageId: string, spoken: string): AiMessageDTO | null {
    const row = this.db.get('SELECT m.* FROM ai_messages m JOIN ai_chats c ON c.id = m.chat_id WHERE m.id = ? AND c.user_id = ?', messageId, userId);
    if (!row || row.role !== 'assistant') return null;
    // What was heard is spoken text (pieces of speakableText), the stored answer markdown: compared as spoken text
    // (2.18.1, R-22; before, any markup made the whole answer "unspoken").
    const full = speakableText(String(row.content ?? ''));
    const heard = spoken.trim();
    const unspoken = full.startsWith(heard) ? full.slice(heard.length).trim() : full;
    const extra = parseJson<AiMessageExtra>(row.extra_json, {});
    extra.live = { ...(extra.live ?? {}), interrupted: true, ...(unspoken ? { unspoken: unspoken.slice(0, 20_000) } : {}) };
    this.db.run('UPDATE ai_messages SET content = ?, extra_json = ? WHERE id = ?', heard ? `${heard} …` : '…', JSON.stringify(extra), messageId);
    return this.messageById(messageId)!;
  }

  /** Adds to the live info of a spoken answer (times of the turn). */
  liveAnswerMeta(userId: string, messageId: string, patch: AiLiveAnswer) {
    const row = this.db.get<{ extra_json: string }>('SELECT m.extra_json FROM ai_messages m JOIN ai_chats c ON c.id = m.chat_id WHERE m.id = ? AND c.user_id = ?', messageId, userId);
    if (!row) return;
    const extra = parseJson<AiMessageExtra>(row.extra_json, {});
    this.patchExtra(messageId, { live: { ...(extra.live ?? {}), ...patch } });
  }

  /* ---------------- memory ---------------- */

  memories(userId: string): AiMemoryDTO[] {
    return this.db
      .all(
        `SELECT m.*, p.category, p.topic, c.id AS own_id FROM ai_memories m LEFT JOIN ai_memory_places p ON p.memory_id = m.id
           LEFT JOIN ai_memory_categories c ON p.category = 'u:' || c.id AND c.user_id = m.user_id
           WHERE m.user_id = ? ORDER BY m.updated_at DESC, m.rowid DESC`,
        userId,
      )
      // An own category of the user's stays (2.24); anything else unknown reads as "sonstiges".
      .map((r) => ({ id: r.id, content: r.content, source: r.source, category: r.own_id ? r.category : memoryCategory(r.category).category, topic: r.topic ?? '', createdAt: r.created_at, updatedAt: r.updated_at }));
  }

  /** All categories of the user's memory (2.24): fixed ones and own ones in their order. */
  memoryCategories(userId: string): AiMemoryCategoryDTO[] {
    const own = this.db.all<{ id: string; name: string; description: string }>('SELECT id, name, description FROM ai_memory_categories WHERE user_id = ? ORDER BY sort, created_at, rowid', userId);
    return memoryCategoryList(own);
  }

  /** A category key as stored: fixed keys and the user's own; anything else (someone else's, deleted) is "sonstiges". */
  private memoryPlaceKey(userId: string, key: AiMemoryCategory | undefined): AiMemoryCategory {
    if (!key) return 'sonstiges';
    if (isFixedMemoryCategory(key)) return key;
    return this.memoryCategories(userId).some((c) => c.own && c.key === key) ? key : 'sonstiges';
  }

  private memoryCategoryNameTaken(userId: string, name: string, except?: string) {
    const lower = name.trim().toLocaleLowerCase();
    if (this.memoryCategories(userId).some((c) => c.id !== except && c.name.toLocaleLowerCase() === lower)) throw conflict(`Die Kategorie „${name.trim()}“ gibt es schon`);
  }

  addMemoryCategory(userId: string, input: { name: string; description?: string }): AiMemoryCategoryDTO {
    const n = (this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM ai_memory_categories WHERE user_id = ?', userId)?.n ?? 0) as number;
    if (n >= AI_MEMORY_OWN_CATEGORY_MAX) throw badRequest(`Höchstens ${AI_MEMORY_OWN_CATEGORY_MAX} eigene Kategorien`);
    this.memoryCategoryNameTaken(userId, input.name);
    const id = newId();
    const sort = (this.db.get<{ s: number | null }>('SELECT MAX(sort) AS s FROM ai_memory_categories WHERE user_id = ?', userId)?.s ?? -1) + 1;
    this.db.run('INSERT INTO ai_memory_categories (id, user_id, name, description, sort, created_at) VALUES (?, ?, ?, ?, ?, ?)', id, userId, input.name.trim(), (input.description ?? '').trim(), sort, now());
    return this.memoryCategories(userId).find((c) => c.id === id)!;
  }

  updateMemoryCategory(userId: string, id: string, patch: { name?: string; description?: string }): AiMemoryCategoryDTO {
    const cur = this.memoryCategories(userId).find((c) => c.own && c.id === id);
    if (!cur) throw notFound('Kategorie nicht gefunden');
    if (patch.name !== undefined) this.memoryCategoryNameTaken(userId, patch.name, id);
    this.db.run('UPDATE ai_memory_categories SET name = ?, description = ? WHERE id = ? AND user_id = ?', patch.name?.trim() || cur.name, patch.description !== undefined ? patch.description.trim() : cur.description, id, userId);
    return this.memoryCategories(userId).find((c) => c.id === id)!;
  }

  /** Deletes an own category; its entries move to "sonstiges" (nothing is lost). Returns how many moved. */
  deleteMemoryCategory(userId: string, id: string): { moved: number } {
    if (!this.memoryCategories(userId).some((c) => c.own && c.id === id)) throw notFound('Kategorie nicht gefunden');
    let moved = 0;
    this.db.transaction(() => {
      moved = Number(
        this.db.run("UPDATE ai_memory_places SET category = 'sonstiges' WHERE category = ? AND memory_id IN (SELECT id FROM ai_memories WHERE user_id = ?)", `u:${id}`, userId).changes ?? 0,
      );
      this.db.run('DELETE FROM ai_memory_categories WHERE id = ? AND user_id = ?', id, userId);
    });
    return { moved };
  }

  addMemory(userId: string, content: string, source: 'manual' | 'auto' = 'manual', place: { category?: AiMemoryCategory; topic?: string } = {}): AiMemoryDTO {
    const n = (this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM ai_memories WHERE user_id = ?', userId)?.n ?? 0) as number;
    if (n >= AI_MEMORY_MAX) throw badRequest(`Höchstens ${AI_MEMORY_MAX} Einträge im Gedächtnis`);
    const id = newId();
    const t = now();
    this.db.run('INSERT INTO ai_memories (id, user_id, content, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', id, userId, content.trim(), source, t, t);
    this.db.run('INSERT INTO ai_memory_places (memory_id, category, topic) VALUES (?, ?, ?)', id, this.memoryPlaceKey(userId, place.category), (place.topic ?? '').trim());
    return this.memories(userId).find((m) => m.id === id)!;
  }

  updateMemory(userId: string, id: string, patch: { content?: string; category?: AiMemoryCategory; topic?: string }): AiMemoryDTO {
    const r = this.db.get('SELECT m.*, p.category, p.topic FROM ai_memories m LEFT JOIN ai_memory_places p ON p.memory_id = m.id WHERE m.id = ? AND m.user_id = ?', id, userId);
    if (!r) throw notFound('Eintrag nicht gefunden');
    this.db.transaction(() => {
      this.db.run('UPDATE ai_memories SET content = ?, updated_at = ? WHERE id = ?', patch.content?.trim() || r.content, now(), id);
      this.db.run(
        'INSERT INTO ai_memory_places (memory_id, category, topic) VALUES (?, ?, ?) ON CONFLICT(memory_id) DO UPDATE SET category = excluded.category, topic = excluded.topic',
        id,
        patch.category ? this.memoryPlaceKey(userId, patch.category) : (r.category ?? 'sonstiges'),
        patch.topic !== undefined ? patch.topic.trim() : (r.topic ?? ''),
      );
    });
    return this.memories(userId).find((m) => m.id === id)!;
  }

  deleteMemory(userId: string, id: string) {
    this.db.run('DELETE FROM ai_memories WHERE id = ? AND user_id = ?', id, userId);
  }

  clearMemories(userId: string) {
    this.db.run('DELETE FROM ai_memories WHERE user_id = ?', userId);
  }
}

/**
 * Fork columns of a chat row `c` (2.25, C1): how many forks it has (indexed count) and, for a fork, its link and the
 * original's title and owner; since Paket B also how many shares it has (`share_count`, indexed). Used with `FORK_JOIN`; `summary` turns them into `forkOf` / `forkCount`.
 */
const FORK_COLS = `(SELECT COUNT(*) FROM ai_chat_forks fk WHERE fk.source_chat_id = c.id) AS fork_count, fo.source_chat_id AS fork_src,
  fo.source_message_id AS fork_msg, fo.fork_message_id AS fork_at, fo.whole AS fork_whole, fo.copied AS fork_copied, fo.created_at AS fork_created,
  so.title AS fork_src_title, so.user_id AS fork_src_user, (SELECT COUNT(*) FROM ai_chat_shares sh WHERE sh.chat_id = c.id) AS share_count`;
const FORK_JOIN = 'LEFT JOIN ai_chat_forks fo ON fo.chat_id = c.id LEFT JOIN ai_chats so ON so.id = fo.source_chat_id';

/** Most chats of others listed at once (2.25, Paket B: "Mit mir geteilt", chats of members in own folders). */
const AI_SHARED_LIST_MAX = AI_SHARED_CHATS_MAX;

/** Most forks listed in the fork bar (2.25, C1). */
const FORK_LIST_MAX = 200;

/**
 * Title of a new fork (2.35, P1b): the source's title without earlier fork endings ("(Fork)", "· Fork 1.2") and the
 * fork's path – "Reiseplan · Fork 1.2" instead of "Reiseplan (Fork) (Fork)". Only the source's own title (the caller
 * may read it, or they could not fork it), never one of a chat further up the line.
 */
export function forkTitle(title: string | null | undefined, path: string): string {
  const base = (title || 'Chat').replace(/(?:\s*\(Fork\))+\s*$/, '').replace(/\s*·\s*Fork\s+\d+(?:\.\d+)*\s*$/, '').trim() || 'Chat';
  const tail = ` · Fork ${path}`;
  return `${base.slice(0, 200 - tail.length)}${tail}`;
}

/** A page of the chat list (2.24, K1-07): AI_CHAT_LIST_PAGE by default, at most AI_CHAT_LIST_MAX. */
export const AI_CHAT_LIST_PAGE = 2000;
export const AI_CHAT_LIST_MAX = 20_000;
const chatListLimit = (limit?: number) => (limit && Number.isInteger(limit) && limit > 0 ? Math.min(limit, AI_CHAT_LIST_MAX) : AI_CHAT_LIST_PAGE);

/** A tag as a YAML list item: quoted where YAML would read something else (true, null, a leading "-"). */
const yamlTag = (tag: string) => (/^[\p{L}_][\p{L}\p{N}_\-/]*$/u.test(tag) && !/^(true|false|yes|no|on|off|null|y|n)$/i.test(tag) ? tag : JSON.stringify(tag));

/** Text as it reads in Markdown: the characters that would mark something up are escaped (titles of sources, Q-44). */
export const markdownText = (text: string) => text.replace(/[\\[\]!#*_`<>|]/g, '\\$&');

/** HTML snippet round the first match of `q` in a chat message: plain text (markdown marks removed), escaped, the match in <mark>. */
export function chatSnippet(text: string, q: string): string {
  const flat = text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/(\*\*|__|~~|`+)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  // Found as the search folds (Q-125): the mark covers the original characters ("Äpfel" for "apfel", "Straße" for "strasse").
  const hit = foldedRange(flat, q);
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  if (!hit) return esc(flat.slice(0, 140)) + (flat.length > 140 ? '…' : '');
  const [at, end] = hit;
  const from = Math.max(0, at - 50);
  const to = Math.min(flat.length, end + 90);
  return `${from > 0 ? '…' : ''}${esc(flat.slice(from, at))}<mark>${esc(flat.slice(at, end))}</mark>${esc(flat.slice(end, to))}${to < flat.length ? '…' : ''}`;
}

/** One character as the chat search compares it: lower case, without diacritics, ß as ss, final ς as σ. */
function foldChar(ch: string): string {
  const f = ch.toLowerCase().normalize('NFD').replace(/\p{M}+/gu, '');
  return f === 'ß' ? 'ss' : f === 'ς' ? 'σ' : f;
}

/**
 * Text as the chat search compares it (Q-125): case and diacritics do not matter, also beyond ASCII ("äpfel" finds
 * "Äpfel", "ÖL" finds "Öl", "strasse" finds "Straße"), like the vault search. Pure ASCII takes the fast way.
 */
export function searchFold(s: string): string {
  if (!/[^\x00-\x7f]/.test(s)) return s.toLowerCase();
  // "ΣΟΦΟΣ".toLowerCase() ends in ς (by context), a single "Σ" becomes σ: both as σ.
  return s.toLowerCase().normalize('NFD').replace(/\p{M}+/gu, '').replace(/ß/g, 'ss').replace(/ς/g, 'σ');
}

/** Where `q` stands in `text` as the search folds both: [from, to) in `text`, null when not there. */
export function foldedRange(text: string, q: string): [number, number] | null {
  const needle = searchFold(q.trim());
  if (!needle) return null;
  let folded = '';
  const starts: number[] = [];
  for (let i = 0; i < text.length; ) {
    const cp = text.codePointAt(i)!;
    const ch = String.fromCodePoint(cp);
    const f = foldChar(ch);
    for (let k = 0; k < f.length; k++) starts.push(i);
    folded += f;
    i += ch.length;
  }
  starts.push(text.length);
  const at = folded.indexOf(needle);
  if (at < 0) return null;
  const last = starts[at + needle.length - 1];
  const end = last + String.fromCodePoint(text.codePointAt(last)!).length;
  return [starts[at], Math.max(end, starts[at + needle.length])];
}

const validReason = (x: unknown): AiChatErrorReason | null => (typeof x === 'string' && (AI_CHAT_ERROR_REASONS as readonly string[]).includes(x) ? (x as AiChatErrorReason) : null);

/** What a reader of someone else's chat sees of a hint (S-200): the kind, never the tool or why it failed. */
export function readerAttention(a: AiChatAttention): AiChatAttention {
  return a.kind === 'approval' ? { kind: 'approval', messageId: a.messageId } : { kind: 'error', messageId: a.messageId, at: a.at };
}
