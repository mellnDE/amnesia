import { create } from 'zustand';
import { AI_NOTE_REFS_MAX, isTextFile, noteTitle, type AiFolderDTO, type AiNoteContext, type AiNotePick, type AiNoteRef, type UserSettings } from '@vault/shared';

/**
 * Notes as context of a question (2.19, K1) and the switch "Vault-Wissen" (K2) on the client: the chips over the
 * input (picked in the `@`/`[[` menu, dragged from the file tree, or the "+" menu), what goes to the server, and
 * whether the vault search is on for the next question. The server reads every note again with the user's rights and
 * leaves out protected ones; the client only shows them as "ausgelassen" and never sends them.
 */

/** A chip over the input. */
export type DraftNote = AiNotePick;

/** Adds notes to the chips (each once, at most AI_NOTE_REFS_MAX, the newest at the end). */
export function addNotes(list: DraftNote[], add: DraftNote[]): DraftNote[] {
  const key = (n: DraftNote) => `${n.vaultId}|${n.kind}|${n.path}`;
  const seen = new Set(list.map(key));
  const out = [...list];
  for (const n of add) {
    if (seen.has(key(n)) || out.length >= AI_NOTE_REFS_MAX) continue;
    seen.add(key(n));
    out.push(n);
  }
  return out;
}

/** What goes with the question: the notes that are not protected (those never leave the browser as context). */
export const noteRefs = (list: DraftNote[]): AiNoteRef[] => list.filter((n) => !n.locked).map((n) => ({ vaultId: n.vaultId, path: n.path, ...(n.kind === 'folder' ? { folder: true } : {}) }));

/** The chips of an edited question again (the notes it carried; protected or gone ones stay out). */
export const refsOf = (contexts: AiNoteContext[] | undefined): AiNoteRef[] =>
  (contexts ?? []).filter((c) => c.leftOut !== 'protected' && c.leftOut !== 'missing').map((c) => ({ vaultId: c.vaultId, path: c.path, ...(c.kind === 'folder' ? { folder: true } : {}) }));

/**
 * What Enter/Tab in the note menu takes: an entry of the results for exactly the query typed now; 'wait' while the
 * results of an older query are still shown (Enter must not take a note of the search before); null without results.
 */
export function menuChoice(picks: { q: string; items: AiNotePick[] } | null, query: string, sel: number): AiNotePick | 'wait' | null {
  if (!picks || picks.q !== query) return 'wait';
  if (!picks.items.length) return null;
  return picks.items[Math.max(0, Math.min(sel, picks.items.length - 1))];
}

/** What `caretLater` needs of the input (a textarea in the app, a stand-in in tests). */
export type CaretField = { value: string; focus(): void; setSelectionRange(start: number, end: number): void };

/**
 * Puts the caret into the input in the next frame after the composer changed its text – only while the field still
 * holds exactly that text (2.19.1, B-1). Typing right after picking a note (Enter, then " [[Geh") came before the frame,
 * and moving the caret back to the old spot scrambled it ("Was steht in eh [[G"). Not rendered yet (still the text
 * from before the change): tried again in the next frame, a few times at most.
 */
export function caretLater(
  field: () => CaretField | null,
  expected: string,
  pos: number | 'end',
  opts: { before?: string; frame?: (run: () => void) => unknown; tries?: number; done?: (pos: number) => void } = {},
): void {
  const frame = opts.frame ?? ((run: () => void) => requestAnimationFrame(run));
  let left = opts.tries ?? 3;
  const run = () => {
    const el = field();
    if (!el) return;
    if (el.value !== expected) {
      if (opts.before !== undefined && opts.before !== expected && el.value === opts.before && --left > 0) frame(run);
      return;
    }
    const at = pos === 'end' ? el.value.length : Math.min(pos, el.value.length);
    el.focus();
    el.setSelectionRange(at, at);
    opts.done?.(at);
  };
  frame(run);
}

