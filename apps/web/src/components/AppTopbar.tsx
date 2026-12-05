import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Archive,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  LogOut,
  MoreHorizontal,
  Orbit,
  PenLine,
  Plus,
  Search,
  Settings,
  Shield,
  Trash2,
  User,
} from 'lucide-react';
import { can, t, type HomeSpace } from '@vault/shared';
import { api } from '../lib/connection';
import { signOut } from '../lib/sign-out';
import { useHotkeyLabel, useHotkeyLabels, withHotkey } from '../lib/hotkeys';
import { arrangeModules, MODULES, moduleForRoute, pillEntries, PILL_MOBILE_MAX, useModuleDefs } from '../modules/registry';
import { keptPress, type PressHandlers } from '../lib/kept-press';
import { navigateHome, openSpace } from '../lib/navigation';
import { navigate, useRoute } from '../lib/router';
import { useReorder } from '../lib/reorder';
import { useSettings } from '../lib/settings';
import { confirmDeleteSpace, MAX_SPACES, moveSpace, spaceDisplayName } from '../lib/spaces';
import { toast, useApp } from '../lib/store';
import { Avatar, Logo, longPress, openMenu, useEdgeFade, type MenuEntry } from './ui';
import { VaultIcon } from './VaultIcon';
import { NotificationBell } from './Notifications';
import { openSpotlight } from './SpotlightSearch';
import { openVaultGraph } from './VaultGalaxy';
import { AccountDialog } from '../screens/AccountDialog';

const SpaceEditDialog = lazy(() => import('./SpaceEditDialog').then((m) => ({ default: m.SpaceEditDialog })));

/** Menus of buttons open below them (right-aligned at the right edge), not where the pointer happens to be (2.34). */
function belowEl(el: HTMLElement, align: 'start' | 'end' = 'start') {
  const r = el.getBoundingClientRect();
  return { clientX: align === 'end' ? r.right : r.left, clientY: r.bottom + 4, align };
}

function below(e: React.MouseEvent<HTMLElement>, align: 'start' | 'end' = 'start') {
  return { ...belowEl(e.currentTarget, align), preventDefault: () => e.preventDefault(), stopPropagation: () => e.stopPropagation() };
}

/**
 * Anchors a menu below `el` but keeps the event's methods bound: React's synthetic `preventDefault` needs its `this`,
 * passed on bare it threw inside `openMenu` and the browser's own menu showed (R5-W03). Long-press positions carry no
 * methods at all.
 */
function anchoredMenu(e: { preventDefault?: () => void; stopPropagation?: () => void }, el: HTMLElement) {
  return { ...belowEl(el), preventDefault: () => e.preventDefault?.(), stopPropagation: () => e.stopPropagation?.() };
}


/**
 * Unified 3-Zone AppTopbar (48px) for consistent Muscle Memory across all views:
 * - Left: Fixed HomeAnchor (navigateHome + right-click quick jump) & contextual title / Space tabs.
 * - Center: Calm Area Pill (`Start | Ask AI | Lernen`) – Archiv & Administration live in the Konto/System menu.
 * - Right: Rock-solid 4-slot Utility Bar (`Spotlight`, `Vault-Graph`, `Notifications`, `Konto/System`).
 */
