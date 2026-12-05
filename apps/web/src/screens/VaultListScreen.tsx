import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { openSearchHit } from '../lib/search-jump';
import { Archive, BookOpen, Orbit, FileArchive, FolderPlus, GraduationCap, MessageSquare, Pencil, Plus, RefreshCw, Search, Settings, Shield, X } from 'lucide-react';
import { can, type OverviewDTO, type OverviewSection, type VaultDTO, type VaultGroupDTO, type VaultSearchResult, type AiChatSearchHit, type SearchHit } from '@vault/shared';
import { api } from '../lib/connection';
import { navigate } from '../lib/router';
import { toast, toastError, useApp } from '../lib/store';
import { ariaShortcut, formatShortcut } from '../lib/util';
import { Avatar, EmptyState, Logo, Modal, confirm, openMenu, prompt } from '../components/ui';
import { CourseBadge } from '../components/CourseBadge';
import { HitThumb } from '../components/HitThumb';
import { Segmented } from '../components/settings-ui';
import { askFromSearch, AskAiRow, useSearchAi } from './ai/search-ask';
import { AccountDialog } from './AccountDialog';
import { VaultSection, openVault, sortVaults, type VaultActions } from './overview/sections';
import { StandaloneVaultSettings } from './overview/StandaloneVaultSettings';
import { moveIndex, useReorder } from '../lib/reorder';
import { HomeWidgets, startCustomizing, useWidgetEditor } from './overview/Widgets';
import { VaultIcon } from '../components/VaultIcon';
import { openVaultGraph } from '../components/VaultGalaxy';
import { openSpotlight } from '../components/SpotlightSearch';
import { radiusVars, useSettings } from '../lib/settings';
import { SPACE_SEARCH_MAX, spaceSearchSkipped, spaceSearchVaults } from './overview/SpaceWidgets';
import { HOTKEY_EVENT, hotkeyNow, matchesSpec, useHotkey, useHotkeyLabel, withHotkey } from '../lib/hotkeys';
import { useAiAvailable } from '../lib/ai';
import { loadAi, openChatHit, useAi } from './ai/store';
import { usePresence } from '../lib/presence';
import { t } from '@vault/shared';
import { importSummary, skippedSummary } from '../lib/counts';
import { firstResult, useResultNav, type ResultNav } from '../lib/result-nav';

import { AppTopbar } from '../components/AppTopbar';
import { ThemeBubbles } from '../components/ThemeBubbles';
import { ChannelDock } from '../components/ChannelDock';

/** Kanäle (2.35 P4b v2): 4 columns, 2 on phones (the main grid shows cols × 3 places per page). */
const CHANNEL_PHONE = '(max-width: 640px)';
function useChannelCols(): number {
  const query = () => (typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(CHANNEL_PHONE) : null);
  const [phone, setPhone] = useState(() => !!query()?.matches);
  useEffect(() => {
    const q = query();
    if (!q) return;
    const on = () => setPhone(q.matches);
    q.addEventListener?.('change', on);
    return () => q.removeEventListener?.('change', on);
  }, []);
  return phone ? 2 : 4;
}

/** Unified 3-Zone Topbar (re-exported as OverviewTopbar for existing overview/learn/archive screens). */
export function OverviewTopbar({ onLogout, children }: { onLogout: () => void; children?: ReactNode }) {
  return <AppTopbar onLogout={onLogout} leftExtra={children} />;
}

interface SearchProps {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  label: string;
  /** Opened by Cmd/Ctrl+F (see useOverviewSearchKey) or the magnifier button. */
  open: boolean;
  /** Changes on every Cmd/Ctrl+F: focuses (and selects) the field again, also when it is already open. */
  focusSignal?: number;
  /** Changes when the user started typing on the page: focus with the caret at the end (nothing selected). */
  typedSignal?: number;
  onOpenChange: (open: boolean) => void;
  /** Account setting: always visible. */
  always: boolean;
  /** Enter in the field (with text): ask the AI or open the first result. */
  onSubmit?: () => void;
  /** The visible field (for the move into the chat input). */
  fieldRef?: React.Ref<HTMLDivElement>;
  /** The query is being handed over to the AI. */
  busy?: boolean;
  /** Arrow keys through the results below (2.24, N-02): the combobox attributes and the list's keys. */
  nav?: Pick<ResultNav, 'inputProps' | 'onKey'>;
}

/**
 * Cmd/Ctrl+F of the overview pages: opens the search. Listens on the page level in the capture phase
 * (not in the field, which remounts when it moves between the widget and the search slot), so nothing
 * on the page can swallow the key and the browser's own find bar never takes over. Keys typed inside
 * the custom widget's frame arrive as a HOTKEY_EVENT.
 */
/** Whether a key press is plain typing that may open the start page's search (no field, dialog or overlay has it). */
export function typesIntoPage(e: KeyboardEvent): boolean {
  if (e.isComposing || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return false;
  // One printable character; the space bar alone would also scroll or press a focused button.
  if (e.key.length !== 1 || e.key === ' ') return false;
  const target = e.target as HTMLElement | null;
  if (target?.closest?.('input, textarea, select, [contenteditable=""], [contenteditable="true"], iframe')) return false;
  if (useWidgetEditor.getState().customizing) return false;
  return !document.querySelector('.modal-backdrop, [role=dialog][aria-modal=true], .spotlight, .context-menu, .vault-galaxy');
}

/**
 * Cmd/Ctrl+F (the `home.search` shortcut) opens the page's search; with `onType` plain typing does too and hands
 * over the first character.
 */
export function useOverviewSearchKey(onOpen: () => void, onType?: (text: string) => void) {
  const spec = useHotkey('home.search');
  const open = useRef(onOpen);
  open.current = onOpen;
  const type = useRef(onType);
  type.current = onType;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (type.current && typesIntoPage(e)) {
        e.preventDefault();
        type.current(e.key);
        return;
      }
      if (!spec || e.isComposing || !matchesSpec(e, spec)) return;
      // Over the vault graph the page's search is hidden: Spotlight (which lies above the graph) searches instead.
      if (document.querySelector('.vault-galaxy') && !document.querySelector('.modal-backdrop, .spotlight')) {
        e.preventDefault();
        e.stopPropagation();
        openSpotlight();
        return;
      }
      // Modal dialogs (also Spotlight) keep their own behaviour.
      if (document.querySelector('.modal-backdrop, [role=dialog][aria-modal=true]')) return;
      e.preventDefault();
      e.stopPropagation();
      open.current();
    };
    const onForward = (e: Event) => {
      if (spec && (e as CustomEvent<string>).detail === 'home.search' && !document.querySelector('.modal-backdrop, [role=dialog][aria-modal=true]')) open.current();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener(HOTKEY_EVENT, onForward);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener(HOTKEY_EVENT, onForward);
    };
  }, [spec]);
}

