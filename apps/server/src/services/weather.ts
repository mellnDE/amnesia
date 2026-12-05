import type { GeoPlaceDTO, WeatherDTO } from '@vault/shared';
import { HttpError } from '../errors.js';

const TTL_MS = 15 * 60_000;
const TIMEOUT_MS = 5_000;
/** A failed request is answered from memory this long (Q1-11). */
const ERROR_TTL_MS = 30_000;

const unavailable = () => new HttpError(502, 'bad_gateway', 'Wetterdienst nicht erreichbar');

/**
 * Weather widget backend (Open-Meteo, no API key). Requests go through the server so browsers never
 * contact third parties; results are cached in memory for 15 minutes.
 */
export class WeatherService {
  private cache = new Map<string, { at: number; value: unknown }>();
  /** Requests in flight per key: concurrent callers share one (Q1-11). */
  private pending = new Map<string, Promise<unknown>>();
  /** Failures per key, kept briefly: an outage does not send every request out again and wait 5 s (Q1-11). */
  private failed = new Map<string, { at: number; error: unknown }>();

  constructor(private opts: { weatherUrl: string; geocodingUrl: string }) {}

  private cached<T>(key: string, load: () => Promise<T>): Promise<T> {
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < TTL_MS) return Promise.resolve(hit.value as T);
    const fail = this.failed.get(key);
    if (fail && Date.now() - fail.at < ERROR_TTL_MS) return Promise.reject(fail.error);
    const running = this.pending.get(key);
    if (running) return running as Promise<T>;
    const p = load().then(
      (value) => {
        this.failed.delete(key);
        this.cache.set(key, { at: Date.now(), value });
        // Bounded: old entries are dropped first (Map keeps insertion order).
        if (this.cache.size > 500) this.cache.delete(this.cache.keys().next().value!);
        return value;
      },
      (error) => {
        this.failed.set(key, { at: Date.now(), error });
        if (this.failed.size > 500) this.failed.delete(this.failed.keys().next().value!);
        throw error;
      },
    );
    this.pending.set(key, p);
    void p.then(
      () => this.pending.delete(key),
      () => this.pending.delete(key),
    );
    return p;
  }

  private async fetchJson(url: URL): Promise<any> {
    let res: Response;
    try {
      res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { accept: 'application/json' } });
    } catch {
      throw unavailable();
    }
    if (!res.ok) throw unavailable();
    return res.json().catch(() => {
      throw unavailable();
    });
  }

  geocode(query: string): Promise<GeoPlaceDTO[]> {
    const q = query.trim().slice(0, 100);
    if (q.length < 2) return Promise.resolve([]);
    return this.cached(`geo:${q.toLocaleLowerCase('de')}`, async () => {
      const url = new URL(this.opts.geocodingUrl);
      url.search = new URLSearchParams({ name: q, count: '8', language: 'de', format: 'json' }).toString();
      const data = await this.fetchJson(url);
      return (Array.isArray(data?.results) ? data.results : [])
        .filter((r: any) => typeof r?.latitude === 'number' && typeof r?.longitude === 'number')
        .map((r: any) => ({ name: String(r.name ?? ''), region: String(r.admin1 ?? ''), country: String(r.country ?? ''), lat: r.latitude, lon: r.longitude }));
    });
  }

  weather(lat: number, lon: number, unit: 'c' | 'f'): Promise<WeatherDTO> {
    const la = lat.toFixed(2);
    const lo = lon.toFixed(2);
    return this.cached(`wx:${la},${lo},${unit}`, async () => {
      const url = new URL(this.opts.weatherUrl);
      url.search = new URLSearchParams({
        latitude: la,
        longitude: lo,
        current: 'temperature_2m,weather_code,is_day',
        daily: 'weather_code,temperature_2m_max,temperature_2m_min',
        timezone: 'auto',
        forecast_days: '3',
        temperature_unit: unit === 'f' ? 'fahrenheit' : 'celsius',
      }).toString();
      const d = await this.fetchJson(url);
      const c = d?.current;
      if (!c || typeof c.temperature_2m !== 'number') throw unavailable();
      const days: string[] = Array.isArray(d.daily?.time) ? d.daily.time : [];
      return {
        unit,
        timezone: String(d.timezone ?? ''),
        current: { temperature: c.temperature_2m, code: Number(c.weather_code ?? 0), isDay: c.is_day !== 0, time: String(c.time ?? '') },
        daily: days.map((date, i) => ({
          date,
          code: Number(d.daily.weather_code?.[i] ?? 0),
          max: Number(d.daily.temperature_2m_max?.[i] ?? 0),
          min: Number(d.daily.temperature_2m_min?.[i] ?? 0),
        })),
      };
    });
  }
}
