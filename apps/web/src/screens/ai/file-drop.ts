import { useState, type DragEvent } from 'react';
import { fileDropGuard } from '../../workspace/drop-guard';

/**
 * Files dropped anywhere on the chat (2.18.2, Q-45): the whole chat area and the vault's AI panel take them as
 * attachments, like the Claude app. Before, only the input did; a file dropped on the conversation or the greeting
 * was opened by the browser and the draft was gone.
 */

/** A drag that carries files from the system (not text, a chat of the sidebar or a note of the file tree). */
export const isFileDrag = (types: readonly string[] | DOMStringList | null | undefined) => !!types && Array.from(types as ArrayLike<string>).includes('Files');

/**
 * Depth of the drag over the zone: dragenter/dragleave fire for every child, the hint shows while it is above 0
 * (more robust than `relatedTarget`, which Safari leaves empty).
 */
export function nextDragDepth(depth: number, kind: 'enter' | 'leave' | 'drop' | 'end'): number {
  if (kind === 'enter') return depth + 1;
  if (kind === 'leave') return Math.max(0, depth - 1);
  return 0;
}

/**
 * Props for the drop zone and whether files are being dragged over it. `onFiles` gets the dropped files; without it
 * (attachments switched off) a drop is still caught, so that the browser does not open the file. A drop the input
 * handled itself (default prevented) is left alone.
 */
export function useFileDrop(onFiles: ((files: File[]) => void) | null) {
  const [depth, setDepth] = useState(0);
  const props = {
    onDragEnter: (e: DragEvent) => {
      if (!isFileDrag(e.dataTransfer?.types)) return;
      e.preventDefault();
      setDepth((d) => nextDragDepth(d, 'enter'));
    },
    onDragOver: (e: DragEvent) => {
      if (!isFileDrag(e.dataTransfer?.types)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = onFiles ? 'copy' : 'none';
    },
    onDragLeave: (e: DragEvent) => {
      if (!isFileDrag(e.dataTransfer?.types)) return;
      setDepth((d) => nextDragDepth(d, 'leave'));
    },
    onDrop: (e: DragEvent) => {
      setDepth(0);
      if (!isFileDrag(e.dataTransfer?.types) || e.isDefaultPrevented()) return;
      e.preventDefault();
      const files = [...(e.dataTransfer.files ?? [])];
      if (files.length) onFiles?.(files);
    },
  };
  return { dragging: depth > 0 && !!onFiles, props };
}

/**
 * The rest of the AI mode (sidebar, rail, gallery, live view): a file dropped where nothing takes it is refused
 * instead of being opened by the browser (like the vault's guard, drop-guard.ts). Runs after the page's own handlers
 * (window, bubbling): what the chat area or the input took is left alone, and so are drags without files (a chat
 * dragged into a folder).
 */
export function guardStrayFileDrops(target: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>): () => void {
  const handle = (e: Event) => {
    const d = e as globalThis.DragEvent;
    const types = d.dataTransfer?.types ? Array.from(d.dataTransfer.types as ArrayLike<string>) : [];
    if (fileDropGuard({ types, defaultPrevented: d.defaultPrevented, target: d.target as Element | null, canWrite: false }) === 'leave') return;
    e.preventDefault();
    if (d.dataTransfer) d.dataTransfer.dropEffect = 'none';
  };
  target.addEventListener('dragover', handle);
  target.addEventListener('drop', handle);
  return () => {
    target.removeEventListener('dragover', handle);
    target.removeEventListener('drop', handle);
  };
}
