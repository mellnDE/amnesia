/**
 * Page preview (2.19, variant A, like Obsidian): one host per workspace listens on the document and shows the linked
 * note in a window – reading view on hover, editor and lists (backlinks, search) with Ctrl/Cmd held, touch by a long
 * press as a sheet from below. Timing, placement and what is shown live in page-preview.ts.
 * Read-locked notes never show their text (same lock as embeds and the reading view, Q-13); notes are read once per
 * file version into a bounded cache of their own (big notes are not kept), nothing is read before the window opens.
 */
import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { EditorView } from '@codemirror/view';
import { ExternalLink, FilePlus, FileText, Image as ImageIcon, Lock, LockOpen } from 'lucide-react';
import { renderMarkdown, vaultHref } from '@vault/markdown';
import { renderMermaidIn } from '@vault/editor';
import { noteTitle, t } from '@vault/shared';
import { settingsNow, useSettings } from '../lib/settings';
import { openExternal } from '../lib/util';
import { isVaultLink } from '../lib/vault-links';
import { editorViews } from './editors';
import { useWorkspace, useWorkspaceStore, type WorkspaceStore } from './store';
import { noteEmbedSource, vaultRenderOptions } from './ViewArea';
import {
  POPOVER_SIZE,
  createHoverIntent,
  createLongPress,
  createLru,
  createTextCache,
  depsHold,
  linkAtOffset,
  mayPreview,
  pathLabel,
  placePopover,
  previewKind,
  previewMarkdown,
  rectAt,
  renderTracked,
  textKey,
  type HoverSource,
  type PreviewKind,
  type PreviewLink,
  type Rect,
} from './page-preview';

/** A link under the pointer that may preview, with where its window goes. */
interface Found {
  key: string;
  level: number;
  link: PreviewLink;
  anchor: Rect;
  x: number | null;
}

/** The deepest preview window around `el` (-1: none). */
function popoverLevel(el: Element | null): number {
  const pop = el?.closest?.<HTMLElement>('.page-preview');
  return pop ? Number(pop.dataset.level ?? 0) : -1;
}

/** The note shown by the editor `cm` (its path in the registry of open editors). */
function editorPath(store: WorkspaceStore, cm: Element): string | undefined {
  for (const [path, view] of editorViews) if (view.dom === cm) return path;
  return store.getState().activePath() ?? undefined;
}

/** The link a raw target names, resolved from `from`; null for links into another vault (nothing to show here). */
function resolvedLink(store: WorkspaceStore, target: string, heading: string | undefined, from: string | undefined): PreviewLink | null {
  const path = target ? store.getState().resolver(target, from) : (from ?? null);
  if (!path && isVaultLink(target)) return null;
  return { path, target, ...(heading ? { heading } : {}), ...(from ? { from } : {}) };
}

/** An internal link element of the rendered Markdown (reading view, preview window, tables and embeds in the editor). */
function anchorLink(store: WorkspaceStore, a: HTMLElement): PreviewLink | null {
  if (a.classList.contains('vault-link')) return null;
  const href = a.dataset.href ?? '';
  const from = a.closest<HTMLElement>('.embed-note')?.dataset.path ?? a.closest<HTMLElement>('.page-preview')?.dataset.path ?? store.getState().activePath() ?? undefined;
  const heading = a.dataset.heading || undefined;
  return { path: a.classList.contains('is-unresolved') ? null : href || from || null, target: href, ...(heading ? { heading } : {}), ...(from ? { from } : {}) };
}

