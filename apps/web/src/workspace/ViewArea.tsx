import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { Annotation, Compartment, EditorSelection, EditorState, Prec, Transaction } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import * as Y from 'yjs';
import { yCollab, yUndoManagerKeymap } from 'y-codemirror.next';
import { yTextGuard } from './ytext-guard';
import { BookOpen, Code2, Copy, Download, Edit3, FileText, History, ListPlus, Lock, LockOpen, MoreHorizontal, Pencil, RefreshCw, Share2, Sparkles, Table2, Tag, Trash2 } from 'lucide-react';
import { LockIndicator, LockedView, usePathLock } from './Protection';
import { editorMenu, readingMenu } from './EditorMenu';
import { blockWidgets, linkCards, refreshEmbeds, topWidget, editorPrefs, fileLink, livePreview, markdownEditor, prefsExtension, refreshLivePreview, readOnlyHistoryInputGuard, readOnlySafeHistoryKeymap, resizeUndoBoundary, routeVimHistory, tableUndoGroups, setFrontmatterSource, type EditorPrefs, type VimAdapter, type VimApi } from '@vault/editor';
import { HEADING_ID_PREFIX, addTag, hasToc, legacySlug, renderMarkdown, setProperty, slugifyHeading, textStats, withToc, IMAGE_EXTENSIONS, type RenderOptions, findSubpathLine, framablePdf, vaultHref } from '@vault/markdown';
import { memoRender, type RenderMemo } from './render-memo';
import { embedNoteReader, forgetLockedEmbeds, type EmbedSource } from './embed-cache';
import { followText } from './follow-text';
import { retryJump } from './retry-jump';
import { createLivePath, useLivePath, type LivePath } from './live-path';
import { ReadingFind, useReadingFindOpener } from './reading-find';
import { applyTextOps, dirname, extname, isMarkdown, isTextFile, linkPreviewsOffIn, noteTitle, plainLinkLine, textDiffOps, t } from '@vault/shared';
import { hydrateLinkCards, linkCardsOn, mountLinkCard } from '../lib/link-cards';
import { api } from '../lib/connection';
import { toast, toastError } from '../lib/store';
import { layoutReadingTables, noteTableWidths } from './table-widths';
import { debounce, download, formatShortcut, openExternal } from '../lib/util';
import type { DocHandle } from '../lib/sync';
import { findMatch, highlightInElement } from '../lib/search-jump';
import { jumpMade, jumpPending, markJumpMade, recallSpot, rememberSpot } from './view-memory';
import { isVaultLink, onVaultNames, otherVaultNames, vaultFiles, vaultList } from '../lib/vault-links';
import { openMenu } from '../components/ui';
import { InlineRename } from './InlineRename';
import { SaveErrorBadge } from './save-error';
import { takeBodyFocus, titleEditPending } from './title-focus';
import { toggleAiPanel, useAiPanel } from './ai-panel';
import { useAiAvailable } from '../lib/ai';
import { WorkspaceContext, reportEdited, useWorkspace, useWorkspaceStore, type WorkspaceStore } from './store';
import { PropertiesPanel, editFrontmatter, promptTag, useLiveText, useVaultTags } from './Properties';
import { BaseView } from './bases/BaseView';
import { EmbeddedBase } from './bases/EmbeddedBase';
import { registerNoteEditor } from './bases/shared';
import { prompt } from '../components/ui';

import { editorViews, opsToChanges } from './editors';
import { aiResult, ghostText, selectionToolbar } from '@vault/editor';
import { fetchGhost, ghostBlocked, ghostWanted } from './ghost-text';
import { mathPreview, renderMermaidIn } from '@vault/editor';
import { mountViewBlock, useNoteViews } from './note-views';
import { aiActionsFor, aiResultWatcher, renderAiResult } from './ai-actions';
import { NoteSuggestTop, suggestMenu } from './ai-suggest';
import { readNoteAloudMenu } from '../screens/ai/read-aloud';
import { buildSelectionToolbar, openHighlightPicker } from './formatting';
import { settingsNow, useSettings } from '../lib/settings';
import type { UserSettings } from '@vault/shared';

import { useHotkeyLabel, withHotkey } from '../lib/hotkeys';
import { NavButtons } from './NavButtons';
import { copyLinkMenu, copyText } from './copy-link';
import { bookmarkMenuEntry } from './BookmarksPanel';
import { viewImageAt } from './image-view';
import { mayAutofocus } from './autofocus';
import { uploadAnchor } from './upload-anchor';
import { linkSuggestions } from './link-suggest';
import { TasksView } from './TasksView';
import { GRAPH_VIEW, INDEX_VIEW, isViewPath, TASKS_VIEW } from './view-tabs';

// The graph view (canvas, forces, settings) loads when its tab opens (2.20: keeps it out of the start bundle).
const GraphView = lazy(() => import('./GraphView').then((m) => ({ default: m.GraphView })));
const IndexView = lazy(() => import('./IndexView').then((m) => ({ default: m.IndexView })));

/** Renders React content into a DOM node owned by CodeMirror (block widgets). */
function mountReact(store: WorkspaceStore, dom: HTMLElement, node: ReactNode): () => void {
  const root = createRoot(dom);
  root.render(<WorkspaceContext.Provider value={store}>{node}</WorkspaceContext.Provider>);
  // Unmounting synchronously while CodeMirror updates the DOM (inside a React render) warns – defer it.
  return () => setTimeout(() => root.unmount(), 0);
}

/** Inline title of an open editor: follows a rename of the note without a new editor (Q-103). */
function LiveInlineTitle({ source, fileId, text, onShown }: { source: LivePath; fileId?: string; text?: Y.Text; onShown?: () => void }) {
  const path = useLivePath(source);
  // The editor stays out of sight until the title has its height (BV-06b).
  useLayoutEffect(() => onShown?.(), [onShown]);
  return (
    <>
      {/* A suggested title (and tags without a properties panel) above the note (2.19, K5). */}
      {fileId && text && <NoteSuggestTop fileId={fileId} path={path} text={text} />}
      <InlineRename key={path} path={path} className="inline-title" />
    </>
  );
}

/** Properties panel bound to a note's live document (read-only state follows permissions and locks). */
function LiveProperties({ fileId, onShowSource, source }: { fileId: string; onShowSource?: () => void; source: LivePath | string }) {
  const sync = useWorkspace((s) => s.sync);
  const perms = useWorkspace((s) => s.perms);
  const handle = useHandleState(useDocHandle(fileId));
  // The note's path (follows a rename in the editor) for "Tags vorschlagen" (2.19, K5).
  const path = useSyncExternalStore(typeof source === 'string' ? noSubscribe : source.subscribe, typeof source === 'string' ? () => source : source.get);
  void sync;
  if (!handle) return null;
  return <PropertiesPanel text={handle.text} readOnly={!perms.write || handle.readOnly || handle.unavailable} onShowSource={onShowSource} fileId={fileId} path={path} />;
}
const noSubscribe = () => () => {};

/** Shared live state of the active document (word statistics in the status bar). */
/** `pending`: the open editor waits for its note (BV-06b) – the counts are not the note's yet, the status bar hides them. */
// `pending` from the start (2.25.1, Prüfbericht P6-d): on a reload the status bar showed „0 Wörter“ before the editor
// of the note was even there; the editor clears it once the text is in.
export const activeDocInfo = { snapshot: { words: 0, chars: 0, selWords: 0, pending: true }, listeners: new Set<() => void>() };
function setDocInfo(next: typeof activeDocInfo.snapshot) {
  const was = activeDocInfo.snapshot;
  if (next.words === was.words && next.chars === was.chars && next.selWords === was.selWords && next.pending === was.pending) return;
  activeDocInfo.snapshot = next;
  for (const l of activeDocInfo.listeners) l();
}
/** Publishes the note's counts (the selection's stays). */
function publishDocInfo(text: string) {
  const { countCode, countFrontmatter } = settingsNow().wordStats;
  const st = textStats(text, { countCode, countFrontmatter });
  setDocInfo({ ...activeDocInfo.snapshot, words: st.words, chars: st.chars });
}
/** Publishes the words of the selected text (Q-78: "x von y Wörtern"); the note's counts stay, nothing of the note is counted again. */
function publishSelection(selected: string) {
  const selWords = selected ? textStats(selected, { countCode: settingsNow().wordStats.countCode, countFrontmatter: true }).words : 0;
  setDocInfo({ ...activeDocInfo.snapshot, selWords });
}
/** The selected text of an editor (all ranges), '' without a selection. */
const selectedText = (state: EditorState) =>
  state.selection.ranges
    .filter((r) => !r.empty)
    .map((r) => state.sliceDoc(r.from, r.to))
    .join('\n');

/** Editor options from the personal settings. */
function editorPrefsOf(s: UserSettings): EditorPrefs {
  const e = s.editor;
  return {
    lineNumbers: e.lineNumbers,
    folding: e.folding,
    spellcheck: e.spellcheck,
    closeBrackets: e.closeBrackets,
    pairMarkdown: e.pairMarkdown,
    smartLists: e.smartLists,
    indentWithTabs: e.indentWithTabs,
    tabSize: e.tabSize,
    pasteHtmlToMarkdown: e.pasteHtmlToMarkdown,
    hotkeys: s.hotkeys,
  };
}

