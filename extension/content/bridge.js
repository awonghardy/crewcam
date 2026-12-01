/*
 * ISOLATED-world content script.
 *
 *  • PeerJS signalling: registers the room (= host's PeerJS id) on the
 *    signalling server and keeps one DataConnection per guest. Every JSON
 *    message is relayed to/from the MAIN world, which owns the media.
 *  • chrome.storage for prefs.
 *  • Relays popup commands into the page and page state back to the popup.
 *
 * Running PeerJS here (not in the page) means:
 *   - its bundled webrtc-adapter shims can't touch Ome.tv's RTCPeerConnection
 *     or getUserMedia (isolated worlds have their own JS globals), and
 *   - its WebSocket to the signalling server isn't subject to the page's
 *     Content-Security-Policy connect-src.
 */
(() => {
  'use strict';
  if (window.__crewcamIso) return;
  window.__crewcamIso = true;

  const TAG = '__crewcam_v1';
  const log = (...a) => console.debug('%c[CrewCam/iso]', 'color:#5e5ce6', ...a);

  // ---- bridge to MAIN -------------------------------------------------------
  const pending = new Map();
  let seq = 0;
  const post = (m) => window.postMessage({ [TAG]: 'to-main', ...m }, '*');
  const toMain = (type, data) => post({ kind: 'evt', type, data });
  const requestMain = (type, data, timeoutMs = 30000) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    post({ kind: 'req', id, type, data });
    setTimeout(() => { if (pending.delete(id)) reject(new Error('page did not answer')); }, timeoutMs);
  });

  const handlers = {
    'prefs-get': async () => (await chrome.storage.local.get('prefs')).prefs || null,
    'prefs-set': async (p) => { await chrome.storage.local.set({ prefs: p }); return true; },
    'sig-start': (d) => startPeer(d),
    'sig-stop': async () => { stopPeer(); return true; }
  };
  const events = {
    'sig-send': ({ peer, msg }) => {
      const c = conns.get(peer);
      if (c && c.open) { try { c.send(msg); } catch (e) { log('send failed', e); } }
    },
    'sig-close': ({ peer }) => { const c = conns.get(peer); if (c) { conns.delete(peer); c.close(); } },
    // page state → popup (if open)
    state: (s) => { chrome.runtime.sendMessage({ type: 'crewcam-state', state: s }).catch(() => {}); }
  };

  window.addEventListener('message', async (e) => {
    if (e.source !== window || !e.data || e.data[TAG] !== 'to-iso') return;
    const m = e.data;
    if (m.kind === 'res') {
      const p = pending.get(m.id);
      if (p) { pending.delete(m.id); m.error ? p.reject(new Error(m.error)) : p.resolve(m.data); }
    } else if (m.kind === 'req') {
      try {
        const fn = handlers[m.type];
        if (!fn) throw new Error('no handler ' + m.type);
        const data = await fn(m.data);
        post({ kind: 'res', id: m.id, data: data === undefined ? null : data });
      } catch (err) {
        post({ kind: 'res', id: m.id, error: String(err && err.message || err) });
      }
    } else if (m.kind === 'evt' && events[m.type]) {
      events[m.type](m.data);
    }
  });

  // ---- popup → page -----------------------------------------------------------
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.type !== 'crewcam-cmd') return;
    requestMain('cmd', { cmd: msg.cmd, args: msg.args || [] })
      .then((state) => sendResponse({ ok: true, state }))
      .catch((err) => sendResponse({ ok: false, error: String(err.message || err) }));
    return true; // async response
  });

  // ---- PeerJS signalling ------------------------------------------------------
  let peer = null;
  let retryTimer = null;
  const conns = new Map(); // remote peer id → DataConnection

  let lastStatus = null;
  function status(s, error) {
    if (s === lastStatus && !error) return;
    lastStatus = s;
    toMain('sig-status', { status: s, error: error || null });
  }

  function stopPeer() {
    clearInterval(retryTimer); retryTimer = null;
    for (const c of conns.values()) { try { c.close(); } catch (_) {} }
    conns.clear();
    if (peer) { try { peer.destroy(); } catch (_) {} peer = null; }
  }

  function wire(conn) {
    conn.on('open', () => {
      const old = conns.get(conn.peer);
      if (old && old !== conn) { try { old.close(); } catch (_) {} }
      conns.set(conn.peer, conn);
      log('guest channel open', conn.peer);
      toMain('sig-open', { peer: conn.peer });
    });
    conn.on('data', (msg) => toMain('sig-data', { peer: conn.peer, msg }));
    conn.on('close', () => {
      if (conns.get(conn.peer) === conn) { conns.delete(conn.peer); toMain('sig-close', { peer: conn.peer }); }
    });
    conn.on('error', (err) => log('conn error', conn.peer, err && err.type));
  }

  function startPeer({ id, peer: p, iceServers }) {
    stopPeer();
    return new Promise((resolve, reject) => {
      const PeerCtor = window.Peer || (window.peerjs && window.peerjs.Peer);
      const me = new PeerCtor(id, {
        host: p.host, port: p.port, path: p.path, secure: p.secure, key: p.key, debug: p.debug,
        config: { iceServers }
      });
      peer = me;
      let opened = false;
      me.on('open', (gotId) => {
        opened = true;
        log('room open', gotId);
        status('online');
        resolve({ id: gotId });
      });
      me.on('connection', wire);
      me.on('disconnected', () => { if (peer === me) status('reconnecting'); });
      me.on('error', (err) => {
        log('peer error', err && err.type, err && err.message);
        if (!opened) { if (peer === me) { peer = null; } me.destroy(); reject(new Error(err.type || err.message)); return; }
        // peer-unavailable etc. are per-connection and harmless for the host
        if (err.type === 'network' || err.type === 'server-error' || err.type === 'socket-error') status('reconnecting', err.type);
      });
      // Keep the room registered: if the signalling socket drops, re-register.
      // (Existing guests are unaffected: their DataConnections are peer-to-peer.)
      retryTimer = setInterval(() => {
        if (peer === me && opened && me.disconnected && !me.destroyed) {
          log('re-registering room');
          try { me.reconnect(); } catch (_) {}
        } else if (peer === me && opened && !me.disconnected) {
          status('online');
        }
      }, 4000);
    });
  }

  window.addEventListener('pagehide', stopPeer);
})();