/**
 * Search field of the overview pages. Hidden until Cmd/Ctrl+F (or the magnifier button) opens it;
 * closes again when it loses focus while empty. With the account setting it is always visible.
 */
export function OverviewSearch({ value, onChange, placeholder, label, open, focusSignal = 0, typedSignal = 0, onOpenChange, always, onSubmit, fieldRef, busy = false, nav }: SearchProps) {
  const input = useRef<HTMLInputElement>(null);
  const visible = always || open || value !== '';
  const presence = usePresence(visible, 180);
  const spec = useHotkey('home.search');
  const kbd = spec ? formatShortcut(spec) : '';
  // Focus when it was just opened or the shortcut was pressed again (the input may mount a frame later).
  useEffect(() => {
    if (!open && !focusSignal) return;
    const focus = () => {
      input.current?.focus();
      if (focusSignal) input.current?.select();
    };
    if (input.current) return focus();
    const raf = requestAnimationFrame(focus);
    return () => cancelAnimationFrame(raf);
  }, [open, focusSignal]);
  useEffect(() => {
    if (!typedSignal) return;
    const focus = () => {
      const el = input.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    };
    if (input.current) return focus();
    const raf = requestAnimationFrame(focus);
    return () => cancelAnimationFrame(raf);
  }, [typedSignal]);
  if (!presence.mounted) return null;
  const close = () => {
    if (!always) onOpenChange(false);
  };
  return (
    // The wrapper folds its height away while the field fades out, so the content below glides up.
    <div className={`overview-search-wrap ${always ? '' : `collapsible is-${presence.state}`}`}>
      <div className="overview-search-fold">
        <div ref={fieldRef} className={`overview-search ${busy ? 'is-sending' : ''}`}>
          <Search size={18} className="overview-search-icon" />
          <input
            ref={input}
            type="search"
            value={value}
            readOnly={busy}
            onChange={(e) => onChange(e.target.value)}
            onBlur={() => {
              if (!value) close();
            }}
            {...nav?.inputProps}
            onKeyDown={(e) => {
              // A highlighted result takes Enter; the arrows, Home/End walk through the results.
              if (value.trim() && nav?.onKey(e)) return;
              if (e.key === 'Enter' && onSubmit && value.trim() && !e.nativeEvent.isComposing) {
                e.preventDefault();
                onSubmit();
                return;
              }
              if (e.key !== 'Escape') return;
              e.preventDefault();
              onChange('');
              close();
              input.current?.blur();
            }}
            placeholder={placeholder}
            aria-label={label}
            aria-keyshortcuts={spec ? ariaShortcut(spec) : undefined}
          />
          {value ? (
            <button
              className="icon-btn small"
              // Keep the focus in the field: the click must not close the search via blur first.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                onChange('');
                if (always) input.current?.focus();
                else close();
              }}
              aria-label={t('Suche leeren')}
            >
              <X size={15} />
            </button>
          ) : (
            kbd && <kbd className="overview-search-kbd hide-mobile">{kbd}</kbd>
          )}
        </div>
      </div>
    </div>
  );
}

/** Toolbar buttons next to the page title: reload the vaults and open the search. */
export function OverviewTitleActions({ onReload, searchVisible, onSearch }: { onReload: () => Promise<unknown>; searchVisible: boolean; onSearch: () => void }) {
  const [busy, setBusy] = useState(false);
  const searchKey = useHotkeyLabel('home.search');
  return (
    <>
      <button
        className="icon-btn"
        title={t('Vaults neu laden')}
        aria-label={t('Vaults neu laden')}
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await onReload();
          } finally {
            setBusy(false);
          }
        }}
      >
        <RefreshCw size={16} className={busy ? 'spin' : ''} />
      </button>
      {!searchVisible && (
        <button className="icon-btn" title={withHotkey(t('Suchen'), searchKey)} aria-label={t('Suche öffnen')} onClick={onSearch}>
          <Search size={16} />
        </button>
      )}
    </>
  );
}

