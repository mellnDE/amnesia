// Road routes for maps of interactive views (2.20): asks an OSRM-compatible server set up by the admin.
import { UI_ROUTE_LIMITS, type AiRouteResult, type AiRoutingProfile } from '@vault/shared';

/** A failure of the routing server; `code` goes to the client (which then draws a straight line). */
export class RoutingError extends Error {
  constructor(
    readonly code: 'routing_timeout' | 'routing_unreachable' | 'routing_failed' | 'routing_no_route' | 'routing_bad_response' | 'routing_bad_url',
    message: string,
  ) {
    super(message);
  }
}

export const ROUTING_TIMEOUT_MS = 8_000;
/** Largest answer read from the routing server (a full geometry over hundreds of km stays far below). */
export const ROUTING_MAX_BYTES = 4 * 1024 * 1024;

const round5 = (n: number) => Math.round(n * 1e5) / 1e5;

/**
 * The request URL: only the admin's base URL (never anything from the request), only http(s), without query or
 * credentials; the coordinates are numbers formatted by us.
 */
export function osrmRouteUrl(base: string, profile: AiRoutingProfile, points: [number, number][]): string {
  let u: URL;
  try {
    u = new URL(base.trim());
  } catch {
    throw new RoutingError('routing_bad_url', 'Die Adresse des Routen-Servers ist ungültig');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new RoutingError('routing_bad_url', 'Der Routen-Server braucht eine http(s)-Adresse');
  if (u.username || u.password) throw new RoutingError('routing_bad_url', 'Die Adresse des Routen-Servers darf keine Zugangsdaten enthalten');
  const coords = points.map(([lat, lng]) => `${round5(lng)},${round5(lat)}`).join(';');
  const path = u.pathname.replace(/\/+$/, '');
  return `${u.origin}${path}/route/v1/${profile}/${coords}?overview=full&geometries=geojson`;
}

/** Douglas-Peucker on [lat, lng] (planar; fine for drawing), then even thinning down to `max` points. */
export function simplifyLine(points: [number, number][], max: number = UI_ROUTE_LIMITS.geometry, epsilon = 0.00003): [number, number][] {
  let line = points;
  if (line.length > 2) {
    const keep = new Uint8Array(line.length);
    keep[0] = keep[line.length - 1] = 1;
    const stack: [number, number][] = [[0, line.length - 1]];
    while (stack.length) {
      const [a, b] = stack.pop()!;
      const [ay, ax] = line[a];
      const [by, bx] = line[b];
      const dx = bx - ax;
      const dy = by - ay;
      const len = Math.hypot(dx, dy);
      let far = -1;
      let dist = epsilon;
      for (let i = a + 1; i < b; i++) {
        const [py, px] = line[i];
        const d = len === 0 ? Math.hypot(px - ax, py - ay) : Math.abs(dy * px - dx * py + bx * ay - by * ax) / len;
        if (d > dist) {
          dist = d;
          far = i;
        }
      }
      if (far >= 0) {
        keep[far] = 1;
        stack.push([a, far], [far, b]);
      }
    }
    line = line.filter((_, i) => keep[i]);
  }
  if (line.length > max) {
    const step = (line.length - 1) / (max - 1);
    line = Array.from({ length: max }, (_, i) => line[Math.round(i * step)]);
  }
  return line;
}

/** Checks the OSRM answer: code "Ok", a GeoJSON line of numbers in range, finite distance and duration. */
export function parseOsrm(body: unknown): AiRouteResult {
  const o = body as { code?: unknown; message?: unknown; routes?: unknown };
  if (!o || typeof o !== 'object') throw new RoutingError('routing_bad_response', 'Unerwartete Antwort des Routen-Servers');
  if (o.code !== 'Ok') {
    if (o.code === 'NoRoute' || o.code === 'NoSegment') throw new RoutingError('routing_no_route', 'Keine Route zwischen diesen Orten gefunden');
    throw new RoutingError('routing_failed', `Routen-Server: ${String(o.message ?? o.code ?? 'Fehler').slice(0, 200)}`);
  }
  const route = Array.isArray(o.routes) ? (o.routes[0] as { geometry?: { type?: unknown; coordinates?: unknown }; distance?: unknown; duration?: unknown }) : undefined;
  const coords = route?.geometry?.coordinates;
  if (!route || !Array.isArray(coords) || coords.length < 2 || coords.length > 500_000) throw new RoutingError('routing_bad_response', 'Unerwartete Antwort des Routen-Servers');
  const line: [number, number][] = [];
  for (const c of coords) {
    if (!Array.isArray(c) || c.length < 2) throw new RoutingError('routing_bad_response', 'Unerwartete Antwort des Routen-Servers');
    const [lng, lat] = c as unknown[];
    if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180)
      throw new RoutingError('routing_bad_response', 'Unerwartete Antwort des Routen-Servers');
    line.push([round5(lat), round5(lng)]);
  }
  const { distance, duration } = route;
  if (typeof distance !== 'number' || typeof duration !== 'number' || !Number.isFinite(distance) || !Number.isFinite(duration) || distance < 0 || duration < 0)
    throw new RoutingError('routing_bad_response', 'Unerwartete Antwort des Routen-Servers');
  // Neighbours equal after rounding add nothing.
  const dedup = line.filter((p, i) => i === 0 || p[0] !== line[i - 1][0] || p[1] !== line[i - 1][1]);
  return { geometry: simplifyLine(dedup.length > 1 ? dedup : line), distance: Math.round(distance), duration: Math.round(duration) };
}

