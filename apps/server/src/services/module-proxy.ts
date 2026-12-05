import crypto from 'node:crypto';
import dns from 'node:dns';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import { Readable } from 'node:stream';
import zlib from 'node:zlib';
import { isPrivateAddress } from './ai/web.js';

const MAX_GRANTS_PER_INVOCATION = 10;
const DEFAULT_TTL_MS = 35_000;
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 3;
const MAX_REQ_BODY_BYTES = 512 * 1024;
const MAX_PROXY_JSON_BYTES = 1024 * 1024;
const MAX_RES_BODY_BYTES = 2 * 1024 * 1024;
const ALLOWED_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);
const STRIPPED_REQ_HEADERS = new Set([
  'host',
  'connection',
  'keep-alive',
  'content-length',
  'transfer-encoding',
  'upgrade',
  'te',
  'trailer',
]);
const STRIPPED_RES_HEADERS = new Set([
  'connection',
  'keep-alive',
  'content-length',
  'content-encoding',
  'transfer-encoding',
  'upgrade',
]);

interface AllowedHost {
  host: string;
  port: string | null;
}

interface ProxyGrant {
  moduleId: string;
  allowedHosts: AllowedHost[];
  remaining: number;
  expiresAt: number;
}

export interface ModuleProxyOptions {
  /** Tests only: allows specific private IPs (e.g. 127.0.0.1 mock server); every other private IP stays blocked. */
  allowAddress?: (ip: string) => boolean;
}

class ProxyHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function parseAllowedHost(raw: string): AllowedHost | null {
  const cleaned = raw.trim().toLowerCase().replace(/^net:/, '');
  if (!cleaned || /[*?/#@\s]/.test(cleaned)) return null;
  const ipv6 = /^(\[[^\]]+\])(?::(\d+))?$/.exec(cleaned);
  if (ipv6) {
    if (ipv6[2]) {
      const p = Number(ipv6[2]);
      if (!Number.isInteger(p) || p < 1 || p > 65535) return null;
    }
    return { host: ipv6[1], port: ipv6[2] ?? null };
  }
  const regular = /^([^:]+)(?::(\d+))?$/.exec(cleaned);
  if (!regular) return null;
  if (regular[2]) {
    const p = Number(regular[2]);
    if (!Number.isInteger(p) || p < 1 || p > 65535) return null;
  }
  return { host: regular[1], port: regular[2] ?? null };
}

function hostMatches(u: URL, allowed: AllowedHost[]): boolean {
  const targetHost = u.hostname.toLowerCase();
  const defaultPort = u.protocol === 'https:' ? '443' : '80';
  const effectivePort = u.port || defaultPort;
  return allowed.some((a) => {
    if (a.host !== targetHost) return false;
    return a.port !== null ? effectivePort === a.port : effectivePort === defaultPort;
  });
}

function checkedLookup(
  hostname: string,
  options: dns.LookupOptions,
  callback: (...args: any[]) => void,
  allow?: (ip: string) => boolean,
) {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err);
    const list = addresses as unknown as dns.LookupAddress[];
    if (!list.length || list.some((a) => isPrivateAddress(a.address) && !allow?.(a.address))) {
      return callback(Object.assign(new Error(`Adresse im lokalen Netz ist nicht erlaubt (${hostname})`), { code: 'EBLOCKED' }));
    }
    if (options.all) callback(null, list);
    else callback(null, list[0].address, list[0].family);
  });
}

function sanitizeHeaders(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = k.trim().toLowerCase();
    if (!key || !/^[a-z0-9!#$%&'*+.^_`|~-]+$/.test(key)) continue;
    if (STRIPPED_REQ_HEADERS.has(key) || key.startsWith('proxy-')) continue;
    const val = String(v ?? '');
    if (/[\r\n\0]/.test(val)) continue;
    out[key] = val;
  }
  return out;
}

function readJson(req: http.IncomingMessage, maxBytes: number): Promise<any> {
  return new Promise((resolve, reject) => {
    const len = Number(req.headers['content-length'] || 0);
    if (len > maxBytes) return reject(new ProxyHttpError(413, 'too_large', 'Proxy-Anfrage zu groß'));
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (c: Buffer) => {
      total += c.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new ProxyHttpError(413, 'too_large', 'Proxy-Anfrage zu groß'));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(new ProxyHttpError(400, 'bad_request', 'Ungültiges JSON'));
      }
    });
    req.on('error', () => reject(new ProxyHttpError(400, 'bad_request', 'Anfrage konnte nicht gelesen werden')));
  });
}

function sendJson(res: http.ServerResponse, status: number, body: unknown) {
  const data = Buffer.from(JSON.stringify(body), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': data.length,
  });
  res.end(data);
}