/** Shared vault actions of the overview and the archive (state changes are optimistic). */
export function useVaultActions(vaults: VaultDTO[] | null, setVaults: (fn: (v: VaultDTO[] | null) => VaultDTO[] | null) => void, reload: () => void, onEditSettings?: (v: VaultDTO) => void): VaultActions {
  const me = useApp((s) => s.user);
  const patchLocal = (id: string, patch: Partial<VaultDTO>) => setVaults((list) => list?.map((v) => (v.id === id ? { ...v, ...patch } : v)) ?? null);
  const save = async (id: string, patch: { groupId?: string | null; position?: number | null; archived?: boolean }) => {
    try {
      await api.setVaultState(id, patch);
    } catch (e) {
      toastError(e);
      reload();
    }
  };
  /** Stores a manual order: positions 1..n for the given list (only changed ones are sent). */
  const applyOrder = (ordered: VaultDTO[], extra: Record<string, { groupId: string | null }> = {}) => {
    ordered.forEach((v, i) => {
      const position = i + 1;
      const groupPatch = extra[v.id];
      if (v.position === position && !groupPatch) return;
      patchLocal(v.id, { position, ...(groupPatch ?? {}) });
      void save(v.id, { position, ...(groupPatch ?? {}) });
    });
  };
  return {
    open: (v) => openVault(v),
    moveTo: (v, groupId) => {
      patchLocal(v.id, { groupId, position: null });
      void save(v.id, { groupId, position: null });
    },
    moveBy: (v, delta, list) => {
      const i = list.findIndex((x) => x.id === v.id);
      const next = [...list];
      next.splice(i, 1);
      next.splice(Math.max(0, Math.min(next.length, i + delta)), 0, v);
      applyOrder(next);
    },
    archive: (v, archived) => {
      setVaults((list) => list?.filter((x) => x.id !== v.id) ?? null);
      void save(v.id, { archived }).then(() => toast(archived ? t('„{name}“ archiviert', { name: v.name }) : t('„{name}“ ist wieder auf der Startseite', { name: v.name }), 'success'));
    },
    leave: async (v) => {
      if (!me || !(await confirm({ title: t('Vault verlassen?'), message: t('Du verlierst den Zugriff auf „{name}“.', { name: v.name }), okLabel: t('Verlassen'), danger: true }))) return;
      try {
        await api.removeMember(v.id, me.id);
        reload();
      } catch (err) {
        toastError(err);
      }
    },
    rename: async (v) => {
      const name = await prompt({ title: t('Vault umbenennen'), label: t('Name'), value: v.name, okLabel: t('Umbenennen'), maxLength: 100 });
      if (!name || name === v.name) return;
      try {
        const updated = await api.updateVault(v.id, { name });
        patchLocal(v.id, { name: updated.name });
        toast(t('„{name}“ umbenannt', { name: updated.name }), 'success');
      } catch (e) {
        toastError(e);
      }
    },
    editDescription: async (v) => {
      const description = await prompt({ title: t('Beschreibung ändern'), label: t('Beschreibung von „{name}“', { name: v.name }), value: v.description, okLabel: t('Speichern'), multiline: true, allowEmpty: true, maxLength: 500, hint: t('Leer lassen, um die Beschreibung zu entfernen. Strg/⌘+Enter speichert.') });
      if (description === null || description === v.description) return;
      try {
        const updated = await api.updateVault(v.id, { description });
        patchLocal(v.id, { description: updated.description });
      } catch (e) {
        toastError(e);
      }
    },
    editSettings: onEditSettings ?? (() => {}),
    drop: (id, groupId, before, list) => {
      const v = vaults?.find((x) => x.id === id);
      if (!v) return;
      const moved = { ...v, groupId };
      const without = list.filter((x) => x.id !== id);
      const at = before ? without.findIndex((x) => x.id === before.id) : without.length;
      without.splice(at < 0 ? without.length : at, 0, moved);
      if ((v.groupId ?? null) !== groupId) applyOrder(without, { [id]: { groupId } });
      else applyOrder(without);
    },
  };
}

/**
 * The start page as last shown (per user): coming back from a vault or the chat it stands there at once and is
 * refreshed in the background, instead of "Lade …" and the content popping in a moment later.
 */
let lastHome: { user: string; vaults: VaultDTO[] | null; overview: OverviewDTO | null } | null = null;