/** Vim key bindings, loaded on demand (setting "Vim-Modus"). */
let vimModule: Promise<typeof import('@replit/codemirror-vim')> | null = null;
/** The table of contents updated automatically after an edit (not the command): follows the edit's undo step (EV-06). */
const autoToc = Annotation.define<boolean>();
/** Each note editor's Yjs undo: Vim's `u`/`Ctrl-R` go there (the editor has no CodeMirror history, Q-34). */
const vimUndo = new WeakMap<EditorView, Y.UndoManager>();
const loadVim = () =>
  (vimModule ??= import('@replit/codemirror-vim').then((m) => {
    routeVimHistory(m.CodeMirror as unknown as VimAdapter, (v) => vimUndo.get(v) ?? null, m.Vim as unknown as VimApi);
    return m;
  }));

/** Acquires the realtime document for a file id for the lifetime of the component. */
function useDocHandle(fileId: string | undefined): DocHandle | null {
  const sync = useWorkspace((s) => s.sync);
  const handle = useMemo(() => (fileId ? sync.acquire(fileId) : null), [fileId, sync]);
  useEffect(
    () => () => {
      if (fileId) sync.release(fileId);
    },
    [fileId, sync],
  );
  return handle;
}

function useHandleState(handle: DocHandle | null) {
  const [, force] = useState(0);
  useEffect(() => handle?.subscribe(() => force((n) => n + 1)), [handle]);
  return handle;
}

