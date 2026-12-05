import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { locale, t, UI_ROUTE_LIMITS, type AiRouteResult } from '@vault/shared';
import { useApp } from '../../../lib/store';
import { api } from '../../../lib/connection';
import { loadMapLibreLeaflet } from '../../../lib/maplibre';
import { loadAi, useAi } from '../store';

/** Up to this many stops of a route keep their names on the map; more show them on hover. */
const LABELS_SHOWN = 12;

type Profile = 'driving' | 'cycling' | 'foot';

/** The AI config is loaded once per page for road routes (when no AI screen did it). */
let configAsked = false;

/** Road routes asked for in this page (the server caches, too): the same stops are not asked for again. Null = failed. */
const routes = new Map<string, Promise<AiRouteResult | null>>();

function roadRoute(points: [number, number][], profile: Profile | undefined): Promise<AiRouteResult | null> {
  const key = JSON.stringify([points, profile ?? null]);
  let hit = routes.get(key);
  if (!hit) {
    hit = api.aiRoute(points, profile).then(
      (r) => (Array.isArray(r?.geometry) && r.geometry.length > 1 ? r : null),
      () => null,
    );
    routes.set(key, hit);
    // A failure may pass (server busy): asked again after a while.
    void hit.then((r) => r === null && setTimeout(() => routes.get(key) === hit && routes.delete(key), 60_000));
    if (routes.size > 100) routes.delete(routes.keys().next().value!);
  }
  return hit;
}

