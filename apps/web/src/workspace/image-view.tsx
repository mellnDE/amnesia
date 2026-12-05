import { useEffect } from 'react';
import { create } from 'zustand';
import { EditorView } from '@codemirror/view';
import { ChevronLeft, ChevronRight, Copy, Download, ExternalLink, FolderTree, ImageIcon, Maximize2, X } from 'lucide-react';
import { basename, dirname, t } from '@vault/shared';
import { api } from '../lib/connection';
import { toast, toastError } from '../lib/store';
import { download } from '../lib/util';
import type { MenuEntry } from '../components/ui';
import type { WorkspaceStore } from './store';
import { revealInTree } from './tree-reveal';
import { copyLinkMenu } from './copy-link';
import { focusables, trapTarget } from '../lib/a11y';

/**
 * Embedded pictures of a note (Q-72, like Obsidian): a large view (click in the reading view, Mod+click in the
 * editor) with the other pictures of the note behind ←/→, and a context menu of their own. The large view uses the
 * building blocks of the AI images' one (`.ai-lightbox`).
 */

export interface ViewedImage {
  /** Vault path of the picture. */
  path: string;
  /** URL it is shown from (the note's). */
  src: string;
}

export const useImageView = create<{ view: { items: ViewedImage[]; index: number } | null }>(() => ({ view: null }));

/**
 * Where the focus goes back when the large view closes: the first of these that takes it (the picture, the editor,
 * the reading view – never the page's body, Q-143).
 */
let returnFocus: HTMLElement[] = [];

/**
 * Opens the large view at `index` of the pictures (duplicates of the same picture are shown once); the focus goes back
 * to `from` when it closes (the opened picture), otherwise to what had it before.
 */
export function openImageView(items: ViewedImage[], index: number, from?: HTMLElement | HTMLElement[]) {
  const seen = new Map<string, number>();
  const unique: ViewedImage[] = [];
  let at = 0;
  items.forEach((it, i) => {
    if (!seen.has(it.path)) {
      seen.set(it.path, unique.length);
      unique.push(it);
    }
    if (i === index) at = seen.get(it.path)!;
  });
  if (!unique.length) return;
  if (!useImageView.getState().view) {
    const before = typeof document !== 'undefined' && document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? [document.activeElement] : [];
    returnFocus = from === undefined ? before : Array.isArray(from) ? from : [from];
  }
  useImageView.setState({ view: { items: unique, index: at } });
}

export function closeImageView() {
  if (!useImageView.getState().view) return;
  useImageView.setState({ view: null });
  const back = returnFocus;
  returnFocus = [];
  for (const el of back) {
    if (!el.isConnected) continue;
    // An editor's text through its view: cursor and selection come back as they were.
    const editor = el.classList?.contains('cm-content') ? EditorView.findFromDOM(el) : null;
    if (editor) editor.focus();
    else el.focus();
    // Not focusable (a read-only editor, a picture inside a link): the next one.
    if (typeof document === 'undefined' || document.activeElement === el) return;
  }
  // Last resort the reading view or editor itself (programmatically focusable, out of the Tab order).
  const last = back[back.length - 1];
  if (last?.isConnected && !last.hasAttribute?.('tabindex')) {
    last.tabIndex = -1;
    // Only for this return: out of the page's focusable elements again once the focus moves on.
    last.addEventListener?.('blur', () => last.removeAttribute('tabindex'), { once: true });
    last.focus();
  }
}

/**
 * Where the focus goes back after the large view of `img` in `root` (Q-108, Q-143): the picture itself when it can
 * take the focus (reading view); in the editor its text (cursor and selection as they were) or, read-only, the
 * picture's frame; then the reading view or editor around it.
 */
export function focusReturnOf(img: HTMLImageElement, root: ParentNode): HTMLElement[] {
  const out: HTMLElement[] = [];
  if (img.tabIndex >= 0) out.push(img);
  // A picture inside a link (reading view): the link.
  const link = img.closest?.<HTMLElement>('a[href]');
  if (link) out.push(link);
  const editor = img.closest?.<HTMLElement>('.cm-editor');
  if (editor) {
    const content = editor.querySelector<HTMLElement>('.cm-content');
    const frame = img.parentElement?.closest<HTMLElement>('[tabindex]');
    const own = frame && editor.contains(frame) ? frame : null;
    // Touch or narrow: the picture's frame first – the text would open the on-screen keyboard.
    const touch = typeof window !== 'undefined' && !!window.matchMedia?.('(max-width: 820px), (pointer: coarse)').matches;
    for (const el of touch ? [own, content] : [content, own]) if (el) out.push(el);
  }
  const around = typeof HTMLElement !== 'undefined' && root instanceof HTMLElement ? root : (img.closest?.<HTMLElement>('.markdown-body, .cm-editor') ?? null);
  if (around && !out.includes(around)) out.push(around);
  return out;
}