function isTextContentType(contentType: string): boolean {
  return /^(?:text\/|application\/(?:json|xml|javascript|x-www-form-urlencoded)\b|[a-z0-9.+-]+\/[a-z0-9.+-]+\+(?:json|xml)\b)/i.test(contentType);
}

/**
 * 2.37: Internal outbound HTTP(S) proxy for containerized module backends.
 * Listens exclusively on a Unix domain socket (never TCP, preserving C-02), enforces per-invocation tokens,
 * host allowlists (`net:<host>`), SSRF protection via `isPrivateAddress`, manual redirect re-validation,
 * request limits (10 per invocation, 512 KB req body, 2 MB res body, 15 s timeout).
 */
export class ModuleProxy {
  private server: http.Server | null = null;
  private grants = new Map<string, ProxyGrant>();
  private sweepTimer: NodeJS.Timeout | null = null;
  private startPromise: Promise<void> | null = null;
  private isListening = false;

  constructor(
    readonly socketPath: string | null,
    private readonly opts: ModuleProxyOptions = {},
  ) {}

  get listening(): boolean {
    return this.isListening;
  }

  async start(): Promise<void> {
    if (!this.socketPath) return;
    if (this.isListening) return;
    if (this.startPromise) return this.startPromise;

    this.startPromise = (async () => {
      const sock = this.socketPath!;
      fs.mkdirSync(path.dirname(sock), { recursive: true });
      try {
        fs.unlinkSync(sock);
      } catch {
        // ignore missing socket
      }

      const srv = http.createServer((req, res) => {
        void this.handleRequest(req, res);
      });
      srv.headersTimeout = 10_000;
      srv.requestTimeout = REQUEST_TIMEOUT_MS + 5_000;

      await new Promise<void>((resolve, reject) => {
        const onError = (err: Error) => {
          srv.off('listening', onListening);
          reject(err);
        };
        const onListening = () => {
          srv.off('error', onError);
          try {
            fs.chmodSync(sock, 0o666);
          } catch {
            // ignore chmod failure on unsupported platforms
          }
          resolve();
        };
        srv.once('error', onError);
        srv.once('listening', onListening);
        srv.listen(sock);
      });

      this.server = srv;
      this.isListening = true;
      this.sweepTimer = setInterval(() => this.sweepExpired(), 30_000);
      this.sweepTimer.unref();
    })();

    try {
      await this.startPromise;
    } catch (err) {
      this.startPromise = null;
      throw err;
    }
  }

