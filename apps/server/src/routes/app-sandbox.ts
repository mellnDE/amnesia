import type { FastifyInstance } from 'fastify';

/**
 * Sandbox page of the mini apps in answers (2.20, ```vault-app). The model's HTML, CSS and JavaScript run only here, in
 * the browser: the CSP `sandbox` directive (and the iframe's sandbox attribute) give the page an opaque origin – no
 * cookies, no storage, no access to the app or its session. Unlike the custom widget it has **no network at all**
 * (`connect-src 'none'`, no remote scripts, images or fonts) and no popups, so an app cannot send anything anywhere;
 * navigating the frame away is blocked by the app's own `frame-src`. Results go to the parent only by postMessage
 * (`vault.send`), which shows them as a question the user sends, and `vault.ai.ask` (2.20), which the page answers after
 * the user's consent per app through the server (`POST /ai/app-ask`) – the frame itself still reaches nothing.
 */
export const APP_SANDBOX_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  'media-src data: blob:',
  "connect-src 'none'",
  "frame-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  'frame-ancestors *',
  'sandbox allow-scripts',
].join('; ');

/**
 * Shims for what an opaque-origin sandbox does not allow or what would disturb the chat (2.20, S-72). They run before
 * the app and never widen what the app can reach:
 * - `localStorage`/`sessionStorage`: reading them throws a SecurityError here, which killed whole apps (high scores).
 *   They become an in-memory store that is gone with the frame (`vault.state` is the way to keep values).
 * - `alert` shows a small notice inside the frame; `confirm` answers yes (the user clicked the button that asked) and
 *   `prompt` its default value – never a blocking dialog (the sandbox has no `allow-modals` anyway).
 * - `focus()` does nothing until the user clicked or typed inside the frame: apps that focus a field on start stole the
 *   focus from the chat input.
 * - Space and the arrow keys outside of fields do not scroll the chat (games use them); Chrome hands the scroll of a
 *   frame that cannot scroll on to the page.
 */
export const APP_SANDBOX_SHIMS = `(function () {
  function store() {
    var d = Object.create(null);
    var s = {
      getItem: function (k) { k = String(k); return Object.prototype.hasOwnProperty.call(d, k) ? d[k] : null; },
      setItem: function (k, v) { d[String(k)] = String(v); },
      removeItem: function (k) { delete d[String(k)]; },
      clear: function () { d = Object.create(null); },
      key: function (i) { var k = Object.keys(d)[i]; return k === undefined ? null : k; }
    };
    Object.defineProperty(s, 'length', { get: function () { return Object.keys(d).length; } });
    return s;
  }
  ['localStorage', 'sessionStorage'].forEach(function (k) {
    var ok = false;
    try { ok = !!window[k]; } catch (e) {}
    if (!ok) try { Object.defineProperty(window, k, { value: store(), configurable: true, enumerable: true }); } catch (e) {}
  });
  var box = null;
  function notice(text) {
    if (!document.body) return;
    if (!box) {
      box = document.createElement('div');
      box.setAttribute('role', 'status');
      box.style.cssText = 'position:fixed;left:50%;bottom:10px;transform:translateX(-50%);z-index:2147483647;max-width:calc(100% - 20px);padding:6px 12px;border-radius:8px;background:var(--bg-elevated,#fff);color:var(--text,#222);border:1px solid var(--border,#ccc);box-shadow:0 2px 8px rgba(0,0,0,.18);font-size:13px;white-space:pre-wrap;overflow-wrap:break-word;pointer-events:none';
    }
    box.textContent = String(text == null ? '' : text).slice(0, 500);
    document.body.appendChild(box);
    clearTimeout(box.t);
    box.t = setTimeout(function () { if (box.parentNode) box.parentNode.removeChild(box); }, 4000);
  }
  window.alert = function (m) { notice(m); };
  window.confirm = function () { return true; };
  window.prompt = function (m, v) { return v == null ? '' : String(v); };
  var touched = false;
  function mark(e) { if (e.isTrusted) touched = true; }
  window.addEventListener('pointerdown', mark, true);
  window.addEventListener('keydown', mark, true);
  [window.HTMLElement, window.SVGElement].forEach(function (C) {
    if (!C || !C.prototype.focus) return;
    var f = C.prototype.focus;
    C.prototype.focus = function () { if (touched) return f.apply(this, arguments); };
  });
  var wf = window.focus;
  window.focus = function () { if (touched && wf) return wf.call(window); };
  window.addEventListener('keydown', function (e) {
    if (e.key !== ' ' && e.key !== 'Spacebar' && !/^Arrow(Up|Down|Left|Right)$/.test(e.key)) return;
    var t = e.target;
    if (t && t.closest && t.closest('input, textarea, select, button, [contenteditable]:not([contenteditable=false])')) return;
    e.preventDefault();
  }, true);
})();`;

