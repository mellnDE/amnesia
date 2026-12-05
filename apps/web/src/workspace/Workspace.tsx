import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import 'katex/dist/katex.min.css';

const CourseLayout = lazy(() => import('../screens/course/CourseView').then((m) => ({ default: m.CourseLayout })));
import { CourseSkeleton } from '../screens/course/CourseSkeleton';

/** Slide of the AI panel in and out (ms), as `--ai-panel-slide` in the CSS. */
const PANEL_SLIDE_MS = 240;
import { takeJump, usePendingJump } from '../lib/search-jump';
import { ArrowLeft } from 'lucide-react';
import { GalaxyBackground } from '../components/GalaxyBackground';
import { api } from '../lib/connection';
import { navigate } from '../lib/router';
import { toast, useApp } from '../lib/store';
import { VaultSync } from '../lib/sync';
import { watchAccess } from '../lib/access-check';
import { AssetUrls } from '../lib/assets';
import { applyVaultSnippets, useSettings } from '../lib/settings';
import { AppTopbar } from '../components/AppTopbar';
import { createWorkspaceStore, WorkspaceContext, useWorkspace, useWorkspaceStore, type WorkspaceStore } from './store';
import { whenKnown } from './await-path';
import { FileTree, SidebarHeader } from './FileTree';
import { BookmarksPanel, LeftSidebarTabs, useBookmarkSync } from './BookmarksPanel';
import { leftTabsShown, shownLeftTab, useBookmarks, useLeftTab } from './bookmarks';
import { TabBar } from './TabBar';
import { ViewArea } from './ViewArea';
import { RightPanel } from './RightPanel';
import { StatusBar } from './StatusBar';
import { MobileToolbar, Ribbon } from './Ribbon';
import { WorkspaceModals } from './Modals';
import { PagePreviewHost } from './PagePreview';
import { AiPanel } from './AiPanel';
import { closeAiPanel, useAiPanel } from './ai-panel';
import { useShortcuts } from './commands';
import { useUndoOutsideEditor } from './undo-outside';
import { fileDropGuard } from './drop-guard';
import { applyShortcutAction, dropShortcutAction, shortcutPending, shortcutVaultLoading, takeShortcutAction } from './app-shortcuts';
import { ApiError } from '@vault/api-client';
import type { ArchiveLock } from '@vault/shared';
import { ArchiveUnlock } from '../screens/overview/ArchiveUnlock';

import { attachmentFolderFor, isMarkdown, t, tn } from '@vault/shared';
import { ResizeHandle } from '../components/ResizeHandle';
import { pageTitle, protectionMarkers, workspaceTitle } from '../lib/doc-title';
import { SIDEBAR_WIDTHS } from '../lib/sidebar-width';
import { isViewPath, viewTitle } from './view-tabs';

