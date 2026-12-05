import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Archive, ArchiveRestore, BookmarkCheck, CalendarClock, ArrowDown, ArrowUp, ChevronDown, CopyPlus, ChevronRight, Download, FileUp, Folder, FolderPlus, GitFork, GripVertical, Home, FolderOpen, LayoutGrid, Loader2, MoreHorizontal, NotebookPen, PanelLeft, Paperclip, Pencil, Pin, PinOff, Plus, Search, Settings, Share2, SlidersHorizontal, SquarePen, Tag, Trash2, X } from 'lucide-react';
import { AI_CHAT_TITLE_MAX, AI_FOLDER_NAME_MAX, t, tn, tx, type AiChatSearchHit, type AiChatSummary, type AiFolderDTO, type AiSharedFolder, type UserSummary } from '@vault/shared';
import { navigate, useRoute } from '../../lib/router';
import { navigateHome } from '../../lib/navigation';
import { useApp } from '../../lib/store';
import { useHotkeyLabel, withHotkey } from '../../lib/hotkeys';
import { Avatar, confirm, EmptyState, openMenu, prompt, Skeleton, type MenuEntry } from '../../components/ui';
import { AccountDialog } from '../AccountDialog';
import { ResizeHandle } from '../../components/ResizeHandle';
import { SIDEBAR_WIDTHS } from '../../lib/sidebar-width';
import { askDeleteChat } from './chat-delete';
import { chatTitle, cloneChat, keepChat, createFolder, forkChat, deleteFolder, loadArchive, loadOlderChats, moveFolder, openChatHit, reorderFolders, renameFolder, SEARCH_MIN, searchChats, searchKey, updateChat, useAi } from './store';
import { byLastUse, configRowState, filterByTags, folderPreview, hitDate, searchAnnouncement, tagCounts, titleMatch } from './sidebar-list';
import { openImportDialog, openTagsDialog } from './ChatImport';
import { exportChat, openFolderSettings, saveChatAsNote } from './dialogs';
import { chatGroup, fullDateTime, toInstant } from '../../lib/date-format';
import { chatMenuActions } from './chat-ui';
import { useScheduleBadge, useScheduleBadgePolling } from './schedules/badge';
import { openShareDialog, ShareAvatar } from './ShareDialog';
import { ForkBadge } from './ForkBadge';
import { AttentionMark, FolderAttention } from './attention';
import { foreignOwner, hasShared, isLoose, roleLabel, sharedSections } from './sharing';
import { moveIndex, useReorder } from '../../lib/reorder';
import { animateDrop, startDragGhost } from '../../lib/drag-ghost';

/** Groups by last use: pinned, today, yesterday, last 7 days, last 30 days, older (days of the interface zone). */
function groupByDate(chats: AiChatSummary[]): [string, AiChatSummary[]][] {
  const now = new Date();
  const groups: [string, AiChatSummary[]][] = [
    [t('Angepinnt'), []],
    [t('Heute'), []],
    [t('Gestern'), []],
    [t('Letzte 7 Tage'), []],
    [t('Letzte 30 Tage'), []],
    [t('Älter'), []],
  ];
  for (const c of byLastUse(chats)) groups[chatGroup(c.updatedAt, c.pinned, now)][1].push(c);
  return groups.filter(([, list]) => list.length);
}

export function chatMenu(c: AiChatSummary, folders: AiFolderDTO[]): MenuEntry[] {
  // A temporary chat is deleted when it is left: only export, "Als Notiz speichern" and delete (Q-43).
  const can = chatMenuActions(c);
  return [
    // A temporary chat (2.26, T1): kept in place, then it is a normal chat with all of the menu.
    can.has('keep') && { label: t('Dauerhaft behalten'), icon: <BookmarkCheck size={14} />, onClick: () => void keepChat(c.id) },
    can.has('keep') && 'separator',
    can.has('rename') && {
      label: t('Umbenennen …'),
      icon: <Pencil size={14} />,
      onClick: async () => {
        // At most as long as the server takes (Q-129): no raw validation message.
        const title = await prompt({ title: t('Chat umbenennen'), label: t('Titel'), value: c.title, okLabel: t('Speichern'), maxLength: AI_CHAT_TITLE_MAX });
        if (title?.trim()) await updateChat(c.id, { title: title.trim() });
      },
    },
    // Tags (2.19, K10): filter chips in the column, `tag:` in the search.
    can.has('tags') && { label: t('Tags …'), icon: <Tag size={14} />, onClick: () => openTagsDialog(c) },
    can.has('pin') && { label: c.pinned ? t('Lösen') : t('Anpinnen'), icon: c.pinned ? <PinOff size={14} /> : <Pin size={14} />, onClick: () => void updateChat(c.id, { pinned: !c.pinned }) },
    can.has('move') && {
      label: t('In Ordner verschieben'),
      icon: <Folder size={14} />,
      items: [
        { label: t('Kein Ordner'), disabled: !c.folderId, onClick: () => void updateChat(c.id, { folderId: null }) },
        ...(folders.length ? ['separator' as const] : []),
        ...folders.map((f) => ({ label: f.name, disabled: c.folderId === f.id, onClick: () => void updateChat(c.id, { folderId: f.id }) })),
        'separator' as const,
        {
          label: t('Neuer Ordner …'),
          icon: <FolderPlus size={14} />,
          onClick: async () => {
            const name = await prompt({ title: t('Neuer Ordner'), label: t('Name'), okLabel: t('Erstellen'), maxLength: AI_FOLDER_NAME_MAX });
            const f = name?.trim() ? await createFolder(name.trim()) : null;
            if (f) await updateChat(c.id, { folderId: f.id });
          },
        },
      ],
    },
    // Fixed places in the header (2.13.1): the chat's files are in its menu, not a button of their own.
    can.has('files') && { label: t('Dateien …'), icon: <Paperclip size={14} />, onClick: () => useAi.setState({ filesChatId: c.id }) },
    can.has('clone') && { label: t('Duplizieren'), icon: <CopyPlus size={14} />, onClick: () => void cloneChat(c.id) },
    // Shared with users and groups, read only (2.25, package B); no public link.
    can.has('share') && 'separator',
    can.has('share') && { label: t('Teilen …'), icon: <Share2 size={14} />, onClick: () => openShareDialog({ kind: 'chat', id: c.id, name: chatTitle(c) }) },
    // A fork (2.25): a chat of its own, linked to this one (fork bar); also of chats the caller may only read.
    can.has('fork') && { label: t('Forken'), icon: <GitFork size={14} />, onClick: () => void forkChat(c.id) },
    (can.has('rename') || can.has('fork')) && 'separator',
    { label: t('Als Markdown exportieren'), icon: <Download size={14} />, onClick: () => void exportChat(c) },
    { label: t('Als Notiz speichern …'), icon: <NotebookPen size={14} />, onClick: () => void saveChatAsNote(c) },
    'separator',
    can.has('archive') && { label: c.archived ? t('Wiederherstellen') : t('Archivieren'), icon: c.archived ? <ArchiveRestore size={14} /> : <Archive size={14} />, onClick: () => void updateChat(c.id, { archived: !c.archived }) },
    // Someone else's chat (2.25): never deleted from here.
    can.has('delete') && {
      label: t('Löschen'),
      icon: <Trash2 size={14} />,
      danger: true,
      // 2.24: asks whether the chat's own files of the library go too.
      onClick: () => void askDeleteChat(c),
    },
  ];
}

