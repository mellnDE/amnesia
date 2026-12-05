import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChevronRight, Download, ExternalLink, FilePlus, FileText, Globe, History, Keyboard, Maximize, Minus, Network, Palette, Pause, Play, Plus, Search, SlidersHorizontal, Target, X } from 'lucide-react';
import { isMarkdown, t, tn } from '@vault/shared';
import { api } from '../lib/connection';
import { toastError } from '../lib/store';
import { readUserItem, writeUserItem } from '../lib/user-storage';
import { countEdges, countLinks, countNotes } from '../lib/counts';
import { openMenu, type MenuEntry } from '../components/ui';
import { Segmented } from '../components/settings-ui';
import { bookmarkMenuEntry } from './BookmarksPanel';
import { useWorkspace, useWorkspaceStore } from './store';
import { isViewPath } from './view-tabs';
import { onGraphRequest, takeGraphRequest, type GraphRequest } from './graph-open';
import { GraphEngine, type SimNode } from './graph-engine';
import {
  buildGraph,
  colorOrder,
  connectionCount,
  FORCE_KEYS,
  GRAPH_COLORS,
  GRAPH_DEFAULTS,
  GRAPH_RANGES,
  graphSettingsKey,
  graphSource,
  groupMatchers,
  legendChips,
  linkCounts,
  nodeColor,
  quoteValue,
  readGraphSettings,
  timeRange,
  type GraphColor,
  type GraphSection,
  type GraphSettings,
  type GraphSource,
  type NodeColor,
} from './graph-model';

export { connectionCount } from './graph-model';

/*
 * 2.20: the graph view as a tab (":graph"), variant A "schwebend wie Obsidian": the canvas fills the tab; tools float
 * top left (Global/Lokal, depth, zoom, fit, timelapse, keys), the settings card top right (accordion: filter, groups,
 * display, forces; a bottom sheet on phones), the legend bottom left, the counts bottom right.
 */

const MOBILE = '(max-width: 820px)';
const isMobile = () => typeof matchMedia === 'function' && matchMedia(MOBILE).matches;
/** Saved notes reach the index after the store debounce: load again a moment after a change. */
const RELOAD_MS = 1500;
/** The timelapse plays this long. */
const TIMELAPSE_MS = 7000;

/** CSS colour of a node colour (legend, swatches). */
export function cssColor(c: NodeColor): string {
  switch (c) {
    case 'tag':
      return 'var(--success)';
    case 'attach':
      return 'var(--text-faint)';
    case 'muted':
    case 'ghost':
      return 'var(--text-muted)';
    case 'pink':
      return '#ec4899';
    case 'teal':
      return '#14b8a6';
    default:
      return `var(--hl-${c}-solid)`;
  }
}

const colorName = (c: GraphColor) =>
  ({ purple: t('Lila'), blue: t('Blau'), orange: t('Orange'), green: t('Grün'), red: t('Rot'), yellow: t('Gelb'), pink: t('Pink'), teal: t('Türkis') })[c];

const sectionLabel = (id: GraphSection) => ({ filter: t('Filter'), groups: t('Gruppen'), display: t('Darstellung'), forces: t('Kräfte') })[id];

function Switch({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="gs-row">
      <span>{label}</span>
      <span className="toggle">
        <input type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
        <span className="toggle-track" aria-hidden="true" />
      </span>
    </label>
  );
}

function Range({ label, k, s, set, format }: { label: string; k: keyof typeof GRAPH_RANGES; s: GraphSettings; set: (p: Partial<GraphSettings>) => void; format: (v: number) => string }) {
  const [min, max, step] = GRAPH_RANGES[k];
  return (
    <div className="gs-row col">
      <div className="gs-lab">
        <span>{label}</span>
        <output>{format(s[k])}</output>
      </div>
      <input type="range" min={min} max={max} step={step} value={s[k]} aria-label={label} aria-valuetext={format(s[k])} onChange={(e) => set({ [k]: Number(e.target.value) } as Partial<GraphSettings>)} />
    </div>
  );
}

