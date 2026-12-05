import { useEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import { GraduationCap, Orbit, Pause, Play, Settings, X } from 'lucide-react';
import { t, type VaultUniverse } from '@vault/shared';
import { countNotes, countVaults } from '../lib/counts';
import { api } from '../lib/connection';
import { navigate, useRoute } from '../lib/router';
import { toastError, useApp } from '../lib/store';
import { useGalaxyPrefs } from '../lib/galaxy-prefs';
import { usePresence, motionMs } from '../lib/presence';
import { globalHotkeyPressed, useHotkey, useHotkeyLabel, withHotkey } from '../lib/hotkeys';
import { openFolder, vaultNameOf } from '../lib/vault-links';
import { jumped, rememberHere } from '../lib/back-to';
import { GalaxyCanvas } from './GalaxyCanvas';
import { THEME_GRAPH_MAX_ENTRIES, ThemeGraphCanvas, themeGraphModeFor, type ThemeGraphMode, type ThemeGraphNode } from './NatureGraphCanvas';
import { DUST, DUST_LOW } from './GalaxyBackground';
import { graphScale, vaultGalaxy, withoutCourses } from './vault-galaxy';
import { updateSettings, useSettings } from '../lib/settings';
import { closeMenu } from './ui';
import { Toggle } from './settings-ui';
import type { GalaxyNode } from './galaxy';

/** The vault graph lies above every page: opened from the overview's header or by its shortcut from anywhere. */
export const useVaultGraph = create<{ open: boolean }>(() => ({ open: false }));
export const openVaultGraph = () => {
  // An open context menu of the page would otherwise stay above the overlay.
  closeMenu();
  // A node opens another place: "Back to …" leads to the page the graph was opened from.
  rememberHere();
  useVaultGraph.setState({ open: true });
};
export const closeVaultGraph = () => useVaultGraph.setState({ open: false });
export const toggleVaultGraph = () => (useVaultGraph.getState().open ? closeVaultGraph() : openVaultGraph());

/** How often the open graph asks for changes (there is no push channel across vaults). */
const POLL_MS = 3000;
/**
 * The universe last shown: an opened graph starts with it, so what changed since then (a new note, a deleted
 * vault, a new link) animates in when the fresh one arrives. Kept per user alongside its ETag for 304 polling.
 */
let lastShown: { user: string; data: VaultUniverse; etag: string | null } | null = null;
/** Whether the galaxy turns (space key or the button); kept while the page lives. */
const useSpin = create<{ spinning: boolean }>(() => ({ spinning: true }));
const toggleSpin = () => useSpin.setState((s) => ({ spinning: !s.spinning }));

/** Mounts the graph while it is open or fading out; leaving the page closes it. */
export function VaultGraphHost() {
  const open = useVaultGraph((s) => s.open);
  const presence = usePresence(open, 260);
  const route = useRoute();
  const hash = route.name === 'vault' ? `${route.vaultId}/${route.path ?? ''}` : route.name === 'ai' ? `ai/${route.chatId ?? ''}` : route.name;
  const lastHash = useRef(hash);
  useEffect(() => {
    if (lastHash.current !== hash && useVaultGraph.getState().open) closeVaultGraph();
    lastHash.current = hash;
  }, [hash]);
  if (!presence.mounted) return null;
  return <VaultGalaxy state={presence.state} />;
}

/**
 * The vault graph: one galaxy with the server's name as its core, every vault (not archived, not hidden from
 * search) with its folders and notes, links between vaults as threads. A click on a node opens it. The galaxy grows
 * with what it shows: a few notes make a small one.
 */
function VaultGalaxy({ state }: { state: string }) {
  const userId = useApp((s) => s.user?.id ?? '');
  const [data, setData] = useState<VaultUniverse | null>(() => (lastShown?.user === userId ? lastShown.data : null));
  const info = useApp((s) => s.info);
  const { shape, lowPerf } = useGalaxyPrefs();
  const spinning = useSpin((s) => s.spinning);
  const [reducedMotion, setReducedMotion] = useState(() => motionMs(1) === 0);
  // R5-R11: the dialog takes the focus when it opens and gives it back to where it was when it closes.
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const node = rootRef.current;
    node?.focus({ preventScroll: true });
    // aria-modal: Tab and Shift+Tab stay inside the dialog (R5-R11).
    const onTab = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || !node) return;
      const items = [...node.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])')].filter((el) => el.offsetParent !== null);
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      const at = document.activeElement;
      if (e.shiftKey && (at === first || at === node)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (at === last || !node.contains(at))) {
        e.preventDefault();
        first.focus();
      }
    };
    node?.addEventListener('keydown', onTab);
    return () => {
      node?.removeEventListener('keydown', onTab);
      const now = document.activeElement;
      if (before?.isConnected && (!now || now === document.body || !now.isConnected || node?.contains(now))) before.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    const update = () => setReducedMotion(motionMs(1) === 0);
    update();
    const mo = new MutationObserver(update);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    const mq = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
    mq?.addEventListener('change', update);
    return () => {
      mo.disconnect();
      mq?.removeEventListener('change', update);
    };
  }, []);
  const spinKey = useHotkeyLabel('graph.rotate');
  // "␣" alone says little in a sentence.
  const spinWord = useHotkey('graph.rotate') === 'Space' ? t('Leertaste') : spinKey;

  // Live: asks again every few seconds while the tab is visible (and right away when it comes back); only a
  // changed answer rebuilds the galaxy, which then glides into its new form.
  useEffect(() => {
    let live = true;
    let first = true;
    let busy = false;
    const load = async () => {
      if (busy || document.visibilityState === 'hidden') return;
      busy = true;
      try {
        const curEtag = lastShown?.user === userId ? lastShown.etag : null;
        const { data: u, etag } = await api.universeIfChanged(curEtag);
        if (!live) return;
        if (u) {
          lastShown = { user: userId, data: u, etag };
          setData(u);
        } else if (lastShown?.user === userId) {
          lastShown.etag = etag;
          setData((d) => d ?? lastShown!.data);
        }
      } catch (e) {
        // Only a failing first load closes the graph; a hiccup while polling waits for the next round.
        if (first && live) {
          toastError(e);
          closeVaultGraph();
        }
      } finally {
        first = false;
        busy = false;
      }
    };
    void load();
    const timer = setInterval(() => void load(), POLL_MS);
    const onVisible = () => void load();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      live = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [userId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (globalHotkeyPressed(e, 'graph.rotate')) {
        // Not while typing or while a dialog or menu lies above the graph.
        const el = document.activeElement as HTMLElement | null;
        if (e.defaultPrevented || el?.closest('input, textarea, select, [contenteditable="true"]') || document.querySelector('.modal-backdrop, .context-menu, .spotlight')) return;
        e.preventDefault();
        toggleSpin();
        return;
      }
      // Esc closes a dialog or menu above the graph first (the settings).
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('.modal-backdrop, .context-menu, .spotlight')) return;
      e.preventDefault();
      closeVaultGraph();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // 2.30 (B): courses only with "Kurse zeigen" (a setting of the user, off by default).
  const showCourses = useSettings((s) => s.settings.galaxy.showCourses) === true;
  const appTheme = useSettings((s) => s.settings.appearance.appTheme);
  const customGraphAdapter = useSettings((s) => s.settings.appearance.customTheme?.graphAdapter ?? 'galaxy');
  const themeGraphMode: ThemeGraphMode | null = themeGraphModeFor(appTheme, customGraphAdapter);
  const all = data;
  const hasCourses = !!all?.vaults.some((v) => v.course);
  const shownData = useMemo(() => (all && !showCourses ? withoutCourses(all) : all), [all, showCourses]);
  // Grows a little with every vault (and every few notes), ever more slowly, without an end.
  const noteCount = useMemo(() => shownData?.vaults.reduce((sum, v) => sum + v.entries.filter((e) => e.type === 'file').length, 0) ?? 0, [shownData]);
  const scale = graphScale(shownData?.vaults.length ?? 0, noteCount);
  const galaxy = useMemo(
    () =>
      !themeGraphMode && shownData
        ? vaultGalaxy(shownData, { shape, dust: Math.round((lowPerf ? DUST_LOW : DUST) * scale.dust), nebula: Math.round(220 * scale.dust), serverName: shownData.serverName || info?.serverName || t('Vault Server') })
        : null,
    // scale.dust follows the data
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [shownData, shape, lowPerf, info?.serverName, themeGraphMode],
  );

  const openVaultRef = (ref: { kind: string; vaultId?: string; path?: string }) => {
    if (!ref.vaultId) return;
    closeVaultGraph();
    if (data?.vaults.find((v) => v.id === ref.vaultId)?.course) navigate({ name: 'course', vaultId: ref.vaultId, path: ref.kind === 'file' ? (ref.path ?? null) : null });
    else if (ref.kind === 'folder' && ref.path) openFolder(ref.vaultId, ref.path);
    else navigate({ name: 'vault', vaultId: ref.vaultId, path: ref.kind === 'file' ? (ref.path ?? null) : null });
    jumped((id) => data?.vaults.find((v) => v.id === id)?.name ?? vaultNameOf(id));
  };
  const activate = (n: GalaxyNode) => {
    if (n.ref) openVaultRef(n.ref);
  };
  const activateThemeNode = (n: ThemeGraphNode) => {
    if (n.vaultId) openVaultRef({ kind: n.kind, vaultId: n.vaultId, path: n.path });
  };

  const notes = noteCount;
  // Natur turns nothing: there the button pauses the bees and the wind.
  const spinLabel = themeGraphMode ? (spinning ? t('Animation anhalten') : t('Animation fortsetzen')) : spinning ? t('Rotation anhalten') : t('Rotation fortsetzen');
  const truncated = shownData?.vaults.some((v) => v.truncated || (themeGraphMode !== null && v.entries.length > THEME_GRAPH_MAX_ENTRIES));
  const canPause = !lowPerf && !reducedMotion && themeGraphMode !== 'classic';

  return (
    <div ref={rootRef} tabIndex={-1} className={`vault-galaxy is-${state}`} role="dialog" aria-modal="true" aria-label={t('Vault-Graph')}>
      {themeGraphMode && shownData ? (
        <ThemeGraphCanvas
          data={shownData}
          mode={themeGraphMode}
          serverName={shownData.serverName || info?.serverName || t('Vault Server')}
          lowPerf={lowPerf}
          spinning={spinning}
          hideBehind=":scope > .vault-galaxy-bar"
          onActivate={activateThemeNode}
        />
      ) : (
        galaxy && (
          <GalaxyCanvas
            galaxy={galaxy}
            mode="full"
            lowPerf={lowPerf}
            onActivate={activate}
            hideBehind=":scope > .vault-galaxy-bar"
            maxZoom={14 / scale.size}
            hubLabelsFrom={0}
            shape={shape}
            size={scale.size}
            spinning={spinning}
          />
        )
      )}
      <div className="vault-galaxy-bar">
        <span className="vault-galaxy-title">
          <Orbit size={15} aria-hidden /> <span className="vault-galaxy-title-text">{t('Vault-Graph')}</span>
        </span>
        {shownData && (
          <span className="vault-galaxy-count faint">
            {`${countVaults(shownData.vaults.length)} · ${countNotes(notes)}`}
            {truncated ? ` · ${t('gekürzt')}` : ''}
          </span>
        )}
        <span className="spacer" />
        {hasCourses && (
          <span className="vault-galaxy-switch" title={t('Kurse zeigen')}>
            <GraduationCap size={15} aria-hidden /> <span className="hide-mobile">{t('Kurse zeigen')}</span>
            <Toggle label={t('Kurse zeigen')} checked={showCourses} onChange={(v) => updateSettings({ galaxy: { showCourses: v } })} />
          </span>
        )}
        {canPause && (
          <button type="button" className="icon-btn" onClick={toggleSpin} aria-pressed={!spinning} title={withHotkey(spinLabel, spinKey)} aria-label={spinLabel}>
            {spinning ? <Pause size={16} /> : <Play size={16} />}
          </button>
        )}
        <button type="button" className="icon-btn" onClick={() => useApp.getState().openSettings('galaxy')} title={t('Einstellungen der Graph-Ansicht')} aria-label={t('Einstellungen der Graph-Ansicht')}>
          <Settings size={16} />
        </button>
        <button type="button" className="icon-btn" onClick={closeVaultGraph} title={t('Schließen')} aria-label={t('Schließen')}>
          <X size={17} />
        </button>
      </div>
      {!data && <div className="vault-galaxy-loading faint">{t('Vaults werden geladen …')}</div>}
      {shownData && shownData.vaults.length === 0 && <div className="vault-galaxy-loading is-empty faint">{t('Keine Vaults zum Anzeigen. Archivierte und aus der Suche ausgeblendete Vaults fehlen hier.')}</div>}
      <p className="vault-galaxy-hint faint">{t('Klick öffnet Vault, Ordner oder Notiz · Ziehen bewegt · Mausrad zoomt · Doppelklick setzt zurück')}
        {spinKey && canPause ? ` · ${themeGraphMode ? t('{key} hält die Animation an', { key: spinWord }) : t('{key} hält die Rotation an', { key: spinWord })}` : ''}</p>
    </div>
  );
}
