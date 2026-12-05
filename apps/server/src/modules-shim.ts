/**
 * 2.36 B5: the script the server puts first into every module page (`/api/v1/module-sdk/v1/shim.js`). The sandboxed
 * frame (opaque origin, `connect-src 'none'`) already has no network; this takes away what CSP does not cover
 * (WebRTC data channels) and gives libraries an in-memory storage instead of a throwing one (S-72 pattern).
 *
 * Limits (docs/security/MODULES.md): a module could still try side channels the browser offers outside CSP; the
 * install dialog warns about rights that read content (`notes:read`).
 */
export const MODULE_SHIM_JS = `(function () {
  'use strict';
  var w = window;
  function lock(name, value) {
    try { delete w[name]; } catch (e) {}
    try { Object.defineProperty(w, name, { value: value, writable: false, configurable: false }); } catch (e) {}
  }
  ['RTCPeerConnection', 'webkitRTCPeerConnection', 'mozRTCPeerConnection', 'RTCDataChannel', 'RTCSessionDescription', 'RTCIceCandidate'].forEach(function (n) { lock(n, undefined); });
  function memoryStorage() {
    var m = new Map();
    return {
      get length() { return m.size; },
      key: function (i) { return Array.from(m.keys())[i] == null ? null : Array.from(m.keys())[i]; },
      getItem: function (k) { k = String(k); return m.has(k) ? m.get(k) : null; },
      setItem: function (k, v) { m.set(String(k), String(v)); },
      removeItem: function (k) { m.delete(String(k)); },
      clear: function () { m.clear(); }
    };
  }
  ['localStorage', 'sessionStorage'].forEach(function (n) {
    var ok = false;
    try { ok = !!w[n] && (w[n].setItem('__t', '1'), w[n].removeItem('__t'), true); } catch (e) { ok = false; }
    if (!ok) lock(n, memoryStorage());
  });
  // A module cannot pull the focus away from the app (window.focus() of a frame steals the keyboard).
  try { w.focus = function () {}; } catch (e) {}
})();
`;