const times = (v: number) => `${v.toFixed(2)}×`;
const plain = (v: number) => v.toFixed(2);

export function GraphView() {
  const store = useWorkspaceStore();
  const vaultId = useWorkspace((s) => s.vault.id);
  const entries = useWorkspace((s) => s.entries);
  const contentVersion = useWorkspace((s) => s.contentVersion);
  const canWrite = useWorkspace((s) => s.perms.write);
  const [s, setS] = useState<GraphSettings>(() => {
    const st = readGraphSettings(readUserItem(graphSettingsKey(vaultId)));
    // Phones: the settings sheet starts closed (it would cover the graph).
    return isMobile() ? { ...st, panelOpen: false } : st;
  });
  const set = useCallback((p: Partial<GraphSettings>) => setS((old) => ({ ...old, ...p })), []);
  const [src, setSrc] = useState<GraphSource | null>(null);
  const [failed, setFailed] = useState(false);
  /** The note of the local graph: chosen in the graph, else the note opened last. */
  const [center, setCenter] = useState<string | null>(() => store.getState().recentFiles().find((p) => isMarkdown(p) && !isViewPath(p)) ?? null);
  const [until, setUntil] = useState<number | null>(null);
  const [hover, setHover] = useState<SimNode | null>(null);
  const [announce, setAnnounce] = useState('');
  const [keysOpen, setKeysOpen] = useState(false);
  const keysOpenRef = useRef(keysOpen);
  keysOpenRef.current = keysOpen;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const engine = useRef<GraphEngine | null>(null);

  // Settings are kept per user and vault (not the sheet state on phones). A small JSON: written right away.
  useEffect(() => {
    const keep = isMobile() ? { ...s, panelOpen: readGraphSettings(readUserItem(graphSettingsKey(vaultId))).panelOpen } : s;
    writeUserItem(graphSettingsKey(vaultId), JSON.stringify(keep));
  }, [s, vaultId]);

  // A request from a command / the note ("Lokalen Graph öffnen"), now and while the tab is open.
  useEffect(() => {
    const apply = (r: GraphRequest) => {
      if (r.center !== undefined && r.center !== null) setCenter(r.center);
      if (r.mode) set({ mode: r.mode });
    };
    const r = takeGraphRequest();
    if (r) apply(r);
    return onGraphRequest(apply);
  }, [set]);

  // The vault graph: on opening, and again a moment after the tree or a note changed.
  const loaded = useRef(false);
  useEffect(() => {
    let alive = true;
    const load = () =>
      api
        .graph(vaultId)
        .then((g) => {
          if (!alive) return;
          setSrc(graphSource(g));
          setFailed(false);
        })
        .catch((e) => {
          if (!alive) return;
          setFailed(true);
          if (!loaded.current) toastError(e);
        })
        .finally(() => void (loaded.current = true));
    const id = setTimeout(load, loaded.current ? RELOAD_MS : 0);
    return () => {
      alive = false;
      clearTimeout(id);
    };
  }, [vaultId, entries, contentVersion]);

  const order = useMemo(() => (src ? colorOrder(src) : { folders: [], tags: [] }), [src]);
  const built = useMemo(
    () => (src ? buildGraph(src, s, center, until) : null),
    // Only what changes the shown set (display and forces do not).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [src, center, until, s.mode, s.depth, s.search, s.showTags, s.showAttach, s.existingOnly, s.orphans, s.incoming, s.outgoing, s.neighborLinks],
  );

  // The engine lives as long as the tab; its callbacks see the current state through refs.
  const latest = useRef({ s, src, set, store, canWrite });
  latest.current = { s, src, set, store, canWrite };
  const openNode = useCallback((n: SimNode, newTab: boolean) => {
    const { store: st, set: setter } = latest.current;
    const ws = st.getState();
    if (n.kind === 'note' || n.kind === 'attach') ws.openFile(n.id, { newTab });
    else if (n.kind === 'ghost') {
      const from = latest.current.src?.links.find(([, b]) => b === n.id)?.[0];
      void ws.followLink(n.target ?? n.title, { newTab, from });
    } else setter({ search: `tag:#${quoteValue(n.tags[0] ?? n.title.replace(/^#/, ''))}` });
  }, []);
  const localOf = useCallback((n: SimNode) => {
    setCenter(n.id);
    latest.current.set({ mode: 'local' });
  }, []);
  const focusSearch = useCallback(() => {
    const { s: cur, set: setter } = latest.current;
    setter({ panelOpen: true, openSecs: cur.openSecs.includes('filter') ? cur.openSecs : [...cur.openSecs, 'filter'] });
    requestAnimationFrame(() => searchRef.current?.focus());
  }, []);
  const contextMenu = useCallback(
    (n: SimNode, x: number, y: number) => {
      const { store: st, set: setter, s: cur } = latest.current;
      const ws = st.getState();
      const items: MenuEntry[] = [];
      if (n.kind === 'note') {
        items.push(
          { label: t('Öffnen'), icon: <FileText size={15} />, onClick: () => openNode(n, false) },
          { label: t('In neuem Tab öffnen'), icon: <ExternalLink size={15} />, onClick: () => openNode(n, true) },
          { label: t('Lokaler Graph dieser Notiz'), icon: <Target size={15} />, hint: 'L', onClick: () => localOf(n) },
          !n.locked && bookmarkMenuEntry(st, { type: 'file', path: n.id }),
        );
      } else if (n.kind === 'attach') {
        items.push({ label: t('Öffnen'), icon: <FileText size={15} />, onClick: () => openNode(n, false) }, { label: t('In neuem Tab öffnen'), icon: <ExternalLink size={15} />, onClick: () => openNode(n, true) });
      } else if (n.kind === 'ghost') {
        if (latest.current.canWrite) items.push({ label: t('Notiz anlegen'), icon: <FilePlus size={15} />, onClick: () => openNode(n, false) });
      } else {
        const tag = n.tags[0] ?? n.title.replace(/^#/, '');
        items.push(
          { label: t('Nach Tag filtern'), icon: <Search size={15} />, onClick: () => openNode(n, false) },
          { label: t('In der Suche öffnen'), icon: <Search size={15} />, onClick: () => ws.setModal('search', `tag:${tag}`) },
        );
      }
      if (n.folder) {
        const q = `path:${quoteValue(n.folder + '/')}`;
        items.push('separator', {
          label: t('Farbgruppe aus diesem Ordner'),
          icon: <Palette size={15} />,
          onClick: () => setter({ colorBy: 'custom', groups: [{ q, c: GRAPH_COLORS[cur.groups.length % GRAPH_COLORS.length] }, ...cur.groups.filter((g) => g.q !== q)].slice(0, 20) }),
        });
      }
      if (items.length) openMenu({ clientX: x, clientY: y }, items);
    },
    [openNode, localOf],
  );

  useEffect(() => {
    const e = new GraphEngine(canvasRef.current!, cardRef.current, latest.current.s, {
      onHover: setHover,
      onOpen: (n, newTab) => openNode(n, newTab),
      onContext: (n, x, y) => contextMenu(n, x, y),
      onFocus: (n) => setAnnounce(n ? tn(e.neighbours(n), '{title}, {n} Verbindung', '{title}, {n} Verbindungen', { title: n.title }) : ''),
      onKey: (ev, focused) => {
        const k = ev.key;
        if ((k === 'l' || k === 'L') && focused?.kind === 'note') return localOf(focused), true;
        if (k === 'g' || k === 'G') return latest.current.set({ mode: latest.current.s.mode === 'local' ? 'global' : 'local' }), true;
        if (k === '/') return focusSearch(), true;
        if (k === '?') return setKeysOpen((o) => !o), true;
        if (k === 'Escape' && keysOpenRef.current) return setKeysOpen(false), true;
        return false;
      },
    });
    // The cards over the canvas: fitting leaves them room (tools top left, settings top right, legend bottom).
    e.insets = () => {
      const stage = canvasRef.current?.parentElement;
      if (!stage) return { top: 0, right: 0, bottom: 0, left: 0 };
      const r = stage.getBoundingClientRect();
      const box = (sel: string) => stage.querySelector(sel)?.getBoundingClientRect() ?? null;
      const tools = box('.gv-float-tools');
      const panel = box('.gv-float-panel:not(.collapsed)');
      const legend = box('.gv-legend');
      const status = box('.gv-status');
      const sheet = panel && panel.width > r.width * 0.8;
      return {
        top: tools ? tools.bottom - r.top : 0,
        right: panel && !sheet ? r.right - panel.left : 0,
        bottom: Math.max(legend ? r.bottom - legend.top : 0, status ? r.bottom - status.top : 0, sheet ? r.bottom - panel.top : 0),
        left: 0,
      };
    };
    engine.current = e;
    return () => {
      e.destroy();
      engine.current = null;
    };
  }, [openNode, contextMenu, localOf, focusSearch]);

  useEffect(() => engine.current?.setSettings(s), [s]);
  useEffect(() => {
    const groups = groupMatchers(s.groups);
    engine.current?.setColorFn((n) => nodeColor(n, s, order, groups));
  }, [s.colorBy, s.groups, order]); // eslint-disable-line react-hooks/exhaustive-deps
  const local = s.mode === 'local';
  useEffect(() => {
    if (built) engine.current?.setGraph(built, { local, active: center });
  }, [built, local, center]);
  // Another scope (mode, depth, note): fit once the layout has moved.
  const scopeKey = `${s.mode}|${s.depth}|${local ? center : ''}`;
  const firstScope = useRef(true);
  useEffect(() => {
    if (firstScope.current) return void (firstScope.current = false);
    const id = setTimeout(() => engine.current?.fit(), 450);
    return () => clearTimeout(id);
  }, [scopeKey]);

  // "/" anywhere in the tab (not in a field) goes to the search.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
      const el = document.activeElement;
      if (el && el !== document.body && el !== canvasRef.current) return;
      e.preventDefault();
      focusSearch();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [focusSearch]);

  // Timelapse: the notes appear in the order they were made.
  const range = useMemo(() => (src ? timeRange(src) : null), [src]);
  const playing = until !== null;
  useEffect(() => {
    if (!playing || !range) return;
    const t0 = performance.now();
    const id = setInterval(() => {
      const p = Math.min(1, (performance.now() - t0) / TIMELAPSE_MS);
      setUntil(p >= 1 ? null : range.from + (range.to - range.from) * p);
      if (p >= 1) clearInterval(id);
    }, 120);
    return () => clearInterval(id);
  }, [playing, range]);
  const toggleTimelapse = () => {
    if (playing) return setUntil(null);
    if (!range) return;
    if (local) set({ mode: 'global' });
    setUntil(range.from - 1);
  };

  const exportPng = async () => {
    const blob = await engine.current?.toBlob();
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'graph.png';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const notes = built ? built.items.filter((i) => i.kind === 'note').length : 0;
  const connections = built ? connectionCount(built.edges.map((e) => [e.a, e.b] as const)) : 0;
  const chips = built ? legendChips(built, s, order) : [];
  const toggleSec = (id: GraphSection) => set({ openSecs: s.openSecs.includes(id) ? s.openSecs.filter((x) => x !== id) : [...s.openSecs, id] });
  const centerTitle = center ? (src?.items.get(center)?.title ?? center.replace(/\.md$/i, '').split('/').pop()!) : null;
  const kindLabel = (k: string) => (k === 'ghost' ? t('nicht erstellt') : k === 'attach' ? t('Anhang') : t('Tag'));

  const sections: Record<GraphSection, ReactNode> = {
    filter: (
      <>
        <div className="gs-search">
          <Search size={14} aria-hidden="true" />
          <input ref={searchRef} className="input" type="search" placeholder={t('Notizen filtern …')} aria-label={t('Graph filtern')} value={s.search} onChange={(e) => set({ search: e.target.value })} />
        </div>
        <div className="gs-sub">{t('Anzeigen')}</div>
        <Switch label={t('Tags')} checked={s.showTags} onChange={(v) => set({ showTags: v })} />
        <Switch label={t('Anhänge')} checked={s.showAttach} onChange={(v) => set({ showAttach: v })} />
        <Switch label={t('Nur vorhandene Dateien')} checked={s.existingOnly} onChange={(v) => set({ existingOnly: v })} />
        <Switch label={t('Verwaiste Notizen')} checked={s.orphans} onChange={(v) => set({ orphans: v })} />
        {local && (
          <>
            <div className="gs-sub">{t('Lokaler Graph')}</div>
            <Switch label={t('Eingehende Links')} checked={s.incoming} onChange={(v) => set({ incoming: v })} />
            <Switch label={t('Ausgehende Links')} checked={s.outgoing} onChange={(v) => set({ outgoing: v })} />
            <Switch label={t('Links zwischen Nachbarn')} checked={s.neighborLinks} onChange={(v) => set({ neighborLinks: v })} />
          </>
        )}
        <p className="hint gs-hint">{t('Suche wie in der Vault-Suche: path:Ordner, tag:#tag, file:Name, Text im Titel; „-“ davor schließt aus.')}</p>
      </>
    ),
    groups: (
      <>
        <Segmented
          label={t('Farben nach')}
          value={s.colorBy}
          options={[
            { value: 'folder', label: t('Ordner') },
            { value: 'tags', label: t('Tags') },
            { value: 'custom', label: t('Eigene') },
            { value: 'none', label: t('Keine') },
          ]}
          onChange={(colorBy) => set({ colorBy })}
        />
        <div className="gs-groups">
          {s.colorBy === 'custom' && (
            <>
              {s.groups.map((g, i) => (
                <div className="gs-group" key={i}>
                  <button
                    type="button"
                    className="gs-swatch"
                    style={{ background: cssColor(g.c) }}
                    title={t('Farbe: {color} (wechseln)', { color: colorName(g.c) })}
                    aria-label={t('Farbe: {color} (wechseln)', { color: colorName(g.c) })}
                    onClick={() => set({ groups: s.groups.map((x, j) => (j === i ? { ...x, c: GRAPH_COLORS[(GRAPH_COLORS.indexOf(x.c) + 1) % GRAPH_COLORS.length] } : x)) })}
                  />
                  <input className="input" value={g.q} placeholder={t('path:Ordner')} aria-label={t('Suchanfrage der Gruppe')} onChange={(e) => set({ groups: s.groups.map((x, j) => (j === i ? { ...x, q: e.target.value } : x)) })} />
                  <button type="button" className="icon-btn" aria-label={t('Gruppe entfernen')} title={t('Gruppe entfernen')} onClick={() => set({ groups: s.groups.filter((_, j) => j !== i) })}>
                    <X size={14} />
                  </button>
                </div>
              ))}
              {s.groups.length < 20 && (
                <button type="button" className="btn small gs-add" onClick={() => set({ groups: [...s.groups, { q: '', c: GRAPH_COLORS[s.groups.length % GRAPH_COLORS.length] }] })}>
                  <Plus size={14} /> {t('Neue Gruppe')}
                </button>
              )}
              <p className="hint">{t('Die erste passende Gruppe färbt den Knoten.')}</p>
            </>
          )}
          {s.colorBy === 'none' && <p className="hint">{t('Alle Notizen in einer Farbe.')}</p>}
          {(s.colorBy === 'folder' || s.colorBy === 'tags') &&
            (s.colorBy === 'folder' ? order.folders : order.tags).slice(0, 24).map((v, i) => (
              <div className="gs-legend-row" key={v}>
                <i style={{ background: cssColor(GRAPH_COLORS[i % GRAPH_COLORS.length]) }} />
                <span>{s.colorBy === 'tags' ? `#${v}` : v}</span>
              </div>
            ))}
        </div>
      </>
    ),
    display: (
      <>
        <Switch label={t('Pfeile')} checked={s.arrows} onChange={(v) => set({ arrows: v })} />
        <Switch label={t('Größe nach Verbindungen')} checked={s.sizeByLinks} onChange={(v) => set({ sizeByLinks: v })} />
        <Range label={t('Beschriftung ab Zoom')} k="fade" s={s} set={set} format={(v) => (v < -0.3 ? t('früh') : v > 0.3 ? t('spät') : t('mittel'))} />
        <Range label={t('Knotengröße')} k="nodeSize" s={s} set={set} format={times} />
        <Range label={t('Linienstärke')} k="linkWidth" s={s} set={set} format={times} />
        <div className="gs-sub">{t('Mehr')}</div>
        <div className="gs-btns">
          <button type="button" className="btn small" onClick={toggleTimelapse} disabled={!range}>
            {playing ? <Pause size={14} /> : <Play size={14} />} {playing ? t('Anhalten') : t('Zeitraffer')}
          </button>
          <button type="button" className="btn small" onClick={() => void exportPng()}>
            <Download size={14} /> {t('Als Bild')}
          </button>
        </div>
      </>
    ),
    forces: (
      <>
        <Range label={t('Zentrumskraft')} k="center" s={s} set={set} format={plain} />
        <Range label={t('Abstoßung')} k="repel" s={s} set={set} format={(v) => v.toFixed(1)} />
        <Range label={t('Linkkraft')} k="linkForce" s={s} set={set} format={plain} />
        <Range label={t('Linkabstand')} k="linkDist" s={s} set={set} format={(v) => `${Math.round(v)} px`} />
        <button type="button" className="btn ghost small gs-reset" onClick={() => set(Object.fromEntries(FORCE_KEYS.map((k) => [k, GRAPH_DEFAULTS[k]])) as Partial<GraphSettings>)}>
          <History size={14} /> {t('Kräfte zurücksetzen')}
        </button>
      </>
    ),
  };

  const hc = hover && src ? linkCounts(src, hover.id) : null;
  const empty = !built ? (failed ? t('Der Graph konnte nicht geladen werden.') : null) : built.noCenter ? 'center' : built.items.length ? null : s.search.trim() ? t('Keine Notiz passt zum Filter.') : t('Nichts zu zeigen.');

  return (
    <div className="gv">
      <div className={`gv-stage${s.panelOpen ? ' panel-open' : ''}`}>
        <canvas
          ref={canvasRef}
          tabIndex={0}
          role="application"
          aria-roledescription={t('Graph')}
          aria-label={t('Notizgraph. Pfeiltasten wählen Knoten, Enter öffnet, Fragezeichen zeigt alle Tasten.')}
          aria-describedby="gv-status"
        />
        {empty && (
          <div className="gv-empty">
            <Network size={22} aria-hidden="true" />
            {empty === 'center' ? (
              <>
                <span>{t('Keine Notiz geöffnet')}</span>
                <span className="hint">{t('Der lokale Graph zeigt die zuletzt geöffnete Notiz und ihre Nachbarn.')}</span>
              </>
            ) : (
              <span>{empty}</span>
            )}
          </div>
        )}

        <div className="gv-float gv-float-tools" role="toolbar" aria-label={t('Graph-Werkzeuge')}>
          <Segmented
            label={t('Umfang')}
            value={s.mode}
            options={[
              { value: 'global', label: t('Global'), icon: <Globe size={14} />, title: t('Ganzer Vault') },
              { value: 'local', label: t('Lokal'), icon: <Target size={14} />, title: t('Geöffnete Notiz und Nachbarn') },
            ]}
            onChange={(mode) => {
              if (playing) setUntil(null);
              set({ mode });
            }}
          />
          {local && (
            <span className="gv-depth">
              <span className="hide-mobile">{t('Tiefe')}</span>
              <Segmented label={t('Tiefe')} value={s.depth} options={[1, 2, 3].map((d) => ({ value: d as 1 | 2 | 3, label: String(d) }))} onChange={(depth) => set({ depth })} />
            </span>
          )}
          {/* Zoom, fit, timelapse, keys: one group (wraps as a whole next to the open settings). */}
          <span className="gv-tool-group">
          <span className="gv-sep" aria-hidden="true" />
          <button type="button" className="icon-btn hide-mobile" title={t('Verkleinern (−)')} aria-label={t('Verkleinern')} onClick={() => engine.current?.zoomBy(0.8)}>
            <Minus size={16} />
          </button>
          <button type="button" className="icon-btn hide-mobile" title={t('Vergrößern (+)')} aria-label={t('Vergrößern')} onClick={() => engine.current?.zoomBy(1.25)}>
            <Plus size={16} />
          </button>
          <button type="button" className="icon-btn" title={t('Einpassen (F)')} aria-label={t('Einpassen')} onClick={() => engine.current?.fit()}>
            <Maximize size={16} />
          </button>
          <button type="button" className={`icon-btn${playing ? ' active' : ''}`} title={t('Zeitraffer')} aria-label={playing ? t('Zeitraffer anhalten') : t('Zeitraffer abspielen')} aria-pressed={playing} disabled={!range} onClick={toggleTimelapse}>
            {playing ? <Pause size={16} /> : <Play size={16} />}
          </button>
          <button type="button" className={`icon-btn hide-mobile${keysOpen ? ' active' : ''}`} title={t('Tasten (?)')} aria-label={t('Tastenkürzel')} aria-pressed={keysOpen} onClick={() => setKeysOpen((o) => !o)}>
            <Keyboard size={16} />
          </button>
          </span>
        </div>

        <section className={`gv-float gv-float-panel${s.panelOpen ? '' : ' collapsed'}`} aria-label={t('Graph-Einstellungen')}>
          <div className="gp-headrow">
            {s.panelOpen && <span className="gp-title">{t('Graph-Einstellungen')}</span>}
            <button type="button" className={`icon-btn${s.panelOpen ? ' active' : ''}`} aria-label={t('Graph-Einstellungen ein-/ausklappen')} title={t('Graph-Einstellungen')} aria-expanded={s.panelOpen} onClick={() => set({ panelOpen: !s.panelOpen })}>
              {s.panelOpen ? <X size={16} /> : <SlidersHorizontal size={16} />}
            </button>
          </div>
          {s.panelOpen && (
            <div className="gp-body">
              {(['filter', 'groups', 'display', 'forces'] as const).map((id) => {
                const open = s.openSecs.includes(id);
                return (
                  <div className={`gp-sec${open ? ' open' : ''}`} key={id}>
                    <button type="button" aria-expanded={open} aria-controls={`gp-${id}`} onClick={() => toggleSec(id)}>
                      <ChevronRight size={13} aria-hidden="true" />
                      {sectionLabel(id)}
                    </button>
                    {open && (
                      <div className="gp-slot" id={`gp-${id}`}>
                        {sections[id]}
                      </div>
                    )}
                  </div>
                );
              })}
              <div className="gp-foot">
                <button
                  type="button"
                  className="btn ghost small"
                  onClick={() => setS((old) => ({ ...readGraphSettings(null), mode: old.mode, depth: old.depth, panelOpen: old.panelOpen, openSecs: old.openSecs }))}
                >
                  {t('Zurücksetzen')}
                </button>
              </div>
            </div>
          )}
        </section>

        {playing && (
          <div className="gv-timeline" role="status">
            {t('Zeitraffer · {notes}', { notes: countNotes(notes) })}
          </div>
        )}

        {chips.length > 0 && (
          <div className="gv-legend" aria-label={t('Legende')}>
            {chips.map((c) =>
              c.q ? (
                <button type="button" key={c.label} className={`gv-chip${s.search === c.q ? ' on' : ''}`} aria-pressed={s.search === c.q} title={t('Nur {name} zeigen', { name: c.label })} onClick={() => set({ search: s.search === c.q ? '' : c.q! })}>
                  <i style={{ background: cssColor(c.color) }} />
                  {c.label}
                </button>
              ) : (
                <span key={c.label} className="gv-chip static">
                  <i className={c.shape} style={c.shape === 'ring' ? undefined : { background: cssColor(c.color) }} />
                  {kindLabel(c.label)}
                </span>
              ),
            )}
          </div>
        )}

        <div className="gv-status" id="gv-status">
          {/* The line is there before the graph is built (invisible): the hint below it moved 16 px up (BV-06). */}
          {built ? (
            <b className="gv-count">
              {countNotes(notes)} · {countEdges(connections)}
            </b>
          ) : (
            <b className="gv-count" aria-hidden="true" style={{ visibility: 'hidden' }}>
              {'\u00a0'}
            </b>
          )}
          {local && centerTitle && <span className="gv-scope">{t('Tiefe {n} um „{title}“', { n: s.depth, title: centerTitle })}</span>}
          {src?.truncated && <span className="gv-scope">{t('Nicht alle Anhänge und Links ohne Notiz werden gezeigt.')}</span>}
          <span className="gv-keyhint hide-mobile">{t('Mausrad zoomt · Ziehen verschiebt · ? Tasten')}</span>
        </div>

        <div ref={cardRef} className={`gv-card${hover ? ' show' : ''}`} aria-hidden="true">
          {hover && (
            <>
              <b>{hover.title}</b>
              {hover.kind === 'note' && (
                <>
                  <div className="p">{hover.path}</div>
                  {hover.locked ? (
                    <div className="m">{t('Kennwortgeschützt')}</div>
                  ) : (
                    <div className="m">
                      {countLinks(hc?.out ?? 0)} · {tn(hc?.in ?? 0, '{n} Rückverweis', '{n} Rückverweise')}
                    </div>
                  )}
                  {hover.tags.length > 0 && (
                    <div className="t">
                      {hover.tags.slice(0, 8).map((tag) => (
                        <span key={tag}>#{tag}</span>
                      ))}
                    </div>
                  )}
                  <div className="k hide-mobile">{t('Klick öffnet · Strg/Cmd-Klick neuer Tab · Rechtsklick mehr')}</div>
                </>
              )}
              {hover.kind === 'ghost' && (
                <>
                  <div className="p">{t('Noch nicht erstellt')}</div>
                  <div className="m">{tn(hc?.in ?? 0, '{n} Verweis', '{n} Verweise')}</div>
                  {canWrite && <div className="k">{t('Klick legt die Notiz an')}</div>}
                </>
              )}
              {hover.kind === 'attach' && (
                <>
                  <div className="p">{hover.path}</div>
                  <div className="m">{tn(hc?.in ?? 0, 'Anhang · {n} Einbettung', 'Anhang · {n} Einbettungen')}</div>
                </>
              )}
              {hover.kind === 'tag' && (
                <>
                  <div className="m">{tn(hover.degree, '{n} Notiz mit diesem Tag', '{n} Notizen mit diesem Tag')}</div>
                  <div className="k">{t('Klick filtert nach dem Tag')}</div>
                </>
              )}
            </>
          )}
        </div>

        {keysOpen && (
          <div className="gv-keys" role="dialog" aria-label={t('Tasten im Graphen')}>
            <h3>{t('Tasten im Graphen')}</h3>
            {(
              [
                [t('Pfeiltasten'), t('nächster Knoten in der Richtung')],
                ['Enter', t('öffnen (Strg/Cmd: neuer Tab)')],
                ['L', t('lokaler Graph des Knotens')],
                ['G', t('Global / Lokal')],
                ['+ / −', t('zoomen')],
                [t('F oder 0'), t('einpassen')],
                ['/', t('Suche')],
                ['Esc', t('Auswahl aufheben')],
                ['?', t('diese Hilfe')],
              ] as const
            ).map(([k, v]) => (
              <div key={k}>
                <kbd>{k}</kbd>
                <span>{v}</span>
              </div>
            ))}
            <button type="button" className="btn small" onClick={() => setKeysOpen(false)}>
              {t('Schließen')}
            </button>
          </div>
        )}
        <div className="sr-only" aria-live="polite">
          {announce}
        </div>
      </div>
    </div>
  );
}
