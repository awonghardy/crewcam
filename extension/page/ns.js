/*
 * CrewCam — MAIN-world namespace, tiny event emitter and the bridge to the
 * isolated content-script world.
 *
 * MAIN-world scripts share the page's global scope, so every file is wrapped
 * in an IIFE and hangs its exports off one namespace object (CC) instead of
 * leaking globals into Ome.tv.
 *
 * Why two worlds?
 *   MAIN world (this file + page/*.js): has to be here to patch getUserMedia and
 *     RTCPeerConnection and to touch the page's MediaStreams. MediaStreams can't
 *     cross worlds, so every media connection to guests lives here too.
 *   ISOLATED world (content/*.js): runs PeerJS (signalling + control channel),
 *     chrome.storage and the popup messaging. PeerJS bundles webrtc-adapter,
 *     which rewrites RTCPeerConnection/getUserMedia when it loads; in the
 *     isolated world those rewrites only affect our own sandboxed globals and
 *     never Ome.tv's. The isolated world is also not bound by the page's CSP.
 */
(() => {
  'use strict';
  const KEY = Symbol.for('crewcam');
  if (window[KEY]) return; // already injected (e.g. bfcache)
  const CC = (window[KEY] = {});

  // Config comes from extension/config.js (loaded just before this file).
  CC.cfg = window.CREWCAM_CONFIG;
  try { delete window.CREWCAM_CONFIG; } catch (_) { /* keep page clean */ }

  CC.log = (...a) => console.debug('%c[CrewCam]', 'color:#0a84ff;font-weight:600', ...a);
  CC.warn = (...a) => console.warn('[CrewCam]', ...a);

  /** Minimal event emitter. */
  class Emitter {
    constructor() { this._h = new Map(); }
    on(ev, fn) { (this._h.get(ev) || this._h.set(ev, new Set()).get(ev)).add(fn); return () => this.off(ev, fn); }
    off(ev, fn) { this._h.get(ev)?.delete(fn); }
    emit(ev, ...a) { this._h.get(ev)?.forEach((fn) => { try { fn(...a); } catch (e) { CC.warn(ev, e); } }); }
  }
  CC.Emitter = Emitter;

  CC.sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  CC.clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  /*
   * Bridge: window.postMessage between MAIN and ISOLATED worlds (same window,
   * different JS globals). Messages are tagged so we ignore Ome.tv's own.
   *   CC.bridge.request(type, data) → Promise (answered by the isolated world)
   *   CC.bridge.send(type, data)    → fire and forget
   *   CC.bridge.handle(type, fn)    → answer requests coming from the isolated world
   *   CC.bridge.on(type, fn)        → events from the isolated world
   */
  const TAG = '__crewcam_v1';
  const pending = new Map();
  const handlers = new Map();
  const events = new Emitter();
  let seq = 0;

  const post = (m) => window.postMessage({ [TAG]: 'to-iso', ...m }, '*');

  window.addEventListener('message', async (e) => {
    if (e.source !== window || !e.data || e.data[TAG] !== 'to-main') return;
    const m = e.data;
    if (m.kind === 'res') {
      const p = pending.get(m.id);
      if (p) { pending.delete(m.id); m.error ? p.reject(new Error(m.error)) : p.resolve(m.data); }
    } else if (m.kind === 'req') {
      const fn = handlers.get(m.type);
      try {
        const data = fn ? await fn(m.data) : undefined;
        post({ kind: 'res', id: m.id, data: data === undefined ? null : data });
      } catch (err) {
        post({ kind: 'res', id: m.id, error: String(err && err.message || err) });
      }
    } else if (m.kind === 'evt') {
      events.emit(m.type, m.data);
    }
  });

  CC.bridge = {
    request(type, data, timeoutMs = 20000) {
      const id = ++seq;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        post({ kind: 'req', id, type, data });
        setTimeout(() => {
          if (pending.has(id)) { pending.delete(id); reject(new Error('bridge timeout: ' + type)); }
        }, timeoutMs);
      });
    },
    send(type, data) { post({ kind: 'evt', type, data }); },
    handle(type, fn) { handlers.set(type, fn); },
    on(type, fn) { return events.on(type, fn); }
  };
})();
