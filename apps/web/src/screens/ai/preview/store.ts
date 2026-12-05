import { create } from 'zustand';
import { api } from '../../../lib/connection';
import { openLightbox } from '../images/ui';
import { formatOf } from './kinds';

/**
 * The file preview (2.23): one file at a time, opened from anywhere (answer files, attachments, file links, the files
 * dialog, the input). A slot shows it: the AI mode as a panel right of the chat, the vault's AI panel as a layer.
 * Pictures of the chat keep the lightbox. Pattern of images/ui.ts.
 */

/** A chat file (upload or made by a tool) or a file of a chat's workspace. */
export type PreviewTarget =
  | { source: 'file'; id: string; name: string; size: number; mime?: string; kind?: string }
  | { source: 'workspace'; chatId: string; path: string; name: string; size: number; mime?: string; kind?: string };

interface PreviewUi {
  target: PreviewTarget | null;
  /** "Vollbild": the panel as a large layer. */
  full: boolean;
  /** Mounted slots, the last one shows the preview (ids). */
  slots: string[];
  /** Where the focus was when the preview opened (it goes back there). */
  returnFocus: HTMLElement | null;
}

export const usePreview = create<PreviewUi>(() => ({ target: null, full: false, slots: [], returnFocus: null }));

/** Same file (an open chip shows as active). */
export function previewKey(t: PreviewTarget | null | undefined): string {
  if (!t) return '';
  return t.source === 'file' ? `f:${t.id}` : `w:${t.chatId}:${t.path}`;
}

export function openPreview(target: PreviewTarget) {
  // Pictures of the chat: the large view with its actions (edit, save into a vault).
  if (target.source === 'file' && (target.kind === 'image' || formatOf(target) === 'image')) {
    openLightbox([{ id: target.id, name: target.name }]);
    return;
  }
  const s = usePreview.getState();
  const active = document.activeElement instanceof HTMLElement && !document.activeElement.closest('.ai-preview') ? document.activeElement : s.returnFocus;
  usePreview.setState({ target, full: s.target ? s.full : false, returnFocus: active });
}

export function closePreview() {
  const { returnFocus } = usePreview.getState();
  usePreview.setState({ target: null, full: false, returnFocus: null });
  if (returnFocus?.isConnected) requestAnimationFrame(() => returnFocus.focus({ preventScroll: true }));
}

export const toggleFull = () => usePreview.setState((s) => ({ full: !s.full }));

/** A slot announces itself while mounted; returns the cleanup. */
export function registerSlot(id: string) {
  usePreview.setState((s) => ({ slots: [...s.slots.filter((x) => x !== id), id] }));
  // The last slot gone (another page): the preview closes, it must not come back with the next slot.
  return () =>
    usePreview.setState((s) => {
      const slots = s.slots.filter((x) => x !== id);
      return slots.length ? { slots } : { slots, target: null, full: false, returnFocus: null };
    });
}

/** Path of the file's bytes (download, PDF, pictures of the workspace). */
export const previewBytesPath = (t: PreviewTarget) => (t.source === 'file' ? api.aiFilePath(t.id) : api.aiWorkspaceFilePath(t.chatId, t.path));

/** The server's preview of the file. */
export const fetchPreview = (t: PreviewTarget) => (t.source === 'file' ? api.aiFilePreview(t.id) : api.aiWorkspacePreview(t.chatId, t.path));