export function VaultListScreen({ onLogout, spaceId = null }: { onLogout: () => void; spaceId?: string | null }) {
  const user = useApp((s) => s.user);
  const cached = lastHome && lastHome.user === user?.id ? lastHome : null;
  const [vaults, setVaults] = useState<VaultDTO[] | null>(cached?.vaults ?? null);
  const [overview, setOverview] = useState<OverviewDTO | null>(cached?.overview ?? null);
  useEffect(() => {
    if (user) lastHome = { user: user.id, vaults, overview };
  }, [user, vaults, overview]);
  const [creating, setCreating] = useState(false);
  const [createTargetGroupId, setCreateTargetGroupId] = useState<string | null>(null);
  const [settingsVaultId, setSettingsVaultId] = useState<string | null>(null);
  const openCreate = (groupId: string | null = null) => {
    setCreateTargetGroupId(groupId);
    setCreating(true);
  };
  const [query, setQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [reloads, setReloads] = useState(0);
  const alwaysShowSearch = useSettings((s) => s.settings.overview.alwaysShowSearch);
  const newGroupRef = useRef<() => Promise<void>>(async () => {});
  const home = useSettings((s) => s.settings.home);
  /** Last height of the widget area, so the search can take exactly its place. */
  const widgetsHeight = useRef(0);
  const observer = useRef<ResizeObserver | null>(null);
  const widgetsSlot = useCallback((el: HTMLDivElement | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!el) return;
    widgetsHeight.current = el.getBoundingClientRect().height;
    observer.current = new ResizeObserver(() => {
      widgetsHeight.current = el.getBoundingClientRect().height;
    });
    observer.current.observe(el);
  }, []);

  const load = useCallback(
    () =>
      Promise.all([
        api.vaults().then(setVaults),
        api.overview().then(setOverview),
      ])
        .then(() => setReloads((n) => n + 1))
        .catch(toastError),
    [],
  );
  useEffect(() => {
    void load();
  }, [load]);
  /** The search is part of the page (Spotlight is the separate overlay, available everywhere). */
  // An own space with vault groups has no "Meine Vaults" row (and its magnifier): its search stays open (2.34).
  const activeSpace = home.spaces.find((s) => s.id === (spaceId || 'default')) ?? home.spaces[0];
  const rootTheme = useSettings((s) => s.settings.appearance.appTheme);
  const isCustomSpace = !!activeSpace && activeSpace.id !== 'default';
  const spaceHasVaultsWidget = !!activeSpace?.widgets.some((w) => w.type === 'vaults' && w.enabled);
  // Kanäle: the channel menu (full-height page, main grid, bar); a space with its own Vaults widget keeps its layout.
  const channels = (activeSpace && activeSpace.theme !== 'inherit' ? activeSpace.theme : rootTheme) === 'channels' && !(isCustomSpace && spaceHasVaultsWidget);
  const channelCols = useChannelCols();
  const spaceLayout = activeSpace?.layout;
  const ownSpace = spaceId && spaceId !== 'default' ? home.spaces.find((s) => s.id === spaceId) : undefined;
  const showSearchPref = !isCustomSpace || spaceLayout?.showSearch !== false;
  const always = showSearchPref && (!!alwaysShowSearch || (!!ownSpace && spaceHasVaultsWidget));
  const searchVisible = always || searchOpen || query !== '';
  const actions = useVaultActions(vaults, setVaults, () => void load(), (v) => setSettingsVaultId(v.id));
  const searching = !!query.trim();
  const hideWidgetsOnSearch = spaceLayout?.hideWidgetsOnSearch ?? home.hideWidgetsOnSearch;
  const replaceWidgetsWithSearch = spaceLayout?.replaceWidgetsWithSearch ?? home.replaceWidgetsWithSearch;
  const showVaultsHeader = spaceLayout?.showVaultsHeader ?? home.showVaultsHeader;
  const replace = (isCustomSpace || home.enabled) && replaceWidgetsWithSearch && !always;
  // The widgets give their place to the search only after it is fully open, and come back only after it has faded out.
  const searchPresence = usePresence(searchVisible, 180);
  const canCreate = !!user && can(user, 'vault.create');
  const openSearch = useCallback(() => setSearchOpen(true), []);
  const [searchKeyed, setSearchKeyed] = useState(0);
  const [searchTyped, setSearchTyped] = useState(0);
  const typeToSearch = useSettings((s) => s.settings.overview.typeToSearch);
  useOverviewSearchKey(
    () => {
      setSearchOpen(true);
      setSearchKeyed((n) => n + 1);
    },
    // Just typing opens the search with what was typed (the field then keeps the caret at its end).
    typeToSearch
      ? (text) => {
          setSearchOpen(true);
          setQuery((q) => q + text);
          setSearchTyped((n) => n + 1);
        }
      : undefined,
  );
  const aiOn = useAiAvailable();
  const searchChats = useSettings((s) => s.settings.spotlight.searchChats) && aiOn;
  // Ask AI from the search: the field glides into the chat input, like from Spotlight.
  const ai = useSearchAi();
  const field = useRef<HTMLDivElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const [asking, setAsking] = useState(false);
  const askAi = async () => {
    if (asking) return;
    setAsking(true);
    // In an own space the question goes to the space's AI folder (2.34).
    const ok = await askFromSearch(query, field.current, activeSpace && activeSpace.id !== 'default' ? activeSpace.aiFolderId : null);
    if (!ok) setAsking(false);
  };
  const nav = useResultNav(t('Suchergebnisse'), searching, query.trim());
  /**
   * The groups move by their header like the vault cards (2.25.1, Paket A; before: HTML5 drag with the browser's
   * picture). The sections "Eigene Vaults" / "Mit mir geteilt" stay last (each a group of its own for `reorderRange`).
   */
  const groupCount = useRef(0);
  const reorderGroups = useRef<(from: number, to: number) => void>(() => {});
  const sectionsReorder = useReorder({
    axis: 'y',
    handle: '[data-drag-handle]',
    // The title is the fold button: a drag may start on it (its click stays a click without a move).
    ignore: 'input, textarea, select, a, .icon-btn',
    group: (i) => (i < groupCount.current ? 'group' : `fixed-${i}`),
    onReorder: (from, to) => reorderGroups.current(from, to),
  });
  const submit = () => {
    if (ai.enterAsks) void askAi();
    else firstResult(results.current)?.click();
  };
  const search = (
    <OverviewSearch
      value={query}
      onChange={setQuery}
      open={searchOpen}
      focusSignal={searchKeyed}
      typedSignal={searchTyped}
      onOpenChange={setSearchOpen}
      always={always}
      onSubmit={submit}
      fieldRef={field}
      busy={asking}
      placeholder={ai.enterAsks ? t('Suchen oder die KI fragen …') : t('Vaults und Inhalte durchsuchen …')}
      label={t('Vaults durchsuchen')}
      nav={nav}
    />
  );

  // Shortcuts of the start page: new vault and new group; the search handles its own key.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || document.querySelector('.modal-backdrop, [role=dialog][aria-modal=true]')) return;
      const hit = (id: string) => {
        const spec = hotkeyNow(id);
        return !!spec && matchesSpec(e, spec);
      };
      if (hit('vault.new') && canCreate) {
        e.preventDefault();
        openCreate(null);
      } else if (hit('group.new')) {
        e.preventDefault();
        void newGroupRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [canCreate]);

  if (!user) return null;
  const hotkeyLabel = (id: string) => {
    const spec = hotkeyNow(id);
    return spec ? formatShortcut(spec) : undefined;
  };
  const groupKey = hotkeyLabel('group.new') ?? '';
  const vaultKey = hotkeyLabel('vault.new') ?? '';
  const groups = overview?.groups ?? [];
  const groupIds = new Set(groups.map((g) => g.id));
  const inGroup = (v: VaultDTO) => !!v.groupId && groupIds.has(v.groupId);
  // 2.30 (B): courses live under "Lernen", not on the start page (their group stays in the data).
  const own = vaults?.filter((v) => v.role === 'owner' && !inGroup(v) && !v.course) ?? [];
  const shared = vaults?.filter((v) => v.role !== 'owner' && !inGroup(v) && !v.course) ?? [];

  const setSection = (key: 'own' | 'shared', patch: Partial<OverviewSection>) => {
    setOverview((o) => (o ? { ...o, [key]: { ...o[key], ...patch } } : o));
    api.updateOverview({ [key]: patch }).catch(toastError);
  };
  const setGroup = (g: VaultGroupDTO, patch: Partial<VaultGroupDTO>) => {
    setOverview((o) => (o ? { ...o, groups: o.groups.map((x) => (x.id === g.id ? { ...x, ...patch } : x)) } : o));
    api.updateVaultGroup(g.id, patch).catch(toastError);
  };
  const saveGroupOrder = (ids: string[]) => {
    if (ids.join() === groups.map((x) => x.id).join()) return;
    setOverview((o) => (o ? { ...o, groups: ids.map((id) => o.groups.find((x) => x.id === id)!) } : o));
    api.updateOverview({ groupOrder: ids }).catch(toastError);
  };
  // "Gruppe nach oben/unten" slides like a drag.
  const moveGroup = (g: VaultGroupDTO, delta: number) => {
    const ids = groups.map((x) => x.id);
    const i = ids.indexOf(g.id);
    sectionsReorder.animate(() => saveGroupOrder(moveIndex(ids, i, i + delta)));
  };
  groupCount.current = groups.length;
  reorderGroups.current = (from, to) => saveGroupOrder(moveIndex(groups.map((x) => x.id), from, to));
  const newGroup = async () => {
    const name = await prompt({ title: t('Neue Gruppe'), label: t('Name'), placeholder: t('z. B. Uni, Urlaub, Finanzen'), okLabel: t('Erstellen') });
    if (!name) return;
    try {
      const g = await api.createVaultGroup({ name });
      setOverview((o) => (o ? { ...o, groups: [...o.groups, g] } : o));
    } catch (e) {
      toastError(e);
    }
  };
  newGroupRef.current = newGroup;

  /** Right-click on a free spot of the page: create things (also when the header is hidden). */
  const pageMenu = (e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    if (target.closest('[data-vault], .vault-card, .vault-row, .vault-tile, .vault-section-head, input, textarea, select, a, button, .overview-search, .overview-search-results')) return;
    openMenu(e, [
      canCreate && { label: t('Neuer Vault'), icon: <Plus size={14} />, hint: hotkeyLabel('vault.new'), onClick: () => openCreate(null) },
      { label: t('Neue Gruppe'), icon: <FolderPlus size={14} />, hint: hotkeyLabel('group.new'), onClick: () => void newGroup() },
      'separator',
      { label: t('Suche öffnen'), icon: <Search size={14} />, hint: hotkeyLabel('home.search'), onClick: openSearch },
      { label: t('Vaults neu laden'), icon: <RefreshCw size={14} />, onClick: () => void load() },
      (isCustomSpace || home.enabled) && { label: t('Widgets bearbeiten'), icon: <Pencil size={14} />, onClick: () => startCustomizing(activeSpace?.id ?? 'default') },
      { label: t('Startseite einrichten …'), icon: <Settings size={14} />, onClick: () => useApp.getState().openSettings('home') },
    ]);
  };

  const ownSection = overview && vaults && (
    <VaultSection
      id="own"
      channel={
        channels
          ? {
              cols: channelCols,
              onCreate: canCreate ? () => openCreate(null) : undefined,
              hint: vaults.some((v) => v.role === 'owner' && !v.course) ? t('Alle eigenen Vaults sind in Gruppen.') : canCreate ? undefined : t('Du darfst keine eigenen Vaults erstellen.'),
            }
          : undefined
      }
      title={groups.length ? t('Weitere eigene Vaults') : t('Eigene Vaults')}
      group={null}
      groupId={null}
      {...overview.own}
      vaults={own}
      groups={groups}
      actions={actions}
      onCreate={canCreate ? () => openCreate(null) : undefined}
      onChange={(patch) => setSection('own', patch)}
      empty={
        <EmptyState
          icon={<BookOpen size={36} />}
          title={
            vaults.some((v) => v.role === 'owner' && !v.course)
              ? t('Alle eigenen Vaults sind in Gruppen.')
              : can(user, 'vault.create')
                ? t('Noch keine eigenen Vaults. Lege deinen ersten Vault an!')
                : t('Du darfst keine eigenen Vaults erstellen.')
          }
        />
      }
    />
  );

  const spaceStyle = activeSpace?.layout.cornerRadius != null ? (radiusVars(activeSpace.layout.cornerRadius) as React.CSSProperties) : undefined;
  const renderSearchHere = showSearchPref || searching || searchOpen || query !== '';

  return (
    <div
      className={`page space-root theme-texture ${channels ? 'channel-home' : ''} space-density-${activeSpace?.layout.density ?? 'normal'} space-width-${activeSpace?.layout.maxWidth ?? 'normal'}`}
      data-space-id={activeSpace?.id ?? 'default'}
      data-app-theme={activeSpace && activeSpace.theme !== 'inherit' ? activeSpace.theme : undefined}
      style={spaceStyle}
      onContextMenu={pageMenu}
    >
      <ThemeBubbles />
      <OverviewTopbar onLogout={onLogout} />
      <main className="page-body">
        {/* Widgets and search: in custom spaces with a Vaults widget, search sits above the widgets (variant A). */}
        {replace && searchPresence.mounted ? (
          <div className="home-search-slot" style={{ minHeight: Math.max(widgetsHeight.current, 66) }}>
            {search}
          </div>
        ) : (
          <>
            {isCustomSpace && spaceHasVaultsWidget && renderSearchHere && search}
            {(!searching || !hideWidgetsOnSearch) && (
              <div className={`home-widgets-slot ${replace ? 'fade-in' : ''}`} ref={replace ? widgetsSlot : undefined}>
                <HomeWidgets spaceId={activeSpace?.id ?? 'default'} />
              </div>
            )}
            {!(isCustomSpace && spaceHasVaultsWidget) && renderSearchHere && search}
          </>
        )}
        {!searching && showVaultsHeader && !channels && (!isCustomSpace || !spaceHasVaultsWidget) && (
          <div className="row wrap overview-toolbar">
            <h2 style={{ margin: 0 }}>{t('Meine Vaults')}</h2>
            <OverviewTitleActions onReload={load} searchVisible={searchVisible} onSearch={openSearch} />
            <div className="spacer" />
            <button className="btn icon-only-mobile" onClick={newGroup} title={withHotkey(t('Neue Gruppe'), groupKey)} aria-label={t('Neue Gruppe')}>
              <FolderPlus size={16} /> <span className="hide-mobile">{t('Neue Gruppe')}</span>
            </button>
            {canCreate && (
              <button className="btn primary icon-only-mobile" onClick={() => openCreate(null)} title={withHotkey(t('Neuer Vault'), vaultKey)} aria-label={t('Neuer Vault')}>
                <Plus size={16} /> <span className="hide-mobile">{t('Neuer Vault')}</span>
              </button>
            )}
          </div>
        )}
        {vaults === null || overview === null ? (
          <div className="faint">{t('Lädt …')}</div>
        ) : searching ? (
          <div
            {...nav.listProps}
            ref={(n) => {
              results.current = n as HTMLDivElement | null;
              nav.listProps.ref(n);
            }}
          >
            {ai.offered && <AskAiRow query={query} sending={asking} enterHint={ai.enterAsks} onAsk={() => void askAi()} />}
            <SearchResults key={reloads} query={query.trim()} vaults={vaults} chats={searchChats} only={spaceSearchVaults(activeSpace, vaults)} skipped={spaceSearchSkipped(activeSpace, vaults)} />
          </div>
        ) : isCustomSpace && spaceHasVaultsWidget ? null : (
          <div className="vault-sections" ref={sectionsReorder.ref}>
            {channels && ownSection}
            {groups.map((g, i) => (
              <VaultSection
                key={g.id}
                id={g.id}
                title={g.name}
                group={g}
                groupId={g.id}
                layout={g.layout}
                sort={g.sort}
                collapsed={g.collapsed}
                vaults={vaults.filter((v) => v.groupId === g.id && !v.course)}
                groups={groups}
                actions={actions}
                onCreate={canCreate ? () => openCreate(g.id) : undefined}
                onChange={(patch) => setGroup(g, patch)}
                onMove={groups.length > 1 ? (d) => (i + d >= 0 && i + d < groups.length ? moveGroup(g, d) : undefined) : undefined}
                movable={groups.length > 1}
                dragging={sectionsReorder.isDragging}
                cancelDrag={sectionsReorder.cancel}
                onRename={async () => {
                  const name = await prompt({ title: t('Gruppe umbenennen'), label: t('Name'), value: g.name, okLabel: t('Umbenennen') });
                  if (name) setGroup(g, { name });
                }}
                onDelete={async () => {
                  if (!(await confirm({ title: t('Gruppe löschen?'), message: t('Die Vaults aus „{name}“ bleiben erhalten und erscheinen wieder unter „Meine Vaults“ bzw. „Mit mir geteilt“.', { name: g.name }), okLabel: t('Löschen'), danger: true }))) return;
                  try {
                    await api.deleteVaultGroup(g.id);
                    load();
                  } catch (e) {
                    toastError(e);
                  }
                }}
              />
            ))}
            {!channels && ownSection}
            {shared.length > 0 && (
              <VaultSection id="shared" title={t('Mit mir geteilt')} group={null} groupId={null} {...overview.shared} vaults={shared} groups={groups} actions={actions} onChange={(patch) => setSection('shared', patch)} />
            )}
          </div>
        )}
      </main>
      {channels && <ChannelDock />}
      {creating && (
        <CreateVaultDialog
          onClose={() => {
            setCreating(false);
            setCreateTargetGroupId(null);
          }}
          onCreated={async (v) => {
            const targetGroupId = createTargetGroupId;
            let nextVault = v;
            if (targetGroupId) {
              try {
                const saved = await api.setVaultState(v.id, { groupId: targetGroupId, position: null });
                nextVault = { ...v, ...saved, groupId: targetGroupId, position: null };
              } catch (e) {
                toastError(e);
              }
            }
            setVaults((list) => (list ? [...list, nextVault] : [nextVault]));
            setCreating(false);
            setCreateTargetGroupId(null);
            navigate({ name: 'vault', vaultId: v.id, path: null });
          }}
        />
      )}
      <StandaloneVaultSettings
        vaultId={settingsVaultId}
        onClose={() => setSettingsVaultId(null)}
        onVaultChanged={(updated) => {
          setVaults((list) =>
            list?.map((v) =>
              v.id === updated.id
                ? {
                    ...v,
                    ...updated,
                    groupId: updated.groupId !== undefined ? updated.groupId : v.groupId,
                    position: updated.position !== undefined ? updated.position : v.position,
                    archived: updated.archived !== undefined ? updated.archived : v.archived,
                    lastOpenedAt: updated.lastOpenedAt !== undefined ? updated.lastOpenedAt : v.lastOpenedAt,
                  }
                : v,
            ) ?? null,
          );
        }}
        onVaultRemoved={(id) => {
          setVaults((list) => list?.filter((v) => v.id !== id) ?? null);
          setSettingsVaultId(null);
        }}
        onReload={() => void load()}
      />
    </div>
  );
}

