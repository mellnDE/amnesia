// Small helpers shared by the parts of the AI service: JSON columns, parameters, model answers as JSON, the clock.
import { AI_DEFAULT_EFFORTS, AI_EFFORTS, EMPTY_AI_PARAMS, type AiEffort, type AiParams } from '@vault/shared';
import type { Row } from '../../db.js';

/** A JSON column (or setting) parsed, with a fallback for empty or broken values. */
export const parseJson = <T>(s: string | null | undefined, fallback: T): T => {
  try {
    return s ? (JSON.parse(s) as T) : fallback;
  } catch {
    return fallback;
  }
};

/** Freezes an object and everything in it (shared caches: a caller that changes them throws instead of leaking). */
export function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

/**
 * An error's message as the user (and the model) may see it (X-9): no stack lines, no absolute file paths, no sign-in
 * data in addresses (user:password@, query strings), no bearer tokens or keys; one line, at most `max` characters.
 * The whole error belongs in the server log.
 */
export function safeErrorText(e: unknown, max = 300): string {
  const raw = e instanceof Error ? e.message : typeof e === 'string' ? e : '';
  const text = raw
    .split('\n')
    .filter((l) => !/^\s*at\s/.test(l))
    .join(' ')
    // user:password@ and query strings of addresses (keys, tokens)
    .replace(/\b([a-z][\w+.-]*:\/\/)[^\s/@]*@/gi, '$1')
    .replace(/(\b[a-z][\w+.-]*:\/\/[^\s?#]+)\?[^\s#]*/gi, '$1?…')
    // credentials outside addresses
    .replace(/\b(Bearer|Basic)\s+[\w.~+/=-]{6,}/gi, '$1 …')
    .replace(/\b(api[_-]?key|access[_-]?token|token|secret|password|passwd|pwd)(["']?\s*[:=]\s*["']?)[^\s"',;&]+/gi, '$1$2…')
    .replace(/\b(sk|pk|rk|ghp|gho|xox[abp])[-_][\w-]{8,}/g, '$1-…')
    // absolute paths (Unix with at least two parts, Windows drives), not parts of addresses
    .replace(/(^|[\s(="'])\/(?:[\w.@+-]+\/)+[\w.@+-]*/g, '$1…')
    .replace(/\b[A-Z]:\\(?:[^\\\s]+\\)*[^\\\s]*/g, '…')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return 'unbekannter Fehler';
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Parameters of a model, chat or preset over the empty ones. */
export const params = (raw: string | null | undefined): AiParams => ({ ...EMPTY_AI_PARAMS, ...parseJson<Partial<AiParams>>(raw, {}) });

/** First non-null value. */
export const pick = <T>(...values: (T | null | undefined)[]): T | null => {
  for (const v of values) if (v !== null && v !== undefined) return v;
  return null;
};

/** Reasoning levels of a model row: none when it does not think, the stored ones, else the default levels. */
export function effortsOf(r: Row): AiEffort[] {
  if (!r.thinking) return [];
  const stored = String(r.efforts ?? '')
    .split(',')
    .filter((e): e is AiEffort => (AI_EFFORTS as readonly string[]).includes(e));
  return stored.length ? stored : [...AI_DEFAULT_EFFORTS];
}

/** Yields the values of the promises in the order they settle (the promises must not reject). */
export async function* settled<T>(promises: Promise<T>[]): AsyncGenerator<T> {
  const pending = new Map(promises.map((p, i) => [i, p.then((v) => ({ i, v }))]));
  while (pending.size) {
    const { i, v } = await Promise.race(pending.values());
    pending.delete(i);
    yield v;
  }
}

/** First JSON object or array in a model's answer (models like to add text or code fences). */
export function parseModelJson(text: string): unknown {
  const clean = text.replace(/<think>[\s\S]*?<\/think>/g, '').replace(/```(?:json)?/gi, '');
  for (const [open, close] of [
    ['{', '}'],
    ['[', ']'],
  ]) {
    const a = clean.indexOf(open);
    const b = clean.lastIndexOf(close);
    if (a >= 0 && b > a) {
      try {
        return JSON.parse(clean.slice(a, b + 1));
      } catch {
        // next form
      }
    }
  }
  return null;
}

/** List of strings from a model's JSON answer ({key: [...]} or [...]). */
export function stringList(text: string, key: string, max: number, maxLen: number): string[] {
  const j = parseModelJson(text) as any;
  const list = Array.isArray(j) ? j : Array.isArray(j?.[key]) ? j[key] : (Object.values(j ?? {}).find(Array.isArray) as unknown[] | undefined);
  if (!Array.isArray(list)) return [];
  return list
    .filter((x): x is string => typeof x === 'string')
    .map((x) => x.replace(/\s+/g, ' ').trim())
    .filter((x) => x.length > 1 && x.length <= maxLen)
    .slice(0, max);
}

/** Date and time in the user's time zone (prompt variables, web search). */
export function clock(timeZone: string) {
  const tz = timeZone && timeZone !== 'auto' ? timeZone : undefined;
  const fmt = (o: Intl.DateTimeFormatOptions) => {
    try {
      return new Intl.DateTimeFormat('de-DE', { ...o, timeZone: tz }).format(new Date());
    } catch {
      return new Intl.DateTimeFormat('de-DE', o).format(new Date());
    }
  };
  return { date: fmt({ year: 'numeric', month: '2-digit', day: '2-digit' }), time: fmt({ hour: '2-digit', minute: '2-digit' }), weekday: fmt({ weekday: 'long' }) };
}