export function ViewArea() {
  const tab = useWorkspace((s) => s.tabs[s.active] ?? null);
  const entry = useWorkspace((s) => (tab ? s.entries.get(tab.path) : undefined));
  const readMode = useWorkspace((s) => (tab ? s.isReadMode(tab.path) : false));
  // Re-render when read-mode map changes
  useWorkspace((s) => s.readMode);

  const lock = usePathLock(tab?.path ?? null);
  const protectionsPending = useWorkspace((s) => !s.protectionsLoaded && !s.protectionsFailed);
  // Locked notes have no content here – don't keep showing the previous note's word count.
  useEffect(() => {
    if (!lock.read) return;
    publishDocInfo('');
    publishSelection('');
  }, [lock.read, tab?.path]);

  if (!tab) return <Welcome />;
  // A view of the vault instead of a file (2.19: the task overview; 2.20: the graph view; 2.21: the index).
  if (isViewPath(tab.path))
    return (
      <div className="view-content">
        {tab.path === TASKS_VIEW ? (
          <TasksView />
        ) : tab.path === GRAPH_VIEW ? (
          <Suspense fallback={null}>
            <GraphView />
          </Suspense>
        ) : tab.path === INDEX_VIEW ? (
          <Suspense fallback={null}>
            <IndexView />
          </Suspense>
        ) : null}
      </div>
    );
  if (!entry) return <div className="welcome">{t('Datei wird geladen …')}</div>;
  // Locked by the tree's markers only, the protections still on their way (reload): loading, not the lock of a note
  // that may well be unlocked – nothing of it shown either way. Offline without the list: the lock (S-66).
  if (lock.read && protectionsPending) return <div className="welcome">{t('Datei wird geladen …')}</div>;
  const textFile = isTextFile(tab.path);
  return (
    <>
      {/* A text file over the limit has no document on the server: asking for it would read as "Keine Berechtigung" (R2-U). */}
      <ViewHeader path={tab.path} fileId={lock.read || entry.tooLarge ? undefined : entry.id} />
      <div className="view-content">
        {lock.read ? (
          <LockedView path={tab.path} />
        ) : textFile && entry.id && !entry.tooLarge ? (
          extname(tab.path) === 'base' ? (
            <BaseFileView key={entry.id} path={tab.path} fileId={entry.id} />
          ) : readMode && isMarkdown(tab.path) ? (
            <ReadingView key={entry.id} path={tab.path} fileId={entry.id} />
          ) : (
            <EditorPane key={entry.id} path={tab.path} fileId={entry.id} />
          )
        ) : (
          <AttachmentView path={tab.path} />
        )}
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ */

function ViewHeader({ path, fileId }: { path: string; fileId?: string }) {
  const modeKey = useHotkeyLabel('mode.toggle');
  const aiKey = useHotkeyLabel('ai.panel');
  const aiOn = useAiAvailable();
  const aiOpen = useAiPanel((s) => s.open);
  const store = useWorkspaceStore();
  const perms = useWorkspace((s) => s.perms);
  const readMode = useWorkspace((s) => s.isReadMode(path));
  const vaultId = useWorkspace((s) => s.vault.id);
  const handle = useHandleState(useDocHandle(fileId));
  const folder = dirname(path);
  const lock = usePathLock(path);
  const ro = !perms.write || handle?.readOnly || lock.write || handle?.unavailable;
  const isProtectedHere = lock.applying.some((p) => p.path === path);
  const vaultTags = useVaultTags();
  const isBase = extname(path) === 'base';
  const baseSource = useWorkspace((s) => !!s.baseSource[path]);
  const addTagHere = async () => {
    if (!handle) return;
    const tag = await promptTag(vaultTags);
    if (tag) editFrontmatter(handle.text, (d) => addTag(d, tag));
  };
  const addPropertyHere = async () => {
    if (!handle) return;
    const name = await prompt({ title: t('Eigenschaft hinzufügen'), label: t('Name'), okLabel: t('Hinzufügen') });
    if (name) editFrontmatter(handle.text, (d) => !d.has(name) && setProperty(d, name, null));
  };

  const more = (e: React.MouseEvent) =>
    openMenu(e, [
      ...(isMarkdown(path) && !ro
        ? [
            { label: t('Tag hinzufügen'), icon: <Tag size={15} />, onClick: () => void addTagHere() },
            { label: t('Eigenschaft hinzufügen'), icon: <ListPlus size={15} />, onClick: () => void addPropertyHere() },
            editorViews.has(path) && {
              label: t('Eigenschaften als Quelltext umschalten'),
              icon: <Code2 size={15} />,
              onClick: () => {
                const v = editorViews.get(path);
                if (v) v.dispatch({ effects: setFrontmatterSource.of(!(v.dom.dataset.fmSource === '1')) });
                if (v) v.dom.dataset.fmSource = v.dom.dataset.fmSource === '1' ? '0' : '1';
              },
            },
            // Tags and a title by the AI (2.19, K5): not for a read-protected note.
            ...suggestMenu(store, path),
            'separator' as const,
          ]
        : []),
      // Reading the note aloud (2.19, K8).
      ...(isMarkdown(path) && !lock.read ? readNoteAloudMenu(store, path) : []),
      ...(isMarkdown(path)
        ? [
            { label: t('Versionsverlauf'), icon: <History size={15} />, onClick: () => store.getState().setModal('history', path) },
            { label: t('Exportieren …'), icon: <Share2 size={15} />, onClick: () => store.getState().setModal('export', path) },
          ]
        : [{ label: t('Herunterladen'), icon: <Download size={15} />, onClick: () => download(api.rawPath(vaultId, path) + '&download=1').catch(toastError) }]),
      // Path, internal link and app link, like in the file tree and on tabs (Q-81).
      copyLinkMenu(store, path),
      // Bookmark of the note (2.19, like Obsidian's "Bookmark" in the note menu).
      bookmarkMenuEntry(store, { type: 'file', path }),
      perms.settings && isTextFile(path) && !isProtectedHere && { label: t('Kennwortschutz …'), icon: <Lock size={15} />, onClick: () => store.getState().setModal('protect', path) },
      lock.applying.length > 0 && lock.write && { label: t('Entsperren'), icon: <LockOpen size={15} />, onClick: () => void store.getState().unlock(path) },
      lock.applying.length > 0 && !lock.write && { label: t('Wieder sperren'), icon: <Lock size={15} />, onClick: () => void store.getState().lockAgain() },
      ...(perms.write
        ? [
            'separator' as const,
            { label: t('Umbenennen'), icon: <Edit3 size={15} />, disabled: lock.write, onClick: () => store.getState().rename(path) },
            // Only text files can be duplicated (same rule as the file tree).
            isTextFile(path) && { label: t('Duplizieren'), icon: <Copy size={15} />, disabled: lock.read, onClick: () => void store.getState().duplicate(path) },
            { label: t('Löschen'), icon: <Trash2 size={15} />, danger: true, disabled: lock.write, onClick: () => store.getState().remove(path) },
          ]
        : []),
    ]);

  return (
    <div className="view-header">
      <NavButtons />
      <div className="breadcrumbs">
        {folder && <span>{folder.replace(/\//g, ' / ')} / </span>}
        <InlineRename key={path} path={path} className="current" />
      </div>
      {handle?.unavailable && !handle.error && <span className="error-text" title={t('Noch nicht geladen – offline nicht verfügbar')}>{t('Noch nicht geladen – offline nicht verfügbar')}</span>}
      {/* A short hint; the sentence is its tooltip and opens as a notice (Q-180). */}
      {handle?.saveError && !handle.error && <SaveErrorBadge message={handle.saveError} iconOnlyOnPhones />}
      {handle && !handle.synced && !handle.error && !handle.unavailable && (
        <span className="faint row view-sync" style={{ gap: 4, fontSize: 12 }} title={t('Synchronisiere')}>
          <RefreshCw size={12} className="spin" /> {t('Synchronisiere …')}
        </span>
      )}
      {handle?.error && <span className="error-text" title={handle.error}>{handle.error}</span>}
      <LockIndicator path={path} />
      {ro && !lock.write && !handle?.unavailable && isTextFile(path) && (
        <span className="readonly-banner" title={t('Du hast in diesem Vault nur Lesezugriff')}>
          <Lock size={12} /> {t('Nur lesen')}
        </span>
      )}
      {isMarkdown(path) && !ro && (
        <button className="icon-btn" onClick={() => void addTagHere()} title={t('Tag hinzufügen')} aria-label={t('Tag hinzufügen')}>
          <Tag size={16} />
        </button>
      )}
      {isBase && (
        <button className="icon-btn" onClick={() => store.getState().toggleBaseSource(path)} title={baseSource ? t('Base-Ansicht') : t('YAML-Quelltext')} aria-label={baseSource ? t('Base-Ansicht') : t('Quelltext')} aria-pressed={baseSource}>
          {baseSource ? <Table2 size={16} /> : <Code2 size={16} />}
        </button>
      )}
      {isMarkdown(path) &&
        !ro &&
        (readMode ? (
          <button className="icon-btn" onClick={() => store.getState().toggleReadMode(path)} title={withHotkey(t('Bearbeiten'), modeKey)} aria-label={t('Bearbeiten')}>
            <Pencil size={16} />
          </button>
        ) : (
          <button className="icon-btn" onClick={() => store.getState().toggleReadMode(path)} title={withHotkey(t('Leseansicht'), modeKey)} aria-label={t('Leseansicht')}>
            <BookOpen size={16} />
          </button>
        ))}
      {aiOn && (
        <button className={`icon-btn ${aiOpen ? 'active' : ''}`} onClick={toggleAiPanel} title={withHotkey(t('Ask AI'), aiKey)} aria-label={t('Ask AI')} aria-pressed={aiOpen}>
          <Sparkles size={16} />
        </button>
      )}
      <button className="icon-btn" onClick={more} aria-label={t('Weitere Aktionen')}>
        <MoreHorizontal size={17} />
      </button>
    </div>
  );
}

/* ------------------------------------------------------------------ */

// The "New" popover of a base edits the new note with the same editor.
registerNoteEditor(EditorPane);

function EditorPane({ path, fileId }: { path: string; fileId: string }) {
  const store = useWorkspaceStore();
  const hostRef = useRef<HTMLDivElement>(null);
  const handle = useDocHandle(fileId)!;
  const perms = useWorkspace((s) => s.perms);
  const scrollTarget = useWorkspace((s) => s.scrollTarget);
  const viewRef = useRef<EditorView | null>(null);
  const pathRef = useRef(path);
  pathRef.current = path;
  // Renamed or moved elsewhere (same file, key = file id): the editor stays – cursor, selection, scroll and undo
  // too –, only what shows or uses the path follows (Q-103).
  const livePath = useRef<LivePath | null>(null);
  livePath.current ??= createLivePath(path);
  const isMd = isMarkdown(path);
  const tagsRef = useRef<string[]>([]);
  const [shown, titleShown] = useEditorShown(handle, isMd);

  useEffect(() => {
    api
      .tags(store.getState().vault.id)
      .then((t) => (tagsRef.current = t.map((x) => x.tag)))
      .catch(() => {});
  }, [store]);

  useEffect(() => {
    const collab = new Compartment();
    const ro = new Compartment();
    /** Live preview + widgets (mode "Live-Vorschau") or plain source. */
    const mode = new Compartment();
    const vim = new Compartment();
    const undoManager: Y.UndoManager = ((handle as any).undoManager ??= new Y.UndoManager(handle.text));
    // Not loaded yet and offline: read-only until the first sync (Q-71 d).
    const isReadOnly = () => !store.getState().perms.write || handle.readOnly || handle.unavailable;
    const roExt = () => [EditorState.readOnly.of(isReadOnly()), EditorView.editable.of(!isReadOnly())];
    const s = store.getState();
    const notifyChange = debounce(() => {
      publishDocInfo(handle.text.toString());
      store.getState().bumpContent();
    }, 600);
    // Words of the selection in the status bar (Q-78), a moment after the selection settles.
    const notifySelection = debounce(() => {
      if (viewRef.current === view) publishSelection(selectedText(view.state));
    }, 150);
    // Table of contents (vault setting "automatisch aktualisieren"): only notes that already have one.
    const updateToc = debounce(() => {
      const toc = store.getState().vaultSettings.toc;
      if (!toc.autoUpdate || isReadOnly() || viewRef.current !== view) return;
      const text = view.state.doc.toString();
      if (!hasToc(text)) return;
      const next = withToc(text, toc, false);
      if (next === null) return;
      view.dispatch({ changes: opsToChanges(textDiffOps(text, next)), userEvent: 'input.toc', annotations: autoToc.of(true) });
    }, 800);
    const markdownMode = () => {
      if (!isMd || settingsNow().editor.mode === 'source') return [];
      return [
        livePreview({
          resolveImage: (t) => {
            const p = store.getState().resolver(t, pathRef.current);
            return p ? s.assets.get(p) : null;
          },
          linkExists: (t) => !!store.getState().resolver(t, pathRef.current),
          resolvePath: (t) => store.getState().resolver(t, pathRef.current),
          isVaultLink,
          onHighlightSwatch: (v, from, anchor) => !isReadOnly() && openHighlightPicker(v, from, anchor),
        }),
        // Formulas and Mermaid diagrams rendered outside the cursor (2.19).
        mathPreview(),
        blockWidgets({
          propertiesMode: () => settingsNow().editor.properties,
          // Tables render like the reading view: links resolve and stay in the app, images load (Q-14).
          renderTable: (md) => renderMarkdown(md, vaultRenderOptions(store, pathRef.current)),
          onOpenLink: (target, o) => void store.getState().followLink(target, { ...o, from: pathRef.current }),
          onOpenUrl: openUrl,
          onTagClick: (tag) => store.getState().setModal('search', `tag:${tag}`),
          // Table cells, row and column handles (2.24): the app's context menu.
          openMenu: (e, items) => openMenu(e, items),
          // Column widths (2.32): the vault's .vault/tables.json, the same for every member.
          tableWidths: noteTableWidths(store, () => pathRef.current),
          mountProperties: (dom, v) =>
            mountReact(
              store,
              dom,
              <LiveProperties
                fileId={fileId}
                source={livePath.current!}
                onShowSource={() => {
                  v.dom.dataset.fmSource = '1';
                  v.dispatch({ effects: setFrontmatterSource.of(true) });
                }}
              />,
            ),
          mountBase: (dom, spec) => mountReact(store, dom, <EmbeddedBase notePath={pathRef.current} {...spec} text={handle.text} readOnly={isReadOnly()} />),
          // Embedded notes like the reading view (cache per workspace, Q-13); a loaded text redraws them.
          renderEmbed: (md) => renderMarkdown(md, vaultRenderOptions(store, pathRef.current, readEmbed)),
          isNote: (target) => {
            const p = store.getState().resolver(target, pathRef.current);
            return !!p && isMarkdown(p);
          },
          // ```vault-ui / ```vault-app as cards; the state goes back into the block (2.20).
          mountView: (dom, block, control) => mountViewBlock(store, dom, block, control, { text: handle.text, writable: () => !isReadOnly(), path: () => pathRef.current }),
        }),
        // A web link alone on a line as a card (2.24; the user's setting and the admin's switch).
        settingsNow().editor.linkPreviews ? linkCards({ mount: (dom, spec, control) => mountLinkCard(dom, spec, { edit: control.edit, plain: control.plain ?? undefined }), enabled: linkCardsOn }) : [],
      ];
    };
    // Embedded notes are rendered anew only when they may look different (M1): a text loaded, an embedded note changed.
    const readEmbed = embedNoteReader(store, noteEmbedSource(store), () => {
      if (viewRef.current === view) view.dispatch({ effects: refreshEmbeds.of({}) });
    });
    // Like the reading view: links into the vault ([x](Ziel%20neu.md#Teil), obsidian://open) stay in the app, the
    // rest goes outside (http/mailto only).
    const openUrl = (url: string) => {
      if (url.startsWith('obsidian://open')) return void store.getState().followLink(url, { from: pathRef.current });
      const inVault = vaultHref(url);
      if (inVault) return void store.getState().followLink(inVault.target, { heading: inVault.heading, from: pathRef.current });
      openExternal(url);
    };
    const label = new Compartment();
    const labelExt = (p: string) => EditorView.contentAttributes.of({ 'aria-label': `Editor: ${noteTitle(p)}`, autocapitalize: 'sentences' });
    // Writing suggestions (2.19, K9): personal setting, never in a protected note; the server checks again. Always in
    // place for notes (the setting and Ask AI may load after the editor): `enabled` asks at every pause.
    const ghostExt = () =>
      isMd
        ? ghostText({
            fetch: (before, signal) => fetchGhost(store.getState().vault.id, pathRef.current, before, signal),
            delay: () => settingsNow().editor.ghostDelay,
            enabled: () => !isReadOnly() && ghostWanted() && !ghostBlocked(store.getState(), pathRef.current),
          })
        : [];
    const toolbar = new Compartment();
    const toolbarExt = () =>
      isMd && settingsNow().editor.selectionToolbar ? selectionToolbar((v) => (isReadOnly() ? null : buildSelectionToolbar(v, aiActionsFor(store.getState(), pathRef.current) ? () => pathRef.current : null))) : [];

    // The names of the other vaults for the [[ completion and the names of links into them (redrawn once known).
    void vaultList(1_000).catch(() => {});
    const view = new EditorView({
      parent: hostRef.current!,
      state: EditorState.create({
        doc: handle.text.toString(),
        extensions: [
          markdownEditor({
            history: false,
            getFiles: () => store.getState().files,
            vaultId: store.getState().vault.id,
            getVaults: () => otherVaultNames(store.getState().vault.id),
            getVaultFiles: vaultFiles,
            getTags: () => tagsRef.current,
            // Aliases, headings and blocks for [[ (2.19, Q-37).
            ...linkSuggestions(store, () => pathRef.current, () => viewRef.current),
            onOpenLink: (target, o) => void store.getState().followLink(target, { ...o, from: pathRef.current }),
            onOpenUrl: openUrl,
            onTagClick: (tag) => store.getState().setModal('search', `tag:${tag}`),
            onFiles: async (files) => {
              if (isReadOnly()) return [];
              return store.getState().upload(files, '', { notePath: pathRef.current });
            },
            // Note switched during an upload: the links still go into this note, at the remembered place (Q-135).
            onUploadStart: (_v, _from, to) => {
              // The vault's sync of now: a later one (vault switched) never gets this release.
              const sync = store.getState().sync;
              return uploadAnchor(
                {
                  acquire: () => sync.acquire(fileId),
                  release: () => sync.release(fileId),
                  // Renamed or deleted after the editor closed: by the file id.
                  path: () => [...store.getState().entries.values()].find((e) => e.id === fileId)?.path ?? pathRef.current,
                  canWrite: (p) => store.getState().entries.get(p)?.id === fileId && store.getState().perms.write && !store.getState().lockOf(p).write,
                  copy: copyText,
                },
                to,
              );
            },
            // New links in the vault's link format; a just uploaded file is not in the tree yet, but counts for ambiguity.
            linkFor: (p, embed) => {
              const st = store.getState();
              const { linkFormat, useWikilinks } = st.vaultSettings.files;
              return fileLink(p, { fromPath: pathRef.current, allPaths: st.files.includes(p) ? st.files : [...st.files, p], linkFormat, useWikilinks, embed });
            },
            placeholder: isReadOnly() ? undefined : t('Beginne zu schreiben …'),
            prefs: editorPrefsOf(settingsNow()),
          }),
          vim.of([]),
          // Inline title above the text (hidden by CSS when turned off in the settings).
          isMd ? topWidget((dom) => mountReact(store, dom, <LiveInlineTitle source={livePath.current!} fileId={fileId} text={handle.text} onShown={titleShown} />)) : [],
          mode.of(markdownMode()),
          toolbar.of(toolbarExt()),
          ghostExt(),
          // Results of the text actions (Ask AI on a selection, 2.15.0).
          aiResult(renderAiResult),
          aiResultWatcher,
          // The guard keeps the editor on the Y.Text when an old offline copy still holds "\r" (Q-156).
          collab.of([yCollab(handle.text, handle.awareness, { undoManager }), yTextGuard(handle.text)]),
          // Undo/redo write the Y.Text past readOnlyGuard: none while read-only (Q-131).
          keymap.of(readOnlySafeHistoryKeymap(yUndoManagerKeymap)),
          readOnlyHistoryInputGuard(),
          // Resizing an image stays its own undo step (Y.UndoManager merges changes within 500 ms).
          resizeUndoBoundary(() => undoManager.stopCapturing()),
          // A table cell edit is one undo step: apart from the typing around it, not split by pauses in the cell.
          // One scope per undo manager: a split view of the same note shares it (EV-05); the automatic table of contents
          // joins the step being captured (EV-06).
          tableUndoGroups({
            scope: undoManager,
            follows: (tr) => tr.annotation(autoToc) === true,
            stop: () => undoManager.stopCapturing(),
            hold: () => {
              if (undoManager.lastChange > 0) undoManager.lastChange = Date.now();
            },
          }),
          ro.of(roExt()),
          EditorView.updateListener.of((u) => {
            if (u.selectionSet) notifySelection();
            if (!u.docChanged) return;
            notifyChange();
            // Own edits only (remote Yjs updates carry no user event; the TOC update itself is skipped).
            if (u.transactions.some((t) => { const ev = t.annotation(Transaction.userEvent); return ev !== undefined && ev !== 'input.toc'; })) {
              updateToc();
              reportEdited(store.getState().vault.id, pathRef.current);
            }
          }),
          label.of(labelExt(pathRef.current)),
          EditorView.domEventHandlers({
            // Mod+click on a picture: the large view (Q-72); a plain click keeps placing the cursor, the grip resizes.
            mousedown(e, v) {
              const img = e.button === 0 && (e.metaKey || e.ctrlKey) ? (e.target as HTMLElement).closest?.('img.cm-embed-image') : null;
              if (!img) return false;
              // Never a second cursor on a picture: a vault picture opens the large view, a web picture its address.
              e.preventDefault();
              if (!viewImageAt(store, v.dom, img as HTMLImageElement, 'img.cm-embed-image') && /^https?:/i.test((img as HTMLImageElement).src)) openExternal((img as HTMLImageElement).src);
              return true;
            },
            // Double click / double tap on a picture (touch has no Mod key): the large view too.
            dblclick(e, v) {
              const img = (e.target as HTMLElement).closest?.('img.cm-embed-image');
              if (!img || !viewImageAt(store, v.dom, img as HTMLImageElement, 'img.cm-embed-image')) return false;
              e.preventDefault();
              return true;
            },
            contextmenu(e, v) {
              // Keep the native menu on touch devices (text selection handles, spell check).
              if ((e as PointerEvent).pointerType === 'touch') return false;
              const pos = v.posAtCoords({ x: e.clientX, y: e.clientY });
              // Right-click outside the selection moves the cursor there (like Obsidian) – not on a picture: the cursor
              // in its link would show the source instead (Q-72).
              const onImage = !!(e.target as HTMLElement).closest?.('img.cm-embed-image');
              if (!onImage && pos !== null && !v.state.selection.ranges.some((r) => pos >= r.from && pos <= r.to)) v.dispatch({ selection: { anchor: pos } });
              openMenu(e, editorMenu({ store, view: v, path: pathRef.current, readOnly: isReadOnly(), target: e.target as HTMLElement, undoManager }));
              return true;
            },
          }),
        ],
      }),
    });
    viewRef.current = view;
    vimUndo.set(view, undoManager);
    // Registered under the current path, moved along when the note is renamed.
    let registered = pathRef.current;
    editorViews.set(registered, view);
    const unsubPath = livePath.current!.subscribe(() => {
      const next = livePath.current!.get();
      if (editorViews.get(registered) === view) editorViews.delete(registered);
      registered = next;
      editorViews.set(next, view);
      view.dispatch({ effects: [label.reconfigure(labelExt(next)), refreshLivePreview.of(null)] });
    });
    publishDocInfo(handle.text.toString());
    publishSelection(selectedText(view.state));

    // Later remote/initial content arrives through yCollab's Y.Text observer; never overwrite the view manually.
    let lastProvider = handle.provider;
    let lastReadOnly = handle.readOnly;
    const unsub = handle.subscribe(() => {
      // Scope changed (unlock expired, protection added, role changed) → refresh lock state.
      if (handle.readOnly !== lastReadOnly) {
        lastReadOnly = handle.readOnly;
        void store.getState().loadProtections();
      }
      const effects = [ro.reconfigure(roExt())];
      if (handle.provider !== lastProvider) {
        lastProvider = handle.provider;
        effects.push(collab.reconfigure([yCollab(handle.text, handle.awareness, { undoManager }), yTextGuard(handle.text)]));
      }
      view.dispatch({ effects });
      publishDocInfo(handle.text.toString());
    });
    // Links into a vault that became known (made meanwhile) show their names.
    const unsubNames = onVaultNames(() => view.dispatch({ effects: refreshLivePreview.of(null) }));
    const unsubStore = store.subscribe((st, prev) => {
      if (st.perms !== prev.perms) view.dispatch({ effects: ro.reconfigure(roExt()) });
      // Re-render images that finished loading / links whose target was created or protections changed (not on local typing pauses, R7-N09).
      if (st.assetVersion !== prev.assetVersion || st.files !== prev.files || st.protections !== prev.protections) view.dispatch({ effects: refreshLivePreview.of(null) });
      // Embedded notes: a lock changed – no clear text kept, all drawn anew (K2); else only when one of them changed.
      if (st.protections !== prev.protections) {
        forgetLockedEmbeds(store, (p) => store.getState().lockOf(p).read);
        readEmbed.stale();
        view.dispatch({ effects: refreshEmbeds.of({ purge: true }) });
      } else if (st.entries !== prev.entries && readEmbed.stale()) view.dispatch({ effects: refreshEmbeds.of({}) });
    });
    // A new note starts in its title; after Tab or Enter there the text takes the focus (also on phones).
    if (takeBodyFocus(pathRef.current)) {
      view.focus();
      view.dispatch({ selection: { anchor: 0 } });
    } else if (!isReadOnly() && window.matchMedia('(min-width: 821px)').matches && !titleEditPending(pathRef.current) && mayAutofocus(document)) view.focus();

    // Personal settings changed (also from another device after reload) → reconfigure in place.
    let vimOn = false;
    const applyVim = (on: boolean) => {
      if (on === vimOn) return;
      vimOn = on;
      if (!on) return view.dispatch({ effects: vim.reconfigure([]) });
      void loadVim().then((m) => {
        if (vimOn && viewRef.current === view) view.dispatch({ effects: vim.reconfigure(Prec.highest(m.vim())) });
      });
    };
    applyVim(settingsNow().editor.vim);
    const unsubSettings = useSettings.subscribe((st, prev) => {
      const a = st.settings;
      const b = prev.settings;
      const effects = [];
      if (JSON.stringify(editorPrefsOf(a)) !== JSON.stringify(editorPrefsOf(b))) effects.push(editorPrefs.reconfigure(prefsExtension(editorPrefsOf(a))));
      if (a.editor.mode !== b.editor.mode || a.editor.properties !== b.editor.properties || a.editor.linkPreviews !== b.editor.linkPreviews) effects.push(mode.reconfigure(markdownMode()));
      if (a.editor.selectionToolbar !== b.editor.selectionToolbar || a.editor.aiActions !== b.editor.aiActions) effects.push(toolbar.reconfigure(toolbarExt()));
      if (effects.length) view.dispatch({ effects });
      applyVim(a.editor.vim);
      if (a.wordStats.countCode !== b.wordStats.countCode || a.wordStats.countFrontmatter !== b.wordStats.countFrontmatter) publishDocInfo(handle.text.toString());
    });

    return () => {
      notifyChange.cancel();
      notifySelection.cancel();
      // The selection goes with the editor (reading view, other note).
      if (viewRef.current === view) publishSelection('');
      updateToc.cancel();
      unsubSettings();
      unsub();
      unsubStore();
      unsubNames();
      unsubPath();
      view.destroy();
      if (editorViews.get(registered) === view) editorViews.delete(registered);
      viewRef.current = null;
    };
    // Not on a mere path change (rename, Q-103) – only another file type needs another editor.
  }, [handle, store, isMd]);

  // The path follows a rename into the running editor.
  useEffect(() => livePath.current!.set(path), [path]);

  // Continue where the user was (vault reopened, tab switched back): once the text is there, unless a jump is asked
  // for. The spot is kept while scrolling and when the note is left.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const vaultId = store.getState().vault.id;
    const spot = jumpPending(store.getState().scrollTarget, pathRef.current) ? null : recallSpot(vaultId, pathRef.current);
    let restored = !spot?.line;
    const restore = () => {
      if (restored || !spot?.line || viewRef.current !== view) return;
      const doc = view.state.doc;
      // The text arrives with the sync: wait until it is long enough (or complete).
      if (doc.lines < spot.line && !handle.synced) return;
      restored = true;
      const line = doc.line(Math.min(spot.line, doc.lines));
      const anchor = spot.anchor ?? -1;
      const head = spot.head ?? anchor;
      const selection = anchor >= 0 && anchor <= doc.length && head <= doc.length ? { anchor, head } : undefined;
      // Scrolled into its top block as far as before (2.26, T2) – like CodeMirror's own scrollSnapshot.
      const px = spot.px ?? 0;
      const at = () => snapshotAt(view, line.from, px);
      view.dispatch({ selection, effects: at() });
      // Blocks drawn later (pictures, embeds, cards, properties) change heights after this: the place is set again on
      // each change of the content's size, until the user moves here or 1.5 s passed.
      const started = Date.now();
      const again = new ResizeObserver(() => {
        if (armed || Date.now() - started > 1500 || viewRef.current !== view) return stop();
        requestAnimationFrame(() => {
          if (!armed && viewRef.current === view) view.dispatch({ effects: at() });
        });
      });
      // Someone else scrolled the editor meanwhile (a jump, a script, a link scrolled into view): the place is theirs,
      // nothing is set again. Heights settling move the line by a block at most – far away (beyond half a screen)
      // means elsewhere. Read in the scroll event itself: a frame later the next resize has already set it back.
      const onScroll = () => {
        if (armed || viewRef.current !== view) return;
        const box = view.scrollDOM.getBoundingClientRect();
        const block = view.lineBlockAt(line.from);
        const top = view.documentTop + block.top;
        const slack = box.height / 2;
        if (top > box.bottom + slack || top + block.height < box.top - slack) armed = true;
      };
      const stop = () => {
        again.disconnect();
        view.scrollDOM.removeEventListener('scroll', onScroll);
      };
      again.observe(view.contentDOM);
      // Listened to after the first application has scrolled (two frames on).
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (viewRef.current === view && !armed) view.scrollDOM.addEventListener('scroll', onScroll, { passive: true });
        }),
      );
      stopAgain = stop;
      setTimeout(stop, 1600);
    };
    let stopAgain = () => {};
    // Read while the view lives (the editor is destroyed before this effect's cleanup runs), written a moment later.
    let last: { line: number; px: number; anchor: number; head: number } | null = null;
    // Under the path the note has when the spot is written (renamed meanwhile: the new one).
    const write = () => {
      if (last) rememberSpot(vaultId, pathRef.current, last);
    };
    const writeSoon = debounce(write, 250);
    // 2.26 (T2): the spot is written only after the user moved here (wheel, keys, pointer, touch) – the scroll events
    // of the restore itself (and of heights measured afterwards) wrote it again each time a little off, so every
    // "Zurück" or reopening drifted further. Without a spot to continue at, everything counts from the start.
    let armed = !spot?.line;
    const arm = () => {
      armed = true;
    };
    const capture = () => {
      if (!restored || !armed || viewRef.current !== view) return;
      const box = view.scrollDOM.getBoundingClientRect();
      // CodeMirror's own anchor (the block at the top and how far it is scrolled out), 2.26 (T2).
      const snap = view.scrollSnapshot().value as unknown as { range: { head: number }; yMargin: number };
      const sel = view.state.selection.main;
      last = { line: view.state.doc.lineAt(snap.range.head).number, px: Math.round(-snap.yMargin), anchor: sel.anchor, head: sel.head };
      writeSoon();
    };
    restore();
    const onText = () => restore();
    handle.text.observe(onText);
    const unsub = handle.subscribe(restore);
    const events = ['scroll', 'keyup', 'pointerup'] as const;
    const arming = ['wheel', 'keydown', 'pointerdown', 'touchstart'] as const;
    for (const ev of arming) view.dom.addEventListener(ev, arm, { passive: true, capture: true });
    view.scrollDOM.addEventListener('scroll', capture, { passive: true });
    view.dom.addEventListener('keyup', capture);
    view.dom.addEventListener('pointerup', capture);
    return () => {
      writeSoon.cancel();
      write();
      stopAgain();
      handle.text.unobserve(onText);
      unsub();
      for (const ev of arming) view.dom.removeEventListener(ev, arm, { capture: true });
      view.scrollDOM.removeEventListener('scroll', capture);
      for (const ev of events.slice(1)) view.dom.removeEventListener(ev, capture);
    };
    // Bound to the editor (isMd: a new one), not to the path (a rename keeps the editor and the spot, Q-103).
  }, [handle, store, isMd]);

  // Jump to a search hit: select it once the note's text is there (a freshly opened note syncs first).
  useEffect(() => {
    const view = viewRef.current;
    const find = scrollTarget?.path === path && !jumpMade(scrollTarget.nonce) ? scrollTarget.find : undefined;
    if (!view || !find) return;
    const nonce = scrollTarget!.nonce;
    let done = false;
    const attempt = () => {
      if (done || viewRef.current !== view) return;
      const hit = findMatch(view.state.doc.toString(), find);
      if (!hit && !handle.synced) return;
      done = true;
      markJumpMade(nonce);
      if (!hit) return;
      view.dispatch({ selection: { anchor: hit.from, head: hit.to }, effects: EditorView.scrollIntoView(hit.from, { y: 'center' }) });
      // The keyboard continues right there.
      view.focus();
    };
    attempt();
    if (done) return;
    // The editor takes over remote text asynchronously: try again after the document changed or synced.
    const retry = () => setTimeout(attempt, 0);
    handle.text.observe(retry);
    const unsub = handle.subscribe(retry);
    const giveUp = setTimeout(() => (done = true), 15_000);
    return () => {
      done = true;
      handle.text.unobserve(retry);
      unsub();
      clearTimeout(giveUp);
    };
  }, [scrollTarget, path, handle]);

  // Jump to heading / block (^id) / line – like the search jump once the text is there (a freshly opened note syncs
  // first, Q-33).
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !scrollTarget || scrollTarget.path !== path || scrollTarget.find || jumpMade(scrollTarget.nonce)) return;
    const target = scrollTarget;
    return retryJump(handle, () => {
      if (viewRef.current !== view) return true;
      if (jumpMade(target.nonce)) return true;
      const doc = view.state.doc;
      let pos: number | null = null;
      if (target.line !== undefined) {
        if (doc.lines <= target.line && !handle.synced) return false;
        pos = doc.line(Math.min(Math.max(1, target.line + 1), doc.lines)).from;
      } else if (target.heading) {
        const line = findSubpathLine(doc.toString(), target.heading);
        if (line === null && !handle.synced) return false;
        pos = line === null ? null : doc.line(line + 1).from;
      }
      if (pos !== null) view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'start', yMargin: 40 }) });
      markJumpMade(target.nonce);
      return true;
    });
  }, [scrollTarget, path, handle]);

  void perms;
  return <div className="editor-host" ref={hostRef} data-loading={shown ? undefined : ''} />;
}

