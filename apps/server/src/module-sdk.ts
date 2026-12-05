/**
 * 2.36 C5: the module SDK v1 (`/api/v1/module-sdk/v1.js`), one plain script for module pages:
 *
 *   <script src="/api/v1/module-sdk/v1.js"></script>
 *   <script src="main.js"></script>          // vault.ready().then(…)
 *
 * It asks the app for a MessageChannel port (`vault:ready` to the parent; the app answers only its own frame), then
 * all calls go over that port. The app forwards host calls to `POST /api/v1/modules/<id>/host/<method>`, where the
 * rights are checked – the SDK is a convenience, not a boundary. Theme tokens arrive as CSS variables on <html>.
 * Types for module authors: templates/module-template/vault.d.ts.
 */
export const MODULE_SDK_JS = `(function () {
  'use strict';
  if (window.vault && window.vault.apiVersion) return;
  var port = null;
  var init = null;
  var seq = 0;
  var waiting = {};
  var readyWaiters = [];
  var themeCbs = [];
  var routeCbs = [];
  var root = document.documentElement;

  function applyTheme(i) {
    var t = i.theme || {};
    for (var k in t) if (Object.prototype.hasOwnProperty.call(t, k) && k.indexOf('--') === 0) root.style.setProperty(k, String(t[k]));
    root.setAttribute('data-color-scheme', i.scheme === 'light' ? 'light' : 'dark');
    root.style.colorScheme = i.scheme === 'light' ? 'light' : 'dark';
    if (i.lang) root.setAttribute('lang', i.lang);
  }

  function onPortMessage(e) {
    var m = e.data;
    if (!m || typeof m !== 'object') return;
    if (m.type === 'reply' && typeof m.id === 'number' && waiting[m.id]) {
      var w = waiting[m.id];
      delete waiting[m.id];
      if (m.ok) w.resolve(m.result);
      else {
        var err = new Error((m.error && m.error.message) || 'Fehler');
        err.code = m.error && m.error.code;
        err.status = m.error && m.error.status;
        w.reject(err);
      }
      return;
    }
    if (m.type === 'update' && m.init) {
      var before = init;
      init = m.init;
      applyTheme(init);
      themeCbs.forEach(function (cb) { try { cb(init); } catch (x) {} });
      if (!before || before.path !== init.path) routeCbs.forEach(function (cb) { try { cb(init.path); } catch (x) {} });
    }
  }

  window.addEventListener('message', function (e) {
    // Only the app around this frame hands out the port.
    if (e.source !== window.parent || !e.data || e.data.type !== 'vault:port' || !e.ports || !e.ports[0]) return;
    if (port) port.close();
    port = e.ports[0];
    port.onmessage = onPortMessage;
    init = e.data.init;
    applyTheme(init);
    var ws = readyWaiters;
    readyWaiters = [];
    ws.forEach(function (r) { r(init); });
  });

  function call(method, args) {
    return ready().then(function () {
      return new Promise(function (resolve, reject) {
        var id = ++seq;
        waiting[id] = { resolve: resolve, reject: reject };
        port.postMessage({ id: id, method: method, args: args === undefined ? {} : args });
      });
    });
  }

  var asked = false;
  function ready() {
    if (init) return Promise.resolve(init);
    return new Promise(function (resolve) {
      readyWaiters.push(resolve);
      if (!asked) {
        asked = true;
        window.parent.postMessage({ type: 'vault:ready', v: 1 }, '*');
      }
    });
  }

  window.vault = Object.freeze({
    apiVersion: 1,
    ready: ready,
    call: call,
    get info() { return init; },
    vaults: Object.freeze({ list: function () { return call('vaults.list'); } }),
    notes: Object.freeze({
      recent: function (limit) { return call('notes.recent', limit ? { limit: limit } : {}); },
      read: function (vaultId, path) { return call('notes.read', { vaultId: vaultId, path: path }); },
      create: function (vaultId, path, text) { return call('notes.create', { vaultId: vaultId, path: path, text: text }); },
      write: function (vaultId, path, text) { return call('notes.write', { vaultId: vaultId, path: path, text: text }); },
      append: function (vaultId, path, text) { return call('notes.append', { vaultId: vaultId, path: path, text: text }); },
      delete: function (vaultId, path) { return call('notes.delete', { vaultId: vaultId, path: path }); }
    }),
    backend: Object.freeze({
      call: function (method, payload) { return call('backend.call', payload === undefined ? { method: method } : { method: method, payload: payload }); }
    }),
    learn: Object.freeze({ stats: function () { return call('learn.stats'); } }),
    notify: function (title, body) { return call('notify', body ? { title: title, body: body } : { title: title }); },
    storage: Object.freeze({
      get: function (key) { return call('storage.get', { key: key }).then(function (r) { return r.value; }); },
      set: function (key, value) { return call('storage.set', { key: key, value: value }).then(function () {}); },
      remove: function (key) { return call('storage.remove', { key: key }).then(function () {}); },
      list: function () { return call('storage.list').then(function (r) { return r.keys; }); }
    }),
    navigate: function (path) { return call('navigate', { path: String(path || '') }); },
    onTheme: function (cb) { themeCbs.push(cb); if (init) cb(init); },
    onRoute: function (cb) { routeCbs.push(cb); if (init) cb(init.path); }
  });
})();
`;
