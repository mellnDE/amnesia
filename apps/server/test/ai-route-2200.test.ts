import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { aiServerSettingsSchema, AI_SERVER_DEFAULTS, parseUiSpec } from '@vault/shared';
import { fetchRoute, osrmRouteUrl, parseOsrm, RouteCache, RouteLimiter, RoutingError, simplifyLine } from '../src/services/ai/routing.js';
import { Client, createUser, setupAdmin, startServer, type TestServer } from './helpers.js';

/** 2.20 road routes for maps of views: `POST /ai/route` over an OSRM-compatible server set up by the admin (S-78). */

let srv: TestServer;
let admin: Client;
let bob: Client;
let eve: Client;
let osrm: http.Server;
let osrmUrl = '';
/** Requests the fake routing server got (path and query). */
let seen: string[] = [];
/** How the fake routing server answers next: ok, error 500, no route, hang, huge, garbage, redirect. */
let mode: 'ok' | 'fail' | 'noroute' | 'hang' | 'huge' | 'garbage' | 'redirect' | 'badcoord' = 'ok';

function okBody(coordsPath: string) {
  const stops = coordsPath.split(';').map((p) => p.split(',').map(Number));
  const coordinates: number[][] = [];
  for (let i = 0; i < stops.length - 1; i++)
    for (let k = 0; k < 10; k++) coordinates.push([stops[i][0] + (stops[i + 1][0] - stops[i][0]) * (k / 10) + 0.01 * Math.sin(k), stops[i][1] + (stops[i + 1][1] - stops[i][1]) * (k / 10)]);
  coordinates.push(stops[stops.length - 1]);
  return { code: 'Ok', routes: [{ geometry: { type: 'LineString', coordinates }, distance: 12_345.6, duration: 1_080.4 }] };
}

beforeAll(async () => {
  osrm = http.createServer((req, res) => {
    seen.push(req.url ?? '');
    const m = /^\/osrm\/route\/v1\/(\w+)\/([^?]+)\?/.exec(req.url ?? '');
    if (mode === 'hang') return; // never answers
    if (mode === 'fail') return res.writeHead(500).end('kaputt');
    if (mode === 'redirect') return res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data' }).end();
    if (mode === 'garbage') return res.writeHead(200, { 'Content-Type': 'application/json' }).end('<html>');
    if (mode === 'noroute') return res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ code: 'NoRoute', message: 'Impossible route' }));
    if (mode === 'huge') return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ code: 'Ok', pad: 'x'.repeat(5 * 1024 * 1024) }));
    if (mode === 'badcoord')
      return res.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          code: 'Ok',
          routes: [
            {
              geometry: {
                coordinates: [
                  [0, 0],
                  [1, 'x'],
                ],
              },
              distance: 1,
              duration: 1,
            },
          ],
        }),
      );
    if (!m) return res.writeHead(404).end();
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(okBody(decodeURIComponent(m[2]))));
  });
  await new Promise<void>((r) => osrm.listen(0, '127.0.0.1', r));
  osrmUrl = `http://127.0.0.1:${(osrm.address() as AddressInfo).port}/osrm`;
  srv = await startServer();
  admin = await setupAdmin(srv);
  bob = await createUser(admin, srv, 'bob', { capabilities: ['ai.use'] });
  eve = await createUser(admin, srv, 'eve', { capabilities: [] });
});
afterAll(async () => {
  await srv?.close();
  osrm?.closeAllConnections();
  await new Promise((r) => osrm?.close(r));
});
beforeEach(() => {
  mode = 'ok';
  seen = [];
});

const BERLIN: [number, number] = [52.52, 13.405];
const POTSDAM: [number, number] = [52.39, 13.065];
const BRB: [number, number] = [52.41, 12.55];

describe('settings', () => {
  it('routing is off by default; only http(s) addresses are stored', async () => {
    expect(AI_SERVER_DEFAULTS.routing).toEqual({ url: '', profile: 'driving' });
    expect((await admin.get('/ai/config')).body.tools.routing).toBe(false);
    for (const url of ['file:///etc/passwd', 'ftp://x', 'javascript:alert(1)', 'gopher://127.0.0.1:6379/_x']) expect((await admin.put('/admin/ai/settings', { routing: { url } })).status).toBe(400);
    expect((await admin.put('/admin/ai/settings', { routing: { profile: 'plane' } })).status).toBe(400);
    expect(aiServerSettingsSchema.shape.routing.safeParse({ url: 'https://router.project-osrm.org', profile: 'foot' }).success).toBe(true);
  });

  it('users see `tools.routing` only with an address and views on; ordinary users may not change it', async () => {
    expect((await bob.put('/admin/ai/settings', { routing: { url: osrmUrl } })).status).toBe(403);
    expect((await admin.put('/admin/ai/settings', { routing: { url: osrmUrl, profile: 'driving' } })).status).toBe(200);
    expect((await bob.get('/ai/config')).body.tools.routing).toBe(true);
    expect((await admin.put('/admin/ai/settings', { tools: { uiEnabled: false } })).status).toBe(200);
    expect((await bob.get('/ai/config')).body.tools.routing).toBe(false);
    expect((await bob.post('/ai/route', { points: [BERLIN, POTSDAM] })).status).toBe(409);
    expect((await admin.put('/admin/ai/settings', { tools: { uiEnabled: true } })).status).toBe(200);
  });
});

