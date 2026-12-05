import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, CircleAlert, ExternalLink, FileText, History, Lock, MessageSquare, Paperclip, Plus, Quote, ShieldCheck, Sparkles, X } from 'lucide-react';
import { noteTitle, t, type AiLiveEvent, type AiNoteContextInput, type AiVaultChat } from '@vault/shared';
import { api } from '../lib/connection';
import { relativeTime } from '../lib/util';
import { EmptyState, openMenu, type MenuEntry } from '../components/ui';
import { navigate } from '../lib/router';
import { Composer, type ComposerHandle } from '../screens/ai/Composer';
import { JumpDown, useStickToBottom } from '../screens/ai/stick';
import { ChatMessages } from '../screens/ai/Message';
import { UiStayContext } from '../screens/ai/ui/UiBlocks';
import { FilePreviewSlot } from '../screens/ai/preview/Slot';
import { ask, currentModel, LIVE_EVENT, loadAi, onChatGone, openChat, connectLive, refreshChat, refreshOnReturn, setChatModel, useAi, visibleMessages } from '../screens/ai/store';
import { useWorkspace, useWorkspaceStore } from './store';
import { ResizeHandle } from '../components/ResizeHandle';
import { SIDEBAR_WIDTHS } from '../lib/sidebar-width';
import { closeAiPanel, keepNoteOff, noteGoesAlong, noteKey, panelChatId, panelNote, readProtected, rememberPanelChat, useAiPanel } from './ai-panel';
import { editorViews } from './editors';
import { LiveOverlay } from '../screens/ai/live/LiveOverlay';
import { endLive, useLive } from '../screens/ai/live/live-client';
import { useFileDrop } from '../screens/ai/file-drop';
import { canDropFiles } from '../screens/ai/chat-ui';
import { ReadOnlyComposer, ShareBanner } from '../screens/ai/ShareBanner';
import { ForkBadge } from '../screens/ai/ForkBadge';
import { AttentionMark } from '../screens/ai/attention';
import { foreignFolderLine, isForeign, shareBanner } from '../screens/ai/sharing';
import { aiShortcut } from '../screens/ai/ai-keys';
import { isTreeDrag, notesFromDrag } from '../screens/ai/note-context';

/** The text selected in the editor of a note ('' = none). */
function editorSelection(path: string | null): string {
  const view = path ? editorViews.get(path) : undefined;
  if (!view) return '';
  const r = view.state.selection.main;
  return r.empty ? '' : view.state.sliceDoc(r.from, r.to).slice(0, 20_000);
}

const SUGGESTIONS = ['Fasse diese Notiz zusammen', 'Was fehlt in dieser Notiz noch?', 'Finde verwandte Notizen in meinen Vaults'];

/**
 * Ask AI in a vault (2.15.0, variant C): a narrow column over the editor with a normal chat (it shows up in the AI
 * mode, "Im KI-Modus öffnen" continues there). The open note goes along as context unless switched off; a selection
 * handed over by the text actions goes along once. Shares the AI store with the chat view (they never show at once).
 */
