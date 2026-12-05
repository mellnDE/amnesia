import { z } from 'zod';
import { UI_LIMITS } from './ai-ui.js';

/*
 * 2.20 (extra 3): the gallery "Meine Apps". A view (```vault-ui) or mini app (```vault-app) pinned from an answer is
 * copied with its source and state; it stays when its chat goes (like a saved note), the origin then becomes null.
 */

/** Most apps one user keeps. */
export const AI_APPS_MAX = 200;
export const AI_APP_TITLE_MAX = 200;
/** 2.23: own categories of "Meine Apps" (at most one per app). */
export const AI_APP_CATEGORIES_MAX = 50;
export const AI_APP_CATEGORY_NAME_MAX = 40;

export type AiAppKind = 'ui' | 'app';

/** Where a pinned app came from (null fields: the chat or answer is gone). */
export interface AiAppOrigin {
  chatId: string | null;
  messageId: string | null;
  block: number | null;
}

export interface AiAppDTO {
  id: string;
  title: string;
  kind: AiAppKind;
  source: string;
  /** Kept state, same shape as in the chat (`{app: …}` for mini apps). */
  state: Record<string, unknown> | null;
  origin: AiAppOrigin | null;
  /** Title of the origin chat, if it still exists. */
  chatTitle: string | null;
  pinned: boolean;
  /** 2.23: own order (null: not sorted yet – new apps come before the sorted ones). */
  sort: number | null;
  /** 2.23: its own category, null: "Ohne Kategorie". */
  categoryId: string | null;
  /** 2.23: versions of "Bearbeiten lassen" (null: only the original). `asks[i - 1]` is the wish of version i. */
  versions: AiAppVersionsInfo | null;
  /** Its kind is switched off by the admin: shown as a hint, never run. */
  off?: boolean;
  createdAt: string;
  updatedAt: string;
}

/** What the gallery needs of the versions of an app (the sources stay on the server). */
export interface AiAppVersionsInfo {
  count: number;
  /** Index of the version shown (0: the original). */
  current: number;
  asks: string[];
}

/** 2.23: an own category of "Meine Apps". */
export interface AiAppCategoryDTO {
  id: string;
  name: string;
  sort: number;
}

const id = z.string().min(1).max(64);
const title = z.string().trim().min(1).max(AI_APP_TITLE_MAX);
const state = z.record(z.string(), z.unknown()).nullable();

/** The source fits the limit of its kind. */
export const aiAppSourceFits = (kind: AiAppKind, source: string) => source.length <= (kind === 'ui' ? UI_LIMITS.uiSource : UI_LIMITS.appSource);

export const aiAppCreateSchema = z.object({
  title,
  kind: z.enum(['ui', 'app']),
  source: z.string().min(1).max(UI_LIMITS.appSource),
  state: state.optional(),
  origin: z.object({ messageId: id, block: z.number().int().min(0).max(1000) }).optional(),
});
export type AiAppCreateInput = z.infer<typeof aiAppCreateSchema>;

export const aiAppPatchSchema = z.object({
  title: title.optional(),
  pinned: z.boolean().optional(),
  state: state.optional(),
  source: z.string().min(1).max(UI_LIMITS.appSource).optional(),
  /** 2.23: move into a category (null: none). */
  categoryId: id.nullable().optional(),
});
export type AiAppPatch = z.infer<typeof aiAppPatchSchema>;

const categoryName = z.string().trim().min(1).max(AI_APP_CATEGORY_NAME_MAX);
export const aiAppCategoryCreateSchema = z.object({ name: categoryName });
export const aiAppCategoryPatchSchema = z.object({ name: categoryName.optional() });
export const aiAppCategoryOrderSchema = z.object({ ids: z.array(id).max(AI_APP_CATEGORIES_MAX) });
/** 2.23: the own order of the apps (ids first in this order); `move` also puts one app into a category (drag onto a section or chip). */
export const aiAppOrderSchema = z.object({
  ids: z.array(id).max(AI_APPS_MAX),
  move: z.object({ id, categoryId: id.nullable() }).optional(),
});
export type AiAppOrderInput = z.infer<typeof aiAppOrderSchema>;
/** 2.23: "Bearbeiten lassen" in "Meine Apps" (same limits as for answers). */
export const aiAppEditSchema = z.object({ ask: z.string().trim().min(1).max(2000), modelId: z.string().max(64).optional() });
export const aiAppVersionSchema = z.object({ index: z.number().int().min(0).max(UI_LIMITS.versions) });

/**
 * The own order ("Eigene Reihenfolge", 2.23): pinned first, then by `sort` (unsorted, i.e. new ones, first), then the
 * newest. Without `sort` (older callers) it is "pinned first, then the newest".
 */
export function sortAiApps<T extends { pinned: boolean; updatedAt: string; sort?: number | null }>(apps: T[]): T[] {
  const rank = (s: number | null | undefined) => (s === null || s === undefined ? -Infinity : s);
  return [...apps].sort((a, b) => Number(b.pinned) - Number(a.pinned) || rank(a.sort) - rank(b.sort) || b.updatedAt.localeCompare(a.updatedAt));
}