/**
 * The pictures shown in `root` (reading view or editor) with their vault paths, in document order; `pathOf` maps an
 * image URL back to its path (AssetUrls.pathOf).
 */
export function imagesIn(root: ParentNode, selector: string, pathOf: (src: string) => string | null, srcOf: (path: string) => string | null = () => null): (ViewedImage & { el: HTMLImageElement })[] {
  const out: (ViewedImage & { el: HTMLImageElement })[] = [];
  for (const el of root.querySelectorAll<HTMLImageElement>(selector)) {
    const src = el.getAttribute('src') ?? '';
    const path = src ? pathOf(el.src || src) : null;
    // Shown from the vault's own address for it (AssetUrls), not from what the page's markup says.
    if (path) out.push({ path, src: srcOf(path) ?? el.src ?? src, el });
  }
  return out;
}

/** The vault picture `img` shows (path and its own URL), null for other pictures. */
export function vaultImageOf(store: WorkspaceStore, img: HTMLImageElement): ViewedImage | null {
  const assets = store.getState().assets;
  const path = img.src ? assets.pathOf(img.src) : null;
  return path ? { path, src: assets.get(path) ?? img.src } : null;
}

/** Opens the large view at picture `img` among the pictures of `root`; false when it is no vault picture. */
export function viewImageAt(store: WorkspaceStore, root: ParentNode, img: HTMLImageElement, selector: string): boolean {
  const assets = store.getState().assets;
  const all = imagesIn(root, selector, (src) => assets.pathOf(src), (path) => assets.get(path));
  const i = all.findIndex((x) => x.el === img);
  // Back to the opened picture (Mod+click in the editor does not focus it, Q-108) – or, when it cannot take the
  // focus, into the editor or reading view (the menu entry that opened it is gone, Q-143).
  const from = focusReturnOf(img, root);
  if (i >= 0) {
    openImageView(all, i, from);
    return true;
  }
  // No longer in the note (the editor showed the link's text meanwhile): the picture alone.
  const one = vaultImageOf(store, img);
  if (!one) return false;
  openImageView([one], 0, from);
  return true;
}

/** The picture as PNG (the clipboard takes no other image type everywhere). */
async function pngOf(src: string): Promise<Blob> {
  const blob = await fetch(src, { credentials: 'same-origin' }).then((r) => {
    if (!r.ok) throw new Error(t('Bild konnte nicht geladen werden'));
    return r.blob();
  });
  if (blob.type === 'image/png') return blob;
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth || 1;
    canvas.height = img.naturalHeight || 1;
    canvas.getContext('2d')!.drawImage(img, 0, 0);
    return await new Promise<Blob>((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error(t('Bild konnte nicht kopiert werden')))), 'image/png'));
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** "Bild kopieren": the picture itself into the clipboard. */
export function copyImage(src: string) {
  try {
    // The item is made right away (Safari: within the click), its content follows.
    const item = new ClipboardItem({ 'image/png': pngOf(src) });
    navigator.clipboard.write([item]).then(
      () => toast(t('Bild kopiert'), 'success'),
      () => toast(t('Der Browser erlaubt das Kopieren von Bildern hier nicht.'), 'info'),
    );
  } catch {
    toast(t('Der Browser erlaubt das Kopieren von Bildern hier nicht.'), 'info');
  }
}

const downloadImage = (store: WorkspaceStore, path: string) => void download(api.rawPath(store.getState().vault.id, path) + '&download=1', basename(path)).catch(toastError);
const openInTab = (store: WorkspaceStore, path: string) => store.getState().openFile(path, { newTab: true });

