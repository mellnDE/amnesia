import { useEffect, useRef, useState } from 'react';
import 'katex/dist/katex.min.css';
import { BookmarkCheck, Brain, Check, ChevronDown, CircleAlert, Eye, Image as ImageIcon, Folder, Ghost, MessageSquare, MoreHorizontal, PanelLeft, Paperclip, Share2, ShieldCheck, SlidersHorizontal } from 'lucide-react';
import { can, chatMemoryActive, t, WIDGET_CONFIG_DEFAULTS, type AiChatSummary, type AiFolderDTO, type AiFolderRole, type AiModelInfo, type AiSharedFolder, type WidgetConfig } from '@vault/shared';
import { EFFORT_NAMES } from './effort';
import { navigate } from '../../lib/router';
import { relativeTime } from '../../lib/util';
import { fullDateTime, toInstant } from '../../lib/date-format';
import { useApp } from '../../lib/store';
import { useSettings } from '../../lib/settings';
import { NotificationBell } from '../../components/Notifications';
import { Avatar, EmptyState, openMenu } from '../../components/ui';
import { GreetingWidget } from '../overview/Widgets';
import { ChatMessages } from './Message';
import { arenaMenuEntries } from './Arena';
import { JumpDown, useStickToBottom } from './stick';
import { LibraryPage } from './library/LibraryPage';
import { AppsGallery } from './apps/AppsGallery';
import { SchedulesPage } from './schedules/SchedulesPage';
import { Composer, startHandoff, type ComposerHandle } from './Composer';
import { FolderProject } from './FolderKnowledge';
import { AiRail, AiSidebar, chatMenu, folderMenu, HomeButton, SettingsButton, ShareStack, sharedFolderMenu } from './Sidebar';
import { openShareDialog, ShareDialogHost } from './ShareDialog';
import { ReadOnlyComposer, ShareBanner } from './ShareBanner';
import { findFolder, folderRights, folderRole, foreignFolderLine, foreignOwner, isForeign, roleLabel, shareBanner } from './sharing';
import { AiDialogs, openChatSettings, openFolderSettings, openPresets } from './dialogs';
import { PresetButton } from './Presets';
import { ForkBar } from './ForkBar';
import { ModelBadge, sourceText } from './ModelSource';
import { byLastUse, filterByTitle, FOLDER_PREVIEW_MAX } from './sidebar-list';
import { ChatFilesDialog } from './FilesDialog';
import { FilePreviewSlot } from './preview/Slot';
import { usePreview } from './preview/store';
import { LiveOverlay } from './live/LiveOverlay';
import { endLive } from './live/live-client';
import { ask, takeDefaultPreset, chatTitle, currentModel, keepChat, leaveAi, leaveFolder, loadAi, loadShared, openChat, openFolder, connectLive, refreshChat, refreshOnReturn, reloadChats, setChatModel, stopAnswers, useAi, visibleMessages } from './store';
import { chatDraftKey } from './drafts';
import { guardStrayFileDrops, useFileDrop } from './file-drop';
import { canDropFiles } from './chat-ui';
import { aiShortcut } from './ai-keys';
import { pageTitle } from '../../lib/doc-title';
import { AppTopbar } from '../../components/AppTopbar';
import { ThemeBubbles } from '../../components/ThemeBubbles';

const SIDEBAR_KEY = 'ai-sidebar';
/** Fixed empty list for selectors (a new [] each time loops React, error 185). */
const NO_MODELS: AiModelInfo[] = [];