/** The small avatar right of a chat of someone else (2.25): whose it is; own chats have none. */
function OwnerAvatar({ chat }: { chat: Pick<AiChatSummary, 'access' | 'owner'> }) {
  const owner = foreignOwner(chat);
  if (!owner) return null;
  return (
    <span className="ai-chat-owner" title={t('Chat von {name} · nur Ansicht', { name: owner.displayName })} aria-label={t('Chat von {name} · nur Ansicht', { name: owner.displayName })}>
      <Avatar id={owner.id} name={owner.displayName} size={16} version={owner.avatarVersion ?? 0} />
    </span>
  );
}

function ChatItem({ chat, active, folders, onOpen }: { chat: AiChatSummary; active: boolean; folders: AiFolderDTO[]; onOpen: () => void }) {
  const streaming = useAi((s) => Object.values(s.streams).some((x) => x.chatId === chat.id));
  return (
    <div
      className={`ai-chat-item ${active ? 'active' : ''}`}
      role="button"
      tabIndex={0}
      draggable
      data-chat={chat.id}
      data-reorder-key={`chat:${chat.id}`}
      data-foreign={foreignOwner(chat) ? '' : undefined}
      onDragStart={(e) => {
        // Someone else's chat stays where its owner put it (2.25).
        if (foreignOwner(chat)) return e.preventDefault();
        e.dataTransfer.setData('application/x-vault-chat', chat.id);
        e.dataTransfer.effectAllowed = 'move';
        // A lifted copy instead of the browser's picture (2.25.1, Paket A).
        startDragGhost(e, e.currentTarget);
      }}
      onClick={onOpen}
      onKeyDown={(e) => {
        // Enter and Space like a button (W-24); keys of the buttons inside stay theirs.
        if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
        e.preventDefault();
        onOpen();
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        openMenu(e, chatMenu(chat, folders));
      }}
    >
      {chat.pinned && <Pin size={12} className="ai-chat-pin" aria-label={t('Angepinnt')} />}
      {chat.forkOf && <ForkBadge chat={chat} />}
      <span className="ai-chat-title" title={`${chatTitle(chat)}\n${t('Letzte Nachricht: {date}', { date: fullDateTime(toInstant(chat.updatedAt)) })}`}>
        {chatTitle(chat)}
      </span>
      {/* 2.25.1 (D1): waits for an OK or failed – next to the running answer's dot, never instead of it. */}
      <AttentionMark chatId={chat.id} attention={chat.attention} active={active} />
      {streaming && <span className="ai-chat-live" aria-label={t('Antwort läuft')} />}
      <OwnerAvatar chat={chat} />
      {!!chat.tags?.length && (
        <span className="ai-ctag ai-chat-tag" title={chat.tags.map((x) => `#${x}`).join(' ')}>
          {chat.tags[0]}
          {chat.tags.length > 1 && ` +${chat.tags.length - 1}`}
        </span>
      )}
      <button
        className="icon-btn small ai-chat-more"
        title={t('Weitere Aktionen')}
        aria-label={t('Aktionen für {title}', { title: chatTitle(chat) })}
        onClick={(e) => {
          e.stopPropagation();
          openMenu(e, chatMenu(chat, folders));
        }}
      >
        <MoreHorizontal size={14} />
      </button>
    </div>
  );
}

/**
 * A search hit (2.18.2, Q-47): title and day, below the snippet with the match marked (HTML escaped by the server).
 * A click opens the chat at the message found; the menu ("…" and right-click) is the chat's own, the pin and the
 * running answer show as in the list.
 */