describe('POST /ai/route', () => {
  beforeAll(async () => {
    expect((await admin.put('/admin/ai/settings', { routing: { url: osrmUrl, profile: 'driving' } })).status).toBe(200);
  });

  it('returns the road line as [lat, lng], distance and duration', async () => {
    const r = await bob.post('/ai/route', { points: [BERLIN, POTSDAM, BRB] });
    expect(r.status).toBe(200);
    expect(r.body.distance).toBe(12_346);
    expect(r.body.duration).toBe(1_080);
    expect(r.body.geometry.length).toBeGreaterThan(3);
    expect(r.body.geometry[0]).toEqual(BERLIN);
    expect(r.body.geometry.at(-1)).toEqual(BRB);
    // lng,lat in the request, rounded to 5 decimals, full overview as GeoJSON.
    expect(seen).toEqual(['/osrm/route/v1/driving/13.405,52.52;13.065,52.39;12.55,52.41?overview=full&geometries=geojson']);
  });

  it('caches: the same stops ask the routing server only once (also for another user)', async () => {
    const pts = [
      [48.1, 11.5],
      [48.2, 11.6],
    ];
    const first = await bob.post('/ai/route', { points: pts });
    const again = await admin.post('/ai/route', { points: pts });
    expect(first.status).toBe(200);
    expect(again.body).toEqual(first.body);
    expect(seen.length).toBe(1);
    // Another profile is another route.
    expect((await bob.post('/ai/route', { points: pts, profile: 'cycling' })).status).toBe(200);
    expect(seen.length).toBe(2);
    expect(seen[1]).toContain('/route/v1/cycling/');
  });

  it('validates the stops: 2 to 25 pairs of numbers in range, nothing else', async () => {
    const bad = [
      { points: [BERLIN] },
      { points: Array.from({ length: 26 }, (_, i) => [50 + i * 0.01, 10]) },
      { points: [[91, 0], BERLIN] },
      { points: [[0, 181], BERLIN] },
      { points: [['52', '13'], BERLIN] },
      { points: [[52, 13, 7], BERLIN] },
      { points: [BERLIN, POTSDAM], profile: '../../admin' },
      { points: 'x' },
      {},
    ];
    for (const body of bad) expect((await bob.post('/ai/route', body)).status, JSON.stringify(body).slice(0, 80)).toBe(400);
    expect(seen).toEqual([]);
  });

  it('never takes an address from the request (SSRF): unknown fields are ignored', async () => {
    const r = await bob.post('/ai/route', { points: [BERLIN, [52.0, 13.0]], url: 'http://169.254.169.254', base: 'file:///etc/passwd' });
    expect(r.status).toBe(200);
    expect(seen.length).toBe(1);
    expect(seen[0].startsWith('/osrm/route/v1/driving/')).toBe(true);
  });

  it('needs a login and ai.use', async () => {
    expect((await eve.post('/ai/route', { points: [BERLIN, POTSDAM] })).status).toBe(403);
    const anon = await fetch(`${srv.url}/api/v1/ai/route`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'vault' },
      body: JSON.stringify({ points: [BERLIN, POTSDAM] }),
    });
    expect(anon.status).toBe(401);
  });

  it('failures of the routing server are a 502 with a code (the map then draws the straight line)', async () => {
    const cases: [typeof mode, string][] = [
      ['fail', 'routing_failed'],
      ['noroute', 'routing_no_route'],
      ['garbage', 'routing_bad_response'],
      ['huge', 'routing_bad_response'],
      ['badcoord', 'routing_bad_response'],
      ['redirect', 'routing_unreachable'],
    ];
    let i = 0;
    for (const [m, code] of cases) {
      mode = m;
      const r = await bob.post('/ai/route', { points: [BERLIN, [51 + i++ * 0.1, 12]] });
      expect(r.status, m).toBe(502);
      expect(r.body.error, m).toBe(code);
    }
    // A failure is not cached: once the server works again, the route comes.
    mode = 'ok';
    expect((await bob.post('/ai/route', { points: [BERLIN, [51, 12]] })).status).toBe(200);
  });
});