/**
 * A scroll snapshot of CodeMirror at `pos` (2.26, T2): the block of `pos` scrolled out by `px` at the top – measured
 * from the block's top, not from the cursor's rectangle (cards and tables have margins: `scrollIntoView` landed 8 px
 * off). CodeMirror keeps snapshots exact while heights are measured; there is no public constructor, so the snapshot
 * of the moment is copied with another position.
 */
function snapshotAt(view: EditorView, pos: number, px: number) {
  const snap = view.scrollSnapshot();
  const v = snap.value as unknown as { constructor: new (...a: unknown[]) => unknown; xMargin: number };
  return (snap as unknown as { type: { of: (x: unknown) => typeof snap } }).type.of(new v.constructor(EditorSelection.cursor(pos), 'start', 'start', -px, v.xMargin, true));
}

/**
 * Whether an editor may be seen (BV-06b): once the note's text is there (offline copy or server; synced, failed or not
 * available offline count too) and its inline title is drawn. Before, the empty editor showed "Beginne zu schreiben …",
 * then the title (+48 px) and the text with its properties (+130 px) pushed everything down within ~50 ms. A note that
 * takes long shows after 3 s anyway.
 */
function useEditorShown(handle: DocHandle, withTitle: boolean): [boolean, () => void] {
  useHandleState(handle);
  const [hasText, setHasText] = useState(() => handle.text.length > 0);
  const [titleIn, setTitleIn] = useState(!withTitle);
  const [late, setLate] = useState(false);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (hasText) return;
    const check = () => handle.text.length > 0 && setHasText(true);
    handle.text.observe(check);
    check();
    return () => handle.text.unobserve(check);
  }, [handle, hasText]);
  useEffect(() => {
    const id = setTimeout(() => setLate(true), 3000);
    return () => clearTimeout(id);
  }, [handle]);
  const loaded = hasText || handle.synced || !!handle.error || handle.unavailable;
  useEffect(() => {
    if (shown || !((loaded && titleIn) || late)) return;
    // One frame later: the widgets React draws into the editor (properties) are in by then.
    const id = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(id);
  }, [shown, loaded, titleIn, late]);
  const titleShown = useMemo(() => () => setTitleIn(true), []);
  // Before the first paint: the status bar must not show "0 Wörter" for a frame.
  useLayoutEffect(() => {
    setDocInfo({ ...activeDocInfo.snapshot, pending: !shown });
    return () => setDocInfo({ ...activeDocInfo.snapshot, pending: false });
  }, [shown]);
  return [shown, titleShown];
}