export function SearchHitItem({ hit, active, folders, onOpen }: { hit: AiChatSearchHit; active: boolean; folders: AiFolderDTO[]; onOpen: () => void }) {
  const summary = useAi((s) => s.chats.find((c) => c.id === hit.id) ?? s.archived?.find((c) => c.id === hit.id) ?? s.shared?.chats.find((c) => c.id === hit.id) ?? null);
  const streaming = useAi((s) => Object.values(s.streams).some((x) => x.chatId === hit.id));
  // Found only in the title: the match is marked there, no snippet repeating the title (Q-94).
  const inTitle = hit.messageId === null ? titleMatch(chatTitle(hit), hit.snippet) : null;
  return (
    <div
      className={`ai-chat-item ai-search-hit ${active ? 'active' : ''}`}
      role="button"
      tabIndex={0}
      data-chat={hit.id}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
        e.preventDefault();
        onOpen();
      }}
      onContextMenu={(e) => {
        if (!summary) return;
        e.preventDefault();
        openMenu(e, chatMenu(summary, folders));
      }}
    >
      <span className="ai-hit-head">
        {summary?.pinned && <Pin size={12} className="ai-chat-pin" aria-label={t('Angepinnt')} />}
        <span className="ai-chat-title" title={`${chatTitle(hit)}\n${t('Letzte Nachricht: {date}', { date: fullDateTime(toInstant(hit.updatedAt)) })}`}>
          {inTitle ? (
            <>
              {inTitle.before}
              <mark>{inTitle.match}</mark>
              {inTitle.after}
            </>
          ) : (
            chatTitle(hit)
          )}
        </span>
        <AttentionMark chatId={hit.id} attention={summary?.attention} active={active} />
        {streaming && <span className="ai-chat-live" aria-label={t('Antwort läuft')} />}
        {hit.owner && <OwnerAvatar chat={{ access: 'viewer', owner: hit.owner }} />}
        <span className="ai-hit-date">{hitDate(hit.updatedAt)}</span>
        {summary && (
          <button
            className="icon-btn small ai-chat-more"
            title={t('Weitere Aktionen')}
            aria-label={t('Aktionen für {title}', { title: chatTitle(hit) })}
            onClick={(e) => {
              e.stopPropagation();
              openMenu(e, chatMenu(summary, folders));
            }}
          >
            <MoreHorizontal size={14} />
          </button>
        )}
      </span>
      {hit.snippet && hit.messageId !== null && <span className="ai-hit-snippet" dangerouslySetInnerHTML={{ __html: hit.snippet }} />}
    </div>
  );
}

/** What a folder presets for its chats, in words (the icon's tooltip). */
function presetNames(p: AiFolderDTO['settings'] | undefined): string[] {
  if (!p) return [];
  return [
    p.modelId && t('Modell'),
    p.systemPrompt && t('Anweisungen'),
    (p.think !== undefined || p.effort) && t('Denken'),
    p.webSearch !== undefined && t('Websuche'),
    p.vaultKnowledge && t('Vault-Wissen'),
    p.skills?.length && t('Skills'),
    p.mcp && t('MCP-Server'),
    p.params && Object.keys(p.params).length > 0 && t('Parameter'),
  ].filter((x): x is string => typeof x === 'string');
}

/** Drag type of a folder being moved in the column (chats use application/x-vault-chat). */
/** Keyboard and menu moves of a folder slide like a drag (set by AiSidebar to its `useReorder`). */
let slideFolders: (change: () => void) => void = (change) => change();
/** The same hook's state: a long press opens no menu during a drag, a menu that opens ends the press. */
let folderDrag = { dragging: () => false, cancel: () => {} };

/** A chat dropped into a folder (null: out of it): the list slides, the chat lights up in its new place (2.25.1). */
function dropChat(from: Element, id: string, folderId: string | null) {
  animateDrop(from.closest('.ai-chat-list'), () => void updateChat(id, { folderId }), { deep: true, dropped: `chat:${id}` });
}

/** Actions of a folder (right-click on it, its "…" on the folder page). */
export function folderMenu(folder: AiFolderDTO): MenuEntry[] {
  const ids = useAi.getState().folders.map((f) => f.id);
  const at = ids.indexOf(folder.id);
  return [
    { label: t('Neuer Chat im Ordner'), icon: <SquarePen size={14} />, onClick: () => navigate({ name: 'ai', chatId: null, folderId: folder.id }) },
    { label: t('Ordner-Einstellungen …'), icon: <SlidersHorizontal size={14} />, onClick: () => openFolderSettings(folder.id) },
    // 2.25 (package B): with users and groups, role "Ansehen" or "Bearbeiten".
    { label: t('Teilen …'), icon: <Share2 size={14} />, onClick: () => openShareDialog({ kind: 'folder', id: folder.id, name: folder.name }) },
    'separator',
    { label: t('Nach oben'), icon: <ArrowUp size={14} />, hint: 'Alt+↑', disabled: at <= 0, onClick: () => slideFolders(() => moveFolder(folder.id, -1)) },
    { label: t('Nach unten'), icon: <ArrowDown size={14} />, hint: 'Alt+↓', disabled: at < 0 || at >= ids.length - 1, onClick: () => slideFolders(() => moveFolder(folder.id, 1)) },
    'separator',
    {
      label: t('Umbenennen …'),
      icon: <Pencil size={14} />,
      onClick: async () => {
        const name = await prompt({ title: t('Ordner umbenennen'), label: t('Name'), value: folder.name, okLabel: t('Speichern'), maxLength: AI_FOLDER_NAME_MAX });
        if (name?.trim()) await renameFolder(folder.id, name.trim());
      },
    },
    {
      label: t('Ordner löschen'),
      icon: <Trash2 size={14} />,
      danger: true,
      onClick: async () => {
        if (!(await confirm({ title: t('Ordner löschen?'), message: t('Die Chats bleiben erhalten und landen wieder in der Liste.'), okLabel: t('Löschen'), danger: true }))) return;
        await deleteFolder(folder.id);
        if (useAi.getState().draftFolder === folder.id) navigate({ name: 'ai', chatId: null });
      },
    },
  ];
}