/** Vaults matching by name/description plus text passages from inside the vaults (server search). */
export function SearchResults({ query, vaults, archive = false, chats = false, only = null, skipped = 0 }: { query: string; vaults: VaultDTO[]; archive?: boolean; chats?: boolean; only?: string[] | null; skipped?: number }) {
  // The search of a space (2.34): only its vaults.
  const onlyKey = only ? only.join(',') : null;
  const [results, setResults] = useState<VaultSearchResult[] | null>(null);
  // Not every note checked for an excluded term with punctuation (text bound of the request, Q-200).
  const [truncated, setTruncated] = useState(false);
  const seq = useRef(0);
  useEffect(() => {
    const n = ++seq.current;
    setResults(null);
    setTruncated(false);
    if (query.length < 2) return;
    if (onlyKey === '') {
      setResults([]);
      return;
    }
    const t = setTimeout(() => {
      api
        .searchVaultsWithInfo(query, archive, onlyKey === null ? undefined : onlyKey.split(','))
        .then((r) => n === seq.current && (setResults(r.results), setTruncated(!!r.truncated)))
        .catch((e) => n === seq.current && (setResults([]), toastError(e)));
    }, 250);
    return () => clearTimeout(t);
  }, [query, archive, onlyKey]);
  const needle = query.toLocaleLowerCase('de');
  const inSpace = useMemo(() => (onlyKey === null ? null : new Set(onlyKey ? onlyKey.split(',') : [])), [onlyKey]);
  const byName = useMemo(() => sortVaults(vaults.filter((v) => !v.hideFromSearch && (!inSpace || inSpace.has(v.id)) && (v.name.toLocaleLowerCase('de').includes(needle) || v.description.toLocaleLowerCase('de').includes(needle))), 'name-asc'), [vaults, needle, inSpace]);
  const content = (results ?? []).filter((r) => r.hits.length);
  // The text hits name their vault without the course flag: taken from the list (2.30, B).
  const courses = useMemo(() => new Set(vaults.filter((v) => v.course).map((v) => v.id)), [vaults]);
  return (
    // R5-R34: the hits are options (arrow-key navigation, result-nav.ts); each block of them is a listbox, headings
    // and notes stay outside.
    <div className="overview-search-results">
      <h3>{t('Vaults')}</h3>
      {byName.length ? (
        <div className="vault-rows" role="listbox" aria-label={t('Vaults')}>
          {byName.map((v) => (
            <button key={v.id} type="button" className="vault-row" role="option" tabIndex={-1} onClick={() => openVault(v)}>
              <VaultIcon id={v.icon} size={16} className="vault-icon" />
              <span className="vault-row-name">
                {v.name}
                {v.course && <CourseBadge />}
              </span>
              <span className="vault-row-desc faint">{v.description}</span>
            </button>
          ))}
        </div>
      ) : (
        <p className="faint">{t('Kein Vault-Name passt.')}</p>
      )}
      <h3>{t('Textstellen')}</h3>
      {query.length < 2 ? (
        <p className="faint">{t('Mindestens 2 Zeichen eingeben.')}</p>
      ) : results === null ? (
        <p className="faint">{t('Suche …')}</p>
      ) : content.length === 0 ? (
        <p className="faint">{t('Keine Textstellen gefunden.')}</p>
      ) : (
        content.map((r) => (
          <div key={r.vault.id} className="search-vault" role="listbox" aria-label={r.vault.name}>
            <button className="search-vault-name" role="option" tabIndex={-1} onClick={() => openVault({ id: r.vault.id, course: courses.has(r.vault.id) })}>
              <VaultIcon id={r.vault.icon} size={14} /> {r.vault.name}
              {courses.has(r.vault.id) && <CourseBadge />}
            </button>
            {r.hits.map((h) => (
              // A hit in a course opens as its lesson (2.30, B).
              <NoteHit key={h.path} hit={h} query={query} vaultId={r.vault.id} onOpen={(snippet, at) => (courses.has(r.vault.id) && h.kind !== 'image' ? navigate({ name: 'course', vaultId: r.vault.id, path: h.path }) : openSearchHit(r.vault.id, h.path, snippet, at))} />
            ))}
          </div>
        ))
      )}
      {results !== null && truncated && <SearchTruncatedHint />}
      {skipped > 0 && (
        <p className="faint" role="note">
          {t('Gesucht in den ersten {max} Vaults dieses Space – {n} weitere nicht.', { max: SPACE_SEARCH_MAX, n: skipped })}
        </p>
      )}
      {/* The chats wait for the text passages above (BV-06a): coming first, they were pushed down when those came. */}
      {chats && <ChatResults query={query} shown={query.length < 2 || results !== null} />}
    </div>
  );
}

