import vm from 'node:vm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MODULE_SDK_JS } from '../src/module-sdk.js';
import { startServer, type TestServer } from './helpers.js';

/** 2.36 C5: the module SDK – served like the shim, and its port handshake in a fake frame. */

let server: TestServer;
beforeAll(async () => {
  server = await startServer();
}, 60_000);
afterAll(() => server.close());

/** A minimal frame: window with a parent, a message bus, and a style map on <html>. */
function fakeFrame() {
  const listeners: ((e: unknown) => void)[] = [];
  const posted: unknown[] = [];
  const parent = { postMessage: (m: unknown) => posted.push(m) };
  const props: Record<string, string> = {};
  const attrs: Record<string, string> = {};
  const root = { style: { setProperty: (k: string, v: string) => (props[k] = v), colorScheme: '' }, setAttribute: (k: string, v: string) => (attrs[k] = v) };
  const win: Record<string, unknown> = { parent, addEventListener: (_t: string, l: (e: unknown) => void) => listeners.push(l) };
  win.window = win;
  const ctx = vm.createContext({ window: win, document: { documentElement: root }, Promise, Object, String, Error });
  vm.runInContext(MODULE_SDK_JS, ctx);
  const dispatch = (e: unknown) => listeners.forEach((l) => l(e));
  return { win, parent, posted, props, attrs, dispatch, vault: win.vault as Record<string, any> };
}

describe('module SDK', () => {
  it('is served with the headers of the sandbox', async () => {
    const r = await fetch(`${server.url}/api/v1/module-sdk/v1.js`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toMatch(/^text\/javascript/);
    expect(r.headers.get('access-control-allow-origin')).toBe('*');
    expect(r.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    expect(await r.text()).toBe(MODULE_SDK_JS);
  });

  it('greets the parent once, takes the port only from the parent, applies the theme, calls over the port', async () => {
    const f = fakeFrame();
    const ready = f.vault.ready();
    f.vault.ready();
    expect(f.posted).toEqual([{ type: 'vault:ready', v: 1 }]);
    const init = { module: { id: 'dash', version: '1.0.0' }, lang: 'de', scheme: 'light', theme: { '--accent': '#f00', 'color': 'evil' }, path: '' };
    const sent: any[] = [];
    const port = { postMessage: (m: unknown) => sent.push(m), close: () => undefined, onmessage: null as null | ((e: unknown) => void) };
    // Another window cannot hand out a port.
    f.dispatch({ source: {}, data: { type: 'vault:port', init }, ports: [port] });
    f.dispatch({ source: f.parent, data: { type: 'vault:port', init }, ports: [port] });
    expect(await ready).toEqual(init);
    expect(f.props).toEqual({ '--accent': '#f00' });
    expect(f.attrs['data-color-scheme']).toBe('light');
    const p = f.vault.storage.get('k');
    await Promise.resolve();
    await Promise.resolve();
    expect(sent).toEqual([{ id: 1, method: 'storage.get', args: { key: 'k' } }]);
    port.onmessage!({ data: { type: 'reply', id: 1, ok: true, result: { value: 7 } } });
    expect(await p).toBe(7);
    const q = f.vault.notes.read('v', 'a.md');
    await Promise.resolve();
    await Promise.resolve();
    port.onmessage!({ data: { type: 'reply', id: 2, ok: false, error: { code: 'module_permission', message: 'nein', status: 403 } } });
    await expect(q).rejects.toMatchObject({ message: 'nein', code: 'module_permission', status: 403 });
  });

  it('updates bring theme and route to the callbacks; the API object is frozen', async () => {
    const f = fakeFrame();
    const port = { postMessage: () => undefined, close: () => undefined, onmessage: null as null | ((e: unknown) => void) };
    const init = { module: { id: 'dash', version: '1' }, lang: 'de', scheme: 'dark', theme: {}, path: '' };
    f.dispatch({ source: f.parent, data: { type: 'vault:port', init }, ports: [port] });
    const routes: string[] = [];
    f.vault.onRoute((p: string) => routes.push(p));
    port.onmessage!({ data: { type: 'update', init: { ...init, path: 'list/2' } } });
    port.onmessage!({ data: { type: 'update', init: { ...init, path: 'list/2', scheme: 'light' } } });
    expect(routes).toEqual(['', 'list/2']);
    expect(Object.isFrozen(f.vault)).toBe(true);
  });
});