/**
 * Actions of a folder someone else shared with the user (2.25): a new chat in it and its page (knowledge and
 * instructions: edited with the role "Bearbeiten", read with "Ansehen"); no sharing, renaming or deleting.
 */
export function sharedFolderMenu(folder: AiSharedFolder): MenuEntry[] {
  return [
    { label: t('Neuer Chat im Ordner'), icon: <SquarePen size={14} />, onClick: () => navigate({ name: 'ai', chatId: null, folderId: folder.id }) },
    {
      label: folder.role === 'editor' ? t('Wissen und Anweisungen …') : t('Wissen und Anweisungen ansehen'),
      icon: <SlidersHorizontal size={14} />,
      onClick: () => navigate({ name: 'ai', chatId: null, folderId: folder.id }),
    },
  ];
}

/** Up to three avatars (users and groups) a folder of the user is shared with (2.25, preview 4). */
export function ShareStack({ folderId, count }: { folderId: string; count: number }) {
  const entries = useAi((s) => s.folderShares[folderId]);
  const label = tn(count, 'Geteilt mit 1 Person oder Gruppe', 'Geteilt mit {n} Personen oder Gruppen');
  if (!entries?.length)
    return (
      <span className="ai-shared-mark" title={label} aria-label={label}>
        <Share2 size={12} aria-hidden />
      </span>
    );
  return (
    <span className="av-stack" title={`${label}: ${entries.map((e) => e.name).join(', ')}`} aria-label={label}>
      {entries.slice(0, 3).map((e) => (
        <ShareAvatar key={`${e.kind}:${e.id}`} entry={e} size={18} />
      ))}
    </span>
  );
}

/** The owner of a folder shared with the user, with the user's role (2.25). */
function OwnerStack({ owner, role }: { owner: UserSummary; role: 'editor' | 'viewer' }) {
  const label = t('Geteilt von {name} · {role}', { name: owner.displayName, role: roleLabel(role) });
  return (
    <span className="av-stack" title={label} aria-label={label}>
      <Avatar id={owner.id} name={owner.displayName} size={18} version={owner.avatarVersion ?? 0} />
    </span>
  );
}

/**
 * The chats of an open folder (2.35): at most `FOLDER_PREVIEW_MAX`, then a link to the folder page with all of them.
 * The open chat beyond the first ten stays visible on its own line; a waiting or failed chat among the hidden ones
 * still shows its mark next to the link.
 */
function FolderChats({ folder, chats, folders, activeId, onOpen, onOpenFolder, more }: { folder: AiFolderDTO; chats: AiChatSummary[]; folders: AiFolderDTO[]; activeId: string | null; onOpen: (id: string) => void; onOpenFolder: (id: string) => void; more?: boolean }) {
  const { shown, extraActive, hidden, total } = folderPreview(chats, activeId);
  return (
    <>
      {shown.map((c) => (
        <ChatItem key={c.id} chat={c} active={c.id === activeId} folders={folders} onOpen={() => onOpen(c.id)} />
      ))}
      {extraActive && (
        <div className="ai-folder-extra">
          <ChatItem chat={extraActive} active folders={folders} onOpen={() => onOpen(extraActive.id)} />
        </div>
      )}
      {hidden.length > 0 && (
        <button type="button" className="ai-folder-all" onClick={() => onOpenFolder(folder.id)} title={t('Alle Chats von „{name}“ auf der Ordnerseite', { name: folder.name })}>
          <span>{more ? t('Alle {n}+ Chats im Ordner', { n: total }) : t('Alle {n} Chats im Ordner', { n: total })}</span>
          <FolderAttention chats={hidden} />
          <ChevronRight size={13} aria-hidden />
        </button>
      )}
    </>
  );
}

/**
 * A folder in the column: its name opens the folder page (a new chat lands right in it, like a ChatGPT project),
 * the arrow folds its chats in and out.
 */