/** The link under the pointer that may open a preview now (`mod`: Ctrl/Cmd held), or null. */
function linkUnder(store: WorkspaceStore, el: Element, x: number, y: number, mod: boolean): Found | null {
  const pop = el.closest<HTMLElement>('.page-preview');
  const cm = pop ? null : el.closest('.cm-editor');
  const listItem = pop || cm ? null : el.closest<HTMLElement>('[data-preview-path]');
  const source: HoverSource | null = pop ? 'popover' : cm ? 'editor' : el.closest('.reading-view') ? 'reading' : listItem ? 'panel' : null;
  if (!source || !mayPreview({ source, mod, enabled: true })) return null;
  const level = pop ? Number(pop.dataset.level ?? 0) + 1 : 0;
  let link: PreviewLink | null = null;
  let box: Element | null = null;
  let rect: Rect | null = null;
  const a = el.closest<HTMLElement>('a.internal-link');
  if (listItem) {
    link = { path: listItem.dataset.previewPath!, target: listItem.dataset.previewPath! };
    box = listItem;
  } else if (a) {
    link = anchorLink(store, a);
    box = a;
  } else if (cm) {
    const from = editorPath(store, cm);
    const wiki = el.closest<HTMLElement>('.cm-wikilink');
    const md = wiki ? null : el.closest<HTMLElement>('.cm-md-link');
    if (wiki) {
      link = resolvedLink(store, wiki.dataset.target ?? '', wiki.dataset.heading, from);
      box = wiki;
    } else if (md?.dataset.url) {
      const href = vaultHref(md.dataset.url);
      link = href ? resolvedLink(store, href.target, href.heading, from) : null;
      box = md;
    } else if (el.closest('.cm-line')) {
      // Source mode (no link marks): the link in the text under the pointer.
      const view = EditorView.findFromDOM(cm as HTMLElement);
      const pos = view?.posAtCoords({ x, y });
      if (view && pos != null) {
        const line = view.state.doc.lineAt(pos);
        const hit = linkAtOffset(line.text, pos - line.from);
        if (hit) {
          link = resolvedLink(store, hit.target, hit.heading, from);
          const c = view.coordsAtPos(pos);
          rect = c ? { left: x, right: x, top: c.top, bottom: c.bottom } : { left: x, right: x, top: y - 8, bottom: y + 8 };
        }
      }
    }
  }
  if (!link) return null;
  rect ??= box ? rectAt([...box.getClientRects()], x, y) : null;
  if (!rect) return null;
  return { key: `${level}|${link.path ?? '?' + link.target}|${link.heading ?? ''}`, level, link, anchor: rect, x };
}

/** A link in the reading view a long press previews (touch; the editor keeps its own long press for selecting). */
function touchLink(store: WorkspaceStore, el: Element): PreviewLink | null {
  if (!el.closest('.reading-view') || el.closest('.cm-editor')) return null;
  const a = el.closest<HTMLElement>('a.internal-link');
  return a ? anchorLink(store, a) : null;
}

/** A rendered preview and the embedded notes (with their text's fingerprint) it showed. */
interface Rendered {
  html: string;
  deps: [string, string][];
}

/** Rendered previews by text (per workspace): hovering the same link again renders nothing anew. */
const rendered = new WeakMap<object, ReturnType<typeof createLru<Rendered>>>();
function renderCache(store: WorkspaceStore) {
  let lru = rendered.get(store);
  if (!lru) rendered.set(store, (lru = createLru<Rendered>(24)));
  return lru;
}

/** How the windows read notes: the text (null while loading or locked) and whether the last read failed. */
interface Reader {
  read: (path: string) => string | null;
  failed: (path: string) => boolean;
  /** A new window: failed reads may try again. */
  retryFailed: () => void;
  /** Locks changed: no text of a locked note stays in memory. */
  forgetLocked: () => void;
}

