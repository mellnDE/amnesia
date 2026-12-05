import { create } from 'zustand';
import { AI_MEMORY_CATEGORY_LABELS, isFixedMemoryCategory, memoryCategoryList, t, type AiMemoryCategory, type AiMemoryCategoryDTO } from '@vault/shared';
import { api } from '../../lib/connection';

/**
 * Label of a memory category (2.24): fixed ones translated, own ones by their name. A key that is not in the list (a
 * deleted category, the list not loaded yet) reads as "Sonstiges", like on the server.
 */
export function memoryCategoryLabel(key: AiMemoryCategory | undefined, list: AiMemoryCategoryDTO[]): string {
  if (!key || isFixedMemoryCategory(key)) return t(AI_MEMORY_CATEGORY_LABELS[key || 'sonstiges']);
  return list.find((c) => c.key === key)?.name ?? t(AI_MEMORY_CATEGORY_LABELS.sonstiges);
}

/** "Arbeit & Projekte › Vault Server", "Aquaristik › Becken" (2.21, 2.24). */
export function memoryPlaceLabel(m: { category?: AiMemoryCategory; topic?: string }, list: AiMemoryCategoryDTO[]): string {
  const label = memoryCategoryLabel(m.category, list);
  return m.topic ? `${label} › ${m.topic}` : label;
}

/** The user's categories as last loaded (until then the fixed ones). */
export const useMemoryCategories = create<{ list: AiMemoryCategoryDTO[]; loaded: boolean }>(() => ({ list: memoryCategoryList(), loaded: false }));

let loading: Promise<AiMemoryCategoryDTO[]> | null = null;
/** Loads the list (once, unless `force`); a failure keeps what is there. */
export function loadMemoryCategories(force = false): Promise<AiMemoryCategoryDTO[]> {
  if (!force && useMemoryCategories.getState().loaded) return Promise.resolve(useMemoryCategories.getState().list);
  if (!force && loading) return loading;
  loading = api
    .aiMemoryCategories()
    .then((list) => {
      useMemoryCategories.setState({ list, loaded: true });
      return list;
    })
    .catch(() => useMemoryCategories.getState().list)
    .finally(() => (loading = null));
  return loading;
}

/** Sets the list after a change on the settings page. */
export const setMemoryCategories = (list: AiMemoryCategoryDTO[]) => useMemoryCategories.setState({ list, loaded: true });
