import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as Y from 'yjs';
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider';
import { buildApp, type Services } from '../src/app.js';
import { loadConfig } from '../src/config.js';

export interface TestServer {
  url: string;
  wsUrl: string;
  dataDir: string;
  services: Services;
  /** Stops the server but keeps the data directory. */
  stop: () => Promise<void>;
  /** Stops the server and removes the data directory. */
  close: () => Promise<void>;
}

export async function startServer(overrides: Record<string, unknown> = {}): Promise<TestServer> {
  const dataDir = (overrides.dataDir as string) ?? fs.mkdtempSync(path.join(os.tmpdir(), 'vault-test-'));
  const config = loadConfig({ dataDir, port: 0, host: '127.0.0.1', webDir: null, logLevel: 'silent', storeDebounceMs: 100, ...overrides });
  const { app, services, close } = await buildApp(config);
  await app.listen({ port: 0, host: '127.0.0.1' });
  const port = (app.server.address() as any).port;
  let stopped = false;
  return {
    url: `http://127.0.0.1:${port}`,
    wsUrl: `ws://127.0.0.1:${port}/sync`,
    dataDir,
    services,
    stop: async () => {
      if (!stopped) await close();
      stopped = true;
    },
    close: async () => {
      if (!stopped) await close();
      stopped = true;
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

/** Minimal API client using bearer tokens (like the native apps). */
export class Client {
  token: string | null = null;
  constructor(private base: string) {}

  async req<T = any>(method: string, url: string, body?: unknown, raw = false): Promise<{ status: number; body: T; headers: Headers }> {
    const headers: Record<string, string> = {};
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    let payload: BodyInit | undefined;
    if (body instanceof Buffer) {
      headers['Content-Type'] = 'application/octet-stream';
      payload = new Uint8Array(body);
    } else if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(this.base + '/api/v1' + url, { method, headers, body: payload });
    const type = res.headers.get('content-type') ?? '';
    const parsed = raw ? Buffer.from(await res.arrayBuffer()) : type.includes('json') ? await res.json() : await res.text();
    return { status: res.status, body: parsed as T, headers: res.headers };
  }

  get = <T = any>(url: string) => this.req<T>('GET', url);
  post = <T = any>(url: string, body?: unknown) => this.req<T>('POST', url, body ?? {});
  put = <T = any>(url: string, body?: unknown) => this.req<T>('PUT', url, body ?? {});
  patch = <T = any>(url: string, body?: unknown) => this.req<T>('PATCH', url, body ?? {});
  del = <T = any>(url: string) => this.req<T>('DELETE', url);

  async login(username: string, password: string) {
    const r = await this.post('/auth/login', { username, password });
    if (r.status !== 200) throw new Error(`login failed: ${JSON.stringify(r.body)}`);
    this.token = r.body.token;
    return r.body;
  }
}

export async function setupAdmin(server: TestServer) {
  const admin = new Client(server.url);
  const r = await admin.post('/setup', { username: 'admin', password: 'admin-password' });
  admin.token = r.body.token;
  return admin;
}

export async function createUser(admin: Client, server: TestServer, username: string, extra: Record<string, unknown> = {}) {
  const r = await admin.post('/admin/users', { username, password: `${username}-password`, ...extra });
  // 2.25: new users join the default group and get its rights. A test that names the rights wants exactly those.
  if ('capabilities' in extra && r.body?.user?.id) await leaveDefaultGroup(admin, r.body.user.id);
  const c = new Client(server.url);
  await c.login(username, `${username}-password`);
  return c;
}

/** Takes a user out of the default group (2.25), so only their own rights apply. */
export async function leaveDefaultGroup(admin: Client, userId: string) {
  const def = (await admin.get('/admin/settings')).body?.settings?.defaultGroupId;
  if (def) await admin.del(`/admin/groups/${def}/members/${userId}`);
}

export interface Live {
  provider: HocuspocusProvider;
  socket: HocuspocusProviderWebsocket;
  doc: Y.Doc;
  text: Y.Text;
  closed: boolean;
  authFailed: string | null;
  destroy(): void;
}

/** Opens a realtime connection to a document. Resolves after the initial sync (or auth failure). */
export function connect(server: TestServer, token: string, name: string): Promise<Live> {
  return new Promise((resolve) => {
    const socket = new HocuspocusProviderWebsocket({ url: server.wsUrl });
    const doc = new Y.Doc();
    const live: Live = {
      provider: null as any,
      socket,
      doc,
      text: doc.getText('content'),
      closed: false,
      authFailed: null,
      destroy() {
        live.provider.destroy();
        socket.destroy();
      },
    };
    live.provider = new HocuspocusProvider({
      websocketProvider: socket,
      name,
      document: doc,
      token,
      onSynced: () => resolve(live),
      onAuthenticationFailed: ({ reason }) => {
        live.authFailed = reason;
        resolve(live);
      },
      onClose: () => {
        live.closed = true;
      },
    });
    live.provider.attach();
  });
}

export async function waitFor(fn: () => boolean | Promise<boolean>, timeout = 5000, label = 'condition') {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timeout waiting for ${label}`);
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