/** Context menu entries of an embedded picture (reading view and editor). */
export function imageMenu(store: WorkspaceStore, image: ViewedImage, open: () => void): MenuEntry[] {
  return [
    { label: t('Großansicht'), icon: <Maximize2 size={15} />, onClick: open },
    { label: t('In neuem Tab öffnen'), icon: <ExternalLink size={15} />, onClick: () => openInTab(store, image.path) },
    { label: t('Im Dateibaum zeigen'), icon: <FolderTree size={15} />, onClick: () => revealInTree(store, image.path) },
    'separator',
    { label: t('Bild kopieren'), icon: <ImageIcon size={15} />, onClick: () => copyImage(image.src) },
    copyLinkMenu(store, image.path),
    { label: t('Herunterladen'), icon: <Download size={15} />, onClick: () => downloadImage(store, image.path) },
    'separator',
  ];
}

/** The large view (mounted with the workspace's dialogs). */
export function ImageView({ store }: { store: WorkspaceStore }) {
  const view = useImageView((s) => s.view);
  const items = view?.items ?? [];
  const index = view?.index ?? 0;
  const item = items[index];
  const go = (d: number) => useImageView.setState({ view: { items, index: (index + d + items.length) % items.length } });
  useEffect(() => {
    if (!view) return;
    const onKey = (e: KeyboardEvent) => {
      // A dialog or menu above the large view keeps its keys.
      if (document.querySelector('.modal-backdrop, .context-menu')) return;
      if (e.key === 'Tab') {
        // Focus trap: Tab stays within the large view.
        const root = document.querySelector<HTMLElement>('.image-view');
        const list = root ? focusables(root) : [];
        const target = trapTarget(list.indexOf(document.activeElement as HTMLElement), list.length, e.shiftKey);
        if (target === null) return;
        list[target].focus();
      } else if (e.key === 'Escape') closeImageView();
      else if (e.key === 'ArrowRight' && items.length > 1) go(1);
      else if (e.key === 'ArrowLeft' && items.length > 1) go(-1);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });
  // Another vault or the workspace closed: no large view left behind.
  useEffect(() => closeImageView, []);
  if (!item) return null;
  const leave = (fn: () => void) => () => {
    closeImageView();
    fn();
  };
  return (
    <div className="ai-lightbox image-view" role="dialog" aria-modal="true" aria-label={t('Großansicht')} onMouseDown={(e) => e.target === e.currentTarget && closeImageView()}>
      <div className="ai-lightbox-pic" onMouseDown={(e) => e.target === e.currentTarget && closeImageView()}>
        <img src={item.src} alt={basename(item.path)} />
        {items.length > 1 && (
          <>
            <button className="ai-lightbox-nav is-prev" aria-label={t('Vorheriges Bild')} onClick={() => go(-1)}>
              <ChevronLeft size={22} />
            </button>
            <button className="ai-lightbox-nav is-next" aria-label={t('Nächstes Bild')} onClick={() => go(1)}>
              <ChevronRight size={22} />
            </button>
          </>
        )}
      </div>
      <aside className="ai-lightbox-info">
        <div className="ai-lightbox-head">
          <strong>{basename(item.path)}</strong>
          <button className="icon-btn" aria-label={t('Schließen')} onClick={closeImageView} autoFocus>
            <X size={18} />
          </button>
        </div>
        <dl className="ai-lightbox-kv">
          <dt>{t('Ordner')}</dt>
          <dd>{dirname(item.path) || '/'}</dd>
          {items.length > 1 && (
            <>
              <dt>{t('Bild')}</dt>
              <dd>{t('{n} von {total}', { n: index + 1, total: items.length })}</dd>
            </>
          )}
        </dl>
        <div className="ai-lightbox-actions">
          <button className="btn small" onClick={leave(() => openInTab(store, item.path))}>
            <ExternalLink size={14} /> {t('In neuem Tab öffnen')}
          </button>
          <button className="btn small" onClick={leave(() => revealInTree(store, item.path))}>
            <FolderTree size={14} /> {t('Im Dateibaum zeigen')}
          </button>
          <button className="btn small" onClick={() => copyImage(item.src)}>
            <Copy size={14} /> {t('Bild kopieren')}
          </button>
          <button className="btn small" title={t('Herunterladen')} aria-label={t('Herunterladen')} onClick={() => downloadImage(store, item.path)}>
            <Download size={14} />
          </button>
        </div>
      </aside>
    </div>
  );
}