  async close(): Promise<void> {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
    this.grants.clear();
    const srv = this.server;
    this.server = null;
    this.isListening = false;
    this.startPromise = null;
    if (srv) {
      srv.closeAllConnections?.();
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
    if (this.socketPath) {
      try {
        fs.unlinkSync(this.socketPath);
      } catch {
        // ignore
      }
    }
  }

  /** Issues an ephemeral token valid for one backend invocation (max 10 requests, expires after ttlMs). */
  issue(moduleId: string, allowedHosts: string[], ttlMs = DEFAULT_TTL_MS): { token: string; revoke: () => void } {
    this.sweepExpired();
    const parsed = allowedHosts.map(parseAllowedHost).filter((h): h is AllowedHost => h !== null);
    const token = crypto.randomBytes(24).toString('base64url');
    this.grants.set(token, {
      moduleId,
      allowedHosts: parsed,
      remaining: MAX_GRANTS_PER_INVOCATION,
      expiresAt: Date.now() + Math.max(1000, ttlMs),
    });
    return {
      token,
      revoke: () => {
        this.grants.delete(token);
      },
    };
  }

  private sweepExpired() {
    const now = Date.now();
    for (const [token, grant] of this.grants) {
      if (grant.expiresAt <= now) this.grants.delete(token);
    }
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse) {
    try {
      if (req.method !== 'POST' || req.url !== '/fetch') {
        return sendJson(res, 404, { error: 'Nicht gefunden', code: 'not_found' });
      }

      const auth = String(req.headers.authorization ?? '');
      if (!auth.startsWith('Bearer ')) {
        return sendJson(res, 401, { error: 'Fehlender Proxy-Token', code: 'unauthorized' });
      }
      const token = auth.slice(7).trim();
      const grant = this.grants.get(token);
      if (!grant || grant.expiresAt <= Date.now()) {
        if (grant) this.grants.delete(token);
        return sendJson(res, 401, { error: 'Ungültiger oder abgelaufener Proxy-Token', code: 'unauthorized' });
      }
      if (grant.remaining <= 0) {
        return sendJson(res, 429, { error: 'Maximale Anzahl ausgehender Anfragen erreicht', code: 'rate_limited' });
      }
      grant.remaining--;

      const input = await readJson(req, MAX_PROXY_JSON_BYTES);
      if (!input || typeof input.url !== 'string') {
        return sendJson(res, 400, { error: 'Ungültige URL', code: 'bad_request' });
      }
      const method = String(input.method ?? 'GET').toUpperCase();
      if (!ALLOWED_METHODS.has(method)) {
        return sendJson(res, 400, { error: `HTTP-Methode „${method}“ ist nicht erlaubt`, code: 'bad_request' });
      }

      let bodyBuf: Buffer | undefined;
      if (input.body !== undefined && input.body !== null) {
        if (typeof input.body !== 'string') {
          return sendJson(res, 400, { error: 'Body muss ein String sein', code: 'bad_request' });
        }
        bodyBuf = input.bodyEncoding === 'base64' ? Buffer.from(input.body, 'base64') : Buffer.from(input.body, 'utf8');
        if (bodyBuf.length > MAX_REQ_BODY_BYTES) {
          return sendJson(res, 413, { error: 'Anfrage-Body zu groß (höchstens 512 KB)', code: 'too_large' });
        }
        if ((method === 'GET' || method === 'HEAD') && bodyBuf.length > 0) {
          return sendJson(res, 400, { error: `${method}-Anfragen dürfen keinen Body enthalten`, code: 'bad_request' });
        }
        if (method === 'GET' || method === 'HEAD') bodyBuf = undefined;
      }

      const headers = sanitizeHeaders(input.headers);
      const result = await this.performFetch(input.url, method, headers, bodyBuf, grant.allowedHosts);
      return sendJson(res, 200, result);
    } catch (err) {
      if (err instanceof ProxyHttpError) {
        return sendJson(res, err.status, { error: err.message, code: err.code });
      }
      return sendJson(res, 502, { error: 'Ausgehende Anfrage fehlgeschlagen', code: 'proxy_error' });
    }
  }

  private validateTarget(rawUrl: string, allowedHosts: AllowedHost[]): URL {
    let u: URL;
    try {
      u = new URL(rawUrl);
    } catch {
      throw new ProxyHttpError(400, 'bad_request', 'Ungültige URL');
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      throw new ProxyHttpError(400, 'bad_request', 'Nur http- und https-Adressen sind erlaubt');
    }
    if (u.username || u.password) {
      throw new ProxyHttpError(400, 'bad_request', 'Adressen mit Zugangsdaten sind nicht erlaubt');
    }
    if (!hostMatches(u, allowedHosts)) {
      throw new ProxyHttpError(403, 'host_not_allowed', `Ziel-Host „${u.host}“ ist nicht freigegeben`);
    }
    const bareHost = u.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(bareHost) && isPrivateAddress(bareHost) && !this.opts.allowAddress?.(bareHost)) {
      throw new ProxyHttpError(403, 'ssrf_blocked', `Adresse im lokalen Netz ist nicht erlaubt (${bareHost})`);
    }
    return u;
  }