function FolderSection({ folder, chats, folders, activeId, activeFolder, onOpen, onOpenFolder, shared, more }: { folder: AiFolderDTO; chats: AiChatSummary[]; folders: AiFolderDTO[]; activeId: string | null; activeFolder: string | null; onOpen: (id: string) => void; onOpenFolder: (id: string) => void; /** A folder of someone else (2.25, "Mit mir geteilt"): not moved, no presets button, its owner instead of a stack. */ shared?: AiSharedFolder; /** Older chats are not loaded yet: the count may be higher ("n+"). */ more?: boolean }) {
  const key = `ai-folder-${folder.id}`;
  const [open, setOpenState] = useState(() => {
    try {
      return localStorage.getItem(key) !== '0';
    } catch {
      return true;
    }
  });
  const [over, setOver] = useState(false);
  const setOpen = (next: boolean) => {
    setOpenState(next);
    try {
      localStorage.setItem(key, next ? '1' : '0');
    } catch {
      /* ignore */
    }
  };
  // The open chat lies in here (e.g. just started on the folder page): show it.
  const holdsActive = !!activeId && chats.some((c) => c.id === activeId);
  useEffect(() => {
    if (holdsActive && !open) setOpen(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [holdsActive]);
  return (
    <div
      className={`ai-folder ${over ? 'is-drop' : ''}`}
      data-folder={folder.name}
      // Folders move by their head with `useReorder` (2.25.1, Paket A; see AiSidebar); chats still drop in natively.
      data-reorder-key={shared ? undefined : folder.id}
      data-drop-target=""
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('application/x-vault-chat')) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setOver(false);
      }}
      onDrop={(e) => {
        setOver(false);
        const id = e.dataTransfer.getData('application/x-vault-chat');
        if (id) dropChat(e.currentTarget, id, folder.id);
      }}
    >
      <div
        className={`ai-folder-head ${activeFolder === folder.id ? 'active' : ''}`}
        role="button"
        tabIndex={0}
        data-drag-handle={shared ? undefined : ''}
        title={t('Ordner öffnen: neuer Chat in „{name}“', { name: folder.name })}
        onClick={() => onOpenFolder(folder.id)}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          // Alt+↑/↓ moves the folder (like dragging it).
          if (!shared && e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
            e.preventDefault();
            slideFolders(() => moveFolder(folder.id, e.key === 'ArrowUp' ? -1 : 1));
            return;
          }
          if (e.key !== 'Enter' && e.key !== ' ') return;
          e.preventDefault();
          onOpenFolder(folder.id);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          if (folderDrag.dragging()) return;
          folderDrag.cancel();
          openMenu(e, shared ? sharedFolderMenu(shared) : folderMenu(folder));
        }}
      >
        <button
          type="button"
          className="ai-folder-chevron"
          aria-expanded={open}
          aria-label={open ? t('{name} einklappen', { name: folder.name }) : t('{name} aufklappen', { name: folder.name })}
          onClick={(e) => {
            e.stopPropagation();
            setOpen(!open);
          }}
        >
          {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        </button>
        {!shared && <GripVertical size={12} className="ai-folder-grip" aria-hidden />}
        <Folder size={14} />
        <span className="ai-folder-name">{folder.name}</span>
        {shared ? <OwnerStack owner={shared.owner} role={shared.role} /> : !!folder.sharedWith && <ShareStack folderId={folder.id} count={folder.sharedWith} />}
        {!shared && presetNames(folder.settings).length > 0 && (
          // The folder has presets (model, instructions, …): a click shows them (2.21: said what the icon means).
          <button
            type="button"
            className="ai-folder-preset"
            title={t('Voreinstellungen: {list} – ändern …', { list: presetNames(folder.settings).join(', ') })}
            aria-label={t('Voreinstellungen von „{name}“', { name: folder.name })}
            onClick={(e) => {
              e.stopPropagation();
              openFolderSettings(folder.id);
            }}
          >
            <SlidersHorizontal size={12} />
          </button>
        )}
        {/* 2.25.1 (D1): a collapsed folder still shows that a chat in it waits or failed. */}
        {!open && <FolderAttention chats={chats} />}
        <span className="faint">{more ? `${chats.length}+` : chats.length}</span>
      </div>
      {open && <FolderChats folder={folder} chats={chats} folders={folders} activeId={activeId} onOpen={onOpen} onOpenFolder={onOpenFolder} more={more} />}
    </div>
  );
}

/** Collapses or opens the chat column (next to Home at the top). */
function SidebarToggle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <button className="icon-btn ai-sidebar-toggle" title={open ? t('Seitenleiste einklappen') : t('Seitenleiste öffnen')} aria-label={t('Seitenleiste umschalten')} aria-expanded={open} onClick={onToggle}>
      <PanelLeft size={18} />
    </button>
  );
}

/**
 * A row of the column (icon and label); folded into the rail it keeps its icon exactly where it was and drops the
 * label (2.13.1: every icon of Ask AI's column has one fixed place, like in the Claude app).
 */
function NavRow({ icon, label, name, title, compact = false, active, onClick, count }: { icon: ReactNode; label: string; name?: string; title?: string; compact?: boolean; active?: boolean; onClick: () => void; count?: number }) {
  return (
    <button type="button" className={`ai-nav-item ${active ? 'active' : ''}`} title={title ?? (compact ? label : undefined)} aria-label={name ?? label} aria-pressed={active} onClick={onClick}>
      {icon}
      {!compact && <span className="ai-nav-label">{label}</span>}
      {/* 2.22: what needs the user (yellow like the badge "braucht dich"); the name of the row says it for screen readers. */}
      {!!count && (
        <span className="ai-nav-count" aria-hidden="true">
          {count > 99 ? '99+' : count}
        </span>
      )}
    </button>
  );
}

/** The place of a row that depends on the settings while they load (2.24): same height, icon and label as quiet bars. */
function NavSkeleton({ icon, label, compact = false }: { icon: ReactNode; label: string; compact?: boolean }) {
  return (
    <div className="ai-nav-item ai-nav-skeleton" aria-hidden="true">
      {icon}
      {!compact && <span className="ai-nav-label">{label}</span>}
    </div>
  );
}

/** The settings are still on their way (not failed: then the rows they would offer stay away). */
const useConfigLoading = () => useAi((s) => s.config === null && s.configError === null);

/** The file library "Dateien" (2.23; was the gallery of pictures, 2.17.0): with uploads or the image generation. */
function GalleryRow({ compact = false, onClose }: { compact?: boolean; onClose?: () => void }) {
  const on = useAi((s) => !!s.config && (s.config.files.enabled || !!s.config.imageGen));
  const loading = useConfigLoading();
  // Active from the route (2.24): re-rendered on every hash change, not read once from location.hash.
  const route = useRoute();
  const active = route.name === 'ai' && !!route.gallery;
  const state = configRowState(loading, on);
  if (state === 'placeholder') return <NavSkeleton icon={<FolderOpen size={16} />} label={t('Dateien')} compact={compact} />;
  if (state === 'hidden') return null;
  return (
    <NavRow
      icon={<FolderOpen size={16} />}
      label={t('Dateien')}
      compact={compact}
      active={active}
      onClick={() => {
        navigate({ name: 'ai', chatId: null, gallery: true });
        onClose?.();
      }}
    />
  );
}