export function Workspace({ vaultId, initialPath, course: courseView = false }: { vaultId: string; initialPath: string | null; course?: boolean | 'path' }) {
  const course = !!courseView;
  const user = useApp((s) => s.user)!;
  const [store, setStore] = useState<WorkspaceStore | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The vault is in the user's locked archive: unlock first. */
  const [archiveLock, setArchiveLock] = useState<ArchiveLock | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let disposed = false;
    let cleanup = () => {};
    // An app shortcut's action waiting for this vault (Q-170): its time limit starts with the loading.
    shortcutVaultLoading(vaultId);
    (async () => {
      try {
        const { vault, permissions } = await api.vault(vaultId);
        if (disposed) return;
        const sync = new VaultSync(vaultId, user);
        const assets = new AssetUrls(vaultId);
        let s: WorkspaceStore;
        s = createWorkspaceStore({ vault, perms: permissions, sync, assets, course });
        let markerSig = '';
        let lastSnippets = '';
        const onSync = () => {
          if (!sync.treeSynced) return;
          const tree = sync.tree();
          s.getState().setTree(tree);
          s.getState().setOrder(sync.fileOrder());
          s.getState().setTables(sync.tableWidths());
          s.getState().setVaultConfig(sync.vaultSettings(), sync.typesVersion());
          const snippets = sync.vaultSnippets();
          const snippetSig = JSON.stringify(snippets);
          if (snippetSig !== lastSnippets) {
            lastSnippets = snippetSig;
            applyVaultSnippets(snippets);
          }
          // Protection markers in the tree changed → refresh this session's lock state.
          const sig = tree
            .filter((e) => e.protection)
            .map((e) => `${e.path}:${e.protection!.id}:${e.protection!.lockRead}`)
            .sort()
            .join('|');
          if (sig !== markerSig) {
            markerSig = sig;
            void s.getState().loadProtections();
          }
        };
        // Unlocks expire after 30 minutes.
        const protTimer = setInterval(() => void s.getState().loadProtections(), 60_000);
        const unsub = sync.subscribe(onSync);
        const unsubAssets = assets.onChange(() => {
          s.getState().bumpAssets();
          s.getState().bumpContent();
        });
        cleanup = () => {
          clearInterval(protTimer);
          unsub();
          unsubAssets();
          applyVaultSnippets([]);
          sync.destroy();
          assets.dispose();
        };
        setStore(s);
        // Wait for the tree, then open the note from the URL.
        const stop = sync.subscribe(() => {
          if (!sync.treeSynced) return;
          stop();
          // 2.26 (T5): a course vault opened from the start page opens as a course ("Bearbeiten" comes with a note).
          if (!course && !initialPath && s.getState().vaultSettings.course.enabled && !takeShortcutPending(vaultId)) {
            navigate({ name: 'course', vaultId, path: null }, true);
            return;
          }
          if (initialPath && (s.getState().entries.has(initialPath) || isViewPath(initialPath))) s.getState().openFile(initialPath, { find: takeJump(vaultId, initialPath), url: 'replace' });
          else if (s.getState().tabs.length) s.getState().setActive(s.getState().active);
          // Came from an app shortcut (#/today, #/new, Q-170): its action runs now that the tree is there.
          const shortcut = takeShortcutAction(vaultId);
          if (shortcut) void applyShortcutAction(s, shortcut);
        });
      } catch (e) {
        if (disposed) return;
        // Not loaded: an app shortcut's action must not run later when the vault is opened by hand (Q-170).
        dropShortcutAction(vaultId);
        if (e instanceof ApiError && e.code === 'archive_locked') {
          const o = await api.overview().catch(() => null);
          setArchiveLock(o?.archiveLock ?? 'password');
          return;
        }
        setError((e as Error).message);
      }
    })();
    return () => {
      disposed = true;
      cleanup();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vaultId, attempt]);

  // Access changed on the server (role changed, removed, vault deleted, archive locked) → re-check via REST. Only
  // 403/404 leave the vault; a locked archive (423) shows the unlock again (loading the vault anew, which runs into
  // archive_locked). A server restart or network error keeps it open (offline) and checks again after the reconnect (Q-67).
  useEffect(() => {
    if (!store) return;
    return watchAccess(store.getState().sync, {
      load: () => api.vault(vaultId),
      current: () => store.getState().perms,
      onLoaded: ({ vault: v, permissions }, changed) => {
        store.setState({ vault: v, perms: permissions });
        if (changed) toast(permissions.write ? t('Deine Rechte wurden aktualisiert') : t('Du hast jetzt nur noch Lesezugriff'), 'info');
      },
      onLost: (why) => {
        if (why === 'archive') {
          setStore(null);
          setAttempt((n) => n + 1);
          return;
        }
        toast(t('Du hast keinen Zugriff mehr auf diesen Vault'), 'error');
        navigate({ name: 'home' });
      },
    });
  }, [store, vaultId]);

  // Follow in-vault deep links (browser back/forward, pasted links) and search hits (also for the open note).
  // Browser back/forward to the neighbour in the tab's history is that step (Q-26).
  const jump = usePendingJump((s) => s.jump);
  useEffect(() => {
    // Before the tree is there, the loader opens the note of the address (above).
    if (!store || !initialPath || !store.getState().sync.treeSynced) return;
    // An address from before a rename means the file under its new name (Q-59); gone files are ignored. One the tree
    // does not know yet (just created, just shared) is followed once it shows up (Q-160).
    return whenKnown(store, initialPath, () => {
      const st = store.getState();
      const find = takeJump(vaultId, initialPath);
      if (st.activePath() !== initialPath || find) st.followUrl(initialPath, find);
    });
  }, [store, initialPath, jump, vaultId]);

  if (archiveLock) {
    return (
      <div className="center-screen with-galaxy" style={{ flexDirection: 'column' }}>
        <GalaxyBackground />
        <ArchiveUnlock
          mode={archiveLock}
          title={t('Vault liegt im gesperrten Archiv')}
          onUnlocked={() => {
            setArchiveLock(null);
            setAttempt((n) => n + 1);
          }}
        />
        <button className="btn ghost" style={{ marginTop: 12, position: 'relative', zIndex: 1 }} onClick={() => navigate({ name: 'home' })}>
          <ArrowLeft size={15} /> {t('Zur Startseite')}
        </button>
      </div>
    );
  }
  if (error) {
    return (
      <div className="center-screen with-galaxy">
        <GalaxyBackground />
        <div className="card">
          <h1>{t('Vault nicht verfügbar')}</h1>
          <p className="sub">{error}</p>
          <button className="btn" onClick={() => navigate({ name: 'home' })}>
            <ArrowLeft size={15} /> {t('Zur Startseite')}
          </button>
        </div>
      </div>
    );
  }
  // 2.27: a course loads in its own frame (no "Öffne Vault …" first).
  if (!store) return course ? <CourseSkeleton /> : <div className="center-screen faint">{t('Öffne Vault …')}</div>;

  return (
    <WorkspaceContext.Provider value={store}>
      {course ? (
        <Suspense fallback={<CourseSkeleton name={store.getState().vault.name} />}>
          <CourseLayout view={courseView === 'path' ? 'path' : 'lessons'} />
        </Suspense>
      ) : (
        <WorkspaceLayout />
      )}
    </WorkspaceContext.Provider>
  );
}

