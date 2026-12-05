import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, VaultApi, isOffline } from '../src/index.js';

/** Q-71 c (2.18.2): no answer at all is "Server nicht erreichbar" (ApiError status 0), not a raw "Failed to fetch". */
describe('requests without an answer', () => {
  afterEach(() => vi.unstubAllGlobals());
  const api = new VaultApi({ baseUrl: 'http://server' });

  it('a network error becomes ApiError(0, "offline") with a translated message', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch');
    });
    const e = await api.vaults().catch((x) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect(e.status).toBe(0);
    expect(e.code).toBe('offline');
    expect(e.message).toBe('Server nicht erreichbar');
    expect(isOffline(e)).toBe(true);
    const b = await api.blob('/x').catch((x) => x);
    expect(isOffline(b)).toBe(true);
  });

  it('the AI stream and the voice preview too; a request that cannot be built keeps its own error', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch');
    });
    const s = await api
      .aiStream('/ai/chats/x/messages', { a: 1 })
      .next()
      .catch((x) => x);
    expect(isOffline(s)).toBe(true);
    expect(isOffline(await api.aiLivePreview('v').catch((x) => x))).toBe(true);
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const b = await api.request('POST', '/x', circular).catch((x) => x);
    expect(b).toBeInstanceOf(TypeError);
    expect(isOffline(b)).toBe(false);
  });

  it('HTTP errors stay what the server said; aborts stay aborts', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: 'not_found', message: 'Vault nicht gefunden' }), { status: 404, headers: { 'content-type': 'application/json' } }));
    const e = await api.vaults().catch((x) => x);
    expect(e).toBeInstanceOf(ApiError);
    expect(e.status).toBe(404);
    expect(isOffline(e)).toBe(false);
    vi.stubGlobal('fetch', async () => {
      throw new DOMException('aborted', 'AbortError');
    });
    const a = await api.vaults().catch((x) => x);
    expect(a.name).toBe('AbortError');
    expect(isOffline(a)).toBe(false);
  });
});