export function AppTopbar({
  onLogout,
  contextTitle,
  leftExtra,
  quiet = false,
}: {
  onLogout?: () => void;
  contextTitle?: string;
  leftExtra?: ReactNode;
  quiet?: boolean;
}) {
  const { user, info, openSettings } = useApp();
  const route = useRoute();
  const spaces = useSettings((s) => s.settings.home.spaces);
  const tabStyle = useSettings((s) => s.settings.appearance.spaceTabs);
  const [accountOpen, setAccountOpen] = useState(false);
  /** The space dialog: undefined closed, null a new space. */
  const [editing, setEditing] = useState<HomeSpace | null | undefined>(undefined);
  const spacesRef = useRef(spaces);
  spacesRef.current = spaces;
  const tabEls = useRef(new Map<string, HTMLButtonElement>());
  const homeAnchorRef = useRef<HTMLButtonElement>(null);
  // The tabs are buttons (the default ignores buttons): a press on them may start a drag.
  // The 'default' tab stays pinned on the left via its own reorder group.
  const reorder = useReorder({
    axis: 'x',
    ignore: 'input, textarea, a',
    group: (i) => (spacesRef.current[i]?.id === 'default' ? 'default' : 'custom'),
    onReorder: (from, to) => {
      if (spacesRef.current[from]?.id === 'default' || spacesRef.current[to]?.id === 'default') return;
      moveSpace(from, to);
    },
  });

  const searchKey = useHotkeyLabel('search.global');
  const graphKey = useHotkeyLabel('graph.global');
  const settingsKey = useHotkeyLabel('settings.open');

  // 2.35 M1: the pill comes from the module register; every module's state hook runs in the same fixed order.
  const builtinStates = MODULES.map((m) => ({ def: m, state: m.useModuleState(user) }));
  // 2.36 C4: installed modules from the server's list join after (their state needs no hook).
  const moduleDefs = useModuleDefs();
  const moduleStates = moduleDefs.filter((d) => d.inPill).map((d) => builtinStates.find((b) => b.def === d) ?? { def: d, state: { available: true } });
  const navPrefs = useSettings((x) => x.settings.navigation);
  const hotkeyLabels = useHotkeyLabels(MODULES.map((m) => m.hotkey ?? ''));

  // An unknown id shows the first space (VaultListScreen), so that tab is the active one.
  const wanted = route.name === 'home' ? (route.spaceId ?? 'default') : null;
  const activeSpaceId = wanted && (spaces.some((sp) => sp.id === wanted) ? wanted : (spaces[0]?.id ?? 'default'));
  const activeHomeSpace = activeSpaceId ? (spaces.find((sp) => sp.id === activeSpaceId) ?? null) : null;

  const focusSpaceTab = (id: string) => {
    requestAnimationFrame(() => {
      const tab = tabEls.current.get(id);
      tab?.focus({ preventScroll: true });
      tab?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    });
  };

  const createNewSpace = () => {
    if (spaces.length >= MAX_SPACES) toast(t('Maximal 20 Spaces möglich'), 'error');
    else setEditing(null);
  };

  const deleteFromMenu = async (sp: HomeSpace) => {
    if (await confirmDeleteSpace(sp)) {
      const targetId = activeSpaceId && activeSpaceId !== sp.id ? activeSpaceId : 'default';
      focusSpaceTab(targetId);
    }
  };

  const openHomeMenu = (
    e: { clientX: number; clientY: number; preventDefault?: () => void; stopPropagation?: () => void; currentTarget?: HTMLElement | null },
    anchored = false,
    anchorEl?: HTMLElement | null,
  ) => {
    e.preventDefault?.();
    const el = anchorEl ?? e.currentTarget ?? null;
    const otherCustom = spaces.filter((sp) => sp.id !== 'default' && sp.id !== activeHomeSpace?.id);
    const entries: MenuEntry[] = [
      ...spaces.map((sp) => ({
        label: spaceDisplayName(sp),
        icon: <VaultIcon id={sp.icon || (sp.id === 'default' ? 'home' : 'layout-grid')} size={14} />,
        checked: activeSpaceId === sp.id ? true : undefined,
        onClick: () => openSpace(sp.id),
      })),
      'separator',
      { label: t('Neuer Space …'), icon: <Plus size={14} />, onClick: createNewSpace },
      ...(activeHomeSpace
        ? [
            'separator' as const,
            { label: t('„{name}“ bearbeiten …', { name: spaceDisplayName(activeHomeSpace) }), icon: <PenLine size={14} />, onClick: () => setEditing(activeHomeSpace) },
            activeHomeSpace.id !== 'default' && {
              label: t('„{name}“ löschen …', { name: spaceDisplayName(activeHomeSpace) }),
              icon: <Trash2 size={14} />,
              danger: true,
              onClick: () => void deleteFromMenu(activeHomeSpace),
            },
          ]
        : []),
      ...(otherCustom.length > 0
        ? [
            {
              label: t('Spaces verwalten'),
              icon: <Settings size={14} />,
              items: otherCustom.map((sp) => ({
                label: spaceDisplayName(sp),
                icon: <VaultIcon id={sp.icon || 'layout-grid'} size={14} />,
                items: [
                  { label: t('Bearbeiten …'), icon: <PenLine size={14} />, onClick: () => setEditing(sp) },
                  { label: t('Löschen …'), icon: <Trash2 size={14} />, danger: true, onClick: () => void deleteFromMenu(sp) },
                ],
              })),
            },
          ]
        : []),
    ];
    openMenu(anchored && el ? anchoredMenu(e, el) : e, entries);
  };

  const openSpaceMenu =
    (sp: HomeSpace, index: number) =>
    (e: { clientX: number; clientY: number; preventDefault?: () => void; stopPropagation?: () => void; currentTarget?: HTMLElement | null }, anchorEl?: HTMLElement | null) => {
      // A tab being dragged opens no menu; the menu opened: no drag from that press.
      if (reorder.isDragging()) return void e.preventDefault?.();
      reorder.cancel();
      const el = anchorEl ?? e.currentTarget ?? tabEls.current.get(sp.id) ?? null;
      openMenu(el ? anchoredMenu(e, el) : e, [
        { label: t('Bearbeiten …'), icon: <PenLine size={14} />, onClick: () => setEditing(sp) },
        { label: t('Neuer Space …'), icon: <Plus size={14} />, onClick: createNewSpace },
        sp.id !== 'default' && 'separator',
        sp.id !== 'default' && {
          label: t('Nach links verschieben'),
          icon: <ChevronLeft size={14} />,
          disabled: index <= 1,
          // The place at the click, not when the menu opened (another tab may have moved spaces meanwhile, R5-R33).
          onClick: () => {
            const i = spacesRef.current.findIndex((s) => s.id === sp.id);
            if (i > 1) reorder.animate(() => moveSpace(i, i - 1));
          },
        },
        sp.id !== 'default' && {
          label: t('Nach rechts verschieben'),
          icon: <ChevronRight size={14} />,
          disabled: index >= spaces.length - 1,
          onClick: () => {
            const i = spacesRef.current.findIndex((s) => s.id === sp.id);
            if (i >= 0 && i < spacesRef.current.length - 1) reorder.animate(() => moveSpace(i, i + 1));
          },
        },
        sp.id !== 'default' && 'separator',
        sp.id !== 'default' && { label: t('Löschen …'), icon: <Trash2 size={14} />, danger: true, onClick: () => void deleteFromMenu(sp) },
      ]);
    };

  const homeMenuNow = useRef(openHomeMenu);
  homeMenuNow.current = openHomeMenu;
  const homeLongPress = useMemo(() => longPress((pos) => homeMenuNow.current(pos, true, homeAnchorRef.current)), []);

  const spaceMenuNow = useRef(openSpaceMenu);
  spaceMenuNow.current = openSpaceMenu;
  const pressHandlers = useRef(new Map<string, PressHandlers>());
  const pressRun = useRef((id: string, pos: { clientX: number; clientY: number }) => {
    const idx = spacesRef.current.findIndex((s) => s.id === id);
    const sp = idx >= 0 ? spacesRef.current[idx] : undefined;
    if (sp) spaceMenuNow.current(sp, idx)(pos, tabEls.current.get(id) ?? null);
  });
  const spaceLongPress = (id: string) => keptPress(pressHandlers.current, id, pressRun);

  if (!user) return null;

  const isAdminish = user.isAdmin || can(user, 'user.manage') || can(user, 'group.manage');
  const activeModule = moduleForRoute(route)?.manifest.id ?? null;
  const available = arrangeModules(moduleStates.filter((m) => m.state.available), (m) => m.def.manifest.id, navPrefs.modulesOrder, navPrefs.modulesHidden, activeModule);
  const { more } = pillEntries(available);
  const pillButton = ({ def, state }: (typeof moduleStates)[number], i: number) => {
    const id = def.manifest.id;
    const Icon = def.icon;
    const key = hotkeyLabels[MODULES.indexOf(def)];
    const badge = state.badge ?? 0;
    return (
      <button
        key={id}
        type="button"
        data-module={id}
        className={`${activeModule === id ? 'active' : ''} ${more.length && i >= PILL_MOBILE_MAX ? 'shell-area-extra' : ''}`}
        aria-current={activeModule === id ? 'page' : undefined}
        onClick={() => navigate(def.route)}
        title={state.title ?? (key ? withHotkey(def.label(), key) : def.label())}
        aria-label={state.title && badge ? state.title : undefined}
      >
        <Icon size={14} aria-hidden />
        <span className="shell-area-label">{def.label()}</span>
        {state.badge !== undefined && (
          <span className={`shell-pill-badge ${badge > 0 ? '' : 'is-empty'}`} aria-hidden={badge > 0 ? undefined : true}>
            {badge > 99 ? '99+' : badge}
          </span>
        )}
      </button>
    );
  };
  const openMoreMenu = (e: React.MouseEvent<HTMLElement>) =>
    openMenu(
      below(e, 'end'),
      more.map(({ def }) => ({ label: def.label(), icon: <def.icon size={14} />, onClick: () => navigate(def.route) })),
    );

  const openSystemMenu = (e: React.MouseEvent<HTMLElement>) => {
    const entries: MenuEntry[] = [
      {
        label: t('Konto & Profil'),
        icon: <User size={14} />,
        onClick: () => setAccountOpen(true),
      },
      {
        label: t('Archiv'),
        icon: <Archive size={14} />,
        onClick: () => navigate({ name: 'archive' }),
      },
      isAdminish && {
        label: t('Administration'),
        icon: <Shield size={14} />,
        onClick: () => navigate({ name: 'admin' }),
      },
      'separator',
      {
        label: t('Einstellungen'),
        icon: <Settings size={14} />,
        hint: settingsKey || undefined,
        onClick: () => openSettings(),
      },
      'separator',
      {
        label: t('Abmelden'),
        icon: <LogOut size={14} />,
        danger: true,
        // signOut asks about unsynced offline edits and clears the offline copies (Q-10); `!user` shows the login.
        onClick: async () => {
          if (await signOut()) onLogout?.();
        },
      },
    ];
    openMenu(below(e, 'end'), entries);
  };

  const brandText = contextTitle ?? (info?.showNameInHeader ?? true ? (info?.serverName ?? t('Vault Server')) : '');

  return (
    <header className={`topbar app-shell-topbar ${quiet ? 'is-quiet' : ''}`} data-testid="app-topbar">
      {/* Zone 1 (Left): Fixed HomeAnchor + Space Switcher / Context */}
      <div className="shell-left">
        <button
          ref={homeAnchorRef}
          type="button"
          className="shell-home-anchor"
          onClick={() => void navigateHome()}
          onContextMenu={(e) => openHomeMenu(e, false)}
          {...homeLongPress}
          title={t('Zur Startseite (Rechtsklick: Spaces)')}
          aria-label={t('Zur Startseite')}
          data-testid="shell-home-anchor"
        >
          <Logo size={24} customHeight={26} />
          {brandText && <span className="title-name">{brandText}</span>}
        </button>

        {route.name === 'home' && (
          <SpaceTabs
            spaces={spaces}
            activeSpaceId={activeSpaceId}
            tabStyle={tabStyle}
            reorderRef={reorder.ref}
            tabEls={tabEls}
            onContextMenu={openSpaceMenu}
            spaceLongPress={spaceLongPress}
            onCreate={createNewSpace}
          />
        )}
        {route.name === 'home' && (
          // Phones: the tabs do not fit, the same menu as the right click on the logo switches and manages spaces.
          <button
            type="button"
            className="icon-btn mobile-only"
            aria-haspopup="menu"
            onClick={(e) => openHomeMenu(e, true)}
            title={t('Spaces')}
            aria-label={t('Spaces')}
          >
            <ChevronDown size={16} />
          </button>
        )}
        {leftExtra}
      </div>

      {/* Zone 2 (Center): Calm Primary Area Pill – the modules from the register (Start | Ask AI | Lernen, 2.35 M1) */}
      <nav className="shell-center" aria-label={t('Hauptnavigation')}>
        <div className="segmented shell-areas">
          {available.map(pillButton)}
          {more.length > 0 && (
            <button type="button" className={`shell-area-more ${more.some((m) => m.def.manifest.id === activeModule) ? 'active' : ''}`} aria-haspopup="menu" onClick={openMoreMenu} title={t('Mehr')} aria-label={t('Mehr')}>
              <MoreHorizontal size={14} aria-hidden />
            </button>
          )}
        </div>
      </nav>

      {/* Zone 3 (Right): Pixel-Stable 4-Slot Utility Bar */}
      <div className="shell-utils" data-testid="shell-utils">
        <button
          type="button"
          className="icon-btn"
          onClick={() => openSpotlight()}
          title={withHotkey(t('Suche überall öffnen'), searchKey)}
          aria-label={t('Suche überall öffnen')}
          data-testid="util-spotlight"
        >
          <Search size={17} />
        </button>
        <button
          type="button"
          className="icon-btn"
          onClick={openVaultGraph}
          title={withHotkey(t('Vault-Graph'), graphKey)}
          aria-label={t('Vault-Graph')}
          data-testid="util-graph"
        >
          <Orbit size={17} />
        </button>
        <NotificationBell />
        <button
          type="button"
          className="btn ghost small shell-account-btn"
          onClick={openSystemMenu}
          aria-haspopup="menu"
          aria-label={t('Konto & System')}
          title={t('Konto, Einstellungen, Archiv & Administration')}
          data-testid="util-account"
        >
          <Avatar id={user.id} name={user.displayName} version={user.avatarVersion} size={22} />
          <span className="hide-mobile">{user.displayName}</span>
          <ChevronDown size={13} className="hide-mobile" aria-hidden />
        </button>
      </div>

      {accountOpen && <AccountDialog onClose={() => setAccountOpen(false)} onLogout={onLogout} />}
      {editing !== undefined && (
        <Suspense fallback={null}>
          <SpaceEditDialog
            space={editing}
            onDone={(action, spaceId) => {
              if (action === 'created' && spaceId) focusSpaceTab(spaceId);
              else if (action === 'deleted') focusSpaceTab('default');
            }}
            onClose={() => setEditing(undefined)}
          />
        </Suspense>
      )}
    </header>
  );
}

