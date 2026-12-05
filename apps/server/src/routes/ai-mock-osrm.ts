import type { FastifyInstance } from 'fastify';

/**
 * Fake OSRM routing server for the tests (only with AI_MOCK=1, 2.20 road routes): `/_test/osrm/route/v1/<profile>/<lng,lat;…>`
 * answers with a synthetic route – between two stops a detour of 20 points – and distance (×1.3 of the straight line)
 * and duration by profile. `/_test/osrm-kaputt/…` fails (500), `/_test/osrm-keine/…` finds no route (NoRoute).
 * GET /_test/osrm/count returns how many routes were asked for (to see the server cache).
 */

const SPEED: Record<string, number> = { driving: 13.9, cycling: 4.5, foot: 1.4 };

function haversine([lat1, lng1]: [number, number], [lat2, lng2]: [number, number]): number {
  const r = (d: number) => (d * Math.PI) / 180;
  const a = Math.sin(r(lat2 - lat1) / 2) ** 2 + Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(r(lng2 - lng1) / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(a));
}

export async function aiMockOsrmRoutes(api: FastifyInstance) {
  let count = 0;
  api.get('/_test/osrm/count', async () => ({ count }));
  api.get<{ Params: { profile: string; coords: string } }>('/_test/osrm-kaputt/route/v1/:profile/:coords', async (_req, reply) => reply.code(500).send('kaputt'));
  api.get<{ Params: { profile: string; coords: string } }>('/_test/osrm-keine/route/v1/:profile/:coords', async (_req, reply) =>
    reply.code(400).send({ code: 'NoRoute', message: 'Impossible route between points' }),
  );
  api.get<{ Params: { profile: string; coords: string } }>('/_test/osrm/route/v1/:profile/:coords', async (req, reply) => {
    count++;
    const stops = req.params.coords.split(';').map((p) => p.split(',').map(Number) as [number, number]);
    if (stops.length < 2 || stops.some((p) => p.length !== 2 || p.some((n) => !Number.isFinite(n)))) return reply.code(400).send({ code: 'InvalidQuery', message: 'bad coordinates' });
    const coordinates: [number, number][] = [];
    let straight = 0;
    for (let i = 0; i < stops.length - 1; i++) {
      const [lng1, lat1] = stops[i];
      const [lng2, lat2] = stops[i + 1];
      straight += haversine([lat1, lng1], [lat2, lng2]);
      // A bow to one side: visibly not the straight line.
      for (let k = 0; k < 20; k++) {
        const f = k / 20;
        const bow = Math.sin(f * Math.PI) * 0.2;
        coordinates.push([lng1 + (lng2 - lng1) * f - (lat2 - lat1) * bow, lat1 + (lat2 - lat1) * f + (lng2 - lng1) * bow]);
      }
    }
    coordinates.push(stops[stops.length - 1]);
    const distance = straight * 1.3;
    return { code: 'Ok', routes: [{ geometry: { type: 'LineString', coordinates }, distance, duration: distance / (SPEED[req.params.profile] ?? SPEED.driving) }], waypoints: [] };
  });
}