/** The gallery "Meine Apps" (2.20), while the admin allows views or mini apps. */
function AppsRow({ compact = false, onClose }: { compact?: boolean; onClose?: () => void }) {
  const on = useAi((s) => !!s.config && (s.config.tools.ui !== false || s.config.tools.apps !== false));
  const loading = useConfigLoading();
  const route = useRoute();
  const active = route.name === 'ai' && !!route.apps;
  const state = configRowState(loading, on);
  if (state === 'placeholder') return <NavSkeleton icon={<LayoutGrid size={16} />} label={t('Meine Apps')} compact={compact} />;
  if (state === 'hidden') return null;
  return (
    <NavRow
      icon={<LayoutGrid size={16} />}
      label={t('Meine Apps')}
      compact={compact}
      active={active}
      onClick={() => {
        navigate({ name: 'ai', chatId: null, apps: true });
        onClose?.();
      }}
    />
  );
}

/** Scheduled tasks (2.22), while the admin allows them; the count of runs that need the user. */
function TasksRow({ compact = false, onClose }: { compact?: boolean; onClose?: () => void }) {
  const on = useAi((s) => !!s.config?.automation?.schedules);
  const loading = useConfigLoading();
  const { count, enabled } = useScheduleBadge();
  useScheduleBadgePolling(on);
  const route = useRoute();
  const active = route.name === 'ai' && !!route.tasks;
  const label = t('Geplante Aufgaben');
  // Until the server has said whether the feature is on, the row keeps its place (2.24: no flash and vanish).
  const state = configRowState(loading, on, enabled);
  if (state === 'placeholder') return <NavSkeleton icon={<CalendarClock size={16} />} label={label} compact={compact} />;
  if (state === 'hidden') return null;
  const name = count ? tn(count, '{label}, 1 Aufgabe braucht dich', '{label}, {n} Aufgaben brauchen dich', { label }) : label;
  return (
    <NavRow
      icon={<CalendarClock size={16} />}
      label={label}
      name={name}
      title={compact || count ? name : undefined}
      compact={compact}
      active={active}
      count={count}
      onClick={() => {
        navigate({ name: 'ai', chatId: null, tasks: true });
        onClose?.();
      }}
    />
  );
}

/** Home as a row (start page). */
function HomeRow({ compact = false }: { compact?: boolean }) {
  return <NavRow icon={<Home size={16} />} label={t('Startseite')} name={t('Zur Startseite')} compact={compact} onClick={() => void navigateHome()} />;
}

/** The gear as a row at the bottom, above the account. */
function SettingsRow({ compact = false }: { compact?: boolean }) {
  const key = useHotkeyLabel('settings.open');
  return <NavRow icon={<Settings size={16} />} label={t('Einstellungen')} title={withHotkey(t('Einstellungen'), key)} compact={compact} onClick={() => useApp.getState().openSettings()} />;
}

/** Tag chips shown at once; the others are behind "+". */
const TAG_CHIPS = 8;

/**
 * The tag filter of the column (2.19, K10): the tags in use as chips (most used first), an active one with "×";
 * several active ones narrow the list down (each must be there). More tags than fit: "+" lists the rest.
 */
function TagFilter({ chats, active, onChange }: { chats: AiChatSummary[]; active: string[]; onChange: (next: string[]) => void }) {
  const counts = tagCounts(chats);
  if (!counts.length && !active.length) return null;
  const toggle = (tag: string) => onChange(active.includes(tag) ? active.filter((x) => x !== tag) : [...active, tag]);
  const shown = [...active, ...counts.map(([tag]) => tag).filter((tag) => !active.includes(tag))].slice(0, Math.max(TAG_CHIPS, active.length));
  const rest = counts.filter(([tag]) => !shown.includes(tag));
  return (
    <div className="ai-tag-filter" role="group" aria-label={t('Nach Tags filtern')}>
      {shown.map((tag) => {
        const on = active.includes(tag);
        return (
          <button key={tag} type="button" className={`ai-ctag ${on ? '' : 'off'}`} aria-pressed={on} title={on ? t('Filter „{tag}“ entfernen', { tag }) : t('Nur Chats mit „{tag}“', { tag })} onClick={() => toggle(tag)}>
            #{tag}
            {on && <X size={11} aria-hidden />}
          </button>
        );
      })}
      {rest.length > 0 && (
        <button type="button" className="ai-ctag off" title={t('Weitere Tags')} aria-label={t('Weitere Tags')} onClick={(e) => openMenu(e, rest.map(([tag, n]) => ({ label: `#${tag}`, hint: String(n), onClick: () => toggle(tag) })))}>
          +
        </button>
      )}
    </div>
  );
}

/**
 * Left column like in the Claude app: collapse at the top left, then start page, new chat, search and archive as
 * rows, the folders, the history by date (the only part that scrolls), and settings and the account at the bottom.
 * The rail (AiRail) has the same rows without labels, so nothing moves when it folds.
 */
