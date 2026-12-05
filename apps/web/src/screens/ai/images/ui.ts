import { create } from 'zustand';
import { t, type AiModelInfo } from '@vault/shared';

/**
 * Overlays of the image generation (2.17.0): the large view, the mask editor, saving into a vault and "Bild
 * erzeugen…" of the editor. One host (ImageHost) shows them above everything, opened from anywhere.
 */

export interface LightboxItem {
  id: string;
  name: string;
  /** Known to have no prompt (an upload, a file of code; 2.23): the large view does not ask for one. */
  plain?: boolean;
}

/** A picture to edit: one of the AI (chat, gallery) or a file of a vault. */
export type EditSource = { kind: 'ai'; id: string; name: string; chatId?: string | null } | { kind: 'vault'; vaultId: string; path: string };

interface ImageUi {
  lightbox: { items: LightboxItem[]; index: number } | null;
  editor: { source: EditSource } | null;
  save: { fileId: string; name: string; vaultId?: string; notePath?: string; embed?: boolean } | null;
  /** `fromNote`: the prompt is text of the note (sent along, refused for a read-protected note, S-67). */
  generate: { prompt: string; vaultId?: string; notePath?: string; fromNote?: boolean; insert?: (embed: string) => void } | null;
}

export const useImageUi = create<ImageUi>(() => ({ lightbox: null, editor: null, save: null, generate: null }));

export const openLightbox = (items: LightboxItem[], index = 0) => useImageUi.setState({ lightbox: { items, index } });
export const openImageEditor = (source: EditSource) => useImageUi.setState({ editor: { source }, lightbox: null });
export const openSaveImage = (save: NonNullable<ImageUi['save']>) => useImageUi.setState({ save });
export const openGenerateImage = (generate: NonNullable<ImageUi['generate']>) => useImageUi.setState({ generate });

/** Shown name of an aspect ratio or size. */
export function sizeLabel(s: string): string {
  return s === 'auto' ? t('Auto') : s.replace('x', '×');
}

/** A dialog lies above the overlay (saving, a question): its keys belong to it. */
export const dialogAbove = () => !!document.querySelector('.modal-backdrop');

/** Typing in a field with text: undo and arrow keys belong to the field. */
export function typingWithText(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  return (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) && target.value !== '';
}

/** Small frame showing an aspect ratio (buttons of the image settings). */
export function ratioBox(aspect: string): { width: number; height: number } {
  const m = /^(\d+)[:x](\d+)$/.exec(aspect);
  if (!m) return { width: 11, height: 11 };
  const r = Number(m[1]) / Number(m[2]);
  return r >= 1 ? { width: 15, height: Math.max(5, Math.round(15 / r)) } : { width: Math.max(5, Math.round(15 * r)), height: 15 };
}

/** Image models of a list (models of the user, from /ai/config). */
export const imageModels = (models: AiModelInfo[] | undefined) => (models ?? []).filter((m) => m.kind === 'image');