/** Data types of a drag from the file tree (FileTree.tsx). */
export const TREE_DRAG = 'application/x-vault-path';
export const isTreeDrag = (types: readonly string[] | DOMStringList | null | undefined) => !!types && Array.from(types as ArrayLike<string>).includes(TREE_DRAG);

/**
 * The entries dragged from the file tree as chips: one path or the selection (`x-vault-paths`); folders and text
 * files only (pictures and other files are not notes). `lock` tells read-protected paths (the workspace's `lockOf`).
 */
export function notesFromDrag(
  data: { getData(type: string): string },
  vault: { id: string; name: string },
  kindOf: (path: string) => 'file' | 'folder' | undefined,
  lock: (path: string) => boolean,
): DraftNote[] {
  if (data.getData('application/x-vault-id') && data.getData('application/x-vault-id') !== vault.id) return [];
  let paths: string[] = [];
  try {
    const many = JSON.parse(data.getData('application/x-vault-paths') || '[]');
    if (Array.isArray(many)) paths = many.filter((p): p is string => typeof p === 'string');
  } catch {
    paths = [];
  }
  if (!paths.length && data.getData(TREE_DRAG)) paths = [data.getData(TREE_DRAG)];
  const out: DraftNote[] = [];
  for (const path of paths) {
    const kind = kindOf(path);
    if (kind === 'folder') out.push({ kind: 'folder', vaultId: vault.id, vaultName: vault.name, path, title: path.split('/').pop() ?? path, locked: lock(path) });
    else if (kind === 'file' && isTextFile(path)) out.push({ kind: 'note', vaultId: vault.id, vaultName: vault.name, path, title: noteTitle(path), locked: lock(path) });
  }
  return out;
}

/* ---------------- "Vault-Wissen" (K2) ---------------- */

export type KnowledgePlace = 'panel' | 'ai';

/**
 * A choice made in a folder whose presets set the switch: it holds for that folder in this session (the personal
 * setting stays as it is). Elsewhere the switch is the personal setting of its place, remembered when changed.
 */
export const useVaultKnowledge = create<{ folder: { id: string; on: boolean } | null }>(() => ({ folder: null }));

/** Whether the vault search runs before the next answer. */
export function vaultKnowledgeOn(place: KnowledgePlace, folderId: string | null, folders: AiFolderDTO[], settings: UserSettings, override = useVaultKnowledge.getState().folder): boolean {
  const preset = folderId ? folders.find((f) => f.id === folderId)?.settings.vaultKnowledge : undefined;
  if (folderId && typeof preset === 'boolean') return override?.id === folderId ? override.on : preset;
  return place === 'panel' ? settings.ai.vaultKnowledgePanel : settings.ai.vaultKnowledge;
}

/** The switch exists: the vault tools are on (admin), and an image model does not search. */
export const knowledgeAvailable = (config: { tools: { vault?: boolean } } | null | undefined, model: { kind?: string } | null | undefined): boolean => !!config?.tools.vault && model?.kind !== 'image';

/** What a question says about it: the state, also when off (the server falls back to the folder's preset only without); the panel searches its vault. */
export const knowledgeAsk = (shown: boolean, on: boolean, vaultId?: string): { vaultKnowledge?: boolean; vaultScope?: string } => (shown ? { vaultKnowledge: on, ...(vaultId && on ? { vaultScope: vaultId } : {}) } : {});

/** What the switch changes: the folder's choice for this session, or the personal setting of the place. */
export function knowledgeToggle(place: KnowledgePlace, folderId: string | null, folders: AiFolderDTO[], settings: UserSettings): { folder: { id: string; on: boolean } } | { setting: { vaultKnowledge: boolean } | { vaultKnowledgePanel: boolean } } {
  const on = vaultKnowledgeOn(place, folderId, folders, settings);
  const preset = folderId ? folders.find((f) => f.id === folderId)?.settings.vaultKnowledge : undefined;
  if (folderId && typeof preset === 'boolean') return { folder: { id: folderId, on: !on } };
  return { setting: place === 'panel' ? { vaultKnowledgePanel: !on } : { vaultKnowledge: !on } };
}