/** The search stopped at its text bound (excluded terms with punctuation, Q-200): not every note was checked. */
export function SearchTruncatedHint({ className = 'hint' }: { className?: string }) {
  return (
    <p className={className} role="status">
      {t('Nicht alle Notizen durchsucht – Suche eingrenzen')}
    </p>
  );
}

/** Places shown per note before „+ N weitere“. */
const MATCHES_SHOWN = 3;

/**
 * One note of the search results with every place of the query in it (like Obsidian's search pane): the title opens
 * the first, each further snippet its own place.
 */
export function NoteHit({ hit, query, onOpen, vaultId }: { hit: SearchHit; query: string; onOpen: (snippet: string, at?: { query: string; nth: number }) => void; vaultId?: string }) {
  const [all, setAll] = useState(false);
  const matches = hit.matches ?? [];
  // 2.30 (D): a picture whose text matched – the picture, its name and the first place; a click opens the picture.
  if (hit.kind === 'image')
    return (
      <button className="search-hit is-image" role="option" tabIndex={-1} onClick={() => onOpen('')}>
        {vaultId && <HitThumb vaultId={vaultId} path={hit.path} />}
        <span className="search-hit-text">
          <span className="search-hit-title">
            {hit.title}
            <span className="search-hit-kind">{t('Text im Bild')}</span>
          </span>
          {hit.snippet && <span className="search-hit-snippet" dangerouslySetInnerHTML={{ __html: hit.snippet }} />}
        </span>
      </button>
    );
  if (matches.length <= 1) {
    const m = matches[0];
    return (
      <button className="search-hit" role="option" tabIndex={-1} onClick={() => onOpen(hit.snippet, m ? { query, nth: m.nth } : undefined)}>
        <span className="search-hit-title">{hit.title}</span>
        {hit.snippet && <span className="search-hit-snippet" dangerouslySetInnerHTML={{ __html: hit.snippet }} />}
      </button>
    );
  }
  const shown = all ? matches : matches.slice(0, MATCHES_SHOWN);
  const more = matches.length - shown.length;
  return (
    <div className="search-hit-group" data-path={hit.path} role="group" aria-label={hit.title}>
      <button className="search-hit" role="option" tabIndex={-1} onClick={() => onOpen(matches[0].snippet, { query, nth: matches[0].nth })}>
        <span className="search-hit-title">
          {hit.title} <span className="search-hit-count faint">{hit.total ?? matches.length}</span>
        </span>
        <span className="search-hit-snippet" dangerouslySetInnerHTML={{ __html: matches[0].snippet }} />
      </button>
      {shown.slice(1).map((m) => (
        <button key={m.nth} className="search-hit search-hit-place" role="option" tabIndex={-1} onClick={() => onOpen(m.snippet, { query, nth: m.nth })}>
          <span className="search-hit-snippet" dangerouslySetInnerHTML={{ __html: m.snippet }} />
        </button>
      ))}
      {more > 0 && (
        <button className="search-hit search-hit-more faint" role="option" tabIndex={-1} onClick={() => setAll(true)}>
          {t('+ {n} weitere Fundstellen', { n: more })}
        </button>
      )}
    </div>
  );
}

