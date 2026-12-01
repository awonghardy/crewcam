/*
 * Controller: owns prefs + the session, exposes the command API used by the
 * popup (via the isolated-world bridge) and by the in-page floating panel.
 */
(() => {
  'use strict';
  const CC = window[Symbol.for('crewcam')];
  if (!CC || !CC.hijack || CC.api) return;
  const cfg = CC.cfg;

  let prefs = { ...cfg.defaults };
  let session = null;

  const genRoom = () => {
    const abc = 'abcdefghjkmnpqrstuvwxyz23456789';            // no look-alikes (0/o, 1/l/i)
    const r = crypto.getRandomValues(new Uint8Array(8));
    return cfg.roomPrefix + Array.from(r, (b) => abc[b % abc.length]).join('');
  };
  const save = () => CC.bridge.request('prefs-set', prefs).catch(() => {});
  const link = () => cfg.joinPageUrl + '#room=' + encodeURIComponent(prefs.roomId);

  const ready = (async () => {
    const stored = await CC.bridge.request('prefs-get').catch(() => null);
    prefs = { ...cfg.defaults, ...(stored || {}) };
    prefs.maxPeople = CC.clamp(prefs.maxPeople | 0 || 6, 2, 6);
    if (!prefs.roomId) { prefs.roomId = genRoom(); save(); }
  })();

  function state() {
    const s = session ? session.getState() : { phase: 'idle', active: false, signal: 'offline', participants: [] };
    return {
      ...s,
      roomId: prefs.roomId, link: link(), hostName: prefs.hostName,
      layout: prefs.layout, maxPeople: prefs.maxPeople, showNames: prefs.showNames !== false,
      page: location.host || location.pathname.split('/').pop(),
      hooks: { ...CC.hijack.stats }
    };
  }

  const listeners = new Set();
  function publish() {
    const s = state();
    CC.bridge.send('state', s);
    listeners.forEach((fn) => { try { fn(s); } catch (e) { CC.warn(e); } });
  }

  const set = (k, v) => { prefs[k] = v; save(); };

  const api = (CC.api = {
    onState(fn) { listeners.add(fn); fn(state()); return () => listeners.delete(fn); },
    getState: () => state(),
    async start() {
      await ready;
      if (session && session.phase !== 'idle') return state();
      session = new CC.CrewSession(prefs);
      session.on('change', publish);
      try { await session.start(); } catch (_) { /* error is in state */ }
      if (session.phase === 'live') heartbeat();
      publish();
      return state();
    },
    async stop() {
      clearInterval(beatTimer);
      set('liveAt', 0);
      if (session) await session.stop();
      publish();
      return state();
    },
    setLayout(mode) { set('layout', mode === 'spotlight' ? 'spotlight' : 'grid'); session?.phase === 'live' && session.setLayout(prefs.layout); publish(); },
    setSpotlight(id) { session?.setSpotlight(id); publish(); },
    mute(id, kind, muted) { session?.mute(id, kind, !!muted); },
    kick(id) { session?.kick(id); },
    setMaxPeople(n) { set('maxPeople', CC.clamp(n | 0, 2, 6)); session?.setMaxPeople(prefs.maxPeople); publish(); },
    setHostName(name) { set('hostName', String(name || '').slice(0, 24)); session?.phase === 'live' && session.setHostName(prefs.hostName); publish(); },
    setShowNames(v) { set('showNames', !!v); session?.phase === 'live' && session.setShowNames(!!v); publish(); },
    newRoom() {
      if (session && session.phase !== 'idle') throw new Error('Stop the crew first');
      set('roomId', genRoom()); publish(); return state();
    },
    previewTrack: () => (session && session.comp && session.phase === 'live' ? session.comp.track : null),
    resumeAudio: () => session?.audio?.resume(),
    _session: () => session // for tests / debugging in DevTools
  });

  CC.bridge.handle('cmd', async ({ cmd, args }) => {
    await ready;
    if (typeof api[cmd] !== 'function' || cmd.startsWith('_') || cmd === 'onState') throw new Error('unknown command ' + cmd);
    const r = await api[cmd](...(Array.isArray(args) ? args : []));
    return r && typeof r === 'object' && 'phase' in r ? r : state();
  });

  /*
   * Accidental reload / tab crash: while live we save a heartbeat. If the page
   * comes back within 2 minutes the crew restarts on the same room by itself,
   * and guests (who were never told "bye") reconnect automatically.
   */
  let beatTimer = 0;
  function heartbeat() {
    clearInterval(beatTimer);
    set('liveAt', Date.now());
    beatTimer = setInterval(() => { if (session && session.phase === 'live') set('liveAt', Date.now()); }, 20000);
  }
  window.addEventListener('pagehide', () => {
    if (session && session.phase === 'live') session.stop({ sayBye: false });
  });
  ready.then(() => {
    if (prefs.liveAt && Date.now() - prefs.liveAt < 120000) {
      CC.log('resuming crew after reload');
      api.start();
    }
  });

  const mountPanel = () => ready.then(() => CC.Panel && CC.Panel.mount(api));
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountPanel, { once: true });
  else mountPanel();
})();
