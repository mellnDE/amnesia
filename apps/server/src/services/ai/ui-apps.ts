// The gallery "Meine Apps" (2.20, extra 3): views and mini apps pinned from answers, kept per user with their own
// state. A copy, not a link: the app stays when its chat goes (origin becomes NULL via the foreign keys).
import {
  AI_APP_CATEGORIES_MAX,
  AI_APPS_MAX,
  UI_LIMITS,
  aiAppSourceFits,
  type AiAppCategoryDTO,
  type AiAppCreateInput,
  type AiAppDTO,
  type AiAppKind,
  type AiAppOrderInput,
  type AiAppPatch,
  type AiUiVersions,
} from '@vault/shared';
import { now, type Database, type Row } from '../../db.js';
import { badRequest, conflict, notFound } from '../../errors.js';
import { newId } from '../users.js';
import { parseJson } from './ai-util.js';

const SELECT =
  'SELECT a.*, x.sort, x.category_id, x.versions_json, c.title AS chat_title FROM ai_apps a LEFT JOIN ai_apps_extras x ON x.app_id = a.id LEFT JOIN ai_chats c ON c.id = a.chat_id';

/** Sets columns of the app's row in `ai_apps_extras` (2.23: order, category, versions), made when missing. */
function setExtras(db: Database, appId: string, cols: { sort?: number | null; category_id?: string | null; versions_json?: string | null }) {
  const names = Object.keys(cols) as (keyof typeof cols)[];
  if (!names.length) return;
  db.run(
    `INSERT INTO ai_apps_extras (app_id, ${names.join(', ')}) VALUES (?, ${names.map(() => '?').join(', ')}) ON CONFLICT(app_id) DO UPDATE SET ${names.map((n) => `${n} = excluded.${n}`).join(', ')}`,
    appId,
    ...names.map((n) => cols[n]),
  );
}

/** The versions of an app (null: only the original). */
function versionsOf(r: Row): AiUiVersions | null {
  const v = r.versions_json ? parseJson<AiUiVersions | null>(r.versions_json, null) : null;
  return v && Array.isArray(v.sources) && v.sources.length >= 2 ? v : null;
}