/** Scrollable Space tab strip with edge fade, active tab auto-scroll, and a fixed right-pinned "+" button. */
function SpaceTabs({
  spaces,
  activeSpaceId,
  tabStyle,
  reorderRef,
  tabEls,
  onContextMenu,
  spaceLongPress,
  onCreate,
}: {
  spaces: HomeSpace[];
  activeSpaceId: string | null;
  tabStyle: 'name' | 'icon' | 'both';
  reorderRef: (el: HTMLDivElement | null) => void;
  tabEls: React.MutableRefObject<Map<string, HTMLButtonElement>>;
  onContextMenu: (sp: HomeSpace, index: number) => (e: React.MouseEvent<HTMLElement>) => void;
  spaceLongPress: (id: string) => PressHandlers;
  onCreate: () => void;
}) {
  const fadeRef = useEdgeFade<HTMLDivElement>();
  const setListRef = useCallback(
    (el: HTMLDivElement | null) => {
      fadeRef.current = el;
      reorderRef(el);
    },
    [fadeRef, reorderRef],
  );

  // Recompute edge-fade classes when tabs or label style change without resizing the container box.
  useEffect(() => {
    const el = fadeRef.current;
    if (!el) return;
    el.classList.toggle('more-left', el.scrollLeft > 2);
    el.classList.toggle('more-right', el.scrollLeft + el.clientWidth < el.scrollWidth - 2);
  }, [fadeRef, spaces, tabStyle]);

  useEffect(() => {
    if (!activeSpaceId) return;
    tabEls.current.get(activeSpaceId)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [activeSpaceId, tabEls]);

  return (
    <nav className="shell-spaces hide-mobile" aria-label={t('Spaces')}>
      <div className="shell-space-list" ref={setListRef}>
        {spaces.map((sp, i) => (
          <button
            key={sp.id}
            ref={(el) => {
              if (el) tabEls.current.set(sp.id, el);
              else tabEls.current.delete(sp.id);
            }}
            type="button"
            data-reorder-key={sp.id}
            aria-current={activeSpaceId === sp.id ? 'page' : undefined}
            aria-label={tabStyle === 'icon' ? spaceDisplayName(sp) : undefined}
            title={tabStyle === 'icon' ? spaceDisplayName(sp) : undefined}
            className={`shell-space-tab ${activeSpaceId === sp.id ? 'active' : ''}`}
            onClick={() => openSpace(sp.id)}
            onContextMenu={onContextMenu(sp, i)}
            {...spaceLongPress(sp.id)}
          >
            {tabStyle !== 'name' && <VaultIcon id={sp.icon || (sp.id === 'default' ? 'home' : 'layout-grid')} size={14} />}
            {tabStyle !== 'icon' && <span>{spaceDisplayName(sp)}</span>}
          </button>
        ))}
      </div>
      <button
        type="button"
        className="icon-btn small shell-space-add"
        onClick={onCreate}
        title={t('Neuer Space')}
        aria-label={t('Neuer Space')}
      >
        <Plus size={14} />
      </button>
    </nav>
  );
}
