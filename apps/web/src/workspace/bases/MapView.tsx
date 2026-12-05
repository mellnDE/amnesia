import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { ListValue, Value, mapConfig, mapMarkers, shortName, type RowContext } from '@vault/bases';
import { t, tn } from '@vault/shared';
import { useApp } from '../../lib/store';
import { loadMapLibreLeaflet } from '../../lib/maplibre';
import { openMenu } from '../../components/ui';
import { useWorkspaceStore } from '../store';
import { cell, type LayoutProps } from './shared';
import { ValueView, fileLinkMenuItems, iconFor } from './ValueView';

/* Map layout – behaves like Obsidian's official "Maps" plugin (obsidian-maps, MIT), drawn with Leaflet. */


const isDark = () => document.documentElement.getAttribute('data-theme') === 'dark' || (!document.documentElement.getAttribute('data-theme') && window.matchMedia?.('(prefers-color-scheme: dark)').matches);
const round5 = (n: number) => Number(n.toFixed(5));

interface Marker {
  row: RowContext;
  at: [number, number];
  icon: string | null;
  color: string | null;
}

function hasNonEmpty(v: Value): boolean {
  if (!v || !v.isTruthy()) return false;
  if (v instanceof ListValue) return v.items().some(hasNonEmpty);
  return true;
}