function toDto(r: Row): AiAppDTO {
  const v = versionsOf(r);
  return {
    id: r.id,
    title: r.title,
    kind: r.kind === 'app' ? 'app' : 'ui',
    source: r.source,
    state: r.state_json ? parseJson<Record<string, unknown> | null>(r.state_json, null) : null,
    origin: r.chat_id ? { chatId: r.chat_id, messageId: r.message_id ?? null, block: r.block ?? null } : null,
    chatTitle: r.chat_title ?? null,
    pinned: !!r.pinned,
    sort: typeof r.sort === 'number' ? r.sort : null,
    categoryId: r.category_id ?? null,
    versions: v ? { count: v.sources.length, current: Math.min(v.current, v.sources.length - 1), asks: v.asks } : null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function checkSource(kind: AiAppKind, source: string) {
  if (!aiAppSourceFits(kind, source)) throw badRequest(`Die ${kind === 'ui' ? 'Ansicht' : 'Mini-App'} ist zu groß`);
}

function stateJson(state: Record<string, unknown> | null | undefined): string | null {
  if (!state) return null;
  const json = JSON.stringify(state);
  if (json.length > UI_LIMITS.state) throw badRequest('Der gespeicherte Stand ist zu groß');
  return json;
}

function own(db: Database, userId: string, id: string): Row {
  const r = db.get(`${SELECT} WHERE a.id = ?`, id);
  if (!r || r.user_id !== userId) throw notFound('App nicht gefunden');
  return r;
}

/** The own order (2.23): pinned first, then `sort` (unsorted – new – first), then the newest; like `sortAiApps`. */
export function listApps(db: Database, userId: string): AiAppDTO[] {
  return db.all(`${SELECT} WHERE a.user_id = ? ORDER BY a.pinned DESC, x.sort IS NOT NULL, x.sort, a.updated_at DESC`, userId).map(toDto);
}

/** A category of the user (else 404, like a missing one). */
function ownCategory(db: Database, userId: string, id: string): Row {
  const r = db.get('SELECT * FROM ai_app_categories WHERE id = ? AND user_id = ?', id, userId);
  if (!r) throw notFound('Kategorie nicht gefunden');
  return r;
}

export function getApp(db: Database, userId: string, id: string): AiAppDTO {
  return toDto(own(db, userId, id));
}

export function createApp(db: Database, userId: string, input: AiAppCreateInput): AiAppDTO {
  checkSource(input.kind, input.source);
  const state = stateJson(input.state);
  let chatId: string | null = null;
  let messageId: string | null = null;
  if (input.origin) {
    // Only answers of the user's own chats (else 404, like every other message route).
    const m = db.get<{ role: string; chat_id: string; user_id: string }>('SELECT m.role, m.chat_id, c.user_id FROM ai_messages m JOIN ai_chats c ON c.id = m.chat_id WHERE m.id = ?', input.origin.messageId);
    if (!m || m.user_id !== userId) throw notFound('Nachricht nicht gefunden');
    if (m.role !== 'assistant') throw badRequest('Nur Antworten haben Ansichten');
    chatId = m.chat_id;
    messageId = input.origin.messageId;
    // One answer's block is pinned once (a second click, another tab): the existing app comes back.
    const pinned = db.get<{ id: string }>('SELECT id FROM ai_apps WHERE user_id = ? AND message_id = ? AND block = ?', userId, messageId, input.origin.block);
    if (pinned) return getApp(db, userId, pinned.id);
  }
  const id = newId();
  const t = now();
  db.transaction(() => {
    const n = db.get<{ n: number }>('SELECT COUNT(*) AS n FROM ai_apps WHERE user_id = ?', userId)!.n;
    if (n >= AI_APPS_MAX) throw conflict(`Höchstens ${AI_APPS_MAX} Apps – lösche zuerst ältere`);
    db.run(
      'INSERT INTO ai_apps (id, user_id, title, kind, source, state_json, chat_id, message_id, block, pinned, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)',
      id,
      userId,
      input.title,
      input.kind,
      input.source,
      state,
      chatId,
      messageId,
      input.origin ? input.origin.block : null,
      t,
      t,
    );
  });
  return getApp(db, userId, id);
}

export function updateApp(db: Database, userId: string, id: string, patch: AiAppPatch): AiAppDTO {
  const r = own(db, userId, id);
  const sets: string[] = [];
  const args: unknown[] = [];
  const set = (col: string, v: unknown) => {
    sets.push(`${col} = ?`);
    args.push(v);
  };
  if (patch.title !== undefined) set('title', patch.title);
  if (patch.pinned !== undefined) set('pinned', patch.pinned ? 1 : 0);
  if (patch.state !== undefined) set('state_json', stateJson(patch.state));
  const extras: Parameters<typeof setExtras>[2] = {};
  if (patch.source !== undefined) {
    checkSource(r.kind === 'app' ? 'app' : 'ui', patch.source);
    set('source', patch.source);
    // A source of its own replaces the versions (it is a new original).
    if (r.versions_json) extras.versions_json = null;
  }
  if (patch.categoryId !== undefined) extras.category_id = patch.categoryId === null ? null : ownCategory(db, userId, patch.categoryId).id;
  if (Object.keys(extras).length) setExtras(db, id, extras);
  if (!sets.length) return Object.keys(extras).length ? getApp(db, userId, id) : toDto(r);
  // Saving state alone keeps the order of the gallery (it saves on every slider move).
  // Pinning is no change of the app: it would move it up in "Zuletzt geändert" (2.23).
  if (patch.title !== undefined || patch.source !== undefined) set('updated_at', now());
  db.run(`UPDATE ai_apps SET ${sets.join(', ')} WHERE id = ?`, ...args, id);
  return getApp(db, userId, id);
}

export function deleteApp(db: Database, userId: string, id: string) {
  own(db, userId, id);
  db.run('DELETE FROM ai_apps WHERE id = ?', id);
}

/* ---------------- 2.23: own order, categories, duplicate, versions ---------------- */

/**
 * Sorts the user's apps as given (others' ids are ignored, apps not named follow in their old order); `move` also puts
 * one app into a category (or none).
 */
export function reorderApps(db: Database, userId: string, input: AiAppOrderInput): AiAppDTO[] {
  const all = listApps(db, userId);
  const known = new Set(all.map((a) => a.id));
  const first = [...new Set(input.ids)].filter((id) => known.has(id));
  const order = [...first, ...all.map((a) => a.id).filter((id) => !first.includes(id))];
  let category: string | null | undefined;
  if (input.move) {
    if (!known.has(input.move.id)) throw notFound('App nicht gefunden');
    category = input.move.categoryId === null ? null : ownCategory(db, userId, input.move.categoryId).id;
  }
  // Only the user's own ids are in `order` (from `listApps`).
  db.transaction(() => {
    order.forEach((id, i) => setExtras(db, id, { sort: i }));
    if (input.move && category !== undefined) setExtras(db, input.move.id, { category_id: category });
  });
  return listApps(db, userId);
}

/** A copy of an app with its state and versions; keeps its chat (for "Zum Chat") but not its answer block. */
export function duplicateApp(db: Database, userId: string, id: string, title: string): AiAppDTO {
  const r = own(db, userId, id);
  const copy = newId();
  const t = now();
  db.transaction(() => {
    const n = db.get<{ n: number }>('SELECT COUNT(*) AS n FROM ai_apps WHERE user_id = ?', userId)!.n;
    if (n >= AI_APPS_MAX) throw conflict(`Höchstens ${AI_APPS_MAX} Apps – lösche zuerst ältere`);
    db.run(
      'INSERT INTO ai_apps (id, user_id, title, kind, source, state_json, chat_id, message_id, block, pinned, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, 0, ?, ?)',
      copy,
      userId,
      title,
      r.kind,
      r.source,
      r.state_json,
      r.chat_id,
      t,
      t,
    );
    if (typeof r.sort === 'number') {
      // Right after the original in the own order: the later ones move on by one.
      db.run('UPDATE ai_apps_extras SET sort = sort + 1 WHERE sort > ? AND app_id IN (SELECT id FROM ai_apps WHERE user_id = ?)', r.sort, userId);
    }
    setExtras(db, copy, { sort: typeof r.sort === 'number' ? r.sort + 1 : null, category_id: r.category_id ?? null, versions_json: r.versions_json ?? null });
  });
  return getApp(db, userId, copy);
}

/** What "Bearbeiten lassen" changes: the kind and the source shown, and the model of its answer (if any). */
export function appForEdit(db: Database, userId: string, id: string): { kind: AiAppKind; source: string; messageId: string | null } {
  const r = own(db, userId, id);
  return { kind: r.kind === 'app' ? 'app' : 'ui', source: r.source, messageId: r.message_id ?? null };
}

/**
 * Keeps a new version made by "Bearbeiten lassen" and shows it: the source before the first change stays version 1
 * (the original); the state stays (views keep the values whose variables still exist, like in the chat).
 */
export function addAppVersion(db: Database, userId: string, id: string, source: string, ask: string, add: (prev: AiUiVersions | undefined, original: string, source: string, ask: string) => AiUiVersions): AiAppDTO {
  const r = own(db, userId, id);
  checkSource(r.kind === 'app' ? 'app' : 'ui', source);
  const prev = versionsOf(r) ?? undefined;
  const original = prev?.sources[0] ?? r.source;
  // A change of an older version shown: it builds on that one but goes to the end like every new version.
  const v = add(prev, original, source, ask);
  db.transaction(() => {
    db.run('UPDATE ai_apps SET source = ?, updated_at = ? WHERE id = ?', source, now(), id);
    setExtras(db, id, { versions_json: JSON.stringify(v) });
  });
  return getApp(db, userId, id);
}

/** Shows another version (0: the original). */
export function setAppVersion(db: Database, userId: string, id: string, index: number): AiAppDTO {
  const r = own(db, userId, id);
  const v = versionsOf(r);
  if (!v || index >= v.sources.length) throw notFound('Diese Version gibt es nicht');
  db.transaction(() => {
    db.run('UPDATE ai_apps SET source = ?, updated_at = ? WHERE id = ?', v.sources[index], now(), id);
    setExtras(db, id, { versions_json: JSON.stringify({ ...v, current: index }) });
  });
  return getApp(db, userId, id);
}

const categoryDto = (r: Row): AiAppCategoryDTO => ({ id: r.id, name: r.name, sort: r.sort });

export function listCategories(db: Database, userId: string): AiAppCategoryDTO[] {
  return db.all('SELECT * FROM ai_app_categories WHERE user_id = ? ORDER BY sort, created_at', userId).map(categoryDto);
}

export function createCategory(db: Database, userId: string, name: string): AiAppCategoryDTO {
  const id = newId();
  db.transaction(() => {
    const n = db.get<{ n: number; last: number | null }>('SELECT COUNT(*) AS n, MAX(sort) AS last FROM ai_app_categories WHERE user_id = ?', userId)!;
    if (n.n >= AI_APP_CATEGORIES_MAX) throw conflict(`Höchstens ${AI_APP_CATEGORIES_MAX} Kategorien`);
    db.run('INSERT INTO ai_app_categories (id, user_id, name, sort, created_at) VALUES (?, ?, ?, ?, ?)', id, userId, name, (n.last ?? -1) + 1, now());
  });
  return categoryDto(ownCategory(db, userId, id));
}

export function updateCategory(db: Database, userId: string, id: string, patch: { name?: string }): AiAppCategoryDTO {
  ownCategory(db, userId, id);
  if (patch.name !== undefined) db.run('UPDATE ai_app_categories SET name = ? WHERE id = ?', patch.name, id);
  return categoryDto(ownCategory(db, userId, id));
}

/** Sorts the user's categories as given (others' ids ignored, the rest follows in its old order). */
export function reorderCategories(db: Database, userId: string, ids: string[]): AiAppCategoryDTO[] {
  const all = listCategories(db, userId);
  const known = new Set(all.map((c) => c.id));
  const first = [...new Set(ids)].filter((id) => known.has(id));
  const order = [...first, ...all.map((c) => c.id).filter((id) => !first.includes(id))];
  db.transaction(() => order.forEach((id, i) => db.run('UPDATE ai_app_categories SET sort = ? WHERE id = ? AND user_id = ?', i, id, userId)));
  return listCategories(db, userId);
}

/** Deletes a category; its apps stay, without category (also set here, not only by the foreign key). */
export function deleteCategory(db: Database, userId: string, id: string) {
  ownCategory(db, userId, id);
  db.transaction(() => {
    db.run('UPDATE ai_apps_extras SET category_id = NULL WHERE category_id = ?', id);
    db.run('DELETE FROM ai_app_categories WHERE id = ?', id);
  });
}