export function AiSidebar({ activeId, activeFolder = null, onClose, onToggle, focusSearch, onLogout }: { activeId: string | null; activeFolder?: string | null; onClose?: () => void; onToggle: () => void; focusSearch?: number; onLogout?: () => void }) {
  const { chats, chatsMore, folders, results, resultsFor, archived, shared } = useAi();
  // 2.25.1 (B): chats and folders load with the config; until then placeholders, not "Noch keine Chats".
  const listLoading = useConfigLoading();
  /** Folders are dragged by their head like the vault cards (2.25.1, Paket A; before: HTML5 drag). */
  const folderReorder = useReorder({
    axis: 'y',
    handle: '[data-drag-handle]',
    // The head is one big button: a drag may start anywhere on it but its own buttons.
    ignore: 'button, input, textarea, a',
    onReorder: (from, to) => void reorderFolders(moveIndex(folders.map((f) => f.id), from, to)),
  });
  slideFolders = folderReorder.animate;
  folderDrag = { dragging: folderReorder.isDragging, cancel: folderReorder.cancel };
  const [query, setQuery] = useState('');
  // Tag filter (2.19, K10): tags no chat carries any more drop out of it.
  const [tagFilter, setTagFilter] = useState<string[]>([]);
  const search = useRef<HTMLInputElement>(null);
  const showArchive = archived !== null;
  // In the archive view the search looks in the archive (Q-47).
  useEffect(() => {
    const h = setTimeout(() => void searchChats(query, showArchive), 200);
    return () => clearTimeout(h);
  }, [query, showArchive]);
  // Searching from two letters on; until the answer for this very query is there, it says so (results of the
  // query before stay, faded).
  const searching = query.trim().length >= SEARCH_MIN;
  const busy = searching && resultsFor !== searchKey(query, showArchive);
  useEffect(() => {
    if (focusSearch) search.current?.focus();
  }, [focusSearch]);
  const open = (id: string) => {
    navigate({ name: 'ai', chatId: id });
    onClose?.();
  };
  const openFolderPage = (id: string) => {
    navigate({ name: 'ai', chatId: null, folderId: id });
    onClose?.();
  };
  const loose = useMemo(() => chats.filter((c) => isLoose(c, folders, shared)), [chats, folders, shared]);
  // "Mit mir geteilt" at the top (2.25, variant A): folders of others with their chats, then single shared chats.
  const sharedList = useMemo(() => sharedSections(shared, chats), [shared, chats]);
  const listed = showArchive ? archived : chats;
  const activeTags = useMemo(() => tagFilter.filter((f) => listed.some((c) => (c.tags ?? []).some((tag) => tag === f || tag.startsWith(`${f}/`)))), [tagFilter, listed]);
  const filtered = useMemo(() => (activeTags.length ? byLastUse(filterByTags(listed, activeTags)) : null), [activeTags, listed]);
  const newFolder = async () => {
    const name = await prompt({ title: t('Neuer Ordner'), label: t('Name'), okLabel: t('Erstellen'), maxLength: AI_FOLDER_NAME_MAX });
    if (name?.trim()) await createFolder(name.trim());
  };
  return (
    <aside className="ai-sidebar" aria-label={t('Chats')}>
      <div className="ai-sidebar-top">
        <SidebarToggle open onToggle={onToggle} />
      </div>
      <div className="ai-sidebar-nav">
        <HomeRow />
        <NavRow
          icon={<SquarePen size={16} />}
          label={t('Neuer Chat')}
          onClick={() => {
            navigate({ name: 'ai', chatId: null });
            onClose?.();
          }}
        />
        <label className="ai-nav-item ai-sidebar-search">
          <Search size={16} />
          <input ref={search} type="search" value={query} placeholder={t('Chats durchsuchen')} aria-label={t('Chats durchsuchen')} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && query && (e.stopPropagation(), setQuery(''))} />
          {query && (
            <button className="icon-btn small" aria-label={t('Suche leeren')} onClick={() => setQuery('')}>
              <X size={13} />
            </button>
          )}
        </label>
        <NavRow icon={<Archive size={16} />} label={t('Archiv')} active={showArchive} onClick={() => void loadArchive(!showArchive)} />
        {/* The gallery of the pictures made (2.17.0), while the image generation is on for the user. */}
        <GalleryRow onClose={onClose} />
        <AppsRow onClose={onClose} />
        <TasksRow onClose={onClose} />
      </div>
      {/* Always there, so that screen readers hear each change: "Suche …", "{n} Treffer", "Keine Treffer" (Q-47). */}
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {searchAnnouncement(searching, busy, results?.length ?? 0)}
      </div>
      <nav className="ai-chat-list">
        {!searching && <TagFilter chats={listed} active={activeTags} onChange={setTagFilter} />}
        {searching ? (
          <div className={`ai-search-results ${busy ? 'is-busy' : ''}`} aria-busy={busy}>
            <div className="ai-group-label">{showArchive ? t('Treffer im Archiv') : t('Treffer')}</div>
            {busy && (
              <div className="ai-search-status">
                <Loader2 size={13} className="spin" /> {t('Suche …')}
              </div>
            )}
            {results?.length ? (
              <div className="ai-search-hits">
                {results.map((h) => (
                  <SearchHitItem
                    key={h.id}
                    hit={h}
                    active={h.id === activeId}
                    folders={folders}
                    onOpen={() => {
                      void openChatHit(h);
                      onClose?.();
                    }}
                  />
                ))}
              </div>
            ) : (
              !busy && <EmptyState compact title={t('Keine Treffer')} />
            )}
          </div>
        ) : filtered ? (
          <>
            {filtered.map((c) => (
              <ChatItem key={c.id} chat={c} active={c.id === activeId} folders={folders} onOpen={() => open(c.id)} />
            ))}
            <div className="hint ai-tag-hint">{t('{n} von {total} Chats', { n: filtered.length, total: listed.length })}</div>
          </>
        ) : showArchive ? (
          <>
            <div className="ai-group-label">{t('Archiv')}</div>
            {archived.length ? byLastUse(archived).map((c) => <ChatItem key={c.id} chat={c} active={c.id === activeId} folders={folders} onOpen={() => open(c.id)} />) : <EmptyState compact title={t('Keine archivierten Chats')} />}
          </>
        ) : (
          <>
            {hasShared(shared) && (
              <div className="ai-shared" aria-label={t('Mit mir geteilt')} role="group">
                <div className="ai-group-label ai-group-head ai-shared-head">
                  <span>{t('Mit mir geteilt')}</span>
                </div>
                {sharedList.folders.map(({ folder: f, chats: list }) => (
                  <FolderSection key={f.id} folder={f} shared={f} folders={folders} chats={list} activeId={activeId} activeFolder={activeFolder} onOpen={open} onOpenFolder={openFolderPage} />
                ))}
                {sharedList.chats.map((c) => (
                  <ChatItem key={c.id} chat={c} active={c.id === activeId} folders={folders} onOpen={() => open(c.id)} />
                ))}
              </div>
            )}
            <div className="ai-group-label ai-group-head">
              {/* The heading of the list: "Folders" in English, the field "Ordner" stays "Folder" (Q-129). */}
              <span>{tx('Überschrift', 'Ordner')}</span>
              <span className="ai-group-actions">
                {/* ChatGPT / Claude export (2.19, K10). */}
                <button className="icon-btn small" title={t('Chats importieren …')} aria-label={t('Chats importieren …')} onClick={openImportDialog}>
                  <FileUp size={14} />
                </button>
                <button className="icon-btn small" title={t('Neuer Ordner')} aria-label={t('Neuer Ordner')} onClick={() => void newFolder()}>
                  <Plus size={14} />
                </button>
              </span>
            </div>
            <div className="ai-folders" ref={folderReorder.ref}>
              {folders.map((f) => (
                <FolderSection key={f.id} folder={f} folders={folders} chats={byLastUse(chats.filter((c) => c.folderId === f.id))} activeId={activeId} activeFolder={activeFolder} onOpen={open} onOpenFolder={openFolderPage} more={chatsMore} />
              ))}
            </div>
            <div
              className="ai-loose"
              onDragOver={(e) => e.dataTransfer.types.includes('application/x-vault-chat') && e.preventDefault()}
              onDrop={(e) => {
                const id = e.dataTransfer.getData('application/x-vault-chat');
                if (id) dropChat(e.currentTarget, id, null);
              }}
            >
              {groupByDate(loose).map(([label, list]) => (
                <div key={label} className="ai-group">
                  <div className="ai-group-label">{label}</div>
                  {list.map((c) => (
                    <ChatItem key={c.id} chat={c} active={c.id === activeId} folders={folders} onOpen={() => open(c.id)} />
                  ))}
                </div>
              ))}
              {!chats.length && (listLoading ? <Skeleton variant="rows" count={3} height={32} className="ai-chats-skel" /> : <EmptyState compact title={t('Noch keine Chats')} />)}
              {/* Older chats page by page (2.24, K1-07). */}
              {chatsMore && (
                <button type="button" className="btn ghost small ai-chats-more" onClick={() => void loadOlderChats()}>
                  {t('Ältere Chats laden')}
                </button>
              )}
            </div>
          </>
        )}
      </nav>
      <div className="ai-sidebar-foot">
        <SettingsRow />
        <ProfileButton onLogout={onLogout} />
      </div>
      <ResizeHandle spec={SIDEBAR_WIDTHS.ai} side="right" onCollapse={onToggle} />
    </aside>
  );
}