/** `closing`: it slides out (2.16.0) and is gone once that is done; nothing in it reacts any more. */
export function AiPanel({ closing = false }: { closing?: boolean }) {
  const vault = useWorkspace((s) => s.vault);
  const path = useWorkspace((s) => s.tabs[s.active]?.path ?? null);
  // Read protection incl. the tree's markers before the list loaded (S-66).
  const protectedNote = useWorkspace((s) => readProtected(s, path));
  const openFile = useWorkspace((s) => s.openFile);
  const chat = useAi((s) => s.chat);
  const streams = useAi((s) => s.streams);
  const config = useAi((s) => s.config);
  const configError = useAi((s) => s.configError);
  const selection = useAiPanel((s) => s.selection);
  const question = useAiPanel((s) => s.question);
  const [ready, setReady] = useState(false);
  const composer = useRef<ComposerHandle>(null);
  const follow = useStickToBottom();
  // A question sent from elsewhere (mask editor, "Varianten") is followed like one from the input.
  useEffect(() => {
    const go = () => follow.stickNow();
    window.addEventListener('vault:ai-asked', go);
    return () => window.removeEventListener('vault:ai-asked', go);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Earlier chats about notes of this vault (2.15.0): the panel starts empty after a reload, these bring them back.
  const [history, setHistory] = useState<AiVaultChat[]>([]);
  const loadHistory = useCallback(() => {
    api.aiVaultChats(vault.id).then(setHistory, () => setHistory([]));
  }, [vault.id]);
  // A chat deleted (here or found deleted elsewhere) leaves the list at once, then it is loaded again (Q-97).
  useEffect(
    () =>
      onChatGone((id) => {
        setHistory((h) => h.filter((c) => c.id !== id));
        loadHistory();
      }),
    [loadHistory],
  );

  // The panel's chat of this session (or a new one); the AI store may hold a chat of the AI mode. A chat deleted
  // meanwhile (AI mode, another device) is forgotten: the panel starts empty instead of jumping into the AI mode (Q-16).
  useEffect(() => {
    let live = true;
    void (async () => {
      if (!useAi.getState().config) await loadAi();
      if (!(await openChat(panelChatId(), { stay: true }))) rememberPanelChat(null);
      if (live) setReady(true);
    })();
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    if (ready) rememberPanelChat(chat?.id ?? null);
  }, [ready, chat?.id]);

  // A read-protected note never goes along (S-51): no chip, no suggestions about it, a hint instead; questions go
  // without it (Q-123).
  const { note, shielded } = panelNote(path, protectedNote);
  // The × of the note's chip takes it out until another note is opened (N-01); "+ <Notiz>" puts it back.
  const key = noteKey(vault.id, note);
  const noteOff = useAiPanel((s) => s.noteOff);
  const noteOn = noteGoesAlong(key, noteOff);
  useEffect(() => {
    const off = useAiPanel.getState().noteOff;
    if (off !== keepNoteOff(off, key)) useAiPanel.setState({ noteOff: keepNoteOff(off, key) });
  }, [key]);
  const setNoteOn = (on: boolean) => {
    useAiPanel.setState({ noteOff: on ? null : key });
    composer.current?.focus();
  };
  const context = () => {
    const sel = selection && selection.path === note ? selection.text : undefined;
    if (!note || (!noteOn && !sel)) return undefined;
    return { vaultId: vault.id, path: note, ...(sel ? { selection: sel } : {}), ...(noteOn ? {} : { note: false }) };
  };
  // A live conversation in the panel (beta.5, L-25): the note goes along with each spoken question, and what is
  // selected in the editor when the question ends goes along once (a selection sent stays out of the next one).
  const liveOpen = useLive((s) => s.open);
  const liveDock = useLive((s) => s.dock);
  const liveHere = liveOpen && liveDock === 'panel';
  const [liveSel, setLiveSel] = useState('');
  const [sentSel, setSentSel] = useState('');
  const sentRef = useRef('');
  useEffect(() => {
    if (!liveHere) return;
    const id = window.setInterval(() => setLiveSel(editorSelection(note)), 400);
    return () => window.clearInterval(id);
  }, [liveHere, note]);
  const liveContext = useRef<() => AiNoteContextInput | undefined>(() => undefined);
  liveContext.current = () => {
    const picked = editorSelection(note);
    const fresh = picked && picked !== sentRef.current ? picked : '';
    sentRef.current = picked;
    setSentSel(picked);
    const handed = selection && selection.path === note ? selection.text : '';
    const sel = fresh || handed;
    if (handed) useAiPanel.setState({ selection: null });
    if (!note || (!noteOn && !sel)) return undefined;
    return { vaultId: vault.id, path: note, ...(sel ? { selection: sel } : {}), ...(noteOn ? {} : { note: false }) };
  };
  // The panel closes: so does a conversation in it.
  useEffect(() => () => {
    const st = useLive.getState();
    if (st.open && st.dock === 'panel') endLive();
  }, []);

  const send = async (text: string, files: Parameters<typeof ask>[1] = [], extras: Pick<NonNullable<Parameters<typeof ask>[3]>, 'skills' | 'notes' | 'vaultKnowledge' | 'vaultScope' | 'quote' | 'how'> = {}) => {
    const ctx = context();
    follow.stickNow();
    await ask(text, files, undefined, { ...extras, context: ctx, stay: true });
    // The selection went along once.
    if (ctx?.selection) useAiPanel.setState({ selection: null });
  };

  // A question handed over by the text actions: sent once the panel is ready.
  useEffect(() => {
    if (!ready || !question || !config?.models.length) return;
    useAiPanel.setState({ question: null });
    void send(question).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, question, config]);

  const messages = ready ? visibleMessages(chat) : [];
  const busy = Object.values(streams).some((s) => s.chatId === chat?.id);
  const serverRunning = !busy && !!chat?.messages.some((m) => m.status === 'streaming');
  useEffect(() => refreshOnReturn(), []);
  useEffect(() => connectLive(), []);
  useEffect(() => {
    if (!serverRunning) return;
    const i = setInterval(() => void refreshChat({ poll: true }), 1500);
    return () => clearInterval(i);
  }, [serverRunning]);
  // The list follows new chats: loaded on opening and whenever an answer ends.
  useEffect(() => {
    if (!busy && !serverRunning) loadHistory();
  }, [busy, serverRunning, loadHistory]);
  // A chat of the list waits for an OK or failed meanwhile (2.25.1, D1; answers on the server, other tabs): loaded again.
  const historyRef = useRef(history);
  historyRef.current = history;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const on = (e: Event) => {
      const ev = (e as CustomEvent<AiLiveEvent>).detail;
      if (ev?.type !== 'chat.changed' || !ev.meta || !historyRef.current.some((c) => c.id === ev.chatId) || timer) return;
      timer = setTimeout(() => {
        timer = null;
        loadHistory();
      }, 300);
    };
    window.addEventListener(LIVE_EVENT, on);
    return () => {
      window.removeEventListener(LIVE_EVENT, on);
      if (timer) clearTimeout(timer);
    };
  }, [loadHistory]);

  const resume = (c: AiVaultChat) => {
    if (c.path !== note) openFile(c.path);
    follow.stickNow();
    // Deleted meanwhile: the list loses it, the panel stays.
    void openChat(c.id, { stay: true }).then((ok) => {
      if (!ok) loadHistory();
    });
  };

  // Files dropped anywhere on the panel are attached (Q-45); the editor beside it keeps its own drop.
  const drop = useFileDrop(canDropFiles(config, ready && !liveHere && !closing) ? (files) => composer.current?.addFiles(files) : null);
  // Notes and folders dragged from the file tree become context chips (2.19, K1); protected ones show as left out.
  const [treeOver, setTreeOver] = useState(0);
  const wsStore = useWorkspaceStore();
  const treeOn = ready && !liveHere && !closing && !!config?.models.length;
  /** The file drop of the panel plus notes from the tree (each handler leaves the other kind of drag alone). */
  const withTreeDrop = (files: typeof drop.props) => ({
    onDragEnter: (e: React.DragEvent) => {
      if (treeOn && isTreeDrag(e.dataTransfer?.types)) {
        e.preventDefault();
        setTreeOver((d) => d + 1);
      }
      files.onDragEnter(e);
    },
    onDragOver: (e: React.DragEvent) => {
      if (treeOn && isTreeDrag(e.dataTransfer?.types)) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
      }
      files.onDragOver(e);
    },
    onDragLeave: (e: React.DragEvent) => {
      if (isTreeDrag(e.dataTransfer?.types)) setTreeOver((d) => Math.max(0, d - 1));
      files.onDragLeave(e);
    },
    onDrop: (e: React.DragEvent) => {
      if (treeOn && isTreeDrag(e.dataTransfer?.types)) {
        e.preventDefault();
        setTreeOver(0);
        const ws = wsStore.getState();
        const picked = notesFromDrag(e.dataTransfer, { id: vault.id, name: vault.name }, (p) => ws.entries.get(p)?.type, (p) => readProtected(ws, p));
        if (picked.length) composer.current?.addNotes(picked);
        composer.current?.focus();
        return;
      }
      files.onDrop(e);
    },
  });
  // Shortcuts of the AI mode (Q-53): Shift+Esc into the panel's input; a new chat while the focus is in the panel.
  const panelRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (closing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || document.querySelector('.modal-backdrop, .context-menu, .spotlight')) return;
      const action = aiShortcut(e);
      if (!action || (action === 'new' && !panelRef.current?.contains(document.activeElement))) return;
      e.preventDefault();
      if (action === 'new') void openChat(null, { stay: true });
      else composer.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [closing]);
  // A chat without a title yet goes by its first question; someone else's chat (2.25) says whose it is.
  const name = (c: AiVaultChat) => {
    const title = c.title || c.question || t('Neuer Chat');
    return isForeign(c) && c.owner ? t('{title} (von {name})', { title, name: c.owner.displayName }) : title;
  };
  const forNote = history.filter((c) => c.path === note && c.id !== chat?.id);
  const showHistory = (e: React.MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const others = history.filter((c) => c.path !== note);
    const item = (c: AiVaultChat, withNote: boolean): MenuEntry => ({
      label: [name(c), withNote && noteTitle(c.path), relativeTime(c.updatedAt)].filter(Boolean).join(' · '),
      // Forks with the fork symbol like in the AI sidebar (2.25).
      // 2.25.1 (D1): a chat waiting for an OK or with a failed answer shows that instead of the plain symbol.
      icon: c.attention ? <AttentionMark chatId={c.id} attention={c.attention} /> : c.forkOf ? <ForkBadge chat={c} /> : <MessageSquare size={14} />,
      onClick: () => resume(c),
    });
    openMenu({ clientX: r.right - 280, clientY: r.bottom + 4 }, [
      !history.length && { label: t('Noch keine Chats in diesem Vault'), disabled: true },
      !!note && { label: t('Zu dieser Notiz'), disabled: true },
      ...(note ? history.filter((c) => c.path === note).map((c) => item(c, false)) : []),
      !!note && !history.some((c) => c.path === note) && { label: t('– noch keine –'), disabled: true },
      others.length > 0 && 'separator',
      others.length > 0 && { label: note ? t('Andere Notizen in diesem Vault') : t('In diesem Vault'), disabled: true },
      ...others.map((c) => item(c, true)),
    ]);
  };

  const noModels = config && !config.models.length;
  // Someone else's chat (2.25, package B): the read-only hint over it, the input greyed out.
  const folders = useAi((s) => s.folders);
  const shared = useAi((s) => s.shared);
  const readOnly = !!chat && isForeign(chat);
  const banner = shareBanner(chat, folders, shared);
  // S-181: own chat in a shared folder with someone else's instructions.
  const foreignLine = foreignFolderLine(chat);
  // 2.25.1 (CV-01): the chat's model was withdrawn (restricted to others, switched off, removed) – like in the AI mode
  // the panel says so and offers another one, instead of silently answering with the default.
  const lostModel = ready && !!chat && !readOnly && !!chat.modelId && !!config && config.models.length > 0 && !config.models.some((m) => m.id === chat.modelId);
  const nextModel = lostModel ? config?.models.find((m) => m.id === currentModel()) : undefined;
  const pickModel = (e: React.MouseEvent) => {
    const now = currentModel();
    openMenu(
      e,
      (config?.models ?? [])
        .filter((m) => m.kind !== 'image')
        .map((m) => ({ label: m.name, icon: m.id === now ? <Check size={14} /> : <span style={{ width: 14 }} />, onClick: () => chat && void setChatModel(chat.id, m.id) })),
    );
  };
  // The note and the selection that go with the question: over the input, below the chat's goal (2.22).
  const chips = (note || shielded || (selection && selection.path === note)) && (
      <div className="ai-vault-panel-chips">
        {shielded && (
          <span className="ai-context-chip is-shielded" title={t('Kennwortgeschützte Notizen gehen nie an die KI. Fragen gehen ohne die Notiz.')}>
            <Lock size={12} />
            <span>{t('Geschützte Notiz geht nicht mit')}</span>
          </span>
        )}
        {note && noteOn && (
          <span className="ai-context-chip is-on is-note" title={t('Die Notiz geht mit der Frage mit')}>
            <FileText size={12} aria-hidden="true" />
            <span>{noteTitle(note)}</span>
            <button type="button" className="chip-x" aria-label={t('„{name}“ nicht mitschicken', { name: noteTitle(note) })} title={t('Nicht mitschicken')} onClick={() => setNoteOn(false)}>
              <X size={12} />
            </button>
          </span>
        )}
        {note && !noteOn && (
          <button type="button" className="ai-context-chip is-add" title={t('Die Notiz wieder mitschicken')} aria-label={t('„{name}“ wieder mitschicken', { name: noteTitle(note) })} onClick={() => setNoteOn(true)}>
            <Plus size={12} aria-hidden="true" />
            <span>{noteTitle(note)}</span>
          </button>
        )}
        {liveHere && liveSel && liveSel !== sentSel && !(selection && selection.path === note) && (
          <span className="ai-context-chip is-on is-selection" title={liveSel}>
            <Quote size={12} />
            <span>{liveSel.length > 40 ? `${liveSel.slice(0, 40)} …` : liveSel}</span>
          </span>
        )}
        {selection && selection.path === note && (
          <span className="ai-context-chip is-on is-selection" title={selection.text}>
            <Quote size={12} />
            <span>{selection.text.length > 40 ? `${selection.text.slice(0, 40)} …` : selection.text}</span>
            <button type="button" className="chip-x" aria-label={t('Auswahl entfernen')} onClick={() => useAiPanel.setState({ selection: null })}>
              <X size={12} />
            </button>
          </span>
        )}
      </div>
    );
  return (
    <aside ref={panelRef} className={`ai-vault-panel ${closing ? 'is-closing' : ''}`} role="complementary" aria-label={t('Ask AI')} inert={closing ? true : undefined} {...(closing || liveHere ? {} : withTreeDrop(drop.props))}>
      {treeOver > 0 && treeOn && (
        <div className="ai-drop-hint" aria-hidden="true">
          <span>
            <FileText size={16} /> {t('Loslassen fügt die Notiz als Kontext hinzu')}
          </span>
        </div>
      )}
      {drop.dragging && (
        <div className="ai-drop-hint" aria-hidden="true">
          <span>
            <Paperclip size={16} /> {t('Dateien hier ablegen, um sie anzuhängen')}
          </span>
        </div>
      )}
      <ResizeHandle spec={SIDEBAR_WIDTHS.aiPanel} side="left" onCollapse={closeAiPanel} label={t('Breite des KI-Panels ändern')} />
      <header className="ai-vault-panel-head">
        <Sparkles size={16} />
        <span className="ai-vault-panel-title">{chat && messages.length ? chat.title || t('Ask AI') : t('Ask AI')}</span>
        <div className="spacer" />
        <button className="icon-btn" title={t('Frühere Chats')} aria-label={t('Frühere Chats')} aria-haspopup="menu" onClick={showHistory}>
          <History size={16} />
        </button>
        <button className="icon-btn" title={t('Neuer Chat')} aria-label={t('Neuer Chat')} onClick={() => void openChat(null)} disabled={!chat}>
          <Plus size={16} />
        </button>
        <button className="icon-btn" title={t('Im KI-Modus öffnen')} aria-label={t('Im KI-Modus öffnen')} disabled={!chat} onClick={() => chat && navigate({ name: 'ai', chatId: chat.id })}>
          <ExternalLink size={15} />
        </button>
        <button className="icon-btn" title={t('Schließen')} aria-label={t('KI-Panel schließen')} onClick={closeAiPanel}>
          <X size={16} />
        </button>
      </header>
      {chat && banner && !liveHere && <ShareBanner chat={chat} owner={banner.owner} folder={banner.folder} stay />}
      {chat && foreignLine && !liveHere && (
        <div className="ai-foreign-folder faint" title={foreignLine.title}>
          <ShieldCheck size={13} aria-hidden /> <span>{foreignLine.text}</span>
        </div>
      )}
      {lostModel && !liveHere && (
        <div className="ai-model-lost" role="status">
          <CircleAlert size={14} aria-hidden />
          <span>{t('Das Modell dieses Chats steht dir nicht mehr zur Verfügung. Die nächste Frage geht an „{name}“.', { name: nextModel?.name ?? '–' })}</span>
          <button className="btn small" onClick={pickModel}>
            {t('Anderes Modell wählen')}
          </button>
        </div>
      )}
      {liveHere ? (
        <LiveOverlay host="panel" />
      ) : (
      <div
        ref={follow.ref}
        className="ai-vault-panel-scroll"
      >
        {configError ? (
          <div className="ai-notice">{configError}</div>
        ) : noModels ? (
          <EmptyState compact icon={<Sparkles size={20} />} title={t('Noch kein KI-Modell eingerichtet.')} />
        ) : !messages.length ? (
          <div className="ai-vault-panel-empty">
            <p className="faint">{note ? t('Frag etwas zu dieser Notiz oder zu deinen Vaults.') : t('Frag etwas zu deinen Vaults.')}</p>
            {note &&
              SUGGESTIONS.map((sug) => (
                <button key={sug} type="button" className="ai-suggestion" onClick={() => void send(t(sug)).catch(() => undefined)}>
                  {t(sug)}
                </button>
              ))}
            {forNote.length > 0 && (
              <div className="ai-vault-panel-history">
                <div className="ai-vault-panel-history-head faint">{t('Frühere Chats zu dieser Notiz')}</div>
                {forNote.slice(0, 3).map((c) => (
                  <button key={c.id} type="button" className="ai-vault-panel-history-item" onClick={() => resume(c)}>
                    {c.forkOf ? <ForkBadge chat={c} /> : <MessageSquare size={13} />}
                    <span className="ai-vault-panel-history-title">{name(c)}</span>
                    <AttentionMark chatId={c.id} attention={c.attention} />
                    <span className="faint">{relativeTime(c.updatedAt)}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="ai-thread">
            {chat && (
              <UiStayContext.Provider value={true}>
                <ChatMessages chat={chat} messages={messages} streams={streams} busy={busy} />
              </UiStayContext.Provider>
            )}
          </div>
        )}
      </div>
      )}
      <div className="ai-vault-panel-bottom">
        {!follow.atBottom && messages.length > 0 && <JumpDown onClick={follow.stickNow} />}
        {/* With the input: over it (below the goal); in a live conversation without one. */}
        {!(!liveHere && ready && !noModels) && chips}
        {!liveHere && ready && !noModels && readOnly && <ReadOnlyComposer />}
        {/* Until the chat and config are there, the input's place is kept (it pushed the panel up 87 px, Gegenprüfung B). */}
        {!liveHere && !ready && <div className="ai-composer-skel" aria-hidden="true" />}
        {!liveHere && ready && !noModels && !readOnly && <Composer ref={composer} busy={busy || serverRunning} centered={false} draftKey={`panel:${chat?.id ?? 'new'}`} placeholder={t('Frag etwas …')} onSend={(text, files, extras) => send(text, files, extras)} vault={{ id: vault.id, name: vault.name }} live={{ dock: 'panel', context: () => liveContext.current() }} contextNote={note && noteOn ? { vaultId: vault.id, path: note } : undefined} above={chips} />}
      </div>
      {/* Switched to full screen from here. */}
      {!liveHere && <LiveOverlay host="panel" />}
      {/* The file preview (2.23): a layer over the page, the panel is too narrow for it. */}
      <FilePreviewSlot variant="overlay" scope={chat?.id ?? null} />
    </aside>
  );
}