/** "12,4 km · 18 min" (under 1 km in metres, from 1 h in hours and minutes). */
export function routeSummary(distance: number, duration: number): string {
  const nf = (n: number, d: number) => n.toLocaleString(locale(), { maximumFractionDigits: d });
  const dist = distance < 1000 ? `${nf(Math.round(distance), 0)} m` : `${nf(distance / 1000, distance < 100_000 ? 1 : 0)} km`;
  const min = Math.max(1, Math.round(duration / 60));
  const time = min < 60 ? `${min} min` : min % 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min / 60} h`;
  return `${dist} · ${time}`;
}

/** A label as text: Leaflet would put a string into the page as HTML (the label comes from the model). */
function textEl(text: string, className?: string): HTMLElement {
  const el = document.createElement('span');
  if (className) el.className = className;
  el.textContent = text;
  return el;
}

/**
 * Map of an interactive view (2.20): markers on the server's map tiles (the same as Bases maps), loaded on demand.
 * With `route` the markers are stops in their order: numbered and joined by a line – along the roads when the admin set
 * up a routing server (`POST /ai/route`; distance and time under the map), else or on any error a straight line
 * ("Luftlinie"). `route: "line"` always draws the straight line.
 */
export default function UiMap({
  markers: given,
  zoom,
  height,
  route: routeMode = false,
  profile,
}: {
  markers: { lat: number; lng: number; label: string }[];
  zoom?: number;
  height: number;
  route?: boolean | 'road' | 'line';
  profile?: Profile;
}) {
  const host = useRef<HTMLDivElement>(null);
  const lineRef = useRef<{ map: L.Map; line: L.Polyline } | null>(null);
  const tiles = useApp((s) => s.info?.mapTileUrl);
  const routing = useAi((s) => s.config?.tools?.routing === true);
  const hasConfig = useAi((s) => !!s.config);
  const wantsRoad = routeMode === true || routeMode === 'road';
  // Views in notes: the AI config may not be loaded yet (opened straight from a link) – load it once for road routes.
  useEffect(() => {
    if (wantsRoad && !hasConfig && !configAsked) {
      configAsked = true;
      void loadAi();
    }
  }, [wantsRoad, hasConfig]);
  const markers = given.filter((m) => Number.isFinite(m.lat) && Number.isFinite(m.lng) && Math.abs(m.lat) <= 90 && Math.abs(m.lng) <= 180);
  const key = JSON.stringify(markers);
  const route = !!routeMode;
  const road = (routeMode === true || routeMode === 'road') && routing && markers.length >= 2 && markers.length <= UI_ROUTE_LIMITS.points;
  const roadKey = road ? JSON.stringify([markers.map((m) => [m.lat, m.lng]), profile ?? null]) : '';
  // undefined: loading; null: failed (straight line).
  const [found, setFound] = useState<{ key: string; result: AiRouteResult | null } | null>(null);
  const result = found && found.key === roadKey ? found.result : undefined;
  useEffect(() => {
    if (!roadKey || tiles === '') return;
    let gone = false;
    void roadRoute(
      markers.map((m) => [m.lat, m.lng]),
      profile,
    ).then((r) => !gone && setFound({ key: roadKey, result: r }));
    return () => {
      gone = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roadKey, tiles]);
  // The road line replaces the straight one (the map is not built again).
  useEffect(() => {
    const at = lineRef.current;
    if (!at || !road) return;
    if (result === undefined) return;
    at.line.getElement()?.classList.remove('is-pending');
    if (!result) return;
    const geo = result.geometry.map(([lat, lng]) => L.latLng(lat, lng));
    at.line.setLatLngs(geo);
    at.map.fitBounds(L.latLngBounds(geo).extend(at.line.getBounds()), { padding: [32, 32], maxZoom: zoom ?? 14 });
  }, [result, road, zoom]);
  useEffect(() => {
    if (!host.current || tiles === '') return;
    const map = L.map(host.current, { zoomControl: true, attributionControl: true, scrollWheelZoom: false });
    const url = tiles || 'https://tiles.openfreemap.org/styles/bright';
    let cancelled = false;
    if (url.includes('{z}'))
      L.tileLayer(url, { maxZoom: 19, referrerPolicy: 'strict-origin-when-cross-origin', attribution: /openstreetmap/i.test(url) ? '© OpenStreetMap' : '' }).addTo(map);
    else
      void loadMapLibreLeaflet().then((mod) => {
        if (!cancelled) mod.maplibreGL({ style: url }).addTo(map);
      });
    const pts = markers.map((m) => L.latLng(m.lat, m.lng));
    lineRef.current = null;
    if (route && pts.length > 1) {
      // While the road route loads, the straight line is shown dashed.
      const line = L.polyline(pts, { className: road ? 'iu-map-route is-pending' : 'iu-map-route', weight: 3, opacity: 0.85, interactive: false }).addTo(map);
      lineRef.current = { map, line };
    }
    const named = route && markers.length <= LABELS_SHOWN;
    const placed = markers.map((m, i) => {
      const marker = route
        ? L.marker(pts[i], { icon: L.divIcon({ className: 'iu-map-num', html: textEl(String(i + 1)), iconSize: [24, 24], iconAnchor: [12, 12] }), title: m.label || String(i + 1), keyboard: false })
        : L.circleMarker(pts[i], { radius: 7, weight: 2, className: 'iu-map-marker' });
      marker.addTo(map);
      return { marker, label: m.label, permanent: null as boolean | null };
    });
    if (pts.length > 1) map.fitBounds(L.latLngBounds(pts), { padding: named ? [32, 32] : [24, 24], maxZoom: zoom ?? 14 });
    else map.setView(pts[0] ?? L.latLng(51, 10), zoom ?? (pts.length ? 12 : 4));
    // Names stay on the map where they do not run into an earlier one (close stops: on hover), again after zooming.
    const placeLabels = () => {
      const shown: L.Point[] = [];
      placed.forEach((p, i) => {
        if (!p.label) return;
        const at = map.latLngToContainerPoint(pts[i]);
        const permanent = named && !shown.some((q) => Math.abs(q.y - at.y) < 22 && Math.abs(q.x - at.x) < 150);
        if (permanent) shown.push(at);
        if (p.permanent === permanent) return;
        p.permanent = permanent;
        p.marker.unbindTooltip();
        p.marker.bindTooltip(textEl(p.label), { permanent, direction: permanent ? 'right' : 'top', offset: permanent ? [12, 0] : [0, -8], className: 'iu-map-label' });
      });
    };
    placeLabels();
    map.on('zoomend', placeLabels);
    const ro = new ResizeObserver(() => map.invalidateSize());
    ro.observe(host.current);
    return () => {
      cancelled = true;
      lineRef.current = null;
      ro.disconnect();
      map.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, zoom, tiles, route, road]);
  // A map built again (other markers, zoom) gets the road line it already has.
  useEffect(() => {
    const at = lineRef.current;
    if (!at || result === undefined) return;
    at.line.getElement()?.classList.remove('is-pending');
    if (result) at.line.setLatLngs(result.geometry.map(([lat, lng]) => L.latLng(lat, lng)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, zoom, tiles, route, road]);
  if (tiles === '') return null;
  return (
    <>
      <div ref={host} className="iu-map" style={{ height }} />
      {road && result && <div className="iu-map-info">{routeSummary(result.distance, result.duration)}</div>}
      {road && result === null && (
        <div className="iu-map-info is-muted" title={t('Die Straßenroute konnte nicht geladen werden.')}>
          {t('Luftlinie')}
        </div>
      )}
    </>
  );
}