/** The collapsed column (desktop): the column's rows without their labels – every icon stays exactly where it was. */
export function AiRail({ onToggle, onSearch, onLogout }: { onToggle: () => void; onSearch: () => void; onLogout?: () => void }) {
  const archived = useAi((s) => s.archived);
  return (
    <aside className="ai-sidebar is-rail" aria-label={t('Chats')}>
      <div className="ai-sidebar-top">
        <SidebarToggle open={false} onToggle={onToggle} />
      </div>
      <div className="ai-sidebar-nav">
        <HomeRow compact />
        <NavRow icon={<SquarePen size={16} />} label={t('Neuer Chat')} compact onClick={() => navigate({ name: 'ai', chatId: null })} />
        <NavRow icon={<Search size={16} />} label={t('Chats durchsuchen')} compact onClick={onSearch} />
        {/* Same order as the column (2.24): the archive before the files, apps and tasks. */}
        <NavRow
          icon={<Archive size={16} />}
          label={t('Archiv')}
          compact
          active={archived !== null}
          onClick={() => {
            onToggle();
            void loadArchive(true);
          }}
        />
        <GalleryRow compact />
        <AppsRow compact />
        <TasksRow compact />
      </div>
      <div className="spacer" />
      <div className="ai-sidebar-foot">
        <SettingsRow compact />
        <ProfileButton onLogout={onLogout} compact />
      </div>
    </aside>
  );
}

/**
 * Picture and name at the bottom left, below settings (as in the Claude app): opens the account (profile, password,
 * devices). The dialog goes to <body>: inside the sticky column the chat's own layers would cover it.
 */
function ProfileButton({ onLogout, compact = false }: { onLogout?: () => void; compact?: boolean }) {
  const user = useApp((s) => s.user);
  const [open, setOpen] = useState(false);
  if (!user) return null;
  return (
    <>
      <button type="button" className={compact ? 'ai-profile is-compact' : 'ai-profile'} title={t('Konto')} aria-label={t('Konto: {name}', { name: user.displayName })} onClick={() => setOpen(true)}>
        <Avatar id={user.id} name={user.displayName} version={user.avatarVersion} size={22} />
        {!compact && <span className="ai-profile-name">{user.displayName}</span>}
      </button>
      {open && createPortal(<AccountDialog onClose={() => setOpen(false)} onLogout={onLogout} />, document.body)}
    </>
  );
}

/** The gear as a button: in the header on phones without the drawer (the column has it as a row). */
export function SettingsButton() {
  const key = useHotkeyLabel('settings.open');
  return (
    <button className="icon-btn" title={withHotkey(t('Einstellungen'), key)} aria-label={t('Einstellungen')} onClick={() => useApp.getState().openSettings()}>
      <Settings size={18} />
    </button>
  );
}

/** Home as a button: in the header on phones (the column has it as a row). */
export function HomeButton() {
  return (
    <button className="icon-btn ai-home" title={t('Zur Startseite')} aria-label={t('Zur Startseite')} onClick={() => void navigateHome()}>
      <Home size={18} />
    </button>
  );
}