describe('routing helpers', () => {
  it('osrmRouteUrl: only http(s), no credentials, base path kept', () => {
    expect(osrmRouteUrl('https://router.project-osrm.org/', 'foot', [BERLIN, POTSDAM])).toBe(
      'https://router.project-osrm.org/route/v1/foot/13.405,52.52;13.065,52.39?overview=full&geometries=geojson',
    );
    expect(
      osrmRouteUrl('http://osrm:5000/api//', 'driving', [
        [1.123456789, 2.987654321],
        [3, 4],
      ]),
    ).toBe('http://osrm:5000/api/route/v1/driving/2.98765,1.12346;4,3?overview=full&geometries=geojson');
    // The admin's query part is dropped (no smuggled parameters).
    expect(osrmRouteUrl('http://osrm:5000/?x=1', 'driving', [BERLIN, POTSDAM])).not.toContain('x=1');
    for (const bad of ['file:///etc/passwd', 'ftp://host', 'javascript:alert(1)', 'not a url', 'http://user:pw@osrm'])
      expect(() => osrmRouteUrl(bad, 'driving', [BERLIN, POTSDAM])).toThrow(RoutingError);
  });

  it('fetchRoute: time limit and size limit', async () => {
    mode = 'hang';
    await expect(fetchRoute(osrmUrl, 'driving', [BERLIN, POTSDAM], { timeoutMs: 200 })).rejects.toMatchObject({ code: 'routing_timeout' });
    mode = 'ok';
    await expect(fetchRoute(osrmUrl, 'driving', [BERLIN, POTSDAM], { maxBytes: 100 })).rejects.toMatchObject({ code: 'routing_bad_response' });
    await expect(fetchRoute('http://127.0.0.1:1/osrm', 'driving', [BERLIN, POTSDAM], { timeoutMs: 2000 })).rejects.toMatchObject({ code: 'routing_unreachable' });
  });

  it('parseOsrm rounds to 5 decimals and drops repeated points; simplifyLine keeps the ends and at most 1000 points', () => {
    const r = parseOsrm({
      code: 'Ok',
      routes: [
        {
          geometry: {
            coordinates: [
              [13.4050001, 52.5200001],
              [13.40500004, 52.52000004],
              [13.1, 52.4],
            ],
          },
          distance: 10.4,
          duration: 2.6,
        },
      ],
    });
    expect(r).toEqual({
      geometry: [
        [52.52, 13.405],
        [52.4, 13.1],
      ],
      distance: 10,
      duration: 3,
    });
    expect(() =>
      parseOsrm({
        code: 'Ok',
        routes: [
          {
            geometry: {
              coordinates: [
                [0, 0],
                [1, 1],
              ],
            },
            distance: -1,
            duration: 1,
          },
        ],
      }),
    ).toThrow(RoutingError);
    expect(() =>
      parseOsrm({
        code: 'Ok',
        routes: [
          {
            geometry: {
              coordinates: [
                [0, 0],
                [1, 95],
              ],
            },
            distance: 1,
            duration: 1,
          },
        ],
      }),
    ).toThrow(RoutingError);
    const zigzag = Array.from({ length: 20_000 }, (_, i) => [50 + i * 0.0001, 10 + (i % 2) * 0.001] as [number, number]);
    const s = simplifyLine(zigzag);
    expect(s.length).toBeLessThanOrEqual(1000);
    expect(s[0]).toEqual(zigzag[0]);
    expect(s.at(-1)).toEqual(zigzag.at(-1));
    // A straight line becomes its two ends.
    expect(simplifyLine(Array.from({ length: 500 }, (_, i) => [i * 0.001, i * 0.002] as [number, number])).length).toBe(2);
    // A route with 1000 points across 25 stops stays well under the 64 KB of a view's state.
    expect(JSON.stringify(s).length).toBeLessThan(30_000);
  });

  it('RouteCache: LRU with expiry; RouteLimiter: per user and minute', () => {
    const c = new RouteCache(2, 1000);
    const v = { geometry: [BERLIN, POTSDAM] as [number, number][], distance: 1, duration: 1 };
    c.set('a', v);
    c.set('b', v);
    c.get('a');
    c.set('c', v);
    expect(c.get('b')).toBeUndefined();
    expect(c.get('a')).toBe(v);
    expect(c.size).toBe(2);
    const l = new RouteLimiter(3);
    const now = 1_000_000;
    expect([l.take('u', now), l.take('u', now), l.take('u', now), l.take('u', now)]).toEqual([true, true, true, false]);
    expect(l.take('other', now)).toBe(true);
    expect(l.take('u', now + 61_000)).toBe(true);
  });

  it('the map schema keeps `route: true` and takes "road", "line" and a profile; an unknown profile does not break the view', () => {
    const spec = (map: object) => parseUiSpec(JSON.stringify({ title: 'x', body: [{ type: 'map', markers: [{ lat: 1, lng: 2 }], ...map }] }));
    for (const route of [true, false, 'road', 'line']) expect(spec({ route }).ok).toBe(true);
    const typed = spec({ route: true, profile: 'cycling' });
    expect(typed.ok && (typed.spec.body[0] as any).profile).toBe('cycling');
    // An unknown travel mode falls back to the admin's; an unknown route value is an error the model can repair.
    const odd = spec({ route: true, profile: 'rakete' });
    expect(odd.ok && (odd.spec.body[0] as any).profile).toBeUndefined();
    expect(spec({ route: 'zickzack' }).ok).toBe(false);
  });
});