export function PagePreviewHost() {
  const store = useWorkspaceStore();
  const enabled = useSettings((s) => s.settings.editor.pagePreview);
  const [shown, setShown] = useState<Found[]>([]);
  const [sheet, setSheet] = useState<PreviewLink | null>(null);
  // A note the windows wait for has come (the embed cache calls back once it is there).
  const [loaded, bump] = useReducer((n: number) => n + 1, 0);
  const reader = useMemo<Reader>(() => {
    const texts = createTextCache(noteEmbedSource(store));
    return { read: (p) => texts.read(p, bump), failed: texts.failed, retryFailed: texts.retryFailed, forgetLocked: texts.forgetLocked };
  }, [store]);
  // "Entsperren" in a window: all windows and the sheet go first (the password dialog must not lie below them) and
  // the sheet does not take the focus back from the password field.
  const restoreFocus = useRef(true);
  const intentRef = useRef<ReturnType<typeof createHoverIntent<Found>> | null>(null);
  const sheetOpen = useRef(false);
  sheetOpen.current = !!sheet;

  useEffect(() => {
    const intent = createHoverIntent<Found>({
      onOpen: (level, _key, data) => {
        reader.retryFailed();
        setShown((s) => [...s.slice(0, level), data]);
      },
      onClose: (level) => setShown((s) => s.slice(0, level)),
    });
    intentRef.current = intent;
    let mod = false;
    let last: { x: number; y: number } | null = null;
    const on = () => settingsNow().editor.pagePreview;
    const evaluate = (target: Element | null, x: number, y: number) => {
      if (!on() || sheetOpen.current) return intent.closeAll();
      intent.at({ level: popoverLevel(target), link: (() => {
        const f = target ? linkUnder(store, target, x, y, mod) : null;
        return f ? { key: f.key, level: f.level, data: f } : null;
      })() });
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      mod = e.metaKey || e.ctrlKey;
      last = { x: e.clientX, y: e.clientY };
      evaluate(e.target as Element, e.clientX, e.clientY);
    };
    const onOut = (e: PointerEvent) => {
      // The pointer left the window.
      if (e.pointerType !== 'touch' && !e.relatedTarget) {
        last = null;
        intent.at({ level: -1, link: null });
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Control' || e.key === 'Meta') {
        const down = e.type === 'keydown';
        if (down === mod) return;
        mod = down;
        // Ctrl/Cmd pressed while over a link in the editor: its preview (releasing it closes nothing, like Obsidian).
        if (down && last) evaluate(document.elementFromPoint(last.x, last.y), last.x, last.y);
        return;
      }
      // Not while composing (IME); in an editor with Vim the Escape still goes on to Vim (leaving insert mode).
      if (e.type === 'keydown' && e.key === 'Escape' && !e.isComposing && e.keyCode !== 229 && (intent.open().length || sheetOpen.current)) {
        if (!(settingsNow().editor.vim && document.activeElement?.closest('.cm-editor'))) {
          e.preventDefault();
          e.stopImmediatePropagation();
        }
        intent.closeAll();
        setSheet(null);
      }
    };
    const outside = (e: Event) => {
      const el = e.target as Element | null;
      if (!el?.closest?.('.page-preview, .page-preview-sheet')) intent.closeAll();
    };
    const closeAll = () => intent.closeAll();

    // Touch: a long press on a link opens the sheet; the click when the finger lifts is not passed on (Q-204).
    const press = createLongPress<PreviewLink>({
      fire: (link) => {
        if (navigator.vibrate) navigator.vibrate(10);
        intent.closeAll();
        reader.retryFailed();
        setSheet(link);
      },
    });
    const onTouchStart = (e: TouchEvent) => {
      const link = e.touches.length === 1 && on() ? touchLink(store, e.target as Element) : null;
      if (!link) return press.cancel();
      press.start(e.touches[0].clientX, e.touches[0].clientY, link);
    };
    const onTouchMove = (e: TouchEvent) => press.move(e.touches[0]?.clientX ?? 0, e.touches[0]?.clientY ?? 0);
    const onTouchEnd = (e: TouchEvent) => {
      if (press.end()) e.preventDefault();
    };
    // Android sends contextmenu for the long press: the sheet instead of the menu (also when it comes first).
    const onContextMenu = (e: MouseEvent) => {
      if (press.fired() || (press.active() && press.fireNow())) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    const onTouchCancel = () => press.cancel();

    const opts = { capture: true, passive: true } as const;
    document.addEventListener('pointermove', onMove, opts);
    document.addEventListener('pointerout', onOut, opts);
    document.addEventListener('pointerdown', outside, opts);
    document.addEventListener('scroll', outside, opts);
    document.addEventListener('touchstart', onTouchStart, opts);
    document.addEventListener('touchmove', onTouchMove, opts);
    document.addEventListener('touchend', onTouchEnd, { capture: true, passive: false });
    document.addEventListener('touchcancel', onTouchCancel, opts);
    document.addEventListener('contextmenu', onContextMenu, true);
    // Before the dialogs' Escape (registered later on the window, also in the capture phase).
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKey, true);
    window.addEventListener('blur', closeAll);
    // Another note, another vault state: rendered previews may be stale, open windows belong to the old view.
    const unsub = store.subscribe((st, prev) => {
      if (st.active !== prev.active || st.tabs !== prev.tabs) intent.closeAll();
      if (st.files !== prev.files || st.protections !== prev.protections || st.resolver !== prev.resolver || st.contentVersion !== prev.contentVersion) renderCache(store).clear();
      // Locked again (or newly protected): the text read while it was open goes too.
      if (st.protections !== prev.protections || st.entries !== prev.entries || st.protectionsLoaded !== prev.protectionsLoaded) reader.forgetLocked();
    });
    const unsubAssets = store.getState().assets.onChange(bump);
    return () => {
      intent.dispose();
      press.cancel();
      document.removeEventListener('pointermove', onMove, opts);
      document.removeEventListener('pointerout', onOut, opts);
      document.removeEventListener('pointerdown', outside, opts);
      document.removeEventListener('scroll', outside, opts);
      document.removeEventListener('touchstart', onTouchStart, opts);
      document.removeEventListener('touchmove', onTouchMove, opts);
      document.removeEventListener('touchend', onTouchEnd, { capture: true });
      document.removeEventListener('touchcancel', onTouchCancel, opts);
      document.removeEventListener('contextmenu', onContextMenu, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keyup', onKey, true);
      window.removeEventListener('blur', closeAll);
      unsub();
      unsubAssets();
    };
  }, [store, reader]);

  // Turned off in the settings: nothing stays open.
  useEffect(() => {
    if (enabled) return;
    intentRef.current?.closeAll();
    setSheet(null);
  }, [enabled]);

  const closeAll = () => {
    intentRef.current?.closeAll();
    setSheet(null);
  };
  const unlock = (path: string) => {
    restoreFocus.current = false;
    closeAll();
    void store.getState().unlock(path);
  };
  const openSheet = sheet !== null;
  useEffect(() => {
    if (openSheet) restoreFocus.current = true;
  }, [openSheet]);

  return createPortal(
    <>
      {shown.map((f, i) => (
        <PreviewWindow key={f.key} store={store} found={f} level={i} reader={reader} loaded={loaded} onDone={closeAll} onUnlock={unlock} />
      ))}
      {sheet && <PreviewSheet store={store} link={sheet} reader={reader} loaded={loaded} onClose={() => setSheet(null)} onUnlock={unlock} restoreFocus={restoreFocus} />}
    </>,
    document.body,
  );
}

/** Opens the previewed note (its section or block); a link not created yet is followed like a click on it. */
function openPreviewed(store: WorkspaceStore, link: PreviewLink, kind: PreviewKind | null, newTab: boolean) {
  if (kind === 'missing' || !link.path) void store.getState().followLink(link.target, { from: link.from, newTab });
  else store.getState().openFile(link.path, { newTab, ...(link.heading ? { heading: link.heading } : {}) });
}

/**
 * A link clicked inside a window: followed like in the reading view, from the previewed note; footnotes and other
 * anchors scroll within the window. True when the windows should close.
 */
function followInside(store: WorkspaceStore, link: PreviewLink, a: HTMLAnchorElement, newTab: boolean, box: HTMLElement | null) {
  const href = a.getAttribute('href') ?? '';
  if (href.startsWith('#') && !a.classList.contains('internal-link') && !a.classList.contains('tag')) {
    let id = href.slice(1);
    try {
      id = decodeURIComponent(id);
    } catch {
      /* as written */
    }
    // Footnote targets carry the sanitizer's id prefix once more than their links (`#user-content-fn-1` →
    // `user-content-user-content-fn-1`).
    (box?.querySelector(`[id="${CSS.escape(id)}"]`) ?? box?.querySelector(`[id="${CSS.escape('user-content-' + id)}"]`))?.scrollIntoView({ block: 'start' });
    return false;
  }
  if (href.startsWith('obsidian://open')) void store.getState().followLink(href, { from: link.path ?? undefined });
  else if (a.classList.contains('internal-link')) void store.getState().followLink(a.dataset.href ?? '', { newTab, heading: a.dataset.heading, from: link.path ?? link.from });
  else if (a.classList.contains('tag')) store.getState().setModal('search', `tag:${a.dataset.tag}`);
  else if (a.href) openExternal(a.href);
  return true;
}

function useKind(store: WorkspaceStore, link: PreviewLink): PreviewKind | null {
  // Re-evaluated when files come and go or a lock changes (unlocked from the window).
  useWorkspace((s) => s.entries);
  useWorkspace((s) => s.protections);
  const st = store.getState();
  return previewKind(link, { exists: (p) => st.entries.get(p)?.type === 'file', locked: (p) => st.lockOf(p).read });
}

function KindIcon({ kind }: { kind: PreviewKind | null }) {
  if (kind === 'locked') return <Lock size={13} />;
  if (kind === 'missing') return <FilePlus size={13} />;
  if (kind === 'image') return <ImageIcon size={13} />;
  return <FileText size={13} />;
}

/** The window's content: the rendered note or section, a picture, or a notice (locked, not created yet). */
function PreviewBody({ store, link, kind, reader, loaded, onUnlock }: { store: WorkspaceStore; link: PreviewLink; kind: PreviewKind | null; reader: Reader; loaded: number; onUnlock: (path: string) => void }) {
  const canWrite = useWorkspace((s) => s.perms.write);
  const entries = useWorkspace((s) => s.entries);
  const protections = useWorkspace((s) => s.protections);
  const assets = useWorkspace((s) => s.assets);
  const ref = useRef<HTMLDivElement>(null);
  const path = link.path;
  // Never read a locked note: the text is only asked for when the kind is "note".
  const text = kind === 'note' && path ? reader.read(path) : null;
  const html = useMemo(() => {
    if (kind !== 'note' || !path || text === null) return null;
    // By the text itself (a change of the same length, `[ ]` → `[x]`, is another text), checked against the embedded
    // notes it showed.
    const key = `${path}|${link.heading ?? ''}|${textKey(text)}`;
    const cache = renderCache(store);
    const hit = cache.get(key);
    if (hit !== undefined && depsHold(hit.deps, reader.read)) return hit.html;
    const { md, sectionMissing, clipped } = previewMarkdown(text, link.heading);
    const { html: body, deps, complete } = renderTracked(reader.read, (read) => renderMarkdown(md, vaultRenderOptions(store, path, read)));
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const out =
      (sectionMissing ? `<p class="embed-missing">${esc(t('Abschnitt „{name}“ in „{note}“ nicht gefunden', { name: link.heading ?? '', note: noteTitle(path) }))}</p>` : '') +
      (body || `<p class="faint">${esc(t('Leere Notiz'))}</p>`) +
      (clipped ? `<p class="faint page-preview-clipped">${esc(t('Gekürzt – zum Weiterlesen die Notiz öffnen.'))}</p>` : '');
    // An embedded note still loading shows as a link for now: not cached, rendered again once it is there.
    if (complete) cache.set(key, { html: out, deps });
    return out;
    // `loaded`: embedded notes inside the previewed one arrived; `protections`: one of them was locked meanwhile.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, path, text, link.heading, entries, protections, loaded, store, reader]);
  useLayoutEffect(() => {
    if (ref.current && html) renderMermaidIn(ref.current);
  }, [html]);

  if (kind === 'locked')
    return (
      <div className="page-preview-notice">
        <Lock size={22} className="page-preview-lock" />
        <div className="page-preview-notice-title">{t('Kennwortgeschützt')}</div>
        <div>{t('Der Inhalt erscheint erst nach dem Entsperren.')}</div>
        <button
          type="button"
          className="btn small"
          onClick={(e) => {
            e.stopPropagation();
            onUnlock(path!);
          }}
        >
          <LockOpen size={13} /> {t('Entsperren')}
        </button>
      </div>
    );
  if (kind === 'missing')
    return (
      <div className="page-preview-notice">
        <FilePlus size={22} />
        <div className="page-preview-notice-title">{t('Noch nicht erstellt')}</div>
        {canWrite && <div>{t('Klicken zum Anlegen.')}</div>}
      </div>
    );
  if (kind === 'image' && path) {
    const src = assets.get(path);
    return <div className="page-preview-image">{src ? <img src={src} alt={noteTitle(path)} /> : <p className="faint">{t('Lädt …')}</p>}</div>;
  }
  if (html === null)
    return (
      <div className="markdown-body page-preview-body">
        <p className="faint">{path && reader.failed(path) ? t('Die Notiz konnte nicht geladen werden.') : t('Lädt …')}</p>
      </div>
    );
  return <div ref={ref} className="markdown-body page-preview-body" dangerouslySetInnerHTML={{ __html: html }} />;
}

/** The window's head: kind, path of the note and "open in a new tab". */
function PreviewHead({ link, kind, children }: { link: PreviewLink; kind: PreviewKind | null; children?: ReactNode }) {
  return (
    <div className="page-preview-head">
      <KindIcon kind={kind} />
      <span className="path" title={link.path ?? link.target}>
        {pathLabel(link.path ?? link.target)}
        {link.heading ? ` › ${link.heading}` : ''}
      </span>
      {children}
    </div>
  );
}

/** The hover window (role dialog, never takes the focus: the editor keeps it). */
function PreviewWindow({ store, found, level, reader, loaded, onDone, onUnlock }: { store: WorkspaceStore; found: Found; level: number; reader: Reader; loaded: number; onDone: () => void; onUnlock: (path: string) => void }) {
  const { link } = found;
  const kind = useKind(store, link);
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; maxHeight: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const place = () => setPos(placePopover(found.anchor, found.x, { w: el.offsetWidth || POPOVER_SIZE.w, h: el.scrollHeight }, { w: window.innerWidth, h: window.innerHeight }));
    place();
    // Content that loads later (the note, pictures, diagrams) may change the height.
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(place) : null;
    const body = el.querySelector('.page-preview-body, .page-preview-image, .page-preview-notice');
    if (ro && body) ro.observe(body);
    return () => ro?.disconnect();
  }, [found, kind, loaded]);
  const open = (newTab: boolean) => {
    openPreviewed(store, link, kind, newTab);
    onDone();
  };
  const onClick = (e: React.MouseEvent) => {
    const el = e.target as HTMLElement;
    if (el.closest('button')) return;
    const newTab = e.metaKey || e.ctrlKey;
    const a = el.closest('a');
    if (a) {
      e.preventDefault();
      if (followInside(store, link, a, newTab, ref.current)) onDone();
      return;
    }
    // Selecting text in the window opens nothing.
    if (window.getSelection()?.toString()) return;
    open(newTab);
  };
  const name = noteTitle(link.path ?? link.target);
  return (
    <div
      ref={ref}
      className="page-preview"
      role="dialog"
      aria-label={t('Seitenvorschau: {name}', { name })}
      data-level={level}
      data-path={link.path ?? ''}
      style={pos ? { left: pos.left, top: pos.top, maxHeight: pos.maxHeight } : { left: 0, top: 0, visibility: 'hidden' }}
      onClick={onClick}
    >
      <PreviewHead link={link} kind={kind}>
        {kind !== 'missing' && (
          <button type="button" className="icon-btn" title={t('In neuem Tab öffnen')} aria-label={t('In neuem Tab öffnen')} onClick={() => open(true)}>
            <ExternalLink size={13} />
          </button>
        )}
      </PreviewHead>
      <PreviewBody store={store} link={link} kind={kind} reader={reader} loaded={loaded} onUnlock={onUnlock} />
    </div>
  );
}

/** Touch: the preview as a sheet from below; swipe down or tap beside it closes, "Öffnen" goes there. */
function PreviewSheet({ store, link, reader, loaded, onClose, onUnlock, restoreFocus }: { store: WorkspaceStore; link: PreviewLink; reader: Reader; loaded: number; onClose: () => void; onUnlock: (path: string) => void; restoreFocus: React.RefObject<boolean> }) {
  const kind = useKind(store, link);
  const ref = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState(0);
  const startY = useRef<number | null>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    ref.current?.focus({ preventScroll: true });
    return () => {
      if (restoreFocus.current) before?.focus?.({ preventScroll: true });
    };
  }, [restoreFocus]);
  const open = (newTab: boolean) => {
    openPreviewed(store, link, kind, newTab);
    onClose();
  };
  const onClick = (e: React.MouseEvent) => {
    const a = (e.target as HTMLElement).closest('a');
    if (!a || !(e.currentTarget as HTMLElement).querySelector('.page-preview-body')?.contains(a)) return;
    e.preventDefault();
    if (followInside(store, link, a, false, ref.current)) onClose();
  };
  const swipe = {
    onTouchStart: (e: React.TouchEvent) => (startY.current = e.touches[0].clientY),
    onTouchMove: (e: React.TouchEvent) => startY.current !== null && setDrag(Math.max(0, e.touches[0].clientY - startY.current)),
    onTouchEnd: () => {
      startY.current = null;
      if (drag > 70) onClose();
      else setDrag(0);
    },
  };
  const name = noteTitle(link.path ?? link.target);
  return (
    <>
      <div className="page-preview-scrim" onClick={onClose} />
      <div
        ref={ref}
        className="page-preview-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={t('Seitenvorschau: {name}', { name })}
        tabIndex={-1}
        style={drag ? { transform: `translateY(${drag}px)`, transition: 'none' } : undefined}
        onClick={onClick}
      >
        <div {...swipe}>
          <div className="page-preview-grab" aria-hidden="true" />
          <PreviewHead link={link} kind={kind}>
            {kind !== 'missing' && (
              <button type="button" className="icon-btn" title={t('In neuem Tab öffnen')} aria-label={t('In neuem Tab öffnen')} onClick={() => open(true)}>
                <ExternalLink size={15} />
              </button>
            )}
            {(kind !== 'missing' || store.getState().perms.write) && (
              <button type="button" className="btn small" onClick={() => open(false)}>
                {kind === 'missing' ? t('Anlegen') : t('Öffnen')}
              </button>
            )}
          </PreviewHead>
        </div>
        <PreviewBody store={store} link={link} kind={kind} reader={reader} loaded={loaded} onUnlock={onUnlock} />
      </div>
    </>
  );
}