/** Ask AI: chat view in the layout of Claude / ChatGPT / Open WebUI. */
export function ChatScreen({
  chatId,
  folderId = null,
  gallery: images = false,
  apps = null,
  tasks = null,
  onLogout,
}: {
  chatId: string | null;
  folderId?: string | null;
  gallery?: boolean;
  /** "Meine Apps" (2.20): '' = the gallery, an id = that app opened; null = not this page. */
  apps?: string | null;
  /** Scheduled tasks (2.22): '' = the list, an id = that task's editor open; null = not this page. */
  tasks?: string | null;
  onLogout?: () => void;
}) {
  // Both galleries (pictures, apps) are pages without a chat.
  const gallery = images || apps !== null || tasks !== null;
  const user = useApp((s) => s.user);
  const previewOpen = usePreview((s) => !!s.target);
  const config = useAi((s) => s.config);
  const configError = useAi((s) => s.configError);
  const chat = useAi((s) => s.chat);
  const chats = useAi((s) => s.chats);
  const loadingChat = useAi((s) => s.loadingChat);
  const streams = useAi((s) => s.streams);
  const folders = useAi((s) => s.folders);
  const presets = useAi((s) => s.presets);
  const temporary = useAi((s) => s.temporary);
  const draftSettings = useAi((s) => s.draftSettings);
  const draftFolder = useAi((s) => s.draftFolder);
  const shared = useAi((s) => s.shared);
  // currentModel() below reads it: without this the header kept the old model after a pick in a new chat (R7).
  useAi((s) => s.draftModel);
  // Own folder or one shared with the user (2.25): the role says what its page offers.
  const folder = findFolder(folderId, folders, shared);
  const role = folderRole(folderId, folders, shared);
  const sharedFolder = role === 'editor' || role === 'viewer' ? (folder as AiSharedFolder) : null;
  // Settings chosen for the next chat (shown as active on the button).
  const draftActive = !!draftSettings.systemPrompt || Object.values(draftSettings.params).some((v) => v !== null);
  const greetingOn = useSettings((s) => s.settings.ai.greeting);
  const wide = useSettings((s) => s.settings.ai.wide);
  // The app bar only on request: the chat keeps its height, the sidebar carries the way home (as before 2.33).
  const showShell = useSettings((s) => s.settings.appearance.showShellInWorkspace);
  const greetCfg = useSettings((s) => s.settings.home.widgets.find((w) => w.type === 'greeting')?.config) as WidgetConfig<'greeting'> | undefined;
  const [sidebar, setSidebar] = useState(() => {
    try {
      return localStorage.getItem(SIDEBAR_KEY) !== '0' && window.innerWidth > 800;
    } catch {
      return true;
    }
  });
  // Brought in by a screen transition (lib/screen-transition.ts) or on its own (reload, reduced motion): decided once.
  const [entering] = useState(() => typeof document === 'undefined' || !document.documentElement.classList.contains('screen-transition'));
  const composer = useRef<ComposerHandle>(null);
  const follow = useStickToBottom();
  const filesChat = useAi((s) => s.filesChatId);
  const allowed = can(user, 'ai.use');

  // Leaving the AI screen ends a live conversation (2.18 beta).
  useEffect(() => () => endLive(), []);
  // The browser tab names the open chat (Q-77): "<Chat> – Ask AI – Vault".
  const tabTitle = pageTitle(chat && chat.id === chatId ? chat.title : null, 'Ask AI');
  useEffect(() => {
    document.title = tabTitle;
  }, [tabTitle]);
  useEffect(
    () => () => {
      document.title = 'Vault';
    },
    [],
  );
  useEffect(() => {
    if (allowed) void loadAi();
  }, [allowed]);
  // A question sent from elsewhere (mask editor, "Varianten") is followed like one from the input.
  useEffect(() => {
    const go = () => follow.stickNow();
    window.addEventListener('vault:ai-asked', go);
    return () => window.removeEventListener('vault:ai-asked', go);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    void openChat(chatId);
    follow.stickNow();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatId]);
  // The folder page puts the folder's presets into the input; they stay while a chat of that folder is open
  // (just started there) and go back to the input's own choices elsewhere.
  const chatFolder = chatId ? (chats.find((c) => c.id === chatId)?.folderId ?? null) : null;
  const folderKnown = !!folder;
  useEffect(() => {
    if (folderId && folderKnown) openFolder(folderId);
    else if (!(chatFolder && chatFolder === useAi.getState().draftFolder)) leaveFolder();
  }, [folderId, chatFolder, folderKnown]);
  // A folder made elsewhere (another tab or device) since the list was loaded: fetch own + shared lists once more,
  // and if it still cannot be opened, fall back cleanly to a new chat without folder so draftText stays in the composer.
  const askedFor = useRef<string | null>(null);
  const [checkingFolder, setCheckingFolder] = useState(false);
  const [missingFolder, setMissingFolder] = useState<string | null>(null);
  // Filter of the folder page's chat list (2.35); a new folder starts unfiltered.
  const [folderQuery, setFolderQuery] = useState('');
  useEffect(() => setFolderQuery(''), [folderId]);
  useEffect(() => {
    if (chatId || (folderId && folderKnown)) setMissingFolder(null);
  }, [chatId, folderId, folderKnown]);
  useEffect(() => {
    if (!folderId || !config || folderKnown || askedFor.current === folderId) return;
    askedFor.current = folderId;
    setCheckingFolder(true);
    let live = true;
    void Promise.all([reloadChats(), loadShared()]).finally(() => {
      if (!live) return;
      setCheckingFolder(false);
      const st = useAi.getState();
      if (!findFolder(folderId, st.folders, st.shared)) {
        setMissingFolder(folderId);
        leaveFolder();
        navigate({ name: 'ai', chatId: null }, true);
      }
    });
    return () => {
      live = false;
    };
  }, [folderId, config, folderKnown]);
  // Leaving the chat view: a temporary chat is deleted.
  useEffect(
    () => () => {
      leaveFolder();
      leaveAi();
    },
    [],
  );

  const messages = visibleMessages(chat?.id === chatId ? chat : null);
  const busy = Object.values(streams).some((s) => s.chatId === chat?.id);
  const serverRunning = !busy && !!chat?.messages.some((m) => m.status === 'streaming');

  // Back in this window: catch up with what another tab or device did meanwhile.
  useEffect(() => refreshOnReturn(), []);
  // Live channel (2.25, D1): other tabs and devices show changes at once, without a change of window.
  useEffect(() => connectLive(), []);

  // An answer that runs on the server without a stream here (reload, other tab): poll until it is done.
  useEffect(() => {
    if (!serverRunning) return;
    // Only what changed comes back (2.24, K1-06): an unchanged chat is not sent again.
    const i = setInterval(() => {
      if (document.visibilityState === 'visible') void refreshChat({ poll: true });
    }, 1500);
    return () => clearInterval(i);
  }, [serverRunning]);

  // Esc stops a running answer (unless a dialog or menu handles it). Shift+Esc goes into the input instead.
  useEffect(() => {
    if (!busy && !serverRunning) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.shiftKey || e.defaultPrevented || document.querySelector('.modal-backdrop, .context-menu, .spotlight')) return;
      e.preventDefault();
      void stopAnswers();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, serverRunning]);

  // Shortcuts of the AI mode (Q-53): a new chat, into the input – not while a dialog, menu or Spotlight is open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || document.querySelector('.modal-backdrop, .context-menu, .spotlight')) return;
      const action = aiShortcut(e);
      if (!action) return;
      e.preventDefault();
      if (action === 'new') navigate({ name: 'ai', chatId: null });
      else composer.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Files dropped anywhere on the chat go into the input where one is shown (Q-45). Elsewhere in the AI mode (sidebar,
  // rail, gallery, live view, no model) a dropped file is refused instead of being opened by the browser.
  useEffect(() => guardStrayFileDrops(window), []);
  const drop = useFileDrop(canDropFiles(config, !gallery && !configError) ? (files) => composer.current?.addFiles(files) : null);

  const toggleSidebar = () => {
    setSidebar(!sidebar);
    try {
      localStorage.setItem(SIDEBAR_KEY, sidebar ? '0' : '1');
    } catch {
      /* ignore */
    }
  };
  // Search in the collapsed rail: opens the column and puts the cursor into its search field.
  const [focusSearch, setFocusSearch] = useState(0);
  const searchChatsFromRail = () => {
    toggleSidebar();
    setFocusSearch((n) => n + 1);
  };

  if (!allowed) {
    return (
      <div className="center-screen">
        <div className="card">
          <h1>{t('Keine Berechtigung')}</h1>
          <p className="sub">{t('Für Ask AI brauchst du das Recht „Ask AI verwenden“. Wende dich an deinen Administrator.')}</p>
          <button className="btn" onClick={() => navigate({ name: 'home' })}>
            {t('Zurück')}
          </button>
        </div>
      </div>
    );
  }

  const modelId = currentModel();
  const model = config?.models.find((m) => m.id === modelId);
  /** The second model of the comparison mode (2.19, K11), named in the picker. */
  const arenaName = useAi((s) => (s.arenaModel && s.arenaModel !== modelId ? s.config?.models.find((m) => m.id === s.arenaModel)?.name : undefined));
  /** The chat of the address once it is loaded (while another one loads, the old one is still in the store). */
  const current = chat && chat.id === chatId ? chat : null;
  const memoryPersonal = useSettings((s) => s.settings.ai.memory) !== false;
  const memoryOff = !!current && !!config?.memory && memoryPersonal && !chatMemoryActive(true, { temporary: current.temporary, memory: current.memory }, findFolder(current.folderId, folders, shared)?.settings);
  // Someone else's chat (2.25, package B): read only – hint on top, no input, no model or settings to choose.
  const readOnly = !!current && isForeign(current);
  const banner = shareBanner(current, folders, shared);
  // S-181: the caller's own chat in a shared folder with someone else's instructions or knowledge.
  const foreignLine = foreignFolderLine(current);
  // A shared chat without messages still shows its hint and the greyed input, not the greeting of a new chat.
  const empty = !chatId || (!loadingChat && messages.length === 0 && !readOnly);
  // Own chats and, in a folder of someone else, the chats of the others in it (read only, with their avatar).
  // Same order as the column (pinned first, then last use; 2.35), so its first ten are the top of this list.
  const folderChats: AiChatSummary[] = folder
    ? byLastUse([...chats.filter((c) => c.folderId === folder.id), ...(sharedFolder ? (shared?.chats ?? []).filter((c) => c.folderId === folder.id && !chats.some((x) => x.id === c.id)) : [])])
    : [];
  // The filter only works while its field shows (more chats than the column lists).
  const shownFolderChats = folderChats.length > FOLDER_PREVIEW_MAX ? filterByTitle(folderChats, folderQuery, chatTitle) : folderChats;
  const rights = folderRights(role);
  const noModels = config && !config.models.length;
  // 2.25.1: the chat's model was withdrawn (restricted to others, switched off, removed) – the next question goes to
  // the model shown in the picker; the user sees why and can choose another one.
  const lostModel = !!current && !readOnly && !gallery && !!current.modelId && !!config && config.models.length > 0 && !config.models.some((m) => m.id === current.modelId);

  const modelItem = (m: AiModelInfo) => ({
    label: m.source?.account ? `${m.name} · ${m.source.account}` : m.name,
    icon: m.id === modelId ? <Check size={14} /> : <span style={{ width: 14 }} />,
    lead: <ModelBadge source={m.source} isOwn={m.isOwn} />,
    hint: [m.isOwn && t('Persönlich'), m.kind === 'image' ? t('Bild') : [m.vision && t('Sieht Bilder'), m.thinking && t('Denkt')].filter(Boolean).join(' · ')].filter(Boolean).join(' · ') || undefined,
    // At once, also for a question sent right away (Q-41).
    onClick: () => (chat ? void setChatModel(chat.id, m.id) : useAi.setState({ draftModel: m.id })),
  });
  // Image models as their own group below the chat models (2.17.0).
  const modelMenu = (e: React.MouseEvent) => {
    const all = config?.models ?? [];
    const pics = all.filter((m) => m.kind === 'image');
    // Comparison mode (2.19, K11): every question also to a second model – for chat models only.
    const compare = model?.kind === 'image' ? [] : arenaMenuEntries();
    openMenu(e, [...all.filter((m) => m.kind !== 'image').map(modelItem), ...compare, ...(pics.length ? ['separator' as const, { label: t('Bildmodelle'), disabled: true }, ...pics.map(modelItem)] : [])]);
  };
  // The empty chat view takes the default preset once (2.21), when the presets are there.
  useEffect(() => {
    if (!chatId && presets.length) takeDefaultPreset();
  }, [chatId, presets, draftFolder]);

  const greeting = { ...WIDGET_CONFIG_DEFAULTS.greeting, ...(greetCfg ?? {}), showTime: false, showDate: false, showWeather: false } as WidgetConfig<'greeting'>;

  return (
    <div className={showShell ? 'shell-page' : 'shell-page is-bare'}>
      {showShell && <AppTopbar onLogout={onLogout} contextTitle={t('Ask AI')} quiet />}
      <div className={`ai-page theme-texture ${entering ? 'is-entering' : ''} ${sidebar ? 'with-sidebar' : ''} ${wide ? 'is-wide' : ''} ${previewOpen ? 'has-preview' : ''}`}>
        <ThemeBubbles />
      {sidebar && <div className="ai-sidebar-scrim" onClick={toggleSidebar} />}
      {sidebar ? <AiSidebar activeId={chatId} activeFolder={chatId ? null : folderId} onClose={() => window.innerWidth <= 800 && toggleSidebar()} onToggle={toggleSidebar} focusSearch={focusSearch} onLogout={onLogout} /> : <AiRail onToggle={toggleSidebar} onSearch={searchChatsFromRail} onLogout={onLogout} />}
      <main className="ai-main" {...drop.props}>
        {drop.dragging && (
          <div className="ai-drop-hint" aria-hidden="true">
            <span>
              <Paperclip size={16} /> {t('Dateien hier ablegen, um sie anzuhängen')}
            </span>
          </div>
        )}
        <header className="ai-header">
          {/* Phones: Home and the drawer switch in the header (on the desktop they sit in the column or its rail). */}
          <span className="ai-header-phone">
            <HomeButton />
            <button className="icon-btn" title={t('Seitenleiste')} aria-label={t('Seitenleiste umschalten')} aria-expanded={sidebar} onClick={toggleSidebar}>
              <PanelLeft size={18} />
            </button>
          </span>
          {config && config.models.length > 0 && !gallery && (
            <button className="btn ghost ai-model-picker" disabled={readOnly} onClick={modelMenu} aria-label={arenaName && model?.kind !== 'image' ? t('Modell wählen: {name}, verglichen mit {other}', { name: model?.name ?? '–', other: arenaName }) : [t('Modell wählen: {name}', { name: model?.name ?? '–' }), model?.source && sourceText(model.source, model.isOwn)].filter(Boolean).join(' · ')}>
              <ModelBadge source={model?.source} size={15} isOwn={model?.isOwn} />
              <span className="ai-model-name">{model?.name ?? t('Modell wählen')}</span>
              {model?.source?.account && <span className="faint ai-model-account">{model.source.account}</span>}
              {arenaName && model?.kind !== 'image' && <span className="ai-arena-with">↔ {arenaName}</span>}
              {model?.kind === 'image' && <ImageIcon size={13} className="faint" aria-label={t('Bildmodell')} />}
              {model?.vision && <Eye size={13} className="faint" aria-label={t('Sieht Bilder')} />}
              {model?.thinking && <Brain size={13} className="faint" aria-label={t('Denkt')} />}
              <ChevronDown size={14} />
            </button>
          )}
          <div className="spacer" />
          {chat && !empty && <span className="ai-header-title hide-mobile">{chatTitle(chat)}</span>}
          <div className="spacer" />
          {/* A temporary chat says so left of the buttons, so that nothing to its right moves. */}
          {!gallery && (chatId ? current?.temporary : temporary) && (
            <span className="ai-temp-toggle is-on is-static" title={t('Temporärer Chat: wird nicht gespeichert')}>
              <Ghost size={15} />
              <span>{t('Temporär')}</span>
            </span>
          )}
          {/* 2.32 (C): the memory is switched off for this chat (or its folder) while it is on otherwise. */}
          {!gallery && !readOnly && current && !current.temporary && memoryOff && (
            <button type="button" className="ai-temp-toggle is-static ai-memory-off" title={t('Gedächtnis aus: dieser Chat liest es nicht und lernt nichts daraus')} onClick={openChatSettings}>
              <Brain size={15} />
              <span>{t('Gedächtnis aus')}</span>
            </button>
          )}
          {/* 2.26 (T1): a temporary chat already under way can still be kept – it stays where it is. */}
          {!gallery && !readOnly && chatId && current?.temporary && (
            <button className="btn small ai-temp-keep" title={t('Chat dauerhaft speichern')} onClick={() => void keepChat(current.id)}>
              <BookmarkCheck size={15} />
              <span>{t('Behalten')}</span>
            </button>
          )}
          {/* Fixed places (2.13.1): presets, settings, then the ghost switch in a new chat or the menu in a chat. */}
          {!readOnly && <PresetButton onManage={openPresets} />}
          {/* The places stay while the config or the chat loads (2.15.0): hidden, not left out. The gallery has no
              chat: settings and the ghost switch stay away there. */}
          {!gallery && !readOnly && (
            <button
              className={`icon-btn ${!chat && draftActive ? 'active' : ''}`}
              title={t('Chat-Einstellungen')}
              aria-label={t('Chat-Einstellungen')}
              onClick={openChatSettings}
              style={config?.models.length ? undefined : { visibility: 'hidden' }}
              aria-hidden={config?.models.length ? undefined : true}
              tabIndex={config?.models.length ? undefined : -1}
            >
              <SlidersHorizontal size={17} />
            </button>
          )}
          {gallery ? null : chatId ? (
            <button className="icon-btn" title={t('Weitere Aktionen')} aria-label={t('Weitere Aktionen')} disabled={!current} onClick={(e) => current && openMenu(e, chatMenu(current, folders))}>
              <MoreHorizontal size={17} />
            </button>
          ) : (
            <button
              className={`icon-btn ${temporary ? 'active' : ''}`}
              title={temporary ? t('Temporärer Chat: wird nicht gespeichert') : t('Temporärer Chat')}
              aria-label={t('Temporärer Chat')}
              aria-pressed={temporary}
              onClick={() => useAi.setState({ temporary: !temporary })}
            >
              <Ghost size={17} />
            </button>
          )}
          {!showShell && <NotificationBell />}
          {/* Phones without the drawer: its gear is out of reach, the header carries it then. */}
          {!sidebar && (
            <span className="ai-header-phone">
              <SettingsButton />
            </span>
          )}
        </header>
        {/* Someone else's chat (2.25, variant A): whose it is, "live", "Forken". */}
        {!gallery && current && banner && <ShareBanner chat={current} owner={banner.owner} folder={banner.folder} />}
        {/* S-181: whose instructions apply here – quiet, one line; the tooltip says that reading asks first. */}
        {!gallery && current && foreignLine && (
          <div className="ai-foreign-folder faint" title={foreignLine.title}>
            <ShieldCheck size={13} aria-hidden /> <span>{foreignLine.text}</span>
          </div>
        )}
        {/* Original and forks (2.25): only for a fork or a chat with forks. */}
        {!gallery && current && !empty && <ForkBar chat={current} />}
        {lostModel && (
          <div className="ai-model-lost" role="status">
            <CircleAlert size={14} aria-hidden />
            <span>{t('Das Modell dieses Chats steht dir nicht mehr zur Verfügung. Die nächste Frage geht an „{name}“.', { name: model?.name ?? '–' })}</span>
            <button className="btn small" onClick={modelMenu}>
              {t('Anderes Modell wählen')}
            </button>
          </div>
        )}

        {gallery && !configError ? (
          tasks !== null ? <SchedulesPage taskId={tasks || null} /> : apps !== null ? <AppsGallery appId={apps || null} /> : <LibraryPage />
        ) : configError ? (
          <div className="ai-notice">{configError}</div>
        ) : noModels ? (
          <div className="ai-notice">{t('Es ist noch kein Modell für dich freigegeben. Bitte wende dich an deinen Administrator.')}</div>
        ) : empty && !config ? (
          // Until the config is there the empty screen stays blank: banner, chips and the composer's buttons
          // would otherwise appear a moment later and push the centred greeting and input up.
          <div className="ai-empty" aria-busy="true" />
        ) : empty && folderId && !chatId && folder ? (
            <div className={`ai-folder-page ${folderChats.length ? 'has-chats' : ''}`}>
              {/* Name, presets and the input centred like a new chat's greeting and input; the chats below. */}
              <div className="ai-folder-hero">
                <div className={`ai-folder-top ${greetingOn ? '' : 'no-greeting'}`}>
                  {greetingOn && (
                    <div className="ai-greeting is-placeholder" aria-hidden="true">
                      <GreetingWidget id="ai-folder-greeting" cfg={greeting} customizing={false} />
                    </div>
                  )}
                  <div className="ai-folder-title">
                    <div className="ai-folder-page-head">
                      <Folder size={22} className="accent-icon" />
                      <h1>{folder.name}</h1>
                      {rights.settings && (
                        <button className="icon-btn" title={t('Ordner-Einstellungen')} aria-label={t('Ordner-Einstellungen')} onClick={() => openFolderSettings(folder.id)}>
                          <SlidersHorizontal size={17} />
                        </button>
                      )}
                      <button className="icon-btn" title={t('Weitere Aktionen')} aria-label={t('Weitere Aktionen')} onClick={(e) => openMenu(e, sharedFolder ? sharedFolderMenu(sharedFolder) : folderMenu(folder))}>
                        <MoreHorizontal size={17} />
                      </button>
                    </div>
                    <FolderMembers folder={folder} shared={sharedFolder} />
                    {rights.settings && <FolderPresetLine folder={folder} />}
                  </div>
                </div>
                {/* Knowledge and instructions of the folder as a project (2.19, K3). */}
                <FolderProject folder={folder} role={role ?? 'viewer'} />
                <Composer
                  ref={composer}
                  busy={busy}
                  centered
                  draftKey={chatDraftKey(null, folder.id)}
                  placeholder={t('Neuer Chat in „{name}“', { name: folder.name })}
                  onSend={(text, files, extras) => {
                    const r = composer.current?.rect();
                    if (r) startHandoff(r);
                    return ask(text, files, undefined, extras);
                  }}
                />
                {temporary ? (
                  <p className="ai-banner">{t('Temporärer Chat: erscheint nicht im Verlauf, nutzt kein Gedächtnis und wird beim Verlassen gelöscht.')}</p>
                ) : (
                  <Banner banner={config?.banner} known={!!config} />
                )}
                {(config?.suggestions.length ?? 0) > 0 && (
                  <div className="ai-suggestions is-placeholder" aria-hidden="true">
                    {config!.suggestions.map((sug) => (
                      <button key={sug} type="button" tabIndex={-1} className="ai-suggestion">
                        {t(sug)}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div className="ai-folder-chats" aria-label={t('Chats in diesem Ordner')}>
                <h2>{t('Chats in diesem Ordner')}</h2>
                {folderChats.length > FOLDER_PREVIEW_MAX && (
                  <input className="ai-folder-filter" type="search" value={folderQuery} onChange={(e) => setFolderQuery(e.target.value)} placeholder={t('Chats im Ordner filtern')} aria-label={t('Chats im Ordner filtern')} />
                )}
                {folderChats.length > FOLDER_PREVIEW_MAX && !shownFolderChats.length ? (
                  <p className="faint">{t('Keine Treffer')}</p>
                ) : folderChats.length ? (
                  shownFolderChats.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      className="ai-folder-chat"
                      onClick={() => navigate({ name: 'ai', chatId: c.id })}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        openMenu(e, chatMenu(c, folders));
                      }}
                    >
                      <MessageSquare size={15} className="faint" />
                      <span className="ai-folder-chat-title">{chatTitle(c)}</span>
                      {foreignOwner(c) && (
                        <span className="ai-chat-owner" title={t('Chat von {name} · nur Ansicht', { name: foreignOwner(c)!.displayName })}>
                          <Avatar id={foreignOwner(c)!.id} name={foreignOwner(c)!.displayName} size={16} version={foreignOwner(c)!.avatarVersion ?? 0} />
                        </span>
                      )}
                      <span className="faint ai-folder-chat-date" title={t('Letzte Nachricht: {date}', { date: fullDateTime(toInstant(c.updatedAt)) })}>
                        {relativeTime(c.updatedAt)}
                      </span>
                    </button>
                  ))
                ) : (
                  <EmptyState compact icon={<MessageSquare size={20} />} title={t('Noch keine Chats.')} hint={t('Die erste Nachricht oben startet einen Chat direkt in diesem Ordner.')} />
                )}
              </div>
            </div>
        ) : empty && folderId && !chatId && (checkingFolder || askedFor.current !== folderId) ? (
          <div className="ai-empty" aria-busy="true" />
        ) : empty ? (
          <div className="ai-empty">
            {missingFolder && (
              <div className="ai-notice" role="status">
                {t('Ordner nicht gefunden – neuer Chat ohne Ordner gestartet.')}
              </div>
            )}
            {greetingOn && (
              <div className="ai-greeting">
                <GreetingWidget id="ai-greeting" cfg={greeting} customizing={false} />
              </div>
            )}
            <Composer
              ref={composer}
              busy={busy}
              centered
              draftKey={chatDraftKey(chatId)}
              onSend={(text, files, extras) => {
                // The input glides from the middle to the bottom once the conversation starts.
                const r = composer.current?.rect();
                if (r) startHandoff(r);
                return ask(text, files, undefined, extras);
              }}
            />
            {temporary ? (
              <p className="ai-banner">{t('Temporärer Chat: erscheint nicht im Verlauf, nutzt kein Gedächtnis und wird beim Verlassen gelöscht.')}</p>
            ) : (
              <Banner banner={config?.banner} known={!!config} />
            )}
            {(config?.suggestions.length ?? 0) > 0 && (
              <div className="ai-suggestions">
                {config!.suggestions.map((sug) => (
                  <button key={sug} type="button" className="ai-suggestion" onClick={() => useAi.setState({ draftText: sug })}>
                    {t(sug)}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <>
            <div
              ref={follow.ref}
              className="ai-scroll"
            >
              <div className="ai-thread">
                {loadingChat && !chat ? (
                  <div className="faint">{t('Lädt …')}</div>
                ) : (
                  chat && <ChatMessages chat={chat} messages={messages} streams={streams} busy={busy} />
                )}
              </div>
            </div>
            <div className="ai-bottom">
              {!follow.atBottom && <JumpDown onClick={follow.stickNow} />}
              {readOnly ? (
                <ReadOnlyComposer />
              ) : (
                <Composer
                  ref={composer}
                  busy={busy || serverRunning}
                  centered={false}
                  draftKey={chatDraftKey(chatId)}
                  onSend={(text, files, extras) => {
                    follow.stickNow();
                    return ask(text, files, undefined, extras);
                  }}
                />
              )}
              <Banner banner={config?.banner} known={!!config} />
            </div>
          </>
        )}
      </main>
      <AiDialogs />
      <ShareDialogHost />
      {filesChat && <ChatFilesDialog chatId={filesChat} onClose={() => useAi.setState({ filesChatId: null })} />}
      {/* The file preview right of the chat (2.23); another chat or page closes it. */}
      <FilePreviewSlot variant="panel" scope={`${chatId ?? ''}|${folderId ?? ''}|${gallery}`} />
      <LiveOverlay />
      </div>
    </div>
  );
}

/** What the folder sets for its new chats, in one line under its name (nothing when it sets nothing). */
function FolderPresetLine({ folder }: { folder: AiFolderDTO }) {
  const models = useAi((s) => s.config?.models ?? NO_MODELS);
  const p = folder.settings;
  const parts = [
    p.modelId && (models.find((m) => m.id === p.modelId)?.name ?? t('Modell nicht verfügbar')),
    p.think === true && (p.effort ? t('Nachdenken: {level}', { level: t(EFFORT_NAMES[p.effort]) }) : t('Nachdenken')),
    p.think === false && t('Ohne Nachdenken'),
    p.think == null && p.effort && t('Gründlichkeit: {level}', { level: t(EFFORT_NAMES[p.effort]) }),
    p.webSearch === true && t('Websuche'),
    p.webSearch === false && t('Ohne Websuche'),
    p.systemPrompt && t('Eigener System-Prompt'),
    p.params?.contextLength && t('Kontext {n}', { n: p.params.contextLength }),
    p.params?.temperature != null && t('Temperatur {v}', { v: p.params.temperature }),
  ].filter(Boolean);
  if (!parts.length) return null;
  return (
    <button type="button" className="ai-folder-presets faint" onClick={() => openFolderSettings(folder.id)} title={t('Ordner-Einstellungen')}>
      <SlidersHorizontal size={13} /> {parts.join(' · ')}
    </button>
  );
}

/**
 * Who a folder is shared with, under its name on the folder page (2.25): the owner sees the stack and "Teilen …",
 * a member whose folder it is and the own role.
 */
function FolderMembers({ folder, shared }: { folder: AiFolderDTO; shared: AiSharedFolder | null }) {
  if (shared)
    return (
      <div className="ai-folder-members faint">
        <Avatar id={shared.owner.id} name={shared.owner.displayName} size={18} version={shared.owner.avatarVersion ?? 0} />
        <span>{t('Geteilt von {name} · Deine Rolle: {role}', { name: shared.owner.displayName, role: roleLabel(shared.role as AiFolderRole) })}</span>
      </div>
    );
  return (
    <div className="ai-folder-members faint">
      {!!folder.sharedWith && <ShareStack folderId={folder.id} count={folder.sharedWith} />}
      {!!folder.sharedWith && <span>{t('Geteilt mit {n}', { n: folder.sharedWith })}</span>}
      <button type="button" className="btn ghost small" onClick={() => openShareDialog({ kind: 'folder', id: folder.id, name: folder.name })}>
        <Share2 size={13} /> {t('Teilen …')}
      </button>
    </div>
  );
}

/**
 * The admin's note under the input. Until the config is known its line is kept (BV-06e): coming with the config it
 * pushed the input at the bottom 19 px up.
 */
function Banner({ banner, known }: { banner?: string; known: boolean }) {
  if (!known) return <p className="ai-banner" aria-hidden="true">{'\u00a0'}</p>;
  return banner ? <p className="ai-banner">{t(banner)}</p> : null;
}