/* ------------------------------------------------------------------ */

/** A .base file: the interactive base, or its YAML in the editor. */
function BaseFileView({ path, fileId }: { path: string; fileId: string }) {
  const showSource = useWorkspace((s) => !!s.baseSource[path]);
  const perms = useWorkspace((s) => s.perms);
  const vaultId = useWorkspace((s) => s.vault.id);
  const handle = useHandleState(useDocHandle(fileId))!;
  const text = useLiveText(handle.text);
  useEffect(() => publishDocInfo(''), []);
  if (showSource) return <EditorPane path={path} fileId={fileId} />;
  if (!handle.synced && !text) return <div className="welcome">{t('Base wird geladen …')}</div>;
  const ro = !perms.write || handle.readOnly;
  return (
    <div className="base-file-view">
      <BaseView
        source={text}
        onSourceChange={
          ro
            ? null
            : (next) => {
                const before = handle.text.toString();
                handle.text.doc!.transact(() => applyTextOps(handle.text, textDiffOps(before, next)));
              }
        }
        thisPath={path}
        basePath={path}
        stateKey={`${vaultId}:${path}`}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ */

/**
 * Render options of the reading view: links resolve in the vault and stay in the app, images load from the vault.
 * Also used for the tables of the live preview (Q-14), so links and images there behave the same.
 */
/** Where embedded notes come from: the server, by the file's version in the tree, never while read-locked (Q-13). */
export function noteEmbedSource(store: WorkspaceStore): EmbedSource {
  return {
    readText: (p) => api.readText(store.getState().vault.id, p),
    stamp: (p) => {
      const e = store.getState().entries.get(p);
      return e ? `${e.mtime ?? ''}:${e.size ?? ''}` : null;
    },
    locked: (p) => store.getState().lockOf(p).read,
  };
}

export function vaultRenderOptions(store: WorkspaceStore, path: string, readNote?: (p: string) => string | null): RenderOptions {
  const st = store.getState();
  const vaultId = st.vault.id;
  return {
    isLocked: (p) => st.lockOf(p).read,
    path,
    resolve: st.resolver,
    assetUrl: (p) => st.assets.get(p) ?? '',
    linkHref: (p, target, heading) => (p ? `#/vault/${vaultId}/${encodeURIComponent(p)}` : '#') + (heading && !target ? `#${HEADING_ID_PREFIX}${slugifyHeading(heading)}` : ''),
    tagHref: (tag) => `#tag:${encodeURIComponent(tag)}`,
    isVaultLink,
    readNote,
  };
}

export interface LineBlockPos {
  line: number;
  top: number;
  end: number;
}

/** The rendered blocks with their source lines (renderMarkdown stamps them; tasks carry theirs too). */
function lineBlocks(body: HTMLElement): { el: HTMLElement; line: number }[] {
  const out: { el: HTMLElement; line: number }[] = [];
  body.querySelectorAll<HTMLElement>('[data-line]').forEach((el) => {
    if (el.tagName !== 'LI') out.push({ el, line: Number(el.dataset.line) + 1 });
  });
  return out;
}

/** Where `el` lies in the scroller's content (px from its top). */
const offsetIn = (scroller: HTMLElement, el: HTMLElement) => el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;

/** Pre-computes block positions once per render/resize so scrolling resolves the visible line with zero DOM reflows (R7-N03). */
function measureLineBlocks(scroller: HTMLElement, body: HTMLElement): LineBlockPos[] {
  const blocks = lineBlocks(body);
  if (!blocks.length) return [];
  const scTop = scroller.getBoundingClientRect().top - scroller.scrollTop;
  const raw = blocks.map(({ el, line }) => ({
    el,
    line,
    top: el.getBoundingClientRect().top - scTop,
  }));
  const out: LineBlockPos[] = [];
  for (let i = 0; i < raw.length; i++) {
    const next = raw[i + 1];
    out.push({
      line: raw[i].line,
      top: raw[i].top,
      end: next ? next.top : raw[i].top + raw[i].el.offsetHeight,
    });
  }
  return out;
}

/** O(log N) lookup of the 1-based source line at `scrollTop` from pre-measured block positions (R7-N03). Exported for tests. */
export function lineAtTopCached(blocks: readonly LineBlockPos[], scrollTop: number): number | null {
  if (!blocks.length) return null;
  if (scrollTop <= 1) return 1;
  let lo = 0;
  let hi = blocks.length - 1;
  let idx = blocks.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (blocks[mid].end > scrollTop) {
      idx = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  const cur = blocks[idx];
  const next = blocks[idx + 1];
  if (cur.top >= scrollTop || !next) return cur.line;
  return cur.line + Math.floor(((scrollTop - cur.top) / Math.max(1, cur.end - cur.top)) * (next.line - cur.line));
}

/** The scroll position that puts source line `line` at the top of the reading view (null: no blocks to go by). */
function scrollTopForLine(scroller: HTMLElement, body: HTMLElement, line: number): number | null {
  const blocks = lineBlocks(body);
  if (!blocks.length) return null;
  if (line <= blocks[0].line) return 0;
  let i = blocks.length - 1;
  while (i > 0 && blocks[i].line > line) i--;
  const { el, line: from } = blocks[i];
  const top = offsetIn(scroller, el);
  const next = blocks[i + 1];
  const end = next ? offsetIn(scroller, next.el) : top + el.offsetHeight;
  const share = next ? (line - from) / Math.max(1, next.line - from) : 0;
  return Math.max(0, top + share * (end - top) - 8);
}

export function ReadingView({ path, fileId }: { path: string; fileId: string }) {
  const propertiesMode = useSettings((s) => s.settings.editor.properties);
  // Link cards (2.24): the user's setting, the admin's switch, the note's `linkvorschau: false`.
  const cardsWanted = useSettings((s) => s.settings.editor.linkPreviews);
  const store = useWorkspaceStore();
  const handle = useDocHandle(fileId)!;
  const resolver = useWorkspace((s) => s.resolver);
  const contentVersion = useWorkspace((s) => s.contentVersion);
  const scrollTarget = useWorkspace((s) => s.scrollTarget);
  const assets = useWorkspace((s) => s.assets);
  const vaultId = useWorkspace((s) => s.vault.id);
  const ref = useRef<HTMLDivElement>(null);
  const [text, setText] = useState(handle.text.toString());
  // Like the editor (BV-06b): out of sight until the text is there – the properties pushed the text 169 px down.
  const [shown] = useEditorShown(handle, false);
  const [loaded, setLoaded] = useState(0);
  const entries = useWorkspace((s) => s.entries);
  const protections = useWorkspace((s) => s.protections);
  const canWrite = useWorkspace((s) => s.perms.write) && !handle.readOnly;
  const [embeds, setEmbeds] = useState<{ el: HTMLElement; source?: string; path?: string; view?: string }[]>([]);
  // Cmd/Ctrl+F searches in the note (Q-40).
  const [finding, setFinding] = useState(0);
  useReadingFindOpener(path, () => setFinding((n) => n + 1));

  // The word count follows the text too, not only at mount (Q-119).
  useEffect(
    () =>
      followText(handle, (s) => {
        setText(s);
        publishDocInfo(s);
      }),
    [handle],
  );

  // Names of the user's vaults: links into them ([[Vault:Note]]) are not shown as dangling.
  const [vaultNames, setVaultNames] = useState(0);
  useEffect(() => {
    void vaultList(1_000).then(() => setVaultNames((n) => n + 1), () => {});
    return onVaultNames(() => setVaultNames((n) => n + 1));
  }, []);

  // Embedded notes: cached per workspace and file version, never while read-locked (Q-13).
  const readNote = useMemo(
    () =>
      embedNoteReader(store, noteEmbedSource(store), () => setLoaded((n) => n + 1)),
    [store],
  );
  // Renders again when anything in the vault may change the note's look; the memo reuses the HTML when every answer
  // the render asked for is the same (R2-P03: a 5 MB note took ~3 s per change anywhere in the vault).
  const lastRender = useRef<RenderMemo | null>(null);
  const html = useMemo(
    () => (lastRender.current = memoRender(lastRender.current, text, { ...vaultRenderOptions(store, path, readNote), linkCards: cardsWanted && linkCardsOn() && !linkPreviewsOffIn(text) })).html,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [text, path, resolver, assets, contentVersion, vaultId, vaultNames, entries, protections, loaded, readNote, cardsWanted],
  );
  // Link cards into their placeholders; "Als normalen Link anzeigen" rewrites the line in the note (write access).
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    return hydrateLinkCards(root, {
      plain: canWrite
        ? (el) => {
            const lineNo = Number(el.dataset.line);
            const lines = handle.text.toString().split('\n');
            const next = Number.isInteger(lineNo) && lines[lineNo] !== undefined ? plainLinkLine(lines[lineNo]) : null;
            if (next === null) return;
            const offset = lines.slice(0, lineNo).reduce((n, l) => n + l.length + 1, 0);
            handle.text.doc!.transact(() => {
              handle.text.delete(offset, lines[lineNo].length);
              handle.text.insert(offset, next);
            });
          }
        : undefined,
    });
  }, [html, canWrite, handle]);

  // ```mermaid blocks as diagrams (also in embedded notes; mermaid loads on first use, 2.19).
  useLayoutEffect(() => {
    if (ref.current) renderMermaidIn(ref.current);
  }, [html]);
  // Tables at the width their cells want, scrolling, with the stored column widths (2.32).
  const tableWidths = useWorkspace((s) => s.tables[path]);
  useLayoutEffect(() => {
    if (ref.current) layoutReadingTables(ref.current, (key) => tableWidths?.[key] ?? null);
  }, [html, tableWidths]);
  // ```vault-ui / ```vault-app blocks as cards (2.20); views keep their state in the note.
  const views = useNoteViews(ref, html, handle.text, canWrite, path);

  // Live bases in placeholders; clickable checkboxes (only tasks of this note, not of embedded notes).
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    setEmbeds(
      [...root.querySelectorAll<HTMLElement>('.base-embed')].map((el) => {
        el.replaceChildren();
        return { el, source: el.dataset.base, path: el.dataset.path, view: el.dataset.view };
      }),
    );
    for (const li of root.querySelectorAll<HTMLElement>('li.task-list-item[data-line]')) {
      if (li.closest('.embed-note')) continue;
      const box = li.querySelector<HTMLInputElement>(':scope > input[type=checkbox], :scope > p > input[type=checkbox]');
      if (!box) continue;
      box.disabled = !canWrite;
      li.classList.toggle('can-toggle', canWrite);
      box.setAttribute('aria-label', box.checked ? t('Aufgabe erledigt') : t('Aufgabe offen'));
    }
  }, [html, canWrite]);

  const toggleTask = (li: HTMLElement) => {
    const lineNo = Number(li.dataset.line);
    const content = handle.text.toString();
    const lines = content.split('\n');
    const line = lines[lineNo];
    if (line === undefined) return;
    // Any status character counts as done ([/], [-], like Obsidian): a click opens the task again.
    const m = /^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[)([^\]\n])\]/.exec(line);
    if (!m) return;
    const offset = lines.slice(0, lineNo).reduce((n, l) => n + l.length + 1, 0) + m[1].length;
    handle.text.doc!.transact(() => {
      handle.text.delete(offset, 1);
      handle.text.insert(offset, m[2] === ' ' ? 'x' : ' ');
    });
  };

  // Jump to a heading or block (^id) once it is rendered (the text may still be on its way), once per jump.
  const headingJumped = useRef<number | null>(null);
  useEffect(() => {
    if (!scrollTarget || scrollTarget.path !== path || !scrollTarget.heading || headingJumped.current === scrollTarget.nonce || jumpMade(scrollTarget.nonce)) return;
    const sub = scrollTarget.heading.trim();
    const id = HEADING_ID_PREFIX + (sub.startsWith('^') ? sub : slugifyHeading(sub.split('#').pop() ?? sub));
    // The heading found like in the editor (Q-177: "x y" and "x-y" share an id; "A#B" nested), by its source line;
    // else by its id (headings inside quotes and callouts carry no line).
    const line = sub.startsWith('^') ? null : findSubpathLine(text, sub);
    const last = sub.split('#').pop() ?? sub;
    // Last a link in the slug style of earlier versions (`#teil-12`): the first heading with that former slug (Q-177).
    const el =
      (line !== null ? ref.current?.querySelector(`:is(h1,h2,h3,h4,h5,h6)[data-line="${line}"]`) : null) ??
      ref.current?.querySelector(`#${CSS.escape(id)}`) ??
      (sub.startsWith('^') ? null : [...(ref.current?.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6') ?? [])].find((h) => legacySlug(h.textContent ?? '') === legacySlug(last)));
    if (!el) return;
    headingJumped.current = scrollTarget.nonce;
    markJumpMade(scrollTarget.nonce);
    el.scrollIntoView({ block: 'start' });
  }, [scrollTarget, path, html]);

  // Continue where the user was: at the source line at the top (shared with the editor, so switching between editing
  // and reading keeps the place, 2.13.1), else at the share of the scroll height (older spots).
  const scroller = useRef<HTMLDivElement>(null);
  const lineCache = useRef<LineBlockPos[]>([]);
  const spotDone = useRef(false);
  const armedRef = useRef(false);
  const restoringRef = useRef(false);

  useLayoutEffect(() => {
    const el = scroller.current;
    const body = ref.current;
    if (!el || !body) return;
    lineCache.current = measureLineBlocks(el, body);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (scroller.current && ref.current) lineCache.current = measureLineBlocks(scroller.current, ref.current);
    });
    ro.observe(body);
    return () => ro.disconnect();
  }, [html, loaded]);

  useEffect(() => {
    spotDone.current = false;
    armedRef.current = false;
    restoringRef.current = false;
  }, [vaultId, path]);

  useEffect(() => {
    const el = scroller.current;
    if (!el || spotDone.current || (!text && !handle.synced)) return;
    spotDone.current = true;
    if (jumpPending(store.getState().scrollTarget, path)) {
      armedRef.current = true;
      return;
    }
    const spot = recallSpot(vaultId, path);
    if (!spot || (!spot.line && !spot.share)) {
      armedRef.current = true;
      return;
    }
    let applied = false;
    const applySpot = () => {
      if (armedRef.current || !scroller.current) return;
      applied = true;
      restoringRef.current = true;
      const top = spot.line && ref.current ? scrollTopForLine(el, ref.current, spot.line) : null;
      if (top !== null) el.scrollTop = top;
      else if (spot.share) el.scrollTop = spot.share * Math.max(0, el.scrollHeight - el.clientHeight);
      requestAnimationFrame(() => {
        restoringRef.current = false;
      });
    };
    const rafId = requestAnimationFrame(applySpot);
    // R7-N05: asynchronously sized Mermaid/images/embeds can shift content after mount; re-apply for up to 1.5 s.
    let timer: ReturnType<typeof setTimeout> | null = null;
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && ref.current) {
      const started = Date.now();
      ro = new ResizeObserver(() => {
        if (armedRef.current || Date.now() - started > 1500) {
          ro?.disconnect();
          return;
        }
        requestAnimationFrame(applySpot);
      });
      ro.observe(ref.current);
      timer = setTimeout(() => ro?.disconnect(), 1600);
    }
    return () => {
      cancelAnimationFrame(rafId);
      ro?.disconnect();
      if (timer) clearTimeout(timer);
      // Re-run before the first frame (text arriving right after the first render): restore again, not never.
      if (!applied) spotDone.current = false;
    };
  }, [html, text, handle.synced, path, vaultId, store]);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let lastScroll: { top: number; room: number } | null = null;
    const write = () => {
      if (!lastScroll) return;
      const line = lineAtTopCached(lineCache.current, lastScroll.top);
      rememberSpot(vaultId, path, {
        share: lastScroll.room > 0 ? lastScroll.top / lastScroll.room : 0,
        ...(line !== null ? { line } : {}),
      });
    };
    const writeSoon = debounce(write, 250);
    const arm = () => {
      armedRef.current = true;
    };
    const onScroll = () => {
      if (!spotDone.current || !armedRef.current || restoringRef.current) return;
      lastScroll = { top: el.scrollTop, room: el.scrollHeight - el.clientHeight };
      writeSoon();
    };
    const arming = ['wheel', 'keydown', 'pointerdown', 'touchstart'] as const;
    for (const ev of arming) el.addEventListener(ev, arm, { passive: true, capture: true });
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      for (const ev of arming) el.removeEventListener(ev, arm, true);
      el.removeEventListener('scroll', onScroll);
      writeSoon.cancel();
      write();
    };
  }, [vaultId, path]);

  // Search hit: scroll to the word in the rendered note and highlight it briefly.
  // Pictures are reachable with the keyboard (Tab, then Enter/Space opens the large view, Q-72).
  useEffect(() => {
    for (const img of ref.current?.querySelectorAll<HTMLImageElement>('img.embed-image') ?? []) if (!img.closest('a')) img.tabIndex = 0;
  }, [html]);
  const onImageKey = (e: React.KeyboardEvent) => {
    const img = e.target as HTMLElement;
    if ((e.key !== 'Enter' && e.key !== ' ') || !(img instanceof HTMLImageElement) || !img.matches('img.embed-image') || !ref.current) return;
    if (viewImageAt(store, ref.current, img, 'img.embed-image')) e.preventDefault();
  };
  const jumped = useRef<number | null>(null);
  useEffect(() => {
    if (!scrollTarget || scrollTarget.path !== path || !scrollTarget.find || jumped.current === scrollTarget.nonce || jumpMade(scrollTarget.nonce) || !ref.current || !text) return;
    if (highlightInElement(ref.current, scrollTarget.find)) {
      jumped.current = scrollTarget.nonce;
      markJumpMade(scrollTarget.nonce);
    }
  }, [scrollTarget, path, html, text]);

  const onClick = (e: React.MouseEvent) => {
    const t = e.target as HTMLElement;
    if (t instanceof HTMLInputElement && t.type === 'checkbox') {
      const li = t.closest<HTMLElement>('li.task-list-item[data-line]');
      if (li && canWrite && !li.closest('.embed-note')) {
        e.preventDefault();
        toggleTask(li);
      }
      return;
    }
    const a = (e.target as HTMLElement).closest('a');
    // A picture (not inside a link): the large view with the note's other pictures (Q-72).
    const img = a ? null : t.closest<HTMLImageElement>('img.embed-image');
    if (img && ref.current && viewImageAt(store, ref.current, img, 'img.embed-image')) {
      e.preventDefault();
      return;
    }
    if (!a) return;
    if (a.getAttribute('href')?.startsWith('obsidian://open')) {
      // A link into another vault in Obsidian's form.
      e.preventDefault();
      void store.getState().followLink(a.getAttribute('href')!, { from: path });
    } else if (a.classList.contains('internal-link')) {
      e.preventDefault();
      void store.getState().followLink(a.dataset.href ?? '', { newTab: e.metaKey || e.ctrlKey, heading: a.dataset.heading, from: path });
    } else if (a.classList.contains('tag')) {
      e.preventDefault();
      store.getState().setModal('search', `tag:${a.dataset.tag}`);
    } else if (a.getAttribute('href')?.startsWith('#')) {
      e.preventDefault();
      // Footnotes and other anchors in the note (any text is a valid id, not always a valid selector).
      const id = a.getAttribute('href')!.slice(1);
      let decoded = id;
      try {
        decoded = decodeURIComponent(id);
      } catch {
        /* as written */
      }
      ref.current?.querySelector(`[id="${CSS.escape(decoded)}"]`)?.scrollIntoView();
    } else if (a.href) {
      e.preventDefault();
      openExternal(a.href);
    }
  };

  return (
    <div className="reading-view" ref={scroller} data-loading={shown ? undefined : ''}>
      <div className="inline-title-wrap">
        <NoteSuggestTop fileId={fileId} path={path} text={handle.text} />
        <InlineRename path={path} className="inline-title" />
      </div>
      {propertiesMode !== 'hidden' && (
        <div className="reading-properties">
          <LiveProperties fileId={fileId} source={path} />
        </div>
      )}
      {finding > 0 && (
        <ReadingFind root={ref.current} version={html} focusSignal={finding} onClose={() => setFinding(0)} />
      )}
      {embeds.map((e, i) => createPortal(<EmbeddedBase notePath={path} source={e.source} path={e.path} view={e.view} text={handle.text} readOnly={!canWrite} />, e.el, `embed-${i}`))}
      {views}
      <div
        ref={ref}
        className="markdown-body"
        onClick={onClick}
        onKeyDown={onImageKey}
        onContextMenu={(e) => openMenu(e, readingMenu(store, path, e.target as HTMLElement, store.getState().perms.write))}
        dangerouslySetInnerHTML={{ __html: html || `<p class="faint">${t("Leere Notiz")}</p>` }}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ */

function AttachmentView({ path }: { path: string }) {
  const vaultId = useWorkspace((s) => s.vault.id);
  const assets = useWorkspace((s) => s.assets);
  useWorkspace((s) => s.contentVersion);
  const ext = extname(path);
  const url = assets.get(path);
  return (
    <div className="reading-view">
      <div className="markdown-body" style={{ textAlign: 'center' }}>
        {IMAGE_EXTENSIONS.includes(ext) && url ? (
          <img src={url} alt={path} />
        ) : ext === 'pdf' && url && framablePdf(url) ? (
          // No sandbox attribute: it always blocks the browser's PDF viewer (2.19, H1). The raw route's answer isolates
          // the file (CSP sandbox, type by name, nosniff); blob: addresses of the native apps are never framed – there
          // only "Herunterladen" below.
          <iframe title={path} src={url} style={{ width: '100%', height: '75vh', border: 0, borderRadius: 'var(--radius)', background: 'var(--bg-secondary)' }} />
        ) : ['mp3', 'wav', 'ogg', 'm4a'].includes(ext) && url ? (
          <audio controls src={url} />
        ) : ['mp4', 'webm', 'mov'].includes(ext) && url ? (
          <video controls src={url} style={{ maxWidth: '100%' }} />
        ) : (
          <div className="welcome">
            <FileText size={40} />
            <div>{path}</div>
            {/* A text file larger than the server opens as a note (2.24, V1-03). */}
            {isTextFile(path) && <div className="hint too-large-hint">{t('Zu groß zum Bearbeiten (über 10 MB) – nur zum Herunterladen.')}</div>}
          </div>
        )}
        <div style={{ marginTop: 16 }}>
          <button className="btn" onClick={() => download(api.rawPath(vaultId, path) + '&download=1').catch(toastError)}>
            <Download size={15} /> {t('Herunterladen')}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */

function Welcome() {
  const newKey = useHotkeyLabel('note.new');
  const openKey = useHotkeyLabel('switcher');
  const paletteKey = useHotkeyLabel('palette');
  const store = useWorkspaceStore();
  const perms = useWorkspace((s) => s.perms);
  return (
    <div className="welcome" data-drop-upload="">
      <BookOpen size={44} style={{ opacity: 0.4 }} />
      <div>{t('Keine Datei geöffnet')}</div>
      <div className="actions">
        {perms.write && <button onClick={() => store.getState().createNote()}>{withHotkey(t('Neue Notiz erstellen'), newKey)}</button>}
        <button onClick={() => store.getState().setModal('switcher')}>{withHotkey(t('Datei öffnen'), openKey)}</button>
        {perms.write && <button onClick={() => store.getState().dailyNote()}>{t('Heutige Notiz')}</button>}
        <button onClick={() => store.getState().setModal('palette')}>{withHotkey(t('Befehlspalette'), paletteKey)}</button>
      </div>
    </div>
  );
}

export function useActiveDocInfo() {
  return useSyncExternalStore(
    (cb) => {
      activeDocInfo.listeners.add(cb);
      return () => activeDocInfo.listeners.delete(cb);
    },
    () => activeDocInfo.snapshot,
  );
}
