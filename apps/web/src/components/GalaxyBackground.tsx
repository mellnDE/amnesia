import { useMemo, useState } from 'react';
import { Maximize2, ZoomIn } from 'lucide-react';
import { getLanguage, t as tr, type GalaxyView, type Language, type VaultUniverse } from '@vault/shared';
import { useApp } from '../lib/store';
import { useGalaxyPrefs } from '../lib/galaxy-prefs';
import { useSettings } from '../lib/settings';
import { GALAXY_CLUSTERS, makeGalaxy } from './galaxy';
import { galaxyLabel } from './galaxy-labels';
import { GalaxyCanvas } from './GalaxyCanvas';
import { ThemeGraphCanvas, themeGraphModeFor, type ThemeGraphMode } from './NatureGraphCanvas';
import { ThemeBubbles } from './ThemeBubbles';

const VIEW_KEY = 'vault.galaxyView';
/** Stars of the dust: fewer in the low performance mode. */
export const DUST = 3000;
export const DUST_LOW = 700;

function storedView(): GalaxyView | null {
  try {
    const v = sessionStorage.getItem(VIEW_KEY);
    return v === 'full' || v === 'zoom' ? v : null;
  } catch {
    return null;
  }
}

/**
 * Placeholder vaults and notes for the Natur and Classic login graphs (R5-W07): the easter eggs of the Space login
 * galaxy, one vault per cluster (its first name), its notes the rest – a few in a folder, a few linked across.
 * All clusters by default (R6-W12: it used to take only the first 9 of 22, about half of the Space login's names).
 */
export function placeholderUniverse(serverName: string, lang: Language, clusters: number = GALAXY_CLUSTERS.length): VaultUniverse {
  const picked = GALAXY_CLUSTERS.slice(0, clusters);
  const vaults = picked.map(([hub, ...notes], i) => ({
    id: `demo-${i}`,
    name: galaxyLabel(hub, lang),
    icon: null,
    truncated: false,
    entries: [
      ...(notes.length > 6 ? [{ path: 'Mehr', type: 'folder' as const }] : []),
      ...notes.map((n, j) => ({ path: `${notes.length > 6 && j >= 6 ? 'Mehr/' : ''}${galaxyLabel(n, lang).replace(/[\\/]/g, '-')}.md`, type: 'file' as const })),
    ],
  }));
  const links = vaults.slice(1, 5).map((v, i) => ({ fromVault: v.id, fromPath: v.entries.find((e) => e.type === 'file')?.path ?? '', toVault: vaults[(i + 3) % vaults.length].id, toPath: null }));
  return { serverName, vaults, links };
}

/**
 * Behind the login card in Natur and Classic (R5-W07): the theme's graph with placeholder vaults and notes, not
 * clickable. With effects – only the low-performance mode (the user's cached choice or the server's) calms it, as
 * for the Space galaxy.
 */
function ThemeBackdrop({ mode, lowPerf }: { mode: ThemeGraphMode; lowPerf: boolean }) {
  const serverName = useApp((s) => s.info?.serverName) || 'Vault Server';
  useSettings((s) => s.settings.locale.language);
  const lang = getLanguage();
  const data = useMemo(() => placeholderUniverse(serverName, lang), [serverName, lang]);
  // Full or zoomed like the Space galaxy (R6-W09): the server's default, a visitor's switch holds for this tab.
  const [view, toggle] = useLoginView();
  // No bar to fit below (":scope > .none" matches nothing); labels keep clear of the login card instead of being
  // cut by it or shining through it (R6-A01), as the Space galaxy does with ':scope > .card'.
  // Dragging, the wheel, a pinch and hovering work as in the Space galaxy (R6-W10); a click opens nothing.
  return (
    <>
      <ThemeGraphCanvas data={data} mode={mode} serverName={serverName} lowPerf={lowPerf} hideBehind=":scope > .none" avoidBehind=":scope > .card" zoomed={view === 'zoom'} onActivate={() => {}} backdrop />
      {/* Aero (2.35): a drifting aurora and a meadow hill over the bubbles; pure CSS, no clicks. */}
      {mode === 'bubbles' && (
        <div className="aero-meadow" aria-hidden="true">
          <i className="aero-aurora" />
          <ThemeBubbles />
          <i className="aero-hill" />
        </div>
      )}
      {toggle}
    </>
  );
}

/**
 * The galaxy behind the login and setup card: easter eggs, no real notes. Form and low performance mode come
 * from the user's settings (cached on this device) or the server; the view (full or zoomed) from the server,
 * switchable top left for this tab.
 */
export function GalaxyBackground() {
  // Natur and Classic show their own graph (R5-W07); Space keeps its galaxy exactly as before.
  const appTheme = useSettings((s) => s.settings.appearance.appTheme);
  const adapter = useSettings((s) => s.settings.appearance.customTheme?.graphAdapter ?? 'galaxy');
  const themeMode = themeGraphModeFor(appTheme, adapter);
  const { lowPerf } = useGalaxyPrefs();
  if (themeMode) return <ThemeBackdrop mode={themeMode} lowPerf={lowPerf} />;
  return <SpaceGalaxyBackground />;
}

/** The login view (full or zoomed) and its switch top left: the server's default, a visitor's choice for the tab. */
function useLoginView(): [GalaxyView, React.ReactNode] {
  const serverView = useApp((s) => s.info?.galaxyView);
  const [own, setOwn] = useState<GalaxyView | null>(storedView);
  const mode: GalaxyView = own ?? serverView ?? 'full';
  const other: GalaxyView = mode === 'full' ? 'zoom' : 'full';
  const label = other === 'zoom' ? tr('Zoom-Ansicht') : tr('Vollansicht');
  const toggle = (
    <button
      type="button"
      className="galaxy-view-toggle"
      title={label}
      aria-label={label}
      aria-pressed={mode === 'zoom'}
      onClick={() => {
        setOwn(other);
        try {
          sessionStorage.setItem(VIEW_KEY, other);
        } catch {
          /* private mode: the switch holds until reload */
        }
      }}
    >
      {other === 'zoom' ? <ZoomIn size={15} /> : <Maximize2 size={15} />}
      <span>{label}</span>
    </button>
  );
  return [mode, toggle];
}

function SpaceGalaxyBackground() {
  const [mode, toggle] = useLoginView();
  const { shape, lowPerf } = useGalaxyPrefs();
  const galaxy = useMemo(() => {
    const g = makeGalaxy(5141, lowPerf ? DUST_LOW : DUST, { shape });
    // Names in the UI language: German on a German system, English everywhere else.
    const lang = getLanguage();
    for (const n of g.nodes) n.label = galaxyLabel(n.label, lang);
    return g;
  }, [shape, lowPerf]);

  // Space stays as it was: the same switch, now shared with Natur and Classic (useLoginView).
  return (
    <>
      <GalaxyCanvas galaxy={galaxy} mode={mode} lowPerf={lowPerf} shape={shape} />
      {toggle}
    </>
  );
}