// The bootstrap: waits for the app from the parent, moves its <head> styles and <body> into this page, runs its
// scripts in order and fires DOMContentLoaded/load for code that waits for them.
const PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>html,body{margin:0;padding:0;background:transparent;color:var(--text);font:14px/1.5 var(--font-ui,system-ui,-apple-system,sans-serif)}html{accent-color:var(--accent)}body{overflow-x:auto}*{box-sizing:border-box}button,input,select,textarea{font:inherit}:where(img,canvas,video){max-width:100%;height:auto}:where(svg,table,pre){max-width:100%}</style>
</head><body><script>${APP_SANDBOX_SHIMS}</script><script>
(function () {
  var started = false;
  var saved = null;
  var timer = null;
  function post(m) { parent.postMessage(m, '*'); }
  function report() { post({ type: 'vault-app-height', height: Math.ceil(document.documentElement.scrollHeight) }); }
  // No way out over WebRTC (the CSP does not cover it).
  ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel'].forEach(function (k) { try { delete window[k]; window[k] = undefined; } catch (e) {} });
  function clone(v) { try { return JSON.parse(JSON.stringify(v)); } catch (e) { return null; } }
  // Questions to the AI (2.20, vault.ai.ask): the page answers each by its id (after the user's consent, see AppView).
  var asks = {};
  var askSeq = 0;
  function ask(prompt, opts) {
    return new Promise(function (resolve, reject) {
      if (typeof prompt !== 'string' || !prompt.trim()) return reject(new Error('vault.ai.ask braucht eine Frage als Text'));
      var o = opts && typeof opts === 'object' ? opts : {};
      var id = ++askSeq;
      asks[id] = { resolve: resolve, reject: reject };
      post({ type: 'vault-app-ask', id: id, prompt: prompt, opts: { json: o.json === undefined ? undefined : clone(o.json), model: o.model == null ? undefined : String(o.model), system: o.system == null ? undefined : String(o.system), data: o.data == null ? undefined : String(o.data) } });
    });
  }
  window.vault = {
    data: {},
    theme: {},
    // Only right after a click or key press in the app (2.20): an app cannot send on its own, e.g. data it was given.
    ai: Object.freeze({ ask: ask }),
    send: function (data, text) { if (navigator.userActivation && !navigator.userActivation.isActive) { post({ type: 'vault-app-error', message: 'vault.send geht nur direkt nach einem Klick oder Tastendruck' }); return; } post({ type: 'vault-app-send', data: clone(data === undefined ? null : data), text: text == null ? '' : String(text).slice(0, 2000) }); },
    state: {
      get: function () { return clone(saved); },
      set: function (v) {
        saved = clone(v);
        clearTimeout(timer);
        timer = setTimeout(function () { post({ type: 'vault-app-state', state: saved }); }, 400);
      }
    }
  };
  function theme(t) { window.vault.theme = t || {}; for (var k in t || {}) document.documentElement.style.setProperty(k, t[k]); if (t && t.scheme) document.documentElement.style.colorScheme = t.scheme; }
  function run(html) {
    var doc = new DOMParser().parseFromString(html, 'text/html');
    // No autofocus either (see the shims): the chat keeps the focus.
    Array.prototype.forEach.call(doc.querySelectorAll('[autofocus]'), function (n) { n.removeAttribute('autofocus'); });
    var scripts = [];
    Array.prototype.forEach.call(doc.head.querySelectorAll('style, script'), function (n) { if (n.tagName === 'SCRIPT') scripts.push(n); else document.head.appendChild(document.importNode(n, true)); });
    var title = doc.querySelector('title');
    if (title) post({ type: 'vault-app-title', title: title.textContent.slice(0, 200) });
    Array.prototype.forEach.call(doc.body.querySelectorAll('script'), function (n) { scripts.push(n); n.parentNode.removeChild(n); });
    var root = document.createElement('div');
    root.id = 'vault-app';
    while (doc.body.firstChild) { var c = doc.body.firstChild; doc.body.removeChild(c); root.appendChild(document.importNode(c, true)); }
    for (var i = 0; i < doc.body.attributes.length; i++) { var a = doc.body.attributes[i]; if (a.name === 'class' || a.name === 'style') document.body.setAttribute(a.name, a.value); }
    document.body.appendChild(root);
    scripts.forEach(function (n) {
      if (n.src || (n.type && !/^(text|application)\\/(javascript|ecmascript)$|^module$/i.test(n.type))) return;
      var s = document.createElement('script');
      s.textContent = n.textContent;
      document.body.appendChild(s);
    });
    document.dispatchEvent(new Event('DOMContentLoaded'));
    window.dispatchEvent(new Event('load'));
  }
  window.addEventListener('error', function (e) { post({ type: 'vault-app-error', message: String(e.message || e).slice(0, 300) }); });
  window.addEventListener('message', function (e) {
    if (e.source !== parent) return;
    var m = e.data || {};
    if (m.type === 'init' && !started) {
      started = true;
      saved = m.state == null ? null : m.state;
      window.vault.data = m.data || {};
      theme(m.theme);
      try { run(String(m.html || '')); } catch (err) { post({ type: 'vault-app-error', message: String(err && err.message || err).slice(0, 300) }); }
      new ResizeObserver(report).observe(document.documentElement);
      report();
    } else if (m.type === 'theme') theme(m.theme);
    else if (m.type === 'vault-ask-result' && asks[m.id]) {
      var a = asks[m.id];
      delete asks[m.id];
      if (m.error) a.reject(new Error(String(m.error).slice(0, 500)));
      else a.resolve(m.answer);
    }
  });
  post({ type: 'vault-app-ready' });
})();
</script></body></html>`;

export async function appSandboxRoutes(api: FastifyInstance) {
  api.get('/ai/app-sandbox', async (_req, reply) =>
    reply
      .type('text/html; charset=utf-8')
      .header('Content-Security-Policy', APP_SANDBOX_CSP)
      .header('Cache-Control', 'public, max-age=3600')
      .header('Cross-Origin-Resource-Policy', 'same-origin')
      .header('X-Content-Type-Options', 'nosniff')
      .send(PAGE),
  );
}