/** Reads at most `max` bytes of a response body (more: an error, the rest is not read). */
async function readCapped(res: Response, max: number): Promise<string> {
  const len = Number(res.headers.get('content-length'));
  if (Number.isFinite(len) && len > max) throw new RoutingError('routing_bad_response', 'Die Antwort des Routen-Servers ist zu groß');
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw new RoutingError('routing_bad_response', 'Die Antwort des Routen-Servers ist zu groß');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export interface RoutingOptions {
  timeoutMs?: number;
  maxBytes?: number;
  fetch?: typeof fetch;
}

/** Asks the routing server for the route through `points` (no redirects, time and size limited). */
export async function fetchRoute(base: string, profile: AiRoutingProfile, points: [number, number][], opts: RoutingOptions = {}): Promise<AiRouteResult> {
  const url = osrmRouteUrl(base, profile, points);
  const timeout = opts.timeoutMs ?? ROUTING_TIMEOUT_MS;
  const signal = AbortSignal.timeout(timeout);
  let res: Response;
  let text: string;
  try {
    res = await (opts.fetch ?? fetch)(url, { headers: { Accept: 'application/json', 'User-Agent': 'VaultServer-Routing' }, redirect: 'error', signal });
    // OSRM answers "NoRoute" etc. with 400 and a JSON body: read it, too.
    text = await readCapped(res, opts.maxBytes ?? ROUTING_MAX_BYTES);
  } catch (e) {
    if (e instanceof RoutingError) throw e;
    if (signal.aborted) throw new RoutingError('routing_timeout', 'Der Routen-Server antwortet nicht rechtzeitig');
    throw new RoutingError('routing_unreachable', 'Der Routen-Server ist nicht erreichbar');
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new RoutingError(res.ok ? 'routing_bad_response' : 'routing_failed', res.ok ? 'Unerwartete Antwort des Routen-Servers' : `Routen-Server: HTTP ${res.status}`);
  }
  return parseOsrm(body);
}

/** Small LRU cache of routes (same stops, same mode: no second request), entries expire after `ttlMs`. */
export class RouteCache {
  private map = new Map<string, { at: number; value: AiRouteResult }>();
  constructor(
    private max = 300,
    private ttlMs = 6 * 60 * 60_000,
  ) {}
  static key(base: string, profile: string, points: [number, number][]) {
    return `${base}|${profile}|${points.map(([a, b]) => `${round5(a)},${round5(b)}`).join(';')}`;
  }
  get(key: string): AiRouteResult | undefined {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    this.map.delete(key);
    if (Date.now() - hit.at > this.ttlMs) return undefined;
    this.map.set(key, hit);
    return hit.value;
  }
  set(key: string, value: AiRouteResult) {
    this.map.delete(key);
    this.map.set(key, { at: Date.now(), value });
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value!);
  }
  get size() {
    return this.map.size;
  }
}

/** Requests per user and minute (cache hits are free). */
export class RouteLimiter {
  private hits = new Map<string, number[]>();
  constructor(private perMinute = 30) {}
  /** True when the user may ask now (and counts the request). */
  take(userId: string, now = Date.now()): boolean {
    const list = (this.hits.get(userId) ?? []).filter((t) => now - t < 60_000);
    if (list.length >= this.perMinute) {
      this.hits.set(userId, list);
      return false;
    }
    list.push(now);
    this.hits.set(userId, list);
    if (this.hits.size > 1000) for (const [k, v] of this.hits) if (!v.some((t) => now - t < 60_000)) this.hits.delete(k);
    return true;
  }
}
