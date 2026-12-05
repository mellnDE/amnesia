import { EmptyScope, formula, type BaseContext, type RowContext } from './evaluate.js';
import { toPropertyId, type ViewConfig } from './engine.js';
import { ListValue, NULL, NullValue, NumberValue, StringValue, Value } from './values.js';

/*
 * Map layout logic of Obsidian's official Maps plugin (obsidian-maps 0.2.2, MIT), measured against
 * the plugin in Obsidian (test/obsidian-oracle.test.ts).
 */

export const DEFAULT_MAP_HEIGHT = 400;
export const DEFAULT_MAP_ZOOM = 4;

function parseCoordinate(v: unknown): number | null {
  if (v instanceof NumberValue) return Number.isNaN(Number(v.toString())) ? null : Number(v.toString());
  if (v instanceof StringValue) {
    const n = parseFloat(v.toString());
    return Number.isNaN(n) ? null : n;
  }
  if (typeof v === 'string') {
    const n = parseFloat(v);
    return Number.isNaN(n) ? null : n;
  }
  return null;
}

/** [lat, lng] from a list or a text "lat, lng" (null when missing or out of range). */
export function coordinateFromValue(value: Value | null): [number, number] | null {
  let lat: number | null = null;
  let lng: number | null = null;
  if (value instanceof ListValue) {
    if (value.length() >= 2) {
      lat = parseCoordinate(value.get(0));
      lng = parseCoordinate(value.get(1));
    }
  } else if (value instanceof StringValue) {
    const parts = value.toString().trim().split(',');
    if (parts.length >= 2) {
      lat = parseCoordinate(parts[0].trim());
      lng = parseCoordinate(parts[1].trim());
    }
  }
  if (lat !== null && lng !== null && !Number.isNaN(lat) && !Number.isNaN(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) return [lat, lng];
  return null;
}

/** Marker icon/colour: the value's text when it is truthy ("null"/"undefined" count as none). */
export function markerString(row: RowContext, prop: string | null, isIcon = false): string | null {
  if (!prop) return null;
  try {
    const v = row.getValue(prop);
    if (!v || !v.isTruthy()) return null;
    const s = v.toString().trim() || null;
    if (isIcon && (s === 'null' || s === 'undefined')) return null;
    return s;
  } catch {
    return null;
  }
}

const numOpt = (view: ViewConfig, key: string, def: number, min: number, max: number) => {
  const v = view[key];
  return v === null || v === undefined || typeof v !== 'number' ? def : Math.min(max, Math.max(min, v));
};
const arrOpt = (view: ViewConfig, key: string): string[] => {
  const v = view[key];
  if (!v) return [];
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0);
  return typeof v === 'string' && v.trim() ? [v.trim()] : [];
};
const propOpt = (view: ViewConfig, key: string) => (typeof view[key] === 'string' && view[key] ? toPropertyId(view[key] as string) : null);

export interface MapConfig {
  coordinatesProp: string | null;
  markerIconProp: string | null;
  markerColorProp: string | null;
  mapHeight: number;
  defaultZoom: number;
  /** A zoom is configured (otherwise the map fits the markers). */
  zoomConfigured: boolean;
  center: [number, number] | null;
  minZoom: number;
  maxZoom: number;
  mapTiles: string[];
  mapTilesDark: string[];
}

/** The plugin's loadConfig(): options with defaults and limits; center evaluated as formula (with `this`). */
export function mapConfig(view: ViewConfig, ctx: BaseContext, embedded: boolean): MapConfig {
  const minZoom = numOpt(view, 'minZoom', 0, 0, 24);
  const maxZoom = numOpt(view, 'maxZoom', 18, 0, 24);
  return {
    coordinatesProp: propOpt(view, 'coordinates'),
    markerIconProp: propOpt(view, 'markerIcon'),
    markerColorProp: propOpt(view, 'markerColor'),
    mapHeight: embedded ? numOpt(view, 'mapHeight', DEFAULT_MAP_HEIGHT, 100, 2000) : DEFAULT_MAP_HEIGHT,
    defaultZoom: numOpt(view, 'defaultZoom', DEFAULT_MAP_ZOOM, minZoom, maxZoom),
    zoomConfigured: typeof view.defaultZoom === 'number',
    center: mapCenter(view, ctx),
    minZoom,
    maxZoom,
    mapTiles: arrOpt(view, 'mapTiles'),
    mapTilesDark: arrOpt(view, 'mapTilesDark'),
  };
}

/** center: formula first (may use `this`), otherwise the raw text "lat, lng". */
export function mapCenter(view: ViewConfig, ctx: BaseContext): [number, number] | null {
  const raw = view.center;
  let v: Value = NULL;
  if (raw && typeof raw === 'string') {
    const f = formula(raw);
    if (!f.parseError) {
      try {
        const local = ctx.local;
        v = f.evaluate(local ?? new EmptyScope(ctx));
      } catch {
        v = NULL;
      }
    }
  }
  if (!v || v instanceof NullValue) {
    if (typeof raw !== 'string') return null;
    v = new StringValue(raw);
  }
  return coordinateFromValue(v);
}

/** Markers of a map view: rows with coordinates, icon and colour. */
export function mapMarkers(rows: RowContext[], cfg: MapConfig): { row: RowContext; at: [number, number]; icon: string | null; color: string | null }[] {
  const out: { row: RowContext; at: [number, number]; icon: string | null; color: string | null }[] = [];
  if (!cfg.coordinatesProp) return out;
  for (const row of rows) {
    let at: [number, number] | null = null;
    try {
      at = coordinateFromValue(row.getValue(cfg.coordinatesProp));
    } catch {
      at = null;
    }
    if (at) out.push({ row, at, icon: markerString(row, cfg.markerIconProp, true), color: markerString(row, cfg.markerColorProp) });
  }
  return out;
}
