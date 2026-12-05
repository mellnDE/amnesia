/**
 * 2.36 C1: the page of an installed module – its HTML in a sandboxed frame below the top bar. Opaque origin (no
 * `allow-same-origin`): no cookies, no storage, no network of its own (CSP of the page, `connect-src 'none'`); it
 * reaches the server only through the port the app hands out on `vault:ready` (./frame-host.ts).
 *
 * A new version has a new address (file token): the frame then loads anew (`key`). When the server no longer knows
 * the module (off, taken away, uninstalled), the app asks for the list again and leaves the page.
 */
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { getLanguage, t, type ModuleFrameInit, type ModuleInfo } from '@vault/shared';
import { OverviewTopbar } from '../screens/VaultListScreen';
import { ThemeBubbles } from '../components/ThemeBubbles';
import { api, isRemoteMode } from '../lib/connection';
import { navigate } from '../lib/router';
import { useSettings } from '../lib/settings';
import { toast } from '../lib/store';
import { FrameHost, safeModulePath, themeTokens } from './frame-host';
import { refreshModules, useModuleList } from './store';

function scheme(): 'light' | 'dark' {
  return document.documentElement.dataset.colorScheme === 'light' ? 'light' : 'dark';
}

export function ModuleFrame({
  info,
  path = '',
  entryOverride,
  mode = 'page',
  className,
  style,
  title,
}: {
  info: ModuleInfo;
  path?: string;
  entryOverride?: string;
  mode?: 'page' | 'widget';
  className?: string;
  style?: CSSProperties;
  title?: string;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const port = useRef<MessagePort | null>(null);
  const srcEntry = entryOverride ?? info.entry;
  // Any address from the hash, also one a link from outside made up: only plain sub-paths reach the module (C-09).
  const safePath = safeModulePath(path);
  const pathRef = useRef(safePath);
  pathRef.current = safePath;
  const language = useSettings((s) => s.settings.locale.language);

  const init = (): ModuleFrameInit => ({ module: { id: info.id, version: info.version }, lang: getLanguage(), scheme: scheme(), theme: themeTokens(), path: pathRef.current });
  const sendUpdate = () => port.current?.postMessage({ type: 'update', init: init() });

  useEffect(() => {
    const host = new FrameHost({
      call: (method, args) => api.moduleHost(info.id, method, args),
      navigate: (p) => navigate({ name: 'module', id: info.id, path: p || null }),
      currentPath: mode === 'widget' ? undefined : () => pathRef.current,
      onGone: () => void refreshModules(),
    });
    // A page that greets again and again would make a new channel each time: a few reloads are fine (Sonnet C-06).
    let greetings = 0;
    const onMessage = (e: MessageEvent) => {
      // Only this frame, only its sandboxed (opaque) document, only the one greeting.
      const win = frame.current?.contentWindow;
      if (!win || e.source !== win || e.origin !== 'null') return;
      const data = e.data as { type?: unknown; v?: unknown } | null;
      if (!data || data.type !== 'vault:ready' || data.v !== 1) return;
      if (++greetings > 20) return;
      // A reload of the frame greets again: the old port goes (Sonnet R1-05).
      port.current?.close();
      const ch = new MessageChannel();
      const mine = ch.port1;
      port.current = mine;
      mine.onmessage = (ev) => {
        void host.handle(ev.data).then((reply) => {
          if (reply && port.current === mine) mine.postMessage(reply);
        });
      };
      win.postMessage({ type: 'vault:port', init: init() }, '*', [ch.port2]);
    };
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      port.current?.close();
      port.current = null;
    };
    // `init` reads refs and the document: the listener stays for the life of this frame (one per version, `key`).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [info.id]);

  // Language or the sub-address changed: the module hears it.
  useEffect(() => {
    const id = requestAnimationFrame(sendUpdate);
    return () => cancelAnimationFrame(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [language, safePath]);

  // The theme: whatever applies it (settings, the system's light/dark, the server's theme) changes <html> – one
  // update a frame after it (Sonnet C-05).
  useEffect(() => {
    let raf = 0;
    const obs = new MutationObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(sendUpdate);
    });
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-color-scheme', 'data-theme', 'data-app-theme', 'style', 'class'] });
    return () => {
      obs.disconnect();
      cancelAnimationFrame(raf);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!srcEntry) return null;

  return (
    <iframe
      ref={frame}
      className={className ?? 'module-frame'}
      style={style}
      data-mode={mode}
      title={title ?? info.i18n?.[getLanguage()]?.name ?? info.name}
      src={api.url(`/${srcEntry}`)}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      allow="camera 'none'; microphone 'none'; geolocation 'none'; display-capture 'none'; clipboard-read 'none'; clipboard-write 'none'"
    />
  );
}

/** `#/m/<id>[/<path>]` of an installed module: the top bar and its frame, or back home when it is not there. */
export function ModulePage({ id, path, onLogout }: { id: string; path: string | null; onLogout: () => void }) {
  const list = useModuleList();
  const info = list?.find((m) => m.id === id && !m.builtin && !!m.entry) ?? null;
  // Which id the server was asked about (a change of module keeps this page: the answer must be for this id, C-07).
  const [askedFor, setAskedFor] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const native = isRemoteMode();

  // Not in the last answer: ask once more (installed or shared a moment ago) before saying no. A failed answer
  // (network) is tried again once and never taken for "not there" (Sonnet C-03).
  useEffect(() => {
    let live = true;
    setFailed(false);
    void (async () => {
      let l = await refreshModules();
      if (!l && live) {
        await new Promise((r) => setTimeout(r, 2000));
        l = await refreshModules();
      }
      if (!live) return;
      if (l) setAskedFor(id);
      else setFailed(true);
    })();
    return () => {
      live = false;
    };
  }, [id]);

  useEffect(() => {
    if (askedFor === id && !info) {
      toast(t('Dieses Modul gibt es hier nicht.'), 'error');
      navigate({ name: 'home', spaceId: null }, true);
    }
  }, [askedFor, id, info]);

  let body;
  if (native)
    // The app's own policy (tauri.conf.json, frame-src) allows no frames from the server: modules open in the browser
    // for now (Sonnet C-01).
    body = <p className="module-note">{t('Module laufen in dieser Version nur im Browser. Öffne den Server im Browser, um „{name}“ zu nutzen.', { name: info?.name ?? id })}</p>;
  else if (info) body = <ModuleFrame key={info.entry} info={info} path={path ?? ''} />;
  else if (failed) body = <p className="module-note">{t('Der Server ist gerade nicht erreichbar.')}</p>;
  else body = <div className="module-loading" aria-busy="true" />;

  return (
    <div className="page module-page theme-texture">
      <ThemeBubbles />
      <OverviewTopbar onLogout={onLogout} />
      <main className="module-body">{body}</main>
    </div>
  );
}