/** An app shortcut (#/today, #/new) waiting for this vault: it needs the workspace, not the course view. */
function takeShortcutPending(vaultId: string): boolean {
  return shortcutPending(vaultId);
}

function WorkspaceLayout() {
  const leftOpen = useWorkspace((s) => s.leftOpen);
  const rightOpen = useWorkspace((s) => s.rightOpen);
  const setLeft = useWorkspace((s) => s.setLeft);
  const setRight = useWorkspace((s) => s.setRight);
  const sync = useWorkspace((s) => s.sync);
  const vault = useWorkspace((s) => s.vault);
  const store = useWorkspaceStore();
  const aiPanel = useAiPanel((s) => s.open);
  // Closing, the panel stays for its slide-out (2.16.0); opened again meanwhile, it simply stays.
  const [panelMounted, setPanelMounted] = useState(aiPanel);
  // While it slides, the editor moves along (only then: a sidebar toggled meanwhile does not animate).
  // Set in the same render as the change, so that the editor's new edge already has its transition.
  const [panelMoving, setPanelMoving] = useState(false);
  const [lastPanel, setLastPanel] = useState(aiPanel);
  if (lastPanel !== aiPanel) {
    setLastPanel(aiPanel);
    setPanelMoving(true);
  }
  useEffect(() => {
    if (!panelMoving) return;
    const still = setTimeout(() => setPanelMoving(false), PANEL_SLIDE_MS + 40);
    return () => clearTimeout(still);
  }, [panelMoving, aiPanel]);
  useEffect(() => {
    if (aiPanel) return setPanelMounted(true);
    const gone = setTimeout(() => setPanelMounted(false), matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : PANEL_SLIDE_MS);
    return () => clearTimeout(gone);
  }, [aiPanel]);
  useShortcuts();
  useUndoOutsideEditor(store);
  // Bookmarks (2.19): the list of this vault, kept current.
  useBookmarkSync();
  const vaultId = useWorkspace((s) => s.vault.id);
  const leftTabsVisible = useBookmarks((s) => leftTabsShown(s, vaultId));
  const leftTab = shownLeftTab(useLeftTab((s) => s.tab), leftTabsVisible);
  // Files dropped outside the file tree and the editor must not make the browser open them (Q-18).
  useEffect(() => {
    const guard = (e: DragEvent) => fileDropGuard({ types: [...(e.dataTransfer?.types ?? [])], defaultPrevented: e.defaultPrevented, target: e.target as Element | null, canWrite: store.getState().perms.write });
    const over = (e: DragEvent) => {
      const g = guard(e);
      if (g === 'leave') return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = g === 'upload' ? 'copy' : 'none';
    };
    const drop = (e: DragEvent) => {
      const g = guard(e);
      if (g === 'leave') return;
      e.preventDefault();
      if (g !== 'upload') return;
      // On "Keine Datei geöffnet": notes into the folder for new notes, everything else where attachments go.
      const st = store.getState();
      const files = [...(e.dataTransfer?.files ?? [])];
      const notes = files.filter((f) => isMarkdown(f.name));
      const others = files.filter((f) => !isMarkdown(f.name));
      void Promise.all([notes.length ? st.upload(notes, st.newNoteFolder()) : [], others.length ? st.upload(others, attachmentFolderFor(st.vaultSettings.files, null)) : []]).then(([a, b]) => {
        const n = a.length + b.length;
        if (n) toast(tn(n, '{n} Datei hochgeladen', '{n} Dateien hochgeladen'), 'success');
      });
    };
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
    };
  }, [store]);
  // The AI panel belongs to the vault it was opened in.
  useEffect(() => closeAiPanel, [vault.id]);

  // "<Notiz> – <Vault> – Vault", only the vault for a protected note (Q-77).
  const activeTitlePath = useWorkspace((s) => s.tabs[s.active]?.path ?? null);
  const protectionsForTitle = useWorkspace((s) => s.protections);
  const entriesForTitle = useWorkspace((s) => s.entries);
  const title = useMemo(
    () =>
      // A view tab (2.19, task overview): its title.
      isViewPath(activeTitlePath) ? pageTitle(viewTitle(activeTitlePath), vault.name) : workspaceTitle(
        vault.name,
        activeTitlePath,
        activeTitlePath ? store.getState().lockOf(activeTitlePath) : null,
        activeTitlePath ? protectionMarkers(entriesForTitle, activeTitlePath) : [],
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [vault.name, activeTitlePath, protectionsForTitle, entriesForTitle],
  );
  useEffect(() => {
    document.title = title;
    return () => {
      document.title = 'Vault';
    };
  }, [title]);

  const showShell = useSettings((s) => s.settings.appearance.showShellInWorkspace);
  return (
    <div className={showShell ? 'shell-page' : 'shell-page is-bare'}>
      {showShell && <AppTopbar contextTitle={vault.name} quiet />}
      <div className="workspace">
      <Ribbon />
      <aside className={`sidebar left ${leftOpen ? 'open' : ''}`}>
        <SidebarHeader />
        {/* "Dateien | Lesezeichen" (2.19, like Obsidian); the tree stays mounted (its open folders, reveal requests). */}
        <LeftSidebarTabs />
        <div className="sidebar-body" id="left-panel-files" {...(leftTabsVisible ? { role: 'tabpanel', 'aria-labelledby': 'left-tab-files' } : {})} hidden={leftTab !== 'files'}>
          <FileTree />
        </div>
        {leftTab === 'bookmarks' && (
          <div className="sidebar-body" role="tabpanel" id="left-panel-bookmarks" aria-labelledby="left-tab-bookmarks">
            <BookmarksPanel />
          </div>
        )}
        <MobileToolbar />
        <ResizeHandle spec={SIDEBAR_WIDTHS.left} side="right" onCollapse={() => setLeft(false)} />
      </aside>
      <main className={`main ${aiPanel ? 'has-ai-panel' : ''} ${aiPanel || panelMounted ? 'with-ai-panel' : ''} ${panelMoving ? 'is-panel-moving' : ''}`}>
        <TabBar />
        <ViewArea />
        <StatusBar />
        {(aiPanel || panelMounted) && <AiPanel closing={!aiPanel} />}
      </main>
      <aside className={`sidebar right ${rightOpen ? 'open' : ''}`}>
        <RightPanel />
        <ResizeHandle spec={SIDEBAR_WIDTHS.right} side="left" onCollapse={() => setRight(false)} />
      </aside>
      <div
        className={`overlay-backdrop ${leftOpen || rightOpen ? 'open' : ''}`}
        onClick={() => {
          setLeft(false);
          setRight(false);
        }}
      />
      <WorkspaceModals />
      {/* Hovering a link shows the note (2.19). */}
      <PagePreviewHost />
      </div>
    </div>
  );
}