  private async performFetch(
    initialUrl: string,
    initialMethod: string,
    initialHeaders: Record<string, string>,
    initialBody: Buffer | undefined,
    allowedHosts: AllowedHost[],
  ): Promise<{ status: number; headers: Record<string, string>; body: string; encoding: 'utf8' | 'base64' }> {
    const deadline = Date.now() + REQUEST_TIMEOUT_MS;
    const allow = this.opts.allowAddress;

    const hop = async (
      targetUrl: string,
      method: string,
      headers: Record<string, string>,
      body: Buffer | undefined,
      redirects: number,
    ): Promise<{ status: number; headers: Record<string, string>; body: string; encoding: 'utf8' | 'base64' }> => {
      const u = this.validateTarget(targetUrl, allowedHosts);
      const left = deadline - Date.now();
      if (left <= 0) {
        throw new ProxyHttpError(504, 'timeout', 'Zeitüberschreitung bei der Anfrage');
      }

      return new Promise((resolve, reject) => {
        const lib = u.protocol === 'https:' ? https : http;
        const reqHeaders: Record<string, string> = { ...headers };
        if (body !== undefined) {
          reqHeaders['content-length'] = String(body.length);
        }
        let settled = false;
        const done = (err?: Error, val?: { status: number; headers: Record<string, string>; body: string; encoding: 'utf8' | 'base64' }) => {
          if (settled) return;
          settled = true;
          clearTimeout(hardTimer);
          if (err) reject(err);
          else resolve(val!);
        };

        const req = lib.request(
          u,
          {
            method,
            headers: reqHeaders,
            agent: false,
            lookup: ((h: string, o: dns.LookupOptions, cb: (...args: any[]) => void) => checkedLookup(h, o, cb, allow)) as any,
            timeout: left,
          },
          (res) => {
            const status = res.statusCode ?? 0;
            if ((status === 301 || status === 302 || status === 303 || status === 307 || status === 308) && res.headers.location) {
              res.resume();
              if (redirects >= MAX_REDIRECTS) {
                return done(new ProxyHttpError(502, 'too_many_redirects', 'Zu viele Weiterleitungen'));
              }
              let nextUrl: URL;
              try {
                nextUrl = new URL(res.headers.location, u);
              } catch {
                return done(new ProxyHttpError(502, 'bad_redirect', 'Ungültiges Weiterleitungsziel'));
              }
              const nextHeaders = { ...headers };
              if (nextUrl.origin !== u.origin) {
                delete nextHeaders.authorization;
                delete nextHeaders.cookie;
              }
              let nextMethod = method;
              let nextBody = body;
              if ((status === 303 && method !== 'GET' && method !== 'HEAD') || ((status === 301 || status === 302) && method === 'POST')) {
                nextMethod = 'GET';
                nextBody = undefined;
                delete nextHeaders['content-type'];
              }
              clearTimeout(hardTimer);
              settled = true;
              hop(nextUrl.toString(), nextMethod, nextHeaders, nextBody, redirects + 1).then(resolve, reject);
              return;
            }

            let rawBytes = 0;
            const enc = String(res.headers['content-encoding'] ?? '').toLowerCase().trim();
            let stream: Readable = res;
            if (enc === 'gzip' || enc === 'x-gzip') stream = res.pipe(zlib.createGunzip());
            else if (enc === 'deflate') stream = res.pipe(zlib.createInflate());
            else if (enc === 'br') stream = res.pipe(zlib.createBrotliDecompress());

            res.on('data', (c: Buffer) => {
              rawBytes += c.length;
              if (rawBytes > MAX_RES_BODY_BYTES) {
                req.destroy();
                if (stream !== res) stream.destroy();
                done(new ProxyHttpError(502, 'response_too_large', 'Antwort zu groß (höchstens 2 MB)'));
              }
            });
            if (stream !== res) {
              res.on('error', () => {
                done(new ProxyHttpError(502, 'proxy_error', 'Antwort konnte nicht gelesen werden'));
              });
            }

            const parts: Buffer[] = [];
            let decodedBytes = 0;
            stream.on('data', (c: Buffer) => {
              decodedBytes += c.length;
              if (decodedBytes > MAX_RES_BODY_BYTES) {
                req.destroy();
                stream.destroy();
                done(new ProxyHttpError(502, 'response_too_large', 'Antwort zu groß (höchstens 2 MB)'));
                return;
              }
              parts.push(c);
            });
            stream.on('end', () => {
              const outHeaders: Record<string, string> = {};
              for (const [k, v] of Object.entries(res.headers)) {
                const key = k.toLowerCase();
                if (STRIPPED_RES_HEADERS.has(key) || v === undefined) continue;
                outHeaders[key] = Array.isArray(v) ? v.join(', ') : String(v);
              }
              const buf = Buffer.concat(parts);
              const contentType = outHeaders['content-type'] ?? '';
              const text = isTextContentType(contentType);
              done(undefined, {
                status,
                headers: outHeaders,
                body: buf.toString(text ? 'utf8' : 'base64'),
                encoding: text ? 'utf8' : 'base64',
              });
            });
            stream.on('error', () => {
              done(new ProxyHttpError(502, 'proxy_error', 'Antwort konnte nicht gelesen werden'));
            });
          },
        );

        const hardTimer = setTimeout(() => {
          req.destroy(new ProxyHttpError(504, 'timeout', 'Zeitüberschreitung bei der Anfrage'));
        }, left);
        hardTimer.unref();

        req.on('timeout', () => {
          req.destroy(new ProxyHttpError(504, 'timeout', 'Zeitüberschreitung bei der Anfrage'));
        });
        req.on('error', (err: Error & { code?: string }) => {
          if (err instanceof ProxyHttpError) return done(err);
          if (err.code === 'EBLOCKED') return done(new ProxyHttpError(403, 'ssrf_blocked', err.message));
          done(new ProxyHttpError(502, 'upstream_unreachable', `Ziel nicht erreichbar: ${err.code ?? err.message}`));
        });

        if (body !== undefined) req.write(body);
        req.end();
      });
    };

    return hop(initialUrl, initialMethod, initialHeaders, initialBody, 0);
  }
}