export default function MapView({ result, label, writable, canWrite, embedded, setView, newItem }: LayoutProps) {
  const host = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerRef = useRef<L.LayerGroup | null>(null);
  const fitted = useRef<string | null>(null);
  const store = useWorkspaceStore();
  const fallbackTiles = useApp((s) => s.info?.mapTileUrl);
  const { view } = result;
  const cfg = useMemo(() => mapConfig(view, result.context, embedded), [view, result.context, embedded]);
  const coordProp = cfg.coordinatesProp;
  const iconProp = cfg.markerIconProp;
  const colorProp = cfg.markerColorProp;
  const { minZoom, maxZoom, zoomConfigured, defaultZoom } = cfg;
  const height = embedded ? cfg.mapHeight : null;
  const [dark, setDark] = useState(isDark);
  const lightTiles = cfg.mapTiles;
  const darkTiles = cfg.mapTilesDark;
  const disabled = !lightTiles.length && fallbackTiles === '';
  const chosen = dark && darkTiles.length ? darkTiles : lightTiles;
  const fallback = fallbackTiles || 'https://tiles.openfreemap.org/styles/bright';
  // Like the Maps plugin: the OpenFreeMap default has its own dark style.
  const tileList = chosen.length ? chosen : [dark ? fallback.replace(/(tiles\.openfreemap\.org\/styles\/)bright$/, '$1dark') : fallback];
  const isTemplate = (u: string) => u.includes('{z}') || u.includes('{x}') || u.includes('{y}');
  // One URL without {z}/{x}/{y} is a MapLibre style (JSON); otherwise raster layers on top of each other.
  const styleUrl = tileList.length === 1 && !isTemplate(tileList[0]) ? tileList[0] : null;
  const tilesKey = JSON.stringify(tileList);
  const [tilesFailed, setTilesFailed] = useState(false);
  const [hover, setHover] = useState<{ marker: Marker; el: HTMLElement } | null>(null);
  const [iconEls, setIconEls] = useState<{ el: HTMLElement; icon: string | null }[]>([]);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const center = cfg.center;
  const markers: Marker[] = useMemo(() => mapMarkers(result.rows, cfg), [result.rows, cfg]);

  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    const obs = new MutationObserver(() => setDark(isDark()));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    const onMq = () => setDark(isDark());
    mq?.addEventListener?.('change', onMq);
    return () => {
      obs.disconnect();
      mq?.removeEventListener?.('change', onMq);
    };
  }, []);

  // Map instance.
  useEffect(() => {
    const map = L.map(host.current!, { zoomControl: true, attributionControl: true, minZoom, maxZoom, center: center ?? [0, 0], zoom: defaultZoom });
    // Attributions come from (possibly foreign) map styles and are rendered as HTML: keep only text and web links.
    const ctl = map.attributionControl;
    if (ctl) {
      const add = ctl.addAttribution.bind(ctl);
      const remove = ctl.removeAttribution.bind(ctl);
      ctl.addAttribution = (text: string) => add(safeAttribution(text));
      ctl.removeAttribution = (text: string) => remove(safeAttribution(text));
    }
    layerRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;
    const ro = new ResizeObserver(() => map.invalidateSize());
    ro.observe(host.current!);
    return () => {
      ro.disconnect();
      map.remove();
      mapRef.current = null;
      fitted.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Zoom limits.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    map.setMinZoom(minZoom);
    map.setMaxZoom(maxZoom);
  }, [minZoom, maxZoom]);

  // Background (view option mapTiles / mapTilesDark, else the server default).
  useEffect(() => {
    const map = mapRef.current;
    if (!map || disabled) return;
    setTilesFailed(false);
    const layers: L.Layer[] = [];
    let cancelled = false;
    if (styleUrl) {
      if (/^https?:\/\//i.test(styleUrl))
        void loadMapLibreLeaflet()
          .then((mod) => {
            if (cancelled || !mapRef.current) return;
            const layer = mod.maplibreGL({ style: styleUrl });
            layer.addTo(mapRef.current);
            layers.push(layer);
          })
          .catch(() => setTilesFailed(true));
      else setTilesFailed(true);
    } else
      for (const url of tileList.filter(isTemplate)) {
        // The app sends "Referrer-Policy: same-origin"; tile servers like OSM require a Referer (tile usage policy).
        const layer = L.tileLayer(url, {
          maxZoom: 24,
          referrerPolicy: 'strict-origin-when-cross-origin',
          attribution: /openstreetmap/i.test(url) ? '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a>' : '',
        });
        layer.on('tileerror', () => setTilesFailed(true));
        layer.on('tileload', () => setTilesFailed(false));
        layer.addTo(map);
        layers.push(layer);
      }
    return () => {
      cancelled = true;
      for (const l of layers) l.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tilesKey, styleUrl, disabled]);

  // Markers.
  useEffect(() => {
    const map = mapRef.current;
    const layer = layerRef.current;
    if (!map || !layer) return;
    layer.clearLayers();
    const els: { el: HTMLElement; icon: string | null }[] = [];
    for (const m of markers) {
      const el = document.createElement('span');
      el.className = 'base-map-pin';
      // A colour from a property is applied as a style value (never as markup).
      if (m.color) el.style.background = m.color;
      const icon = L.divIcon({ className: 'base-map-marker', html: el, iconSize: [24, 24], iconAnchor: [12, 12] });
      const marker = L.marker(m.at, { icon, title: shortName(m.row.file.path), keyboard: true });
      marker.on('click', (e) => store.getState().openFile(m.row.file.path, { newTab: (e.originalEvent as MouseEvent)?.metaKey || (e.originalEvent as MouseEvent)?.ctrlKey }));
      marker.on('mouseover', () => {
        if (hideTimer.current) clearTimeout(hideTimer.current);
        const popupEl = document.createElement('div');
        L.popup({ closeButton: false, autoPan: false, offset: [0, -8], className: 'base-map-popup-wrap' }).setLatLng(m.at).setContent(popupEl).openOn(map);
        popupEl.addEventListener('mouseenter', () => hideTimer.current && clearTimeout(hideTimer.current));
        popupEl.addEventListener('mouseleave', () => scheduleHide());
        setHover({ marker: m, el: popupEl });
      });
      marker.on('mouseout', () => scheduleHide());
      // Like the maps plugin: right click on a marker = file menu, "Copy coordinates", "Delete file".
      marker.on('contextmenu', (e) => {
        const ev = e.originalEvent as MouseEvent;
        ev.preventDefault();
        ev.stopPropagation();
        const ws = store.getState();
        openMenu(ev, [
          ...fileLinkMenuItems(store, m.row.file.path),
          'separator',
          { label: t('Copy coordinates'), onClick: () => void navigator.clipboard?.writeText(`${m.at[0]}, ${m.at[1]}`) },
          ws.perms.write && 'separator',
          ws.perms.write && { label: t('Delete file'), danger: true, onClick: () => void ws.remove(m.row.file.path) },
        ]);
      });
      marker.addTo(layer);
      els.push({ el, icon: m.icon });
    }
    setIconEls(els);
    // Initial position: configured center/zoom, otherwise all markers.
    const key = JSON.stringify([center, zoomConfigured ? defaultZoom : null]);
    if (fitted.current !== key) {
      const bounds = markers.length ? L.latLngBounds(markers.map((m) => m.at)) : null;
      if (center) map.setView(center, zoomConfigured ? defaultZoom : map.getZoom());
      else if (bounds) {
        if (zoomConfigured) map.setView(bounds.getCenter(), defaultZoom);
        else map.fitBounds(bounds, { padding: [20, 20], maxZoom });
      } else map.setView([0, 0], defaultZoom);
      if (markers.length || center) fitted.current = key;
    }
    function scheduleHide() {
      if (hideTimer.current) clearTimeout(hideTimer.current);
      hideTimer.current = setTimeout(() => {
        mapRef.current?.closePopup();
        setHover(null);
      }, 150);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [markers, center, defaultZoom, zoomConfigured]);

  const contextMenu = (e: React.MouseEvent) => {
    const map = mapRef.current;
    if (!map) return;
    const rect = host.current!.getBoundingClientRect();
    const ll = map.containerPointToLatLng([e.clientX - rect.left, e.clientY - rect.top]);
    const lat = round5(ll.lat);
    const lng = round5(ll.lng);
    const zoom = Math.round(map.getZoom() * 10) / 10;
    openMenu(e, [
      canWrite && {
        label: t('New note'),
        onClick: () => newItem({ props: coordProp && coordProp.startsWith('note.') ? { [coordProp.slice(5)]: [String(lat), String(lng)] } : {} }),
      },
      { label: t('Copy coordinates'), onClick: () => void navigator.clipboard?.writeText(`${lat}, ${lng}`) },
      writable && { label: t('Set default center point'), onClick: () => setView('center', `[${lat}, ${lng}]`) },
      writable && { label: t('Set default zoom ({zoom})', { zoom }), onClick: () => setView('defaultZoom', zoom) },
    ]);
  };

  const hidden = [coordProp, iconProp, colorProp];
  const popup = hover && (() => {
    const shown = result.properties
      .slice(0, 20)
      .filter((p) => !hidden.includes(p))
      .map((p) => ({ p, ...cell(hover.marker.row, p) }))
      .filter((x) => !x.error && hasNonEmpty(x.value));
    if (!shown.length) return null;
    const [first, ...rest] = shown;
    return createPortal(
      <div className="bases-map-popup">
        <div className="bases-map-popup-title">
          <a
            href="#"
            className="internal-link"
            onClick={(e) => {
              e.preventDefault();
              store.getState().openFile(hover.marker.row.file.path, { newTab: e.metaKey || e.ctrlKey });
            }}
          >
            {first.p === 'file.name' ? shortName(hover.marker.row.file.path) : <ValueView value={first.value} />}
          </a>
        </div>
        {rest.length > 0 && (
          <div className="bases-map-popup-properties">
            {rest.map((x) => (
              <div key={x.p} className="bases-map-popup-property">
                <div className="bases-map-popup-property-label faint">{label(x.p)}</div>
                <div className="bases-map-popup-property-value">
                  <ValueView value={x.value} />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>,
      hover.el,
    );
  })();

  const missing = coordProp ? result.rows.length - markers.length : 0;
  return (
    <div className="base-map-wrap">
      <div ref={host} className="base-map" role="application" aria-label={t('Karte')} style={height ? { height, maxHeight: 'none' } : undefined} onContextMenu={contextMenu} />
      {iconEls.map(({ el, icon }, i) => {
        const Icon = icon ? iconFor(icon) : null;
        return createPortal(Icon ? <Icon size={14} strokeWidth={2.2} /> : <span className="base-map-dot" />, el, `icon-${i}`);
      })}
      {popup}
      {!coordProp && <div className="hint base-map-hint">{t('Wähle unter „Sicht konfigurieren“ die Eigenschaft mit den Koordinaten (Format: „lat, lng“ oder Liste [lat, lng]).')}</div>}
      {disabled && <div className="hint base-map-hint">{t('Karten sind auf diesem Server deaktiviert (MAP_TILE_URL ist leer).')}</div>}
      {tilesFailed && <div className="hint base-map-hint ext-error">{t('Kartenkacheln konnten nicht geladen werden – Internetverbindung bzw. MAP_TILE_URL des Servers prüfen.')}</div>}
      {missing > 0 && (
        <div className="hint base-map-hint">
          {tn(result.rows.length, '{missing} von {total} Notiz ohne Koordinaten in „{prop}“ (Format: „lat, lng“ oder Liste [lat, lng]).', '{missing} von {total} Notizen ohne Koordinaten in „{prop}“ (Format: „lat, lng“ oder Liste [lat, lng]).', { missing, total: result.rows.length, prop: label(coordProp!) })}
        </div>
      )}
    </div>
  );
}

/** Attribution HTML reduced to text and https links (a .base file can name any map style). */
export function safeAttribution(html: string): string {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const out = document.createElement('span');
  const walk = (node: Node, into: Node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) into.appendChild(document.createTextNode(child.textContent ?? ''));
      else if (child instanceof HTMLAnchorElement && /^https:\/\//i.test(child.getAttribute('href') ?? '')) {
        const a = document.createElement('a');
        a.href = child.getAttribute('href')!;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        walk(child, a);
        into.appendChild(a);
      } else if (child.nodeType === Node.ELEMENT_NODE) walk(child, into);
    }
  };
  walk(tpl.content, out);
  return out.innerHTML;
}