/** Spotlight: the user's own Ask AI chats whose title or messages contain the query. */
function ChatResults({ query, shown }: { query: string; shown: boolean }) {
  const [hits, setHits] = useState<AiChatSearchHit[] | null>(null);
  const seq = useRef(0);
  useEffect(() => {
    const n = ++seq.current;
    setHits(null);
    if (query.length < 2) return;
    const t = setTimeout(() => {
      api
        .searchAiChats(query)
        .then((r) => n === seq.current && setHits(r))
        // Quietly empty: the chats are an extra, the vault results above still work.
        .catch(() => n === seq.current && setHits([]));
    }, 250);
    return () => clearTimeout(t);
  }, [query]);
  if (query.length < 2 || !shown) return null;
  return (
    <>
      <h3>{t('KI-Chats')}</h3>
      {hits === null ? (
        <p className="faint">{t('Suche …')}</p>
      ) : hits.length === 0 ? (
        <p className="faint">{t('Keine Chats gefunden.')}</p>
      ) : (
        <div className="search-vault search-chats" role="listbox" aria-label={t('KI-Chats')}>
          {hits.map((h) => (
            <button key={h.id} className="search-hit search-chat" role="option" tabIndex={-1} onClick={() => void openChatHit(h)}>
              <span className="search-hit-title">
                <MessageSquare size={13} /> {h.title || t('Neuer Chat')}
              </span>
              {h.snippet && <span className="search-hit-snippet" dangerouslySetInnerHTML={{ __html: h.snippet }} />}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

// Tar-based archives are off for now (docs/security/FINDINGS.md, S-36).
const ARCHIVE_ACCEPT = '.zip,.7z,.rar';

function CreateVaultDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (v: VaultDTO) => void | Promise<void> }) {
  const [mode, setMode] = useState<'empty' | 'import'>('empty');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const pick = (f: File | undefined) => {
    if (!f) return;
    // The name stays optional: the server uses the archive's root folder or the file name.
    setFile(f);
  };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      if (mode === 'import') {
        const r = await api.importVault(file!, { name: name.trim() || undefined, description: description || undefined, fileName: file!.name });
        toast(r.notes ? importSummary(r.vault.name, r.notes, r.files) : t('„{name}“ importiert – das Archiv enthielt keine Markdown-Notizen', { name: r.vault.name }), r.notes ? 'success' : 'info');
        // Entries the server left out (2.24, V1-08): how many, with a few names.
        if (r.skipped?.count) toast(skippedSummary(r.skipped), 'info', 10000);
        await onCreated(r.vault);
      } else {
        const v = await api.createVault(name, description || undefined);
        const welcome = t('Willkommen in deinem neuen Vault!\n\n- Verlinke Notizen mit [[Doppelklammern]]\n- Markiere Themen mit #tags\n- Öffne die Befehlspalette mit {key}', { key: formatShortcut(hotkeyNow('palette') ?? 'Mod+P') });
        await api.createEntry(v.id, `${t('Willkommen')}.md`, 'file', `# ${name}\n\n${welcome}\n`).catch(() => {});
        await onCreated(v);
      }
    } catch (err) {
      toastError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={t('Neuer Vault')} onClose={() => !busy && onClose()} dirty={!busy && !!(name.trim() || description.trim() || file)}>
      <form onSubmit={submit}>
        <div className="modal-body">
          <Segmented
            className="new-vault-mode"
            label={t('Art des neuen Vaults')}
            value={mode}
            options={[
              { value: 'empty', label: t('Leer') },
              { value: 'import', label: t('Importieren') },
            ]}
            onChange={setMode}
            disabled={busy}
          />
          {mode === 'import' && (
            <div className="field">
              <input ref={fileRef} type="file" accept={ARCHIVE_ACCEPT} hidden aria-label={t('Archivdatei')} onChange={(e) => pick(e.target.files?.[0])} />
              <button
                type="button"
                className={`dropzone ${dragOver ? 'over' : ''}`}
                // Not `disabled`: a disabled button would not receive the drop (the browser would open the file).
                aria-disabled={busy || undefined}
                onClick={() => !busy && fileRef.current?.click()}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOver(true);
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOver(false);
                  if (!busy) pick(e.dataTransfer.files[0]);
                }}
              >
                <FileArchive size={22} />
                {file ? (
                  <span>
                    <strong>{file.name}</strong> <span className="faint">({formatSize(file.size)})</span>
                  </span>
                ) : (
                  <span>{t('Archiv wählen oder hierher ziehen')}</span>
                )}
              </button>
              <span className="hint">{t('ZIP, 7z oder RAR. Ein Obsidian-Vault-Ordner wird mitsamt Unterordnern, Bildern und .obsidian-Einstellungen übernommen.')}</span>
            </div>
          )}
          <div className="field">
            <label htmlFor="vn">{t('Name')}{mode === 'import' && ' (optional)'}</label>
            <input
              id="vn"
              className="input"
              value={name}
              placeholder={mode === 'import' ? t('Ordnername im Archiv bzw. Dateiname') : undefined}
              onChange={(e) => setName(e.target.value)}
              autoFocus
            />
          </div>
          <div className="field" style={{ marginBottom: 0 }}>
            <label htmlFor="vd">{t('Beschreibung (optional)')}</label>
            <input id="vd" className="input" value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>
        </div>
        <div className="modal-footer">
          {busy && mode === 'import' && <span className="faint spacer-end">{t('Wird hochgeladen und entpackt …')}</span>}
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            {t('Abbrechen')}
          </button>
          <button className="btn primary" disabled={busy || (mode === 'import' ? !file : !name.trim())}>
            {mode === 'import' ? (busy ? t('Importiere …') : t('Importieren')) : t('Erstellen')}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function formatSize(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
