import { Fragment, lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { GalaxyBackground } from './components/GalaxyBackground';
import { pickLanguage, t, tn } from '@vault/shared';
import { ApiError } from '@vault/api-client';
import { api, currentProfile, isRemoteMode, onUnauthorized, saveProfile } from './lib/connection';
import { toast, useApp } from './lib/store';
import { dropForeignCaches, flushUnsynced, sessionEnded, unsyncedNotes } from './lib/sync';
import { setAiSettingsPages } from './lib/ai-pages';
import { announceUser, onUserAnnounced, reactToUser } from './lib/auth-channel';
import { loadSettings, setServerAccent, setServerTheme, useEnglishReady, useLogoAccent, useSettings } from './lib/settings';
import { logoDataUrl } from './lib/logo';
import { navigate, legacyRedirect, useRoute } from './lib/router';
import { navigateStart } from './lib/navigation';
import { ContextMenuHost, DialogHost, Toasts } from './components/ui';
import { ConnectScreen } from './screens/ConnectScreen';
import { InviteScreen, LoginScreen, SetupScreen } from './screens/AuthScreens';
import { useImageUi } from './screens/ai/images/ui';
import { VaultListScreen } from './screens/VaultListScreen';
import { chatScreen, moduleScreen } from './modules/screens';
import { runAppShortcut, type ShortcutAction } from './workspace/app-shortcuts';
import { lazyScreen } from './lib/lazy-screen';

// Loaded when first opened (R2-P05, W1-06, 2.33): login & start screen stay lean without editor, chat, learn, admin or settings.
const workspaceScreen = lazyScreen(() => import('./workspace/Workspace').then((m) => m.Workspace));
const adminScreen = lazyScreen(() => import('./screens/AdminScreen').then((m) => m.AdminScreen));
const archiveScreen = lazyScreen(() => import('./screens/overview/ArchiveScreen').then((m) => m.ArchiveScreen));
const LazySettingsDialog = lazy(() => import('./screens/SettingsDialog').then((m) => ({ default: m.SettingsDialog })));
const LazyImageHost = lazy(() => import('./screens/ai/images/ImageHost').then((m) => ({ default: m.ImageHost })));
const Workspace = workspaceScreen.Screen;
const AdminScreen = adminScreen.Screen;
const ArchiveScreen = archiveScreen.Screen;
import { globalHotkeyPressed } from './lib/hotkeys';
import { aiAvailable } from './lib/ai';
import { VaultGraphHost, toggleVaultGraph } from './components/VaultGalaxy';
import { BackToast } from './components/BackToast';
import { NotifyHost } from './components/Notifications';
import { SpotlightSearch, closeSpotlight, openSpotlight, useSpotlight } from './components/SpotlightSearch';

type Phase = 'loading' | 'connect' | 'setup' | 'login' | 'ready' | 'error';

let startPageHandled = false;

/** Setting "Beim Start öffnen" – only right after starting the app on `#/`. */
async function openStartPage() {
  if (startPageHandled) return;
  startPageHandled = true;
  await navigateStart();
}

/** #/today, #/new (app shortcuts, Q-170): on to the last opened vault – or the start page – at once. */
function AppShortcut({ action }: { action: ShortcutAction }) {
  useEffect(() => void runAppShortcut(action), [action]);
  return <div className="center-screen faint">{t('Öffne Vault …')}</div>;
}

export function App() {
  const { info, user, setInfo, setUser } = useApp();
  const [phase, setPhase] = useState<Phase>('loading');
  const [error, setError] = useState<string | null>(null);
  const route = useRoute();
  // Everything renders again in a new language (texts are translated while rendering).
  const chosen = useSettings((s) => pickLanguage(s.settings.locale.language, navigator.language));
  // English counts once its texts are loaded (R3-P06); until then everything stays German.
  const englishOk = useEnglishReady((s) => s.ready);
  const language = chosen === 'en' && !englishOk ? 'de' : chosen;
  const signedIn = phase === 'ready' && !!user;
  // 2.31 (A): an old address of "Lernen" (#/kurse, #/ueben) is replaced by the current one (bookmarks keep working).
  useEffect(() => {
    const to = legacyRedirect(location.hash);
    if (to) history.replaceState(null, '', to);
  }, [route]);

  // R2-P05: the lazy screens are fetched once the start screen is up, while the browser is idle – the first vault opens
  // without waiting for its code, and the start screen still comes up without it.
  useEffect(() => {
    if (!signedIn) return;
    const warm = () => {
      void workspaceScreen.preload().catch(() => undefined);
      void chatScreen.preload().catch(() => undefined);
    };
    const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number };
    if (w.requestIdleCallback) w.requestIdleCallback(warm, { timeout: 3000 });
    else setTimeout(warm, 1500);
  }, [signedIn]);

  const boot = useCallback(async () => {
    setPhase('loading');
    setError(null);
    if (isRemoteMode() && !api.baseUrl) {
      setPhase('connect');
      return;
    }
    try {
      const i = await api.info();
      setInfo(i);
      if (i.setupRequired) {
        setPhase('setup');
        return;
      }
      try {
        const { user: me, aiSettingsPages } = await api.meWithExtras();
        setAiSettingsPages(aiSettingsPages);
        setUser(me);
        // The other windows: someone else signed in there ends their session (Q-66).
        announceUser(me.id);
        // Offline copies of other users (and from before 2.18.2) are never sent under this user's name (Q-66); this
        // user's offline edits from before the session ended go out now, without opening each note.
        void dropForeignCaches(me.id).then((lost) => {
          if (lost) toast(tn(lost, 'Offline-Änderungen in einer Notiz aus einer älteren Version wurden verworfen.', 'Offline-Änderungen in {n} Notizen aus einer älteren Version wurden verworfen.'), 'error', 15_000);
          if (unsyncedNotes(me.id)) void flushUnsynced(me);
        });
        await loadSettings();
        await openStartPage();
        setPhase('ready');
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) setPhase('login');
        else throw e;
      }
    } catch (e) {
      setError((e as Error).message || t('Server nicht erreichbar'));
      setPhase(isRemoteMode() ? 'connect' : 'error');
    }
  }, [setInfo, setUser]);

  // Custom server icon doubles as favicon; the default logo follows the accent colour.
  const iconVersion = info?.iconVersion ?? 0;
  // Signed out, the server colour stands in for the own one (login page of new visitors).
  // Without an accent the favicon takes the colour of the theme family like the logo (honey, leaf, …).
  const accent = useLogoAccent();
  useEffect(() => setServerAccent(info?.accent), [info?.accent]);
  useEffect(() => setServerTheme(info?.defaultAppTheme), [info?.defaultAppTheme]);
  useEffect(() => {
    const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (!link) return;
    link.type = iconVersion ? 'image/webp' : 'image/svg+xml';
    link.href = iconVersion ? api.url(api.iconPath(iconVersion)) : accent ? logoDataUrl(accent) : '/favicon.svg';
  }, [iconVersion, accent]);

  useEffect(() => {
    /**
     * Session over without logging out here (Q-66): expired, revoked, new password elsewhere (401), or another account
     * signed in in another window ('switched' – the cookie is that account's now). The offline copies go, except those
     * with edits not on the server yet – sent when the same user signs in again.
     */
    const endSession = (why: 'unauthorized' | 'switched' | 'signedOut') => {
      const ended = useApp.getState().user;
      if (!ended) return;
      if (why === 'unauthorized') endedBy401 = Date.now();
      if (why === 'switched') toast(t('In einem anderen Fenster wurde das Konto gewechselt – hier bist du abgemeldet.'), 'info', 15_000);
      if (why === 'signedOut') toast(t('In einem anderen Fenster wurdest du abgemeldet.'), 'info', 15_000);
      void sessionEnded(ended.id).then((pending) => {
        if (pending)
          toast(
            tn(
              pending,
              'Sitzung beendet – eine Notiz hat noch nicht übertragene Änderungen. Melde dich mit demselben Konto wieder an, um sie zu übertragen; eine Anmeldung mit einem anderen Konto verwirft sie.',
              'Sitzung beendet – {n} Notizen haben noch nicht übertragene Änderungen. Melde dich mit demselben Konto wieder an, um sie zu übertragen; eine Anmeldung mit einem anderen Konto verwirft sie.',
            ),
            'error',
            60_000,
          );
      });
      setUser(null);
      // A switch in another window: the stored token is that window's (the new account) – keep it.
      if (isRemoteMode() && why !== 'switched') {
        const p = currentProfile();
        if (p) saveProfile({ ...p, token: null });
        api.token = null;
      }
      setPhase('login');
    };
    // When this window's session just ended with a 401: a sign-out announced right after was the reason (2.25.1, full
    // run: a request of the open note got the 401 3 ms after the other window logged out, before its message came).
    let endedBy401 = 0;
    onUnauthorized(() => endSession('unauthorized'));
    // Signed in or out in another window of this browser (Q-66).
    const offAnnounced = onUserAnnounced((id) => {
      if (id === null && !useApp.getState().user && Date.now() - endedBy401 < 5000) {
        endedBy401 = 0;
        toast(t('In einem anderen Fenster wurdest du abgemeldet.'), 'info', 15_000);
        return;
      }
      const step = reactToUser(useApp.getState().user?.id ?? null, id);
      if (step === 'end') endSession(id ? 'switched' : 'signedOut');
      else if (step === 'boot') void boot();
    });
    // Back in this window: the session may belong to someone else now (no BroadcastChannel, another browser window).
    const onFocus = () => {
      const u = useApp.getState().user;
      if (!u || isRemoteMode()) return;
      api.me().then(
        (me) => me.id !== u.id && useApp.getState().user?.id === u.id && endSession('switched'),
        () => {},
      );
    };
    window.addEventListener('focus', onFocus);
    void boot();
    return () => {
      offAnnounced();
      window.removeEventListener('focus', onFocus);
    };
  }, [boot, setUser]);

  // Settings and the search overlay everywhere (overview, administration, vaults).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!useApp.getState().user) return;
      if (globalHotkeyPressed(e, 'settings.open')) {
        e.preventDefault();
        e.stopPropagation();
        useApp.getState().openSettings();
        return;
      }
      if (globalHotkeyPressed(e, 'ai.open') && aiAvailable()) {
        e.preventDefault();
        e.stopPropagation();
        closeSpotlight();
        navigate({ name: 'ai', chatId: null });
        return;
      }
      if (globalHotkeyPressed(e, 'graph.global')) {
        e.preventDefault();
        e.stopPropagation();
        closeSpotlight();
        toggleVaultGraph();
        return;
      }
      if (globalHotkeyPressed(e, 'search.global')) {
        e.preventDefault();
        e.stopPropagation();
        if (useSpotlight.getState().open) closeSpotlight();
        else openSpotlight();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  const settingsSection = useApp((s) => s.settingsSection);
  const imageUiActive = useImageUi((s) => !!(s.lightbox || s.editor || s.save || s.generate));
  useEffect(() => {
    if (signedIn && route.name === 'settings') {
      useApp.getState().openSettings(route.section || 'appearance');
    }
  }, [signedIn, route]);

  let screen: React.ReactNode;
  let moduleView: React.ReactNode | null = null;
  if (phase === 'loading') screen = <div className="center-screen faint">{t('Verbinde …')}</div>;
  else if (phase === 'error')
    screen = (
      <div className="center-screen with-galaxy">
        <GalaxyBackground />
        <div className="card">
          <h1>{t('Server nicht erreichbar')}</h1>
          <p className="sub">{error}</p>
          <button className="btn primary" onClick={boot}>
            {t('Erneut versuchen')}
          </button>
        </div>
      </div>
    );
  else if (phase === 'connect') screen = <ConnectScreen error={error} onConnected={boot} />;
  else if (phase === 'setup') screen = <SetupScreen onDone={boot} />;
  else if (route.name === 'invite') screen = <InviteScreen token={route.token} onDone={boot} />;
  else if (phase === 'login' || !user) screen = <LoginScreen serverName={info?.serverName ?? 'Vault Server'} onDone={boot} />;
  else if (route.name === 'admin') screen = <AdminScreen onLogout={boot} />;
  else if (route.name === 'archive') screen = <ArchiveScreen onLogout={boot} />;
  // 2.35 M1: Start, Ask AI and Lernen come from the module register (modules/screens.tsx), as does `#/m/<id>`.
  else if ((moduleView = moduleScreen(route, boot))) screen = moduleView;
  else if (route.name === 'vault') screen = <Workspace key={route.vaultId} vaultId={route.vaultId} initialPath={route.path} />;
  // 2.26 (T5): the same vault as a course (its own store: no tabs of the workspace are touched).
  else if (route.name === 'course') screen = <Workspace key={`course:${route.vaultId}`} vaultId={route.vaultId} initialPath={route.path} course={route.view === 'path' ? 'path' : true} />;
  else if (route.name === 'shortcut') screen = <AppShortcut action={route.action} />;
  else screen = <VaultListScreen onLogout={boot} spaceId={route.name === 'home' ? (route.spaceId ?? null) : null} />;

  return (
    <Fragment key={language}>
      <Suspense fallback={null}>{screen}</Suspense>
      {phase === 'ready' && user && route.name !== 'invite' && <SpotlightSearch />}
      {phase === 'ready' && user && route.name !== 'invite' && <VaultGraphHost />}
      {phase === 'ready' && user && route.name !== 'invite' && <BackToast />}
      {phase === 'ready' && user && <NotifyHost key={user.id} userId={user.id} />}
      {phase === 'ready' && user && settingsSection !== null && (
        <Suspense fallback={null}>
          <LazySettingsDialog />
        </Suspense>
      )}
      <DialogHost />
      {imageUiActive && (
        <Suspense fallback={null}>
          <LazyImageHost />
        </Suspense>
      )}
      <ContextMenuHost />
      <Toasts />
    </Fragment>
  );
}
