import type { FastifyInstance } from 'fastify';

/**
 * Sandbox page of the custom start page widget. The user's HTML, CSS and JavaScript run only in the
 * browser, inside this page, which the CSP `sandbox` directive (and the iframe's sandbox attribute)
 * puts into an opaque origin: no cookies, no storage, no access to the app or its API session.
 * Nothing of it is ever executed on the server. Network access is limited to https.
 */
export const SANDBOX_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' https:",
  "style-src 'unsafe-inline' https:",
  'img-src https: data:',
  'font-src https: data:',
  'media-src https:',
  'connect-src https:',
  'frame-ancestors *',
  'sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox',
].join('; ');

const PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>html,body{margin:0;padding:0;background:transparent;color:var(--text);font:14px/1.5 var(--font-ui,system-ui,sans-serif)}a{color:var(--accent)}</style>
</head><body><div id="root"></div><script>
(function () {
  var listeners = [];
  var started = false;
  var withJs = false;
  var html = '';
  var ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return ESC[c]; }); }
  function get(o, key) { return key.split('.').reduce(function (x, k) { return x == null ? undefined : x[k]; }, o); }
  function fill(text, vars) {
    return text.replace(/\\{([\\w.]+)\\}/g, function (m, k) { var v = get(vars, k.toLowerCase()); return v == null || typeof v === 'object' ? m : esc(v); });
  }
  function theme(t) { for (var k in t || {}) document.documentElement.style.setProperty(k, t[k]); }
  function report() { parent.postMessage({ type: 'vault-widget-height', height: Math.ceil(document.documentElement.getBoundingClientRect().height) }, '*'); }
  window.vault = { data: {}, on: function (ev, cb) { if (ev === 'update' && typeof cb === 'function') listeners.push(cb); } };
  // App shortcuts (e.g. Cmd/Ctrl+F for the start page search) go to the app even while the focus is in here.
  var keys = [];
  function keyOf(e) {
    if (/^[a-zA-Z0-9]$/.test(e.key)) return e.key.toUpperCase();
    if (/^Key[A-Z]$/.test(e.code)) return e.code.slice(3);
    if (/^Digit\d$/.test(e.code)) return e.code.slice(5);
    return e.key.length === 1 ? e.key.toUpperCase() : e.key;
  }
  window.addEventListener('keydown', function (e) {
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (k.key === keyOf(e) && !!k.meta === e.metaKey && !!k.ctrl === e.ctrlKey && !!k.alt === e.altKey && !!k.shift === e.shiftKey) {
        e.preventDefault();
        parent.postMessage({ type: 'vault-widget-key', id: String(k.id) }, '*');
        return;
      }
    }
  }, true);
  window.addEventListener('message', function (e) {
    if (e.source !== parent) return;
    var m = e.data || {};
    if (m.type === 'init' && !started) {
      started = true;
      keys = Array.isArray(m.keys) ? m.keys : [];
      theme(m.theme);
      window.vault.data = m.vars || {};
      html = String(m.html || '');
      withJs = !!m.js;
      var st = document.createElement('style');
      st.textContent = String(m.css || '');
      document.head.appendChild(st);
      document.getElementById('root').innerHTML = fill(html, window.vault.data);
      if (m.js) {
        var s = document.createElement('script');
        s.textContent = String(m.js);
        document.body.appendChild(s);
      }
      new ResizeObserver(report).observe(document.body);
      report();
    } else if (m.type === 'vars' && started) {
      window.vault.data = m.vars || {};
      theme(m.theme);
      // Without own JavaScript the template is filled again (time, weather …); with it, the script decides.
      if (!withJs) document.getElementById('root').innerHTML = fill(html, window.vault.data);
      listeners.forEach(function (cb) { try { cb(window.vault.data); } catch (err) { console.error(err); } });
    }
  });
  parent.postMessage({ type: 'vault-widget-ready' }, '*');
})();
</script></body></html>`;

export async function widgetSandboxRoutes(api: FastifyInstance) {
  api.get('/widgets/sandbox', async (_req, reply) =>
    reply
      .type('text/html; charset=utf-8')
      .header('Content-Security-Policy', SANDBOX_CSP)
      .header('Cache-Control', 'public, max-age=3600')
      .header('Cross-Origin-Resource-Policy', 'cross-origin')
      .send(PAGE),
  );
}
