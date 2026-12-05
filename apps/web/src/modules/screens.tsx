/**
 * 2.35 M1: the screens of the built-in modules – App asks here instead of an if/else per route. The start page loads
 * with the app; Ask AI and Lernen load when first opened (R2-P05, W1-06). A module route `#/m/<id>` of a built-in
 * module leads to the module's own address (`ModuleRedirect`); an unknown or unavailable id leads home.
 */
import { useEffect, type ReactNode } from 'react';
import { BUILTIN_MODULE_IDS, t } from '@vault/shared';
import { lazyScreen } from '../lib/lazy-screen';
import { navigate, type Route } from '../lib/router';
import { toast, useApp } from '../lib/store';
import { VaultListScreen } from '../screens/VaultListScreen';
import { moduleById, moduleForRoute } from './registry';

export const chatScreen = lazyScreen(() => import('../screens/ai/ChatScreen').then((m) => m.ChatScreen));
const learnScreen = lazyScreen(() => import('../screens/course/LearnScreen').then((m) => m.LearnScreen));
const trackScreen = lazyScreen(() => import('../screens/course/LearnScreen').then((m) => m.TrackScreen));
const ChatScreen = chatScreen.Screen;
const LearnScreen = learnScreen.Screen;
const TrackScreen = trackScreen.Screen;
const modulePage = lazyScreen(() => import('./ModuleFrame').then((m) => m.ModulePage));
const ModulePage = modulePage.Screen;

type Render = (route: Route, onLogout: () => void) => ReactNode | null;

const SCREENS: Record<string, Render> = {
  home: (r, onLogout) => (r.name === 'home' ? <VaultListScreen onLogout={onLogout} spaceId={r.spaceId ?? null} /> : null),
  ai: (r, onLogout) =>
    r.name === 'ai' ? (
      <ChatScreen chatId={r.chatId} folderId={r.folderId ?? null} gallery={!!r.gallery} apps={r.apps ? (r.appId ?? '') : null} tasks={r.tasks ? (r.taskId ?? '') : null} onLogout={onLogout} />
    ) : null,
  // 2.30 (B): "Lernen" with its tabs Kurse | Karte | Üben (the old addresses lead to their tab) and the track page.
  // A course itself (`course`) belongs to Lernen in the pill but opens in the workspace (App).
  learn: (r, onLogout) =>
    r.name === 'learn' && r.view === 'track' ? (
      <TrackScreen onLogout={onLogout} />
    ) : r.name === 'learn' || r.name === 'courses' || r.name === 'practice' ? (
      <LearnScreen tab={r.name === 'courses' ? 'karte' : r.name === 'practice' ? 'ueben' : 'kurse'} onLogout={onLogout} />
    ) : null,
};

/** The screen of the module this route belongs to, or null (App renders vaults, admin, archive … itself). */
export function moduleScreen(route: Route, onLogout: () => void): ReactNode | null {
  if (route.name === 'module') {
    // A built-in module leads to its own address; an installed one shows its page in a frame (2.36 C).
    if (BUILTIN_MODULE_IDS.includes(route.id)) return <ModuleRedirect id={route.id} />;
    return <ModulePage id={route.id} path={route.path} onLogout={onLogout} />;
  }
  const m = moduleForRoute(route);
  return m ? (SCREENS[m.manifest.id]?.(route, onLogout) ?? null) : null;
}

function ModuleRedirect({ id }: { id: string }) {
  useEffect(() => {
    let live = true;
    const m = moduleById(id);
    void (m ? m.available(useApp.getState().user) : Promise.resolve(false)).then((ok) => {
      // A re-run (StrictMode, a new id) cancels the old answer: one toast, one redirect.
      if (!live) return;
      if (ok && m) navigate(m.route, true);
      else {
        toast(t('Dieses Modul gibt es hier nicht.'), 'error');
        navigate({ name: 'home', spaceId: null }, true);
      }
    });
    return () => {
      live = false;
    };
  }, [id]);
  return null;
}
